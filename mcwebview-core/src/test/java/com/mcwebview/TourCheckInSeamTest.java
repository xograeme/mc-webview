package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TourCheckInSeamTest {
    @TempDir
    Path tempDir;

    private static final class CountingCatalog implements CommunityHub.WaypointCatalog {
        private final List<CommunityHub.PinInfo> pins;
        private final AtomicInteger pinsCalls = new AtomicInteger();

        CountingCatalog(List<CommunityHub.PinInfo> pins) {
            this.pins = pins;
        }

        @Override
        public List<CommunityHub.CollectionInfo> collections() {
            return List.of();
        }

        @Override
        public List<CommunityHub.PinInfo> pins() {
            pinsCalls.incrementAndGet();
            return pins;
        }
    }

    private CommunityHub startHub(CountingCatalog catalog) {
        CommunityHub hub = new CommunityHub(catalog);
        hub.start(
            tempDir.resolve("mcwebview-community.json"),
            tempDir.resolve("mcwebview-tour-progress.json")
        );
        JsonObject enable = new JsonObject();
        enable.addProperty("action", "setEnabled");
        enable.addProperty("enabled", true);
        hub.handleAction(enable);
        return hub;
    }

    private static Set<String> eventIds(JsonObject admin) {
        Set<String> ids = new HashSet<>();
        for (JsonElement element : admin.getAsJsonArray("events")) {
            ids.add(element.getAsJsonObject().get("id").getAsString());
        }
        return ids;
    }

    private static String savePublishedEvent(
        CommunityHub hub,
        String title,
        long startsAt,
        long endsAt,
        List<String> routePinIds,
        boolean huntMode,
        boolean sequentialClues,
        List<String> clues
    ) {
        Set<String> before = eventIds(hub.adminJson());
        JsonObject body = new JsonObject();
        body.addProperty("action", "saveEvent");
        body.addProperty("title", title);
        body.addProperty("description", "seam test");
        body.addProperty("startsAt", startsAt);
        body.addProperty("endsAt", endsAt);
        body.addProperty("targetType", "route");
        body.addProperty("areaPinId", "");
        JsonArray route = new JsonArray();
        for (String pinId : routePinIds) {
            route.add(pinId);
        }
        body.add("routePinIds", route);
        body.addProperty("huntMode", huntMode);
        body.addProperty("sequentialClues", sequentialClues);
        JsonArray clueArray = new JsonArray();
        for (String clue : clues) {
            clueArray.add(clue);
        }
        body.add("clues", clueArray);
        hub.handleAction(body);

        Set<String> after = eventIds(hub.adminJson());
        after.removeAll(before);
        assertEquals(1, after.size());
        String id = after.iterator().next();
        JsonObject publish = new JsonObject();
        publish.addProperty("action", "publishEvent");
        publish.addProperty("id", id);
        hub.handleAction(publish);
        return id;
    }

    @Test
    void idleTickDoesNotSnapshotPlayersOrWaypoints() {
        CountingCatalog catalog = new CountingCatalog(List.of(
            new CommunityHub.PinInfo("stop-1", "Gate", "poi", "minecraft:overworld", 0, 64, 0, 12)
        ));
        CommunityHub hub = startHub(catalog);
        try {
            catalog.pinsCalls.set(0);
            AtomicInteger sampleCalls = new AtomicInteger();
            Map<String, List<String>> feedback = hub.tickTourCheckIns(() -> {
                sampleCalls.incrementAndGet();
                return List.of(new TourProgressStore.PlayerSample(
                    "uuid-a", "Alpha", "minecraft:overworld", 0, 0));
            }, System.currentTimeMillis());
            assertTrue(feedback.isEmpty());
            assertEquals(0, sampleCalls.get());
            assertEquals(0, catalog.pinsCalls.get());
        } finally {
            hub.stop();
        }
    }

    @Test
    void activeTickUsesLazySamplesAndPreservesDimensionDistanceAndCompletion() {
        CountingCatalog catalog = new CountingCatalog(List.of(
            new CommunityHub.PinInfo("stop-1", "Gate", "poi", "minecraft:overworld", 0, 64, 0, 12),
            new CommunityHub.PinInfo("stop-2", "Court", "poi", "minecraft:overworld", 6, 64, 0, 12),
            new CommunityHub.PinInfo("stop-3", "Vault", "poi", "minecraft:the_nether", 0, 64, 0, 12)
        ));
        CommunityHub hub = startHub(catalog);
        try {
            long now = System.currentTimeMillis();
            String eventId = savePublishedEvent(
                hub,
                "Seam Tour",
                now - 60_000L,
                now + 3_600_000L,
                List.of("stop-1", "stop-2", "stop-3"),
                false,
                true,
                List.of("CLUE_1", "CLUE_2")
            );
            hub.joinTour(eventId, "uuid-a", "Alpha");
            catalog.pinsCalls.set(0);

            AtomicInteger sampleCalls = new AtomicInteger();
            Map<String, List<String>> wrongDimension = hub.tickTourCheckIns(() -> {
                sampleCalls.incrementAndGet();
                return List.of(new TourProgressStore.PlayerSample(
                    "uuid-a", "Alpha", "minecraft:the_end", 0, 0));
            }, now);
            assertTrue(wrongDimension.isEmpty());
            assertEquals(1, sampleCalls.get());
            assertTrue(hub.tourStatus(eventId, "uuid-a").checkIns().isEmpty());

            Map<String, List<String>> wrongDistance = hub.tickTourCheckIns(() -> {
                sampleCalls.incrementAndGet();
                return List.of(new TourProgressStore.PlayerSample(
                    "uuid-a", "Alpha", "minecraft:overworld", 50, 0));
            }, now);
            assertTrue(wrongDistance.isEmpty());
            assertTrue(hub.tourStatus(eventId, "uuid-a").checkIns().isEmpty());
            assertEquals(2, sampleCalls.get());

            Map<String, List<String>> partial = hub.tickTourCheckIns(() -> {
                sampleCalls.incrementAndGet();
                return List.of(new TourProgressStore.PlayerSample(
                    "uuid-a", "Alpha", "minecraft:overworld", 6, 0));
            }, now);
            assertNotNull(partial.get("uuid-a"));
            assertTrue(partial.get("uuid-a").stream().anyMatch(msg -> msg.contains("Gate")));
            assertTrue(partial.get("uuid-a").stream().anyMatch(msg -> msg.contains("Court")));
            assertFalse(partial.get("uuid-a").stream().anyMatch(msg -> msg.contains("Tour completed")));
            TourProgressStore.PlayerProgress mid = hub.tourStatus(eventId, "uuid-a");
            assertNotNull(mid);
            assertEquals(2, mid.checkIns().size());
            assertEquals(0, mid.completedAt());

            Map<String, List<String>> completed = hub.tickTourCheckIns(() -> {
                sampleCalls.incrementAndGet();
                return List.of(new TourProgressStore.PlayerSample(
                    "uuid-a", "Alpha", "minecraft:the_nether", 0, 12));
            }, now);
            assertNotNull(completed.get("uuid-a"));
            assertTrue(completed.get("uuid-a").stream().anyMatch(msg -> msg.contains("Vault")));
            assertTrue(completed.get("uuid-a").stream().anyMatch(msg -> msg.contains("Tour completed")));
            TourProgressStore.PlayerProgress done = hub.tourStatus(eventId, "uuid-a");
            assertNotNull(done);
            assertEquals(3, done.checkIns().size());
            assertEquals(now, done.completedAt());
            assertEquals(4, sampleCalls.get());
        } finally {
            hub.stop();
        }
    }
}
