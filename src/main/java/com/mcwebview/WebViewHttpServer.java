package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import net.minecraft.registry.RegistryKey;
import net.minecraft.registry.RegistryKeys;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.Identifier;
import net.minecraft.world.World;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

public final class WebViewHttpServer {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final Gson GSON = new GsonBuilder().create();
    private static final String RESOURCE_PREFIX = "/assets/mcwebview/web/";
    private static final int MAX_PIN_BODY_BYTES = 16 * 1024;

    private final ServerStateSnapshotter snapshotter;
    private final TerrainTileManager tileManager;
    private final PinStore pinStore;
    private final ServerOpsTracker opsTracker;
    private final DiscordWebhookBridge discordBridge;
    private final PlayerAvatarManager avatarManager;
    private final CommunityHub community;
    private final TourProgressStore tourProgressStore;
    private final PlayerAccessManager playerAccessManager;
    private final Map<String, StaticAsset> staticAssets = new ConcurrentHashMap<>();

    private HttpServer server;
    private ExecutorService executor;
    private volatile WebViewConfig activeConfig;
    private volatile OpsExperiments experiments;
    private volatile ExtendedHistory history;
    private volatile MinecraftServer minecraftServer;

    private record StaticAsset(byte[] bytes, String contentType) {}

    public WebViewHttpServer(ServerStateSnapshotter snapshotter, TerrainTileManager tileManager) {
        this(snapshotter, tileManager, null, null, null, null);
    }

    public WebViewHttpServer(ServerStateSnapshotter snapshotter, TerrainTileManager tileManager, PinStore pinStore) {
        this(snapshotter, tileManager, pinStore, null, null, null);
    }

    public WebViewHttpServer(
        ServerStateSnapshotter snapshotter,
        TerrainTileManager tileManager,
        PinStore pinStore,
        ServerOpsTracker opsTracker
    ) {
        this(snapshotter, tileManager, pinStore, opsTracker, null, null);
    }

    public WebViewHttpServer(
        ServerStateSnapshotter snapshotter,
        TerrainTileManager tileManager,
        PinStore pinStore,
        ServerOpsTracker opsTracker,
        DiscordWebhookBridge discordBridge
    ) {
        this(snapshotter, tileManager, pinStore, opsTracker, discordBridge, null);
    }

    public WebViewHttpServer(
        ServerStateSnapshotter snapshotter,
        TerrainTileManager tileManager,
        PinStore pinStore,
        ServerOpsTracker opsTracker,
        DiscordWebhookBridge discordBridge,
        PlayerAvatarManager avatarManager
    ) {
        this(snapshotter, tileManager, pinStore, opsTracker, discordBridge, avatarManager, new CommunityHub());
    }

    public WebViewHttpServer(
        ServerStateSnapshotter snapshotter,
        TerrainTileManager tileManager,
        PinStore pinStore,
        ServerOpsTracker opsTracker,
        DiscordWebhookBridge discordBridge,
        PlayerAvatarManager avatarManager,
        CommunityHub community
    ) {
        this(snapshotter, tileManager, pinStore, opsTracker, discordBridge, avatarManager, community, null);
    }

    public WebViewHttpServer(
        ServerStateSnapshotter snapshotter,
        TerrainTileManager tileManager,
        PinStore pinStore,
        ServerOpsTracker opsTracker,
        DiscordWebhookBridge discordBridge,
        PlayerAvatarManager avatarManager,
        CommunityHub community,
        TourProgressStore tourProgressStore
    ) {
        this(
            snapshotter,
            tileManager,
            pinStore,
            opsTracker,
            discordBridge,
            avatarManager,
            community,
            tourProgressStore,
            new PlayerAccessManager(snapshotter)
        );
    }

    public WebViewHttpServer(
        ServerStateSnapshotter snapshotter,
        TerrainTileManager tileManager,
        PinStore pinStore,
        ServerOpsTracker opsTracker,
        DiscordWebhookBridge discordBridge,
        PlayerAvatarManager avatarManager,
        CommunityHub community,
        TourProgressStore tourProgressStore,
        PlayerAccessManager playerAccessManager
    ) {
        this.snapshotter = snapshotter;
        this.tileManager = tileManager;
        this.pinStore = pinStore;
        this.opsTracker = opsTracker;
        this.discordBridge = discordBridge;
        this.avatarManager = avatarManager;
        this.community = community != null ? community : new CommunityHub();
        this.tourProgressStore = tourProgressStore;
        this.playerAccessManager = playerAccessManager != null
            ? playerAccessManager
            : new PlayerAccessManager(snapshotter);
        loadStaticAssets();
    }

    public void setMinecraftServer(MinecraftServer minecraftServer) {
        this.minecraftServer = minecraftServer;
        if (playerAccessManager != null) {
            playerAccessManager.setMinecraftServer(minecraftServer);
        }
    }

    private void loadStaticAssets() {
        registerAsset("index.html", "text/html; charset=utf-8");
        registerAsset("style.css", "text/css; charset=utf-8");
        registerAsset("app.js", "application/javascript; charset=utf-8");
        registerAsset("admin.html", "text/html; charset=utf-8");
        registerAsset("admin.js", "application/javascript; charset=utf-8");
    }

    private void registerAsset(String fileName, String contentType) {
        String resourcePath = RESOURCE_PREFIX + fileName;
        try (InputStream in = WebViewHttpServer.class.getResourceAsStream(resourcePath)) {
            if (in == null) {
                LOGGER.warn("Missing web asset resource: {}", resourcePath);
                return;
            }
            staticAssets.put(fileName, new StaticAsset(in.readAllBytes(), contentType));
        } catch (IOException e) {
            LOGGER.error("Failed to load web asset resource: {}", resourcePath, e);
        }
    }

    public void start(WebViewConfig config) throws IOException {
        start(config, McWebViewMod.getConfigPath().resolveSibling("mcwebview-experiments.json"));
    }

    synchronized void start(WebViewConfig config, Path experimentFile) throws IOException {
        stop();
        this.activeConfig = config;
        history = new ExtendedHistory(experimentFile.resolveSibling("mcwebview-history-v1.bin"));
        try {
            experiments = new OpsExperiments(experimentFile);
        } catch (IOException ex) {
            experiments = null;
            LOGGER.warn("Experiment settings unavailable. Experiments disabled until reload.", ex);
        }

        InetSocketAddress bindAddress = new InetSocketAddress(config.host, config.port);
        HttpServer httpServer = HttpServer.create(bindAddress, 64);

        httpServer.createContext("/api/status", this::handleApiStatus);
        httpServer.createContext("/api/tiles", this::handleApiTile);
        httpServer.createContext("/api/coverage", this::handleApiCoverage);
        httpServer.createContext("/api/avatar", this::handleApiAvatar);
        httpServer.createContext("/api/inspect", this::handleApiInspect);
        httpServer.createContext("/api/pins", this::handleApiPins);
        httpServer.createContext("/api/collections", this::handleApiCollections);
        httpServer.createContext("/api/community", this::handleApiCommunity);
        httpServer.createContext("/api/admin/community", this::handleApiAdminCommunity);
        httpServer.createContext("/api/admin/tour-progress", this::handleApiAdminTourProgress);
        httpServer.createContext("/api/admin/access", this::handleApiAdminAccess);
        httpServer.createContext("/api/admin/portal-pairs", this::handleApiPortalPairs);
        httpServer.createContext("/api/admin/metrics", this::handleApiAdminMetrics);
        httpServer.createContext("/api/admin/players", this::handleApiAdminPlayers);
        httpServer.createContext("/api/admin/player-session", this::handleApiAdminPlayerSession);
        httpServer.createContext("/api/admin/diagnostics", this::handleApiAdminDiagnostics);
        httpServer.createContext("/api/admin/experiments", this::handleApiAdminExperiments);
        httpServer.createContext("/api/admin/history", this::handleApiAdminHistory);
        httpServer.createContext("/api/admin/incidents", this::handleApiAdminIncidents);
        httpServer.createContext("/api/admin/alerts/test", this::handleApiAdminAlertTest);
        httpServer.createContext("/api/admin/chunk-activity", this::handleApiAdminChunkActivity);
        httpServer.createContext("/api/admin/render", this::handleApiAdminRender);
        httpServer.createContext("/api/admin/discord/test", this::handleApiAdminDiscordTest);
        httpServer.createContext("/", this::handleStatic);

        AtomicInteger threadId = new AtomicInteger(1);
        ExecutorService pool = Executors.newFixedThreadPool(4, r -> {
            Thread t = new Thread(r, "mc-webview-http-" + threadId.getAndIncrement());
            t.setDaemon(true);
            return t;
        });
        httpServer.setExecutor(pool);
        httpServer.start();

        this.server = httpServer;
        this.executor = pool;
        syncExperiments();
        LOGGER.info("MC WebView dashboard listening on http://{}:{}", config.host, config.port);
    }

