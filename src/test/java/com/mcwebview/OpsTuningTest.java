package com.mcwebview;

import java.util.ConcurrentModificationException;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;

import static org.junit.jupiter.api.Assertions.*;

class OpsTuningTest {

    @TempDir
    Path tempDir;

    @Test
    void snapshotExposesDefaultsWithoutWritingFile() {
        Path file = tempDir.resolve("tuning.json");
        WebViewConfig config = new WebViewConfig();
        OpsTuning tuning = new OpsTuning(file, config, new MutableClock(500));

        JsonObject snapshot = tuning.snapshot();
        JsonObject values = snapshot.getAsJsonObject("values");
        assertEquals(10, values.size());
        assertEquals(18, values.get("alertTpsThreshold").getAsInt());
        assertEquals(30, values.get("alertTpsSeconds").getAsInt());
        assertEquals(90, values.get("alertHeapPercent").getAsInt());
        assertEquals(60, values.get("alertHeapSeconds").getAsInt());
        assertEquals(120, values.get("alertRenderStallSeconds").getAsInt());
        assertEquals(300, values.get("alertDiscordCooldownSeconds").getAsInt());
        assertEquals(50, values.get("incidentThresholdMs").getAsInt());
        assertEquals(15, values.get("incidentSustainSeconds").getAsInt());
        assertFalse(values.get("prometheusEnabled").getAsBoolean());
        assertFalse(values.get("hourlyRollupsEnabled").getAsBoolean());
        assertTrue(snapshot.getAsJsonArray("audit").isEmpty());
        assertEquals(0, snapshot.get("revision").getAsLong());
        assertTrue(snapshot.get("writable").getAsBoolean());
        assertFalse(Files.exists(file));
    }

