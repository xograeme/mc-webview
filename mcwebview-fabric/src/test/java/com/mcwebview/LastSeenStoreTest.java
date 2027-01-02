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

class LastSeenStoreTest {
    @TempDir
    Path tempDir;

    private static ServerStateSnapshotter.OfflinePlayer player(String uuid, String name, long timestamp) {
        return new ServerStateSnapshotter.OfflinePlayer(
            uuid, name, "minecraft:overworld", 1.5, 64.0, -2.5, timestamp
        );
    }

    private static JsonArray readArray(Path file) throws IOException {
        return JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8)).getAsJsonArray();
    }

    @Test
    void missingAndLegacyFilesStayCompatible() throws IOException {
        Path missing = tempDir.resolve("missing.json");
        LastSeenStore store = new LastSeenStore(60_000);
        store.load(missing);
        assertTrue(store.getRecentPlayers().isEmpty());
        JsonObject missingHealth = store.health();
        assertEquals("missing", missingHealth.get("state").getAsString());
        assertEquals(LastSeenStore.MAX_FILE_BYTES, missingHealth.get("limitBytes").getAsLong());
        assertTrue(missingHealth.get("writable").getAsBoolean());

        store.record(player("u1", "Alex", 100));
        store.record(player("u2", "Steve", 200));
        assertFalse(Files.exists(missing));

        store.stop();
        assertEquals(200, store.getRecentPlayers().get(0).lastSeen());
        JsonArray written = readArray(missing);
        assertEquals(2, written.size());
        JsonObject first = written.get(0).getAsJsonObject();
        assertEquals("u2", first.get("uuid").getAsString());
        assertEquals("Steve", first.get("name").getAsString());
        assertEquals("minecraft:overworld", first.get("dimension").getAsString());
        assertEquals(1.5, first.get("x").getAsDouble(), 0.0001);
        assertEquals(64.0, first.get("y").getAsDouble(), 0.0001);
        assertEquals(-2.5, first.get("z").getAsDouble(), 0.0001);
        assertEquals(200L, first.get("lastSeen").getAsLong());
        store.stop();

        Path legacy = tempDir.resolve("legacy.json");
        Files.writeString(
            legacy,
            "[{\"uuid\":\"old\",\"name\":\"Old\",\"dimension\":\"minecraft:the_nether\","
                + "\"x\":1.24,\"y\":64,\"z\":-3.0,\"lastSeen\":123},"
                + "{\"uuid\":\"fallback\",\"name\":\"Fallback\",\"lastSeen\":50}]",
            StandardCharsets.UTF_8
        );
        LastSeenStore legacyStore = new LastSeenStore(60_000);
        legacyStore.load(legacy);
        List<ServerStateSnapshotter.OfflinePlayer> recent = legacyStore.getRecentPlayers();
        assertEquals(2, recent.size());
        assertEquals("old", recent.get(0).uuid());
        assertEquals(1.2, recent.get(0).x(), 0.0001);
        assertEquals("minecraft:overworld", recent.get(1).dimension());
        assertEquals(64.0, recent.get(1).y(), 0.0001);
        legacyStore.stop();
    }

    @Test
    void malformedInputIsNeverOverwritten() throws IOException {
        Path malformed = tempDir.resolve("malformed.json");
        String bad = "{not-json";
        Files.writeString(malformed, bad, StandardCharsets.UTF_8);
        LastSeenStore store = new LastSeenStore(60_000);
        store.load(malformed);
        assertTrue(store.getRecentPlayers().isEmpty());
        assertEquals("unreadable", store.health().get("state").getAsString());
        store.record(player("u1", "Alex", 100));
        store.stop();
        assertEquals(bad, Files.readString(malformed, StandardCharsets.UTF_8));

        Path nonArray = tempDir.resolve("nonarray.json");
        String object = "{\"uuid\":\"u1\",\"name\":\"Alex\"}";
        Files.writeString(nonArray, object, StandardCharsets.UTF_8);
        LastSeenStore nonArrayStore = new LastSeenStore(60_000);
        nonArrayStore.load(nonArray);
        assertTrue(nonArrayStore.getRecentPlayers().isEmpty());
        assertEquals("unreadable", nonArrayStore.health().get("state").getAsString());
        nonArrayStore.record(player("u2", "Steve", 200));
        nonArrayStore.stop();
        assertEquals(object, Files.readString(nonArray, StandardCharsets.UTF_8));

        Path badEntry = tempDir.resolve("bad-entry.json");
        String invalidEntry = "[{\"uuid\":[],\"name\":\"Alex\"}]";
        Files.writeString(badEntry, invalidEntry, StandardCharsets.UTF_8);
        LastSeenStore badEntryStore = new LastSeenStore(60_000);
        badEntryStore.load(badEntry);
        assertTrue(badEntryStore.getRecentPlayers().isEmpty());
        assertEquals("unreadable", badEntryStore.health().get("state").getAsString());
        badEntryStore.record(player("u3", "Kai", 300));
        badEntryStore.stop();
        assertEquals(invalidEntry, Files.readString(badEntry, StandardCharsets.UTF_8));
    }

    @Test
    void oversizedInputIsNeverOverwritten() throws IOException {
        byte[] big = new byte[(int) LastSeenStore.MAX_FILE_BYTES + 1];
        Arrays.fill(big, (byte) ' ');
        big[0] = '[';
        Path oversized = tempDir.resolve("oversized.json");
        Files.write(oversized, big);

        LastSeenStore store = new LastSeenStore(60_000);
        store.load(oversized);
        assertTrue(store.getRecentPlayers().isEmpty());
        JsonObject health = store.health();
        assertEquals("oversized", health.get("state").getAsString());
        assertEquals((long) big.length, health.get("bytes").getAsLong());
        assertEquals(LastSeenStore.MAX_FILE_BYTES, health.get("limitBytes").getAsLong());
        store.record(player("u1", "Alex", 100));
        store.stop();
        assertEquals((long) big.length, Files.size(oversized));
        assertEquals('[', Files.readAllBytes(oversized)[0]);
    }

    @Test
    void unreadablePathIsNeverOverwritten() throws IOException {
        Path directory = tempDir.resolve("not-a-file");
        Files.createDirectory(directory);
        LastSeenStore store = new LastSeenStore(60_000);
        store.load(directory);
        assertTrue(store.getRecentPlayers().isEmpty());
        assertEquals("unreadable", store.health().get("state").getAsString());
        store.record(player("u1", "Alex", 100));
        store.stop();
        assertTrue(Files.isDirectory(directory));
        try (var entries = Files.list(directory)) {
            assertEquals(0, entries.count());
        }
    }

    @Test
    void shutdownFlushesPendingWritesAndStopsTheWriter() throws IOException {
        Path file = tempDir.resolve("shutdown.json");
        LastSeenStore store = new LastSeenStore(60_000);
        store.load(file);
        store.record(player("u1", "Alex", 100));
        store.record(player("u2", "Steve", 200));
        assertFalse(Files.exists(file));

        store.stop();
        assertTrue(Files.exists(file));
        JsonArray arr = readArray(file);
        assertEquals(2, arr.size());
        assertEquals("u2", arr.get(0).getAsJsonObject().get("uuid").getAsString());

        String afterStop = Files.readString(file, StandardCharsets.UTF_8);
        store.record(player("u3", "Nova", 300));
        store.stop();
        assertEquals(afterStop, Files.readString(file, StandardCharsets.UTF_8));
    }

    @Test
    void incompleteArrayDoesNotOverwritePreviouslyValidData() throws IOException {
        var file = tempDir.resolve("partial.json");
        var store = new LastSeenStore();
        for (String input : List.of(" ", "[{\"uuid\":\"first\",\"name\":\"First\"},{}]",
                "[{\"uuid\":\"first\",\"name\":\"First\"},null]")) {
            Files.writeString(file, input);
            store.load(file);
            assertEquals("unreadable", store.health().get("state").getAsString());
            assertTrue(store.getRecentPlayers().isEmpty());
            store.record(player("other", "Second", 90));
            store.stop();
            assertEquals(input, Files.readString(file));
        }
    }

    @Test
    void scheduledSavePublishesACompleteFileBeforeShutdown() throws Exception {
        Path file = tempDir.resolve("scheduled.json");
        LastSeenStore store = new LastSeenStore(5);
        store.load(file);
        try (var watcher = tempDir.getFileSystem().newWatchService()) {
            tempDir.register(watcher, java.nio.file.StandardWatchEventKinds.ENTRY_CREATE);
            store.record(player("id", "Sample", 123));
            long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(5);
            while (!Files.exists(file)) {
                var key = watcher.poll(Math.max(0L, deadline - System.nanoTime()), java.util.concurrent.TimeUnit.NANOSECONDS);
                assertNotNull(key, "Scheduled save did not run");
                key.pollEvents();
                key.reset();
            }
            assertEquals("id", readArray(file).get(0).getAsJsonObject().get("uuid").getAsString());
        } finally {
            store.stop();
        }
    }

    @Test
    void reloadFlushesOnlyTheOldWorldAndRetainsFiftyNewest() throws IOException {
        Path first = tempDir.resolve("first.json");
        Path second = tempDir.resolve("second.json");
        LastSeenStore store = new LastSeenStore(60_000);
        store.load(first);
        for (int i = 0; i < 80; i++) store.record(player("id" + i, "Test", i));
        assertFalse(Files.exists(first));
        store.load(second);
        assertTrue(store.getRecentPlayers().isEmpty());
        store.record(player("second", "Next", 100));
        store.stop();
        JsonArray saved = readArray(first);
        assertEquals(50, saved.size());
        assertEquals(79, saved.get(0).getAsJsonObject().get("lastSeen").getAsLong());
        assertEquals(30, saved.get(49).getAsJsonObject().get("lastSeen").getAsLong());
        assertEquals(1, readArray(second).size());
        assertEquals("second", readArray(second).get(0).getAsJsonObject().get("uuid").getAsString());
    }

    @Test
    void snapshotterExposesHealthAndStop() throws IOException {
        ServerStateSnapshotter snapshotter = new ServerStateSnapshotter();
        Path file = tempDir.resolve("snapshot-lastseen.json");
        snapshotter.loadLastSeen(file);
        JsonObject health = snapshotter.lastSeenStorageHealth();
        assertEquals("missing", health.get("state").getAsString());
        assertEquals(LastSeenStore.MAX_FILE_BYTES, health.get("limitBytes").getAsLong());
        assertTrue(health.get("writable").getAsBoolean());

        snapshotter.recordLastSeen("u1", "Alex", "minecraft:overworld", 10.04, 64.0, -3.06, 1234L);
        assertEquals(1, snapshotter.getRecentPlayers().size());
        assertEquals(10.0, snapshotter.getRecentPlayers().get(0).x(), 0.0001);

        snapshotter.stopLastSeen();
        assertTrue(Files.exists(file));
        JsonArray arr = readArray(file);
        assertEquals(1, arr.size());
        assertEquals("u1", arr.get(0).getAsJsonObject().get("uuid").getAsString());
        assertEquals("ready", snapshotter.lastSeenStorageHealth().get("state").getAsString());
        assertEquals(1, snapshotter.getRecentPlayers().size());

        Path bad = tempDir.resolve("bad-snapshot.json");
        Files.writeString(bad, "{bad", StandardCharsets.UTF_8);
        ServerStateSnapshotter badSnapshotter = new ServerStateSnapshotter();
        badSnapshotter.loadLastSeen(bad);
        assertEquals("unreadable", badSnapshotter.lastSeenStorageHealth().get("state").getAsString());
    }
}
