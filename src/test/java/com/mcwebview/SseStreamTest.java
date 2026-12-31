package com.mcwebview;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

class SseStreamTest {
    private static final String ADMIN_TOKEN = "sse-stream-admin-token-987654";
    private static final String WEBHOOK_SECRET = "https://discord.example/api/webhooks/secret-hook-value";

    @TempDir
    Path tempDir;

    private PinStore pinStore;
    private CommunityHub community;
    private HttpRouter router;

    @BeforeEach
    void setUp() {
        pinStore = new PinStore();
        pinStore.start(tempDir.resolve("mcwebview-pins.json"));
        community = new CommunityHub(CommunityHub.WaypointCatalog.fromPinStore(pinStore));
        community.start(
            tempDir.resolve("mcwebview-community.json"),
            tempDir.resolve("mcwebview-tour-progress.json")
        );
        router = new HttpRouter(new WebViewHttpServer.Dependencies(
            null, null, pinStore, null, null, null, community, new PlayerAccessManager(null)
        ));
        WebViewConfig config = new WebViewConfig();
        config.adminToken = ADMIN_TOKEN;
        config.allowCors = true;
        config.enableWebPinEditing = true;
        config.discordWebhookUrl = WEBHOOK_SECRET;
        config.discordAlertWebhookUrl = WEBHOOK_SECRET;
        router.setConfig(config);
        router.sseHub().start();
    }

    @AfterEach
    void tearDown() {
        if (router != null) {
            router.sseHub().closeAll();
        }
        if (community != null) {
            community.stop();
        }
        if (pinStore != null) {
            pinStore.stop();
        }
    }

    private static final class FakeSink implements SseStreamHub.Sink {
        final BlockingQueue<byte[]> frames = new LinkedBlockingQueue<>();
        final CountDownLatch closed = new CountDownLatch(1);

        @Override
        public void send(byte[] frame) {
            frames.add(frame.clone());
        }

        @Override
        public void close() {
            closed.countDown();
        }
    }

    private static String frameText(byte[] frame) {
        return new String(frame, StandardCharsets.UTF_8);
    }

    @Test
    void optedInSubscribersGetFullThenPatchAndResetOnRemoval() throws Exception {
        SseStreamHub hub = new SseStreamHub(5000, 5000, 180);
        FakeSink sink = new FakeSink();
        String initial = "{\"pins\":[1,2,3],\"n\":1,\"updatedAt\":1}";
        AtomicReference<String> payload = new AtomicReference<>(initial);
        try {
            hub.start();
            assertTrue(hub.register(SseStreamHub.Channel.PUBLIC, sink, payload::get, true));
            assertTrue(frameText(sink.frames.poll(2, TimeUnit.SECONDS)).contains("data: " + initial));
            payload.set(initial.replace("At\":1", "At\":2"));
            hub.notifyPublicChanged();
            assertArrayEquals(SseStreamHub.KEEPALIVE_FRAME, sink.frames.poll(2, TimeUnit.SECONDS));
            payload.set("{\"pins\":[1,2,3],\"n\":2,\"updatedAt\":3}");
            hub.notifyPublicChanged();
            String patch = frameText(sink.frames.poll(2, TimeUnit.SECONDS));
            assertTrue(patch.startsWith("event: status-delta\n"));
            assertTrue(patch.contains("data: {\"n\":2,\"updatedAt\":3}"));
            payload.set("{\"n\":3}");
            hub.notifyPublicChanged();
            String reset = frameText(sink.frames.poll(2, TimeUnit.SECONDS));
            assertTrue(reset.startsWith("event: status\n"));
            assertTrue(reset.contains("data: {\"n\":3}"));
        } finally {
            hub.closeAll();
        }
    }

    private static long parseId(String frame) {
        for (String line : frame.split("\n")) {
            if (line.startsWith("id: ")) {
                return Long.parseLong(line.substring(4).trim());
            }
        }
        fail("Missing id line in frame: " + frame);
        return -1L;
    }

