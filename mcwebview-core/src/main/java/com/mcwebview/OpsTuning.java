package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.JsonPrimitive;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Path;
import java.time.Clock;
import java.util.ArrayList;
import java.util.Collections;
import java.util.ConcurrentModificationException;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Persisted, allowlisted ops tuning overrides. Never mutates the supplied WebViewConfig. */
final class OpsTuning {
    private static final Gson GSON = new Gson();
    private static final long MAX_FILE_BYTES = 256L * 1024L;
    private static final int MAX_AUDIT = 24;
    private static final Set<String> UPDATE_FIELDS = Set.of("values", "revision");
    private static final Set<String> DISK_FIELDS = Set.of("values", "audit", "revision");
    private static final Set<String> AUDIT_FIELDS = Set.of("at", "changes");

    private enum Setting {
        ALERT_TPS_THRESHOLD("alertTpsThreshold", 1, 20),
        ALERT_TPS_SECONDS("alertTpsSeconds", 5, 3600),
        ALERT_HEAP_PERCENT("alertHeapPercent", 10, 100),
        ALERT_HEAP_SECONDS("alertHeapSeconds", 5, 3600),
        ALERT_RENDER_STALL_SECONDS("alertRenderStallSeconds", 15, 3600),
        ALERT_DISCORD_COOLDOWN_SECONDS("alertDiscordCooldownSeconds", 30, 3600),
        INCIDENT_THRESHOLD_MS("incidentThresholdMs", 10, 1000),
        INCIDENT_SUSTAIN_SECONDS("incidentSustainSeconds", 5, 120),
        PROMETHEUS_ENABLED("prometheusEnabled"),
        HOURLY_ROLLUPS_ENABLED("hourlyRollupsEnabled");

        final String key;
        final boolean bool;
        final int min;
        final int max;

        Setting(String key, int min, int max) {
            this.key = key;
            this.bool = false;
            this.min = min;
            this.max = max;
        }

        Setting(String key) {
            this.key = key;
            this.bool = true;
            this.min = 0;
            this.max = 0;
        }

        static Setting byKey(String key) {
            for (Setting setting : values()) {
                if (setting.key.equals(key)) return setting;
            }
            return null;
        }
    }

    private record Audit(long at, Map<Setting, Object> changes) {}
    private record State(Map<Setting, Object> values, List<Audit> audit, long revision) {}
    private record Update(Map<Setting, Object> values, long revision) {}

    private final JsonFileStore store = new JsonFileStore("mcwebview-tuning", MAX_FILE_BYTES);
    private final Map<Setting, Object> defaults;
    private final Clock clock;
    private State current;

    OpsTuning(Path file, WebViewConfig config, Clock clock) {
        this.clock = clock == null ? Clock.systemUTC() : clock;
        this.defaults = defaultsFrom(config);
        State initial = defaultsState();
        try {
            String text = store.readUtf8(file);
            if (text != null) initial = parseDisk(text);
            store.markLoaded();
        } catch (IOException | RuntimeException ex) {
            // Keep the store unloaded so update() refuses to overwrite an unreadable file.
            initial = defaultsState();
        }
        this.current = initial;
    }

    private static Map<Setting, Object> defaultsFrom(WebViewConfig config) {
        WebViewConfig cfg = config == null ? new WebViewConfig() : config;
        var values = new EnumMap<Setting, Object>(Setting.class);
        values.put(Setting.ALERT_TPS_THRESHOLD, Math.clamp(cfg.alertTpsThreshold, 1, 20));
        values.put(Setting.ALERT_TPS_SECONDS, Math.clamp(cfg.alertTpsSeconds, 5, 3600));
        values.put(Setting.ALERT_HEAP_PERCENT, Math.clamp(cfg.alertHeapPercent, 10, 100));
        values.put(Setting.ALERT_HEAP_SECONDS, Math.clamp(cfg.alertHeapSeconds, 5, 3600));
        values.put(Setting.ALERT_RENDER_STALL_SECONDS, Math.clamp(cfg.alertRenderStallSeconds, 15, 3600));
        values.put(Setting.ALERT_DISCORD_COOLDOWN_SECONDS, Math.clamp(cfg.alertDiscordCooldownSeconds, 30, 3600));
        values.put(Setting.INCIDENT_THRESHOLD_MS, Math.clamp(cfg.incidentThresholdMs, 10, 1000));
        values.put(Setting.INCIDENT_SUSTAIN_SECONDS, Math.clamp(cfg.incidentSustainSeconds, 5, 120));
        values.put(Setting.PROMETHEUS_ENABLED, false);
        values.put(Setting.HOURLY_ROLLUPS_ENABLED, false);
        return Collections.unmodifiableMap(values);
    }

    private State defaultsState() {
        return new State(Map.copyOf(defaults), List.of(), 0);
    }

    synchronized boolean prometheusEnabled() {
        return (boolean) current.values().get(Setting.PROMETHEUS_ENABLED);
    }

