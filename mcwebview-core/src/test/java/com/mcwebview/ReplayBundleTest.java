package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;

class ReplayBundleTest {
    private static final String TOKEN = "replay-test-admin-token";
    private static final Set<String> TOP_LEVEL_KEYS = Set.of(
        "schemaVersion", "kind", "pins", "route", "tiles", "frames"
    );
    private static final Set<String> TOUR_FRAME_KEYS = Set.of("atMs", "phase", "attendance", "completed");
    private static final Set<String> INCIDENT_FRAME_KEYS = Set.of(
        "atMs", "mspt", "tps", "loadedChunks", "queuedChunks", "onlinePlayers"
    );
    private static final Set<String> CANONICAL_DIMS = Set.of(
        "minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"
    );

    @TempDir
    Path tempDir;

    private WebViewConfig config;
    private PinStore pinStore;
    private CommunityHub community;
    private ServerOpsTracker tracker;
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
        config = new WebViewConfig();
        config.adminToken = TOKEN;
        config.incidentSustainSeconds = 5;
        tracker = new ServerOpsTracker(Clock.fixed(Instant.ofEpochMilli(1_700_000_000_000L), ZoneOffset.UTC));
        router = new HttpRouter(new WebViewHttpServer.Dependencies(
            null, null, pinStore, tracker, null, null, community, null
        ));
        router.setConfig(config);
        router.ops().start(config, tempDir.resolve("mcwebview-experiments.json"));
        JsonObject enable = new JsonObject();
        enable.addProperty("action", "setEnabled");
        enable.addProperty("enabled", true);
        community.handleAction(enable);
    }

    @AfterEach
    void tearDown() {
        if (router != null) {
            router.ops().close();
        }
        if (community != null) {
            community.stop();
        }
        if (pinStore != null) {
            pinStore.stop();
        }
    }

    private HttpRouter.Request request(String method, String rawQuery, boolean auth) {
        Map<String, String> headers = auth ? Map.of("X-Admin-Token", TOKEN) : Map.of();
        return new HttpRouter.Request(
            method,
            "/api/admin/replay",
            rawQuery,
            headers,
            new byte[0]
        );
    }

    private HttpRouter.Response get(String rawQuery, boolean auth) {
        return router.handle(request("GET", rawQuery, auth));
    }

    private static String body(HttpRouter.Response response) {
        return new String(response.body(), StandardCharsets.UTF_8);
    }

    private static JsonObject json(HttpRouter.Response response) {
        return JsonParser.parseString(body(response)).getAsJsonObject();
    }

    private String addPin(
        String name,
        String dimension,
        int x,
        int y,
        int z,
        String note,
        String creator,
        Integer radius
    ) {
        return pinStore.addPin(
            name,
            "poi",
            dimension,
            x,
            y,
            z,
            note,
            "#336699",
            creator,
            500,
            radius
        ).id();
    }

    private String saveEvent(
        String title,
        String description,
        long startsAt,
        long endsAt,
        String targetType,
        String areaPinId,
        List<String> routePinIds,
        boolean huntMode,
        boolean sequentialClues,
        List<String> clues,
        boolean publish
    ) {
        Set<String> before = eventIds();
        JsonObject body = new JsonObject();
        body.addProperty("action", "saveEvent");
        body.addProperty("title", title);
        body.addProperty("description", description);
        body.addProperty("startsAt", startsAt);
        body.addProperty("endsAt", endsAt);
        body.addProperty("targetType", targetType);
        body.addProperty("areaPinId", areaPinId == null ? "" : areaPinId);
        JsonArray route = new JsonArray();
        if (routePinIds != null) {
            for (String id : routePinIds) {
                route.add(id);
            }
        }
        body.add("routePinIds", route);
        body.addProperty("huntMode", huntMode);
        body.addProperty("sequentialClues", sequentialClues);
        JsonArray clueArray = new JsonArray();
        if (clues != null) {
            for (String clue : clues) {
                clueArray.add(clue);
            }
        }
        body.add("clues", clueArray);
        community.handleAction(body);
        Set<String> after = eventIds();
        after.removeAll(before);
        assertEquals(1, after.size(), "Expected exactly one new event");
        String eventId = after.iterator().next();
        if (publish) {
            JsonObject publishBody = new JsonObject();
            publishBody.addProperty("action", "publishEvent");
            publishBody.addProperty("id", eventId);
            community.handleAction(publishBody);
        }
        return eventId;
    }

    private Set<String> eventIds() {
        Set<String> ids = new HashSet<>();
        JsonArray events = community.adminJson().getAsJsonArray("events");
        for (JsonElement element : events) {
            ids.add(element.getAsJsonObject().get("id").getAsString());
        }
        return ids;
    }

    private void setRecap(String eventId, boolean publish, boolean names) {
        JsonObject body = new JsonObject();
        body.addProperty("action", "setRecap");
        body.addProperty("id", eventId);
        body.addProperty("recapPublished", publish);
        body.addProperty("recapNamesEnabled", names);
        community.handleAction(body);
    }

    private static void assertNoCanaries(String raw, List<String> canaries) {
        for (String canary : canaries) {
            assertFalse(raw.contains(canary), "Private canary leaked: " + canary);
        }
    }

    private static void assertBundleShape(JsonObject bundle, String kind) {
        assertEquals(TOP_LEVEL_KEYS, bundle.keySet());
        assertEquals(1, bundle.get("schemaVersion").getAsInt());
        assertEquals(kind, bundle.get("kind").getAsString());
        assertTrue(bundle.get("pins").isJsonArray());
        assertTrue(bundle.get("route").isJsonArray());
        assertTrue(bundle.get("tiles").isJsonArray());
        assertTrue(bundle.get("frames").isJsonArray());
        assertTrue(bundle.getAsJsonArray("pins").size() <= ReplayBundle.MAX_PINS);
        assertTrue(bundle.getAsJsonArray("route").size() <= ReplayBundle.MAX_ROUTE);
        assertTrue(bundle.getAsJsonArray("tiles").size() <= ReplayBundle.MAX_TILES);
        assertTrue(bundle.getAsJsonArray("frames").size() <= ReplayBundle.MAX_FRAMES);
        for (JsonElement element : bundle.getAsJsonArray("pins")) {
            JsonObject pin = element.getAsJsonObject();
            assertEquals(Set.of("dimension", "x", "y", "z"), pin.keySet());
            assertTrue(CANONICAL_DIMS.contains(pin.get("dimension").getAsString()));
            assertTrue(Math.abs(pin.get("x").getAsLong()) <= 30_000_000L);
            assertTrue(Math.abs(pin.get("y").getAsLong()) <= 2048L);
            assertTrue(Math.abs(pin.get("z").getAsLong()) <= 30_000_000L);
        }
        for (JsonElement element : bundle.getAsJsonArray("route")) {
            int index = element.getAsInt();
            assertTrue(index >= 0 && index < bundle.getAsJsonArray("pins").size());
        }
        for (JsonElement element : bundle.getAsJsonArray("tiles")) {
            JsonObject tile = element.getAsJsonObject();
            assertEquals(Set.of("dim", "rx", "rz", "png"), tile.keySet());
            assertTrue(CANONICAL_DIMS.contains(tile.get("dim").getAsString()));
            String png = tile.get("png").getAsString();
            assertFalse(png.startsWith("data:"));
            assertTrue(png.matches("[A-Za-z0-9+/]+={0,2}"));
            byte[] decoded = Base64.getDecoder().decode(png);
            assertTrue(decoded.length > 0 && decoded.length <= ReplayBundle.MAX_TILE_BYTES);
        }
    }

    private static List<Long> frameTimes(JsonArray frames) {
        List<Long> times = new ArrayList<>();
        for (JsonElement element : frames) {
            times.add(element.getAsJsonObject().get("atMs").getAsLong());
        }
        return times;
    }

    @Test
    void tourReplayProjectsOnlyPublicCoordinatesAndAggregateRecap() throws Exception {
        String pinNameA = "CANARY_PIN_NAME_A";
        String pinNameB = "CANARY_PIN_NAME_B";
        String pinNameC = "CANARY_PIN_NAME_C";
        String note = "CANARY_NOTE_SECRET";
        String creator = "CANARY_CREATOR";
        String title = "CANARY_EVENT_TITLE";
        String description = "CANARY_EVENT_DESCRIPTION";
        String clue = "CANARY_HUNT_CLUE";
        String playerName = "CANARY_PLAYER_NAME";
        long now = System.currentTimeMillis();
        long startsAt = now - 7_200_000L;
        long endsAt = now - 3_600_000L;
        String a = addPin(pinNameA, "minecraft:overworld", 100, 70, -50, note, creator, null);
        String b = addPin(pinNameB, "minecraft:the_nether", -120, 80, 60, note, creator, null);
        String c = addPin(pinNameC, "minecraft:secret_dimension", 500, 64, 500, note, creator, null);
        String eventId = saveEvent(
            title, description, startsAt, endsAt, "route", "", List.of(a, b, c),
            false, true, List.of(clue), true
        );
        String playerUuid = UUID.randomUUID().toString();
        community.joinTour(eventId, playerUuid, playerName);
        assertTrue(community.setRecapConsent(eventId, playerUuid, true));
        setRecap(eventId, true, true);

        HttpRouter.Response response = get("kind=tour&eventId=" + eventId, true);
        assertEquals(200, response.status());
        assertEquals("application/json; charset=utf-8", response.headers().get("Content-Type"));
        assertEquals("no-store", response.headers().get("Cache-Control"));
        String disposition = response.headers().get("Content-Disposition");
        assertNotNull(disposition);
        assertTrue(disposition.startsWith("attachment;"));
        assertTrue(disposition.contains("replay-tour.json"));
        assertFalse(body(response).contains("data:image"));

        String raw = body(response);
        assertNoCanaries(raw, List.of(
            pinNameA, pinNameB, pinNameC, note, creator, title, description, clue, playerName, eventId, a, b, c
        ));
        JsonObject bundle = json(response);
        assertBundleShape(bundle, "tour");
        JsonArray pins = bundle.getAsJsonArray("pins");
        assertEquals(2, pins.size());
        JsonObject first = pins.get(0).getAsJsonObject();
        assertEquals("minecraft:overworld", first.get("dimension").getAsString());
        assertEquals(100, first.get("x").getAsInt());
        assertEquals(70, first.get("y").getAsInt());
        assertEquals(-50, first.get("z").getAsInt());
        JsonObject second = pins.get(1).getAsJsonObject();
        assertEquals("minecraft:the_nether", second.get("dimension").getAsString());
        assertEquals(-120, second.get("x").getAsInt());
        assertEquals(80, second.get("y").getAsInt());
        assertEquals(60, second.get("z").getAsInt());
        JsonArray route = bundle.getAsJsonArray("route");
        assertEquals(List.of(0, 1), List.of(route.get(0).getAsInt(), route.get(1).getAsInt()));
        assertEquals(0, bundle.getAsJsonArray("tiles").size());

        JsonArray frames = bundle.getAsJsonArray("frames");
        assertEquals(2, frames.size());
        JsonObject start = frames.get(0).getAsJsonObject();
        JsonObject end = frames.get(1).getAsJsonObject();
        assertEquals(Set.of("atMs", "phase"), start.keySet());
        assertEquals(0L, start.get("atMs").getAsLong());
        assertEquals("start", start.get("phase").getAsString());
        assertFalse(start.has("attendance"));
        assertFalse(start.has("completed"));
        assertEquals(endsAt - startsAt, end.get("atMs").getAsLong());
        assertEquals("end", end.get("phase").getAsString());
        assertEquals(1, end.get("attendance").getAsInt());
        assertEquals(0, end.get("completed").getAsInt());
        for (JsonElement element : frames) {
            assertTrue(TOUR_FRAME_KEYS.containsAll(element.getAsJsonObject().keySet()));
        }
        assertFalse(raw.contains("\"startsAt\""));
        assertFalse(raw.contains("\"endsAt\""));
    }

    @Test
    void tourReplaySupportsPublishedAreaAndRejectsIneligibleEvents() throws Exception {
        long now = System.currentTimeMillis();
        String areaName = "CANARY_AREA_NAME";
        String areaPin = addPin(areaName, "minecraft:the_end", 10, 64, 20, "CANARY_AREA_NOTE", "CANARY", 32);
        String areaEvent = saveEvent(
            "CANARY_AREA_TITLE", "CANARY_AREA_DESC", now - 7_200_000L, now - 3_600_000L,
            "area", areaPin, List.of(), false, true, List.of(), true
        );
        setRecap(areaEvent, true, false);
        HttpRouter.Response areaResponse = get("kind=tour&eventId=" + areaEvent, true);
        assertEquals(200, areaResponse.status());
        String areaRaw = body(areaResponse);
        assertNoCanaries(areaRaw, List.of(areaName, "CANARY_AREA_NOTE", "CANARY_AREA_TITLE", areaEvent, areaPin));
        JsonObject areaBundle = json(areaResponse);
        assertBundleShape(areaBundle, "tour");
        assertEquals(1, areaBundle.getAsJsonArray("pins").size());
        JsonObject areaPoint = areaBundle.getAsJsonArray("pins").get(0).getAsJsonObject();
        assertEquals("minecraft:the_end", areaPoint.get("dimension").getAsString());
        assertEquals(10, areaPoint.get("x").getAsInt());
        assertEquals(64, areaPoint.get("y").getAsInt());
        assertEquals(20, areaPoint.get("z").getAsInt());
        assertEquals(0, areaBundle.getAsJsonArray("route").size());

        String p1 = addPin("CANARY_R1", "minecraft:overworld", 1, 64, 1, "", "", null);
        String p2 = addPin("CANARY_R2", "minecraft:overworld", 2, 64, 2, "", "", null);
        String draft = saveEvent(
            "CANARY_DRAFT", "d", now - 7_200_000L, now - 3_600_000L, "route", "", List.of(p1, p2),
            false, true, List.of(), false
        );
        assertEquals(404, get("kind=tour&eventId=" + draft, true).status());

        String noRecap = saveEvent(
            "CANARY_NORECAP", "d", now - 7_200_000L, now - 3_600_000L, "route", "", List.of(p1, p2),
            false, true, List.of(), true
        );
        assertEquals(404, get("kind=tour&eventId=" + noRecap, true).status());

        String notEnded = saveEvent(
            "CANARY_LIVE", "d", now - 60_000L, now + 3_600_000L, "route", "", List.of(p1, p2),
            false, true, List.of(), true
        );
        assertEquals(404, get("kind=tour&eventId=" + notEnded, true).status());

        String hunt = saveEvent(
            "CANARY_HUNT_TITLE", "d", now - 7_200_000L, now - 3_600_000L, "route", "", List.of(p1, p2),
            true, true, List.of("CANARY_HUNT_CLUE"), true
        );
        setRecap(hunt, true, false);
        HttpRouter.Response huntResponse = get("kind=tour&eventId=" + hunt, true);
        assertEquals(200, huntResponse.status());
        JsonObject huntBundle = JsonParser.parseString(body(huntResponse)).getAsJsonObject();
        assertTrue(huntBundle.getAsJsonArray("pins").isEmpty());
        assertTrue(huntBundle.getAsJsonArray("route").isEmpty());
        assertTrue(huntBundle.getAsJsonArray("tiles").isEmpty());
        assertNoCanaries(body(huntResponse), List.of("CANARY_HUNT_TITLE", "CANARY_HUNT_CLUE", p1, p2, hunt));
    }

    @Test
    void replayRequiresAdminAndValidKindAndSelector() {
        assertEquals(401, get("kind=tour&eventId=missing", false).status());
        HttpRouter.Response wrong = router.handle(new HttpRouter.Request(
            "GET", "/api/admin/replay", "kind=incident&incident=0",
            Map.of("X-Admin-Token", "wrong"), new byte[0]
        ));
        assertEquals(401, wrong.status());
        assertEquals(405, router.handle(request("POST", "kind=tour&eventId=missing", true)).status());
        assertEquals(204, router.handle(request("OPTIONS", "kind=tour", false)).status());
        assertEquals(400, get("kind=tour", true).status());
        assertEquals(400, get("kind=other", true).status());
        assertEquals(400, get("kind=tour&eventId=%20", true).status());
        assertEquals(400, get("kind=incident", true).status());
        assertEquals(400, get("kind=incident&incident=-1", true).status());
        assertEquals(400, get("kind=incident&incident=abc", true).status());
        assertEquals(400, get("kind=incident&incident=1.5", true).status());
        assertEquals(403, get("kind=incident&incident=0", true).status());
    }

    private static void sample(
        ServerOpsRuntime ops,
        long ts,
        double mspt,
        double tps,
        int onlinePlayers,
        int loadedChunks,
        int queuedChunks
    ) {
        ops.sample(new ServerOpsTracker.MetricSample(
            ts, tps, mspt, 100, 512, onlinePlayers, loadedChunks, queuedChunks
        ));
    }

    @Test
    void incidentReplayUsesNumericRelativeFramesAndZeroBasedReportSelector() throws Exception {
        router.ops().changeExperiment("incidentCapture", true);
        ServerOpsRuntime ops = router.ops();
        sample(ops, 1_000, 20, 20.0, 4, 10, 0);
        sample(ops, 5_000, 82, 12.0, 5, 20, 2);
        sample(ops, 10_000, 90, 10.0, 6, 30, 4);
        sample(ops, 15_000, 70, 14.0, 7, 40, 1);
        sample(ops, 60_000, 25, 19.0, 3, 25, 0);
        sample(ops, 70_000, 85, 11.0, 8, 50, 5);
        sample(ops, 75_000, 88, 9.0, 9, 60, 6);

        HttpRouter.Response newest = get("kind=incident&incident=0", true);
        assertEquals(200, newest.status());
        assertEquals("application/json; charset=utf-8", newest.headers().get("Content-Type"));
        assertEquals("no-store", newest.headers().get("Cache-Control"));
        String disposition = newest.headers().get("Content-Disposition");
        assertNotNull(disposition);
        assertTrue(disposition.startsWith("attachment;"));
        assertTrue(disposition.contains("replay-incident.json"));
        String raw = body(newest);
        assertFalse(raw.contains("playerName"));
        assertFalse(raw.contains("uuid"));
        assertFalse(raw.contains("startedAt"));
        assertFalse(raw.contains("\"ts\""));
        assertNoCanaries(raw, List.of("CANARY", TOKEN));
        JsonObject bundle = json(newest);
        assertBundleShape(bundle, "incident");
        assertEquals(0, bundle.getAsJsonArray("pins").size());
        assertEquals(0, bundle.getAsJsonArray("route").size());
        assertEquals(0, bundle.getAsJsonArray("tiles").size());
        JsonArray frames = bundle.getAsJsonArray("frames");
        assertEquals(2, frames.size());
        assertEquals(List.of(0L, 5_000L), frameTimes(frames));
        JsonObject first = frames.get(0).getAsJsonObject();
        assertEquals(85.0, first.get("mspt").getAsDouble());
        assertEquals(11.0, first.get("tps").getAsDouble());
        assertEquals(50, first.get("loadedChunks").getAsInt());
        assertEquals(5, first.get("queuedChunks").getAsInt());
        assertEquals(8, first.get("onlinePlayers").getAsInt());
        JsonObject second = frames.get(1).getAsJsonObject();
        assertEquals(88.0, second.get("mspt").getAsDouble());
        assertEquals(60, second.get("loadedChunks").getAsInt());
        for (JsonElement element : frames) {
            JsonObject frame = element.getAsJsonObject();
            assertTrue(INCIDENT_FRAME_KEYS.containsAll(frame.keySet()));
            for (String key : frame.keySet()) {
                assertTrue(frame.get(key).isJsonPrimitive());
                assertTrue(frame.get(key).getAsJsonPrimitive().isNumber());
            }
            assertTrue(frame.get("atMs").getAsLong() >= 0);
            assertTrue(frame.get("mspt").getAsDouble() >= 0);
        }

        HttpRouter.Response older = get("kind=incident&incident=1", true);
        assertEquals(200, older.status());
        JsonObject olderBundle = json(older);
        assertBundleShape(olderBundle, "incident");
        JsonArray olderFrames = olderBundle.getAsJsonArray("frames");
        assertEquals(List.of(0L, 5_000L, 10_000L), frameTimes(olderFrames));
        assertEquals(82.0, olderFrames.get(0).getAsJsonObject().get("mspt").getAsDouble());
        assertEquals(70.0, olderFrames.get(2).getAsJsonObject().get("mspt").getAsDouble());
        assertEquals(404, get("kind=incident&incident=2", true).status());
    }

    private static byte[] tinyPng() {
        try {
            BufferedImage image = new BufferedImage(1, 1, BufferedImage.TYPE_INT_ARGB);
            image.setRGB(0, 0, 0xFFCC0000);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            assertTrue(ImageIO.write(image, "PNG", out));
            return out.toByteArray();
        } catch (Exception ex) {
            throw new AssertionError(ex);
        }
    }

    private String endedRouteEventWithPins(List<String> pinIds, long now) {
        String eventId = saveEvent(
            "CANARY_TILE_TITLE", "CANARY_TILE_DESC", now - 7_200_000L, now - 3_600_000L,
            "route", "", pinIds, false, true, List.of("CANARY_TILE_CLUE"), true
        );
        setRecap(eventId, true, false);
        return eventId;
    }

    @Test
    void tourReplayBoundsTilesAndSkipsBusyOrInvalidPngs() throws Exception {
        long now = System.currentTimeMillis();
        List<String> pinIds = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            pinIds.add(addPin(
                "CANARY_TILE_PIN_" + i,
                "minecraft:overworld",
                i * 8192,
                64,
                0,
                "CANARY_TILE_NOTE",
                "CANARY_TILE_CREATOR",
                null
            ));
        }
        String eventId = endedRouteEventWithPins(pinIds, now);
        byte[] png = tinyPng();

        JsonObject capped = ReplayBundle.buildTour(
            community,
            pinStore,
            now,
            eventId,
            (dim, rx, rz) -> png
        );
        assertBundleShape(capped, "tour");
        JsonArray tiles = capped.getAsJsonArray("tiles");
        assertEquals(4, tiles.size());
        assertEquals(List.of(0, 1, 2, 3), List.of(
            tiles.get(0).getAsJsonObject().get("rx").getAsInt(),
            tiles.get(1).getAsJsonObject().get("rx").getAsInt(),
            tiles.get(2).getAsJsonObject().get("rx").getAsInt(),
            tiles.get(3).getAsJsonObject().get("rx").getAsInt()
        ));

        AtomicInteger attempts = new AtomicInteger();
        JsonObject skipped = ReplayBundle.buildTour(
            community,
            pinStore,
            now,
            eventId,
            (dim, rx, rz) -> {
                attempts.incrementAndGet();
                if (rx == 0) {
                    throw new RegionTileEngine.TileBusyException();
                }
                if (rx == 1) {
                    return new byte[] {1, 2, 3, 4};
                }
                return png;
            }
        );
        assertBundleShape(skipped, "tour");
        assertEquals(5, attempts.get());
        JsonArray skippedTiles = skipped.getAsJsonArray("tiles");
        assertEquals(3, skippedTiles.size());
        assertEquals(2, skippedTiles.get(0).getAsJsonObject().get("rx").getAsInt());
        assertEquals(4, skippedTiles.get(2).getAsJsonObject().get("rx").getAsInt());
    }

    @Test
    void tourReplayAttachesValidOverviewTileFromRegionTileEngine() throws Exception {
        long now = System.currentTimeMillis();
        String dim = "minecraft:overworld";
        String pinId = addPin(
            "CANARY_OVERVIEW_PIN",
            dim,
            -2048,
            64,
            -2048,
            "CANARY_OVERVIEW_NOTE",
            "CANARY_OVERVIEW_CREATOR",
            32
        );
        String eventId = saveEvent(
            "CANARY_OVERVIEW_TITLE", "CANARY_OVERVIEW_DESC",
            now - 7_200_000L, now - 3_600_000L,
            "area", pinId, List.of(), false, true, List.of(), true
        );
        setRecap(eventId, true, false);

        Path tilesDir = tempDir.resolve("tiles");
        try (RegionTileEngine engine = new RegionTileEngine(tilesDir)) {
            int[] colors = new int[256];
            java.util.Arrays.fill(colors, 0xFFCC0000 | RegionTileEngine.FLAG_NO_SHADE);
            short[] heights = new short[256];
            java.util.Arrays.fill(heights, (short) 64);
            short[] biomes = new short[16];
            short plains = engine.internBiome("minecraft:plains");
            java.util.Arrays.fill(biomes, plains);
            engine.applyChunkPixels(new RegionTileEngine.ChunkPixels(dim, -128, -128, colors, heights, biomes));
            engine.flushAllDirtyRegions();

            JsonObject bundle = ReplayBundle.buildTour(
                community,
                pinStore,
                now,
                eventId,
                (tileDim, rx, rz) -> engine.getTilePng(
                    tileDim, RegionTileEngine.LAYER_TERRAIN, rx, rz, ReplayBundle.OVERVIEW_SCALE
                )
            );
            assertBundleShape(bundle, "tour");
            JsonArray tiles = bundle.getAsJsonArray("tiles");
            assertEquals(1, tiles.size());
            JsonObject tile = tiles.get(0).getAsJsonObject();
            assertEquals(dim, tile.get("dim").getAsString());
            assertEquals(-1, tile.get("rx").getAsInt());
            assertEquals(-1, tile.get("rz").getAsInt());
            String encoded = tile.get("png").getAsString();
            assertFalse(encoded.startsWith("data:"));
            byte[] png = Base64.getDecoder().decode(encoded);
            BufferedImage image = ImageIO.read(new ByteArrayInputStream(png));
            assertNotNull(image);
            assertEquals(512, image.getWidth());
            assertEquals(512, image.getHeight());
            assertEquals(0xFFCC0000, image.getRGB(384, 384));
            assertEquals(0, image.getRGB(0, 0));
        }
    }
}
