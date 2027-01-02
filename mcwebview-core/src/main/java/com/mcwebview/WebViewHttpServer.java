package com.mcwebview;

import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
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
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

public final class WebViewHttpServer {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcwebview");
    private static final int MAX_BODY_BYTES = 64 * 1024;

    public record Dependencies(
        HttpPlatform.Snapshotter snapshotter,
        HttpPlatform.Terrain tileManager,
        PinStore pinStore,
        ServerOpsTracker opsTracker,
        DiscordWebhookBridge discordBridge,
        HttpPlatform.Avatars avatarManager,
        CommunityHub community,
        HttpPlatform.PlayerAccess playerAccessManager,
        HttpPlatform platform
    ) {
        public Dependencies(
            HttpPlatform.Snapshotter snapshotter,
            HttpPlatform.Terrain tileManager,
            PinStore pinStore,
            ServerOpsTracker opsTracker,
            DiscordWebhookBridge discordBridge,
            HttpPlatform.Avatars avatarManager,
            CommunityHub community,
            HttpPlatform.PlayerAccess playerAccessManager
        ) {
            this(snapshotter, tileManager, pinStore, opsTracker, discordBridge, avatarManager, community,
                playerAccessManager, null);
        }
    }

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
            deps.playerAccessManager(),
            deps.platform()
        );
        this.router = new HttpRouter(normalized);
    }

    ServerOpsRuntime ops() { return router.ops(); }

    SseStreamHub sseHub() {
        return router.sseHub();
    }

    void setActivityTracker(HttpPlatform.Activity tracker) {
        router.setActivityTracker(tracker);
    }

    public synchronized void start(WebViewConfig config, Path experimentFile) throws IOException {
        stop();
        router.setConfig(config);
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
        this.server = httpServer;
        this.executor = pool;
        try {
            router.ops().start(config, experimentFile);
            router.sseHub().start();
            httpServer.start();
        } catch (RuntimeException ex) {
            stop();
            throw ex;
        }
        LOGGER.info("MC WebView dashboard listening on http://{}:{}", config.host, config.port);
    }

    public synchronized void stop() {
        router.sseHub().closeAll();
        if (server != null) {
            server.stop(0);
            server = null;
        }
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
        router.ops().close();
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



    private void handleExchange(HttpExchange exchange) throws IOException {
        boolean keepOpen = false;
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
            HttpRouter.StreamRequest stream = router.matchStream(req);
            if (stream != null && stream.errorResponse() == null) {
                Headers sseHeaders = exchange.getResponseHeaders();
                for (Map.Entry<String, String> entry : stream.headers().entrySet()) {
                    if (entry.getKey() != null && entry.getValue() != null) {
                        sseHeaders.set(entry.getKey(), entry.getValue());
                    }
                }
                exchange.sendResponseHeaders(200, 0);
                OutputStream os = exchange.getResponseBody();
                os.flush();
                SseStreamHub.Sink sink = new SseStreamHub.Sink() {
                    private final AtomicBoolean closed = new AtomicBoolean();

                    @Override
                    public void send(byte[] frame) throws IOException {
                        os.write(frame);
                        os.flush();
                    }

                    @Override
                    public void close() {
                        if (closed.compareAndSet(false, true)) {
                            try {
                                os.close();
                            } catch (IOException ignored) {
                                // Connection already gone.
                            }
                            exchange.close();
                        }
                    }
                };
                boolean deltas = "text/event-stream; profile=delta".equalsIgnoreCase(req.header("Accept"));
                if (router.sseHub().register(stream.channel(), sink, stream.supplier(), deltas)) {
                    keepOpen = true;
                    return;
                }
                return;
            }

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
            if (!keepOpen) {
                exchange.close();
            }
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
