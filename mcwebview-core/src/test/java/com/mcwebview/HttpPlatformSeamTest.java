package com.mcwebview;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class HttpPlatformSeamTest {
    private static final String ADMIN_TOKEN = "platform-seam-admin-token";

    @TempDir
    Path tempDir;

    private static final class FakeSnapshotter implements HttpPlatform.Snapshotter {
        @Override
        public String getLatestJson() {
            return "{\"onlineCount\":0}";
        }

        @Override
        public byte[] getLatestJsonBytes() {
            return getLatestJson().getBytes(StandardCharsets.UTF_8);
        }

        @Override
        public JsonObject lastSeenStorageHealth() {
            JsonObject health = new JsonObject();
            health.addProperty("state", "ready");
            return health;
        }
    }

    private static final class FakeActivity implements HttpPlatform.Activity {
        @Override
        public JsonObject storageHealth() {
            JsonObject health = new JsonObject();
            health.addProperty("state", "ready");
            return health;
        }
    }

    private static final class FakeAvatars implements HttpPlatform.Avatars {
        @Override
        public byte[] getAvatarPng(String uuid, String name) {
            return new byte[] {1, 2, 3};
        }

        @Override
        public String resolveUuidByName(String name) {
            return name == null ? null : "uuid-" + name;
        }
    }

    private static final class FakeAccess implements HttpPlatform.PlayerAccess {
        @Override
        public boolean isAvailable() {
            return false;
        }

        @Override
        public JsonObject getAccessJson() {
            throw new IllegalStateException("Minecraft server not ready");
        }

        @Override
        public JsonObject handleAction(JsonObject body) {
            throw new IllegalStateException("Minecraft server not ready");
        }
    }

    private static final class FakeTerrain implements HttpPlatform.Terrain {
        int pausedCleared = 3;
        boolean pauseError;
        boolean busy;
        String lastLayer;
        int lastScale;
        int coverageCalls;
        int requestRenderCalls;

        @Override
        public byte[] getTilePng(String dim, String layer, int rx, int rz, int scale) {
            lastLayer = layer;
            lastScale = scale;
            if (busy) {
                throw new RegionTileEngine.TileBusyException();
            }
            return new byte[] {9, 8, 7};
        }

        @Override
        public JsonObject buildCoverageJson(String dim, int minRx, int maxRx, int minRz, int maxRz) {
            coverageCalls++;
            JsonObject result = new JsonObject();
            result.addProperty("dim", dim);
            return result;
        }

        @Override
        public RegionTileEngine.InspectResult inspect(String dim, int x, int z) {
            return new RegionTileEngine.InspectResult(x, z, 64, "minecraft:plains");
        }

        @Override
        public int pauseRendering() throws IOException {
            if (pauseError) {
                throw new IOException("pause marker unwritable");
            }
            return pausedCleared;
        }

        @Override
        public int getQueuedChunkCount() {
            return 0;
        }

        @Override
        public int getRenderBatchTotal() {
            return 0;
        }

        @Override
        public int getRenderBatchDone() {
            return 0;
        }

        @Override
        public int getChunksRenderedTotal() {
            return 0;
        }

        @Override
        public int getTotalTileCount() {
            return 0;
        }

        @Override
        public boolean isProcessingRenderWork() {
            return false;
        }

        @Override
        public boolean isRenderPaused() {
            return false;
        }

        @Override
        public AdaptiveRendering.Status adaptiveRenderingStatus(int maxChunksPerTick) {
            return new AdaptiveRendering.Status(AdaptiveRendering.Mode.OFF, maxChunksPerTick,
                maxChunksPerTick, maxChunksPerTick, "Disabled");
        }

        @Override
        public void configureAdaptiveRendering(AdaptiveRendering.Mode mode) {
        }
    }

    private record FakeDimension(String id) implements HttpPlatform.DimensionHandle {}

    private static final class FakePlatform implements HttpPlatform {
        boolean ready = true;
        boolean resumeError;
        boolean renderAccepted = true;
        int worldQueued = 37;
        int resumeCalls;
        int radiusCalls;
        int worldCalls;
        int renderCalls;
        FakeDimension radiusDimension;
        int radiusX;
        int radiusZ;
        int radiusChunks;
        Integer renderRx;
        Integer renderRz;
        Path saveRoot;

        @Override
        public boolean serverReady() {
            return ready;
        }

        @Override
        public String serverVersion() {
            return "platform-test-version";
        }

        @Override
        public String serverMotd() {
            return "Platform Test Server";
        }

        @Override
        public Path worldSaveRoot() {
            return saveRoot;
        }

        @Override
        public DimensionLookup lookupDimension(String dimension) {
            if (!validDimension(dimension)) {
                return DimensionLookup.failure(DimensionStatus.INVALID_IDENTIFIER);
            }
            if (!"minecraft:overworld".equals(dimension) && !"minecraft:the_nether".equals(dimension)) {
                return DimensionLookup.failure(DimensionStatus.NOT_FOUND);
            }
            return DimensionLookup.ready(new FakeDimension(dimension));
        }

        @Override
        public void queueRadiusScan(DimensionHandle dimension, int x, int z, int radiusChunks) {
            radiusCalls++;
            radiusDimension = (FakeDimension) dimension;
            radiusX = x;
            radiusZ = z;
            this.radiusChunks = radiusChunks;
        }

        @Override
        public int queueWorldScan(DimensionHandle dimension) {
            worldCalls++;
            return worldQueued;
        }

        @Override
        public boolean requestRender(DimensionHandle dimension, Integer rx, Integer rz) {
            renderCalls++;
            renderRx = rx;
            renderRz = rz;
            return renderAccepted;
        }

        @Override
        public void resumeRendering() throws IOException {
            resumeCalls++;
            if (resumeError) {
                throw new IOException("pause marker unwritable");
            }
        }
    }

    private HttpRouter newRouter(FakePlatform platform, FakeTerrain terrain) {
        HttpRouter router = new HttpRouter(new WebViewHttpServer.Dependencies(
            new FakeSnapshotter(),
            terrain,
            null,
            new ServerOpsTracker(),
            null,
            new FakeAvatars(),
            new CommunityHub(),
            new FakeAccess(),
            platform
        ));
        WebViewConfig config = new WebViewConfig();
        config.adminToken = ADMIN_TOKEN;
        config.enableTerrain = true;
        router.setConfig(config);
        return router;
    }

    private static HttpRouter.Request adminRequest(String method, String path, String query, String body) {
        return new HttpRouter.Request(
            method,
            path,
            query,
            Map.of("X-Admin-Token", ADMIN_TOKEN),
            body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8)
        );
    }

    private static JsonObject json(HttpRouter.Response response) {
        return JsonParser.parseString(new String(response.body(), StandardCharsets.UTF_8)).getAsJsonObject();
    }

    @Test
    void coreHttpClassesDoNotReferenceFabricOrMinecraft() throws Exception {
        for (Class<?> type : new Class<?>[] {HttpRouter.class, AdminOpsRoutes.class, WebViewHttpServer.class}) {
            String resource = type.getSimpleName() + ".class";
            byte[] bytes;
            try (var in = type.getResourceAsStream(resource)) {
                assertNotNull(in, "Missing class resource " + resource);
                bytes = in.readAllBytes();
            }
            String constantPool = new String(bytes, StandardCharsets.ISO_8859_1);
            assertFalse(constantPool.contains("net/minecraft"), type.getSimpleName() + " references Minecraft");
            assertFalse(constantPool.contains("net/fabricmc"), type.getSimpleName() + " references Fabric");
            assertFalse(constantPool.contains("McWebViewMod"), type.getSimpleName() + " references McWebViewMod");
        }
    }

    @Test
    void renderRoutesPreserveResponsesAndDispatchThroughPlatform() {
        FakePlatform platform = new FakePlatform();
        FakeTerrain terrain = new FakeTerrain();
        HttpRouter router = newRouter(platform, terrain);

        assertEquals(401, router.handle(new HttpRouter.Request(
            "POST", "/api/admin/render", null, Map.of(), "{}".getBytes(StandardCharsets.UTF_8)
        )).status());

        HttpRouter.Response start = router.handle(adminRequest(
            "POST", "/api/admin/render", null,
            "{\"action\":\"start\",\"dimension\":\"minecraft:overworld\",\"x\":32,\"z\":-16,\"radiusChunks\":8}"
        ));
        assertEquals(200, start.status());
        JsonObject startBody = json(start);
        assertEquals("queued", startBody.get("status").getAsString());
        assertEquals("minecraft:overworld", startBody.get("dimension").getAsString());
        assertEquals(32, startBody.get("x").getAsInt());
        assertEquals(-16, startBody.get("z").getAsInt());
        assertEquals(8, startBody.get("radiusChunks").getAsInt());
        assertEquals(1, platform.resumeCalls);
        assertEquals(1, platform.radiusCalls);
        assertEquals("minecraft:overworld", platform.radiusDimension.id());
        assertEquals(32, platform.radiusX);
        assertEquals(-16, platform.radiusZ);
        assertEquals(8, platform.radiusChunks);

        HttpRouter.Response world = router.handle(adminRequest(
            "POST", "/api/admin/render", null, "{\"action\":\"world\"}"
        ));
        assertEquals(200, world.status());
        JsonObject worldBody = json(world);
        assertEquals("queued", worldBody.get("status").getAsString());
        assertEquals("world", worldBody.get("mode").getAsString());
        assertEquals("minecraft:overworld", worldBody.get("dimension").getAsString());
        assertEquals(37, worldBody.get("queued").getAsInt());
        assertEquals(2, platform.resumeCalls);
        assertEquals(1, platform.worldCalls);

        HttpRouter.Response reset = router.handle(adminRequest(
            "POST", "/api/admin/render", null, "{\"action\":\"reset\",\"dimension\":\"minecraft:the_nether\"}"
        ));
        assertEquals(202, reset.status());
        assertTrue(json(reset).get("queued").getAsBoolean());
        assertEquals(3, platform.resumeCalls);
        assertNull(platform.renderRx);
        assertNull(platform.renderRz);

        HttpRouter.Response region = router.handle(adminRequest(
            "POST", "/api/admin/render", null,
            "{\"action\":\"region\",\"dimension\":\"minecraft:overworld\",\"rx\":-2,\"rz\":5}"
        ));
        assertEquals(202, region.status());
        assertEquals(3, platform.resumeCalls);
        assertEquals(-2, platform.renderRx);
        assertEquals(5, platform.renderRz);

        int renderCalls = platform.renderCalls;
        HttpRouter.Response badRegion = router.handle(adminRequest(
            "POST", "/api/admin/render", null,
            "{\"action\":\"region\",\"dimension\":\"minecraft:overworld\",\"rx\":999999,\"rz\":0}"
        ));
        assertEquals(400, badRegion.status());
        assertEquals("Expected integer rx and rz within world bounds", json(badRegion).get("error").getAsString());
        assertEquals(renderCalls, platform.renderCalls);

        HttpRouter.Response badDim = router.handle(adminRequest(
            "POST", "/api/admin/render", null, "{\"action\":\"start\",\"dimension\":\"Bad Dim\"}"
        ));
        assertEquals(400, badDim.status());
        assertEquals("Invalid dimension identifier", json(badDim).get("error").getAsString());

        HttpRouter.Response missingDim = router.handle(adminRequest(
            "POST", "/api/admin/render", null, "{\"action\":\"start\",\"dimension\":\"minecraft:the_end\"}"
        ));
        assertEquals(404, missingDim.status());
        assertEquals("Dimension not found: minecraft:the_end", json(missingDim).get("error").getAsString());

        platform.resumeError = true;
        HttpRouter.Response paused = router.handle(adminRequest(
            "POST", "/api/admin/render", null, "{\"action\":\"reset\"}"
        ));
        assertEquals(500, paused.status());
        assertEquals("Could not clear the render pause", json(paused).get("error").getAsString());
        platform.resumeError = false;

        platform.renderAccepted = false;
        HttpRouter.Response busy = router.handle(adminRequest(
            "POST", "/api/admin/render", null, "{\"action\":\"reset\"}"
        ));
        assertEquals(409, busy.status());
        assertEquals("Renderer busy, paused or unavailable", json(busy).get("error").getAsString());
        platform.renderAccepted = true;

        HttpRouter.Response stop = router.handle(adminRequest(
            "POST", "/api/admin/render", null, "{\"action\":\"stop\"}"
        ));
        assertEquals(200, stop.status());
        assertEquals("stopped", json(stop).get("status").getAsString());
        assertEquals(3, json(stop).get("cleared").getAsInt());

        terrain.pauseError = true;
        HttpRouter.Response stopError = router.handle(adminRequest(
            "POST", "/api/admin/render", null, "{\"action\":\"stop\"}"
        ));
        assertEquals(500, stopError.status());
        assertEquals("Could not save the render pause", json(stopError).get("error").getAsString());
        terrain.pauseError = false;

        platform.ready = false;
        HttpRouter.Response notReady = router.handle(adminRequest(
            "POST", "/api/admin/render", null, "{\"action\":\"stop\"}"
        ));
        assertEquals(503, notReady.status());
        assertEquals("Minecraft server not ready", json(notReady).get("error").getAsString());
    }

    @Test
    void doctorBackupAndTileRoutesUseInjectedPorts() throws Exception {
        FakePlatform platform = new FakePlatform();
        FakeTerrain terrain = new FakeTerrain();
        Path world = Files.createDirectories(tempDir.resolve("world"));
        Files.writeString(world.resolve("mcwebview-pins.json"), "[]");
        platform.saveRoot = world;
        HttpRouter router = newRouter(platform, terrain);
        router.setActivityTracker(new FakeActivity());

        HttpRouter.Response doctor = router.handle(adminRequest("GET", "/api/admin/doctor", null, null));
        assertEquals(200, doctor.status());
        JsonObject doctorBody = json(doctor);
        assertEquals("platform-test-version", doctorBody.get("minecraftVersion").getAsString());
        JsonObject storage = doctorBody.getAsJsonObject("storage");
        assertEquals("ready", storage.getAsJsonObject("lastSeen").get("state").getAsString());
        assertEquals("ready", storage.getAsJsonObject("activity").get("state").getAsString());

        HttpRouter.Response backup = router.handle(adminRequest("GET", "/api/admin/backup", null, null));
        assertEquals(200, backup.status());
        assertEquals("application/zip", backup.headers().get("Content-Type"));
        assertTrue(new String(backup.body(), StandardCharsets.ISO_8859_1).contains("mcwebview-pins.json"));

        HttpRouter.Response tile = router.handle(new HttpRouter.Request(
            "GET", "/api/tiles", "dim=minecraft:overworld&rx=0&rz=0&layer=biome&scale=4",
            Map.of(), null
        ));
        assertEquals(200, tile.status());
        assertEquals("image/png", tile.headers().get("Content-Type"));
        assertEquals(HttpPlatform.LAYER_BIOME, terrain.lastLayer);
        assertEquals(4, terrain.lastScale);

        terrain.busy = true;
        HttpRouter.Response busy = router.handle(new HttpRouter.Request(
            "GET", "/api/tiles", "dim=minecraft:overworld&rx=0&rz=0",
            Map.of(), null
        ));
        assertEquals(503, busy.status());
        assertEquals("Tile generation busy. Retry shortly.",
            new String(busy.body(), StandardCharsets.UTF_8));
        terrain.busy = false;

        HttpRouter.Response coverage = router.handle(new HttpRouter.Request(
            "GET", "/api/coverage", "dim=minecraft:overworld&minRx=0&maxRx=2&minRz=-1&maxRz=1",
            Map.of(), null
        ));
        assertEquals(200, coverage.status());
        assertEquals(1, terrain.coverageCalls);

        HttpRouter.Response badCoverage = router.handle(new HttpRouter.Request(
            "GET", "/api/coverage", "dim=Bad Dim&minRx=0&maxRx=2&minRz=-1&maxRz=1",
            Map.of(), null
        ));
        assertEquals(400, badCoverage.status());
        assertEquals("Invalid dimension identifier", json(badCoverage).get("error").getAsString());

        HttpRouter.Response inspect = router.handle(new HttpRouter.Request(
            "GET", "/api/inspect", "dim=minecraft:overworld&x=10&z=-20",
            Map.of(), null
        ));
        assertEquals(200, inspect.status());
        JsonObject inspectBody = json(inspect);
        assertEquals(10, inspectBody.get("x").getAsInt());
        assertEquals(-20, inspectBody.get("z").getAsInt());
        assertEquals(64, inspectBody.get("y").getAsInt());
        assertEquals("minecraft:plains", inspectBody.get("biome").getAsString());

        HttpRouter.Response avatar = router.handle(new HttpRouter.Request(
            "GET", "/api/avatar", "name=Alex", Map.of(), null
        ));
        assertEquals(200, avatar.status());
        assertEquals("image/png", avatar.headers().get("Content-Type"));
        assertArrayEquals(new byte[] {1, 2, 3}, avatar.body());
    }
}
