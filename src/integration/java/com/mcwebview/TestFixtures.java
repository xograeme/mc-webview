package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Comparator;

/** Shared helpers for integration checks under {@code src/integration/java/com/mcwebview}. */
final class TestFixtures {
    private TestFixtures() {}

    static void check(boolean ok, String detail) {
        if (!ok) {
            throw new AssertionError(detail);
        }
    }

    static Path createTempDir(String prefix) throws IOException {
        return Files.createTempDirectory(prefix);
    }

    static void deleteTree(Path path) throws IOException {
        if (path == null || !Files.exists(path)) {
            return;
        }
        try (var stream = Files.walk(path)) {
            for (Path entry : stream.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(entry);
            }
        }
    }

    static JsonObject action(CommunityHub hub, String json) {
        return hub.handleAction(JsonParser.parseString(json).getAsJsonObject());
    }

    static JsonObject findEventById(JsonObject root, String id) {
        if (root == null || id == null || !root.has("events") || !root.get("events").isJsonArray()) {
            return null;
        }
        JsonArray events = root.getAsJsonArray("events");
        for (JsonElement entry : events) {
            if (entry.isJsonObject()) {
                JsonObject event = entry.getAsJsonObject();
                if (event.has("id") && id.equals(event.get("id").getAsString())) {
                    return event;
                }
            }
        }
        return null;
    }

    static void copyFiles(Path sourceDir, Path targetDir) throws IOException {
        Files.createDirectories(targetDir);
        try (var stream = Files.list(sourceDir)) {
            for (Path file : stream.filter(Files::isRegularFile).toList()) {
                Files.copy(file, targetDir.resolve(file.getFileName()), StandardCopyOption.REPLACE_EXISTING);
            }
        }
    }
}
