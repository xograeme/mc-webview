package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.ByteArrayOutputStream;
import java.net.InetAddress;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

public final class DiscordWebhookBridge {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final Gson GSON = new GsonBuilder().create();
    private static final Pattern FORMATTING_CODES = Pattern.compile("§[0-9a-fk-orA-FK-OR]");
    private static final Pattern VALID_MC_USERNAME = Pattern.compile("^[A-Za-z0-9_]{3,16}$");
    private static final Pattern IPV4_LITERAL = Pattern.compile("^\\d{1,3}(\\.\\d{1,3}){3}$");
    private static final Set<String> NON_PLAYER_NAMES = Set.of("web", "server", "console", "rcon", "unknown", "system");
    static final int MAX_QUEUE_CAPACITY = 64;
    private static final long MIN_INTERVAL_MS = 1200L;
    private static final long MAX_RETRY_AFTER_MS = 10_000L;
    private static final long AVATAR_FETCH_TIMEOUT_MS = 2000L;
    private static final String USER_AGENT = "MC-WebView/2.1.5";
    private static final String AVATAR_FILENAME = "avatar.png";
    private static final String ATTACHMENT_AVATAR_URL = "attachment://" + AVATAR_FILENAME;

    @FunctionalInterface
    private interface PayloadBuilder {
        String build(WebViewConfig cfg, String resolvedUuid, String skinHash, boolean useAttachment);
    }

    private record WebhookJob(
        WebViewConfig config,
        String playerUuid,
        String playerName,
        boolean attachAvatar,
        boolean warmPublicHash,
        PayloadBuilder builder,
        java.util.function.BooleanSupplier allowed,
        boolean retryServerErrors,
        EventDeliveryTracker.Entry deliveryEntry
    ) {
        WebhookJob(WebViewConfig config, String playerUuid, String playerName, boolean attachAvatar,
                   boolean warmPublicHash, PayloadBuilder builder) {
            this(config, playerUuid, playerName, attachAvatar, warmPublicHash, builder, () -> true, false, null);
        }

        WebhookJob(WebViewConfig config, String playerUuid, String playerName, boolean attachAvatar,
                   boolean warmPublicHash, PayloadBuilder builder, java.util.function.BooleanSupplier allowed) {
            this(config, playerUuid, playerName, attachAvatar, warmPublicHash, builder, allowed, false, null);
        }
    }

    private static final List<String> ALLOWED_PREFIXES = List.of(
        "https://discord.com/api/webhooks/",
        "https://discordapp.com/api/webhooks/",
        "https://ptb.discord.com/api/webhooks/",
        "https://canary.discord.com/api/webhooks/"
    );