    public synchronized void stop() {
        if (opsTracker != null) opsTracker.playerSessions.configure(false);
        if (opsTracker != null) opsTracker.alerts.configure(java.util.Set.of(), null, null);
        if (tileManager != null) tileManager.adaptiveRendering.configure(AdaptiveRendering.Mode.OFF);
        if (opsTracker != null) opsTracker.incidents.configure(false, 0, 0);
        if (opsTracker != null) opsTracker.chunkActivity.configure(false);
        if (history != null) history.close();
        if (server != null) {
            server.stop(0);
            server = null;
        }
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
    }

    public synchronized boolean isRunning() {
        return server != null;
    }

    public synchronized String getBoundAddress() {
        if (activeConfig == null) {
            return "not started";
        }
        return "http://" + activeConfig.host + ":" + (server == null ? activeConfig.port : server.getAddress().getPort());
    }

    private void handleApiStatus(HttpExchange exchange) throws IOException {
        try {
            applyCommonHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendText(exchange, 405, "Method Not Allowed");
                return;
            }

            byte[] payload = snapshotter.getLatestJsonBytes();
            Headers headers = exchange.getResponseHeaders();
            headers.set("Content-Type", "application/json; charset=utf-8");
            headers.set("Cache-Control", "no-store, no-cache, must-revalidate");

            if ("HEAD".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(200, -1);
                return;
            }
            exchange.sendResponseHeaders(200, payload.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(payload);
            }
        } finally {
            exchange.close();
        }
    }

    private void handleApiTile(HttpExchange exchange) throws IOException {
        try {
            applyCommonHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendText(exchange, 405, "Method Not Allowed");
                return;
            }
            if (tileManager == null || activeConfig == null || !activeConfig.enableTerrain) {
                sendText(exchange, 404, "Terrain disabled");
                return;
            }

            Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
            String dim = params.get("dim");
            String rxStr = params.get("rx");
            String rzStr = params.get("rz");
            if (dim == null || dim.isBlank() || rxStr == null || rzStr == null) {
                sendText(exchange, 400, "Missing dim, rx, or rz parameters");
                return;
            }

            int rx;
            int rz;
            try {
                rx = Integer.parseInt(rxStr);
                rz = Integer.parseInt(rzStr);
            } catch (NumberFormatException e) {
                sendText(exchange, 400, "Invalid rx or rz integer");
                return;
            }

            String layer = params.get("layer");
            byte[] png = "elevation".equalsIgnoreCase(layer)
                ? tileManager.getElevationTilePng(dim, rx, rz)
                : tileManager.getTilePng(dim, rx, rz);
            if (png == null) {
                sendText(exchange, 404, "Tile not rendered yet");
                return;
            }

            Headers headers = exchange.getResponseHeaders();
            headers.set("Content-Type", "image/png");
            String rev = params.get("v");
            headers.set(
                "Cache-Control",
                (rev != null && !rev.isBlank()) ? "public, max-age=31536000, immutable" : "public, max-age=10"
            );

            if ("HEAD".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(200, -1);
                return;
            }
            exchange.sendResponseHeaders(200, png.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(png);
            }
        } finally {
            exchange.close();
        }
    }


    private void handleApiCoverage(HttpExchange exchange) throws IOException {
        try {
            applyCommonHeaders(exchange.getResponseHeaders());
            if ("OPTIONS".equals(exchange.getRequestMethod())) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"GET".equals(exchange.getRequestMethod())) {
                exchange.getResponseHeaders().set("Allow", "GET, OPTIONS");
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (tileManager == null || activeConfig == null || !activeConfig.enableTerrain) {
                sendJsonError(exchange, 404, "Terrain disabled");
                return;
            }

            Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
            String dim = params.get("dim");
            if (dim == null || dim.isBlank() || dim.length() > 128 || Identifier.tryParse(dim) == null) {
                sendJsonError(exchange, 400, "Invalid dimension identifier");
                return;
            }

            int minRx;
            int maxRx;
            int minRz;
            int maxRz;
            try {
                minRx = Integer.parseInt(params.get("minRx"));
                maxRx = Integer.parseInt(params.get("maxRx"));
                minRz = Integer.parseInt(params.get("minRz"));
                maxRz = Integer.parseInt(params.get("maxRz"));
            } catch (NumberFormatException e) {
                sendJsonError(exchange, 400, "Coverage requires integer tile bounds");
                return;
            }
            if (!validCoverageRange(minRx, maxRx) || !validCoverageRange(minRz, maxRz)) {
                sendJsonError(exchange, 400, "Coverage window exceeds the tile limits");
                return;
            }
            sendJson(exchange, 200, GSON.toJson(tileManager.buildCoverageJson(dim, minRx, maxRx, minRz, maxRz)));
        } finally {
            exchange.close();
        }
    }

    private static boolean validCoverageRange(int min, int max) {
        return min >= Math.floorDiv(Integer.MIN_VALUE, TerrainTileManager.TILE_SIZE)
            && max <= Math.floorDiv(Integer.MAX_VALUE, TerrainTileManager.TILE_SIZE)
            && min <= max
            && (long) max - min < TerrainTileManager.COVERAGE_WINDOW_LIMIT;
    }

    private void handleApiAvatar(HttpExchange exchange) throws IOException {
        try {
            applyCommonHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendText(exchange, 405, "Method Not Allowed");
                return;
            }
            if (avatarManager == null) {
                exchange.getResponseHeaders().set("Cache-Control", "no-store");
                sendText(exchange, 404, "Avatars unavailable");
                return;
            }

            Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
            String uuid = params.get("uuid");
            String name = params.get("name");
            if ((uuid == null || uuid.isBlank()) && (name == null || name.isBlank())) {
                exchange.getResponseHeaders().set("Cache-Control", "no-store");
                sendText(exchange, 400, "Missing uuid or name parameter");
                return;
            }

            byte[] png = avatarManager.getAvatarPng(uuid, name);
            if (png == null) {
                exchange.getResponseHeaders().set("Cache-Control", "no-store");
                sendText(exchange, 404, "Avatar not ready");
                return;
            }

            Headers headers = exchange.getResponseHeaders();
            headers.set("Content-Type", "image/png");
            headers.set("Cache-Control", "public, max-age=300");

            if ("HEAD".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(200, -1);
                return;
            }
            exchange.sendResponseHeaders(200, png.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(png);
            }
        } finally {
            exchange.close();
        }
    }

    private void handleApiInspect(HttpExchange exchange) throws IOException {
        try {
            applyCommonHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }

            Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
            String dim = params.get("dim");
            String xStr = params.get("x");
            String zStr = params.get("z");
            if (dim == null || dim.isBlank() || xStr == null || zStr == null) {
                sendJsonError(exchange, 400, "Missing dim, x, or z parameters");
                return;
            }

            int x;
            int z;
            try {
                x = Integer.parseInt(xStr);
                z = Integer.parseInt(zStr);
            } catch (NumberFormatException e) {
                sendJsonError(exchange, 400, "Invalid x or z integer");
                return;
            }

            TerrainTileManager.InspectResult result = tileManager != null ? tileManager.inspect(dim, x, z) : null;
            JsonObject obj = new JsonObject();
            obj.addProperty("x", result != null ? result.x() : x);
            obj.addProperty("z", result != null ? result.z() : z);
            if (result != null && result.y() != null) {
                obj.addProperty("y", result.y());
            } else {
                obj.add("y", JsonNull.INSTANCE);
            }
            if (result != null && result.biome() != null) {
                obj.addProperty("biome", result.biome());
            } else {
                obj.add("biome", JsonNull.INSTANCE);
            }

            if ("HEAD".equalsIgnoreCase(method)) {
                Headers headers = exchange.getResponseHeaders();
                headers.set("Content-Type", "application/json; charset=utf-8");
                headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
                exchange.sendResponseHeaders(200, -1);
                return;
            }
            sendJson(exchange, 200, GSON.toJson(obj));
        } finally {
            exchange.close();
        }
    }

    private void handleApiAdminMetrics(HttpExchange exchange) throws IOException {
        try {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (!requireAdmin(exchange)) {
                return;
            }

            Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
            String dim = params.get("dim");
            JsonObject payload = opsTracker != null
                ? opsTracker.getMetricsJson(tileManager, activeConfig, dim)
                : new ServerOpsTracker().getMetricsJson(tileManager, activeConfig, dim);
            if (experiments != null) payload.add("experiments", GSON.toJsonTree(experiments.snapshot()));
            if (opsTracker != null && experiments != null && experiments.snapshot().enabled().contains("serverAlerts")) {
                payload.add("alerts", GSON.toJsonTree(opsTracker.alerts.snapshot()));
            }
            payload.addProperty("historyWriteFailed", history.writeFailed());
            payload.addProperty("serverTime", System.currentTimeMillis());

            if ("HEAD".equalsIgnoreCase(method)) {
                Headers headers = exchange.getResponseHeaders();
                headers.set("Content-Type", "application/json; charset=utf-8");
                headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
                exchange.sendResponseHeaders(200, -1);
                return;
            }
            sendJson(exchange, 200, GSON.toJson(payload));
        } finally {
            exchange.close();
        }
    }

    private synchronized void syncExperiments() {
        if (tileManager != null) {
            var enabled = experiments == null ? java.util.Set.<String>of() : experiments.snapshot().enabled();
            var mode = server == null || !enabled.contains("adaptiveRendering") ? AdaptiveRendering.Mode.OFF
                : enabled.contains("adaptiveRenderingAutomatic") ? AdaptiveRendering.Mode.AUTOMATIC
                : AdaptiveRendering.Mode.OBSERVE;
            tileManager.adaptiveRendering.configure(mode);
        }
        if (opsTracker != null) {
            var flags = server == null || experiments == null ? java.util.Set.<String>of() : experiments.snapshot().enabled();
            opsTracker.playerSessions.configure(flags.contains("sessionTimeline"));
            var alertFlags = new java.util.HashSet<String>();
            if (flags.contains("serverAlerts")) {
                alertFlags.add("serverAlerts");
                for (String flag : OpsExperiments.ALERT_OPTIONS) if (flags.contains(flag)) alertFlags.add(flag);
            }
            opsTracker.alerts.configure(alertFlags, new ServerAlerts.Settings(activeConfig.alertTpsThreshold,
                activeConfig.alertTpsSeconds, activeConfig.alertHeapPercent, activeConfig.alertHeapSeconds,
                activeConfig.alertRenderStallSeconds, activeConfig.alertDiscordCooldownSeconds),
                discordBridge == null ? null : discordBridge::sendServerAlert);
            boolean enabled = server != null && experiments != null
                && experiments.snapshot().enabled().contains("incidentCapture");
            opsTracker.incidents.configure(enabled, activeConfig.incidentThresholdMs, activeConfig.incidentSustainSeconds);
            opsTracker.chunkActivity.configure(server != null && experiments != null
                && experiments.snapshot().enabled().contains("chunkActivity"));
        }
        if (server != null && experiments != null && experiments.snapshot().enabled().contains("extendedHistory")) {
            history.enable(opsTracker);
        } else {
            history.close();
        }
    }

    private void handleApiAdminAlertTest(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            if ("OPTIONS".equals(exchange.getRequestMethod())) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!requireAdmin(exchange)) return;
            if (!"POST".equals(exchange.getRequestMethod())) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            int status = opsTracker == null ? 503 : opsTracker.alerts.test(System.currentTimeMillis());
            switch (status) {
                case 202 -> sendJson(exchange, 202, "{\"status\":\"queued\"}");
                case 403 -> sendJsonError(exchange, 403, "Enable Discord alert delivery and turn off maintenance mute");
                case 429 -> sendJsonError(exchange, 429, "Wait 30 seconds between alert tests");
                default -> sendJsonError(exchange, 503, "Discord webhook unavailable or its queue is full");
            }
        }
    }

    private void handleApiAdminChunkActivity(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            if ("OPTIONS".equals(exchange.getRequestMethod())) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!requireAdmin(exchange)) return;
            if (!"GET".equals(exchange.getRequestMethod())) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (opsTracker == null || experiments == null ||
                !experiments.snapshot().enabled().contains("chunkActivity")) {
                sendJsonError(exchange, 403, "Chunk activity is disabled");
                return;
            }
            String dimension = parseQuery(exchange.getRequestURI().getRawQuery()).get("dim");
            if (dimension == null || dimension.isBlank() || Identifier.tryParse(dimension) == null) {
                sendJsonError(exchange, 400, "Expected a dimension identifier");
                return;
            }
            sendJson(exchange, 200, GSON.toJson(opsTracker.chunkActivity.snapshot(dimension, System.nanoTime())));
        }
    }

    private void handleApiAdminIncidents(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            if ("OPTIONS".equals(exchange.getRequestMethod())) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!requireAdmin(exchange)) return;
            if (!"GET".equals(exchange.getRequestMethod())) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (opsTracker == null || experiments == null ||
                !experiments.snapshot().enabled().contains("incidentCapture")) {
                sendJsonError(exchange, 403, "Incident capture is disabled");
                return;
            }
            sendJson(exchange, 200, GSON.toJson(opsTracker.incidents.snapshot()));
        }
    }

    private void handleApiAdminHistory(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            if ("OPTIONS".equals(exchange.getRequestMethod())) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!requireAdmin(exchange)) return;
            if (!"GET".equals(exchange.getRequestMethod())) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (experiments == null || !experiments.snapshot().enabled().contains("extendedHistory")) {
                sendJsonError(exchange, 403, "Extended history is disabled");
                return;
            }
            String range = parseQuery(exchange.getRequestURI().getRawQuery()).get("range");
            if (!"1h".equals(range) && !"24h".equals(range)) {
                sendJsonError(exchange, 400, "Expected range=1h or 24h");
                return;
            }
            long now = System.currentTimeMillis();
            JsonObject payload = new JsonObject();
            payload.addProperty("serverTime", now);
            try {
                payload.add("history", GSON.toJsonTree(history.read(now, "1h".equals(range) ? 60 : 1440)));
            } catch (IOException ex) {
                sendJsonError(exchange, 500, "Could not read performance history");
                return;
            }
            sendJson(exchange, 200, GSON.toJson(payload));
        }
    }

    private void handleApiAdminExperiments(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equals(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!requireAdmin(exchange)) return;
            if (experiments == null) {
                sendJsonError(exchange, 503, "Experiment settings unavailable");
                return;
            }
            if ("GET".equals(method)) {
                sendJson(exchange, 200, GSON.toJson(experiments.snapshot()));
                return;
            }
            if (!"POST".equals(method)) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            JsonObject body = readJsonObjectBody(exchange);
            if (body == null) return;
            if (!body.has("id") || !body.get("id").isJsonPrimitive() || !body.getAsJsonPrimitive("id").isString()
                || !body.has("enabled") || !body.get("enabled").isJsonPrimitive() || !body.getAsJsonPrimitive("enabled").isBoolean()) {
                sendJsonError(exchange, 400, "Expected a string id and boolean enabled");
                return;
            }
            OpsExperiments.Snapshot result;
            try {
                result = experiments.update(body.get("id").getAsString(), body.get("enabled").getAsBoolean());
                syncExperiments();
            } catch (IllegalArgumentException ex) {
                sendJsonError(exchange, 400, ex.getMessage());
                return;
            } catch (IOException ex) {
                sendJsonError(exchange, 500, "Could not save experiment settings");
                return;
            }
            sendJson(exchange, 200, GSON.toJson(result));
        }
    }

    private void handleApiAdminDiagnostics(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            if ("OPTIONS".equals(exchange.getRequestMethod())) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!requireAdmin(exchange)) return;
            if (!"GET".equals(exchange.getRequestMethod())) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            var experimentStore = experiments;
            var enabled = experimentStore == null ? java.util.Set.<String>of() : experimentStore.snapshot().enabled();
            if (opsTracker == null || !enabled.contains("diagnosticExport")) {
                sendJsonError(exchange, 403, "Diagnostic export is disabled");
                return;
            }
            var params = parseQuery(exchange.getRequestURI().getRawQuery());
            var sections = new java.util.HashSet<>(java.util.Arrays.asList(params.getOrDefault("sections", "metrics,incidents,experiments").split(",", -1)));
            if (!DiagnosticReport.SECTIONS.containsAll(sections)) {
                sendJsonError(exchange, 400, "Expected metrics, incidents or experiments");
                return;
            }
            if (!enabled.contains("incidentCapture")) sections.remove("incidents");
            if (sections.isEmpty()) {
                sendJsonError(exchange, 400, "No selected sections are available");
                return;
            }
            var samples = sections.contains("metrics") ? opsTracker.diagnosticSamples() : java.util.List.<ServerOpsTracker.MetricSample>of();
            var incidents = sections.contains("incidents") ? opsTracker.incidents.snapshot() : null;
            sendJson(exchange, 200, GSON.toJson(DiagnosticReport.build(System.currentTimeMillis(), sections, enabled, samples, incidents)));
        }
    }

    private void handleApiAdminPlayerSession(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            if ("OPTIONS".equals(exchange.getRequestMethod())) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!requireAdmin(exchange)) return;
            if (!"GET".equals(exchange.getRequestMethod())) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (opsTracker == null || !opsTracker.playerSessions.enabled()) {
                sendJsonError(exchange, 403, "Session timeline is disabled");
                return;
            }
            String id = parseQuery(exchange.getRequestURI().getRawQuery()).getOrDefault("uuid", "");
            java.util.UUID uuid;
            try {
                uuid = java.util.UUID.fromString(id);
                if (!uuid.toString().equalsIgnoreCase(id)) throw new IllegalArgumentException();
            } catch (IllegalArgumentException ex) {
                sendJsonError(exchange, 400, "Expected a player UUID");
                return;
            }
            var timeline = opsTracker.playerSessions.timeline(uuid, System.currentTimeMillis());
            if (timeline == null) {
                sendJsonError(exchange, 404, "No tracked session for this player");
                return;
            }
            sendJson(exchange, 200, GSON.toJson(timeline));
        }
    }

    private void handleApiAdminPlayers(HttpExchange exchange) throws IOException {
        try {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (!requireAdmin(exchange)) {
                return;
            }

            JsonArray players = opsTracker != null ? opsTracker.getAdminPlayersJson() : new JsonArray();
            if ("HEAD".equalsIgnoreCase(method)) {
                Headers headers = exchange.getResponseHeaders();
                headers.set("Content-Type", "application/json; charset=utf-8");
                headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
                exchange.sendResponseHeaders(200, -1);
                return;
            }
            sendJson(exchange, 200, GSON.toJson(players));
        } finally {
            exchange.close();
        }
    }

    private void handleApiAdminRender(HttpExchange exchange) throws IOException {
        try {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"POST".equalsIgnoreCase(method)) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (!requireAdmin(exchange)) {
                return;
            }

            JsonObject body = readJsonObjectBody(exchange);
            if (body == null) {
                return;
            }

            String action;
            try {
                action = getOptionalString(body, "action");
            } catch (IllegalArgumentException e) {
                sendJsonError(exchange, 400, e.getMessage());
                return;
            }
            if (action == null || action.isBlank()) {
                sendJsonError(exchange, 400, "Field 'action' is required ('start', 'world', 'reset', or 'stop')");
                return;
            }

            if ("stop".equalsIgnoreCase(action)) {
                if (tileManager == null || minecraftServer == null) {
                    sendJsonError(exchange, 503, "Minecraft server not ready");
                    return;
                }
                int cleared;
                try {
                    cleared = tileManager.pauseRendering();
                } catch (IOException ex) {
                    sendJsonError(exchange, 500, "Could not save the render pause");
                    return;
                }
                JsonObject res = new JsonObject();
                res.addProperty("status", "stopped");
                res.addProperty("cleared", cleared);
                sendJson(exchange, 200, GSON.toJson(res));
                return;
            }

            if ("start".equalsIgnoreCase(action)) {
                if (tileManager == null || activeConfig == null || !activeConfig.enableTerrain) {
                    sendJsonError(exchange, 400, "Terrain rendering is disabled");
                    return;
                }
                MinecraftServer mcServer = this.minecraftServer;
                if (mcServer == null) {
                    sendJsonError(exchange, 503, "Minecraft server not ready");
                    return;
                }
                String dimension;
                int x;
                int z;
                int radius;
                try {
                    String dimRaw = getOptionalString(body, "dimension");
                    dimension = (dimRaw == null || dimRaw.isBlank()) ? "minecraft:overworld" : dimRaw.trim();
                    Integer xObj = getOptionalInt(body, "x");
                    Integer zObj = getOptionalInt(body, "z");
                    Integer rObj = getOptionalInt(body, "radiusChunks");
                    x = xObj != null ? xObj : 0;
                    z = zObj != null ? zObj : 0;
                    radius = Math.max(1, Math.min(128, rObj != null ? rObj : 16));
                } catch (IllegalArgumentException e) {
                    sendJsonError(exchange, 400, e.getMessage());
                    return;
                }

                Identifier dimId = Identifier.tryParse(dimension);
                if (dimId == null) {
                    sendJsonError(exchange, 400, "Invalid dimension identifier");
                    return;
                }
                ServerWorld world = mcServer.getWorld(RegistryKey.of(RegistryKeys.WORLD, dimId));
                if (world == null) {
                    sendJsonError(exchange, 404, "Dimension not found: " + dimension);
                    return;
                }

                if (!resumeRendering(exchange)) return;
                mcServer.execute(() -> tileManager.enqueueRadiusScan(world, x >> 4, z >> 4, radius));

                JsonObject res = new JsonObject();
                res.addProperty("status", "queued");
                res.addProperty("dimension", dimension);
                res.addProperty("x", x);
                res.addProperty("z", z);
                res.addProperty("radiusChunks", radius);
                sendJson(exchange, 200, GSON.toJson(res));
                return;
            }

            if ("world".equalsIgnoreCase(action)) {
                if (tileManager == null || activeConfig == null || !activeConfig.enableTerrain) {
                    sendJsonError(exchange, 400, "Terrain rendering is disabled");
                    return;
                }
                MinecraftServer mcServer = this.minecraftServer;
                if (mcServer == null) {
                    sendJsonError(exchange, 503, "Minecraft server not ready");
                    return;
                }
                String dimension;
                try {
                    String dimRaw = getOptionalString(body, "dimension");
                    dimension = (dimRaw == null || dimRaw.isBlank()) ? "minecraft:overworld" : dimRaw.trim();
                } catch (IllegalArgumentException e) {
                    sendJsonError(exchange, 400, e.getMessage());
                    return;
                }

                Identifier dimId = Identifier.tryParse(dimension);
                if (dimId == null) {
                    sendJsonError(exchange, 400, "Invalid dimension identifier");
                    return;
                }
                ServerWorld world = mcServer.getWorld(RegistryKey.of(RegistryKeys.WORLD, dimId));
                if (world == null) {
                    sendJsonError(exchange, 404, "Dimension not found: " + dimension);
                    return;
                }

                if (!resumeRendering(exchange)) return;
                int queued = tileManager.enqueueWorldScan(world);

                JsonObject res = new JsonObject();
                res.addProperty("status", "queued");
                res.addProperty("mode", "world");
                res.addProperty("dimension", dimension);
                res.addProperty("queued", queued);
                sendJson(exchange, 200, GSON.toJson(res));
                return;
            }

            if ("reset".equalsIgnoreCase(action)) {
                if (tileManager == null || activeConfig == null || !activeConfig.enableTerrain) {
                    sendJsonError(exchange, 400, "Terrain rendering is disabled");
                    return;
                }
                MinecraftServer mcServer = this.minecraftServer;
                if (mcServer == null) {
                    sendJsonError(exchange, 503, "Minecraft server not ready");
                    return;
                }
                String dimension;
                try {
                    String dimRaw = getOptionalString(body, "dimension");
                    dimension = (dimRaw == null || dimRaw.isBlank()) ? "minecraft:overworld" : dimRaw.trim();
                } catch (IllegalArgumentException e) {
                    sendJsonError(exchange, 400, e.getMessage());
                    return;
                }

                Identifier dimId = Identifier.tryParse(dimension);
                if (dimId == null) {
                    sendJsonError(exchange, 400, "Invalid dimension identifier");
                    return;
                }
                ServerWorld world = mcServer.getWorld(RegistryKey.of(RegistryKeys.WORLD, dimId));
                if (world == null) {
                    sendJsonError(exchange, 404, "Dimension not found: " + dimension);
                    return;
                }

                if (!resumeRendering(exchange)) return;
                tileManager.clearQueue();
                int deleted = tileManager.clearDimensionTiles(dimension);
                mcServer.execute(() -> tileManager.enqueueWorldScan(world));

                JsonObject res = new JsonObject();
                res.addProperty("status", "reset");
                res.addProperty("dimension", dimension);
                res.addProperty("deletedFiles", deleted);
                sendJson(exchange, 200, GSON.toJson(res));
                return;
            }

            sendJsonError(exchange, 400, "Invalid action; expected 'start', 'world', 'reset', or 'stop'");
        } finally {
            exchange.close();
        }
    }

    private boolean resumeRendering(HttpExchange exchange) throws IOException {
        try {
            tileManager.renderPause.set(false);
            return true;
        } catch (IOException ex) {
            sendJsonError(exchange, 500, "Could not clear the render pause");
            return false;
        }
    }

    private void handleApiAdminDiscordTest(HttpExchange exchange) throws IOException {
        try {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"POST".equalsIgnoreCase(method)) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (!requireAdmin(exchange)) {
                return;
            }
            MinecraftServer mcServer = this.minecraftServer;
            String serverName = mcServer != null && mcServer.getServerMotd() != null && !mcServer.getServerMotd().isBlank()
                ? mcServer.getServerMotd()
                : (activeConfig != null && !activeConfig.customTitle.isBlank() ? activeConfig.customTitle : "Minecraft Server");
            if (discordBridge == null || !discordBridge.sendTestMessage(serverName)) {
                sendJsonError(exchange, 400, "Discord webhook URL not configured");
                return;
            }
            JsonObject res = new JsonObject();
            res.addProperty("status", "sent");
            sendJson(exchange, 200, GSON.toJson(res));
        } finally {
            exchange.close();
        }
    }

    private boolean requireAdmin(HttpExchange exchange) throws IOException {
        WebViewConfig cfg = this.activeConfig;
        if (cfg == null || cfg.adminToken == null || cfg.adminToken.isBlank()) {
            sendJsonError(exchange, 503, "Set adminToken in config/mcwebview.json to enable /admin");
            return false;
        }
        if (!isAdmin(exchange)) {
            sendJsonError(exchange, 401, "Invalid or missing X-Admin-Token");
            return false;
        }
        return true;
    }

    private void handleApiPortalPairs(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equals(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!requireAdmin(exchange)) return;
            if (pinStore == null) {
                sendJsonError(exchange, 503, "Portal pair storage unavailable");
                return;
            }
            try {
                switch (method) {
                    case "GET" -> {
                        JsonObject result = new JsonObject();
                        result.add("pairs", GSON.toJsonTree(pinStore.portalPairs.list()));
                        JsonArray portals = new JsonArray();
                        for (var pin : pinStore.listPins(null)) {
                            if (PortalPairs.eligible(pin, PortalPairs.OVERWORLD) || PortalPairs.eligible(pin, PortalPairs.NETHER)) {
                                portals.add(PinStore.toJsonObject(pin));
                            }
                        }
                        result.add("portals", portals);
                        sendJson(exchange, 200, GSON.toJson(result));
                    }
                    case "POST" -> {
                        JsonObject body = readJsonObjectBody(exchange);
                        if (body == null) return;
                        var pair = pinStore.pairPortals(getOptionalString(body, "overworldId"), getOptionalString(body, "netherId"));
                        sendJson(exchange, 201, GSON.toJson(pair));
                    }
                    case "DELETE" -> {
                        String id = parseQuery(exchange.getRequestURI().getRawQuery()).get("id");
                        if (id == null || id.isBlank()) sendJsonError(exchange, 400, "Portal pair ID is required");
                        else if (!pinStore.portalPairs.remove(id)) sendJsonError(exchange, 404, "Portal pair not found");
                        else sendJson(exchange, 200, "{\"deleted\":true}");
                    }
                    default -> sendJsonError(exchange, 405, "Method Not Allowed");
                }
            } catch (IllegalArgumentException ex) {
                sendJsonError(exchange, 400, ex.getMessage());
            } catch (IOException ex) {
                sendJsonError(exchange, 500, "Could not write portal pairs");
            }
        }
    }

    private void handleApiCollections(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equals(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (pinStore == null) {
                sendJsonError(exchange, 503, "Collection storage unavailable");
                return;
            }
            if ("GET".equals(method)) {
                sendJson(exchange, 200, GSON.toJson(pinStore.collections.list(pinStore.pinIds())));
                return;
            }
            if (!java.util.Set.of("POST", "PUT", "DELETE").contains(method)) {
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if ((activeConfig == null || !activeConfig.enableWebPinEditing) && !isAdmin(exchange)) {
                sendJsonError(exchange, 403, "Web collection editing is disabled");
                return;
            }
            String id = parseQuery(exchange.getRequestURI().getRawQuery()).get("id");
            if (!"POST".equals(method) && (id == null || id.isBlank())) {
                sendJsonError(exchange, 400, "Collection ID is required");
                return;
            }
            try {
                if ("DELETE".equals(method)) {
                    if (pinStore.collections.delete(id)) sendJson(exchange, 200, "{\"deleted\":true}");
                    else sendJsonError(exchange, 404, "Collection not found");
                    return;
                }
                JsonObject body = readJsonObjectBody(exchange, 64 * 1024);
                if (body == null) return;
                JsonElement members = body.get("pinIds");
                if (members == null || !members.isJsonArray() || members.getAsJsonArray().size() > WaypointCollections.MAX_MEMBERS) {
                    throw new IllegalArgumentException("Expected up to 500 waypoint IDs");
                }
                var pinIds = new java.util.ArrayList<String>();
                for (JsonElement entry : members.getAsJsonArray()) {
                    if (!entry.isJsonPrimitive() || !entry.getAsJsonPrimitive().isString()) {
                        throw new IllegalArgumentException("Waypoint IDs must be strings");
                    }
                    pinIds.add(entry.getAsString());
                }
                var saved = pinStore.collections.save("POST".equals(method) ? null : id,
                    getOptionalString(body, "name"), pinIds, pinStore.pinIds());
                if (saved == null) sendJsonError(exchange, 404, "Collection not found");
                else sendJson(exchange, "POST".equals(method) ? 201 : 200, GSON.toJson(saved));
            } catch (IllegalArgumentException ex) {
                sendJsonError(exchange, 400, ex.getMessage());
            } catch (IOException ex) {
                sendJsonError(exchange, 500, "Could not save waypoint collections");
            }
        }
    }

    private List<CommunityHub.CollectionInfo> currentCollections() {
        if (pinStore == null) {
            return List.of();
        }
        return pinStore.collections.list().stream()
            .map(collection -> new CommunityHub.CollectionInfo(collection.id(), collection.name()))
            .toList();
    }

    private List<CommunityHub.PinInfo> currentPins() {
        if (pinStore == null) {
            return List.of();
        }
        return pinStore.listPins(null).stream()
            .map(pin -> new CommunityHub.PinInfo(
                pin.id(),
                pin.name(),
                pin.category(),
                pin.dimension(),
                pin.x(),
                pin.y(),
                pin.z(),
                pin.radius()
            ))
            .toList();
    }

    private void handleApiCommunity(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                exchange.getResponseHeaders().set("Allow", "GET, HEAD, OPTIONS");
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            JsonObject payload = community.publicJson(
                System.currentTimeMillis(),
                currentCollections(),
                currentPins(),
                tourProgressStore
            );
            if ("HEAD".equalsIgnoreCase(method)) {
                Headers headers = exchange.getResponseHeaders();
                headers.set("Content-Type", "application/json; charset=utf-8");
                headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
                exchange.sendResponseHeaders(200, -1);
                return;
            }
            sendJson(exchange, 200, GSON.toJson(payload));
        }
    }

    private void handleApiAdminCommunity(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!requireAdmin(exchange)) {
                return;
            }
            if ("GET".equalsIgnoreCase(method) || "HEAD".equalsIgnoreCase(method)) {
                JsonObject payload = community.adminJson(currentCollections(), currentPins(), tourProgressStore);
                if ("HEAD".equalsIgnoreCase(method)) {
                    Headers headers = exchange.getResponseHeaders();
                    headers.set("Content-Type", "application/json; charset=utf-8");
                    headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
                    exchange.sendResponseHeaders(200, -1);
                    return;
                }
                sendJson(exchange, 200, payload.toString());
                return;
            }
            if (!"POST".equalsIgnoreCase(method)) {
                exchange.getResponseHeaders().set("Allow", "GET, HEAD, POST, OPTIONS");
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            JsonObject body = readJsonObjectBody(exchange, 32 * 1024);
            if (body == null) {
                return;
            }
            try {
                var collections = currentCollections();
                var pins = currentPins();
                community.handleAction(body, collections, pins, tourProgressStore);
                JsonObject payload = community.adminJson(collections, pins, tourProgressStore);
                sendJson(exchange, 200, payload.toString());
            } catch (TourProgressStore.TourStorageException ex) {
                sendJsonError(exchange, 503, ex.getMessage());
            } catch (CommunityHub.CommunityStorageException ex) {
                sendJsonError(exchange, 503, ex.getMessage());
            } catch (IllegalArgumentException ex) {
                sendJsonError(exchange, 400, ex.getMessage());
            }
        }
    }

    private void handleApiAdminAccess(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!requireAdmin(exchange)) {
                return;
            }
            if (!"GET".equalsIgnoreCase(method)
                && !"HEAD".equalsIgnoreCase(method)
                && !"POST".equalsIgnoreCase(method)) {
                exchange.getResponseHeaders().set("Allow", "GET, HEAD, POST, OPTIONS");
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (playerAccessManager == null || !playerAccessManager.isAvailable()) {
                sendJsonError(exchange, 503, "Minecraft server not ready");
                return;
            }
            if ("GET".equalsIgnoreCase(method) || "HEAD".equalsIgnoreCase(method)) {
                JsonObject payload;
                try {
                    payload = playerAccessManager.getAccessJson();
                } catch (IllegalStateException ex) {
                    sendJsonError(
                        exchange,
                        503,
                        ex.getMessage() == null ? "Minecraft server not ready" : ex.getMessage()
                    );
                    return;
                }
                if ("HEAD".equalsIgnoreCase(method)) {
                    Headers headers = exchange.getResponseHeaders();
                    headers.set("Content-Type", "application/json; charset=utf-8");
                    headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
                    exchange.sendResponseHeaders(200, -1);
                    return;
                }
                sendJson(exchange, 200, GSON.toJson(payload));
                return;
            }
            JsonObject body = readJsonObjectBody(exchange, 16 * 1024);
            if (body == null) {
                return;
            }
            try {
                JsonObject payload = playerAccessManager.handleAction(body);
                sendJson(exchange, 200, GSON.toJson(payload));
            } catch (IllegalArgumentException ex) {
                sendJsonError(exchange, 400, ex.getMessage());
            } catch (IllegalStateException ex) {
                sendJsonError(
                    exchange,
                    503,
                    ex.getMessage() == null ? "Minecraft server not ready" : ex.getMessage()
                );
            }
        }
    }

    private void handleApiAdminTourProgress(HttpExchange exchange) throws IOException {
        try (exchange) {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                exchange.getResponseHeaders().set("Allow", "GET, HEAD, OPTIONS");
                sendJsonError(exchange, 405, "Method Not Allowed");
                return;
            }
            if (!requireAdmin(exchange)) {
                return;
            }
            String eventIdParam = parseQuery(exchange.getRequestURI().getRawQuery()).get("eventId");
            if (eventIdParam == null) {
                sendJsonError(exchange, 400, "Missing eventId query parameter");
                return;
            }
            String eventId = eventIdParam.trim();
            if (eventId.isEmpty() || eventId.length() > 128
                || eventId.chars().anyMatch(ch -> ch < 0x20 || ch == 0x7f)) {
                sendJsonError(exchange, 400, "Invalid eventId query parameter");
                return;
            }
            CommunityHub.MapEvent event = community.findEventById(eventId);
            if (event == null) {
                sendJsonError(exchange, 404, "Event not found");
                return;
            }
            List<CommunityHub.PinInfo> pins = currentPins();
            JsonObject payload;
            if (tourProgressStore != null) {
                payload = tourProgressStore.adminProgressJson(event, pins);
            } else {
                payload = new JsonObject();
                payload.addProperty("eventId", event.id());
                payload.addProperty("enrolledCount", 0);
                payload.addProperty("completedCount", 0);
                int totalStops;
                if ("route".equals(event.targetType())) {
                    java.util.Set<String> stopIds = new java.util.LinkedHashSet<>(event.routePinIds());
                    long existing = pins.stream().filter(pin -> stopIds.contains(pin.id())).count();
                    totalStops = (int) existing;
                } else {
                    long existing = pins.stream().filter(pin -> pin.id().equals(event.areaPinId())).count();
                    totalStops = (int) existing;
                }
                payload.addProperty("totalStops", totalStops);
                payload.add("participants", new JsonArray());
            }
            if ("HEAD".equalsIgnoreCase(method)) {
                Headers headers = exchange.getResponseHeaders();
                headers.set("Content-Type", "application/json; charset=utf-8");
                headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
                exchange.sendResponseHeaders(200, -1);
                return;
            }
            sendJson(exchange, 200, GSON.toJson(payload));
        }
    }

    private void handleApiPins(HttpExchange exchange) throws IOException {
        try {
            applyPinHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(204, -1);
                return;
            }
            if (pinStore == null) {
                sendJsonError(exchange, 503, "Pin store unavailable");
                return;
            }

            if ("GET".equalsIgnoreCase(method) || "HEAD".equalsIgnoreCase(method)) {
                Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
                String dim = params.get("dim");
                String payload = GSON.toJson(pinStore.toJsonArray(dim));
                if ("HEAD".equalsIgnoreCase(method)) {
                    Headers headers = exchange.getResponseHeaders();
                    headers.set("Content-Type", "application/json; charset=utf-8");
                    headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
                    exchange.sendResponseHeaders(200, -1);
                    return;
                }
                sendJson(exchange, 200, payload);
                return;
            }

            boolean admin = isAdmin(exchange);
            WebViewConfig cfg = this.activeConfig;

            if ("POST".equalsIgnoreCase(method)) {
                if (cfg != null && !cfg.enableWebPinEditing && !admin) {
                    sendJsonError(exchange, 403, "Web pin editing is disabled");
                    return;
                }
                JsonObject body = readJsonObjectBody(exchange);
                if (body == null) {
                    return;
                }
                try {
                    String name = getOptionalString(body, "name");
                    String category = getOptionalString(body, "category");
                    String dimension = getOptionalString(body, "dimension");
                    int x = getRequiredInt(body, "x");
                    int y = getRequiredInt(body, "y");
                    int z = getRequiredInt(body, "z");
                    String note = getOptionalString(body, "note");
                    String color = getOptionalString(body, "color");
                    String createdBy = getOptionalString(body, "createdBy");
                    Integer radius = getOptionalInt(body, "radius");
                    int maxPins = cfg != null ? cfg.maxPins : 500;

                    PinStore.Pin created = pinStore.addPin(
                        name, category, dimension, x, y, z, note, color, createdBy, maxPins, radius
                    );
                    if (discordBridge != null) {
                        String creatorUuid = avatarManager != null ? avatarManager.resolveUuidByName(created.createdBy()) : null;
                        discordBridge.sendPinCreated(created, creatorUuid);
                    }
                    sendJson(exchange, 201, GSON.toJson(PinStore.toJsonObject(created)));
                } catch (PinStore.PinLimitReachedException e) {
                    sendJsonError(exchange, 409, e.getMessage());
                } catch (IllegalArgumentException e) {
                    sendJsonError(exchange, 400, e.getMessage());
                }
                return;
            }

            if ("PUT".equalsIgnoreCase(method) || "PATCH".equalsIgnoreCase(method)) {
                if (cfg != null && !cfg.enableWebPinEditing && !admin) {
                    sendJsonError(exchange, 403, "Web pin editing is disabled");
                    return;
                }
                Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
                String id = params.get("id");
                if (id == null || id.isBlank()) {
                    sendJsonError(exchange, 400, "Missing id query parameter");
                    return;
                }
                JsonObject body = readJsonObjectBody(exchange);
                if (body == null) {
                    return;
                }
                try {
                    String name = getOptionalString(body, "name");
                    String category = getOptionalString(body, "category");
                    String dimension = getOptionalString(body, "dimension");
                    Integer x = getOptionalInt(body, "x");
                    Integer y = getOptionalInt(body, "y");
                    Integer z = getOptionalInt(body, "z");
                    String note = getOptionalString(body, "note");
                    String color = getOptionalString(body, "color");
                    Boolean locked = getOptionalBoolean(body, "locked");
                    Integer radius = getOptionalInt(body, "radius");

                    PinStore.Pin updated = pinStore.updatePin(
                        id, name, category, dimension, x, y, z, note, color, locked, radius, admin
                    );
                    sendJson(exchange, 200, GSON.toJson(PinStore.toJsonObject(updated)));
                } catch (PinStore.PinNotFoundException e) {
                    sendJsonError(exchange, 404, e.getMessage());
                } catch (PinStore.PinLockedException e) {
                    sendJsonError(exchange, 403, e.getMessage());
                } catch (IllegalArgumentException e) {
                    sendJsonError(exchange, 400, e.getMessage());
                }
                return;
            }

            if ("DELETE".equalsIgnoreCase(method)) {
                if (cfg != null && !cfg.enableWebPinEditing && !admin) {
                    sendJsonError(exchange, 403, "Web pin editing is disabled");
                    return;
                }
                Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
                String id = params.get("id");
                if (id == null || id.isBlank()) {
                    sendJsonError(exchange, 400, "Missing id query parameter");
                    return;
                }
                try {
                    PinStore.Pin deleted = pinStore.deletePin(id, admin);
                    JsonObject result = new JsonObject();
                    result.addProperty("deleted", true);
                    result.addProperty("id", deleted.id());
                    sendJson(exchange, 200, GSON.toJson(result));
                } catch (PinStore.PinNotFoundException e) {
                    sendJsonError(exchange, 404, e.getMessage());
                } catch (PinStore.PinLockedException e) {
                    sendJsonError(exchange, 403, e.getMessage());
                } catch (IllegalArgumentException e) {
                    sendJsonError(exchange, 400, e.getMessage());
                }
                return;
            }

            sendJsonError(exchange, 405, "Method Not Allowed");
        } catch (PinStore.PinStorageException e) {
            sendJsonError(exchange, 503, e.getMessage());
        } finally {
            exchange.close();
        }
    }

    private boolean isAdmin(HttpExchange exchange) {
        WebViewConfig cfg = this.activeConfig;
        if (cfg == null || cfg.adminToken == null || cfg.adminToken.isBlank()) {
            return false;
        }
        String provided = exchange.getRequestHeaders().getFirst("X-Admin-Token");
        if (provided == null) {
            return false;
        }
        return MessageDigest.isEqual(
            provided.getBytes(StandardCharsets.UTF_8),
            cfg.adminToken.getBytes(StandardCharsets.UTF_8)
        );
    }

    private JsonObject readJsonObjectBody(HttpExchange exchange) throws IOException {
        return readJsonObjectBody(exchange, MAX_PIN_BODY_BYTES);
    }

    private JsonObject readJsonObjectBody(HttpExchange exchange, int limit) throws IOException {
        byte[] raw;
        try (InputStream in = exchange.getRequestBody()) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[2048];
            int total = 0;
            int read;
            while ((read = in.read(buf)) != -1) {
                total += read;
                if (total > limit) {
                    sendJsonError(exchange, 413, "Request body exceeds " + (limit / 1024) + " KiB limit");
                    return null;
                }
                baos.write(buf, 0, read);
            }
            raw = baos.toByteArray();
        }

        String text = new String(raw, StandardCharsets.UTF_8).trim();
        if (text.isEmpty()) {
            sendJsonError(exchange, 400, "Request body is required");
            return null;
        }
        try {
            JsonElement parsed = JsonParser.parseString(text);
            if (parsed == null || !parsed.isJsonObject()) {
                sendJsonError(exchange, 400, "Request body must be a JSON object");
                return null;
            }
            return parsed.getAsJsonObject();
        } catch (Exception e) {
            sendJsonError(exchange, 400, "Invalid JSON body");
            return null;
        }
    }

    private void applyPinHeaders(Headers headers) {
        headers.set("X-Content-Type-Options", "nosniff");
        WebViewConfig cfg = this.activeConfig;
        if (cfg != null && cfg.allowCors) {
            headers.set("Access-Control-Allow-Origin", "*");
            headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS");
            headers.set("Access-Control-Allow-Headers", "Content-Type, X-Admin-Token");
        }
    }

    private void sendJson(HttpExchange exchange, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        Headers headers = exchange.getResponseHeaders();
        headers.set("Content-Type", "application/json; charset=utf-8");
        headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = exchange.getResponseBody()) {
            os.write(bytes);
        }
    }

    private void sendJsonError(HttpExchange exchange, int status, String message) throws IOException {
        JsonObject err = new JsonObject();
        err.addProperty("error", message);
        sendJson(exchange, status, GSON.toJson(err));
    }

    private static String getOptionalString(JsonObject obj, String key) {
        if (!obj.has(key) || obj.get(key).isJsonNull()) {
            return null;
        }
        JsonElement el = obj.get(key);
        if (!el.isJsonPrimitive()) {
            throw new IllegalArgumentException("Field '" + key + "' must be a string");
        }
        return el.getAsString();
    }

    private static int getRequiredInt(JsonObject obj, String key) {
        Integer value = getOptionalInt(obj, key);
        if (value == null) {
            throw new IllegalArgumentException("Field '" + key + "' is required");
        }
        return value;
    }

    private static Integer getOptionalInt(JsonObject obj, String key) {
        if (!obj.has(key) || obj.get(key).isJsonNull()) {
            return null;
        }
        JsonElement el = obj.get(key);
        if (!el.isJsonPrimitive()) {
            throw new IllegalArgumentException("Field '" + key + "' must be a number");
        }
        try {
            double d = el.getAsDouble();
            if (!Double.isFinite(d)) {
                throw new IllegalArgumentException("Field '" + key + "' must be a finite number");
            }
            return (int) Math.round(d);
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("Field '" + key + "' must be a number");
        }
    }

    private static Boolean getOptionalBoolean(JsonObject obj, String key) {
        if (!obj.has(key) || obj.get(key).isJsonNull()) {
            return null;
        }
        JsonElement el = obj.get(key);
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isBoolean()) {
            throw new IllegalArgumentException("Field '" + key + "' must be a boolean");
        }
        return el.getAsBoolean();
    }

    private void handleStatic(HttpExchange exchange) throws IOException {
        try {
            applyCommonHeaders(exchange.getResponseHeaders());
            String method = exchange.getRequestMethod();
            if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                sendText(exchange, 405, "Method Not Allowed");
                return;
            }

            String path = exchange.getRequestURI().getPath();
            String assetKey;
            if (path == null || path.equals("/") || path.equals("/index.html")) {
                assetKey = "index.html";
            } else if (path.equals("/style.css")) {
                assetKey = "style.css";
            } else if (path.equals("/app.js")) {
                assetKey = "app.js";
            } else if (path.equals("/admin") || path.equals("/admin.html")) {
                assetKey = "admin.html";
            } else if (path.equals("/admin.js")) {
                assetKey = "admin.js";
            } else {
                sendText(exchange, 404, "Not Found");
                return;
            }

            StaticAsset asset = staticAssets.get(assetKey);
            if (asset == null) {
                sendText(exchange, 500, "Dashboard assets missing from mod jar");
                return;
            }

            Headers headers = exchange.getResponseHeaders();
            headers.set("Content-Type", asset.contentType());
            headers.set("Cache-Control", "no-cache");

            if ("HEAD".equalsIgnoreCase(method)) {
                exchange.sendResponseHeaders(200, -1);
                return;
            }
            exchange.sendResponseHeaders(200, asset.bytes().length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(asset.bytes());
            }
        } finally {
            exchange.close();
        }
    }

    private void applyCommonHeaders(Headers headers) {
        headers.set("X-Content-Type-Options", "nosniff");
        WebViewConfig cfg = this.activeConfig;
        if (cfg != null && cfg.allowCors) {
            headers.set("Access-Control-Allow-Origin", "*");
            headers.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
            headers.set("Access-Control-Allow-Headers", "Content-Type");
        }
    }

    private void sendText(HttpExchange exchange, int status, String message) throws IOException {
        byte[] bytes = message.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "text/plain; charset=utf-8");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = exchange.getResponseBody()) {
            os.write(bytes);
        }
    }

    private static Map<String, String> parseQuery(String rawQuery) {
        Map<String, String> map = new HashMap<>();
        if (rawQuery == null || rawQuery.isEmpty()) {
            return map;
        }
        for (String pair : rawQuery.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0) {
                try {
                    String k = URLDecoder.decode(pair.substring(0, eq), StandardCharsets.UTF_8);
                    String v = URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
                    map.put(k, v);
                } catch (IllegalArgumentException ignored) {
                    // Malformed percent-encoding: keep raw pair invalid so validators return 400.
                    map.put(pair.substring(0, eq), pair.substring(eq + 1));
                }
            }
        }
        return map;
    }
}
