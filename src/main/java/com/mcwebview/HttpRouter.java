package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.server.MinecraftServer;
import net.minecraft.util.Identifier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.zip.GZIPOutputStream;

/**
 * Socket-free in-process HTTP router. Transports feed a {@link Request} into
 * {@link #handle(Request)} and write the returned {@link Response}.
 */
final class HttpRouter {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    static final Gson GSON = new GsonBuilder().create();
    private static final String RESOURCE_PREFIX = "/assets/mcwebview/web/";
    static final int MAX_PIN_BODY_BYTES = 16 * 1024;

    record Request(String method, String path, String rawQuery, Map<String, String> headers, byte[] body) {
        String header(String name) {
            if (headers == null || name == null) {
                return null;
            }
            String direct = headers.get(name);
            if (direct != null) {
                return direct;
            }
            String lower = headers.get(name.toLowerCase(Locale.ROOT));
            if (lower != null) {
                return lower;
            }
            for (Map.Entry<String, String> entry : headers.entrySet()) {
                if (entry.getKey() != null && entry.getKey().equalsIgnoreCase(name)) {
                    return entry.getValue();
                }
            }
            return null;
        }

        Map<String, String> query() {
            return parseQuery(rawQuery);
        }
    }

    record Response(int status, Map<String, String> headers, byte[] body) {
        Response {
            headers = headers == null ? new LinkedHashMap<>() : new LinkedHashMap<>(headers);
            body = body == null ? new byte[0] : body;
        }
    }

    record ParsedBody(JsonObject body, Response error) {}

    record StreamRequest(
        SseStreamHub.Channel channel,
        Map<String, String> headers,
        SseStreamHub.PayloadSupplier supplier,
        Response errorResponse
    ) {}

    private record StaticAsset(byte[] bytes, String contentType, String etag, byte[] gzipBytes, String gzipEtag) {}

    private record StaticRoute(String assetKey, String contentType, List<String> paths) {}

    private static final List<StaticRoute> STATIC_ROUTES = List.of(
        new StaticRoute("index.html", "text/html; charset=utf-8", List.of("/", "/index.html")),
        new StaticRoute("base.css", "text/css; charset=utf-8", List.of("/base.css")),
        new StaticRoute("map.css", "text/css; charset=utf-8", List.of("/map.css")),
        new StaticRoute("admin.css", "text/css; charset=utf-8", List.of("/admin.css")),
        new StaticRoute("holiday.css", "text/css; charset=utf-8", List.of("/holiday.css")),
        new StaticRoute("app.js", "application/javascript; charset=utf-8", List.of("/app.js")),
        new StaticRoute("admin.html", "text/html; charset=utf-8", List.of("/admin", "/admin.html")),
        new StaticRoute("admin.js", "application/javascript; charset=utf-8", List.of("/admin.js")),
        new StaticRoute("shared/map-overlays.js", "application/javascript; charset=utf-8",
            List.of("/shared/map-overlays.js", "/web/shared/map-overlays.js")),
        new StaticRoute("shared/map-poster.js", "application/javascript; charset=utf-8",
            List.of("/shared/map-poster.js", "/web/shared/map-poster.js")),
        new StaticRoute("shared/snapshot-replay.js", "application/javascript; charset=utf-8",
            List.of("/shared/snapshot-replay.js", "/web/shared/snapshot-replay.js")),
        new StaticRoute("shared/map-renderer.js", "application/javascript; charset=utf-8",
            List.of("/shared/map-renderer.js", "/web/shared/map-renderer.js")),
        new StaticRoute("shared/atlas-domain.js", "application/javascript; charset=utf-8",
            List.of("/shared/atlas-domain.js", "/web/shared/atlas-domain.js")),
        new StaticRoute("shared/core.js", "application/javascript; charset=utf-8",
            List.of("/shared/core.js", "/web/shared/core.js")),
        new StaticRoute("shared/data-source.js", "application/javascript; charset=utf-8",
            List.of("/shared/data-source.js", "/web/shared/data-source.js")),
        new StaticRoute("shared/demo-adapter.js", "application/javascript; charset=utf-8",
            List.of("/shared/demo-adapter.js", "/web/shared/demo-adapter.js")),
        new StaticRoute("shared/demo-admin-adapter.js", "application/javascript; charset=utf-8",
            List.of("/shared/demo-admin-adapter.js", "/web/shared/demo-admin-adapter.js"))
    );

