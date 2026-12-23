package com.mcwebview;

import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import net.minecraft.server.MinecraftServer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

public final class WebViewHttpServer {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final int MAX_BODY_BYTES = 64 * 1024;

    public record Dependencies(
        ServerStateSnapshotter snapshotter,
        TerrainTileManager tileManager,
        PinStore pinStore,
        ServerOpsTracker opsTracker,
        DiscordWebhookBridge discordBridge,
        PlayerAvatarManager avatarManager,
        CommunityHub community,
        PlayerAccessManager playerAccessManager
    ) {}

    private final Dependencies deps;
    private final HttpRouter router;

    private HttpServer server;
    private ExecutorService executor;

    public WebViewHttpServer(Dependencies deps) {
        Dependencies normalized = new Dependencies(
            deps.snapshotter(),
            deps.tileManager(),
            deps.pinStore(),
            deps.opsTracker(),
            deps.discordBridge(),
            deps.avatarManager(),
            deps.community() != null ? deps.community() : new CommunityHub(),
            deps.playerAccessManager() != null
                ? deps.playerAccessManager()
                : new PlayerAccessManager(deps.snapshotter())
        );
        this.deps = normalized;
        this.router = new HttpRouter(normalized);
    }

    public void setMinecraftServer(MinecraftServer minecraftServer) {
        router.setMinecraftServer(minecraftServer);
    }

    public void start(WebViewConfig config) throws IOException {
        start(config, McWebViewMod.getConfigPath().resolveSibling("mcwebview-experiments.json"));
    }

    synchronized void start(WebViewConfig config, Path experimentFile) throws IOException {
        stop();
        router.setConfig(config);
        ExtendedHistory history = new ExtendedHistory(experimentFile.resolveSibling("mcwebview-history-v1.bin"));
        OpsExperiments experiments;
        try {
            experiments = new OpsExperiments(experimentFile);
        } catch (IOException ex) {
            experiments = null;
            LOGGER.warn("Experiment settings unavailable. Experiments disabled until reload.", ex);
        }
        router.setRuntimeState(experiments, history);

        InetSocketAddress bindAddress = new InetSocketAddress(config.host, config.port);
        HttpServer httpServer = HttpServer.create(bindAddress, 64);
        httpServer.createContext("/", this::handleExchange);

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
        router.setServerRunning(true);
        syncExperiments();
        LOGGER.info("MC WebView dashboard listening on http://{}:{}", config.host, config.port);
    }

    public synchronized void stop() {
        ServerOpsTracker opsTracker = deps.opsTracker();
        TerrainTileManager tileManager = deps.tileManager();
        if (opsTracker != null) opsTracker.playerSessions.configure(false);
        if (opsTracker != null) opsTracker.alerts.configure(java.util.Set.of(), null, null);
        if (tileManager != null) tileManager.adaptiveRendering.configure(AdaptiveRendering.Mode.OFF);
        if (opsTracker != null) opsTracker.incidents.configure(false, 0, 0);
        if (opsTracker != null) opsTracker.chunkActivity.configure(false);
        router.closeHistory();
        if (server != null) {
            server.stop(0);
            server = null;
        }
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
        router.setServerRunning(false);
    }

    public synchronized boolean isRunning() {
        return server != null;
    }

    public synchronized String getBoundAddress() {
        WebViewConfig activeConfig = router.config();
        if (activeConfig == null) {
            return "not started";
        }
        return "http://" + activeConfig.host + ":" + (server == null ? activeConfig.port : server.getAddress().getPort());
    }

    private synchronized void syncExperiments() {
        router.syncExperiments();
    }

    private void handleExchange(HttpExchange exchange) throws IOException {
        try {
            String method = exchange.getRequestMethod();
            String path = exchange.getRequestURI().getPath();
            String rawQuery = exchange.getRequestURI().getRawQuery();
            Map<String, String> headers = new HashMap<>();
            for (Map.Entry<String, List<String>> entry : exchange.getRequestHeaders().entrySet()) {
                if (entry.getKey() == null) {
                    continue;
                }
                List<String> values = entry.getValue();
                if (values != null && !values.isEmpty() && values.get(0) != null) {
                    headers.put(entry.getKey().toLowerCase(Locale.ROOT), values.get(0));
                }
            }
            byte[] body = readBody(exchange.getRequestBody(), MAX_BODY_BYTES + 1);

            HttpRouter.Request req = new HttpRouter.Request(method, path, rawQuery, headers, body);
            HttpRouter.Response res = router.handle(req);

            Headers responseHeaders = exchange.getResponseHeaders();
            if (res.headers() != null) {
                for (Map.Entry<String, String> entry : res.headers().entrySet()) {
                    if (entry.getKey() != null && entry.getValue() != null) {
                        responseHeaders.set(entry.getKey(), entry.getValue());
                    }
                }
            }
            byte[] responseBody = res.body() == null ? new byte[0] : res.body();
            if ("HEAD".equalsIgnoreCase(method) || res.status() == 204 || res.status() == 304) {
                exchange.sendResponseHeaders(res.status(), -1);
                return;
            }
            if (responseBody.length == 0) {
                exchange.sendResponseHeaders(res.status(), -1);
                return;
            }
            exchange.sendResponseHeaders(res.status(), responseBody.length);
            try (OutputStream os = exchange.getResponseBody()) {
                os.write(responseBody);
            }
        } finally {
            exchange.close();
        }
    }

    private static byte[] readBody(InputStream body, int limit) throws IOException {
        try (InputStream in = body) {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[2048];
            int total = 0;
            int read;
            while (total < limit && (read = in.read(buf, 0, Math.min(buf.length, limit - total))) != -1) {
                baos.write(buf, 0, read);
                total += read;
            }
            return baos.toByteArray();
        }
    }
}
