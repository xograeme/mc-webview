package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Server-wide settings. Only registered names and timestamps enter the change log. */
final class OpsExperiments {
    private static final Gson GSON = new Gson();
    private static final Set<String> REGISTERED = Set.of("tickBudget", "extendedHistory", "incidentCapture", "chunkActivity",
        "adaptiveRendering", "adaptiveRenderingAutomatic", "serverAlerts", "alertLowTps", "alertHighHeap",
        "alertRenderStalled", "serverAlertDiscord", "serverAlertMute", "sessionTimeline", "diagnosticExport");
    static final Set<String> ALERT_OPTIONS = Set.of("alertLowTps", "alertHighHeap", "alertRenderStalled",
        "serverAlertDiscord", "serverAlertMute");
    private static final int LIMIT = 20;
    private static final long MAX_FILE_BYTES = 256L * 1024L;
    record Change(long ts, String id, boolean enabled) {}
    record Snapshot(Set<String> enabled, List<Change> changes, long revision) {}

    private final JsonFileStore store;
    private volatile Snapshot current = new Snapshot(Set.of(), List.of(), 0);

    OpsExperiments(Path file) throws IOException {
        this(file, newStore());
    }

    static JsonFileStore newStore() {
        return new JsonFileStore("mcwebview-experiments", MAX_FILE_BYTES);
    }

    OpsExperiments(Path file, JsonFileStore store) throws IOException {
        this.store = store;
        String text = store.readUtf8(file);
        if (text != null) {
            try {
                Snapshot saved = GSON.fromJson(text, Snapshot.class);
                if (!REGISTERED.containsAll(saved.enabled())) throw new IOException("Unknown experiment");
                List<Change> changes = saved.changes().stream()
                    .filter(c -> REGISTERED.contains(c.id())).limit(LIMIT).toList();
                current = new Snapshot(Set.copyOf(saved.enabled()), changes, saved.revision());
            } catch (RuntimeException ex) {
                throw new IOException("Invalid experiment settings", ex);
            }
        }
        store.markLoaded();
    }

    Snapshot snapshot() {
        return current;
    }

    synchronized JsonObject storageHealth() {
        return store.healthJson();
    }

    static List<String> registeredIds() {
        return REGISTERED.stream().sorted().toList();
    }

    synchronized Snapshot update(String id, boolean enabled) throws IOException {
        boolean all = "all".equals(id) && !enabled;
        if (!all && !REGISTERED.contains(id)) throw new IllegalArgumentException("Unknown experiment");
        var active = new HashSet<>(current.enabled());
        var changes = new ArrayList<>(current.changes());
        if (enabled && "adaptiveRenderingAutomatic".equals(id) && !active.contains("adaptiveRendering")) {
            throw new IllegalArgumentException("Enable Adaptive rendering before Automatic throttling");
        }
        if (enabled && ALERT_OPTIONS.contains(id) && !active.contains("serverAlerts")) {
            throw new IllegalArgumentException("Enable Server alerts first");
        }
        Set<String> affected = all ? REGISTERED
            : !enabled && "adaptiveRendering".equals(id) ? Set.of(id, "adaptiveRenderingAutomatic") : Set.of(id);
        if (!enabled && "serverAlerts".equals(id)) {
            affected = new HashSet<>(ALERT_OPTIONS);
            affected.add(id);
        }
        for (String key : affected) {
            if (enabled ? active.add(key) : active.remove(key)) {
                changes.add(0, new Change(System.currentTimeMillis(), key, enabled));
            }
        }
        if (active.equals(current.enabled())) return current;
        Snapshot next = new Snapshot(Set.copyOf(active), changes.stream().limit(LIMIT).toList(),
            current.revision() + 1);
        store.saveUtf8(GSON.toJson(next));
        current = next;
        return next;
    }
}
