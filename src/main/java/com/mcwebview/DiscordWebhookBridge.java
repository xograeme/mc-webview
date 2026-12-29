package com.mcwebview;

import static com.mcwebview.DiscordPayloadFormatter.basePayload;
import static com.mcwebview.DiscordPayloadFormatter.buildEmbedPayload;
import static com.mcwebview.DiscordPayloadFormatter.buildMultipartBody;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.net.InetAddress;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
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
    private static final String USER_AGENT = ModUserAgent.value();
    private static final String AVATAR_FILENAME = "avatar.png";
    private static final String ATTACHMENT_AVATAR_URL = "attachment://" + AVATAR_FILENAME;
    private static final String CHAT_TRACKER_KIND = "chat";
    private static final String CHAT_TRACKER_LABEL = "Chat notification";
    private static final String ALERT_TRACKER_KIND = "alert";
    private static final String ALERT_TRACKER_LABEL = "Alert notification";
    private static final String QUEUE_FULL_REASON =
        "Webhook delivery queue is full (" + MAX_QUEUE_CAPACITY + "/" + MAX_QUEUE_CAPACITY + ")";

    enum Channel {
        CHAT,
        EVENT,
        ALERT
    }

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
        EventDeliveryTracker.Entry deliveryEntry,
        Channel channel
    ) {
        WebhookJob(WebViewConfig config, String playerUuid, String playerName, boolean attachAvatar,
                   boolean warmPublicHash, PayloadBuilder builder) {
            this(config, playerUuid, playerName, attachAvatar, warmPublicHash, builder, () -> true, false, null, Channel.CHAT);
        }

        WebhookJob(WebViewConfig config, String playerUuid, String playerName, boolean attachAvatar,
                   boolean warmPublicHash, PayloadBuilder builder, java.util.function.BooleanSupplier allowed) {
            this(config, playerUuid, playerName, attachAvatar, warmPublicHash, builder, allowed, false, null, Channel.CHAT);
        }

        WebhookJob withDeliveryEntry(EventDeliveryTracker.Entry entry) {
            return new WebhookJob(config, playerUuid, playerName, attachAvatar, warmPublicHash,
                builder, allowed, retryServerErrors, entry, channel);
        }
    }

    private static final List<String> ALLOWED_PREFIXES = List.of(
        "https://discord.com/api/webhooks/",
        "https://discordapp.com/api/webhooks/",
        "https://ptb.discord.com/api/webhooks/",
        "https://canary.discord.com/api/webhooks/"
    );

    private final boolean allowLocalTestUrl;
    private final WebhookDispatcher<WebhookJob> queue = new WebhookDispatcher<>(MAX_QUEUE_CAPACITY);
    private final EventDeliveryTracker deliveryTracker = new EventDeliveryTracker();
    private final EventDeliveryTracker chatDeliveryTracker = new EventDeliveryTracker();
    private final EventDeliveryTracker alertDeliveryTracker = new EventDeliveryTracker();
    private final HttpTransport transport;
    private final Sleeper sleeper;

    private volatile WebViewConfig config;
    private volatile PlayerAvatarManager avatarManager;
    private volatile Duration requestTimeout = Duration.ofSeconds(8);
    private volatile boolean running = false;
    private Thread workerThread;

    public DiscordWebhookBridge() {
        this(false);
    }

    public DiscordWebhookBridge(boolean allowLocalTestUrl) {
        this(allowLocalTestUrl, HttpTransport.jdk(), Sleeper.SYSTEM);
    }

    DiscordWebhookBridge(boolean allowLocalTestUrl, HttpTransport transport, Sleeper sleeper) {
        this.allowLocalTestUrl = allowLocalTestUrl;
        this.transport = transport != null ? transport : HttpTransport.jdk();
        this.sleeper = sleeper != null ? sleeper : Sleeper.SYSTEM;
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
        queue.open();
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
        queue.close();
        if (workerThread != null) {
            workerThread.interrupt();
            try {
                workerThread.join(3000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            workerThread = null;
        }
        for (WebhookJob drained : queue.drainAll()) {
            if (drained.deliveryEntry() != null) {
                trackerFor(drained.channel()).markUnknown(drained.deliveryEntry(), "Server stopped before delivery completed");
            }
        }
        deliveryTracker.markAllQueuedUnknown("Server stopped before delivery completed");
        chatDeliveryTracker.markAllQueuedUnknown("Server stopped before delivery completed");
        alertDeliveryTracker.markAllQueuedUnknown("Server stopped before delivery completed");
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
        int depth = queue.size();
        JsonObject root = deliveryTracker.toJson(depth, MAX_QUEUE_CAPACITY);
        root.add("chat", chatDeliveryTracker.toJson(depth, MAX_QUEUE_CAPACITY));
        root.add("alert", alertDeliveryTracker.toJson(depth, MAX_QUEUE_CAPACITY));
        return root;
    }

    public boolean isConfigured() {
        WebViewConfig cfg = this.config;
        if (cfg == null) {
            return false;
        }
        return resolveWebhookUrl(cfg, Channel.CHAT) != null
            || resolveWebhookUrl(cfg, Channel.EVENT) != null
            || (!JsonAlertAdapter.selected(cfg) && resolveWebhookUrl(cfg, Channel.ALERT) != null);
    }

    public boolean isEventConfigured() {
        WebViewConfig cfg = this.config;
        return cfg != null && resolveWebhookUrl(cfg, Channel.EVENT) != null;
    }

    String resolveWebhookUrl(WebViewConfig cfg, Channel channel) {
        if (cfg == null || channel == null) {
            return null;
        }
        if (channel == Channel.ALERT && JsonAlertAdapter.selected(cfg)) return JsonAlertAdapter.endpoint(cfg);
        String override = switch (channel) {
            case CHAT -> cfg.discordChatWebhookUrl;
            case EVENT -> cfg.discordEventWebhookUrl;
            case ALERT -> cfg.discordAlertWebhookUrl;
        };
        if (override != null && !override.isBlank()) {
            String trimmed = override.trim();
            return isValidWebhookUrl(trimmed, allowLocalTestUrl) ? trimmed : null;
        }
        String base = cfg.discordWebhookUrl;
        if (base == null || base.isBlank()) {
            return null;
        }
        String trimmed = base.trim();
        return isValidWebhookUrl(trimmed, allowLocalTestUrl) ? trimmed : null;
    }

    private boolean isChannelConfigured(WebViewConfig cfg, Channel channel) {
        return resolveWebhookUrl(cfg, channel) != null;
    }

    public void sendServerLifecycle(String serverName, boolean started) {
        WebViewConfig cfg = this.config;
        if (cfg == null || !cfg.discordSendServerLifecycle || !isChannelConfigured(cfg, Channel.CHAT)) {
            return;
        }
        String title = started ? "Server Online" : "Server Stopping";
        String desc = cleanText(serverName, 80) + (started ? " is now online." : " is shutting down.");
        String payload = buildEmbedPayload(title, desc, started ? 0x22C55E : 0x64748B, null, sanitizePublicBaseUrl(cfg.publicUrl, false));
        enqueueJob(new WebhookJob(cfg, null, null, false, false, (c, u, h, a) -> payload));
    }

    public void sendChat(String playerName, String uuid, String message) {
        WebViewConfig cfg = this.config;
        if (cfg == null || !cfg.discordSendChat || !isChannelConfigured(cfg, Channel.CHAT)) {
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
        if (cfg == null || !cfg.discordSendJoinLeave || !isChannelConfigured(cfg, Channel.CHAT)) {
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
        if (cfg == null || !cfg.discordSendDeaths || !isChannelConfigured(cfg, Channel.CHAT)) {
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
        if (cfg == null || !cfg.discordSendAdvancements || !isChannelConfigured(cfg, Channel.CHAT)) {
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
        if (cfg == null || !cfg.discordSendPins || pin == null || !isChannelConfigured(cfg, Channel.CHAT)) {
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
        WebViewConfig cfg = this.config;
        if (cfg == null || !isChannelConfigured(cfg, Channel.CHAT)) {
            return false;
        }
        String desc = "Webhook connected for **" + cleanText(serverName, 80) + "**.";
        String validUrl = cfg != null ? sanitizePublicBaseUrl(cfg.publicUrl, false) : null;
        String payload = buildEmbedPayload("MC WebView Test", desc, 0x38BDF8, null, validUrl);
        return enqueueJob(new WebhookJob(cfg, null, null, false, false, (c, u, h, a) -> payload));
    }

    boolean sendServerAlert(String title, String detail, boolean recovered, java.util.function.BooleanSupplier allowed) {
        WebViewConfig cfg = this.config;
        if (!running || cfg == null || !isChannelConfigured(cfg, Channel.ALERT) || !allowed.getAsBoolean()) return false;
        String heading = "MC WebView · " + (recovered ? "Recovered · " : "") + title;
        return enqueueJob(new WebhookJob(cfg, null, null, false, false,
            (c, u, h, a) -> JsonAlertAdapter.selected(c) ? JsonAlertAdapter.payload(c, heading, detail)
                : buildEmbedPayload(heading, detail, recovered ? 0x22C55E : 0xF59E0B, null, null),
            allowed, false, null, Channel.ALERT));
    }

    boolean sendEventNotice(String message, java.util.function.BooleanSupplier allowed) {
        return sendEventNotice("event", "Event notice", message, allowed);
    }

    boolean sendEventNotice(String kind, String label, String message, java.util.function.BooleanSupplier allowed) {
        return queueEventNotice(kind, label, message, allowed).queued();
    }

    record NoticeSendResult(boolean queued, String entryId) {}

    NoticeSendResult queueEventNotice(String kind, String label, String message, java.util.function.BooleanSupplier allowed) {
        WebViewConfig cfg = this.config;
        if (!running || cfg == null || !isChannelConfigured(cfg, Channel.EVENT)
            || message == null || message.isBlank() || message.length() > 2000) return new NoticeSendResult(false, null);
        JsonObject root = basePayload();
        root.addProperty("content", cleanText(message, 2000));
        String payload = GSON.toJson(root);
        // Record queued before offering so the worker never observes a job without a delivery entry.
        EventDeliveryTracker.Entry entry = deliveryTracker.recordQueued(kind, label);
        // Check eligibility on dispatch and retry, after the caller commits reminder history.
        WebhookJob job = new WebhookJob(cfg, null, null, false, false, (c, u, h, a) -> payload, allowed, true, entry, Channel.EVENT);
        if (!offerJob(WebhookDispatcher.Lane.EVENT, job)) {
            deliveryTracker.markRejectedQueueFull(entry, QUEUE_FULL_REASON);
            return new NoticeSendResult(false, entry.id);
        }
        if (!running && queue.remove(job)) {
            deliveryTracker.markUnknown(entry, "Server stopped before delivery completed");
            return new NoticeSendResult(false, entry.id);
        }
        return new NoticeSendResult(true, entry.id);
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

    private boolean enqueueJob(WebhookJob job) {
        WebViewConfig cfg = this.config;
        if (!running || cfg == null || !isChannelConfigured(cfg, job.channel())) {
            return false;
        }
        WebhookJob tracked = attachLaneEntry(job);
        WebhookDispatcher.Lane lane = job.channel() == Channel.ALERT ? WebhookDispatcher.Lane.ALERT : WebhookDispatcher.Lane.CHAT;
        if (!offerJob(lane, tracked)) {
            markRejectedQueueFull(tracked);
            return false;
        }
        if (!running && queue.remove(tracked)) {
            trackerFor(tracked.channel()).markUnknown(tracked.deliveryEntry(), "Server stopped before delivery completed");
            return false;
        }
        return true;
    }

    private EventDeliveryTracker trackerFor(Channel channel) {
        if (channel == Channel.CHAT) {
            return chatDeliveryTracker;
        }
        if (channel == Channel.ALERT) {
            return alertDeliveryTracker;
        }
        return deliveryTracker;
    }

    private WebhookJob attachLaneEntry(WebhookJob job) {
        if (job.deliveryEntry() != null) {
            return job;
        }
        boolean alert = job.channel() == Channel.ALERT;
        EventDeliveryTracker.Entry entry = trackerFor(job.channel()).recordQueued(
            alert ? ALERT_TRACKER_KIND : CHAT_TRACKER_KIND,
            alert ? ALERT_TRACKER_LABEL : CHAT_TRACKER_LABEL
        );
        return job.withDeliveryEntry(entry);
    }

    private void markRejectedQueueFull(WebhookJob job) {
        if (job.deliveryEntry() != null) {
            trackerFor(job.channel()).markRejectedQueueFull(job.deliveryEntry(), QUEUE_FULL_REASON);
        }
    }

    private boolean offerJob(WebhookDispatcher.Lane lane, WebhookJob job) {
        WebhookDispatcher.OfferResult<WebhookJob> result = queue.offer(lane, job);
        WebhookJob evicted = result.evicted();
        if (evicted != null && evicted.deliveryEntry() != null) {
            trackerFor(evicted.channel()).markRejectedQueueFull(evicted.deliveryEntry(),
                "Evicted from full Webhook delivery queue");
        }
        return result.accepted();
    }

    private void runWorkerLoop() {
        while (running) {
            try {
                WebhookJob job = queue.poll(500, TimeUnit.MILLISECONDS);
                if (job == null) {
                    continue;
                }
                dispatchJob(job);
                sleeper.sleep(MIN_INTERVAL_MS);
            } catch (InterruptedException e) {
                if (!running) {
                    break;
                }
                Thread.currentThread().interrupt();
            } catch (Exception e) {
                LOGGER.warn("Unexpected error in Webhook worker ({})", e.getClass().getSimpleName());
            }
        }
    }

    private void dispatchJob(WebhookJob job) throws InterruptedException {
        EventDeliveryTracker.Entry entry = job.deliveryEntry();
        EventDeliveryTracker tracker = trackerFor(job.channel());
        if (!job.allowed().getAsBoolean()) {
            if (entry != null) {
                tracker.markSuppressed(entry, "Cancelled, rescheduled, or opted out before send");
            }
            return;
        }
        WebViewConfig activeCfg = this.config;
        WebViewConfig payloadCfg = job.channel() == Channel.ALERT || job.config() == null ? activeCfg : job.config();
        String webhookUrl = resolveWebhookUrl(activeCfg, job.channel());
        if (webhookUrl == null) {
            if (entry != null) {
                tracker.markRejected(entry, null, null, "Webhook is not configured");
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
                tracker.markUnknown(entry, "Server stopped before delivery completed");
            }
            throw new InterruptedException();
        }

        String skinHash = resolveSkinHash(resolvedUuid);
        String payload = job.builder().build(payloadCfg, resolvedUuid, skinHash, avatarPng != null);
        if (payload == null || payload.isBlank()) {
            if (entry != null) {
                tracker.markRejected(entry, null, null, "Empty notification payload");
            }
            return;
        }
        postToDiscord(webhookUrl, payload, avatarPng, job.allowed(), job.retryServerErrors(), entry, tracker);
    }

    void postToDiscord(String webhookUrl, String payload, byte[] avatarPng,
                       java.util.function.BooleanSupplier allowed,
                       boolean retryServerErrors,
                       EventDeliveryTracker.Entry entry) throws InterruptedException {
        postToDiscord(webhookUrl, payload, avatarPng, allowed, retryServerErrors, entry, deliveryTracker);
    }

    private void postToDiscord(String webhookUrl, String payload, byte[] avatarPng,
                       java.util.function.BooleanSupplier allowed,
                       boolean retryServerErrors,
                       EventDeliveryTracker.Entry entry,
                       EventDeliveryTracker tracker) throws InterruptedException {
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

            URI uri = URI.create(webhookUrl);
            Map<String, String> headers = new LinkedHashMap<>();
            headers.put("Content-Type", contentType);
            headers.put("User-Agent", USER_AGENT);
            HttpTransport.Request req = new HttpTransport.Request("POST", uri, headers, body, requestTimeout);

            if (!allowed.getAsBoolean()) {
                if (entry != null) {
                    tracker.markSuppressed(entry, "Cancelled, rescheduled, or opted out before send");
                }
                return;
            }
            if (entry != null) {
                tracker.markAttempt(entry);
            }
            HttpTransport.Response res = transport.send(req);
            int status = res.statusCode();
            if (status >= 200 && status < 300) {
                if (entry != null) {
                    tracker.markAccepted(entry, status);
                }
                return;
            }
            if (status == 429) {
                long delayMs = parseRetryAfterMs(res);
                int retrySec = toRetryAfterSec(delayMs);
                if (delayMs > MAX_RETRY_AFTER_MS) {
                    LOGGER.warn("Webhook rate limited (retry after {}s exceeds {}s cap)",
                        retrySec, MAX_RETRY_AFTER_MS / 1000L);
                    if (entry != null) {
                        tracker.markRejected(entry, 429, retrySec,
                            "Rate limited by receiver (retry after " + retrySec + "s exceeds 10s cap)");
                    }
                    return;
                }
                sleeper.sleep(Math.max(500L, delayMs));
                if (!allowed.getAsBoolean()) {
                    if (entry != null) {
                        tracker.markSuppressed(entry, "Cancelled, rescheduled, or opted out during retry wait");
                    }
                    return;
                }
                if (entry != null) {
                    tracker.markAttempt(entry);
                }
                HttpTransport.Response retryRes = transport.send(req);
                int retryStatus = retryRes.statusCode();
                if (retryStatus >= 200 && retryStatus < 300) {
                    if (entry != null) {
                        tracker.markAccepted(entry, retryStatus);
                    }
                    return;
                }
                LOGGER.warn("Webhook returned HTTP {} on retry", retryStatus);
                if (entry != null) {
                    if (retryStatus == 429) {
                        int retrySec2 = toRetryAfterSec(parseRetryAfterMs(retryRes));
                        tracker.markRejected(entry, 429, retrySec2, "Rate limited by receiver on retry");
                    } else {
                        tracker.markRejected(entry, retryStatus, null,
                            "Receiver rejected delivery (HTTP " + retryStatus + ")");
                    }
                }
                return;
            }
            if (retryServerErrors && status >= 500 && status < 600) {
                sleeper.sleep(MIN_INTERVAL_MS);
                if (!allowed.getAsBoolean()) {
                    if (entry != null) {
                        tracker.markSuppressed(entry, "Cancelled, rescheduled, or opted out during retry wait");
                    }
                    return;
                }
                if (entry != null) {
                    tracker.markAttempt(entry);
                }
                HttpTransport.Response retryRes = transport.send(req);
                int retryStatus = retryRes.statusCode();
                if (retryStatus >= 200 && retryStatus < 300) {
                    if (entry != null) {
                        tracker.markAccepted(entry, retryStatus);
                    }
                    return;
                }
                LOGGER.warn("Webhook returned HTTP {} on retry", retryStatus);
                if (entry != null) {
                    if (retryStatus >= 500 && retryStatus < 600) {
                        tracker.markRejected(entry, retryStatus, null,
                            "Receiver server error (HTTP " + retryStatus + ")");
                    } else {
                        tracker.markRejected(entry, retryStatus, null,
                            "Receiver rejected delivery (HTTP " + retryStatus + ")");
                    }
                }
                return;
            }
            LOGGER.warn("Webhook returned HTTP {}", status);
            if (entry != null) {
                tracker.markRejected(entry, status, null,
                    "Receiver rejected delivery (HTTP " + status + ")");
            }
        } catch (InterruptedException e) {
            if (entry != null) {
                tracker.markUnknown(entry, "Server stopped before delivery completed");
            }
            throw e;
        } catch (HttpTimeoutException e) {
            LOGGER.warn("Timed out sending webhook");
            if (entry != null) {
                tracker.markUnknown(entry, "Request timed out; delivery outcome unknown");
            }
        } catch (Exception e) {
            LOGGER.warn("Failed sending webhook ({})", e.getClass().getSimpleName());
            if (entry != null) {
                tracker.markUnknown(entry, "Network error; delivery outcome unknown");
            }
        }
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

    private static long parseRetryAfterMs(HttpTransport.Response res) {
        Long headerMs = parseSecondsToMs(res.header("Retry-After"));
        if (headerMs != null) {
            return headerMs;
        }
        String body = res.bodyText();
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
