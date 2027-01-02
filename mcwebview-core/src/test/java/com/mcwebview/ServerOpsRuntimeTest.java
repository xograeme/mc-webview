package com.mcwebview;

import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

class ServerOpsRuntimeTest {
    @TempDir Path dir;

    @Test void sustainedPressureRecoveryAndDisableAll() throws Exception {
        var clock = Clock.fixed(Instant.ofEpochMilli(100_000), ZoneOffset.UTC);
        var alerts = new ArrayList<Boolean>();
        var rendering = new AdaptiveRendering();
        var tracker = new ServerOpsTracker(clock);
        var config = new WebViewConfig();
        config.incidentSustainSeconds = 5;
        config.alertTpsSeconds = 5;
        try (var ops = new ServerOpsRuntime(tracker, null, clock, (title, detail, recovery, permitted) ->
                permitted.getAsBoolean() && alerts.add(recovery), rendering::configure)) {
            ops.start(config, dir.resolve("experiments.json"));
            for (String flag : List.of("serverAlerts", "alertLowTps", "serverAlertDiscord", "incidentCapture",
                    "adaptiveRendering", "adaptiveRenderingAutomatic", "chunkActivity", "sessionTimeline",
                    "extendedHistory", "diagnosticExport")) {
                ops.changeExperiment(flag, true);
            }
            var id = UUID.randomUUID();
            Object connection = new Object();
            ops.recordPlayerJoin(id, connection, "overworld");
            ops.recordPlayerChangedDimension(id, connection, "nether");
            assertEquals(1, ops.playerSessionTimeline(id).changes().size());
            tracker.chunkActivity.record("overworld", 2, 3, true);
            assertEquals(1, ops.chunkActivitySnapshot("overworld").cells().size());
            for (int i = 0; i <= 11; i++) rendering.tick(i * 1_000_000_000L, 90, 4);
            assertTrue(rendering.status(4).effectiveLimit() < 4);
            sample(ops, 1000, true);
            sample(ops, 3000, false);
            assertTrue(alerts.isEmpty());
            assertTrue(ops.incidentsSnapshot().reports().isEmpty());
            sample(ops, 5000, true);
            sample(ops, 10000, true);
            assertEquals(List.of(false), alerts);
            assertTrue(ops.incidentsSnapshot().reports().getFirst().active());
            sample(ops, 15000, false);
            sample(ops, 30000, false);
            sample(ops, 45000, false);
            assertEquals(List.of(false, true), alerts);
            assertFalse(ops.incidentsSnapshot().reports().getFirst().active());
            assertFalse(ops.diagnostics(Set.of("metrics","incidents"), ops.experimentsEnabled()).toString().contains(id.toString()));
            ops.history().record(tracker.latestSample());
            assertFalse(ops.history().read(clock.millis(), 60).isEmpty());
            ops.changeExperiment("all", false);
            assertFalse(ops.playerSessionsEnabled());
            assertTrue(ops.experimentsEnabled().isEmpty());
            assertTrue(ops.incidentsSnapshot().reports().isEmpty());
            assertEquals(4, rendering.status(4).effectiveLimit());
            assertFalse(ops.metrics(null).has("alerts"));
        }
    }

    private static void sample(ServerOpsRuntime ops, long time, boolean pressure) {
        ops.sample(new ServerOpsTracker.MetricSample(time, pressure ? 12 : 20,
            pressure ? 82 : 28, 100, 512, 1, 19, 0));
    }
}
