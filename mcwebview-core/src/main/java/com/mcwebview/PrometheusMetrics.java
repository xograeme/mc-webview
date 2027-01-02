package com.mcwebview;

import com.google.gson.JsonObject;

/** No labels or free-form strings. The public names and JSON fields are a fixed allowlist. */
final class PrometheusMetrics {
    private PrometheusMetrics() {}

    static String format(JsonObject metrics) {
        var current = metrics.getAsJsonObject("current");
        var out = new StringBuilder();
        gauge(out, "ticks_per_second", current, "tps", 1);
        gauge(out, "tick_duration_seconds", current, "mspt", 0.001);
        gauge(out, "heap_used_bytes", current, "ramUsedMb", 1048576);
        gauge(out, "heap_max_bytes", current, "ramMaxMb", 1048576);
        gauge(out, "players_online", current, "onlineCount", 1);
        gauge(out, "chunks_loaded", current, "loadedChunks", 1);
        gauge(out, "render_queue_chunks", current, "queuedChunks", 1);
        return out.toString();
    }

    private static void gauge(StringBuilder out, String key, JsonObject sample, String field, double factor) {
        double value = sample.get(field).getAsDouble() * factor;
        if (!Double.isFinite(value)) return;
        out.append("# TYPE mcwebview_").append(key).append(" gauge\n")
            .append("mcwebview_").append(key).append(' ').append(value).append('\n');
    }
}