    private static final Map<String, String> STATIC_ROUTE_ASSETS = buildStaticRouteAssets();

    private static Map<String, String> buildStaticRouteAssets() {
        Map<String, String> routes = new HashMap<>();
        for (StaticRoute route : STATIC_ROUTES) {
            for (String path : route.paths()) {
                if (routes.put(path, route.assetKey()) != null) {
                    throw new IllegalStateException("Duplicate static asset route: " + path);
                }
            }
        }
        return Map.copyOf(routes);
    }

    private final ServerStateSnapshotter snapshotter;
    private final TerrainTileManager tileManager;
    private final PinStore pinStore;
    private final DiscordWebhookBridge discordBridge;
    private final PlayerAvatarManager avatarManager;
    private final CommunityHub community;
    private final PlayerAccessManager playerAccessManager;
    private final Map<String, StaticAsset> staticAssets = new ConcurrentHashMap<>();
    private final CommunityRoutes communityRoutes;
    private final PinRoutes pinRoutes;
    private final AdminOpsRoutes adminOpsRoutes;
    private final SseStreamHub sseHub = new SseStreamHub();

    private volatile WebViewConfig activeConfig;
    private final ServerOpsRuntime ops;
    private volatile MinecraftServer minecraftServer;
    private volatile ActivityTracker activityTracker;


    HttpRouter(WebViewHttpServer.Dependencies deps) {
        this(deps, ManagementDiscovery::run);
    }

    HttpRouter(WebViewHttpServer.Dependencies deps, java.util.function.Supplier<ManagementDiscovery.Result> discovery) {
        this.snapshotter = deps.snapshotter();
        this.tileManager = deps.tileManager();
        this.pinStore = deps.pinStore();
        this.ops = new ServerOpsRuntime(deps);
        this.discordBridge = deps.discordBridge();
        this.avatarManager = deps.avatarManager();
        this.community = deps.community() != null ? deps.community() : new CommunityHub();
        this.playerAccessManager = deps.playerAccessManager() != null
            ? deps.playerAccessManager()
            : new PlayerAccessManager(deps.snapshotter());
        loadStaticAssets();
        this.communityRoutes = new CommunityRoutes(this);
        this.pinRoutes = new PinRoutes(this);
        this.adminOpsRoutes = new AdminOpsRoutes(this, discovery);
    }

    void setConfig(WebViewConfig config) {
        this.activeConfig = config;
    }

    void setMinecraftServer(MinecraftServer minecraftServer) {
        this.minecraftServer = minecraftServer;
        if (playerAccessManager != null) {
            playerAccessManager.setMinecraftServer(minecraftServer);
        }
    }

    ServerOpsRuntime ops() { return ops; }

    void setActivityTracker(ActivityTracker tracker) {
        this.activityTracker = tracker;
    }

    ActivityTracker activityTracker() {
        return activityTracker;
    }

    WebViewConfig config() {
        return activeConfig;
    }

    MinecraftServer minecraftServer() {
        return minecraftServer;
    }

    ServerStateSnapshotter snapshotter() {
        return snapshotter;
    }

    TerrainTileManager tileManager() {
        return tileManager;
    }

    PinStore pinStore() {
        return pinStore;
    }


    DiscordWebhookBridge discordBridge() {
        return discordBridge;
    }

    PlayerAvatarManager avatarManager() {
        return avatarManager;
    }

    CommunityHub community() {
        return community;
    }

    PlayerAccessManager playerAccessManager() {
        return playerAccessManager;
    }

    SseStreamHub sseHub() {
        return sseHub;
    }



