package com.mcwebview;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

import static org.junit.jupiter.api.Assertions.*;

class StaticCompressionTest {
    private static final String ADMIN_TOKEN = "compression-test-admin-token";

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
        router.setConfig(config);
    }

    @AfterEach
    void tearDown() {
        if (community != null) {
            community.stop();
        }
        if (pinStore != null) {
            pinStore.stop();
        }
    }

    private static HttpRouter.Request req(String method, String path, Map<String, String> headers) {
        return new HttpRouter.Request(
            method, path, null,
            headers == null ? Map.of() : headers,
            new byte[0]
        );
    }

    private static byte[] gunzip(byte[] compressed) throws IOException {
        try (GZIPInputStream in = new GZIPInputStream(new ByteArrayInputStream(compressed))) {
            return in.readAllBytes();
        }
    }

    @Test
    void servesPrecompressedGzipForJavascriptAndCssWithoutRecompressing() throws IOException {
        for (String path : List.of("/app.js", "/admin.css", "/web/shared/core.js")) {
            HttpRouter.Response identity = router.handle(req("GET", path, Map.of()));
            assertEquals(200, identity.status());
            assertNull(identity.headers().get("Content-Encoding"));
            assertEquals("Accept-Encoding", identity.headers().get("Vary"));
            String etag = identity.headers().get("ETag");
            assertNotNull(etag);
            assertTrue(identity.body().length > 0);

            HttpRouter.Response gzip = router.handle(req("GET", path, Map.of("Accept-Encoding", "gzip")));
            assertEquals(200, gzip.status());
            assertEquals("gzip", gzip.headers().get("Content-Encoding"));
            assertEquals("Accept-Encoding", gzip.headers().get("Vary"));
            assertEquals(identity.headers().get("Content-Type"), gzip.headers().get("Content-Type"));
            assertEquals("no-cache", gzip.headers().get("Cache-Control"));
            assertNotEquals(etag, gzip.headers().get("ETag"));
            assertArrayEquals(identity.body(), gunzip(gzip.body()), "Gzip must decode to identity body for " + path);

            HttpRouter.Response again = router.handle(req("GET", path, Map.of("Accept-Encoding", "gzip")));
            assertEquals(200, again.status());
            assertSame(gzip.body(), again.body(), "Expected cached precompressed bytes, not per-request gzip");
        }
    }

    @Test
    void negotiatesAcceptEncodingAndHonorsQZero() {
        for (String accepted : List.of("gzip", "GZIP", "br, gzip", "gzip;q=0.5", "*", "x-gzip")) {
            HttpRouter.Response res = router.handle(req("GET", "/app.js", Map.of("Accept-Encoding", accepted)));
            assertEquals(200, res.status());
            assertEquals("gzip", res.headers().get("Content-Encoding"), "Expected gzip for " + accepted);
        }
        for (String declined : List.of("gzip;q=0", "gzip; q=0.0", "gzip;q=0, *;q=1", "br", "identity", ";", "gzip;q=oops", "")) {
            HttpRouter.Response res = router.handle(req("GET", "/app.js", Map.of("Accept-Encoding", declined)));
            assertEquals(200, res.status());
            assertNull(res.headers().get("Content-Encoding"), "Expected identity for " + declined);
            assertEquals("Accept-Encoding", res.headers().get("Vary"));
            assertTrue(res.body().length > 0);
        }
        HttpRouter.Response noHeader = router.handle(req("GET", "/app.js", Map.of()));
        assertNull(noHeader.headers().get("Content-Encoding"));
    }

    @Test
    void preservesHeadAnd304MetadataForGzipAndIdentity() throws IOException {
        HttpRouter.Response identity = router.handle(req("GET", "/app.js", Map.of()));
        String identityTag = identity.headers().get("ETag");
        HttpRouter.Response variant = router.handle(req("GET", "/app.js",
            Map.of("Accept-Encoding", "gzip", "If-None-Match", identityTag)));
        assertEquals(200, variant.status());
        String etag = variant.headers().get("ETag");
        assertNotEquals(identityTag, etag);

        HttpRouter.Response headGzip = router.handle(req("HEAD", "/app.js", Map.of("Accept-Encoding", "gzip")));
        assertEquals(200, headGzip.status());
        assertEquals(0, headGzip.body().length);
        assertEquals("gzip", headGzip.headers().get("Content-Encoding"));
        assertEquals("Accept-Encoding", headGzip.headers().get("Vary"));
        assertEquals("application/javascript; charset=utf-8", headGzip.headers().get("Content-Type"));
        assertEquals(etag, headGzip.headers().get("ETag"));

        HttpRouter.Response notModified = router.handle(req(
            "GET", "/app.js", Map.of("Accept-Encoding", "gzip", "If-None-Match", etag)
        ));
        assertEquals(304, notModified.status());
        assertEquals(0, notModified.body().length);
        assertEquals("Accept-Encoding", notModified.headers().get("Vary"));
        assertEquals(etag, notModified.headers().get("ETag"));
        assertEquals("no-cache", notModified.headers().get("Cache-Control"));
        assertNull(notModified.headers().get("Content-Type"));

        HttpRouter.Response headNotModified = router.handle(req(
            "HEAD", "/app.js", Map.of("Accept-Encoding", "gzip", "If-None-Match", etag)
        ));
        assertEquals(304, headNotModified.status());
        assertEquals(0, headNotModified.body().length);
        assertEquals("Accept-Encoding", headNotModified.headers().get("Vary"));
    }

    @Test
    void doesNotCompressHtmlApisOrStreams() {
        for (String path : List.of("/", "/admin.html")) {
            HttpRouter.Response res = router.handle(req("GET", path, Map.of("Accept-Encoding", "gzip")));
            assertEquals(200, res.status());
            assertNull(res.headers().get("Content-Encoding"));
            assertNull(res.headers().get("Vary"));
        }

        HttpRouter.Response api = router.handle(req("GET", "/api/community", Map.of("Accept-Encoding", "gzip")));
        assertEquals(200, api.status());
        assertNull(api.headers().get("Content-Encoding"));

        HttpRouter.Response admin = router.handle(req(
            "GET", "/api/admin/community", Map.of("Accept-Encoding", "gzip", "X-Admin-Token", ADMIN_TOKEN)
        ));
        assertEquals(200, admin.status());
        assertNull(admin.headers().get("Content-Encoding"));

        HttpRouter.Response stream = router.handle(req("GET", "/api/stream", Map.of("Accept-Encoding", "gzip")));
        assertEquals(200, stream.status());
        assertEquals("text/event-stream; charset=utf-8", stream.headers().get("Content-Type"));
        assertNull(stream.headers().get("Content-Encoding"));
    }
}
