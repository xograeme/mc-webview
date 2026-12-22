package com.mcwebview;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/** Integration checks for Community Hub and Tour progress storage health. */
public final class CommunityStorageCheck {
    private static final CommunityHub hub = new CommunityHub();
    private static final TourProgressStore progress = new TourProgressStore();
    private static final List<CommunityHub.PinInfo> pins = List.of(
        new CommunityHub.PinInfo("park", "Park", "town", "minecraft:overworld", 1, 64, 1, 12));

    private static JsonObject action(String fields) {
        return hub.handleAction(JsonParser.parseString(fields).getAsJsonObject(), List.of(), pins);
    }

    private static JsonObject health() {
        return hub.adminJson(List.of(), pins, progress).getAsJsonObject("storageHealth");
    }

    private static JsonObject publicJson() {
        return hub.publicJson(System.currentTimeMillis(), List.of(), pins, progress);
    }

    private static void stopBoth() {
        hub.stop();
        progress.stop();
    }

    private static void restart(Path community, Path tours) {
        hub.start(community);
        progress.start(tours);
    }

    private static void check(boolean ok, String detail) {
        if (!ok) throw new AssertionError(detail);
    }

    private static void checkHealthShape(JsonObject health) {
        check(health.keySet().equals(Set.of(
            "eventCount", "eventLimit", "orphanedGroups", "community", "progress")),
            "Unexpected storageHealth fields: " + health.keySet());
        check(health.get("eventLimit").getAsInt() == 50, "eventLimit must be 50");
        checkIntOrNull(health.get("eventCount"), "eventCount");
        checkIntOrNull(health.get("orphanedGroups"), "orphanedGroups");
        checkStoreShape(health.getAsJsonObject("community"), 1_048_576L);
        checkStoreShape(health.getAsJsonObject("progress"), 2_097_152L);
    }

    private static void checkIntOrNull(JsonElement value, String name) {
        check(value != null && (value.isJsonNull()
            || (value.isJsonPrimitive() && value.getAsJsonPrimitive().isNumber())), name + " type");
        if (!value.isJsonNull()) {
            check(value.getAsLong() >= 0, name + " negative");
        }
    }

    private static void checkStoreShape(JsonObject store, long limitBytes) {
        check(store != null && store.keySet().equals(Set.of("state", "bytes", "limitBytes", "writable")),
            "Unexpected storage fields: " + store);
        check(store.get("state").isJsonPrimitive() && store.get("state").getAsJsonPrimitive().isString(),
            "Storage state must be a string");
        JsonElement bytes = store.get("bytes");
        check(bytes.isJsonNull() || (bytes.isJsonPrimitive() && bytes.getAsJsonPrimitive().isNumber()),
            "Storage bytes must be a number or null");
        if (!bytes.isJsonNull()) check(bytes.getAsLong() >= 0, "Storage bytes negative");
        check(store.get("limitBytes").getAsLong() == limitBytes, "Storage limit mismatch");
        JsonElement writable = store.get("writable");
        check(writable.isJsonPrimitive() && writable.getAsJsonPrimitive().isBoolean(),
            "Storage writable must be boolean");
    }

    private static void assertStore(JsonObject store, String state, boolean writable) {
        check(state.equals(store.get("state").getAsString()),
            "Expected storage state " + state + ", got " + store.get("state").getAsString());
        check(store.get("writable").getAsBoolean() == writable,
            "Expected writable=" + writable + " for " + state);
    }

    private static void assertBytes(JsonObject store, long expected) {
        check(!store.get("bytes").isJsonNull() && store.get("bytes").getAsLong() == expected,
            "Expected bytes=" + expected + ", got " + store.get("bytes"));
    }

    private static void assertExactBytes(JsonObject store, Path file) throws IOException {
        assertBytes(store, Files.size(file));
    }

    private static void checkNullField(JsonObject health, String name) {
        check(health.get(name).isJsonNull(), name + " must be null after a failed load");
    }

    private static Map<String, String> snapshot(Path dir) throws IOException {
        Map<String, String> files = new TreeMap<>();
        if (!Files.exists(dir)) return files;
        try (var stream = Files.list(dir)) {
            for (Path entry : stream.sorted().toList()) {
                String name = entry.getFileName().toString();
                if (Files.isDirectory(entry)) {
                    files.put(name + "/", "dir");
                } else {
                    files.put(name, Files.getLastModifiedTime(entry) + ":" + Base64.getEncoder().encodeToString(Files.readAllBytes(entry)));
                }
            }
        }
        return files;
    }

    private static void checkReadOnly(Path dir) throws IOException {
        Map<String, String> before = snapshot(dir);
        health();
        publicJson();
        hub.adminJson(List.of(), pins, progress);
        check(before.equals(snapshot(dir)), "Read mutated storage directory");
    }

    private static void checkNoPublicHealth(JsonObject pub) {
        for (String key : List.of("storageHealth", "eventCount", "eventLimit", "orphanedGroups", "community", "progress")) {
            check(!pub.has(key), "Public payload exposed internal field: " + key);
        }
        String text = pub.toString();
        check(!text.contains("storageHealth") && !text.contains("orphanedGroups"),
            "Public payload leaked storage health");
    }

