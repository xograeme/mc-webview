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
            "/index.html/.."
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
            "/api/admin/access"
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

        HttpRouter.Response badStatic = router.handle(req("DELETE", "/style.css", Map.of(), null));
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
}
