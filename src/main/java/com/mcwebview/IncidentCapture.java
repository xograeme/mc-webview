package com.mcwebview;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/** Bounded, session-only capture using the existing Ops metrics. */
final class IncidentCapture {
    private static final long WINDOW_MS = 30_000;
    private static final int MAX_ROWS = 120;
    private static final int MAX_REPORTS = 12;

    record Row(long ts, double mspt, double tps, int joins, int chunks, int queue, int renderBatch) {}
    record Report(long started, long lastHigh, double peak, boolean active, int omitted, List<Row> rows) {}
    record Snapshot(int threshold, int seconds, List<Report> reports) {}

    private final ArrayDeque<Row> recent = new ArrayDeque<>();
    private final ArrayDeque<Report> saved = new ArrayDeque<>();
    private final ArrayList<Row> rows = new ArrayList<>();
    private long started, firstHigh, lastHigh;
    private double peak;
    private int joins, omitted, threshold, seconds;
    private boolean enabled;

    synchronized void configure(boolean enabled, int threshold, int seconds) {
        if (this.enabled == enabled && this.threshold == threshold && this.seconds == seconds) return;
        this.enabled = enabled;
        this.threshold = threshold;
        this.seconds = seconds;
        recent.clear();
        saved.clear();
        rows.clear();
        started = firstHigh = lastHigh = 0;
        joins = omitted = 0;
    }

    synchronized void joined() {
        if (enabled) joins++;
    }

    synchronized void sample(ServerOpsTracker.MetricSample sample, int renderBatch) {
        if (!enabled) return;
        long now = sample.ts();
        if (!recent.isEmpty() && now - recent.getLast().ts() > WINDOW_MS) {
            firstHigh = 0;
        }
        var row = new Row(now, sample.mspt(), sample.tps(), joins, sample.loadedChunks(),
            sample.queuedChunks(), renderBatch);
        joins = 0;
        if (started != 0 && now - lastHigh > WINDOW_MS) {
            saved.addFirst(report(false));
            if (saved.size() > MAX_REPORTS) saved.removeLast();
            rows.clear();
            started = 0;
        }
        if (sample.mspt() > threshold) {
            if (firstHigh == 0) firstHigh = now;
            lastHigh = now;
            if (started == 0 && now - firstHigh >= seconds * 1000L) {
                started = firstHigh;
                omitted = 0;
                rows.addAll(recent);
                peak = rows.stream().filter(r -> r.ts() >= started).mapToDouble(Row::mspt).max().orElse(0);
            }
        } else {
            firstHigh = 0;
        }
        if (started != 0) {
            if (rows.size() == MAX_ROWS) {
                rows.remove(MAX_ROWS / 2);
                omitted++;
            }
            rows.add(row);
            peak = Math.max(peak, row.mspt());
        }
        recent.addLast(row);
        long cutoff = (firstHigh == 0 ? now : firstHigh) - WINDOW_MS;
        while (recent.size() > 64 || recent.getFirst().ts() < cutoff) recent.removeFirst();
    }

    private Report report(boolean active) {
        return new Report(started, lastHigh, peak, active, omitted, List.copyOf(rows));
    }

    synchronized Snapshot snapshot() {
        var reports = new ArrayList<Report>(saved.size() + 1);
        if (started != 0) reports.add(report(true));
        reports.addAll(saved);
        return new Snapshot(threshold, seconds, List.copyOf(reports));
    }
}
