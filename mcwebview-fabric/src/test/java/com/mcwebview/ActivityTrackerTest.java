package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class ActivityTrackerTest {
    @TempDir
    Path tempDir;

    private static void assertEvent(
        JsonObject event,
        long id,
        String type,
        String player,
        String dimension
    ) {
        assertEquals(id, event.get("id").getAsLong());
        assertEquals(type, event.get("type").getAsString());
        assertEquals(player, event.get("player").getAsString());
        if (dimension == null) {
            assertFalse(event.has("dimension"));
        } else {
            assertEquals(dimension, event.get("dimension").getAsString());
        }
    }

    @Test
    void persistsEventsAcrossRestartNewestFirstWithCoordinatesAndMonotonicIds() throws IOException {
        Path file = tempDir.resolve(ActivityTracker.STORAGE_FILENAME);
        ActivityTracker tracker = new ActivityTracker();
        tracker.startStorage(file, 60_000);
        JsonObject initialHealth = tracker.storageHealth();
        assertEquals("missing", initialHealth.get("state").getAsString());
        assertEquals(ActivityTracker.MAX_FILE_BYTES, initialHealth.get("limitBytes").getAsLong());
        assertTrue(initialHealth.get("writable").getAsBoolean());

        ActivityTracker.ActivityEvent first = tracker.recordRawEvent("chat", "Alex", "u1", "hello", null, null, null, null);
        ActivityTracker.ActivityEvent second = tracker.recordRawEvent(
            "death", "Alex", "u1", "Alex fell", "minecraft:overworld", 12, 64, -3
        );
        assertEquals(1, first.id());
        assertEquals(2, second.id());
        tracker.flushStorage();

        JsonObject flushedHealth = tracker.storageHealth();
        assertEquals("ready", flushedHealth.get("state").getAsString());
        assertEquals(ActivityTracker.MAX_FILE_BYTES, flushedHealth.get("limitBytes").getAsLong());
        assertTrue(flushedHealth.get("bytes").getAsLong() > 0L);
        assertTrue(flushedHealth.get("writable").getAsBoolean());

        ActivityTracker.ActivityEvent third = tracker.recordRawEvent("join", "Steve", "u2", "joined the server", null, null, null, null);
        assertEquals(3, third.id());
        tracker.stop();

        List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8);
        assertEquals(3, lines.size());
        assertEquals(3, JsonParser.parseString(lines.get(0)).getAsJsonObject().get("id").getAsLong());
        assertFalse(lines.get(0).contains("\n"));

        ActivityTracker reloaded = new ActivityTracker();
        reloaded.startStorage(file, 60_000);
        JsonArray events = reloaded.toEventsJsonArray();
        assertEquals(3, events.size());
        assertEvent(events.get(0).getAsJsonObject(), 3, "join", "Steve", null);
        JsonObject death = events.get(1).getAsJsonObject();
        assertEvent(death, 2, "death", "Alex", "minecraft:overworld");
        assertEquals(12, death.get("x").getAsInt());
        assertEquals(64, death.get("y").getAsInt());
        assertEquals(-3, death.get("z").getAsInt());
        JsonObject chat = events.get(2).getAsJsonObject();
        assertEvent(chat, 1, "chat", "Alex", null);
        assertFalse(chat.has("x"));
        assertFalse(chat.has("y"));
        assertFalse(chat.has("z"));

        ActivityTracker.ActivityEvent afterReload = reloaded.recordRawEvent(
            "chat", "Alex", "u1", "after restart", null, null, null, null
        );
        assertEquals(4, afterReload.id());
        reloaded.flushStorage();
        reloaded.stop();

        ActivityTracker reloadedAgain = new ActivityTracker();
        reloadedAgain.startStorage(file, 60_000);
        JsonArray again = reloadedAgain.toEventsJsonArray();
        assertEquals(4, again.size());
        assertEquals(4, again.get(0).getAsJsonObject().get("id").getAsLong());
        assertEquals(3, again.get(1).getAsJsonObject().get("id").getAsLong());
        ActivityTracker.ActivityEvent next = reloadedAgain.recordRawEvent("chat", "Alex", "u1", "third boot", null, null, null, null);
        assertEquals(5, next.id());
        reloadedAgain.stop();
    }

    @Test
    void enforcesRingCapAcrossReloads() throws IOException {
        Path file = tempDir.resolve(ActivityTracker.STORAGE_FILENAME);
        ActivityTracker tracker = new ActivityTracker();
        tracker.startStorage(file, 60_000);
        for (int i = 1; i <= ActivityTracker.MAX_EVENTS + 20; i++) {
            tracker.recordRawEvent("chat", "P" + i, "u" + i, "msg " + i, null, null, null, null);
        }
        tracker.flushStorage();
        tracker.stop();
        assertEquals(500, Files.readAllLines(file, StandardCharsets.UTF_8).size());

        ActivityTracker reloaded = new ActivityTracker();
        reloaded.startStorage(file, 60_000);
        JsonArray events = reloaded.toEventsJsonArray();
        assertEquals(ActivityTracker.MAX_EVENTS, events.size());
        assertEquals(520, events.get(0).getAsJsonObject().get("id").getAsLong());
        assertEquals(21, events.get(499).getAsJsonObject().get("id").getAsLong());
        ActivityTracker.ActivityEvent newest = reloaded.recordRawEvent("chat", "After", "u", "after", null, null, null, null);
        assertEquals(521, newest.id());
        assertEquals(ActivityTracker.MAX_EVENTS, reloaded.toEventsJsonArray().size());
        reloaded.stop();

        ActivityTracker reloadedAgain = new ActivityTracker();
        reloadedAgain.startStorage(file, 60_000);
        JsonArray again = reloadedAgain.toEventsJsonArray();
        assertEquals(ActivityTracker.MAX_EVENTS, again.size());
        assertEquals(521, again.get(0).getAsJsonObject().get("id").getAsLong());
        assertEquals(22, again.get(499).getAsJsonObject().get("id").getAsLong());
        ActivityTracker.ActivityEvent afterSecondReload = reloadedAgain.recordRawEvent(
            "chat", "After", "u", "again", null, null, null, null
        );
        assertEquals(522, afterSecondReload.id());
        reloadedAgain.stop();
    }

    @Test
    void skipsMalformedJsonlLinesWhilePreservingValidOnes() throws IOException {
        Path file = tempDir.resolve(ActivityTracker.STORAGE_FILENAME);
        String validNewest = "{\"id\":3,\"type\":\"join\",\"player\":\"Cara\",\"uuid\":\"u3\","
            + "\"message\":\"joined the server\",\"timestamp\":100}";
        String validMiddle = "{\"id\":2,\"type\":\"death\",\"player\":\"Bea\",\"uuid\":\"u2\","
            + "\"message\":\"Bea died\",\"dimension\":\"minecraft:the_nether\","
            + "\"x\":1,\"y\":2,\"z\":3,\"timestamp\":75}";
        String validOldest = "{\"id\":1,\"type\":\"chat\",\"player\":\"Ann\",\"uuid\":\"u1\","
            + "\"message\":\"hi\",\"timestamp\":50}";
        Files.writeString(
            file,
            String.join(
                "\n",
                validNewest,
                "{not-json",
                "",
                "[1,2,3]",
                "{\"id\":\"bad\"}",
                "{\"id\":9,\"x\":\"not-a-number\"}",
                validOldest,
                "   ",
                validMiddle
            ),
            StandardCharsets.UTF_8
        );

        ActivityTracker tracker = new ActivityTracker();
        tracker.startStorage(file, 60_000);
        assertEquals("ready", tracker.storageHealth().get("state").getAsString());
        JsonArray events = tracker.toEventsJsonArray();
        assertEquals(3, events.size());
        assertEvent(events.get(0).getAsJsonObject(), 3, "join", "Cara", null);
        JsonObject middle = events.get(1).getAsJsonObject();
        assertEvent(middle, 2, "death", "Bea", "minecraft:the_nether");
        assertEquals(1, middle.get("x").getAsInt());
        assertEquals(2, middle.get("y").getAsInt());
        assertEquals(3, middle.get("z").getAsInt());
        assertEvent(events.get(2).getAsJsonObject(), 1, "chat", "Ann", null);

        ActivityTracker.ActivityEvent next = tracker.recordRawEvent("chat", "Ann", "u1", "still works", null, null, null, null);
        assertEquals(4, next.id());
        tracker.flushStorage();
        tracker.stop();

        ActivityTracker reloaded = new ActivityTracker();
        reloaded.startStorage(file, 60_000);
        JsonArray rewritten = reloaded.toEventsJsonArray();
        assertEquals(4, rewritten.size());
        assertEquals(4, rewritten.get(0).getAsJsonObject().get("id").getAsLong());
        assertEquals(3, rewritten.get(1).getAsJsonObject().get("id").getAsLong());
        reloaded.stop();
    }

    @Test
    void trimsOldestSerializedEventsToStayWithinFileLimit() throws IOException {
        Path file = tempDir.resolve(ActivityTracker.STORAGE_FILENAME);
        ActivityTracker tracker = new ActivityTracker();
        tracker.startStorage(file, 60_000);
        String largeDimension = "minecraft:" + "d".repeat(4_096);
        for (int i = 1; i <= ActivityTracker.MAX_EVENTS; i++) {
            tracker.recordRawEvent("chat", "P" + i, "u" + i, "msg " + i, largeDimension, 1, 2, 3);
        }
        tracker.flushStorage();
        tracker.stop();

        assertTrue(Files.size(file) <= ActivityTracker.MAX_FILE_BYTES);
        assertTrue(Files.size(file) > 0L);

        ActivityTracker reloaded = new ActivityTracker();
        reloaded.startStorage(file, 60_000);
        JsonArray events = reloaded.toEventsJsonArray();
        assertTrue(events.size() > 0);
        assertTrue(events.size() < ActivityTracker.MAX_EVENTS);
        assertEquals(500, events.get(0).getAsJsonObject().get("id").getAsLong());
        int retained = events.size();
        assertEquals(
            500 - retained + 1,
            events.get(retained - 1).getAsJsonObject().get("id").getAsLong()
        );
        assertEquals(501, reloaded.recordRawEvent("chat", "New", "u", "new", null, null, null, null).id());
        reloaded.stop();
    }

    @Test
    void reportsStorageHealthForMissingReadyOversizedReadOnlyAndUnavailableTargets() throws IOException {
        Path missing = tempDir.resolve("health-nested").resolve(ActivityTracker.STORAGE_FILENAME);
        ActivityTracker missingTracker = new ActivityTracker();
        missingTracker.startStorage(missing, 60_000);
        JsonObject missingHealth = missingTracker.storageHealth();
        assertEquals("missing", missingHealth.get("state").getAsString());
        assertEquals(0L, missingHealth.get("bytes").getAsLong());
        assertEquals(ActivityTracker.MAX_FILE_BYTES, missingHealth.get("limitBytes").getAsLong());
        assertTrue(missingHealth.get("writable").getAsBoolean());

        missingHealth.addProperty("state", "tampered");
        assertEquals("missing", missingTracker.storageHealth().get("state").getAsString());

        missingTracker.recordRawEvent("chat", "Alex", "u1", "hello", null, null, null, null);
        missingTracker.flushStorage();
        JsonObject readyHealth = missingTracker.storageHealth();
        assertEquals("ready", readyHealth.get("state").getAsString());
        assertTrue(readyHealth.get("writable").getAsBoolean());
        assertTrue(readyHealth.get("bytes").getAsLong() > 0L);
        assertTrue(readyHealth.get("bytes").getAsLong() <= ActivityTracker.MAX_FILE_BYTES);
        missingTracker.stop();

        byte[] oversizedBytes = new byte[(int) ActivityTracker.MAX_FILE_BYTES + 1];
        Arrays.fill(oversizedBytes, (byte) ' ');
        oversizedBytes[0] = '{';
        Path oversized = tempDir.resolve("oversized.jsonl");
        Files.write(oversized, oversizedBytes);
        ActivityTracker oversizedTracker = new ActivityTracker();
        oversizedTracker.startStorage(oversized, 60_000);
        JsonObject oversizedHealth = oversizedTracker.storageHealth();
        assertEquals("oversized", oversizedHealth.get("state").getAsString());
        assertEquals((long) oversizedBytes.length, oversizedHealth.get("bytes").getAsLong());
        assertEquals(ActivityTracker.MAX_FILE_BYTES, oversizedHealth.get("limitBytes").getAsLong());
        assertFalse(oversizedHealth.get("writable").getAsBoolean());
        ActivityTracker.ActivityEvent oversizedEvent = assertDoesNotThrow(
            () -> oversizedTracker.recordRawEvent("chat", "Alex", "u1", "memory only", null, null, null, null)
        );
        assertEquals(1, oversizedEvent.id());
        assertEquals(1, oversizedTracker.toEventsJsonArray().size());
        oversizedTracker.stop();
        assertEquals((long) oversizedBytes.length, Files.size(oversized));

        Path readOnly = tempDir.resolve("readonly.jsonl");
        Files.writeString(readOnly, "", StandardCharsets.UTF_8);
        boolean markedReadOnly = readOnly.toFile().setWritable(false);
        assertTrue(markedReadOnly, "Could not mark test file read-only");
        try {
            ActivityTracker readOnlyTracker = new ActivityTracker();
            readOnlyTracker.startStorage(readOnly, 60_000);
            JsonObject readOnlyHealth = readOnlyTracker.storageHealth();
            assertEquals("ready", readOnlyHealth.get("state").getAsString());
            assertFalse(readOnlyHealth.get("writable").getAsBoolean());
            assertDoesNotThrow(
                () -> readOnlyTracker.recordRawEvent("chat", "Alex", "u1", "read only", null, null, null, null)
            );
            readOnlyTracker.stop();
            assertEquals("", Files.readString(readOnly, StandardCharsets.UTF_8));
        } finally {
            readOnly.toFile().setWritable(true);
        }

        Path directory = tempDir.resolve("not-a-file");
        Files.createDirectory(directory);
        ActivityTracker unavailableTracker = new ActivityTracker();
        unavailableTracker.startStorage(directory, 60_000);
        JsonObject unavailableHealth = unavailableTracker.storageHealth();
        assertEquals("unreadable", unavailableHealth.get("state").getAsString());
        assertFalse(unavailableHealth.get("writable").getAsBoolean());
        assertDoesNotThrow(
            () -> unavailableTracker.recordRawEvent("chat", "Alex", "u1", "unavailable", null, null, null, null)
        );
        unavailableTracker.stop();
        assertTrue(Files.isDirectory(directory));
    }
}