    synchronized boolean hourlyEnabled() {
        return (boolean) current.values().get(Setting.HOURLY_ROLLUPS_ENABLED);
    }

    synchronized void apply(ServerOpsTracker tracker, Set<String> flags, ServerAlerts.Delivery delivery) {
        var values = current.values();
        tracker.alerts.configure(flags.contains("serverAlerts") ? flags : Set.of(), new ServerAlerts.Settings(
            (int) values.get(Setting.ALERT_TPS_THRESHOLD), (int) values.get(Setting.ALERT_TPS_SECONDS),
            (int) values.get(Setting.ALERT_HEAP_PERCENT), (int) values.get(Setting.ALERT_HEAP_SECONDS),
            (int) values.get(Setting.ALERT_RENDER_STALL_SECONDS), (int) values.get(Setting.ALERT_DISCORD_COOLDOWN_SECONDS)),
            delivery);
        tracker.incidents.configure(flags.contains("incidentCapture"), (int) values.get(Setting.INCIDENT_THRESHOLD_MS),
            (int) values.get(Setting.INCIDENT_SUSTAIN_SECONDS));
    }

    synchronized JsonObject snapshot() {
        return responseJson();
    }

    synchronized JsonObject update(JsonObject body) throws IOException {
        Update parsed = parseUpdate(body);
        if (parsed.revision() != current.revision()) {
            throw new ConcurrentModificationException("Tuning changed; refresh and retry");
        }
        var nextValues = new EnumMap<Setting, Object>(Setting.class);
        nextValues.putAll(current.values());
        nextValues.putAll(parsed.values());
        var changes = new EnumMap<Setting, Object>(Setting.class);
        for (Setting setting : Setting.values()) {
            if (!current.values().get(setting).equals(nextValues.get(setting))) {
                changes.put(setting, nextValues.get(setting));
            }
        }
        if (changes.isEmpty()) return responseJson();
        if (!writable()) throw new IOException("Tuning storage is unavailable");

        var nextAudit = new ArrayList<Audit>(Math.min(MAX_AUDIT, current.audit().size() + 1));
        nextAudit.add(new Audit(clock.millis(), Map.copyOf(changes)));
        for (Audit entry : current.audit()) {
            if (nextAudit.size() >= MAX_AUDIT) break;
            nextAudit.add(entry);
        }
        State next = new State(Map.copyOf(nextValues), List.copyOf(nextAudit), current.revision() + 1);
        store.saveUtf8(persistJson(next));
        current = next;
        return responseJson();
    }

    private boolean writable() {
        return store.isReady() && store.healthJson().get("writable").getAsBoolean();
    }

    private JsonObject responseJson() {
        JsonObject result = new JsonObject();
        result.add("values", valuesJson(current.values()));
        result.add("audit", auditJson(current.audit()));
        result.addProperty("revision", current.revision());
        result.addProperty("writable", writable());
        return result;
    }

    private String persistJson(State state) {
        JsonObject root = new JsonObject();
        JsonObject values = new JsonObject();
        for (Setting setting : Setting.values()) {
            Object value = state.values().get(setting);
            if (!value.equals(defaults.get(setting))) addValue(values, setting, value);
        }
        root.add("values", values);
        root.add("audit", auditJson(state.audit()));
        root.addProperty("revision", state.revision());
        return GSON.toJson(root);
    }

    private static JsonObject valuesJson(Map<Setting, Object> values) {
        JsonObject result = new JsonObject();
        for (Setting setting : Setting.values()) {
            Object value = values.get(setting);
            if (value != null) addValue(result, setting, value);
        }
        return result;
    }

    private static JsonArray auditJson(List<Audit> audit) {
        JsonArray result = new JsonArray();
        for (Audit entry : audit) {
            JsonObject record = new JsonObject();
            record.addProperty("at", entry.at());
            JsonObject changes = new JsonObject();
            for (Setting setting : Setting.values()) {
                if (entry.changes().containsKey(setting)) {
                    addValue(changes, setting, entry.changes().get(setting));
                }
            }
            record.add("changes", changes);
            result.add(record);
        }
        return result;
    }

    private static void addValue(JsonObject target, Setting setting, Object value) {
        if (setting.bool) {
            target.addProperty(setting.key, (Boolean) value);
        } else {
            target.addProperty(setting.key, ((Number) value).intValue());
        }
    }

    private static Update parseUpdate(JsonObject body) {
        if (body == null) throw new IllegalArgumentException("Expected tuning update");
        requireOnlyKeys(body, UPDATE_FIELDS, "tuning update");
        if (!body.has("values") || !body.get("values").isJsonObject()) {
            throw new IllegalArgumentException("Expected values object");
        }
        if (!body.has("revision")) throw new IllegalArgumentException("Expected revision");
        long revision = parseRevision(body.get("revision"), "revision");
        var values = new EnumMap<Setting, Object>(Setting.class);
        for (var entry : body.getAsJsonObject("values").entrySet()) {
            Setting setting = Setting.byKey(entry.getKey());
            if (setting == null) throw new IllegalArgumentException("Unknown tuning field");
            values.put(setting, validateValue(setting, entry.getValue()));
        }
        return new Update(Map.copyOf(values), revision);
    }

