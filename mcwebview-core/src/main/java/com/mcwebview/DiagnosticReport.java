package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.time.Instant;
import java.util.List;
import java.util.Set;

/** Builds a report from named fields only. Never serialize a full Ops snapshot here. */
final class DiagnosticReport {
    static final Set<String> SECTIONS = Set.of("metrics", "incidents", "experiments");

    static JsonObject build(long now, Set<String> sections, Set<String> enabled,
                            List<ServerOpsTracker.MetricSample> samples, IncidentCapture.Snapshot incidents) {
        JsonObject report = new JsonObject();
        report.addProperty("schemaVersion", 1);
        report.addProperty("generatedAt", Instant.ofEpochMilli(now).toString());
        if (sections.contains("metrics")) report.add("metrics", metrics(now, samples));
        if (sections.contains("incidents") && enabled.contains("incidentCapture") && incidents != null) {
            JsonArray summaries = new JsonArray();
            for (var incident : incidents.reports()) {
                JsonObject summary = new JsonObject();
                summary.addProperty("startedAt", Instant.ofEpochMilli(incident.started()).toString());
                summary.addProperty("observedHighMs", Math.max(0, incident.lastHigh() - incident.started()));
                summary.addProperty("peakMspt", incident.peak());
                summary.addProperty("active", incident.active());
                summaries.add(summary);
            }
            report.add("incidents", summaries);
        }
        if (sections.contains("experiments")) {
            JsonObject states = new JsonObject();
            for (String id : OpsExperiments.registeredIds()) states.addProperty(id, enabled.contains(id));
            report.add("experiments", states);
        }
        return report;
    }

    private static JsonObject metrics(long now, List<ServerOpsTracker.MetricSample> samples) {
        var recent = samples.stream().filter(s -> s.ts() >= now - 600_000 && s.ts() <= now).toList();
        JsonObject metrics = new JsonObject();
        metrics.addProperty("windowSeconds", 600);
        metrics.addProperty("sampleCount", recent.size());
        if (recent.isEmpty()) return metrics;
        var latest = recent.getLast();
        metrics.addProperty("sampledAt", Instant.ofEpochMilli(latest.ts()).toString());
        metrics.addProperty("tps", latest.tps());
        metrics.addProperty("mspt", latest.mspt());
        metrics.addProperty("heapUsedMiB", latest.ramUsedMb());
        metrics.addProperty("heapMaxMiB", latest.ramMaxMb());
        metrics.addProperty("onlinePlayers", latest.onlineCount());
        metrics.addProperty("loadedChunks", latest.loadedChunks());
        metrics.addProperty("queuedChunks", latest.queuedChunks());
        metrics.addProperty("lowestTps", recent.stream().mapToDouble(ServerOpsTracker.MetricSample::tps).min().orElseThrow());
        metrics.addProperty("peakMspt", recent.stream().mapToDouble(ServerOpsTracker.MetricSample::mspt).max().orElseThrow());
        return metrics;
    }

    private DiagnosticReport() {}
}
