package com.mcwebview;

import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;

import static org.junit.jupiter.api.Assertions.*;

class JsonFileStoreTest {

    @TempDir
    Path tempDir;

    @Test
    void atomicWriteAndReadRoundTrip() throws IOException {
        Path file = tempDir.resolve("nested").resolve("store.json");
        JsonFileStore writer = new JsonFileStore("mcwebview-test-save", 1024);
        assertNull(writer.readUtf8(file));
        writer.markLoaded();
        assertTrue(writer.isReady());

        String payload = "{\"title\":\"caf\u00e9 \u2713\",\"count\":42}";
        writer.saveUtf8(payload);

        JsonObject health = writer.healthJson();
        assertEquals("ready", health.get("state").getAsString());
        assertEquals(payload.getBytes(StandardCharsets.UTF_8).length, health.get("bytes").getAsLong());
        assertEquals(1024L, health.get("limitBytes").getAsLong());
        assertTrue(health.get("writable").getAsBoolean());
        assertEquals(payload, Files.readString(file, StandardCharsets.UTF_8));

        JsonFileStore reader = new JsonFileStore("mcwebview-test-read", 1024);
        assertEquals(payload, reader.readUtf8(file));
        assertFalse(reader.isReady());
        reader.markLoaded();
        assertTrue(reader.isReady());
        assertEquals("ready", reader.healthJson().get("state").getAsString());
    }

    @Test
    void enforcesMaxByteCeiling() throws IOException {
        Path exact = tempDir.resolve("exact.json");
        Files.writeString(exact, "12345678", StandardCharsets.UTF_8);

        JsonFileStore exactStore = new JsonFileStore("mcwebview-test-exact", 8);
        assertEquals("12345678", exactStore.readUtf8(exact));
        exactStore.markLoaded();
        assertTrue(exactStore.isReady());
        assertEquals("ready", exactStore.healthJson().get("state").getAsString());
        assertEquals(8L, exactStore.healthJson().get("bytes").getAsLong());

        Path oversized = tempDir.resolve("oversized.json");
        Files.writeString(oversized, "123456789", StandardCharsets.UTF_8);

        JsonFileStore overStore = new JsonFileStore("mcwebview-test-over", 8);
        assertThrows(IOException.class, () -> overStore.readUtf8(oversized));
        assertFalse(overStore.isReady());
        assertEquals("oversized", overStore.healthJson().get("state").getAsString());
        assertEquals(9L, overStore.healthJson().get("bytes").getAsLong());
    }

    @Test
    void distinguishesMissingValidUnreadableAndUnloadedStates() throws IOException {
        Path missing = tempDir.resolve("missing.json");
        JsonFileStore missingStore = new JsonFileStore("mcwebview-test-missing", 512);
        assertNull(missingStore.readUtf8(missing));
        assertFalse(missingStore.isReady());
        assertEquals("missing", missingStore.healthJson().get("state").getAsString());
        assertEquals(0L, missingStore.healthJson().get("bytes").getAsLong());
        assertTrue(missingStore.healthJson().get("writable").getAsBoolean());
        missingStore.markLoaded();
        assertTrue(missingStore.isReady());
        assertEquals("missing", missingStore.healthJson().get("state").getAsString());

        Path dirTarget = tempDir.resolve("not-a-file");
        Files.createDirectory(dirTarget);
        JsonFileStore dirStore = new JsonFileStore("mcwebview-test-dir", 512);
        assertThrows(IOException.class, () -> dirStore.readUtf8(dirTarget));
        assertFalse(dirStore.isReady());
        assertEquals("unreadable", dirStore.healthJson().get("state").getAsString());

        Path valid = tempDir.resolve("valid.json");
        Files.writeString(valid, "{}", StandardCharsets.UTF_8);
        JsonFileStore unloaded = new JsonFileStore("mcwebview-test-unloaded", 512);
        assertEquals("{}", unloaded.readUtf8(valid));
        assertFalse(unloaded.isReady());
        assertThrows(IOException.class, () -> unloaded.saveUtf8("{\"a\":1}"));

        unloaded.reset();
        assertFalse(unloaded.isReady());
        assertNull(unloaded.file());
        assertEquals("unavailable", unloaded.healthJson().get("state").getAsString());
        assertTrue(unloaded.healthJson().get("bytes").isJsonNull());
        assertFalse(unloaded.healthJson().get("writable").getAsBoolean());
    }

    @Test
    void reportsWriteFailureAndRecoversAfterReload() throws IOException {
        Path target = tempDir.resolve("recoverable.json");
        JsonFileStore store = new JsonFileStore("mcwebview-test-recover", 1024);
        assertNull(store.readUtf8(target));
        store.markLoaded();
        store.saveUtf8("{\"ok\":true}");
        assertEquals("ready", store.healthJson().get("state").getAsString());

        // Block replacement with a non-empty directory (fails atomically across all OSes).
        Files.delete(target);
        Files.createDirectory(target);
        Files.writeString(target.resolve("blocker"), "x", StandardCharsets.UTF_8);

        assertThrows(IOException.class, () -> store.saveUtf8("{\"ok\":false}"));
        JsonObject failedHealth = store.healthJson();
        assertEquals("write_failed", failedHealth.get("state").getAsString());
        assertFalse(failedHealth.get("writable").getAsBoolean());

        // Remove blocker, restore a valid file, and reload to recover.
        try (var stream = Files.walk(target)) {
            for (Path entry : stream.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(entry);
            }
        }
        Files.writeString(target, "{\"recovered\":true}", StandardCharsets.UTF_8);
        assertEquals("{\"recovered\":true}", store.readUtf8(target));
        store.markLoaded();
        assertTrue(store.isReady());
        assertEquals("ready", store.healthJson().get("state").getAsString());
        assertTrue(store.healthJson().get("writable").getAsBoolean());

        store.saveUtf8("{\"recovered\":2}");
        assertEquals("{\"recovered\":2}", Files.readString(target, StandardCharsets.UTF_8));
    }
}
