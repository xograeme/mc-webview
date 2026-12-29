package com.mcwebview;

import com.google.gson.JsonParser;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

class OpsRoutesTest {
    @TempDir Path dir;
    private final WebViewConfig config = new WebViewConfig();
    private final HttpRouter router = new HttpRouter(new WebViewHttpServer.Dependencies(
        null, null, null, new ServerOpsTracker(), null, null, null, null));

    private HttpRouter.Response request(String method, boolean auth, String body) {
        String route = method.equals("POST") ? "tuning" : "metrics";
        return router.handle(new HttpRouter.Request(method, "/api/admin/" + route, "format=prom",
            auth ? Map.of("X-Admin-Token", config.adminToken) : Map.of(), body.getBytes(StandardCharsets.UTF_8)));
    }

    @Test void metricsExportRequiresOptInAndAuthentication() throws Exception {
        config.adminToken = "private-unit-test";
        router.setConfig(config);
        router.ops().start(config, dir.resolve("experiments.json"));
        try {
            assertEquals(401, request("GET", false, "").status());
            assertEquals(403, request("GET", true, "").status());
            String update = """
                {"revision":0,"values":{"prometheusEnabled":true,"alertTpsThreshold":17}}
                """;
            assertEquals(401, request("POST", false, update).status());
            assertEquals(400, request("POST", true, update.replace("alertTpsThreshold", "adminToken")).status());
            var changed = request("POST", true, update);
            assertEquals(200, changed.status());
            var json = new String(changed.body(), StandardCharsets.UTF_8);
            assertFalse(json.contains(config.adminToken));
            assertEquals(1, JsonParser.parseString(json).getAsJsonObject().getAsJsonArray("audit").size());
            assertEquals(409, request("POST", true, update).status());
            assertEquals(401, request("HEAD", false, "").status());
            assertEquals(0, request("HEAD", true, "").body().length);
            var metrics = request("GET", true, "");
            assertEquals(200, metrics.status());
            assertTrue(metrics.headers().get("Content-Type").startsWith("text/plain"));
            String raw = new String(metrics.body(), StandardCharsets.UTF_8);
            assertEquals(14, raw.lines().count());
            assertTrue(raw.lines().allMatch(line -> line.matches(
                "(?:# TYPE mcwebview_[a-z_]+ gauge|mcwebview_[a-z_]+ [0-9.E+-]+)")));
        } finally {
            router.ops().close();
        }
    }
}