    private final boolean allowLocalTestUrl;
    private final LinkedBlockingQueue<WebhookJob> queue = new LinkedBlockingQueue<>(MAX_QUEUE_CAPACITY);
    private final EventDeliveryTracker deliveryTracker = new EventDeliveryTracker();
    private final HttpClient httpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(5))
        .build();

    private volatile WebViewConfig config;
    private volatile PlayerAvatarManager avatarManager;
    private volatile Duration requestTimeout = Duration.ofSeconds(8);
    private volatile boolean running = false;
    private Thread workerThread;

    public DiscordWebhookBridge() {
        this(false);
    }

    public DiscordWebhookBridge(boolean allowLocalTestUrl) {
        this.allowLocalTestUrl = allowLocalTestUrl;
    }

    public static boolean isValidWebhookUrl(String url) {
        return isValidWebhookUrl(url, false);
    }

    static boolean isValidWebhookUrl(String url, boolean allowLocalTestUrl) {
        if (url == null || url.isBlank()) {
            return false;
        }
        String trimmed = url.trim();
        boolean matchedPrefix = false;
        for (String prefix : ALLOWED_PREFIXES) {
            if (trimmed.startsWith(prefix) && trimmed.length() > prefix.length()) {
                matchedPrefix = true;
                break;
            }
        }
        if (!matchedPrefix
            && !(allowLocalTestUrl && (trimmed.startsWith("http://127.0.0.1:") || trimmed.startsWith("http://localhost:")))) {
            return false;
        }
        try {
            URI uri = URI.create(trimmed);
            return uri.getHost() != null && !uri.getHost().isBlank();
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    public synchronized void start(WebViewConfig config) {
        stop();
        this.config = config;
        this.running = true;
        this.workerThread = new Thread(this::runWorkerLoop, "mc-webview-discord");
        this.workerThread.setDaemon(true);
        this.workerThread.start();
    }

    public void updateConfig(WebViewConfig config) {
        this.config = config;
    }

    public void setAvatarManager(PlayerAvatarManager avatarManager) {
        this.avatarManager = avatarManager;
    }

    public synchronized void stop() {
        this.running = false;
        if (workerThread != null) {
            workerThread.interrupt();
            try {
                workerThread.join(3000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            workerThread = null;
        }
        WebhookJob drained;
        while ((drained = queue.poll()) != null) {
            if (drained.deliveryEntry() != null) {
                deliveryTracker.markUnknown(drained.deliveryEntry(), "Server stopped before delivery completed");
            }
        }
        deliveryTracker.markAllQueuedUnknown("Server stopped before delivery completed");
    }

    void setRequestTimeoutForTest(Duration timeout) {
        if (timeout != null && !timeout.isNegative() && !timeout.isZero()) {
            this.requestTimeout = timeout;
        }
    }

    int queueDepth() {
        return queue.size();
    }

    int queueCapacity() {
        return MAX_QUEUE_CAPACITY;
    }

    JsonObject eventDeliveryStatusJson() {
        return deliveryTracker.toJson(queue.size(), MAX_QUEUE_CAPACITY);
    }

    public boolean isConfigured() {
        WebViewConfig cfg = this.config;
        return cfg != null && isValidWebhookUrl(cfg.discordWebhookUrl, allowLocalTestUrl);
    }

    public void sendServerLifecycle(String serverName, boolean started) {
        WebViewConfig cfg = this.config;
        if (cfg == null || !cfg.discordSendServerLifecycle || !isConfigured()) {
            return;
        }
        String title = started ? "Server Online" : "Server Stopping";
        String desc = cleanText(serverName, 80) + (started ? " is now online." : " is shutting down.");
        String payload = buildEmbedPayload(title, desc, started ? 0x22C55E : 0x64748B, null, sanitizePublicBaseUrl(cfg.publicUrl, false));
        enqueueJob(new WebhookJob(cfg, null, null, false, false, (c, u, h, a) -> payload));
    }

    public void sendChat(String playerName, String uuid, String message) {
        WebViewConfig cfg = this.config;
        if (cfg == null || !cfg.discordSendChat || !isConfigured()) {
            return;
        }
        if (cleanText(playerName, 48).isEmpty() || cleanText(message, 500).isEmpty()) {
            return;
        }
        enqueueJob(new WebhookJob(
            cfg,
            uuid,
            playerName,
            false,
            true,
            (c, u, h, a) -> buildChatPayload(c, playerName, u, message, h)
        ));
    }

    public void sendJoinLeave(String playerName, String uuid, boolean joined, int onlineCount, int maxPlayers) {
        WebViewConfig cfg = this.config;
        if (cfg == null || !cfg.discordSendJoinLeave || !isConfigured()) {
            return;
        }
        enqueueJob(new WebhookJob(
            cfg,
            uuid,
            playerName,
            true,
            true,
            (c, u, h, a) -> buildJoinLeavePayload(c, playerName, u, joined, onlineCount, maxPlayers, h, a)
        ));
    }

    public void sendDeath(String playerName, String uuid, String deathMessage, String dimension, int x, int y, int z) {
        WebViewConfig cfg = this.config;
        if (cfg == null || !cfg.discordSendDeaths || !isConfigured()) {
            return;
        }
        enqueueJob(new WebhookJob(
            cfg,
            uuid,
            playerName,
            true,
            true,
            (c, u, h, a) -> buildDeathPayload(c, playerName, u, deathMessage, dimension, x, y, z, h, a)
        ));
    }

    public void sendAdvancement(String message) {
        sendAdvancement(null, null, message);
    }

    public void sendAdvancement(String playerName, String uuid, String message) {
        WebViewConfig cfg = this.config;
        if (cfg == null || !cfg.discordSendAdvancements || !isConfigured()) {
            return;
        }
        if (cleanText(message, 256).isEmpty()) {
            return;
        }
        enqueueJob(new WebhookJob(
            cfg,
            uuid,
            playerName,
            true,
            true,
            (c, u, h, a) -> buildAdvancementPayload(c, playerName, u, message, h, a)
        ));
    }

    public void sendPinCreated(PinStore.Pin pin) {
        sendPinCreated(pin, null);
    }

    public void sendPinCreated(PinStore.Pin pin, String creatorUuid) {
        WebViewConfig cfg = this.config;
        if (cfg == null || !cfg.discordSendPins || pin == null || !isConfigured()) {
            return;
        }
        enqueueJob(new WebhookJob(
            cfg,
            creatorUuid,
            pin.createdBy(),
            true,
            true,
            (c, u, h, a) -> buildPinCreatedPayload(c, pin, u, h, a)
        ));
    }

    public boolean sendTestMessage(String serverName) {
        if (!isConfigured()) {
            return false;
        }
        WebViewConfig cfg = this.config;
        String desc = "Discord webhook connected for **" + cleanText(serverName, 80) + "**.";
        String validUrl = cfg != null ? sanitizePublicBaseUrl(cfg.publicUrl, false) : null;
        String payload = buildEmbedPayload("MC WebView Test", desc, 0x38BDF8, null, validUrl);
        return enqueueJob(new WebhookJob(cfg, null, null, false, false, (c, u, h, a) -> payload));
    }

    boolean sendServerAlert(String title, String detail, boolean recovered, java.util.function.BooleanSupplier allowed) {
        if (!running || !isConfigured() || !allowed.getAsBoolean()) return false;
        String payload = buildEmbedPayload("MC WebView · " + (recovered ? "Recovered · " : "") + title,
            detail, recovered ? 0x22C55E : 0xF59E0B, null, null);
        return queue.offer(new WebhookJob(config, null, null, false, false, (c, u, h, a) -> payload, allowed));
    }

    boolean sendEventNotice(String message, java.util.function.BooleanSupplier allowed) {
        return sendEventNotice("event", "Event notice", message, allowed);
    }

    boolean sendEventNotice(String kind, String label, String message, java.util.function.BooleanSupplier allowed) {
        if (!running || !isConfigured() || message == null || message.isBlank() || message.length() > 2000) return false;
        JsonObject root = basePayload();
        root.addProperty("content", cleanText(message, 2000));
        String payload = GSON.toJson(root);
        // Record queued before offering so the worker never observes a job without a delivery entry.
        EventDeliveryTracker.Entry entry = deliveryTracker.recordQueued(kind, label);
        // Check eligibility on dispatch and retry, after the caller commits reminder history.
        WebhookJob job = new WebhookJob(config, null, null, false, false, (c, u, h, a) -> payload, allowed, true, entry);
        if (!queue.offer(job)) {
            deliveryTracker.markRejectedQueueFull(entry,
                "Discord delivery queue is full (" + MAX_QUEUE_CAPACITY + "/" + MAX_QUEUE_CAPACITY + ")");
            return false;
        }
        if (!running && queue.remove(job)) {
            deliveryTracker.markUnknown(entry, "Server stopped before delivery completed");
            return false;
        }
        return true;
    }

    static String buildChatPayload(WebViewConfig cfg, String playerName, String uuid, String message, String skinHash) {
        String cleanName = cleanText(playerName, 48);
        String cleanMsg = cleanText(message, 500);
        if (cleanName.isEmpty() || cleanMsg.isEmpty()) {
            return null;
        }
        JsonObject root = basePayload();
        root.addProperty("username", cleanName);
        String avatar = resolveAvatarUrl(cfg, uuid, cleanName, skinHash);
        if (avatar != null) {
            root.addProperty("avatar_url", avatar);
        }
        root.addProperty("content", cleanMsg);
        return GSON.toJson(root);
    }

    static String buildJoinLeavePayload(
        WebViewConfig cfg,
        String playerName,
        String uuid,
        boolean joined,
        int onlineCount,
        int maxPlayers,
        String skinHash
    ) {
        return buildJoinLeavePayload(cfg, playerName, uuid, joined, onlineCount, maxPlayers, skinHash, false);
    }

    static String buildJoinLeavePayload(
        WebViewConfig cfg,
        String playerName,
        String uuid,
        boolean joined,
        int onlineCount,
        int maxPlayers,
        String skinHash,
        boolean useAttachment
    ) {
        String cleanName = cleanText(playerName, 48);
        String desc = "**" + cleanName + "** " + (joined ? "joined" : "left") + " the server (" + onlineCount + "/" + maxPlayers + " online)";
        String publicAvatar = resolveAvatarUrl(cfg, uuid, cleanName, skinHash);
        String embedAvatar = useAttachment ? ATTACHMENT_AVATAR_URL : publicAvatar;
        return buildEmbedPayload(null, desc, joined ? 0x22C55E : 0x64748B, embedAvatar, null, null, cleanName, embedAvatar, publicAvatar);
    }

    static String buildDeathPayload(
        WebViewConfig cfg,
        String playerName,
        String uuid,
        String deathMessage,
        String dimension,
        int x,
        int y,
        int z,
        String skinHash
    ) {
        return buildDeathPayload(cfg, playerName, uuid, deathMessage, dimension, x, y, z, skinHash, false);
    }

    static String buildDeathPayload(
        WebViewConfig cfg,
        String playerName,
        String uuid,
        String deathMessage,
        String dimension,
        int x,
        int y,
        int z,
        String skinHash,
        boolean useAttachment
    ) {
        String cleanName = cleanText(playerName, 48);
        String cleanMsg = cleanText(deathMessage, 256);
        String deepLink = buildMapDeepLink(cfg, dimension, x, z, 1.5);
        String desc = deepLink != null
            ? (cleanMsg.isEmpty() ? "[View on Map](" + deepLink + ")" : cleanMsg + "\n[View on Map](" + deepLink + ")")
            : cleanMsg;
        String footer = formatDimension(dimension) + " · " + x + ", " + y + ", " + z;
        String publicAvatar = resolveAvatarUrl(cfg, uuid, cleanName, skinHash);
        String embedAvatar = useAttachment ? ATTACHMENT_AVATAR_URL : publicAvatar;
        return buildEmbedPayload("Player Death", desc, 0xEF4444, embedAvatar, deepLink, footer, cleanName, embedAvatar, publicAvatar);
    }

    static String buildAdvancementPayload(WebViewConfig cfg, String playerName, String uuid, String message, String skinHash) {
        return buildAdvancementPayload(cfg, playerName, uuid, message, skinHash, false);
    }

    static String buildAdvancementPayload(
        WebViewConfig cfg,
        String playerName,
        String uuid,
        String message,
        String skinHash,
        boolean useAttachment
    ) {
        String cleanMsg = cleanText(message, 256);
        if (cleanMsg.isEmpty()) {
            return null;
        }
        String cleanName = cleanText(playerName, 48);
        String publicAvatar = resolveAvatarUrl(cfg, uuid, cleanName, skinHash);
        String embedAvatar = useAttachment ? ATTACHMENT_AVATAR_URL : publicAvatar;
        String authorName = !cleanName.isEmpty() ? cleanName : null;
        return buildEmbedPayload("Advancement", cleanMsg, 0xF59E0B, embedAvatar, null, null, authorName, embedAvatar, publicAvatar);
    }

    static String buildPinCreatedPayload(WebViewConfig cfg, PinStore.Pin pin, String creatorUuid, String skinHash) {
        return buildPinCreatedPayload(cfg, pin, creatorUuid, skinHash, false);
    }

    static String buildPinCreatedPayload(
        WebViewConfig cfg,
        PinStore.Pin pin,
        String creatorUuid,
        String skinHash,
        boolean useAttachment
    ) {
        StringBuilder desc = new StringBuilder();
        desc.append("**").append(cleanText(pin.name(), 48)).append("** (`").append(pin.category()).append("`)\n");
        desc.append(formatDimension(pin.dimension())).append(" · `").append(pin.x()).append(", ").append(pin.y()).append(", ").append(pin.z()).append("`");
        if (pin.note() != null && !pin.note().isBlank()) {
            desc.append("\n").append(cleanText(pin.note(), 160));
        }
        int color = parseHexColor(pin.color(), 0x38BDF8);
        String cleanCreator = cleanText(pin.createdBy(), 32);
        String publicAvatar = resolveAvatarUrl(cfg, creatorUuid, cleanCreator, skinHash);
        String embedAvatar = useAttachment ? ATTACHMENT_AVATAR_URL : publicAvatar;
        String authorName = embedAvatar != null && !cleanCreator.isEmpty() ? cleanCreator : null;
        String deepLink = buildMapDeepLink(cfg, pin.dimension(), pin.x(), pin.z(), 1.5);
        if (deepLink != null) {
            desc.append("\n[View on Map](").append(deepLink).append(")");
        }
        return buildEmbedPayload("New Waypoint Pin", desc.toString(), color, embedAvatar, deepLink, "Created by " + cleanCreator, authorName, embedAvatar, publicAvatar);
    }

    static String buildEmbedPayload(String title, String description, int color, String thumbnailUrl, String url) {
        return buildEmbedPayload(title, description, color, thumbnailUrl, url, null, null, null, null);
    }

    static String buildEmbedPayload(String title, String description, int color, String thumbnailUrl, String url, String footerText) {
        return buildEmbedPayload(title, description, color, thumbnailUrl, url, footerText, null, null, null);
    }

    static String buildEmbedPayload(
        String title,
        String description,
        int color,
        String thumbnailUrl,
        String url,
        String footerText,
        String authorName,
        String authorIconUrl
    ) {
        return buildEmbedPayload(title, description, color, thumbnailUrl, url, footerText, authorName, authorIconUrl, null);
    }

    static String buildEmbedPayload(
        String title,
        String description,
        int color,
        String thumbnailUrl,
        String url,
        String footerText,
        String authorName,
        String authorIconUrl,
        String topAvatarUrl
    ) {
        JsonObject root = basePayload();
        if (topAvatarUrl != null && !topAvatarUrl.isBlank()) {
            root.addProperty("avatar_url", topAvatarUrl);
        }
        JsonObject embed = new JsonObject();
        if (authorName != null && !authorName.isBlank()) {
            JsonObject author = new JsonObject();
            author.addProperty("name", authorName);
            if (authorIconUrl != null && !authorIconUrl.isBlank()) {
                author.addProperty("icon_url", authorIconUrl);
            }
            embed.add("author", author);
        }
        if (title != null && !title.isBlank()) {
            embed.addProperty("title", title);
        }
        if (description != null && !description.isBlank()) {
            embed.addProperty("description", description);
        }
        if (url != null && !url.isBlank()) {
            embed.addProperty("url", url);
        }
        embed.addProperty("color", color);
        embed.addProperty("timestamp", Instant.now().toString());
        if (thumbnailUrl != null && !thumbnailUrl.isBlank()) {
            JsonObject thumb = new JsonObject();
            thumb.addProperty("url", thumbnailUrl);
            embed.add("thumbnail", thumb);
        }
        if (footerText != null && !footerText.isBlank()) {
            JsonObject footer = new JsonObject();
            footer.addProperty("text", footerText);
            embed.add("footer", footer);
        }
        JsonArray embeds = new JsonArray();
        embeds.add(embed);
        root.add("embeds", embeds);
        return GSON.toJson(root);
    }

    private static JsonObject basePayload() {
        JsonObject root = new JsonObject();
        JsonObject allowedMentions = new JsonObject();
        allowedMentions.add("parse", new JsonArray());
        root.add("allowed_mentions", allowedMentions);
        return root;
    }

    private boolean enqueueJob(WebhookJob job) {
        if (!running || !isConfigured()) {
            return false;
        }
        if (!queue.offer(job)) {
            WebhookJob evicted = queue.poll();
            if (evicted != null && evicted.deliveryEntry() != null) {
                deliveryTracker.markRejected(evicted.deliveryEntry(), null, null,
                    "Evicted from full Discord delivery queue");
            }
            return queue.offer(job);
        }
        return true;
    }

    private void runWorkerLoop() {
        while (running) {
            try {
                WebhookJob job = queue.poll(500, TimeUnit.MILLISECONDS);
                if (job == null) {
                    continue;
                }
                dispatchJob(job);
                Thread.sleep(MIN_INTERVAL_MS);
            } catch (InterruptedException e) {
                if (!running) {
                    break;
                }
                Thread.currentThread().interrupt();
            } catch (Exception e) {
                LOGGER.warn("Unexpected error in Discord webhook worker: {}", e.getMessage());
            }
        }
    }

    private void dispatchJob(WebhookJob job) throws InterruptedException {
        EventDeliveryTracker.Entry entry = job.deliveryEntry();
        if (!job.allowed().getAsBoolean()) {
            if (entry != null) {
                deliveryTracker.markSuppressed(entry, "Cancelled, rescheduled, or opted out before send");
            }
            return;
        }
        WebViewConfig activeCfg = this.config;
        WebViewConfig payloadCfg = job.config() != null ? job.config() : activeCfg;
        if (activeCfg == null || !isValidWebhookUrl(activeCfg.discordWebhookUrl, allowLocalTestUrl)) {
            if (entry != null) {
                deliveryTracker.markRejected(entry, null, null, "Discord webhook is not configured");
            }
            return;
        }

        String cleanedName = cleanText(job.playerName(), 48);
        String validName = isValidMcUsername(cleanedName) ? cleanedName : null;
        String resolvedUuid = resolveEffectiveUuid(job.playerUuid(), validName);
        byte[] avatarPng = null;
        PlayerAvatarManager mgr = this.avatarManager;
        if (mgr != null && (resolvedUuid != null || validName != null)) {
            if (job.attachAvatar()) {
                byte[] candidate = mgr.getOrFetchAvatarPng(resolvedUuid, validName, AVATAR_FETCH_TIMEOUT_MS);
                if (isPngBytes(candidate)) {
                    avatarPng = candidate;
                }
            } else if (job.warmPublicHash() && payloadCfg != null && isPublicHttpsUrl(payloadCfg.publicUrl)) {
                mgr.getOrFetchAvatarPng(resolvedUuid, validName, AVATAR_FETCH_TIMEOUT_MS);
            }
        }
        if (Thread.currentThread().isInterrupted()) {
            if (entry != null) {
                deliveryTracker.markUnknown(entry, "Server stopped before delivery completed");
            }
            throw new InterruptedException();
        }

        String skinHash = resolveSkinHash(resolvedUuid);
        String payload = job.builder().build(payloadCfg, resolvedUuid, skinHash, avatarPng != null);
        if (payload == null || payload.isBlank()) {
            if (entry != null) {
                deliveryTracker.markRejected(entry, null, null, "Empty notification payload");
            }
            return;
        }
        postToDiscord(activeCfg.discordWebhookUrl.trim(), payload, avatarPng, job.allowed(), job.retryServerErrors(), entry);
    }

    private void postToDiscord(String webhookUrl, String payload, byte[] avatarPng,
                               java.util.function.BooleanSupplier allowed,
                               boolean retryServerErrors,
                               EventDeliveryTracker.Entry entry) throws InterruptedException {
        try {
            String contentType;
            byte[] body;
            if (avatarPng != null) {
                String boundary = "----MCWebViewBoundary" + UUID.randomUUID().toString().replace("-", "");
                contentType = "multipart/form-data; boundary=" + boundary;
                body = buildMultipartBody(boundary, payload, AVATAR_FILENAME, avatarPng);
            } else {
                contentType = "application/json";
                body = payload.getBytes(StandardCharsets.UTF_8);
            }

            HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(webhookUrl))
                .timeout(requestTimeout)
                .header("Content-Type", contentType)
                .header("User-Agent", USER_AGENT)
                .POST(HttpRequest.BodyPublishers.ofByteArray(body))
                .build();

            if (!allowed.getAsBoolean()) {
                if (entry != null) {
                    deliveryTracker.markSuppressed(entry, "Cancelled, rescheduled, or opted out before send");
                }
                return;
            }
            if (entry != null) {
                deliveryTracker.markAttempt(entry);
            }
            HttpResponse<String> res = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            int status = res.statusCode();
            if (status >= 200 && status < 300) {
                if (entry != null) {
                    deliveryTracker.markAccepted(entry, status);
                }
                return;
            }
            if (status == 429) {
                long delayMs = parseRetryAfterMs(res);
                int retrySec = toRetryAfterSec(delayMs);
                if (delayMs > MAX_RETRY_AFTER_MS) {
                    LOGGER.warn("Discord webhook rate limited (retry after {}s exceeds {}s cap)",
                        retrySec, MAX_RETRY_AFTER_MS / 1000L);
                    if (entry != null) {
                        deliveryTracker.markRejected(entry, 429, retrySec,
                            "Rate limited by Discord (retry after " + retrySec + "s exceeds 10s cap)");
                    }
                    return;
                }
                Thread.sleep(Math.max(500L, delayMs));
                if (!allowed.getAsBoolean()) {
                    if (entry != null) {
                        deliveryTracker.markSuppressed(entry, "Cancelled, rescheduled, or opted out during retry wait");
                    }
                    return;
                }
                if (entry != null) {
                    deliveryTracker.markAttempt(entry);
                }
                HttpResponse<String> retryRes = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                int retryStatus = retryRes.statusCode();
                if (retryStatus >= 200 && retryStatus < 300) {
                    if (entry != null) {
                        deliveryTracker.markAccepted(entry, retryStatus);
                    }
                    return;
                }
                LOGGER.warn("Discord webhook returned HTTP {} on retry", retryStatus);
                if (entry != null) {
                    if (retryStatus == 429) {
                        int retrySec2 = toRetryAfterSec(parseRetryAfterMs(retryRes));
                        deliveryTracker.markRejected(entry, 429, retrySec2, "Rate limited by Discord on retry");
                    } else {
                        deliveryTracker.markRejected(entry, retryStatus, null,
                            "Discord rejected delivery (HTTP " + retryStatus + ")");
                    }
                }
                return;
            }
            if (retryServerErrors && status >= 500 && status < 600) {
                Thread.sleep(MIN_INTERVAL_MS);
                if (!allowed.getAsBoolean()) {
                    if (entry != null) {
                        deliveryTracker.markSuppressed(entry, "Cancelled, rescheduled, or opted out during retry wait");
                    }
                    return;
                }
                if (entry != null) {
                    deliveryTracker.markAttempt(entry);
                }
                HttpResponse<String> retryRes = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                int retryStatus = retryRes.statusCode();
                if (retryStatus >= 200 && retryStatus < 300) {
                    if (entry != null) {
                        deliveryTracker.markAccepted(entry, retryStatus);
                    }
                    return;
                }
                LOGGER.warn("Discord webhook returned HTTP {} on retry", retryStatus);
                if (entry != null) {
                    if (retryStatus >= 500 && retryStatus < 600) {
                        deliveryTracker.markRejected(entry, retryStatus, null,
                            "Discord server error (HTTP " + retryStatus + ")");
                    } else {
                        deliveryTracker.markRejected(entry, retryStatus, null,
                            "Discord rejected delivery (HTTP " + retryStatus + ")");
                    }
                }
                return;
            }
            LOGGER.warn("Discord webhook returned HTTP {}", status);
            if (entry != null) {
                deliveryTracker.markRejected(entry, status, null,
                    "Discord rejected delivery (HTTP " + status + ")");
            }
        } catch (InterruptedException e) {
            if (entry != null) {
                deliveryTracker.markUnknown(entry, "Server stopped before delivery completed");
            }
            throw e;
        } catch (HttpTimeoutException e) {
            LOGGER.warn("Timed out sending Discord webhook");
            if (entry != null) {
                deliveryTracker.markUnknown(entry, "Request timed out; delivery outcome unknown");
            }
        } catch (Exception e) {
            LOGGER.warn("Failed sending Discord webhook ({})", e.getClass().getSimpleName());
            if (entry != null) {
                deliveryTracker.markUnknown(entry, "Network error; delivery outcome unknown");
            }
        }
    }

    static byte[] buildMultipartBody(String boundary, String payloadJson, String filename, byte[] pngBytes) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(payloadJson.length() + pngBytes.length + 256);
        String part1Header = "--" + boundary + "\r\n"
            + "Content-Disposition: form-data; name=\"payload_json\"\r\n"
            + "Content-Type: application/json; charset=UTF-8\r\n\r\n";
        String part2Header = "\r\n--" + boundary + "\r\n"
            + "Content-Disposition: form-data; name=\"files[0]\"; filename=\"" + filename + "\"\r\n"
            + "Content-Type: image/png\r\n\r\n";
        String closing = "\r\n--" + boundary + "--\r\n";
        out.writeBytes(part1Header.getBytes(StandardCharsets.UTF_8));
        out.writeBytes(payloadJson.getBytes(StandardCharsets.UTF_8));
        out.writeBytes(part2Header.getBytes(StandardCharsets.UTF_8));
        out.writeBytes(pngBytes);
        out.writeBytes(closing.getBytes(StandardCharsets.UTF_8));
        return out.toByteArray();
    }

    private static boolean isPngBytes(byte[] bytes) {
        return bytes != null
            && bytes.length >= 8
            && bytes[0] == (byte) 0x89
            && bytes[1] == 0x50
            && bytes[2] == 0x4E
            && bytes[3] == 0x47;
    }

    private static int toRetryAfterSec(long delayMs) {
        return (int) Math.min(Integer.MAX_VALUE, Math.max(0L, (long) Math.ceil(delayMs / 1000.0)));
    }

    private static long parseRetryAfterMs(HttpResponse<String> res) {
        Long headerMs = parseSecondsToMs(res.headers().firstValue("Retry-After").orElse(null));
        if (headerMs != null) {
            return headerMs;
        }
        String body = res.body();
        if (body != null && !body.isBlank()) {
            try {
                JsonElement parsed = JsonParser.parseString(body);
                if (parsed.isJsonObject()) {
                    JsonObject obj = parsed.getAsJsonObject();
                    if (obj.has("retry_after") && obj.get("retry_after").isJsonPrimitive()) {
                        Long bodyMs = parseSecondsToMs(obj.get("retry_after").getAsString());
                        if (bodyMs != null) {
                            return bodyMs;
                        }
                    }
                }
            } catch (RuntimeException ignored) {
                // Ignore malformed 429 response body and use fallback.
            }
        }
        return 2000L;
    }

    private static Long parseSecondsToMs(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            double sec = Double.parseDouble(raw.trim());
            if (!Double.isFinite(sec) || sec < 0.0) {
                return null;
            }
            double ms = Math.ceil(sec * 1000.0);
            if (ms >= Long.MAX_VALUE) {
                return Long.MAX_VALUE;
            }
            return (long) ms;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private String resolveEffectiveUuid(String uuid, String playerName) {
        String normalized = PlayerAvatarManager.normalizeUuid(uuid);
        if (normalized != null) {
            return normalized;
        }
        String cleanedName = cleanText(playerName, 48);
        if (!isValidMcUsername(cleanedName)) {
            return null;
        }
        PlayerAvatarManager mgr = this.avatarManager;
        return mgr != null ? mgr.resolveUuidByName(cleanedName) : null;
    }

    private String resolveSkinHash(String canonicalUuid) {
        PlayerAvatarManager mgr = this.avatarManager;
        return (mgr != null && canonicalUuid != null) ? mgr.getAvatarHash(canonicalUuid) : null;
    }

    String eventLink(String eventId) {
        WebViewConfig cfg = config;
        if (cfg == null || eventId == null || eventId.isBlank() || !isPublicHttpsUrl(cfg.publicUrl)) return "";
        String base = sanitizePublicBaseUrl(cfg.publicUrl, true);
        if (base == null || base.length() > 1400) return "";
        return base + "?event=" + URLEncoder.encode(eventId, StandardCharsets.UTF_8);
    }

    public static String buildMapDeepLink(WebViewConfig config, String dimension, double x, double z, double zoom) {
        String base = config != null ? sanitizePublicBaseUrl(config.publicUrl, false) : null;
        if (base == null) {
            return null;
        }
        if (dimension == null || dimension.isBlank() || !Double.isFinite(x) || !Double.isFinite(z)) {
            return base;
        }
        String cleanDim = encodeDimensionFragment(dimension.trim());
        double safeZoom = (Double.isFinite(zoom) && zoom > 0.0) ? Math.max(0.01, zoom) : 1.5;
        return base + "#" + cleanDim + "/" + Math.round(x) + "/" + Math.round(z) + "/" + formatZoom(safeZoom);
    }

    static String sanitizePublicBaseUrl(String rawUrl, boolean stripQuery) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return null;
        }
        String trimmed = rawUrl.trim();
        URI uri;
        try {
            uri = URI.create(trimmed);
        } catch (IllegalArgumentException e) {
            return null;
        }
        String scheme = uri.getScheme();
        if ((!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))
            || uri.getHost() == null || uri.getHost().isBlank()) {
            return null;
        }
        int hashIdx = trimmed.indexOf('#');
        String base = hashIdx >= 0 ? trimmed.substring(0, hashIdx) : trimmed;
        if (stripQuery) {
            int queryIdx = base.indexOf('?');
            if (queryIdx >= 0) {
                base = base.substring(0, queryIdx);
            }
        }
        if (base.indexOf('?') < 0) {
            while (base.endsWith("/")) {
                base = base.substring(0, base.length() - 1);
            }
        }
        return base;
    }

    private static String encodeDimensionFragment(String dim) {
        byte[] bytes = dim.getBytes(StandardCharsets.UTF_8);
        StringBuilder sb = new StringBuilder(bytes.length);
        for (byte b : bytes) {
            int ch = b & 0xFF;
            if ((ch >= 'A' && ch <= 'Z')
                || (ch >= 'a' && ch <= 'z')
                || (ch >= '0' && ch <= '9')
                || ch == ':' || ch == '.' || ch == '_' || ch == '-') {
                sb.append((char) ch);
            } else {
                sb.append('%');
                sb.append(Character.toUpperCase(Character.forDigit((ch >>> 4) & 0xF, 16)));
                sb.append(Character.toUpperCase(Character.forDigit(ch & 0xF, 16)));
            }
        }
        return sb.toString();
    }

    private static String formatZoom(double zoom) {
        double rounded = Math.rint(zoom * 100.0) / 100.0;
        if (rounded == Math.rint(rounded)) {
            return Long.toString((long) rounded);
        }
        String formatted = String.format(Locale.ROOT, "%.2f", rounded);
        int end = formatted.length();
        while (end > 0 && formatted.charAt(end - 1) == '0') {
            end--;
        }
        if (end > 0 && formatted.charAt(end - 1) == '.') {
            end--;
        }
        return formatted.substring(0, end);
    }

    public static String resolveAvatarUrl(WebViewConfig cfg, String uuid, String playerName, String skinHash) {
        String canonicalUuid = PlayerAvatarManager.normalizeUuid(uuid);
        String validName = isValidMcUsername(playerName) ? playerName.trim() : null;
        if (canonicalUuid == null && validName == null) {
            return null;
        }

        String publicUrl = cfg != null ? cfg.publicUrl : null;
        if (isPublicHttpsUrl(publicUrl)) {
            String base = sanitizePublicBaseUrl(publicUrl, true);
            if (base != null) {
                if (canonicalUuid != null) {
                    String url = base + "/api/avatar?uuid=" + canonicalUuid;
                    if (skinHash != null && !skinHash.isBlank()) {
                        url += "&v=" + URLEncoder.encode(skinHash.trim(), StandardCharsets.UTF_8);
                    }
                    return url;
                }
                return base + "/api/avatar?name=" + URLEncoder.encode(validName, StandardCharsets.UTF_8);
            }
        }

        // Prefer username over offline-mode v3 UUID on external CDN so real skins resolve on offline servers.
        String id = (canonicalUuid != null && (canonicalUuid.charAt(14) != '3' || validName == null))
            ? canonicalUuid.replace("-", "")
            : URLEncoder.encode(validName, StandardCharsets.UTF_8);
        String url = "https://crafthead.net/helm/" + id + "/128.png";
        if (skinHash != null && !skinHash.isBlank()) {
            url += "#" + URLEncoder.encode(skinHash.trim(), StandardCharsets.UTF_8);
        }
        return url;
    }

    static boolean isPublicHttpsUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return false;
        }
        URI uri;
        try {
            uri = URI.create(rawUrl.trim());
        } catch (IllegalArgumentException e) {
            return false;
        }
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getUserInfo() != null) {
            return false;
        }
        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            return false;
        }
        String lower = host.toLowerCase(Locale.ROOT);
        if ("localhost".equals(lower)
            || lower.endsWith(".localhost")
            || lower.endsWith(".local")
            || lower.endsWith(".internal")
            || lower.endsWith(".lan")
            || lower.endsWith(".home")) {
            return false;
        }
        String unbracketed = (lower.startsWith("[") && lower.endsWith("]"))
            ? lower.substring(1, lower.length() - 1)
            : lower;
        if (unbracketed.contains(":") || IPV4_LITERAL.matcher(unbracketed).matches()) {
            try {
                return PlayerAvatarManager.isPublicAddress(InetAddress.getByName(unbracketed));
            } catch (Exception e) {
                return false;
            }
        }
        return lower.contains(".");
    }

    private static boolean isValidMcUsername(String name) {
        if (name == null || name.isBlank()) {
            return false;
        }
        String trimmed = name.trim();
        return VALID_MC_USERNAME.matcher(trimmed).matches()
            && !NON_PLAYER_NAMES.contains(trimmed.toLowerCase(Locale.ROOT));
    }

    private static String formatDimension(String dim) {
        if ("minecraft:overworld".equals(dim)) return "Overworld";
        if ("minecraft:the_nether".equals(dim)) return "The Nether";
        if ("minecraft:the_end".equals(dim)) return "The End";
        return dim == null ? "Unknown" : dim;
    }

    private static int parseHexColor(String hex, int fallback) {
        if (hex == null || !hex.startsWith("#") || hex.length() != 7) {
            return fallback;
        }
        try {
            return Integer.parseInt(hex.substring(1), 16);
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private static String cleanText(String text, int maxLen) {
        if (text == null) {
            return "";
        }
        String stripped = FORMATTING_CODES.matcher(text).replaceAll("").trim();
        return stripped.length() <= maxLen ? stripped : stripped.substring(0, maxLen);
    }
}