    private static void deleteTree(Path path) throws IOException {
        if (!Files.exists(path)) return;
        try (var stream = Files.walk(path)) {
            for (Path entry : stream.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(entry);
            }
        }
    }

    public static void main(String[] args) throws Exception {
        Path dir = Files.createTempDirectory("community-storage-check");
        Path community = dir.resolve("mcwebview-community.json");
        Path tours = dir.resolve("mcwebview-tour-progress.json");
        Path backupCommunity = dir.resolve("backup-community.json");
        Path backupTours = dir.resolve("backup-tour-progress.json");
        try {
            // Fresh stores: missing, writable, zero bytes, and reads stay read-only.
            hub.start(community);
            progress.start(tours);
            JsonObject h = health();
            checkHealthShape(h);
            check(h.get("eventCount").getAsInt() == 0, "Fresh eventCount");
            check(h.get("orphanedGroups").getAsInt() == 0, "Fresh orphanedGroups");
            JsonObject c = h.getAsJsonObject("community");
            JsonObject p = h.getAsJsonObject("progress");
            assertStore(c, "missing", true);
            assertStore(p, "missing", true);
            assertBytes(c, 0);
            assertBytes(p, 0);
            check(!Files.exists(community) && !Files.exists(tours), "Fresh start wrote storage files");
            checkReadOnly(dir);
            checkNoPublicHealth(publicJson());

            // Valid empty JSON objects are ready and writable.
            stopBoth();
            Files.writeString(community, "{}");
            Files.writeString(tours, "{}");
            restart(community, tours);
            h = health();
            checkHealthShape(h);
            assertStore(h.getAsJsonObject("community"), "ready", true);
            assertStore(h.getAsJsonObject("progress"), "ready", true);
            assertExactBytes(h.getAsJsonObject("community"), community);
            assertExactBytes(h.getAsJsonObject("progress"), tours);
            check(h.get("eventCount").getAsInt() == 0 && h.get("orphanedGroups").getAsInt() == 0,
                "Empty object counts");
            checkReadOnly(dir);
            checkNoPublicHealth(publicJson());

            // 49 and 50 saved events, exact saved bytes, and the 50-event limit.
            stopBoth();
            Files.deleteIfExists(community);
            Files.deleteIfExists(tours);
            restart(community, tours);
            for (int i = 1; i <= 49; i++) {
                action("""
                    {"action":"saveEvent","title":"Event-%d","targetType":"area","areaPinId":"park","startsAt":1,"endsAt":2}
                    """.formatted(i));
            }
            h = health();
            check(h.get("eventCount").getAsInt() == 49, "eventCount after 49 saves");
            assertExactBytes(h.getAsJsonObject("community"), community);
            action("""
                {"action":"saveEvent","title":"Event-50","targetType":"area","areaPinId":"park","startsAt":1,"endsAt":2}
                """);
            h = health();
            check(h.get("eventCount").getAsInt() == 50, "eventCount after 50 saves");
            check(h.get("eventLimit").getAsInt() == 50, "eventLimit after 50 saves");
            assertExactBytes(h.getAsJsonObject("community"), community);
            boolean rejected = false;
            try {
                action("""
                    {"action":"saveEvent","title":"Event-51","targetType":"area","areaPinId":"park","startsAt":1,"endsAt":2}
                    """);
            } catch (IllegalArgumentException expected) {
                rejected = true;
            }
            check(rejected, "Event 51 was accepted");
            h = health();
            check(h.get("eventCount").getAsInt() == 50, "eventCount changed after rejected save");
            assertExactBytes(h.getAsJsonObject("community"), community);

            // Progress groups left behind after their event is deleted.
            String eventId = hub.adminJson(List.of(), pins, progress).getAsJsonArray("events")
                .get(0).getAsJsonObject().get("id").getAsString();
            progress.join(eventId, "p1", "One");
            progress.join(eventId, "p2", "Two");
            h = health();
            check(h.get("orphanedGroups").getAsInt() == 0, "Orphan count with live event");
            assertStore(h.getAsJsonObject("progress"), "ready", true);
            assertExactBytes(h.getAsJsonObject("progress"), tours);
            action("{\"action\":\"deleteEvent\",\"id\":\"" + eventId + "\"}");
            h = health();
            check(h.get("eventCount").getAsInt() == 49, "eventCount after delete");
            check(h.get("orphanedGroups").getAsInt() == 1, "One distinct orphaned group expected");
            assertExactBytes(h.getAsJsonObject("community"), community);
            assertExactBytes(h.getAsJsonObject("progress"), tours);
            progress.join("ghost", "p3", "Ghost");
            h = health();
            check(h.get("orphanedGroups").getAsInt() == 2, "Second orphaned group expected");
            assertExactBytes(h.getAsJsonObject("progress"), tours);

            // Preserve a known-good backup before corrupting either file.
            Files.copy(community, backupCommunity, StandardCopyOption.REPLACE_EXISTING);
            Files.copy(tours, backupTours, StandardCopyOption.REPLACE_EXISTING);
            checkReadOnly(dir);
            checkNoPublicHealth(publicJson());

            // Exact limits remain readable. One extra byte or a parse failure blocks only that store.
            for (Path file : List.of(community, tours)) {
                boolean isHub = file.equals(community);
                int limit = isHub ? 1_048_576 : 2_097_152;
                for (int size : List.of(limit, limit + 1, 0, 7)) {
                    stopBoth();
                    Files.writeString(isHub ? tours : community, "{}");
                    Files.writeString(file, size == 0 ? "" : size == 7 ? "{broken" : "{}" + " ".repeat(size - 2));
                    restart(community, tours);
                    h = health();
                    checkHealthShape(h);
                    JsonObject store = h.getAsJsonObject(isHub ? "community" : "progress");
                    assertStore(h.getAsJsonObject(isHub ? "progress" : "community"), "ready", true);
                    assertBytes(store, size);
                    if (size == limit) {
                        assertStore(store, "ready", true);
                        check(h.get("orphanedGroups").getAsInt() == 0, "At limit");
                    } else {
                        assertStore(store, size > limit ? "oversized" : "unreadable", false);
                        if (isHub) checkNullField(h, "eventCount");
                        else check(h.get("eventCount").getAsInt() == 0, "Healthy Community count");
                        checkNullField(h, "orphanedGroups");
                    }
                    checkReadOnly(dir);
                }
            }

            // Restore backups and restart: both stores are ready and writable again.
            stopBoth();
            deleteTree(community);
            deleteTree(tours);
            Files.copy(backupCommunity, community);
            Files.copy(backupTours, tours);
            restart(community, tours);
            h = health();
            checkHealthShape(h);
            assertStore(h.getAsJsonObject("community"), "ready", true);
            assertStore(h.getAsJsonObject("progress"), "ready", true);
            assertExactBytes(h.getAsJsonObject("community"), community);
            assertExactBytes(h.getAsJsonObject("progress"), tours);
            check(h.get("eventCount").getAsInt() == 49 && h.get("orphanedGroups").getAsInt() == 2,
                "Recovered counts after backup restart");
            checkNoPublicHealth(publicJson());

            // Last community save failure is reported as write_failed until recovery.
            Files.delete(community);
            Files.createDirectory(community);
            Files.writeString(community.resolve("blocker"), "x");
            boolean communitySaveFailed = false;
            try {
                action("{\"action\":\"setEnabled\",\"enabled\":true}");
            } catch (CommunityHub.CommunityStorageException expected) {
                communitySaveFailed = true;
            }
            check(communitySaveFailed, "Community save to a blocked path unexpectedly succeeded");
            h = health();
            checkHealthShape(h);
            assertStore(h.getAsJsonObject("community"), "write_failed", false);
            assertStore(h.getAsJsonObject("progress"), "ready", true);
            check(h.get("eventCount").getAsInt() == 49, "eventCount after failed community save");
            check(h.get("orphanedGroups").getAsInt() == 2, "orphanedGroups after failed community save");

            stopBoth();
            deleteTree(community);
            Files.copy(backupCommunity, community);
            restart(community, tours);
            h = health();
            checkHealthShape(h);
            assertStore(h.getAsJsonObject("community"), "ready", true);
            assertExactBytes(h.getAsJsonObject("community"), community);

            // Last progress save failure is reported as write_failed until recovery.
            Files.delete(tours);
            Files.createDirectory(tours);
            Files.writeString(tours.resolve("blocker"), "x");
            boolean progressSaveFailed = false;
            try {
                progress.join("wfail", "p9", "Nine");
            } catch (TourProgressStore.TourStorageException expected) {
                progressSaveFailed = true;
            }
            check(progressSaveFailed, "Progress save to a blocked path unexpectedly succeeded");
            h = health();
            checkHealthShape(h);
            assertStore(h.getAsJsonObject("community"), "ready", true);
            assertStore(h.getAsJsonObject("progress"), "write_failed", false);
            check(h.get("eventCount").getAsInt() == 49, "eventCount after failed progress save");
            check(h.get("orphanedGroups").getAsInt() == 2, "orphanedGroups after failed progress save");

            stopBoth();
            deleteTree(tours);
            Files.copy(backupTours, tours);
            restart(community, tours);
            h = health();
            checkHealthShape(h);
            assertStore(h.getAsJsonObject("community"), "ready", true);
            assertStore(h.getAsJsonObject("progress"), "ready", true);
            assertExactBytes(h.getAsJsonObject("community"), community);
            assertExactBytes(h.getAsJsonObject("progress"), tours);
            check(h.get("eventCount").getAsInt() == 49 && h.get("orphanedGroups").getAsInt() == 2,
                "Counts after progress recovery restart");
            checkNoPublicHealth(publicJson());

            System.out.println("Community storage checks passed");
        } finally {
            stopBoth();
            deleteTree(dir);
        }
    }
}