    @Test
    void updatePersistsOnlyOverridesAndReloadsOverNewDefaults() throws IOException {
        Path file = tempDir.resolve("tuning.json");
        MutableClock clock = new MutableClock(1234);
        WebViewConfig config = new WebViewConfig();
        OpsTuning tuning = new OpsTuning(file, config, clock);

        JsonObject initial = tuning.snapshot();
        JsonObject unchanged = tuning.update(fullBody(initial.getAsJsonObject("values"), 0));
        assertEquals(0, unchanged.get("revision").getAsLong());
        assertTrue(unchanged.getAsJsonArray("audit").isEmpty());
        assertFalse(Files.exists(file));

        JsonObject full = initial.getAsJsonObject("values").deepCopy();
        full.addProperty("alertTpsThreshold", 12);
        JsonObject updated = tuning.update(fullBody(full, 0));
        assertEquals(1, updated.get("revision").getAsLong());
        assertEquals(12, updated.getAsJsonObject("values").get("alertTpsThreshold").getAsInt());
        assertEquals(30, updated.getAsJsonObject("values").get("alertTpsSeconds").getAsInt());
        JsonArray audit = updated.getAsJsonArray("audit");
        assertEquals(1, audit.size());
        JsonObject record = audit.get(0).getAsJsonObject();
        assertEquals(1234, record.get("at").getAsLong());
        JsonObject changes = record.getAsJsonObject("changes");
        assertEquals(1, changes.size());
        assertEquals(12, changes.get("alertTpsThreshold").getAsInt());
        assertEquals(18, config.alertTpsThreshold);

        JsonObject persisted = JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8)).getAsJsonObject();
        JsonObject overrides = persisted.getAsJsonObject("values");
        assertEquals(1, overrides.size());
        assertEquals(12, overrides.get("alertTpsThreshold").getAsInt());
        assertEquals(1, persisted.get("revision").getAsLong());
        assertEquals(1, persisted.getAsJsonArray("audit").size());

        OpsTuning reloaded = new OpsTuning(file, new WebViewConfig(), clock);
        assertEquals(updated, reloaded.snapshot());

        WebViewConfig changedDefaults = new WebViewConfig();
        changedDefaults.alertTpsSeconds = 45;
        OpsTuning merged = new OpsTuning(file, changedDefaults, clock);
        assertEquals(12, merged.snapshot().getAsJsonObject("values").get("alertTpsThreshold").getAsInt());
        assertEquals(45, merged.snapshot().getAsJsonObject("values").get("alertTpsSeconds").getAsInt());
        assertEquals(18, new WebViewConfig().alertTpsThreshold);
    }

    @Test
    void auditIsNewestFirstAndBoundedTo24() throws IOException {
        Path file = tempDir.resolve("tuning.json");
        MutableClock clock = new MutableClock(1000);
        OpsTuning tuning = new OpsTuning(file, new WebViewConfig(), clock);

        for (int i = 0; i < 30; i++) {
            clock.set(1000 + i);
            long revision = tuning.snapshot().get("revision").getAsLong();
            int threshold = i % 2 == 0 ? 16 : 17;
            JsonObject updated = tuning.update(singleValueBody(revision, "alertTpsThreshold", threshold));
            assertEquals(i + 1L, updated.get("revision").getAsLong());
        }

        JsonObject snapshot = tuning.snapshot();
        JsonArray audit = snapshot.getAsJsonArray("audit");
        assertEquals(24, audit.size());
        assertEquals(1029, audit.get(0).getAsJsonObject().get("at").getAsLong());
        assertEquals(1006, audit.get(23).getAsJsonObject().get("at").getAsLong());
        for (int i = 1; i < audit.size(); i++) {
            assertTrue(audit.get(i - 1).getAsJsonObject().get("at").getAsLong()
                > audit.get(i).getAsJsonObject().get("at").getAsLong());
        }

        OpsTuning reloaded = new OpsTuning(file, new WebViewConfig(), clock);
        assertEquals(24, reloaded.snapshot().getAsJsonArray("audit").size());
        assertEquals(1029, reloaded.snapshot().getAsJsonArray("audit").get(0)
            .getAsJsonObject().get("at").getAsLong());
        assertEquals(30, reloaded.snapshot().get("revision").getAsLong());
    }

    @Test
    void staleRevisionIsRejectedWithoutChangingState() throws IOException {
        Path file = tempDir.resolve("tuning.json");
        OpsTuning tuning = new OpsTuning(file, new WebViewConfig(), new MutableClock(100));
        tuning.update(singleValueBody(0, "alertTpsThreshold", 12));
        String beforeFile = Files.readString(file, StandardCharsets.UTF_8);
        JsonObject before = tuning.snapshot();

        assertThrows(ConcurrentModificationException.class,
            () -> tuning.update(singleValueBody(0, "alertTpsThreshold", 13)));

        assertEquals(before, tuning.snapshot());
        assertEquals(beforeFile, Files.readString(file, StandardCharsets.UTF_8));
    }

    @Test
    void validatesBodiesAndAcceptsExactBounds() throws IOException {
        Path file = tempDir.resolve("tuning.json");
        OpsTuning tuning = new OpsTuning(file, new WebViewConfig(), new MutableClock(100));

        assertThrows(IllegalArgumentException.class, () -> tuning.update(null));
        JsonObject missingValues = new JsonObject();
        missingValues.addProperty("revision", 0);
        assertBadUpdate(tuning, missingValues);
        JsonObject missingRevision = new JsonObject();
        missingRevision.add("values", new JsonObject());
        assertBadUpdate(tuning, missingRevision);

        JsonObject valuesArray = new JsonObject();
        valuesArray.add("values", new JsonArray());
        valuesArray.addProperty("revision", 0);
        assertBadUpdate(tuning, valuesArray);

        JsonObject extraRoot = fullBody(new JsonObject(), 0);
        extraRoot.addProperty("extra", true);
        assertBadUpdate(tuning, extraRoot);

        assertBadUpdate(tuning, singleValueBody(0, "adminToken", "secret"));
        assertBadUpdate(tuning, singleValueBody(0, "alertTpsThreshold", "18"));
        assertBadUpdate(tuning, singleValueBody(0, "alertTpsThreshold", 18.5));
        assertBadUpdate(tuning, singleValueBody(0, "prometheusEnabled", 1));
        assertBadUpdate(tuning, singleValueBody(0, "prometheusEnabled", "true"));
        assertBadUpdate(tuning, singleValueBody(-1, "alertTpsThreshold", 18));

        JsonObject nullValue = new JsonObject();
        nullValue.add("alertTpsThreshold", JsonNull.INSTANCE);
        assertBadUpdate(tuning, fullBody(nullValue, 0));

        JsonObject fractionalRevision = fullBody(new JsonObject(), 0);
        fractionalRevision.addProperty("revision", 0.5);
        assertBadUpdate(tuning, fractionalRevision);
        JsonObject stringRevision = fullBody(new JsonObject(), 0);
        stringRevision.addProperty("revision", "0");
        assertBadUpdate(tuning, stringRevision);

        String[] names = {
            "alertTpsThreshold", "alertTpsSeconds", "alertHeapPercent", "alertHeapSeconds",
            "alertRenderStallSeconds", "alertDiscordCooldownSeconds", "incidentThresholdMs", "incidentSustainSeconds"
        };
        int[][] bounds = {
            {1, 20}, {5, 3600}, {10, 100}, {5, 3600},
            {15, 3600}, {30, 3600}, {10, 1000}, {5, 120}
        };
        for (int i = 0; i < names.length; i++) {
            assertBadUpdate(tuning, singleValueBody(0, names[i], bounds[i][0] - 1));
            assertBadUpdate(tuning, singleValueBody(0, names[i], bounds[i][1] + 1));
        }
        assertEquals(0, tuning.snapshot().get("revision").getAsLong());
        assertFalse(Files.exists(file));

        for (int i = 0; i < names.length; i++) {
            long revision = tuning.snapshot().get("revision").getAsLong();
            JsonObject atMin = tuning.update(singleValueBody(revision, names[i], bounds[i][0]));
            assertEquals(bounds[i][0], atMin.getAsJsonObject("values").get(names[i]).getAsInt());
            revision = atMin.get("revision").getAsLong();
            JsonObject atMax = tuning.update(singleValueBody(revision, names[i], bounds[i][1]));
            assertEquals(bounds[i][1], atMax.getAsJsonObject("values").get(names[i]).getAsInt());
        }
        long revision = tuning.snapshot().get("revision").getAsLong();
        JsonObject enabled = tuning.update(singleValueBody(revision, "prometheusEnabled", true));
        assertTrue(enabled.getAsJsonObject("values").get("prometheusEnabled").getAsBoolean());
        revision = enabled.get("revision").getAsLong();
        JsonObject disabled = tuning.update(singleValueBody(revision, "hourlyRollupsEnabled", true));
        assertTrue(disabled.getAsJsonObject("values").get("hourlyRollupsEnabled").getAsBoolean());
    }

    @Test
    void refusesToOverwriteUnreadableOrInvalidDisk() throws IOException {
        MutableClock clock = new MutableClock(100);
        assertRejectedDisk("corrupt.json", "{not json", clock);
        assertRejectedDisk("typed.json",
            "{\"values\":{\"alertTpsThreshold\":\"18\"},\"audit\":[],\"revision\":0}", clock);
        assertRejectedDisk("unknown.json",
            "{\"values\":{\"adminToken\":\"secret\"},\"audit\":[],\"revision\":0}", clock);
        assertRejectedDisk("range.json",
            "{\"values\":{\"alertTpsThreshold\":21},\"audit\":[],\"revision\":0}", clock);
        assertRejectedDisk("audit-range.json",
            "{\"values\":{},\"audit\":[{\"at\":1,\"changes\":{\"incidentThresholdMs\":5}}],\"revision\":0}", clock);
        assertRejectedDisk("negative-revision.json",
            "{\"values\":{},\"audit\":[],\"revision\":-1}", clock);
        assertRejectedDisk("extra.json",
            "{\"values\":{},\"audit\":[],\"revision\":0,\"extra\":true}", clock);

        Path oversized = tempDir.resolve("oversized.json");
        String oversizedContent = "x".repeat(300 * 1024);
        Files.writeString(oversized, oversizedContent, StandardCharsets.UTF_8);
        OpsTuning oversizedTuning = new OpsTuning(oversized, new WebViewConfig(), clock);
        assertFalse(oversizedTuning.snapshot().get("writable").getAsBoolean());
        assertThrows(IOException.class,
            () -> oversizedTuning.update(singleValueBody(0, "alertTpsThreshold", 12)));
        assertEquals(oversizedContent, Files.readString(oversized, StandardCharsets.UTF_8));

        Path directory = tempDir.resolve("not-a-file");
        Files.createDirectory(directory);
        OpsTuning directoryTuning = new OpsTuning(directory, new WebViewConfig(), clock);
        assertFalse(directoryTuning.snapshot().get("writable").getAsBoolean());
        assertThrows(IOException.class,
            () -> directoryTuning.update(singleValueBody(0, "alertTpsThreshold", 12)));
        assertTrue(Files.isDirectory(directory));
    }

    @Test
    void diskAuditIsSortedBoundedAndValidated() throws IOException {
        Path file = tempDir.resolve("disk-audit.json");
        JsonObject root = new JsonObject();
        JsonObject values = new JsonObject();
        values.addProperty("alertTpsThreshold", 12);
        root.add("values", values);
        JsonArray audit = new JsonArray();
        for (int i = 0; i < 30; i++) {
            JsonObject record = new JsonObject();
            record.addProperty("at", 100 + i);
            JsonObject changes = new JsonObject();
            changes.addProperty("alertTpsThreshold", i % 2 == 0 ? 17 : 18);
            record.add("changes", changes);
            audit.add(record);
        }
        root.add("audit", audit);
        root.addProperty("revision", 7);
        Files.writeString(file, root.toString(), StandardCharsets.UTF_8);

        MutableClock clock = new MutableClock(500);
        OpsTuning tuning = new OpsTuning(file, new WebViewConfig(), clock);
        JsonObject snapshot = tuning.snapshot();
        assertTrue(snapshot.get("writable").getAsBoolean());
        assertEquals(7, snapshot.get("revision").getAsLong());
        assertEquals(12, snapshot.getAsJsonObject("values").get("alertTpsThreshold").getAsInt());
        JsonArray loadedAudit = snapshot.getAsJsonArray("audit");
        assertEquals(24, loadedAudit.size());
        assertEquals(129, loadedAudit.get(0).getAsJsonObject().get("at").getAsLong());
        assertEquals(106, loadedAudit.get(23).getAsJsonObject().get("at").getAsLong());

        JsonObject updated = tuning.update(singleValueBody(7, "alertTpsThreshold", 13));
        assertEquals(8, updated.get("revision").getAsLong());
        JsonArray nextAudit = updated.getAsJsonArray("audit");
        assertEquals(24, nextAudit.size());
        assertEquals(500, nextAudit.get(0).getAsJsonObject().get("at").getAsLong());
        assertEquals(129, nextAudit.get(1).getAsJsonObject().get("at").getAsLong());
    }

    @Test
    void failedWriteDoesNotAdvanceStateOrAudit() throws IOException {
        Path file = tempDir.resolve("write-fail.json");
        OpsTuning tuning = new OpsTuning(file, new WebViewConfig(), new MutableClock(10));
        tuning.update(singleValueBody(0, "alertTpsThreshold", 12));

        Files.delete(file);
        Files.createDirectory(file);
        Files.writeString(file.resolve("blocker"), "x", StandardCharsets.UTF_8);

        JsonObject before = tuning.snapshot();
        assertThrows(IOException.class,
            () -> tuning.update(singleValueBody(1, "alertTpsThreshold", 13)));
        JsonObject after = tuning.snapshot();
        assertEquals(before.get("revision").getAsLong(), after.get("revision").getAsLong());
        assertEquals(before.getAsJsonObject("values"), after.getAsJsonObject("values"));
        assertEquals(before.getAsJsonArray("audit"), after.getAsJsonArray("audit"));
        assertFalse(after.get("writable").getAsBoolean());
    }

    @Test
    void returnedSnapshotsAreDefensiveAndCustomDefaultsAreNotMutated() throws IOException {
        Path file = tempDir.resolve("defensive.json");
        WebViewConfig config = new WebViewConfig();
        config.alertHeapPercent = 85;
        config.incidentSustainSeconds = 20;
        OpsTuning tuning = new OpsTuning(file, config, new MutableClock(100));

        JsonObject snapshot = tuning.snapshot();
        assertEquals(85, snapshot.getAsJsonObject("values").get("alertHeapPercent").getAsInt());
        assertEquals(20, snapshot.getAsJsonObject("values").get("incidentSustainSeconds").getAsInt());
        snapshot.getAsJsonObject("values").addProperty("alertHeapPercent", 10);
        snapshot.getAsJsonArray("audit").add(new JsonObject());

        JsonObject fresh = tuning.snapshot();
        assertEquals(85, fresh.getAsJsonObject("values").get("alertHeapPercent").getAsInt());
        assertTrue(fresh.getAsJsonArray("audit").isEmpty());

        tuning.update(singleValueBody(0, "alertHeapPercent", 80));
        assertEquals(85, config.alertHeapPercent);
        assertEquals(20, config.incidentSustainSeconds);
        assertEquals(18, config.alertTpsThreshold);
        assertEquals(1, tuning.snapshot().getAsJsonArray("audit").size());
    }

    private void assertRejectedDisk(String name, String content, Clock clock) throws IOException {
        Path file = tempDir.resolve(name);
        Files.writeString(file, content, StandardCharsets.UTF_8);
        OpsTuning tuning = new OpsTuning(file, new WebViewConfig(), clock);
        JsonObject snapshot = tuning.snapshot();
        assertEquals(0, snapshot.get("revision").getAsLong());
        assertEquals(18, snapshot.getAsJsonObject("values").get("alertTpsThreshold").getAsInt());
        assertTrue(snapshot.getAsJsonArray("audit").isEmpty());
        assertFalse(snapshot.get("writable").getAsBoolean());
        assertThrows(IOException.class,
            () -> tuning.update(singleValueBody(0, "alertTpsThreshold", 12)));
        assertEquals(content, Files.readString(file, StandardCharsets.UTF_8));
    }

    private static void assertBadUpdate(OpsTuning tuning, JsonObject body) throws IOException {
        JsonObject before = tuning.snapshot();
        assertThrows(IllegalArgumentException.class, () -> tuning.update(body));
        assertEquals(before, tuning.snapshot());
    }

    private static JsonObject singleValueBody(long revision, String field, Object value) {
        JsonObject values = new JsonObject();
        if (value instanceof Boolean bool) {
            values.addProperty(field, bool);
        } else if (value instanceof Number number) {
            values.addProperty(field, number);
        } else if (value instanceof String string) {
            values.addProperty(field, string);
        } else {
            values.add(field, (JsonElement) value);
        }
        return fullBody(values, revision);
    }

    private static JsonObject fullBody(JsonObject values, long revision) {
        JsonObject body = new JsonObject();
        body.add("values", values);
        body.addProperty("revision", revision);
        return body;
    }

    private static final class MutableClock extends Clock {
        private long millis;

        MutableClock(long millis) {
            this.millis = millis;
        }

        void set(long millis) {
            this.millis = millis;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return Instant.ofEpochMilli(millis);
        }
    }
}
