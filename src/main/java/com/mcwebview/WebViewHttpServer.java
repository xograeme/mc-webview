package com.mcwebview;

import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

public final class WebViewHttpServer {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final String RESOURCE_PREFIX = "/assets/mcwebview/web/";

    private final ServerStateSnapshotter snapshotter;
    private final TerrainTileManager tileManager;
    private final Map<String, StaticAsset> staticAssets = new ConcurrentHashMap<>();

    private HttpServer server;
    private ExecutorService executor;
    private WebViewConfig activeConfig;

    private record StaticAsset(byte[] bytes, String contentType) {}

    public WebViewHttpServer(ServerStateSnapshotter snapshotter, TerrainTileManager tileManager) {
        this.snapshotter = snapshotter;
        this.tileManager = tileManager;
        loadStaticAssets();
    }

    private void loadStaticAssets() {
        registerAsset("index.html", "text/html; charset=utf-8");
        registerAsset("style.css", "text/css; charset=utf-8");
        registerAsset("app.js", "application/javascript; charset=utf-8");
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

    public synchronized void start(WebViewConfig config) throws IOException {
        stop();
        this.activeConfig = config;

        InetSocketAddress bindAddress = new InetSocketAddress(config.host, config.port);
        HttpServer httpServer = HttpServer.create(bindAddress, 64);

        httpServer.createContext("/api/status", this::handleApiStatus);
        httpServer.createContext("/api/tiles", this::handleApiTile);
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
        LOGGER.info("MC WebView dashboard listening on http://{}:{}", config.host, config.port);
    }

    public synchronized void stop() {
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
        return "http://" + activeConfig.host + ":" + activeConfig.port;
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

            byte[] payload = snapshotter.getLatestJson().getBytes(StandardCharsets.UTF_8);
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

            byte[] png = tileManager.getTilePng(dim, rx, rz);
            if (png == null) {
                sendText(exchange, 404, "Tile not rendered yet");
                return;
            }

            Headers headers = exchange.getResponseHeaders();
            headers.set("Content-Type", "image/png");
            headers.set("Cache-Control", "public, max-age=10");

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
                String k = URLDecoder.decode(pair.substring(0, eq), StandardCharsets.UTF_8);
                String v = URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
                map.put(k, v);
            }
        }
        return map;
    }
}
