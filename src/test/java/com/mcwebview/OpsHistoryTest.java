package com.mcwebview;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

class OpsHistoryTest {
    @TempDir Path dir;

    private static ServerOpsTracker.MetricSample point(long ts, double mspt) {
        return new ServerOpsTracker.MetricSample(ts, 18, mspt, 512, 1024, 3, 50, 2);
    }

    @Test void historyIsOptInAndBucketsSurviveRestartWithoutCountingAMinuteTwice() throws Exception {
        var file = dir.resolve("history.bin");
        long hour = HourlyHistory.HOUR;
        try (var history = new ExtendedHistory(file)) {
            history.record(point(hour, 25));
            assertFalse(Files.exists(dir.resolve("mcwebview-hourly.json")));
            assertThrows(IllegalStateException.class, () -> history.readHourly(hour));
            history.setHourlyEnabled(true);
            history.record(point(hour + 60_000, 30));
            history.record(point(hour + 75_000, 100));
            history.record(point(hour + 120_000, 50));
            assertEquals(40, history.readHourly(hour + 120_000).getFirst().mspt());
            assertEquals(3, history.read(hour + 120_000, 60).size());
        }
        try (var next = new ExtendedHistory(file)) {
            next.setHourlyEnabled(true);
            next.record(point(hour + 125_000, 60));
            assertEquals(40, next.readHourly(hour + 125_000).getFirst().mspt());
            next.record(point(hour * 168, 20));
            assertEquals(2, next.readHourly(hour * 168).size());
            next.record(point(hour * 169, 15));
            assertEquals(hour * 168, next.readHourly(hour * 169).getFirst().ts());
        }
    }

    @Test void onlySummariesSurviveShutdownEvenDuringAnIncident() throws Exception {
        var file = dir.resolve("incidents.json");
        var capture = new IncidentCapture();
        capture.configure(true, 50, 5);
        try (var archive = new IncidentArchive(file, capture)) {
            capture.sample(point(1000, 80), 4);
            capture.sample(point(6000, 103), 4);
            archive.flush();
            capture.sample(point(11000, 105), 4);
        }
        assertFalse(Files.readString(file).contains("rows"));
        var next = new IncidentCapture();
        next.configure(true, 50, 5);
        try (var archive = new IncidentArchive(file, next)) {
            var restored = next.snapshot().reports().getFirst();
            assertFalse(restored.active());
            assertEquals(105, restored.peak());
            assertEquals(11000, restored.lastHigh());
            assertTrue(restored.rows().isEmpty());
            next.configure(true, 80, 10);
            assertEquals(1, next.summaries().size());
        }
    }

    @Test void malformedFilesAreNeverReplaced() throws Exception {
        var file = dir.resolve("invalid.json");
        Files.writeString(file, "broken");
        assertThrows(IOException.class, () -> new IncidentArchive(file, new IncidentCapture()));
        assertThrows(IOException.class, () -> new HourlyHistory(file));
        assertEquals("broken", Files.readString(file));
    }
}