    Response handle(Request req) {
        String path = req.path();
        if ("/api/stream".equals(path) || "/api/admin/stream".equals(path)) {
            return handleStream(req);
        }
        if (matchesPath(path, "/api/status")) {
            return handleApiStatus(req);
        }
        if (matchesPath(path, "/api/tiles")) {
            return handleApiTile(req);
        }
        if (matchesPath(path, "/api/coverage")) {
            return handleApiCoverage(req);
        }
        if (matchesPath(path, "/api/avatar")) {
            return handleApiAvatar(req);
        }
        if (matchesPath(path, "/api/inspect")) {
            return handleApiInspect(req);
        }
        if (matchesPath(path, "/api/community/event.ics")) {
            return communityRoutes.handleEventCalendarIcs(req);
        }
        if (matchesPath(path, "/api/community")) {
            return communityRoutes.handleCommunity(req);
        }
        if (matchesPath(path, "/api/admin/community")) {
            return communityRoutes.handleAdminCommunity(req);
        }
        if (matchesPath(path, "/api/admin/tour-progress")) {
            return communityRoutes.handleAdminTourProgress(req);
        }
        if (matchesPath(path, "/api/pins")) {
            return pinRoutes.handlePins(req);
        }
        if (matchesPath(path, "/api/collections")) {
            return pinRoutes.handleCollections(req);
        }
        if (matchesPath(path, "/api/admin/portal-pairs")) {
            return pinRoutes.handlePortalPairs(req);
        }
        if (matchesPath(path, "/api/admin/doctor")) return adminOpsRoutes.handleDoctor(req);
        if (matchesPath(path, "/api/admin/backup")) return adminOpsRoutes.handleBackup(req);
        if (matchesPath(path, "/api/admin/tuning")) return adminOpsRoutes.handleTuning(req);
        if (matchesPath(path, "/api/admin/metrics")) {
            return adminOpsRoutes.handleMetrics(req);
        }
        if (matchesPath(path, "/api/admin/players")) {
            return adminOpsRoutes.handlePlayers(req);
        }
        if (matchesPath(path, "/api/admin/player-session")) {
            return adminOpsRoutes.handlePlayerSession(req);
        }
        if (matchesPath(path, "/api/admin/diagnostics")) {
            return adminOpsRoutes.handleDiagnostics(req);
        }
        if (matchesPath(path, "/api/admin/experiments")) {
            return adminOpsRoutes.handleExperiments(req);
        }
        if (matchesPath(path, "/api/admin/history")) {
            return adminOpsRoutes.handleHistory(req);
        }
        if (matchesPath(path, "/api/admin/incidents")) {
            return adminOpsRoutes.handleIncidents(req);
        }
        if (matchesPath(path, "/api/admin/replay")) {
            return adminOpsRoutes.handleReplay(req);
        }
        if (matchesPath(path, "/api/admin/alerts/test")) {
            return adminOpsRoutes.handleAlertTest(req);
        }
        if (matchesPath(path, "/api/admin/chunk-activity")) {
            return adminOpsRoutes.handleChunkActivity(req);
        }
        if (matchesPath(path, "/api/admin/render")) {
            return adminOpsRoutes.handleRender(req);
        }
        if (matchesPath(path, "/api/admin/discord/test")) {
            return adminOpsRoutes.handleDiscordTest(req);
        }
        if (matchesPath(path, "/api/admin/access")) {
            return adminOpsRoutes.handleAccess(req);
        }
        return handleStatic(req);
    }

    private static boolean matchesPath(String path, String prefix) {
        return path != null && (path.equals(prefix) || path.startsWith(prefix + "/"));
    }

    private void loadStaticAssets() {
        for (StaticRoute route : STATIC_ROUTES) {
            registerAsset(route.assetKey(), route.contentType());
        }
    }

    private void registerAsset(String fileName, String contentType) {
        String resourcePath = RESOURCE_PREFIX + fileName;
        try (InputStream in = HttpRouter.class.getResourceAsStream(resourcePath)) {
            if (in == null) {
                LOGGER.warn("Missing web asset resource: {}", resourcePath);
                return;
            }
            byte[] content = in.readAllBytes();
            byte[] gzipBytes = staticGzipEligible(contentType)
                ? compressGzip(resourcePath, content)
                : null;
            staticAssets.put(fileName, new StaticAsset(content, contentType, computeStrongEtag(content),
                gzipBytes, gzipBytes == null ? null : computeStrongEtag(gzipBytes)));
        } catch (IOException e) {
            LOGGER.error("Failed to load web asset resource: {}", resourcePath, e);
        }
    }

