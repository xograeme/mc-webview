package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.server.MinecraftServer;
import net.minecraft.text.Text;
import net.minecraft.util.Formatting;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;

/**
 * Optional two-way Discord -> Minecraft chat relay over Discord Gateway v10 using JDK WebSocket.
 * Requires a bot token with Message Content Intent enabled and a target channel ID.
 */
public final class DiscordGatewayBridge {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final URI GATEWAY_URI = URI.create("wss://gateway.discord.gg/?v=10&encoding=json");
    private static final int GATEWAY_INTENTS = 33281; // GUILDS (1) | GUILD_MESSAGES (512) | MESSAGE_CONTENT (32768)
    private static final int MAX_CONTENT_LENGTH = 256;
    private static final int MAX_AUTHOR_LENGTH = 40;
    private static final long MIN_RECONNECT_MS = 3_000L;
    private static final long MAX_RECONNECT_MS = 60_000L;
    private static final Pattern CONTROL_CHARS = Pattern.compile("[\\r\\n\\t\\p{Cntrl}]+");

    public record RelayMessage(String author, String content) {}

    private final HttpClient httpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(10))
        .build();
    private final AtomicInteger lastSeq = new AtomicInteger(-1);
    private final AtomicLong generation = new AtomicLong(0);

    private volatile WebViewConfig config;
    private volatile MinecraftServer server;
    private volatile ActivityTracker activityTracker;
    private volatile boolean running = false;
    private volatile boolean connected = false;
    private volatile WebSocket activeSocket;
    private ScheduledExecutorService scheduler;
    private ScheduledFuture<?> heartbeatTask;
    private ScheduledFuture<?> reconnectTask;
    private long reconnectDelayMs = MIN_RECONNECT_MS;

    public synchronized void start(MinecraftServer server, ActivityTracker activityTracker, WebViewConfig config) {
        stop();
        this.server = server;
        this.activityTracker = activityTracker;
        this.config = config;
        this.running = true;
        this.reconnectDelayMs = MIN_RECONNECT_MS;
        this.scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "mc-webview-discord-gateway");
            t.setDaemon(true);
            return t;
        });
        if (isConfigured(config)) {
            connectAsync(generation.incrementAndGet());
        }
    }

    public synchronized void updateConfig(WebViewConfig config) {
        this.config = config;
        if (!running) {
            return;
        }
        long gen = generation.incrementAndGet();
        closeSocketAndTimers();
        this.reconnectDelayMs = MIN_RECONNECT_MS;
        if (isConfigured(config)) {
            connectAsync(gen);
        }
    }

    public synchronized void stop() {
        this.running = false;
        this.connected = false;
        generation.incrementAndGet();
        closeSocketAndTimers();
        if (scheduler != null) {
            scheduler.shutdownNow();
            scheduler = null;
        }
        this.server = null;
        this.activityTracker = null;
    }

    public boolean isConfigured() {
        return isConfigured(this.config);
    }

    public boolean isConnected() {
        return connected && isConfigured();
    }

    public static boolean isConfigured(WebViewConfig cfg) {
        return cfg != null
            && cfg.discordRelayToMinecraft
            && cfg.discordBotToken != null && !cfg.discordBotToken.isBlank()
            && cfg.discordChannelId != null && !cfg.discordChannelId.isBlank();
    }

    public static RelayMessage parseRelayMessage(String rawJson, String targetChannelId) {
        if (rawJson == null || rawJson.isBlank() || targetChannelId == null || targetChannelId.isBlank()) {
            return null;
        }
        JsonObject root;
        try {
            JsonElement parsed = JsonParser.parseString(rawJson);
            if (!parsed.isJsonObject()) {
                return null;
            }
            root = parsed.getAsJsonObject();
        } catch (Exception ignored) {
            return null;
        }
        if (getInt(root, "op", -1) != 0) {
            return null;
        }
        if (!"MESSAGE_CREATE".equals(getString(root, "t"))) {
            return null;
        }
        JsonObject d = getObject(root, "d");
        if (d == null) {
            return null;
        }
        if (!targetChannelId.trim().equals(getString(d, "channel_id"))) {
            return null;
        }
        if (d.has("webhook_id") && !d.get("webhook_id").isJsonNull()) {
            return null;
        }
        JsonObject authorObj = getObject(d, "author");
        if (authorObj == null) {
            return null;
        }
        if (authorObj.has("bot") && authorObj.get("bot").isJsonPrimitive() && authorObj.get("bot").getAsBoolean()) {
            return null;
        }

        JsonObject memberObj = getObject(d, "member");
        String author = firstNonBlank(
            memberObj != null ? getString(memberObj, "nick") : null,
            getString(authorObj, "global_name"),
            getString(authorObj, "username"),
            "Discord"
        );
        author = truncate(CONTROL_CHARS.matcher(author).replaceAll(" ").trim(), MAX_AUTHOR_LENGTH);
        if (author.isEmpty()) {
            author = "Discord";
        }

        String rawContent = getString(d, "content");
        String clean = rawContent == null ? "" : CONTROL_CHARS.matcher(rawContent).replaceAll(" ").trim();
        if (clean.isEmpty()) {
            JsonElement att = d.get("attachments");
            if (att != null && att.isJsonArray() && !att.getAsJsonArray().isEmpty()) {
                clean = "[attachment]";
            } else {
                return null;
            }
        }
        clean = truncate(clean, MAX_CONTENT_LENGTH);
        return new RelayMessage(author, clean);
    }

    private void connectAsync(long gen) {
        if (!running || gen != generation.get()) {
            return;
        }
        lastSeq.set(-1);
        httpClient.newWebSocketBuilder()
            .connectTimeout(Duration.ofSeconds(10))
            .buildAsync(GATEWAY_URI, new GatewayListener(gen))
            .whenComplete((ws, err) -> {
                if (err != null) {
                    if (gen == generation.get() && running) {
                        LOGGER.warn("Discord gateway connect failed: {}", err.getMessage());
                        scheduleReconnect(gen);
                    }
                    return;
                }
                if (gen != generation.get() || !running) {
                    ws.abort();
                    return;
                }
                this.activeSocket = ws;
            });
    }

    private synchronized void closeSocketAndTimers() {
        this.connected = false;
        if (heartbeatTask != null) {
            heartbeatTask.cancel(false);
            heartbeatTask = null;
        }
        if (reconnectTask != null) {
            reconnectTask.cancel(false);
            reconnectTask = null;
        }
        WebSocket ws = this.activeSocket;
        this.activeSocket = null;
        if (ws != null) {
            try {
                ws.sendClose(WebSocket.NORMAL_CLOSURE, "closing");
            } catch (Exception ignored) {
                ws.abort();
            }
        }
    }

    private synchronized void scheduleReconnect(long gen) {
        this.connected = false;
        if (heartbeatTask != null) {
            heartbeatTask.cancel(false);
            heartbeatTask = null;
        }
        if (!running || gen != generation.get() || !isConfigured(this.config) || scheduler == null || scheduler.isShutdown()) {
            return;
        }
        if (reconnectTask != null) {
            reconnectTask.cancel(false);
        }
        long delay = reconnectDelayMs;
        reconnectDelayMs = Math.min(MAX_RECONNECT_MS, reconnectDelayMs * 2);
        reconnectTask = scheduler.schedule(() -> connectAsync(gen), delay, TimeUnit.MILLISECONDS);
    }

    private void handleGatewayPayload(WebSocket ws, long gen, String rawJson) {
        if (!running || gen != generation.get()) {
            return;
        }
        WebViewConfig cfg = this.config;
        if (!isConfigured(cfg)) {
            return;
        }
        JsonObject root;
        try {
            JsonElement parsed = JsonParser.parseString(rawJson);
            if (!parsed.isJsonObject()) {
                return;
            }
            root = parsed.getAsJsonObject();
        } catch (Exception ignored) {
            return;
        }

        if (root.has("s") && root.get("s").isJsonPrimitive() && root.get("s").getAsJsonPrimitive().isNumber()) {
            lastSeq.set(root.get("s").getAsInt());
        }

        int op = getInt(root, "op", -1);
        switch (op) {
            case 10 -> { // HELLO
                JsonObject d = getObject(root, "d");
                long intervalMs = d != null ? Math.max(5_000L, getLong(d, "heartbeat_interval", 41_250L)) : 41_250L;
                startHeartbeat(ws, gen, intervalMs);
                sendIdentify(ws, cfg.discordBotToken.trim());
            }
            case 1 -> sendHeartbeat(ws); // Heartbeat request
            case 7, 9 -> { // Reconnect / Invalid Session
                try {
                    ws.sendClose(WebSocket.NORMAL_CLOSURE, "reconnect");
                } catch (Exception ignored) {
                    ws.abort();
                }
                scheduleReconnect(gen);
            }
            case 0 -> { // DISPATCH
                String type = getString(root, "t");
                if ("READY".equals(type)) {
                    this.connected = true;
                    this.reconnectDelayMs = MIN_RECONNECT_MS;
                    LOGGER.info("MC WebView Discord chat relay connected (channel: {})", cfg.discordChannelId);
                    return;
                }
                RelayMessage msg = parseRelayMessage(rawJson, cfg.discordChannelId);
                if (msg != null) {
                    broadcastToMinecraft(msg, cfg);
                }
            }
            default -> {}
        }
    }

    private synchronized void startHeartbeat(WebSocket ws, long gen, long intervalMs) {
        if (heartbeatTask != null) {
            heartbeatTask.cancel(false);
        }
        if (scheduler == null || scheduler.isShutdown()) {
            return;
        }
        heartbeatTask = scheduler.scheduleAtFixedRate(() -> {
            if (!running || gen != generation.get()) {
                return;
            }
            sendHeartbeat(ws);
        }, intervalMs / 2, intervalMs, TimeUnit.MILLISECONDS);
    }

    private void sendHeartbeat(WebSocket ws) {
        int seq = lastSeq.get();
        String payload = seq >= 0 ? "{\"op\":1,\"d\":" + seq + "}" : "{\"op\":1,\"d\":null}";
        try {
            ws.sendText(payload, true);
        } catch (Exception ignored) {
            // Close/error callbacks handle reconnect
        }
    }

    private void sendIdentify(WebSocket ws, String token) {
        JsonObject props = new JsonObject();
        props.addProperty("os", "linux");
        props.addProperty("browser", "mc-webview");
        props.addProperty("device", "mc-webview");

        JsonObject d = new JsonObject();
        d.addProperty("token", token);
        d.addProperty("intents", GATEWAY_INTENTS);
        d.add("properties", props);

        JsonObject identify = new JsonObject();
        identify.addProperty("op", 2);
        identify.add("d", d);
        try {
            ws.sendText(identify.toString(), true);
        } catch (Exception e) {
            LOGGER.warn("Failed sending Discord gateway IDENTIFY: {}", e.getMessage());
        }
    }

    private void broadcastToMinecraft(RelayMessage msg, WebViewConfig cfg) {
        MinecraftServer mc = this.server;
        if (mc == null) {
            return;
        }
        ActivityTracker tracker = this.activityTracker;
        mc.execute(() -> {
            Text chatLine = Text.literal("[Discord] ").formatted(Formatting.BLUE)
                .append(Text.literal(msg.author() + ": ").formatted(Formatting.WHITE))
                .append(Text.literal(msg.content()).formatted(Formatting.GRAY));
            mc.getPlayerManager().broadcast(chatLine, false);
            if (tracker != null && cfg.enableActivityFeed) {
                tracker.recordRawEvent("chat", "[Discord] " + msg.author(), "", msg.content(), null, null, null, null);
            }
        });
    }

    private final class GatewayListener implements WebSocket.Listener {
        private final long gen;
        private final StringBuilder buffer = new StringBuilder();

        GatewayListener(long gen) {
            this.gen = gen;
        }

        @Override
        public void onOpen(WebSocket ws) {
            ws.request(1);
        }

        @Override
        public CompletionStage<?> onText(WebSocket ws, CharSequence data, boolean last) {
            buffer.append(data);
            if (last) {
                String payload = buffer.toString();
                buffer.setLength(0);
                handleGatewayPayload(ws, gen, payload);
            }
            ws.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onPing(WebSocket ws, ByteBuffer message) {
            ws.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onClose(WebSocket ws, int statusCode, String reason) {
            if (gen == generation.get() && running) {
                scheduleReconnect(gen);
            }
            return null;
        }

        @Override
        public void onError(WebSocket ws, Throwable error) {
            if (gen == generation.get() && running) {
                LOGGER.warn("Discord gateway error: {}", error != null ? error.getMessage() : "unknown");
                scheduleReconnect(gen);
            }
        }
    }

    private static JsonObject getObject(JsonObject obj, String key) {
        JsonElement el = obj.get(key);
        return (el != null && el.isJsonObject()) ? el.getAsJsonObject() : null;
    }

    private static String getString(JsonObject obj, String key) {
        JsonElement el = obj.get(key);
        return (el != null && el.isJsonPrimitive()) ? el.getAsString() : null;
    }

    private static int getInt(JsonObject obj, String key, int def) {
        JsonElement el = obj.get(key);
        if (el != null && el.isJsonPrimitive()) {
            try {
                return el.getAsInt();
            } catch (Exception ignored) {
                return def;
            }
        }
        return def;
    }

    private static long getLong(JsonObject obj, String key, long def) {
        JsonElement el = obj.get(key);
        if (el != null && el.isJsonPrimitive()) {
            try {
                return el.getAsLong();
            } catch (Exception ignored) {
                return def;
            }
        }
        return def;
    }

    private static String firstNonBlank(String... candidates) {
        for (String s : candidates) {
            if (s != null && !s.isBlank()) {
                return s.trim();
            }
        }
        return "";
    }

    private static String truncate(String s, int maxLen) {
        return s.length() <= maxLen ? s : s.substring(0, maxLen);
    }
}
