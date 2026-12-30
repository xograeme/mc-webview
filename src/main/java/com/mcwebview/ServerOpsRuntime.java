package com.mcwebview;

import com.google.gson.JsonObject;
import com.google.gson.JsonArray;
import java.util.Set;
import java.util.List;
import java.util.UUID;
import java.io.IOException;
import java.nio.file.Path;
import java.time.Clock;
import org.slf4j.LoggerFactory;

final class ServerOpsRuntime implements AutoCloseable {
    interface AlertSink extends ServerAlerts.Delivery {}
    interface RenderBudgetSink { void configure(AdaptiveRendering.Mode mode); }
    private final ServerOpsTracker opsTracker;
    private final TerrainTileManager tileManager;
    private final Clock clock;
    private final AlertSink alerts;
    private final RenderBudgetSink budget;
    private volatile OpsExperiments experiments;
    private JsonObject experimentFailure = OpsExperiments.newStore().healthJson();
    private volatile ExtendedHistory history;
    private volatile Path experimentFile;
    private WebViewConfig activeConfig = new WebViewConfig();
    private boolean serverRunning;

    ServerOpsRuntime(WebViewHttpServer.Dependencies deps) {
        this(deps.opsTracker(), deps.tileManager(), Clock.systemUTC(),
            deps.discordBridge() == null ? null : deps.discordBridge()::sendServerAlert,
            deps.tileManager() == null ? mode -> {} : deps.tileManager().adaptiveRendering::configure);
    }

    ServerOpsRuntime(ServerOpsTracker tracker, TerrainTileManager terrain, Clock clock, AlertSink alerts, RenderBudgetSink budget) {
        this.opsTracker = tracker;
        this.tileManager = terrain;
        this.clock = clock;
        this.alerts = alerts;
        this.budget = budget;
    }

    synchronized void start(WebViewConfig config, Path file) {
        activeConfig = config;
        experimentFile = file;
        loadTuning(file, config);
        history = new ExtendedHistory(file.resolveSibling("mcwebview-history-v1.bin"));
        var experimentStore = OpsExperiments.newStore();
        try {
            experiments = new OpsExperiments(file, experimentStore);
        } catch (IOException ex) {
            experimentFailure = experimentStore.healthJson();
            LoggerFactory.getLogger(ServerOpsRuntime.class).warn("Experiment settings unavailable until reload");
            experiments = null;
        }
        serverRunning = true;
        syncExperiments();
    }

    @Override public synchronized void close() {
        serverRunning = false;
        syncExperiments();
        tuning = null;
        history = null;
        experiments = null;
        experimentFile = null;
        experimentFailure = OpsExperiments.newStore().healthJson();
    }

    synchronized JsonObject experimentStorageHealth() {
        return experiments == null ? experimentFailure.deepCopy() : experiments.storageHealth();
    }

    void recordPlayerJoin(UUID uuid, Object connection, String dimension) {
        if (opsTracker == null) return;
        opsTracker.incidents.joined();
        if (opsTracker.playerSessions.enabled()) opsTracker.playerSessions.joined(uuid, connection, clock.millis(), dimension);
    }

    void recordPlayerDisconnect(UUID uuid, Object connection) {
        if (opsTracker != null && opsTracker.playerSessions.enabled()) {
            opsTracker.playerSessions.disconnected(uuid, connection);
        }
    }

    void recordPlayerChangedDimension(UUID uuid, Object connection, String dimension) {
        if (opsTracker != null && opsTracker.playerSessions.enabled()) {
            opsTracker.playerSessions.changedDimension(uuid, connection, clock.millis(), dimension);
        }
    }

    JsonArray adminPlayersJson() {
        return opsTracker != null ? opsTracker.getAdminPlayersJson() : new JsonArray();
    }

    boolean playerSessionsEnabled() {
        return opsTracker != null && opsTracker.playerSessions.enabled();
    }

    PlayerSessions.Timeline playerSessionTimeline(UUID uuid) {
        return opsTracker == null ? null : opsTracker.playerSessions.timeline(uuid, clock.millis());
    }

    Set<String> experimentsEnabled() {
        return experiments == null ? Set.of() : experiments.snapshot().enabled();
    }

    boolean diagnosticsEnabled() {
        return opsTracker != null && experimentsEnabled().contains("diagnosticExport");
    }

    List<ServerOpsTracker.MetricSample> diagnosticSamples() {
        return opsTracker == null ? List.of() : opsTracker.diagnosticSamples();
    }

    IncidentCapture.Snapshot incidentsSnapshot() {
        return opsTracker == null ? null : opsTracker.incidents.snapshot();
    }