    private static String extractData(HttpRouter.Response res) {
        String body = new String(res.body(), StandardCharsets.UTF_8);
        for (String line : body.split("\n")) {
            if (line.startsWith("data: ")) {
                return line.substring(6);
            }
        }
        fail("Missing data line in response body: " + body);
        return null;
    }

    private static HttpRouter.Request req(String method, String path, Map<String, String> headers, String body) {
        return new HttpRouter.Request(
            method, path, null,
            headers == null ? Map.of() : headers,
            body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8)
        );
    }

    @Test
    void formatEventSanitizesNewlinesAndFramesCorrectly() {
        byte[] frame = SseStreamHub.formatEvent("status", 7L, "{\"a\":\"line1\nline2\rline3\"}");
        assertEquals(
            "event: status\nid: 7\ndata: {\"a\":\"line1 line2 line3\"}\n\n",
            frameText(frame)
        );
        assertEquals(": keepalive\n\n", frameText(SseStreamHub.KEEPALIVE_FRAME));
    }

    @Test
    void hubSendsInitialSuppressesDuplicatesAndPushesChanges() throws Exception {
        SseStreamHub hub = new SseStreamHub(15L, 15L, 10_000L);
        hub.start();
        AtomicReference<String> payload = new AtomicReference<>("{\"onlineCount\":0}");
        FakeSink sink = new FakeSink();

        assertTrue(hub.register(SseStreamHub.Channel.PUBLIC, sink, payload::get));
        assertEquals(1, hub.activeClients(SseStreamHub.Channel.PUBLIC));
        assertEquals(0, hub.activeClients(SseStreamHub.Channel.ADMIN));

        String first = frameText(sink.frames.poll(2, TimeUnit.SECONDS));
        assertNotNull(first, "Expected initial status event");
        assertTrue(first.startsWith("event: status\nid: "), first);
        assertTrue(first.contains("data: {\"onlineCount\":0}"), first);

        // Several poll ticks with the same payload must not emit duplicate frames.
        assertNull(sink.frames.poll(150, TimeUnit.MILLISECONDS));

        payload.set("{\"onlineCount\":1}");
        long start = System.nanoTime();
        hub.notifyPublicChanged();
        String second = frameText(sink.frames.poll(2, TimeUnit.SECONDS));
        long elapsedMs = (System.nanoTime() - start) / 1_000_000L;
        assertNotNull(second, "Expected changed payload event");
        assertTrue(second.startsWith("event: status\nid: "), second);
        assertTrue(second.contains("data: {\"onlineCount\":1}"), second);
        assertTrue(elapsedMs < 500, "Notify delta should arrive immediately, took " + elapsedMs + "ms");
        assertTrue(parseId(second) > parseId(first), "Event ids must be monotonic");

        hub.closeAll();
        assertTrue(sink.closed.await(2, TimeUnit.SECONDS), "closeAll must close the sink");
        assertEquals(0, hub.activeClients(SseStreamHub.Channel.PUBLIC));
    }

    @Test
    void hubSendsKeepaliveWhenIdleAndAdminUsesAdminEventName() throws Exception {
        SseStreamHub hub = new SseStreamHub(10L, 10L, 60L);
        hub.start();
        FakeSink sink = new FakeSink();
        assertTrue(hub.register(SseStreamHub.Channel.ADMIN, sink, () -> "{\"metrics\":{}}"));

        String initial = frameText(sink.frames.poll(2, TimeUnit.SECONDS));
        assertNotNull(initial);
        assertTrue(initial.startsWith("event: admin\n"), initial);

        String keepalive = frameText(sink.frames.poll(2, TimeUnit.SECONDS));
        assertEquals(": keepalive\n\n", keepalive);
        hub.closeAll();
        assertTrue(sink.closed.await(2, TimeUnit.SECONDS));
    }

    @Test
    void hubEnforcesClientCapAndRejectsWhenClosed() throws Exception {
        SseStreamHub hub = new SseStreamHub(1_000L, 1_000L, 60_000L);
        hub.start();
        List<FakeSink> sinks = new ArrayList<>();
        for (int i = 0; i < SseStreamHub.MAX_ADMIN_CLIENTS; i++) {
            FakeSink sink = new FakeSink();
            sinks.add(sink);
            assertTrue(hub.register(SseStreamHub.Channel.ADMIN, sink, () -> "{\"x\":1}"));
        }
        assertEquals(SseStreamHub.MAX_ADMIN_CLIENTS, hub.activeClients(SseStreamHub.Channel.ADMIN));
        assertFalse(hub.hasCapacity(SseStreamHub.Channel.ADMIN));
        assertFalse(hub.register(SseStreamHub.Channel.ADMIN, new FakeSink(), () -> "{\"x\":1}"));
        assertTrue(hub.hasCapacity(SseStreamHub.Channel.PUBLIC));

        hub.closeAll();
        for (FakeSink sink : sinks) {
            assertTrue(sink.closed.await(2, TimeUnit.SECONDS), "closeAll must close every sink");
        }
        assertEquals(0, hub.activeClients(SseStreamHub.Channel.ADMIN));
        assertFalse(hub.register(SseStreamHub.Channel.ADMIN, new FakeSink(), () -> "{\"x\":1}"),
            "closed hub must reject registration");

        hub.start();
        assertTrue(hub.register(SseStreamHub.Channel.ADMIN, new FakeSink(), () -> "{\"x\":1}"));
        hub.closeAll();
        assertEquals(0, hub.activeClients(SseStreamHub.Channel.ADMIN));
    }

    @Test
    void adminStreamRequiresHeaderTokenRejectsPostAndRedactsSecrets() {
        HttpRouter.Response missing = router.handle(req("GET", "/api/admin/stream", Map.of(), null));
        assertEquals(401, missing.status());

        HttpRouter.Request queryTokenOnly = new HttpRouter.Request(
            "GET", "/api/admin/stream", "token=" + ADMIN_TOKEN, Map.of(), new byte[0]
        );
        assertEquals(401, router.handle(queryTokenOnly).status(),
            "Query-string admin tokens must never authorize the admin stream");

        HttpRouter.Response wrong = router.handle(
            req("GET", "/api/admin/stream", Map.of("X-Admin-Token", "wrong"), null)
        );
        assertEquals(401, wrong.status());

        Map<String, String> adminHeaders = Map.of("X-Admin-Token", ADMIN_TOKEN);
        HttpRouter.Response badMethod = router.handle(req("POST", "/api/admin/stream", adminHeaders, "{}"));
        assertEquals(405, badMethod.status());

        HttpRouter.Response options = router.handle(req("OPTIONS", "/api/admin/stream", Map.of(), null));
        assertEquals(204, options.status());
        assertEquals("*", options.headers().get("Access-Control-Allow-Origin"));

        HttpRouter.Response ok = router.handle(req("GET", "/api/admin/stream", adminHeaders, null));
        assertEquals(200, ok.status());
        assertEquals("text/event-stream; charset=utf-8", ok.headers().get("Content-Type"));
        assertEquals("no-cache, no-store, no-transform", ok.headers().get("Cache-Control"));
        assertEquals("no", ok.headers().get("X-Accel-Buffering"));
        assertEquals("nosniff", ok.headers().get("X-Content-Type-Options"));
        assertEquals("*", ok.headers().get("Access-Control-Allow-Origin"));
        assertTrue(ok.headers().get("Access-Control-Allow-Headers").contains("X-Admin-Token"));

        String body = new String(ok.body(), StandardCharsets.UTF_8);
        assertTrue(body.startsWith("event: admin\nid: "), body);
        JsonObject data = JsonParser.parseString(extractData(ok)).getAsJsonObject();
        assertTrue(data.has("metrics"));
        assertTrue(data.has("players"));
        assertFalse(body.contains(ADMIN_TOKEN), "Admin stream leaked admin token");
        assertFalse(body.contains(WEBHOOK_SECRET), "Admin stream leaked webhook URL");
        assertFalse(body.contains("discordWebhookUrl"), "Admin stream leaked webhook config key");
    }

    @Test
    void publicStreamReturnsStatusSnapshotWithCors() {
        HttpRouter.Response options = router.handle(req("OPTIONS", "/api/stream", Map.of(), null));
        assertEquals(204, options.status());
        assertEquals("*", options.headers().get("Access-Control-Allow-Origin"));

        HttpRouter.Response badMethod = router.handle(req("POST", "/api/stream", Map.of(), "{}"));
        assertEquals(405, badMethod.status());

        HttpRouter.Response ok = router.handle(req("GET", "/api/stream", Map.of(), null));
        assertEquals(200, ok.status());
        assertEquals("text/event-stream; charset=utf-8", ok.headers().get("Content-Type"));
        assertEquals("no-cache, no-store, no-transform", ok.headers().get("Cache-Control"));
        assertEquals("no", ok.headers().get("X-Accel-Buffering"));
        assertEquals("nosniff", ok.headers().get("X-Content-Type-Options"));
        assertEquals("*", ok.headers().get("Access-Control-Allow-Origin"));
        assertTrue(ok.headers().get("Vary").contains("Origin"));

        String body = new String(ok.body(), StandardCharsets.UTF_8);
        assertTrue(body.startsWith("event: status\nid: "), body);
        assertFalse(body.contains(ADMIN_TOKEN));
    }

    private static final class LineReader implements AutoCloseable {
        private final BufferedReader reader;
        private final ExecutorService exec = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "sse-test-reader");
            t.setDaemon(true);
            return t;
        });

        LineReader(InputStream in) {
            this.reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        }

        String readLine(long timeoutMs) throws Exception {
            Future<String> future = exec.submit(() -> reader.readLine());
            try {
                return future.get(Math.max(1L, timeoutMs), TimeUnit.MILLISECONDS);
            } catch (TimeoutException ex) {
                future.cancel(true);
                throw ex;
            }
        }

        String nextEvent(long timeoutMs) throws Exception {
            long deadline = System.nanoTime() + timeoutMs * 1_000_000L;
            StringBuilder sb = new StringBuilder();
            while (true) {
                long remainingMs = (deadline - System.nanoTime()) / 1_000_000L;
                if (remainingMs <= 0L) {
                    throw new TimeoutException("Timed out waiting for SSE event");
                }
                String line = readLine(remainingMs);
                if (line == null) {
                    return sb.length() == 0 ? null : sb.toString();
                }
                if (line.isEmpty()) {
                    if (sb.length() > 0) {
                        return sb.toString();
                    }
                    continue;
                }
                sb.append(line).append('\n');
            }
        }

        @Override
        public void close() {
            exec.shutdownNow();
            try {
                reader.close();
            } catch (IOException ignored) {
                // Test cleanup.
            }
        }
    }

    @Test
    void loopbackServerStreamsPublicAndAdminEventsAndStopsCleanly() throws Exception {
        ServerStateSnapshotter snapshotter = new ServerStateSnapshotter();
        WebViewHttpServer server = new WebViewHttpServer(new WebViewHttpServer.Dependencies(
            snapshotter, null, pinStore, null, null, null, null, null
        ));
        WebViewConfig config = new WebViewConfig();
        config.host = "127.0.0.1";
        config.port = 0;
        config.adminToken = ADMIN_TOKEN;
        config.allowCors = true;
        config.enableWebPinEditing = true;
        config.discordWebhookUrl = WEBHOOK_SECRET;
        config.discordAlertWebhookUrl = WEBHOOK_SECRET;

        HttpClient client = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(5))
            .build();
        LineReader publicReader = null;
        LineReader adminReader = null;
        try {
            server.start(config, tempDir.resolve("mcwebview-experiments.json"));
            URI base = URI.create(server.getBoundAddress());

            HttpResponse<InputStream> publicResponse = client.send(
                HttpRequest.newBuilder(base.resolve("/api/stream"))
                    .header("Accept", "text/event-stream")
                    .timeout(Duration.ofSeconds(5))
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofInputStream()
            );
            assertEquals(200, publicResponse.statusCode());
            assertEquals("text/event-stream; charset=utf-8",
                publicResponse.headers().firstValue("Content-Type").orElse(""));
            assertEquals("*", publicResponse.headers().firstValue("Access-Control-Allow-Origin").orElse(""));
            publicReader = new LineReader(publicResponse.body());

            String initialPublic = publicReader.nextEvent(3000L);
            assertNotNull(initialPublic, "Expected initial public SSE event");
            assertTrue(initialPublic.contains("event: status"), initialPublic);

            long publicStart = System.nanoTime();
            pinStore.addPin("SSE Spire", "poi", "minecraft:overworld", 10, 64, 20, "live", null, "tester", 500, null);
            server.sseHub().notifyPublicChanged();
            String publicDelta = publicReader.nextEvent(1500L);
            long publicElapsedMs = (System.nanoTime() - publicStart) / 1_000_000L;
            assertNotNull(publicDelta, "Expected public SSE delta event");
            assertTrue(publicDelta.contains("event: status"), publicDelta);
            assertTrue(publicDelta.contains("SSE Spire"), publicDelta);
            assertTrue(publicElapsedMs < 1000L, "Public push took " + publicElapsedMs + "ms");

            HttpResponse<InputStream> adminResponse = client.send(
                HttpRequest.newBuilder(base.resolve("/api/admin/stream"))
                    .header("Accept", "text/event-stream")
                    .header("X-Admin-Token", ADMIN_TOKEN)
                    .timeout(Duration.ofSeconds(5))
                    .GET()
                    .build(),
                HttpResponse.BodyHandlers.ofInputStream()
            );
            assertEquals(200, adminResponse.statusCode());
            assertEquals("text/event-stream; charset=utf-8",
                adminResponse.headers().firstValue("Content-Type").orElse(""));
            adminReader = new LineReader(adminResponse.body());

            String initialAdmin = adminReader.nextEvent(3000L);
            assertNotNull(initialAdmin, "Expected initial admin SSE event");
            assertTrue(initialAdmin.contains("event: admin"), initialAdmin);
            assertTrue(initialAdmin.contains("\"metrics\""), initialAdmin);
            assertFalse(initialAdmin.contains(ADMIN_TOKEN));
            assertFalse(initialAdmin.contains(WEBHOOK_SECRET));

            long adminStart = System.nanoTime();
            server.ops().changeExperiment("extendedHistory", true);
            server.sseHub().notifyAdminChanged();
            String adminDelta = adminReader.nextEvent(1500L);
            long adminElapsedMs = (System.nanoTime() - adminStart) / 1_000_000L;
            assertNotNull(adminDelta, "Expected admin SSE delta event");
            assertTrue(adminDelta.contains("event: admin"), adminDelta);
            assertTrue(adminDelta.contains("extendedHistory"), adminDelta);
            assertTrue(adminElapsedMs < 1000L, "Admin push took " + adminElapsedMs + "ms");

            long stopStart = System.nanoTime();
            server.stop();
            long stopElapsedMs = (System.nanoTime() - stopStart) / 1_000_000L;
            assertFalse(server.isRunning());
            assertTrue(stopElapsedMs < 5000L, "server.stop() took " + stopElapsedMs + "ms");

            try {
                String tail = publicReader.nextEvent(1000L);
                assertNull(tail, "Public SSE stream should end when server stops");
            } catch (TimeoutException ex) {
                fail("Public SSE stream stayed open after server.stop()");
            } catch (Exception ignored) {
                // Connection reset/closed is also an acceptable stream termination.
            }
            try {
                String tail = adminReader.nextEvent(1000L);
                assertNull(tail, "Admin SSE stream should end when server stops");
            } catch (TimeoutException ex) {
                fail("Admin SSE stream stayed open after server.stop()");
            } catch (Exception ignored) {
                // Connection reset/closed is also an acceptable stream termination.
            }
        } finally {
            if (publicReader != null) {
                publicReader.close();
            }
            if (adminReader != null) {
                adminReader.close();
            }
            server.stop();
        }
    }
}
