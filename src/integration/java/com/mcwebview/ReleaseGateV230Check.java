package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * End-to-end v2.3.0 release gate on an upgraded v2.2.0 fixture:
 * 1) Seed 6 pins, 2 portal pairs, 1 collection, and an enabled empty community.
 * 2) Enforce admin auth, draft/publish a 4-stop cross-dimension route event.
 * 3) Persist player check-ins across restart and complete both players.
 * 4) Delete a portal pin live, verify graceful degradation and portal pairs.
 * 5) Restore a stopped-server backup and verify full recovery.
 */
public final class ReleaseGateV230Check {
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    private static final String ADMIN_TOKEN = "release-gate-v230-admin-token";
    private static final String OW = "minecraft:overworld";
    private static final String NETHER = "minecraft:the_nether";
    private static final String EVENT_TITLE = "Cross-Dimension Relay";
    private static final String PAIR_STD = "10000000-0000-0000-0000-000000000001";
    private static final String PAIR_OFF = "10000000-0000-0000-0000-000000000002";
    private static final String COLLECTION_ID = "20000000-0000-0000-0000-000000000001";
    private static final List<String> ROUTE_PINS = List.of("ow-start", "ow-off", "ne-off", "ne-dest");

    private record Harness(PinStore pins, CommunityHub hub, HttpRouter router) {
        void stop() {
            hub.stop();
            pins.stop();
        }
    }

    private static void check(boolean ok, String detail) {
        if (!ok) {
            throw new AssertionError(detail);
        }
    }

    private static JsonObject pin(String id, String name, String category, String dimension,
                                  int x, int z, int radius, long now) {
        JsonObject obj = new JsonObject();
        obj.addProperty("id", id);
        obj.addProperty("name", name);
        obj.addProperty("category", category);
        obj.addProperty("dimension", dimension);
        obj.addProperty("x", x);
        obj.addProperty("y", 64);
        obj.addProperty("z", z);
        obj.addProperty("note", "");
        obj.addProperty("color", "portal".equals(category) ? "#a855f7" : "#f97316");
        obj.addProperty("createdBy", "Web");
        obj.addProperty("createdAt", now);
        obj.addProperty("updatedAt", now);
        obj.addProperty("locked", false);
        obj.addProperty("radius", radius);
        return obj;
    }

    private static JsonObject pair(String id, String overworldId, String netherId) {
        JsonObject obj = new JsonObject();
        obj.addProperty("id", id);
        obj.addProperty("overworldId", overworldId);
        obj.addProperty("netherId", netherId);
        return obj;
    }

    private static void writeInitialWorld(Path dir, long now) throws IOException {
        JsonArray pins = new JsonArray();
        pins.add(pin("ow-start", "Overworld Start", "poi", OW, 0, 0, 16, now));
        pins.add(pin("ow-std", "Overworld Portal", "portal", OW, 160, 0, 0, now));
        pins.add(pin("ne-std", "Nether Portal", "portal", NETHER, 20, 0, 0, now));
        pins.add(pin("ow-off", "Overworld Off-Portal", "portal", OW, 80, 0, 0, now));
        pins.add(pin("ne-off", "Nether Off-Portal", "portal", NETHER, 170, 0, 0, now));
        pins.add(pin("ne-dest", "Nether Destination", "poi", NETHER, 200, 0, 16, now));
        Files.writeString(dir.resolve("mcwebview-pins.json"), GSON.toJson(pins), StandardCharsets.UTF_8);

        JsonArray pairs = new JsonArray();
        pairs.add(pair(PAIR_STD, "ow-std", "ne-std"));
        pairs.add(pair(PAIR_OFF, "ow-off", "ne-off"));
        Files.writeString(dir.resolve("mcwebview-portal-pairs.json"), GSON.toJson(pairs), StandardCharsets.UTF_8);

        JsonObject collection = new JsonObject();
        collection.addProperty("id", COLLECTION_ID);
        collection.addProperty("name", "Cross-Dimension Route");
        JsonArray members = new JsonArray();
        ROUTE_PINS.forEach(members::add);
        collection.add("pinIds", members);
        JsonArray collections = new JsonArray();
        collections.add(collection);
        Files.writeString(dir.resolve("mcwebview-collections.json"), GSON.toJson(collections), StandardCharsets.UTF_8);

        Files.writeString(dir.resolve("mcwebview-community.json"), """
            {
              "enabled": true,
              "holidayMode": false,
              "announcements": [],
              "featuredCollectionIds": [],
              "notifications": {
                "announcements": true,
                "reminders": true,
                "cancellations": true,
                "reminded": []
              },
              "events": []
            }
            """, StandardCharsets.UTF_8);
        Files.writeString(dir.resolve("mcwebview-tour-progress.json"), "{\"events\":{}}", StandardCharsets.UTF_8);
    }