    private State parseDisk(String text) throws IOException {
        try {
            JsonElement rootElement = JsonParser.parseString(text);
            if (rootElement == null || !rootElement.isJsonObject()) {
                throw new IllegalArgumentException("Expected tuning object");
            }
            JsonObject root = rootElement.getAsJsonObject();
            requireOnlyKeys(root, DISK_FIELDS, "tuning");
            if (!root.has("values") || !root.get("values").isJsonObject()) {
                throw new IllegalArgumentException("Expected values object");
            }
            if (!root.has("revision")) throw new IllegalArgumentException("Expected revision");
            long revision = parseRevision(root.get("revision"), "revision");

            var values = new EnumMap<Setting, Object>(Setting.class);
            values.putAll(defaults);
            for (var entry : root.getAsJsonObject("values").entrySet()) {
                Setting setting = Setting.byKey(entry.getKey());
                if (setting == null) throw new IllegalArgumentException("Unknown tuning field");
                values.put(setting, validateValue(setting, entry.getValue()));
            }

            var audit = new ArrayList<Audit>();
            if (root.has("audit")) {
                JsonElement auditElement = root.get("audit");
                if (!auditElement.isJsonArray()) {
                    throw new IllegalArgumentException("Expected audit array");
                }
                for (JsonElement element : auditElement.getAsJsonArray()) {
                    if (!element.isJsonObject()) {
                        throw new IllegalArgumentException("Expected audit record");
                    }
                    JsonObject record = element.getAsJsonObject();
                    requireOnlyKeys(record, AUDIT_FIELDS, "audit");
                    if (!record.has("at") || !record.has("changes") || !record.get("changes").isJsonObject()) {
                        throw new IllegalArgumentException("Expected at and changes");
                    }
                    long at = parseLong(record.get("at"), "at");
                    var changes = new EnumMap<Setting, Object>(Setting.class);
                    for (var entry : record.getAsJsonObject("changes").entrySet()) {
                        Setting setting = Setting.byKey(entry.getKey());
                        if (setting == null) throw new IllegalArgumentException("Unknown tuning field");
                        changes.put(setting, validateValue(setting, entry.getValue()));
                    }
                    audit.add(new Audit(at, Map.copyOf(changes)));
                }
            }
            audit.sort((a, b) -> Long.compare(b.at(), a.at()));
            if (audit.size() > MAX_AUDIT) audit = new ArrayList<>(audit.subList(0, MAX_AUDIT));
            return new State(Map.copyOf(values), List.copyOf(audit), revision);
        } catch (RuntimeException ex) {
            throw new IOException("Invalid tuning data", ex);
        }
    }

    private static void requireOnlyKeys(JsonObject object, Set<String> allowed, String context) {
        for (String key : object.keySet()) {
            if (!allowed.contains(key)) {
                throw new IllegalArgumentException("Unknown " + context + " field");
            }
        }
    }

    private static Object validateValue(Setting setting, JsonElement element) {
        if (element == null || !element.isJsonPrimitive()) {
            throw new IllegalArgumentException("Invalid value for " + setting.key);
        }
        JsonPrimitive primitive = element.getAsJsonPrimitive();
        if (setting.bool) {
            if (!primitive.isBoolean()) {
                throw new IllegalArgumentException("Expected boolean for " + setting.key);
            }
            return primitive.getAsBoolean();
        }
        if (!primitive.isNumber()) {
            throw new IllegalArgumentException("Expected integer for " + setting.key);
        }
        BigDecimal decimal;
        try {
            decimal = primitive.getAsBigDecimal();
        } catch (RuntimeException ex) {
            throw new IllegalArgumentException("Expected integer for " + setting.key, ex);
        }
        if (decimal.compareTo(BigDecimal.valueOf(setting.min)) < 0
            || decimal.compareTo(BigDecimal.valueOf(setting.max)) > 0) {
            throw new IllegalArgumentException(setting.key + " is out of range");
        }
        try {
            return decimal.intValueExact();
        } catch (ArithmeticException ex) {
            throw new IllegalArgumentException("Expected integer for " + setting.key, ex);
        }
    }

    private static long parseRevision(JsonElement element, String label) {
        long value = parseLong(element, label);
        if (value < 0) throw new IllegalArgumentException("Invalid " + label);
        return value;
    }

    private static long parseLong(JsonElement element, String label) {
        if (element == null || !element.isJsonPrimitive()) {
            throw new IllegalArgumentException("Invalid " + label);
        }
        JsonPrimitive primitive = element.getAsJsonPrimitive();
        if (!primitive.isNumber()) throw new IllegalArgumentException("Invalid " + label);
        try {
            return primitive.getAsBigDecimal().longValueExact();
        } catch (RuntimeException ex) {
            throw new IllegalArgumentException("Invalid " + label, ex);
        }
    }
}
