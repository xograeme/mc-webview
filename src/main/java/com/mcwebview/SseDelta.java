package com.mcwebview;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

/**
 * Computes compact top-level JSON deltas between two SSE snapshot payloads.
 */
final class SseDelta {
    private static final String UPDATED_AT = "updatedAt";

    private SseDelta() {
    }

    /**
     * Returns a JSON object containing changed top-level keys, an empty string when
     * nothing meaningful changed, or {@code null} when a full frame is required.
     */
    static String between(String previous, String current) {
        if (previous == null || current == null) {
            return null;
        }
        JsonObject previousObject = parseObject(previous);
        JsonObject currentObject = parseObject(current);
        if (previousObject == null || currentObject == null) {
            return null;
        }

        // Deltas can add or replace keys, but cannot convey key removal.
        for (String key : previousObject.keySet()) {
            if (!currentObject.has(key)) {
                return null;
            }
        }

        JsonObject patch = new JsonObject();
        boolean meaningfulChange = false;
        for (var entry : currentObject.entrySet()) {
            String key = entry.getKey();
            JsonElement currentValue = entry.getValue();
            boolean changed;
            if (previousObject.has(key)) {
                JsonElement previousValue = previousObject.get(key);
                changed = !previousValue.equals(currentValue);
            } else {
                changed = true;
            }
            if (!changed) {
                continue;
            }
            patch.add(key, currentValue);
            if (!UPDATED_AT.equals(key)) {
                meaningfulChange = true;
            }
        }

        if (!meaningfulChange) {
            return "";
        }
        String delta = patch.toString();
        if (delta.length() >= current.length()) {
            return null;
        }
        return delta;
    }

    // Subscribers at the same revision share the diff, never the stream or its cursor.
    static final class Cache {
        private String from;
        private String to;
        private String patch;

        synchronized String between(String previous, String current) {
            if (!previous.equals(from) || !current.equals(to)) {
                patch = SseDelta.between(previous, current);
                from = previous;
                to = current;
            }
            return patch;
        }

        synchronized void clear() {
            from = to = patch = null;
        }
    }

    private static JsonObject parseObject(String json) {
        try {
            JsonElement parsed = JsonParser.parseString(json);
            return parsed != null && parsed.isJsonObject() ? parsed.getAsJsonObject() : null;
        } catch (RuntimeException ex) {
            return null;
        }
    }
}
