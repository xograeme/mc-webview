package com.mcwebview;

import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/** Integration checks for the shared JsonFileStore storage helper. */
public final class JsonFileStoreCheck {
    private static void check(boolean ok, String detail) {
        if (!ok) throw new AssertionError(detail);
    }

    private static void deleteTree(Path path) throws IOException {
        if (!Files.exists(path)) return;
        try (var stream = Files.walk(path)) {
            for (Path entry : stream.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(entry);
            }
        }
    }

    public static void main(String[] args) throws Exception {
        Path dir = Files.createTempDirectory("json-file-store-check");
        try {
            // Missing file startup.
            Path missingPath = dir.resolve("missing.json");
            JsonFileStore missing = new JsonFileStore("mcwebview-missing", 1024);
            String missingText = missing.readUtf8(missingPath);
            check(missingText == null, "Missing file must return null");
            JsonObject missingHealth = missing.healthJson();
            check("missing".equals(missingHealth.get("state").getAsString()), "Missing state");
            check(missingHealth.get("bytes").getAsLong() == 0L, "Missing bytes");
            check(missingHealth.get("writable").getAsBoolean(), "Missing writable");
            check(!missing.isReady(), "Missing store must not be ready before markLoaded");
            missing.markLoaded();
            check(missing.isReady(), "Missing store must be ready after markLoaded");
            check("missing".equals(missing.healthJson().get("state").getAsString()),
                "Missing state must stay missing after markLoaded");

            // Atomic save with valid UTF-8 and health metadata.
            Path savePath = dir.resolve("nested").resolve("saved.json");
            JsonFileStore saveStore = new JsonFileStore("mcwebview-save", 1024);
            saveStore.readUtf8(savePath);
            saveStore.markLoaded();
            String content = "{\"message\":\"caf\u00e9 \u2713\",\"count\":2}";
            saveStore.saveUtf8(content);
            JsonObject saveHealth = saveStore.healthJson();
            check("ready".equals(saveHealth.get("state").getAsString()), "Saved state must be ready");
            check(saveHealth.get("bytes").getAsLong() == content.getBytes(StandardCharsets.UTF_8).length,
                "Saved byte count must match UTF-8 length");
            check(saveHealth.get("writable").getAsBoolean(), "Saved writable must be true");
            check(Files.isRegularFile(savePath), "Saved file must be a regular file");
            check(content.equals(Files.readString(savePath, StandardCharsets.UTF_8)),
                "Saved file must contain exact UTF-8 content");
            JsonFileStore fresh = new JsonFileStore("mcwebview-fresh", 1024);
            String freshText = fresh.readUtf8(savePath);
            check(content.equals(freshText), "Fresh store must read identical UTF-8 content");
            fresh.markLoaded();
            check(fresh.isReady(), "Fresh store must be ready after markLoaded");

            // Oversized file rejection.
            Path oversizedPath = dir.resolve("oversized.json");
            Files.writeString(oversizedPath, "0123456789ABCDEF", StandardCharsets.UTF_8);
            JsonFileStore oversized = new JsonFileStore("mcwebview-oversized", 8);
            boolean oversizedRejected = false;
            try {
                oversized.readUtf8(oversizedPath);
            } catch (IOException expected) {
                oversizedRejected = true;
            }
            check(oversizedRejected, "Oversized file must throw IOException");
            check(!oversized.isReady(), "Oversized store must stay not ready");
            check("oversized".equals(oversized.healthJson().get("state").getAsString()),
                "Oversized state");

            // Non-regular file rejection.
            Path directoryPath = dir.resolve("directory-target");
            Files.createDirectory(directoryPath);
            JsonFileStore unreadable = new JsonFileStore("mcwebview-unreadable", 1024);
            boolean directoryRejected = false;
            try {
                unreadable.readUtf8(directoryPath);
            } catch (IOException expected) {
                directoryRejected = true;
            }
            check(directoryRejected, "Directory target must throw IOException");
            check(!unreadable.isReady(), "Unreadable store must stay not ready");
            check("unreadable".equals(unreadable.healthJson().get("state").getAsString()),
                "Unreadable state");

            // Parse failure fail-closed: read succeeds, caller never calls markLoaded.
            JsonFileStore parseStore = new JsonFileStore("mcwebview-parse", 1024);
            String parseText = parseStore.readUtf8(savePath);
            check(parseText != null, "Existing file must be read");
            check(!parseStore.isReady(), "Store must stay not ready without markLoaded");
            boolean saveRejected = false;
            try {
                parseStore.saveUtf8("{}");
            } catch (IOException expected) {
                saveRejected = true;
            }
            check(saveRejected, "saveUtf8 must throw IOException when not marked loaded");

            // Write failure state transition.
            Path writeFailPath = dir.resolve("write-fail.json");
            JsonFileStore writeStore = new JsonFileStore("mcwebview-writefail", 1024);
            writeStore.readUtf8(writeFailPath);
            writeStore.markLoaded();
            writeStore.saveUtf8("{\"ok\":true}");
            check(writeStore.isReady(), "Write store must be ready before failure");
            Files.delete(writeFailPath);
            Files.createDirectory(writeFailPath);
            Files.writeString(writeFailPath.resolve("blocker"), "x");
            boolean writeFailed = false;
            try {
                writeStore.saveUtf8("{\"ok\":false}");
            } catch (IOException expected) {
                writeFailed = true;
            }
            check(writeFailed, "Save over non-empty directory must throw IOException");
            JsonObject failHealth = writeStore.healthJson();
            check("write_failed".equals(failHealth.get("state").getAsString()),
                "Write failure state");
            check(!failHealth.get("writable").getAsBoolean(), "Write failure writable");

            // reset() clears all state.
            Path resetPath = dir.resolve("reset.json");
            JsonFileStore resetStore = new JsonFileStore("mcwebview-reset", 1024);
            resetStore.readUtf8(resetPath);
            resetStore.markLoaded();
            resetStore.saveUtf8("{}");
            check(resetStore.isReady(), "Reset store must be ready first");
            resetStore.reset();
            check(!resetStore.isReady(), "Reset must clear isReady");
            check(resetStore.file() == null, "Reset must clear file");
            JsonObject resetHealth = resetStore.healthJson();
            check("unavailable".equals(resetHealth.get("state").getAsString()), "Reset state");
            check(resetHealth.get("bytes").isJsonNull(), "Reset bytes must be null");
            check(!resetHealth.get("writable").getAsBoolean(), "Reset writable must be false");

            System.out.println("JsonFileStore checks passed");
        } finally {
            deleteTree(dir);
        }
    }
}
