package com.mcwebview;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class HttpRouterUnitTest {
    private static final String ADMIN_TOKEN = "unit-test-admin-token";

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

    private static HttpRouter.Request req(String method, String path, Map<String, String> headers, String body) {
        return new HttpRouter.Request(
            method, path, null,
            headers == null ? Map.of() : headers,
            body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8)
        );
    }

    private static String text(HttpRouter.Response res) {
        return new String(res.body(), StandardCharsets.UTF_8);
    }

    @Test
    void rejectsStaticAssetPathTraversal() {
        for (String path : List.of(
            "/../fabric.mod.json",
            "/%2e%2e/fabric.mod.json",
            "/assets/mcwebview/web/../fabric.mod.json",
            "/admin/../../etc/passwd",
            "/index.html/..",
            "/web/shared/../app.js",
            "/web/shared/%2e%2e/app.js",
            "/web/shared/missing.js",
            "/shared/atlas-domain.js/extra",
            "/shared/../app.js",
            "/web/shared//atlas-domain.js",
            "/web/shared/atlas-domain.js/",
            "/.."
        )) {
            HttpRouter.Response res = router.handle(req("GET", path, Map.of(), null));
            assertEquals(404, res.status(), "Expected 404 for traversal path: " + path);
        }
    }

    @Test
    void rejectsUnauthenticatedAdminRoutes() {
        for (String path : List.of(
            "/api/admin/community",
            "/api/admin/portal-pairs",
            "/api/admin/tour-progress",
            "/api/admin/metrics",
            "/api/admin/access",
            "/api/admin/stream"
        )) {
            HttpRouter.Response missing = router.handle(req("GET", path, Map.of(), null));
            assertTrue(missing.status() == 401 || missing.status() == 403,
                "Expected 401/403 for unauthenticated " + path + ", got " + missing.status());

            HttpRouter.Response wrong = router.handle(req("GET", path, Map.of("X-Admin-Token", "wrong"), null));
            assertTrue(wrong.status() == 401 || wrong.status() == 403,
                "Expected 401/403 for wrong token on " + path + ", got " + wrong.status());
        }

        WebViewConfig blank = new WebViewConfig();
        blank.adminToken = "";
        router.setConfig(blank);
        HttpRouter.Response unconfigured = router.handle(req("GET", "/api/admin/community", Map.of(), null));
        assertEquals(503, unconfigured.status());
    }

    @Test
    void handlesOptionsHeadAndMethodNotAllowed() {
        HttpRouter.Response options = router.handle(req("OPTIONS", "/api/community", Map.of(), null));
        assertEquals(204, options.status());
        assertEquals(0, options.body().length);
        assertEquals("*", options.headers().get("Access-Control-Allow-Origin"));

        HttpRouter.Response headJson = router.handle(req("HEAD", "/api/community", Map.of(), null));
        assertEquals(200, headJson.status());
        assertEquals(0, headJson.body().length);
        assertEquals("application/json; charset=utf-8", headJson.headers().get("Content-Type"));

        HttpRouter.Response headStatic = router.handle(req("HEAD", "/", Map.of(), null));
        assertEquals(200, headStatic.status());
        assertEquals(0, headStatic.body().length);
        assertEquals("text/html; charset=utf-8", headStatic.headers().get("Content-Type"));

        HttpRouter.Response badCommunity = router.handle(req("POST", "/api/community", Map.of(), "{}"));
        assertEquals(405, badCommunity.status());

        HttpRouter.Response badStatic = router.handle(req("DELETE", "/base.css", Map.of(), null));
        assertEquals(405, badStatic.status());
    }

    @Test
    void separatesPublicAndAdminCommunityPayloads() {
        Map<String, String> admin = Map.of("X-Admin-Token", ADMIN_TOKEN);

        assertEquals(200, router.handle(req(
            "POST", "/api/admin/community", admin, "{\"action\":\"setEnabled\",\"enabled\":true}"
        )).status());
        assertEquals(200, router.handle(req(
            "POST", "/api/admin/community", admin,
            "{\"action\":\"save\",\"title\":\"Secret Draft\",\"body\":\"Not public\",\"expiresAt\":0}"
        )).status());

        HttpRouter.Response adminRes = router.handle(req("GET", "/api/admin/community", admin, null));
        assertEquals(200, adminRes.status());
        JsonObject adminJson = JsonParser.parseString(text(adminRes)).getAsJsonObject();
        assertTrue(adminJson.has("notifications"));
        assertTrue(adminJson.has("storageHealth"));
        assertTrue(adminJson.has("clearPreview"));
        assertEquals(1, adminJson.getAsJsonArray("announcements").size());
        assertTrue(text(adminRes).contains("Secret Draft"));

        HttpRouter.Response pubRes = router.handle(req("GET", "/api/community", Map.of(), null));
        assertEquals(200, pubRes.status());
        JsonObject pubJson = JsonParser.parseString(text(pubRes)).getAsJsonObject();
        assertTrue(pubJson.get("enabled").getAsBoolean());
        assertEquals(0, pubJson.getAsJsonArray("announcements").size());
        for (String privateKey : List.of("notifications", "storageHealth", "clearPreview")) {
            assertFalse(pubJson.has(privateKey), "Public /api/community leaked " + privateKey);
        }
        assertFalse(text(pubRes).contains("Secret Draft"));
    }

    @Test
    void servesSharedAtlasDomainModuleWithStrongEtagAnd304() {
        HttpRouter.Response webRes = router.handle(req("GET", "/web/shared/atlas-domain.js", Map.of(), null));
        assertEquals(200, webRes.status());
        assertEquals("application/javascript; charset=utf-8", webRes.headers().get("Content-Type"));
        assertEquals("no-cache", webRes.headers().get("Cache-Control"));
        assertEquals("nosniff", webRes.headers().get("X-Content-Type-Options"));
        assertTrue(webRes.body().length > 0);
        String etag = webRes.headers().get("ETag");
        assertNotNull(etag);
        assertTrue(etag.matches("^\"[0-9a-f]{16}\"$"), "Expected strong quoted ETag, got: " + etag);

        HttpRouter.Response sharedRes = router.handle(req("GET", "/shared/atlas-domain.js", Map.of(), null));
        assertEquals(200, sharedRes.status());
        assertEquals("application/javascript; charset=utf-8", sharedRes.headers().get("Content-Type"));
        assertEquals(etag, sharedRes.headers().get("ETag"));
        assertArrayEquals(webRes.body(), sharedRes.body());

        for (String ifNoneMatch : List.of(
            etag,
            "  \"0000000000000000\", " + etag + ", \"ffffffffffffffff\"  ",
            "W/" + etag,
            "*"
        )) {
            HttpRouter.Response notMod = router.handle(
                req("GET", "/web/shared/atlas-domain.js", Map.of("If-None-Match", ifNoneMatch), null)
            );
            assertEquals(304, notMod.status(), "Expected 304 for If-None-Match: " + ifNoneMatch);
            assertEquals(0, notMod.body().length);
            assertEquals(etag, notMod.headers().get("ETag"));
            assertEquals("no-cache", notMod.headers().get("Cache-Control"));
            assertNull(notMod.headers().get("Content-Type"));
        }

        HttpRouter.Response mismatch = router.handle(
            req("GET", "/web/shared/atlas-domain.js", Map.of("If-None-Match", "\"0000000000000000\""), null)
        );
        assertEquals(200, mismatch.status());
        assertArrayEquals(webRes.body(), mismatch.body());
        assertEquals(etag, mismatch.headers().get("ETag"));

        HttpRouter.Response lowercaseWeak = router.handle(
            req("GET", "/web/shared/atlas-domain.js", Map.of("If-None-Match", "w/" + etag), null)
        );
        assertEquals(200, lowercaseWeak.status());

        HttpRouter.Response head = router.handle(req("HEAD", "/web/shared/atlas-domain.js", Map.of(), null));
        assertEquals(200, head.status());
        assertEquals(0, head.body().length);
        assertEquals("application/javascript; charset=utf-8", head.headers().get("Content-Type"));
        assertEquals(etag, head.headers().get("ETag"));
        assertEquals("no-cache", head.headers().get("Cache-Control"));

        HttpRouter.Response headNotMod = router.handle(
            req("HEAD", "/web/shared/atlas-domain.js", Map.of("If-None-Match", etag), null)
        );
        assertEquals(304, headNotMod.status());
        assertEquals(0, headNotMod.body().length);
        assertEquals(etag, headNotMod.headers().get("ETag"));
        assertNull(headNotMod.headers().get("Content-Type"));

        assertEquals(405, router.handle(req("POST", "/web/shared/atlas-domain.js", Map.of(), null)).status());
    }

    @Test
    void allowlistsSharedDataSourceAndDemoAdapterRoutes() {
        for (String path : List.of(
            "/shared/data-source.js",
            "/web/shared/data-source.js",
            "/shared/demo-adapter.js",
            "/web/shared/demo-adapter.js",
            "/shared/demo-admin-adapter.js",
            "/web/shared/demo-admin-adapter.js"
        )) {
            HttpRouter.Response res = router.handle(req("GET", path, Map.of(), null));
            assertNotEquals(404, res.status(), "Expected allowlisted static route: " + path);
            assertTrue(res.status() == 200 || res.status() == 500,
                "Unexpected status " + res.status() + " for " + path);
            if (res.status() == 500) {
                assertTrue(text(res).contains("assets missing"),
                    "Missing asset should be reported as asset-missing, got: " + text(res));
            }
        }
        for (String path : List.of(
            "/shared/../data-source.js",
            "/web/shared/../demo-adapter.js",
            "/shared/demo-adapter.js/../app.js",
            "/web/shared/demo-admin-adapter.js/..",
            "/shared/../../fabric.mod.json"
        )) {
            assertEquals(404, router.handle(req("GET", path, Map.of(), null)).status(),
                "Expected 404 for traversal path: " + path);
        }
    }

    @Test
    void existingStaticAssetsEmitEtagAndHonor304() {
        for (String path : List.of("/", "/app.js")) {
            HttpRouter.Response ok = router.handle(req("GET", path, Map.of(), null));
            assertEquals(200, ok.status(), "Expected 200 for " + path);
            String etag = ok.headers().get("ETag");
            assertNotNull(etag, "Expected ETag for " + path);
            assertTrue(etag.matches("^\"[0-9a-f]{16}\"$"), "Expected strong quoted ETag for " + path + ", got: " + etag);
            assertEquals("no-cache", ok.headers().get("Cache-Control"));

            HttpRouter.Response notMod = router.handle(req("GET", path, Map.of("If-None-Match", etag), null));
            assertEquals(304, notMod.status(), "Expected 304 for " + path);
            assertEquals(0, notMod.body().length);
            assertEquals(etag, notMod.headers().get("ETag"));
            assertNull(notMod.headers().get("Content-Type"));
        }
    }
}