    private static boolean staticGzipEligible(String contentType) {
        if (contentType == null) {
            return false;
        }
        String type = contentType.toLowerCase(Locale.ROOT);
        return type.startsWith("text/css") || type.startsWith("application/javascript")
            || type.startsWith("text/javascript");
    }

    private static byte[] compressGzip(String resourcePath, byte[] content) {
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (GZIPOutputStream gzip = new GZIPOutputStream(out)) {
                gzip.write(content);
            }
            return out.toByteArray();
        } catch (IOException e) {
            LOGGER.warn("Failed to prepare gzip static asset: {}", resourcePath, e);
            return null;
        }
    }

    private static String computeStrongEtag(byte[] content) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] hash = digest.digest(content);
            return "\"" + HexFormat.of().formatHex(hash, 0, 8) + "\"";
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 MessageDigest unavailable", e);
        }
    }

    Response withCommon(Response res) {
        applyCommonHeaders(res.headers());
        return res;
    }

    Response withPin(Response res) {
        applyPinHeaders(res.headers());
        return res;
    }

    void applyCommonHeaders(Map<String, String> headers) {
        headers.put("X-Content-Type-Options", "nosniff");
        WebViewConfig cfg = this.activeConfig;
        if (cfg != null && cfg.allowCors) {
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
            headers.put("Access-Control-Allow-Headers", "Content-Type");
        }
    }

    void applyPinHeaders(Map<String, String> headers) {
        headers.put("X-Content-Type-Options", "nosniff");
        WebViewConfig cfg = this.activeConfig;
        if (cfg != null && cfg.allowCors) {
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS");
            headers.put("Access-Control-Allow-Headers", "Content-Type, X-Admin-Token");
        }
    }

    Response requireAdmin(Request req) {
        WebViewConfig cfg = this.activeConfig;
        if (cfg == null || cfg.adminToken == null || cfg.adminToken.isBlank()) {
            return withPin(jsonError(503, "Set adminToken in config/mcwebview.json to enable /admin"));
        }
        if (!isAdmin(req)) {
            return withPin(jsonError(401, "Invalid or missing X-Admin-Token"));
        }
        return null;
    }

    boolean isAdmin(Request req) {
        WebViewConfig cfg = this.activeConfig;
        if (cfg == null || cfg.adminToken == null || cfg.adminToken.isBlank()) {
            return false;
        }
        String provided = req.header("X-Admin-Token");
        if (provided == null) {
            return false;
        }
        return MessageDigest.isEqual(
            provided.getBytes(StandardCharsets.UTF_8),
            cfg.adminToken.getBytes(StandardCharsets.UTF_8)
        );
    }

    ParsedBody parseJsonObject(Request req) {
        return parseJsonObject(req, MAX_PIN_BODY_BYTES);
    }

    ParsedBody parseJsonObject(Request req, int limit) {
        byte[] raw = req.body() == null ? new byte[0] : req.body();
        if (raw.length > limit) {
            return new ParsedBody(null, jsonError(413, "Request body exceeds " + (limit / 1024) + " KiB limit"));
        }
        String text = new String(raw, StandardCharsets.UTF_8).trim();
        if (text.isEmpty()) {
            return new ParsedBody(null, jsonError(400, "Request body is required"));
        }
        try {
            JsonElement parsed = JsonParser.parseString(text);
            if (parsed == null || !parsed.isJsonObject()) {
                return new ParsedBody(null, jsonError(400, "Request body must be a JSON object"));
            }
            return new ParsedBody(parsed.getAsJsonObject(), null);
        } catch (Exception e) {
            return new ParsedBody(null, jsonError(400, "Invalid JSON body"));
        }
    }

    static Map<String, String> jsonHeaders() {
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", "application/json; charset=utf-8");
        headers.put("Cache-Control", "no-store, no-cache, must-revalidate");
        return headers;
    }

    Response json(int status, String body) {
        return new Response(status, jsonHeaders(), body.getBytes(StandardCharsets.UTF_8));
    }

    Response jsonError(int status, String message) {
        JsonObject err = new JsonObject();
        err.addProperty("error", message);
        return json(status, GSON.toJson(err));
    }

    Response text(int status, String body) {
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", "text/plain; charset=utf-8");
        return new Response(status, headers, body.getBytes(StandardCharsets.UTF_8));
    }

    Response bytes(int status, String contentType, byte[] body) {
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", contentType);
        return new Response(status, headers, body);
    }

    Response noContent() {
        return new Response(204, new LinkedHashMap<>(), new byte[0]);
    }

    Response notModified() {
        return new Response(304, new LinkedHashMap<>(), new byte[0]);
    }

    static String getOptionalString(JsonObject obj, String key) {
        if (!obj.has(key) || obj.get(key).isJsonNull()) {
            return null;
        }
        JsonElement el = obj.get(key);
        if (!el.isJsonPrimitive()) {
            throw new IllegalArgumentException("Field '" + key + "' must be a string");
        }
        return el.getAsString();
    }

    static int getRequiredInt(JsonObject obj, String key) {
        Integer value = getOptionalInt(obj, key);
        if (value == null) {
            throw new IllegalArgumentException("Field '" + key + "' is required");
        }
        return value;
    }

    static Integer getOptionalInt(JsonObject obj, String key) {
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

    static Boolean getOptionalBoolean(JsonObject obj, String key) {
        if (!obj.has(key) || obj.get(key).isJsonNull()) {
            return null;
        }
        JsonElement el = obj.get(key);
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isBoolean()) {
            throw new IllegalArgumentException("Field '" + key + "' must be a boolean");
        }
        return el.getAsBoolean();
    }

    StreamRequest matchStream(Request req) {
        String path = req.path();
        SseStreamHub.Channel channel;
        if ("/api/stream".equals(path)) {
            channel = SseStreamHub.Channel.PUBLIC;
        } else if ("/api/admin/stream".equals(path)) {
            channel = SseStreamHub.Channel.ADMIN;
        } else {
            return null;
        }
        boolean admin = channel == SseStreamHub.Channel.ADMIN;
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            Response res = admin ? withPin(noContent()) : withCommon(noContent());
            return new StreamRequest(null, null, null, res);
        }
        if (!"GET".equalsIgnoreCase(method)) {
            Response res = jsonError(405, "Method Not Allowed");
            res.headers().put("Allow", "GET, OPTIONS");
            res = admin ? withPin(res) : withCommon(res);
            return new StreamRequest(null, null, null, res);
        }
        if (admin) {
            Response denied = requireAdmin(req);
            if (denied != null) {
                return new StreamRequest(channel, null, null, denied);
            }
        }
        if (!sseHub.hasCapacity(channel)) {
            Response res = jsonError(503, "Stream client limit reached");
            res = admin ? withPin(res) : withCommon(res);
            return new StreamRequest(channel, null, null, res);
        }
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", "text/event-stream; charset=utf-8");
        headers.put("Cache-Control", "no-cache, no-store, no-transform");
        headers.put("X-Accel-Buffering", "no");
        headers.put("Connection", "keep-alive");
        if (admin) {
            applyPinHeaders(headers);
        } else {
            applyCommonHeaders(headers);
        }
        WebViewConfig cfg = activeConfig;
        if (cfg != null && cfg.allowCors) {
            headers.put("Vary", "Origin");
        }
        SseStreamHub.PayloadSupplier supplier = channel == SseStreamHub.Channel.PUBLIC
            ? this::publicStatusJson
            : () -> adminOpsRoutes.adminSnapshotJson();
        return new StreamRequest(channel, headers, supplier, null);
    }

    private Response handleStream(Request req) {
        StreamRequest stream = matchStream(req);
        if (stream == null) {
            return withCommon(text(404, "Not Found"));
        }
        if (stream.errorResponse() != null) {
            return stream.errorResponse();
        }
        String payload = null;
        try {
            payload = stream.supplier().currentPayload();
        } catch (RuntimeException ignored) {
            // Fall through with an empty object payload.
        }
        String eventName = stream.channel() == SseStreamHub.Channel.PUBLIC ? "status" : "admin";
        byte[] frame = SseStreamHub.formatEvent(
            eventName,
            sseHub.nextEventId(),
            payload != null ? payload : "{}"
        );
        return new Response(200, stream.headers(), frame);
    }

    private String publicStatusJson() {
        if (snapshotter == null) {
            return "{}";
        }
        String base = snapshotter.getLatestJson();
        if (base == null || base.isBlank()) {
            base = "{}";
        }
        if (pinStore == null) {
            return base;
        }
        try {
            JsonElement parsed = JsonParser.parseString(base);
            if (!parsed.isJsonObject()) {
                return base;
            }
            JsonObject obj = parsed.getAsJsonObject();
            obj.add("pins", pinStore.toJsonArray());
            obj.add("portalPairs", GSON.toJsonTree(pinStore.portalPairs.list()));
            WebViewConfig cfg = activeConfig;
            if (cfg != null) {
                obj.addProperty("pinsEnabled", cfg.enableWebPinEditing);
            }
            return GSON.toJson(obj);
        } catch (RuntimeException ex) {
            return base;
        }
    }

    private Response handleApiStatus(Request req) {
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return withCommon(noContent());
        }
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            return withCommon(text(405, "Method Not Allowed"));
        }
        byte[] payload = snapshotter.getLatestJsonBytes();
        Response res = new Response(
            200,
            jsonHeaders(),
            "HEAD".equalsIgnoreCase(method) ? new byte[0] : payload
        );
        return withCommon(res);
    }

    private Response handleApiTile(Request req) {
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return withCommon(noContent());
        }
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            return withCommon(text(405, "Method Not Allowed"));
        }
        WebViewConfig cfg = this.activeConfig;
        if (tileManager == null || cfg == null || !cfg.enableTerrain) {
            return withCommon(text(404, "Terrain disabled"));
        }
        Map<String, String> params = req.query();
        String dim = params.get("dim");
        String rxStr = params.get("rx");
        String rzStr = params.get("rz");
        if (dim == null || dim.isBlank() || rxStr == null || rzStr == null) {
            return withCommon(text(400, "Missing dim, rx, or rz parameters"));
        }
        int rx;
        int rz;
        try {
            rx = Integer.parseInt(rxStr);
            rz = Integer.parseInt(rzStr);
        } catch (NumberFormatException e) {
            return withCommon(text(400, "Invalid rx or rz integer"));
        }
        String layerParam = params.get("layer");
        String layer;
        if (layerParam == null || layerParam.isBlank()
            || "terrain".equalsIgnoreCase(layerParam) || "base".equalsIgnoreCase(layerParam)) {
            layer = RegionTileEngine.LAYER_TERRAIN;
        } else if ("elevation".equalsIgnoreCase(layerParam)) {
            layer = RegionTileEngine.LAYER_ELEVATION;
        } else if ("biome".equalsIgnoreCase(layerParam)) {
            layer = RegionTileEngine.LAYER_BIOME;
        } else {
            return withCommon(text(400, "Invalid layer"));
        }
        int scale = 1;
        String scaleParam = params.get("scale");
        if (scaleParam != null) {
            try {
                scale = Integer.parseInt(scaleParam);
            } catch (NumberFormatException e) {
                return withCommon(text(400, "Invalid scale"));
            }
            if (scale != 1 && scale != 4 && scale != 16) {
                return withCommon(text(400, "Invalid scale"));
            }
        }
        if (scale > 1) {
            long lowRx = (long) rx * scale;
            long highRx = lowRx + scale - 1L;
            long lowRz = (long) rz * scale;
            long highRz = lowRz + scale - 1L;
            if (lowRx < Integer.MIN_VALUE || highRx > Integer.MAX_VALUE
                || lowRz < Integer.MIN_VALUE || highRz > Integer.MAX_VALUE) {
                return withCommon(text(400, "Tile coordinate out of range"));
            }
        }
        byte[] png;
        try {
            png = tileManager.getTilePng(dim, layer, rx, rz, scale);
        } catch (RegionTileEngine.TileBusyException busy) {
            return withCommon(text(503, "Tile generation busy. Retry shortly."));
        }
        if (png == null) {
            return withCommon(text(404, "Tile not rendered yet"));
        }
        String rev = params.get("v");
        Response res = bytes(
            200,
            "image/png",
            "HEAD".equalsIgnoreCase(method) ? new byte[0] : png
        );
        res.headers().put(
            "Cache-Control",
            (scale == 1 && !"biome".equals(layer) && rev != null && !rev.isBlank()) ? "public, max-age=31536000, immutable" : "public, max-age=10"
        );
        return withCommon(res);
    }

    private Response handleApiCoverage(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return withCommon(noContent());
        }
        if (!"GET".equals(method)) {
            Response res = jsonError(405, "Method Not Allowed");
            res.headers().put("Allow", "GET, OPTIONS");
            return withCommon(res);
        }
        WebViewConfig cfg = this.activeConfig;
        if (tileManager == null || cfg == null || !cfg.enableTerrain) {
            return withCommon(jsonError(404, "Terrain disabled"));
        }
        Map<String, String> params = req.query();
        String dim = params.get("dim");
        if (dim == null || dim.isBlank() || dim.length() > 128 || Identifier.tryParse(dim) == null) {
            return withCommon(jsonError(400, "Invalid dimension identifier"));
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
            return withCommon(jsonError(400, "Coverage requires integer tile bounds"));
        }
        if (!validCoverageRange(minRx, maxRx) || !validCoverageRange(minRz, maxRz)) {
            return withCommon(jsonError(400, "Coverage window exceeds the tile limits"));
        }
        return withCommon(json(200, GSON.toJson(tileManager.buildCoverageJson(dim, minRx, maxRx, minRz, maxRz))));
    }

    private static boolean validCoverageRange(int min, int max) {
        return min >= Math.floorDiv(Integer.MIN_VALUE, TerrainTileManager.TILE_SIZE)
            && max <= Math.floorDiv(Integer.MAX_VALUE, TerrainTileManager.TILE_SIZE)
            && min <= max
            && (long) max - min < TerrainTileManager.COVERAGE_WINDOW_LIMIT;
    }

    private Response handleApiAvatar(Request req) {
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return withCommon(noContent());
        }
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            return withCommon(text(405, "Method Not Allowed"));
        }
        if (avatarManager == null) {
            Response res = text(404, "Avatars unavailable");
            res.headers().put("Cache-Control", "no-store");
            return withCommon(res);
        }
        Map<String, String> params = req.query();
        String uuid = params.get("uuid");
        String name = params.get("name");
        if ((uuid == null || uuid.isBlank()) && (name == null || name.isBlank())) {
            Response res = text(400, "Missing uuid or name parameter");
            res.headers().put("Cache-Control", "no-store");
            return withCommon(res);
        }
        byte[] png = avatarManager.getAvatarPng(uuid, name);
        if (png == null) {
            Response res = text(404, "Avatar not ready");
            res.headers().put("Cache-Control", "no-store");
            return withCommon(res);
        }
        Response res = bytes(
            200,
            "image/png",
            "HEAD".equalsIgnoreCase(method) ? new byte[0] : png
        );
        res.headers().put("Cache-Control", "public, max-age=300");
        return withCommon(res);
    }

    private Response handleApiInspect(Request req) {
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return withCommon(noContent());
        }
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            return withCommon(jsonError(405, "Method Not Allowed"));
        }
        Map<String, String> params = req.query();
        String dim = params.get("dim");
        String xStr = params.get("x");
        String zStr = params.get("z");
        if (dim == null || dim.isBlank() || xStr == null || zStr == null) {
            return withCommon(jsonError(400, "Missing dim, x, or z parameters"));
        }
        int x;
        int z;
        try {
            x = Integer.parseInt(xStr);
            z = Integer.parseInt(zStr);
        } catch (NumberFormatException e) {
            return withCommon(jsonError(400, "Invalid x or z integer"));
        }
        RegionTileEngine.InspectResult result = tileManager != null ? tileManager.inspect(dim, x, z) : null;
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
            return withCommon(new Response(200, jsonHeaders(), new byte[0]));
        }
        return withCommon(json(200, GSON.toJson(obj)));
    }

    private Response handleStatic(Request req) {
        String method = req.method();
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            return withCommon(text(405, "Method Not Allowed"));
        }
        String path = req.path();
        String assetKey = path == null ? "index.html" : STATIC_ROUTE_ASSETS.get(path);
        if (assetKey == null) {
            return withCommon(text(404, "Not Found"));
        }
        StaticAsset asset = staticAssets.get(assetKey);
        if (asset == null) {
            return withCommon(text(500, "Dashboard assets missing from mod jar"));
        }
        boolean gzipEligible = asset.gzipBytes() != null;
        boolean useGzip = gzipEligible && acceptsGzip(req.header("Accept-Encoding"));
        String etag = useGzip ? asset.gzipEtag() : asset.etag();
        if (etagMatches(req.header("If-None-Match"), etag)) {
            Map<String, String> headers = new LinkedHashMap<>();
            headers.put("ETag", etag);
            headers.put("Cache-Control", "no-cache");
            if (gzipEligible) {
                headers.put("Vary", "Accept-Encoding");
            }
            return withCommon(new Response(304, headers, new byte[0]));
        }
        Response res = bytes(
            200,
            asset.contentType(),
            "HEAD".equalsIgnoreCase(method) ? new byte[0] : (useGzip ? asset.gzipBytes() : asset.bytes())
        );
        if (useGzip) {
            res.headers().put("Content-Encoding", "gzip");
        }
        res.headers().put("ETag", etag);
        res.headers().put("Cache-Control", "no-cache");
        if (gzipEligible) {
            res.headers().put("Vary", "Accept-Encoding");
        }
        return withCommon(res);
    }

    static boolean acceptsGzip(String acceptEncoding) {
        if (acceptEncoding == null || acceptEncoding.isBlank()) {
            return false;
        }
        Double gzipQ = null;
        Double wildcardQ = null;
        for (String item : acceptEncoding.split(",")) {
            String[] parts = item.split(";", -1);
            String coding = parts[0].trim().toLowerCase(Locale.ROOT);
            if (coding.isEmpty()) {
                continue;
            }
            double q = 1.0;
            for (int i = 1; i < parts.length; i++) {
                String param = parts[i].trim();
                if (param.length() >= 2 && (param.charAt(0) == 'q' || param.charAt(0) == 'Q')
                    && param.charAt(1) == '=') {
                    try {
                        q = Double.parseDouble(param.substring(2).trim());
                    } catch (NumberFormatException e) {
                        q = 0.0;
                    }
                    if (!(q >= 0.0 && q <= 1.0)) {
                        q = 0.0;
                    }
                }
            }
            if ("gzip".equals(coding) || "x-gzip".equals(coding)) {
                gzipQ = q;
            } else if ("*".equals(coding)) {
                wildcardQ = q;
            }
        }
        if (gzipQ != null) {
            return gzipQ > 0.0;
        }
        return wildcardQ != null && wildcardQ > 0.0;
    }

    static boolean etagMatches(String ifNoneMatch, String etag) {
        if (ifNoneMatch == null || ifNoneMatch.isBlank() || etag == null || etag.isBlank()) {
            return false;
        }
        String trimmedHeader = ifNoneMatch.trim();
        if (trimmedHeader.equals("*")) {
            return true;
        }
        String target = stripWeakPrefix(etag.trim());
        int len = trimmedHeader.length();
        int i = 0;
        while (i < len) {
            while (i < len && (trimmedHeader.charAt(i) == ' ' || trimmedHeader.charAt(i) == '\t' || trimmedHeader.charAt(i) == ',')) {
                i++;
            }
            if (i >= len) {
                break;
            }
            int start = i;
            boolean inQuotes = false;
            while (i < len) {
                char c = trimmedHeader.charAt(i);
                if (c == '"') {
                    inQuotes = !inQuotes;
                } else if (c == ',' && !inQuotes) {
                    break;
                }
                i++;
            }
            String candidate = trimmedHeader.substring(start, i).trim();
            if (stripWeakPrefix(candidate).equals(target)) {
                return true;
            }
        }
        return false;
    }

    private static String stripWeakPrefix(String tag) {
        return tag.startsWith("W/") ? tag.substring(2) : tag;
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