    private static Harness startHarness(Path worldDir, WebViewConfig config) {
        PinStore pins = new PinStore();
        CommunityHub hub = new CommunityHub(CommunityHub.WaypointCatalog.fromPinStore(pins));
        pins.start(worldDir.resolve("mcwebview-pins.json"));
        hub.start(worldDir.resolve("mcwebview-community.json"), worldDir.resolve("mcwebview-tour-progress.json"));
        HttpRouter router = new HttpRouter(new WebViewHttpServer.Dependencies(
            null, null, pins, null, null, null, hub, null
        ));
        router.setConfig(config);
        return new Harness(pins, hub, router);
    }

    private static HttpRouter.Request request(String method, String path, String body) {
        return new HttpRouter.Request(
            method, path, null, Map.of(),
            body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8)
        );
    }

    private static JsonObject parseObject(HttpRouter.Response res) {
        return JsonParser.parseString(new String(res.body(), StandardCharsets.UTF_8)).getAsJsonObject();
    }

    private static JsonObject eventById(JsonObject payload, String id) {
        for (JsonElement entry : payload.getAsJsonArray("events")) {
            JsonObject event = entry.getAsJsonObject();
            if (id.equals(event.get("id").getAsString())) {
                return event;
            }
        }
        return null;
    }

    private static Set<String> eventIds(CommunityHub hub) {
        Set<String> ids = new HashSet<>();
        for (JsonElement entry : hub.adminJson().getAsJsonArray("events")) {
            ids.add(entry.getAsJsonObject().get("id").getAsString());
        }
        return ids;
    }

    private static String newEventId(CommunityHub hub, Set<String> before) {
        for (JsonElement entry : hub.adminJson().getAsJsonArray("events")) {
            String id = entry.getAsJsonObject().get("id").getAsString();
            if (!before.contains(id)) {
                return id;
            }
        }
        throw new AssertionError("Expected a newly saved event");
    }

    private static void checkIn(Harness h, long now, String uuid, String name, String dimension, double x, double z) {
        h.hub.recordTourCheckInSamples(
            List.of(new TourProgressStore.PlayerSample(uuid, name, dimension, x, z)), now
        );
    }

    private static void assertProgress(CommunityHub hub, String eventId, String uuid,
                                       int expectedCheckIns, boolean expectedCompleted) {
        TourProgressStore.PlayerProgress p = hub.tourStatus(eventId, uuid);
        check(p != null, "Missing tour progress for " + uuid);
        check(p.checkIns().size() == expectedCheckIns,
            "Expected " + expectedCheckIns + " check-ins for " + uuid + ", got " + p.checkIns());
        check((p.completedAt() > 0) == expectedCompleted,
            "Expected completed=" + expectedCompleted + " for " + uuid + ", got completedAt=" + p.completedAt());
    }

    private static void copyJsonFiles(Path source, Path target) throws IOException {
        Files.createDirectories(target);
        try (var stream = Files.list(source)) {
            for (Path file : stream.filter(Files::isRegularFile).toList()) {
                Files.copy(file, target.resolve(file.getFileName()), StandardCopyOption.REPLACE_EXISTING);
            }
        }
    }

    private static void deleteTree(Path path) throws IOException {
        if (!Files.exists(path)) {
            return;
        }
        try (var stream = Files.walk(path)) {
            for (Path entry : stream.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(entry);
            }
        }
    }

    public static void main(String[] args) throws Exception {
        Path worldDir = Files.createTempDirectory("release-gate-v230");
        Path backupDir = Files.createTempDirectory("release-gate-v230-backup");
        Harness h = null;
        try {
            writeInitialWorld(worldDir, System.currentTimeMillis());
            WebViewConfig config = new WebViewConfig();
            config.adminToken = ADMIN_TOKEN;
            config.publicUrl = "https://map.example.org";
            config.enableWebPinEditing = true;
            config.allowCors = true;

            h = startHarness(worldDir, config);
            check(h.pins.listPins(null).size() == 6, "Expected 6 seeded pins");
            check(h.pins.portalPairs.list().size() == 2, "Expected 2 seeded portal pairs");
            check(h.pins.collections.list().size() == 1, "Expected 1 seeded collection");

            HttpRouter.Response denied = h.router.handle(request(
                "POST", "/api/admin/community", "{\"action\":\"setEnabled\",\"enabled\":false}"
            ));
            check(denied.status() == 401 || denied.status() == 403,
                "Unauthenticated admin POST must be 401/403, got " + denied.status());

            long now = System.currentTimeMillis();
            long startsAt = now - 60_000L;
            long endsAt = now + 3_600_000L;
            Set<String> before = eventIds(h.hub);
            h.hub.handleAction(JsonParser.parseString("""
                {
                  "action": "saveEvent",
                  "title": "%s",
                  "description": "Four stops across Overworld and The Nether.",
                  "targetType": "route",
                  "routePinIds": ["ow-start", "ow-off", "ne-off", "ne-dest"],
                  "startsAt": %d,
                  "endsAt": %d
                }
                """.formatted(EVENT_TITLE, startsAt, endsAt)).getAsJsonObject());
            String eventId = newEventId(h.hub, before);
            check(eventById(h.hub.publicJson(now), eventId) == null, "Draft event leaked into publicJson");

            h.hub.handleAction(JsonParser.parseString(
                "{\"action\":\"publishEvent\",\"id\":\"" + eventId + "\"}"
            ).getAsJsonObject());
            check(eventById(h.hub.publicJson(now), eventId) != null, "Published event missing from publicJson");
            HttpRouter.Response published = h.router.handle(request("GET", "/api/community", null));
            check(published.status() == 200, "Expected GET /api/community 200, got " + published.status());
            check(eventById(parseObject(published), eventId) != null, "Published event missing from HTTP payload");

            h.hub.joinTour(eventId, "uuid-alpha", "Alpha");
            h.hub.joinTour(eventId, "uuid-beta", "Beta");
            long checkNow = System.currentTimeMillis();
            checkIn(h, checkNow, "uuid-alpha", "Alpha", OW, 0, 0);
            checkIn(h, checkNow, "uuid-alpha", "Alpha", OW, 80, 0);
            checkIn(h, checkNow, "uuid-beta", "Beta", OW, 0, 0);
            assertProgress(h.hub, eventId, "uuid-alpha", 2, false);
            assertProgress(h.hub, eventId, "uuid-beta", 1, false);

            h.stop();
            h = startHarness(worldDir, config);
            assertProgress(h.hub, eventId, "uuid-alpha", 2, false);
            assertProgress(h.hub, eventId, "uuid-beta", 1, false);

            long afterRestart = System.currentTimeMillis();
            checkIn(h, afterRestart, "uuid-alpha", "Alpha", NETHER, 170, 0);
            checkIn(h, afterRestart, "uuid-alpha", "Alpha", NETHER, 200, 0);
            assertProgress(h.hub, eventId, "uuid-alpha", 4, true);
            checkIn(h, afterRestart, "uuid-beta", "Beta", OW, 80, 0);
            checkIn(h, afterRestart, "uuid-beta", "Beta", NETHER, 170, 0);
            checkIn(h, afterRestart, "uuid-beta", "Beta", NETHER, 200, 0);
            assertProgress(h.hub, eventId, "uuid-beta", 4, true);
            JsonObject progress = h.hub.adminTourProgressJson(eventId);
            check(progress != null && progress.get("enrolledCount").getAsInt() == 2
                && progress.get("completedCount").getAsInt() == 2,
                "Expected adminTourProgressJson enrolledCount=2 completedCount=2, got " + progress);

            h.stop();
            copyJsonFiles(worldDir, backupDir);
            h = startHarness(worldDir, config);
            PinStore.Pin removed = h.pins.deletePin("ne-off", true);
            check(removed != null && "ne-off".equals(removed.id()), "Expected deleted portal pin ne-off");
            check(h.pins.listPins(null).size() == 5, "Expected 5 pins after deleting ne-off");
            HttpRouter.Response degraded = h.router.handle(request("GET", "/api/community", null));
            check(degraded.status() == 200, "Expected GET /api/community 200 after pin deletion, got " + degraded.status());
            JsonObject degradedEvent = eventById(parseObject(degraded), eventId);
            check(degradedEvent != null, "Event missing from public payload after pin deletion");
            JsonObject dest = degradedEvent.getAsJsonObject("destination");
            check(dest.get("missingStops").getAsInt() == 1,
                "Expected missingStops=1 after deleting ne-off, got " + dest);
            check(dest.get("available").getAsBoolean(),
                "Expected surviving stops to remain available, got " + dest);
            check(h.pins.portalPairs.list().size() == 2,
                "Expected 2 portal pairs to remain listed after pin deletion");

            h.stop();
            copyJsonFiles(backupDir, worldDir);
            h = startHarness(worldDir, config);
            check(h.pins.listPins(null).size() == 6, "Expected 6 pins after backup restore");
            JsonObject restored = eventById(h.hub.publicJson(System.currentTimeMillis()), eventId);
            check(restored != null, "Event missing after backup restore");
            JsonObject restoredDest = restored.getAsJsonObject("destination");
            check(restoredDest.get("missingStops").getAsInt() == 0,
                "Expected missingStops=0 after backup restore, got " + restoredDest);
            check(restoredDest.get("available").getAsBoolean(), "Expected restored destination available");
            check(h.pins.portalPairs.list().size() == 2, "Expected 2 portal pairs after backup restore");

            System.out.println("Release gate v2.3.0 checks passed");
        } finally {
            if (h != null) {
                h.stop();
            }
            deleteTree(worldDir);
            deleteTree(backupDir);
        }
    }
}
