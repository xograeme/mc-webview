package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.HashSet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TourChecklistTest {
    @TempDir
    Path tempDir;

    private static CommunityHub startHub(Path dir, List<CommunityHub.PinInfo> pins) {
        CommunityHub hub = new CommunityHub(CommunityHub.WaypointCatalog.of(List.of(), pins));
        hub.start(
            dir.resolve("mcwebview-community.json"),
            dir.resolve("mcwebview-tour-progress.json")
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

    private static String saveEvent(
        CommunityHub hub,
        String title,
        String description,
        long startsAt,
        long endsAt,
        String targetType,
        String areaPinId,
        List<String> routePinIds,
        boolean huntMode,
        boolean sequentialClues,
        List<String> clues
    ) {
        Set<String> before = eventIds(hub.adminJson());
        JsonObject body = new JsonObject();
        body.addProperty("action", "saveEvent");
        body.addProperty("title", title);
        body.addProperty("description", description);
        body.addProperty("startsAt", startsAt);
        body.addProperty("endsAt", endsAt);
        body.addProperty("targetType", targetType);
        body.addProperty("areaPinId", areaPinId);
        JsonArray route = new JsonArray();
        for (String id : routePinIds) {
            route.add(id);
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
        assertEquals(1, after.size(), "Expected exactly one newly saved event");
        String id = after.iterator().next();
        JsonObject publish = new JsonObject();
        publish.addProperty("action", "publishEvent");
        publish.addProperty("id", id);
        hub.handleAction(publish);
        return id;
    }

    private static JsonObject publicEvent(JsonObject publicJson, String eventId) {
        for (JsonElement element : publicJson.getAsJsonArray("events")) {
            JsonObject event = element.getAsJsonObject();
            if (eventId.equals(event.get("id").getAsString())) {
                return event;
            }
        }
        return null;
    }

    private static List<String> stringList(JsonArray array) {
        List<String> values = new ArrayList<>();
        for (JsonElement element : array) {
            values.add(element.getAsString());
        }
        return values;
    }

    private static CommunityHub.MapEvent event(
        String id,
        String title,
        String targetType,
        List<String> routePinIds,
        boolean huntMode,
        boolean sequentialClues,
        List<String> clues
    ) {
        return new CommunityHub.MapEvent(
            id,
            title,
            "description",
            0,
            0,
            targetType,
            "",
            routePinIds,
            0,
            0,
            0,
            huntMode,
            sequentialClues,
            clues
        );
    }

    private static TourProgressStore.PlayerProgress progress(
        String eventId,
        String uuid,
        long completedAt,
        Map<String, Long> checkIns
    ) {
        return new TourProgressStore.PlayerProgress(
            eventId,
            uuid,
            "Player",
            1,
            completedAt,
            checkIns
        );
    }

    @Test
    void sequentialCrossDimensionHuntRevealsOnlyCurrentStage() {
        List<CommunityHub.PinInfo> pins = List.of(
            new CommunityHub.PinInfo("ow-1", "Spawn Gate", "poi", "minecraft:overworld", 0, 64, 0, 12),
            new CommunityHub.PinInfo("nether-2", "Nether Portal", "poi", "minecraft:the_nether", 120, 70, -40, 12),
            new CommunityHub.PinInfo("ow-3", "Hidden Vault", "poi", "minecraft:overworld", -300, 32, 240, 12)
        );
        CommunityHub hub = startHub(tempDir, pins);
        long now = System.currentTimeMillis();
        long startsAt = now - 60_000L;
        long endsAt = now + 3_600_000L;
        String eventId = saveEvent(
            hub,
            "Lantern Hunt",
            "Follow the lantern clues.",
            startsAt,
            endsAt,
            "route",
            "",
            List.of("ow-1", "nether-2", "ow-3"),
            true,
            true,
            List.of("CLUE_ONE_ALPHA", "CLUE_TWO_BETA", "CLUE_THREE_OMEGA")
        );
        hub.joinTour(eventId, "uuid-a", "Alpha");
        hub.joinTour(eventId, "uuid-b", "Beta");

        Map<String, List<String>> feedback = hub.recordTourCheckInSamples(
            List.of(new TourProgressStore.PlayerSample("uuid-b", "Beta", "minecraft:overworld", 0, 0)),
            System.currentTimeMillis()
        );
        List<String> betaFeedback = feedback.get("uuid-b");
        assertNotNull(betaFeedback);
        assertTrue(betaFeedback.contains("Stage 2 clue: CLUE_TWO_BETA"));
        assertFalse(betaFeedback.toString().contains("CLUE_THREE_OMEGA"));

        TourChecklist.Projection alpha = hub.playerChecklist(eventId, "uuid-a");
        assertNotNull(alpha);
        assertTrue(alpha.enrolled());
        assertFalse(alpha.completed());
        assertEquals(3, alpha.totalStops());
        assertEquals(0, alpha.checkedCount());
        assertEquals(List.of(1), alpha.visibleStages().stream().map(TourChecklist.Stage::number).toList());
        assertEquals("CLUE_ONE_ALPHA", alpha.nextClue());
        TourChecklist.Stage alphaStage = alpha.activeStage();
        assertNotNull(alphaStage);
        assertEquals(1, alphaStage.number());
        assertFalse(alphaStage.checkedIn());
        assertFalse(alphaStage.locked());
        assertFalse(alphaStage.revealLocation());
        assertEquals("", alphaStage.pinName());
        assertNull(alphaStage.dimension());
        assertNull(alphaStage.x());
        assertNull(alphaStage.y());
        assertNull(alphaStage.z());
        assertEquals("CLUE_ONE_ALPHA", alphaStage.clue());

        List<String> alphaChecklist = TourChecklist.formatChatChecklist(alpha);
        assertEquals(2, alphaChecklist.size());
        assertTrue(alphaChecklist.get(1).equals(" - [ ] Stage 1: CLUE_ONE_ALPHA"));
        String alphaChecklistText = String.join("\n", alphaChecklist).replace(eventId, "<id>");
        String alphaHint = TourChecklist.formatHint(alpha);
        String alphaCompass = TourChecklist.formatCompassActionBar(alpha, "minecraft:overworld", 0, 0);
        assertEquals("Stage 1/3 clue: CLUE_ONE_ALPHA", alphaHint);
        assertEquals("Hunt: Lantern Hunt · Stage 1/3 · CLUE_ONE_ALPHA", alphaCompass);
        for (String text : List.of(alphaChecklistText, alphaHint, alphaCompass)) {
            assertFalse(text.contains("CLUE_TWO_BETA"));
            assertFalse(text.contains("CLUE_THREE_OMEGA"));
            assertFalse(text.contains("Nether Portal"));
            assertFalse(text.contains("Hidden Vault"));
            assertFalse(text.contains("120"));
            assertFalse(text.contains("-300"));
            assertFalse(text.contains("240"));
            assertFalse(text.contains("nether-2"));
            assertFalse(text.contains("ow-3"));
        }
        assertFalse(alphaCompass.contains("Spawn Gate"));
        assertTrue(hub.activeChecklistsForPlayer("uuid-a").stream()
            .anyMatch(p -> eventId.equals(p.eventId())));

        TourChecklist.Projection beta = hub.playerChecklist(eventId, "uuid-b");
        assertNotNull(beta);
        assertTrue(beta.enrolled());
        assertEquals(1, beta.checkedCount());
        assertEquals(3, beta.totalStops());
        assertEquals(2, beta.visibleStages().size());
        TourChecklist.Stage betaDone = beta.visibleStages().get(0);
        assertEquals(1, betaDone.number());
        assertTrue(betaDone.checkedIn());
        assertFalse(betaDone.locked());
        assertTrue(betaDone.revealLocation());
        assertEquals("Spawn Gate", betaDone.pinName());
        assertEquals("minecraft:overworld", betaDone.dimension());
        assertEquals(0, betaDone.x());
        assertEquals(64, betaDone.y());
        assertEquals(0, betaDone.z());
        assertEquals("", betaDone.clue());
        TourChecklist.Stage betaStage = beta.visibleStages().get(1);
        assertEquals(betaStage, beta.activeStage());
        assertEquals(2, betaStage.number());
        assertFalse(betaStage.checkedIn());
        assertFalse(betaStage.locked());
        assertFalse(betaStage.revealLocation());
        assertEquals("", betaStage.pinName());
        assertNull(betaStage.dimension());
        assertNull(betaStage.x());
        assertNull(betaStage.y());
        assertNull(betaStage.z());
        assertEquals("CLUE_TWO_BETA", betaStage.clue());

        List<String> betaChecklist = TourChecklist.formatChatChecklist(beta);
        assertEquals(3, betaChecklist.size());
        assertEquals(" - [x] Spawn Gate (minecraft:overworld) at (0, 64, 0)", betaChecklist.get(1));
        assertEquals(" - [ ] Stage 2: CLUE_TWO_BETA", betaChecklist.get(2));
        String betaChecklistText = String.join("\n", betaChecklist).replace(eventId, "<id>");
        String betaHint = TourChecklist.formatHint(beta);
        String betaCompass = TourChecklist.formatCompassActionBar(beta, "minecraft:overworld", 0, 0);
        assertEquals("Stage 2/3 clue: CLUE_TWO_BETA", betaHint);
        assertEquals("Hunt: Lantern Hunt · Stage 2/3 · CLUE_TWO_BETA", betaCompass);
        for (String text : List.of(betaChecklistText, betaHint, betaCompass)) {
            assertFalse(text.contains("CLUE_ONE_ALPHA"));
            assertFalse(text.contains("CLUE_THREE_OMEGA"));
            assertFalse(text.contains("Hidden Vault"));
            assertFalse(text.contains("-300"));
            assertFalse(text.contains("240"));
            assertFalse(text.contains("ow-3"));
            assertFalse(text.contains("Stage 3"));
        }
        assertTrue(betaChecklistText.contains("Spawn Gate (minecraft:overworld) at (0, 64, 0)"));
        assertTrue(betaChecklistText.contains("CLUE_TWO_BETA"));

        Map<String, List<String>> netherFeedback = hub.recordTourCheckInSamples(
            List.of(new TourProgressStore.PlayerSample(
                "uuid-b", "Beta", "minecraft:the_nether", 120, -40)),
            System.currentTimeMillis()
        );
        assertTrue(netherFeedback.get("uuid-b").contains("Stage 3 clue: CLUE_THREE_OMEGA"));
        TourChecklist.Projection betaLater = hub.playerChecklist(eventId, "uuid-b");
        assertEquals(3, betaLater.visibleStages().size());
        assertEquals(3, betaLater.activeStage().number());
        assertEquals("CLUE_THREE_OMEGA", betaLater.activeStage().clue());
        assertFalse(betaLater.activeStage().revealLocation());
        assertNull(betaLater.activeStage().x());
        assertEquals("minecraft:the_nether", betaLater.visibleStages().get(1).dimension());
        assertEquals(120, betaLater.visibleStages().get(1).x());
        assertNull(hub.playerChecklist("missing-event", "uuid-a"));
    }

    @Test
    void openHuntNeverLeaksHiddenPinDataBeforeCheckIn() {
        List<CommunityHub.PinInfo> pins = List.of(
            new CommunityHub.PinInfo("open-1", "East Dock", "poi", "minecraft:overworld", 50, 64, 0, 12),
            new CommunityHub.PinInfo("open-2", "West Keep", "poi", "minecraft:overworld", -80, 64, 30, 12)
        );
        CommunityHub hub = startHub(tempDir, pins);
        long now = System.currentTimeMillis();
        String eventId = saveEvent(
            hub,
            "Open Hunt",
            "Search freely.",
            now - 60_000L,
            now + 3_600_000L,
            "route",
            "",
            List.of("open-1", "open-2"),
            true,
            false,
            List.of("OPEN_CLUE_ALPHA", "OPEN_CLUE_BETA")
        );
        hub.joinTour(eventId, "uuid-c", "Charlie");

        TourChecklist.Projection projection = hub.playerChecklist(eventId, "uuid-c");
        assertNotNull(projection);
        assertTrue(projection.huntMode());
        assertFalse(projection.sequentialClues());
        assertEquals(2, projection.totalStops());
        assertEquals(2, projection.visibleStages().size());
        for (TourChecklist.Stage stage : projection.visibleStages()) {
            assertFalse(stage.checkedIn());
            assertFalse(stage.locked());
            assertFalse(stage.revealLocation());
            assertEquals("", stage.pinName());
            assertNull(stage.dimension());
            assertNull(stage.x());
            assertNull(stage.y());
            assertNull(stage.z());
            assertFalse(stage.missingWaypoint());
        }
        assertEquals("OPEN_CLUE_ALPHA", projection.visibleStages().get(0).clue());
        assertEquals("OPEN_CLUE_BETA", projection.visibleStages().get(1).clue());
        assertEquals(projection.visibleStages().get(0), projection.activeStage());
        assertEquals("OPEN_CLUE_ALPHA", projection.nextClue());

        List<String> checklist = TourChecklist.formatChatChecklist(projection);
        assertEquals(" - [ ] Stage 1: OPEN_CLUE_ALPHA", checklist.get(1));
        assertEquals(" - [ ] Stage 2: OPEN_CLUE_BETA", checklist.get(2));
        String hint = TourChecklist.formatHint(projection);
        String compass = TourChecklist.formatCompassActionBar(projection, "minecraft:overworld", 50, 0);
        assertEquals("Stage 1/2 clue: OPEN_CLUE_ALPHA", hint);
        assertEquals("Hunt: Open Hunt · Stage 1/2 · OPEN_CLUE_ALPHA", compass);
        for (String text : List.of(String.join("\n", checklist).replace(eventId, "<id>"), hint, compass)) {
            assertFalse(text.contains("East Dock"));
            assertFalse(text.contains("West Keep"));
            assertFalse(text.contains("open-1"));
            assertFalse(text.contains("open-2"));
            assertFalse(text.contains("(50"));
            assertFalse(text.contains("-80"));
            assertFalse(text.contains("30"));
        }

        hub.recordTourCheckInSamples(
            List.of(new TourProgressStore.PlayerSample("uuid-c", "Charlie", "minecraft:overworld", 50, 0)),
            System.currentTimeMillis()
        );
        TourChecklist.Projection after = hub.playerChecklist(eventId, "uuid-c");
        TourChecklist.Stage first = after.visibleStages().get(0);
        assertTrue(first.checkedIn());
        assertTrue(first.revealLocation());
        assertEquals("East Dock", first.pinName());
        assertEquals(50, first.x());
        assertEquals("", first.clue());
        TourChecklist.Stage second = after.visibleStages().get(1);
        assertFalse(second.checkedIn());
        assertFalse(second.revealLocation());
        assertNull(second.x());
        assertNull(second.dimension());
        assertEquals("OPEN_CLUE_BETA", second.clue());
        assertEquals("Stage 2/2 clue: OPEN_CLUE_BETA", TourChecklist.formatHint(after));

        CommunityHub.MapEvent openEvent = hub.findEventById(eventId);
        assertEquals(
            List.of("OPEN_CLUE_ALPHA", "OPEN_CLUE_BETA"),
            TourChecklist.publicVisibleClues(openEvent)
        );
        assertEquals("OPEN_CLUE_ALPHA", TourChecklist.firstClue(openEvent));
    }

    @Test
    void standardTourCompassUsesDistanceAndMinecraftCardinalsAcrossDimensions() {
        Map<String, CommunityHub.PinInfo> pins = new LinkedHashMap<>();
        pins.put("plaza", new CommunityHub.PinInfo(
            "plaza", "Plaza", "poi", "minecraft:overworld", 0, 64, 0, 12));
        pins.put("north", new CommunityHub.PinInfo(
            "north", "North Gate", "poi", "minecraft:overworld", 0, 64, -50, 12));
        pins.put("south", new CommunityHub.PinInfo(
            "south", "South Gate", "poi", "minecraft:overworld", 0, 64, 50, 12));
        CommunityHub.MapEvent event = event(
            "standard-tour",
            "Market Walk",
            "route",
            List.of("plaza", "north", "south"),
            false,
            true,
            List.of("STANDARD_ONE", "STANDARD_TWO")
        );
        TourProgressStore.PlayerProgress initial = progress(
            "standard-tour", "uuid", 0, Map.of());

        TourChecklist.Projection projection = TourChecklist.build(event, initial, pins);
        assertNotNull(projection);
        assertEquals(1, projection.activeStage().number());
        assertEquals("Plaza", projection.activeStage().pinName());
        assertTrue(projection.activeStage().revealLocation());
        assertEquals(0f, TourChecklist.progressFraction(projection));

        List<String> checklist = TourChecklist.formatChatChecklist(projection);
        assertEquals("Tour: Market Walk (standard-tour)", checklist.get(0));
        assertEquals(" - [ ] Plaza (minecraft:overworld) at (0, 64, 0)", checklist.get(1));
        assertEquals(" - [ ] North Gate (minecraft:overworld) at (0, 64, -50)", checklist.get(2));
        assertEquals(" - [ ] South Gate (minecraft:overworld) at (0, 64, 50)", checklist.get(3));
        assertEquals(
            "Next stop (1/3): Plaza in minecraft:overworld at (0, 64, 0)",
            TourChecklist.formatHint(projection)
        );

        assertEquals("N", TourChecklist.cardinalDirection(0, -1));
        assertEquals("E", TourChecklist.cardinalDirection(1, 0));
        assertEquals("S", TourChecklist.cardinalDirection(0, 1));
        assertEquals("W", TourChecklist.cardinalDirection(-1, 0));
        assertEquals("NE", TourChecklist.cardinalDirection(1, -1));
        assertEquals("SE", TourChecklist.cardinalDirection(1, 1));
        assertEquals("SW", TourChecklist.cardinalDirection(-1, 1));
        assertEquals("NW", TourChecklist.cardinalDirection(-1, -1));

        assertEquals(
            "Market Walk · Plaza · 100m N (0/3)",
            TourChecklist.formatCompassActionBar(projection, "minecraft:overworld", 0, 100)
        );
        assertEquals(
            "Market Walk · Plaza · 100m E (0/3)",
            TourChecklist.formatCompassActionBar(projection, "minecraft:overworld", -100, 0)
        );
        assertEquals(
            "Market Walk · Plaza · 100m S (0/3)",
            TourChecklist.formatCompassActionBar(projection, "minecraft:overworld", 0, -100)
        );
        assertEquals(
            "Market Walk · Plaza · 100m W (0/3)",
            TourChecklist.formatCompassActionBar(projection, "minecraft:overworld", 100, 0)
        );
        assertEquals(
            "Market Walk · Plaza · 141m NE (0/3)",
            TourChecklist.formatCompassActionBar(projection, "minecraft:overworld", -100, 100)
        );
        assertEquals(
            "Market Walk · Plaza · 141m SE (0/3)",
            TourChecklist.formatCompassActionBar(projection, "minecraft:overworld", -100, -100)
        );
        assertEquals(
            "Market Walk · Plaza · 141m SW (0/3)",
            TourChecklist.formatCompassActionBar(projection, "minecraft:overworld", 100, -100)
        );
        assertEquals(
            "Market Walk · Plaza · 141m NW (0/3)",
            TourChecklist.formatCompassActionBar(projection, "minecraft:overworld", 100, 100)
        );
        String otherDimension = TourChecklist.formatCompassActionBar(
            projection, "minecraft:the_nether", -100, 0);
        assertEquals("Market Walk · Next: Plaza (Overworld)", otherDimension);
        assertFalse(otherDimension.contains("m "));

        Map<String, Long> checkedOne = Map.of("plaza", 1L);
        TourChecklist.Projection oneDone = TourChecklist.build(
            event,
            progress("standard-tour", "uuid", 0, checkedOne),
            pins
        );
        assertEquals(1, oneDone.checkedCount());
        assertEquals(1f / 3f, TourChecklist.progressFraction(oneDone), 0.0001f);
        assertEquals(
            "Market Walk · North Gate · 150m N (1/3)",
            TourChecklist.formatCompassActionBar(oneDone, "minecraft:overworld", 0, 100)
        );

        Map<String, Long> checkedAll = Map.of("plaza", 1L, "north", 2L, "south", 3L);
        TourChecklist.Projection complete = TourChecklist.build(
            event,
            progress("standard-tour", "uuid", 10L, checkedAll),
            pins
        );
        assertTrue(complete.completed());
        assertNull(complete.activeStage());
        assertEquals(1f, TourChecklist.progressFraction(complete));
        assertEquals("Tour complete: Market Walk",
            TourChecklist.formatCompassActionBar(complete, "minecraft:overworld", 0, 0));
        assertEquals("Tour complete: Market Walk", TourChecklist.formatHint(complete));
        List<String> completeChecklist = TourChecklist.formatChatChecklist(complete);
        assertEquals("Tour: Market Walk (standard-tour) [completed]", completeChecklist.get(0));
        assertTrue(completeChecklist.get(1).startsWith(" - [x] Plaza"));
    }

    @Test
    void publicEventJsonMatchesChecklistClueVisibility() {
        List<CommunityHub.PinInfo> pins = List.of(
            new CommunityHub.PinInfo("seq-1", "Secret Gate", "poi", "minecraft:overworld", -112233, 64, 223344, 0),
            new CommunityHub.PinInfo("seq-2", "Secret Tower", "poi", "minecraft:the_nether", -334455, 70, 445566, 0),
            new CommunityHub.PinInfo("seq-3", "Secret Vault", "poi", "minecraft:overworld", -556677, 32, 667788, 0),
            new CommunityHub.PinInfo("open-1", "Open Dock", "poi", "minecraft:overworld", -778899, 64, 889911, 0),
            new CommunityHub.PinInfo("open-2", "Open Keep", "poi", "minecraft:overworld", -991122, 64, 119922, 0),
            new CommunityHub.PinInfo("std-1", "Plaza", "poi", "minecraft:overworld", 0, 64, 0, 0),
            new CommunityHub.PinInfo("std-2", "Harbor", "poi", "minecraft:overworld", 10, 64, 20, 0)
        );
        CommunityHub hub = startHub(tempDir, pins);
        long now = System.currentTimeMillis();
        long startsAt = now - 60_000L;
        long endsAt = now + 3_600_000L;

        String sequentialId = saveEvent(
            hub, "Sequential Hunt", "desc", startsAt, endsAt, "route", "",
            List.of("seq-1", "seq-2", "seq-3"), true, true,
            List.of("SEQ_CLUE_1", "SEQ_CLUE_2", "SEQ_CLUE_3")
        );
        String openId = saveEvent(
            hub, "Open Hunt", "desc", startsAt, endsAt, "route", "",
            List.of("open-1", "open-2"), true, false,
            List.of("OPEN_CLUE_1", "OPEN_CLUE_2")
        );
        String standardId = saveEvent(
            hub, "Standard Tour", "desc", startsAt, endsAt, "route", "",
            List.of("std-1", "std-2"), false, true,
            List.of("STD_CLUE_1", "STD_CLUE_2")
        );

        JsonObject publicJson = hub.publicJson(now);
        JsonObject sequential = publicEvent(publicJson, sequentialId);
        assertNotNull(sequential);
        assertTrue(sequential.getAsJsonArray("routePinIds").isEmpty());
        assertTrue(sequential.getAsJsonArray("clues").isEmpty());
        assertEquals("SEQ_CLUE_1", sequential.get("firstClue").getAsString());
        JsonObject sequentialDestination = sequential.getAsJsonObject("destination");
        assertEquals("hunt", sequentialDestination.get("type").getAsString());
        assertEquals(3, sequentialDestination.get("stageCount").getAsInt());
        assertEquals("SEQ_CLUE_1", sequentialDestination.get("firstClue").getAsString());
        assertTrue(sequentialDestination.get("available").getAsBoolean());
        String sequentialText = sequential.toString();
        assertFalse(sequentialText.contains("SEQ_CLUE_2"));
        assertFalse(sequentialText.contains("SEQ_CLUE_3"));
        assertFalse(sequentialText.contains("Secret Gate"));
        assertFalse(sequentialText.contains("Secret Tower"));
        assertFalse(sequentialText.contains("Secret Vault"));
        assertFalse(sequentialText.contains("seq-1"));
        assertFalse(sequentialText.contains("seq-2"));
        assertFalse(sequentialText.contains("seq-3"));
        assertFalse(sequentialText.contains("-112233"));
        assertFalse(sequentialText.contains("-334455"));
        assertFalse(sequentialText.contains("-556677"));
        assertEquals(
            List.of(),
            TourChecklist.publicVisibleClues(hub.findEventById(sequentialId))
        );

        JsonObject open = publicEvent(publicJson, openId);
        assertNotNull(open);
        assertTrue(open.getAsJsonArray("routePinIds").isEmpty());
        List<String> openClues = stringList(open.getAsJsonArray("clues"));
        assertEquals(List.of("OPEN_CLUE_1", "OPEN_CLUE_2"), openClues);
        assertEquals(
            TourChecklist.publicVisibleClues(hub.findEventById(openId)),
            openClues
        );
        assertEquals("OPEN_CLUE_1", open.get("firstClue").getAsString());
        assertEquals(
            "OPEN_CLUE_1",
            open.getAsJsonObject("destination").get("firstClue").getAsString()
        );
        String openText = open.toString();
        assertFalse(openText.contains("Open Dock"));
        assertFalse(openText.contains("Open Keep"));
        assertFalse(openText.contains("open-1"));
        assertFalse(openText.contains("open-2"));
        assertFalse(openText.contains("-778899"));
        assertFalse(openText.contains("119922"));

        JsonObject standard = publicEvent(publicJson, standardId);
        assertNotNull(standard);
        assertEquals(
            TourChecklist.publicVisibleClues(hub.findEventById(standardId)),
            stringList(standard.getAsJsonArray("clues"))
        );
        assertEquals("STD_CLUE_1", TourChecklist.firstClue(hub.findEventById(standardId)));
    }
}