    JsonObject diagnostics(Set<String> sections, Set<String> enabled) {
        var samples = sections.contains("metrics") ? diagnosticSamples()
            : List.<ServerOpsTracker.MetricSample>of();
        var incidents = sections.contains("incidents") ? incidentsSnapshot() : null;
        return DiagnosticReport.build(clock.millis(), sections, enabled, samples, incidents);
    }

    int alertTest() {
        return opsTracker == null ? 503 : opsTracker.alerts.test(clock.millis());
    }

    ChunkActivity.Snapshot chunkActivitySnapshot(String dimension) {
        return opsTracker.chunkActivity.snapshot(dimension, System.nanoTime());
    }

    boolean available() { return opsTracker != null; }

    void sample(ServerOpsTracker.MetricSample sample) {
        opsTracker.recordSample(sample, 0, 0, null);
    }

    ExtendedHistory history() { return history; }
    OpsExperiments experiments() { return experiments; }
    Path experimentFile() { return experimentFile; }

    synchronized JsonObject metrics(String dim) {
        JsonObject payload = opsTracker != null
            ? opsTracker.getMetricsJson(tileManager, activeConfig, dim)
            : new ServerOpsTracker(clock).getMetricsJson(tileManager, activeConfig, dim);
        if (experiments != null) payload.add("experiments", HttpRouter.GSON.toJsonTree(experiments.snapshot()));
        if (opsTracker != null && experiments != null && experiments.snapshot().enabled().contains("serverAlerts")) {
            payload.add("alerts", HttpRouter.GSON.toJsonTree(opsTracker.alerts.snapshot()));
        }

        payload.addProperty("historyWriteFailed", history != null && history.writeFailed());
        payload.addProperty("serverTime", clock.millis());
        payload.addProperty("hourlyRollupsEnabled", tuning != null && tuning.hourlyEnabled());
        payload.addProperty("incidentWriteFailed", archiveFailed || (archive != null && archive.writeFailed()));
        return payload;
    }

    private OpsTuning tuning;
    private IncidentArchive archive;
    private Path archiveFile;
    private boolean archiveFailed;

    private void loadTuning(Path experimentsFile, WebViewConfig config) {
        tuning = new OpsTuning(experimentsFile.resolveSibling("mcwebview-tuning.json"), config, clock);
        archiveFile = experimentsFile.resolveSibling("mcwebview-incidents.json");
        archiveFailed = false;
    }

    synchronized JsonObject tuning() {
        return tuning == null ? null : tuning.snapshot();
    }

    synchronized JsonObject updateTuning(JsonObject body) throws IOException {
        if (tuning == null) throw new IOException("Tuning unavailable");
        var result = tuning.update(body);
        syncExperiments();
        return result;
    }

    synchronized String prometheus() {
        if (tuning == null || !tuning.prometheusEnabled()) return null;
        return PrometheusMetrics.format(metrics(null));
    }

    private void archiveIncidents(IncidentCapture capture, boolean enabled) {
        if (enabled && archive == null && !archiveFailed && archiveFile != null) {
            try {
                archive = new IncidentArchive(archiveFile, capture);
            } catch (IOException ex) {
                archiveFailed = true;
                org.slf4j.LoggerFactory.getLogger(ServerOpsRuntime.class).warn("Incident summaries unavailable until reload");
            }
        } else if (!enabled && archive != null) {
            archive.close();
            archive = null;
        }
    }

    synchronized OpsExperiments.Snapshot changeExperiment(String id, boolean enabled) throws IOException {
        if (!serverRunning || experiments == null) throw new IOException("Experiments unavailable");
        var result = experiments.update(id, enabled);
        syncExperiments();
        return result;
    }

    private synchronized void syncExperiments() {
        var flags = serverRunning ? experimentsEnabled() : Set.<String>of();
        var mode = !flags.contains("adaptiveRendering") ? AdaptiveRendering.Mode.OFF
            : flags.contains("adaptiveRenderingAutomatic") ? AdaptiveRendering.Mode.AUTOMATIC
            : AdaptiveRendering.Mode.OBSERVE;
        budget.configure(mode);
        if (opsTracker != null) {
            opsTracker.playerSessions.configure(flags.contains("sessionTimeline"));
            archiveIncidents(opsTracker.incidents, flags.contains("incidentCapture"));
            if (tuning != null) tuning.apply(opsTracker, flags, alerts);
            opsTracker.chunkActivity.configure(flags.contains("chunkActivity"));
        }
        if (history != null) {
            if (flags.contains("extendedHistory")) {
                history.setHourlyEnabled(tuning.hourlyEnabled());
                history.enable(opsTracker);
            } else {
                history.close();
            }
        }
    }
}
