package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.*;

class WorldAtlasBackupTest {
    private static final List<String> ALLOWLIST = List.of(
        "mcwebview-pins.json",
        "mcwebview-collections.json",
        "mcwebview-portal-pairs.json",
        "mcwebview-community.json",
        "mcwebview-tour-progress.json",
        "mcwebview-experiments.json",
        "mcwebview-lastseen.json",
        "mcwebview-activity.jsonl"
    );

    @TempDir Path tempDir;

    @Test void buildsRedactedArchiveWithOnlyAllowlistedFilesAndValidManifest() throws Exception {
        String secretToken = "synthetic-admin-token-" + "9f8e7d6c5b4a";
        String botToken = "synthetic-bot-token-" + "abc123xyz";
        String webhook = "https://discord.com/api/" + "webhooks/123456789/secret-webhook-token";
        String configContent = "{\"adminToken\":\"" + secretToken + "\",\"botToken\":\"" + botToken
            + "\",\"webhook\":\"" + webhook + "\",\"hostPath\":\"" + tempDir.toString().replace("\\", "\\\\") + "\"}";

        Map<String, byte[]> expected = new LinkedHashMap<>();
        for (String name : ALLOWLIST) {
            String content = "{\"file\":\"" + name + "\",\"note\":\"world data\"}\n";
            byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
            Files.write(tempDir.resolve(name), bytes);
            expected.put(name, bytes);
        }
        // Decoy files that must never be read or included.
        Files.writeString(tempDir.resolve("mcwebview.json"), configContent);
        Files.createDirectories(tempDir.resolve("config"));
        Files.writeString(tempDir.resolve("config").resolve("mcwebview.json"), configContent);
        Files.writeString(tempDir.resolve("decoy.txt"), configContent);

        long exportedAt = Instant.parse("2026-12-29T00:15:30Z").toEpochMilli();
        WorldAtlasBackup.Bundle bundle = WorldAtlasBackup.create(tempDir, "2.4.3+build 1", exportedAt);

        assertEquals("mc-webview-atlas-backup-20261229-001530Z.zip", bundle.filename());
        assertEquals(8, bundle.includedCount());
        assertEquals(0, bundle.missingCount());
        assertEquals(0, bundle.skippedCount());
        long expectedTotal = expected.values().stream().mapToLong(b -> b.length).sum();
        assertEquals(expectedTotal, bundle.totalUncompressedBytes());
        assertNotNull(bundle.zipBytes());
        assertTrue(bundle.zipBytes().length > 0);

        Map<String, byte[]> entries = readZip(bundle.zipBytes());
        assertEquals(ALLOWLIST.size() + 1, entries.size());
        assertTrue(entries.containsKey("manifest.json"));
        for (String name : ALLOWLIST) {
            assertTrue(entries.containsKey(name), "missing entry " + name);
            assertArrayEquals(expected.get(name), entries.get(name));
        }
        assertFalse(entries.containsKey("mcwebview.json"));
        assertFalse(entries.containsKey("config/mcwebview.json"));
        assertFalse(entries.containsKey("decoy.txt"));

        String manifestText = new String(entries.get("manifest.json"), StandardCharsets.UTF_8);
        assertFalse(manifestText.contains(tempDir.toString()));
        assertFalse(manifestText.contains(tempDir.toString().replace("\\", "/")));
        assertFalse(manifestText.contains(secretToken));
        assertFalse(manifestText.contains(botToken));
        assertFalse(manifestText.contains(webhook));
        assertFalse(manifestText.contains("webhooks/"));

        for (String entryName : entries.keySet()) {
            assertFalse(entryName.contains("/"), "entry name contains slash: " + entryName);
            assertFalse(entryName.contains("\\"), "entry name contains backslash: " + entryName);
            assertFalse(entryName.contains(":"), "entry name contains colon: " + entryName);
            assertFalse(entryName.contains(tempDir.toString()));
            assertEquals(Path.of(entryName).getFileName().toString(), entryName);
        }

        JsonObject manifest = JsonParser.parseString(manifestText).getAsJsonObject();
        assertEquals(1, manifest.get("formatVersion").getAsInt());
        assertEquals(exportedAt, manifest.get("exportedAt").getAsLong());
        assertEquals("2.4.3+build_1", manifest.get("modVersion").getAsString());
        assertTrue(manifest.get("redacted").getAsBoolean());
        JsonArray excluded = manifest.getAsJsonArray("excluded");
        List<String> excludedValues = excluded.asList().stream().map(e -> e.getAsString()).toList();
        assertEquals(List.of("config/mcwebview.json", "adminToken", "webhooks", "botTokens", "hostPaths"),
            excludedValues);

        JsonArray files = manifest.getAsJsonArray("files");
        assertEquals(ALLOWLIST.size(), files.size());
        for (int i = 0; i < files.size(); i++) {
            JsonObject file = files.get(i).getAsJsonObject();
            String name = file.get("name").getAsString();
            assertEquals(ALLOWLIST.get(i), name);
            assertEquals("included", file.get("status").getAsString());
            byte[] actualBytes = entries.get(name);
            assertNotNull(actualBytes);
            assertEquals((long) actualBytes.length, file.get("bytes").getAsLong());
            assertEquals(WorldAtlasBackup.sha256Hex(actualBytes), file.get("sha256").getAsString());
            assertFalse(file.get("sha256").isJsonNull());
        }
    }

    @Test void reportsMissingOversizedAndDirectoryEntriesWithoutCrashing() throws Exception {
        Files.writeString(tempDir.resolve("mcwebview-pins.json"), "small");
        // mcwebview-collections.json intentionally missing.
        byte[] oversized = new byte[(int) (4 * 1024 * 1024) + 1];
        Files.write(tempDir.resolve("mcwebview-community.json"), oversized);
        Files.createDirectory(tempDir.resolve("mcwebview-portal-pairs.json"));
        Files.writeString(tempDir.resolve("mcwebview-tour-progress.json"), "{}");
        Files.writeString(tempDir.resolve("mcwebview-experiments.json"), "{}");
        Files.writeString(tempDir.resolve("mcwebview-lastseen.json"), "{}");
        Files.writeString(tempDir.resolve("mcwebview-activity.jsonl"), "{}\n");

        long exportedAt = Instant.parse("2026-01-02T03:04:05Z").toEpochMilli();
        WorldAtlasBackup.Bundle bundle = WorldAtlasBackup.create(tempDir, null, exportedAt);

        assertEquals("mc-webview-atlas-backup-20260102-030405Z.zip", bundle.filename());
        assertEquals(5, bundle.includedCount());
        assertEquals(1, bundle.missingCount());
        assertEquals(2, bundle.skippedCount());

        Map<String, byte[]> entries = readZip(bundle.zipBytes());
        assertFalse(entries.containsKey("mcwebview-collections.json"));
        assertFalse(entries.containsKey("mcwebview-community.json"));
        assertFalse(entries.containsKey("mcwebview-portal-pairs.json"));
        assertTrue(entries.containsKey("mcwebview-pins.json"));

        JsonObject manifest = JsonParser.parseString(
            new String(entries.get("manifest.json"), StandardCharsets.UTF_8)).getAsJsonObject();
        assertEquals("dev", manifest.get("modVersion").getAsString());
        JsonArray files = manifest.getAsJsonArray("files");
        assertEquals(ALLOWLIST.size(), files.size());
        Map<String, JsonObject> byName = new LinkedHashMap<>();
        for (int i = 0; i < files.size(); i++) {
            JsonObject file = files.get(i).getAsJsonObject();
            byName.put(file.get("name").getAsString(), file);
        }
        assertEquals("included", byName.get("mcwebview-pins.json").get("status").getAsString());
        assertEquals("missing", byName.get("mcwebview-collections.json").get("status").getAsString());
        assertEquals(0L, byName.get("mcwebview-collections.json").get("bytes").getAsLong());
        assertTrue(byName.get("mcwebview-collections.json").get("sha256").isJsonNull());
        assertEquals("skipped_oversized", byName.get("mcwebview-community.json").get("status").getAsString());
        assertTrue(byName.get("mcwebview-community.json").get("sha256").isJsonNull());
        assertEquals("unreadable", byName.get("mcwebview-portal-pairs.json").get("status").getAsString());
        assertTrue(byName.get("mcwebview-portal-pairs.json").get("sha256").isJsonNull());
        for (String includedName : List.of("mcwebview-pins.json", "mcwebview-tour-progress.json",
            "mcwebview-experiments.json", "mcwebview-lastseen.json", "mcwebview-activity.jsonl")) {
            JsonObject file = byName.get(includedName);
            assertEquals("included", file.get("status").getAsString());
            assertEquals(WorldAtlasBackup.sha256Hex(entries.get(includedName)), file.get("sha256").getAsString());
        }
    }

    @Test void rejectsSymlinkedAllowlistedFileWithoutReadingTarget() throws Exception {
        Path target = tempDir.resolveSibling(tempDir.getFileName() + "-outside-secret.json");
        byte[] secret = "secret-outside-world".getBytes(StandardCharsets.UTF_8);
        Files.write(target, secret);
        Path link = tempDir.resolve("mcwebview-pins.json");
        try {
            Files.createSymbolicLink(link, target);
        } catch (UnsupportedOperationException | IOException | SecurityException ex) {
            Files.deleteIfExists(target);
            return; // Symlinks unavailable in this environment.
        }
        try {
            WorldAtlasBackup.Bundle bundle = WorldAtlasBackup.create(
                tempDir, "2.4.3", Instant.parse("2026-12-29T00:00:00Z").toEpochMilli());
            assertEquals(0, bundle.includedCount());
            assertEquals(7, bundle.missingCount());
            assertEquals(1, bundle.skippedCount());
            Map<String, byte[]> entries = readZip(bundle.zipBytes());
            assertFalse(entries.containsKey("mcwebview-pins.json"));
            JsonObject manifest = JsonParser.parseString(
                new String(entries.get("manifest.json"), StandardCharsets.UTF_8)).getAsJsonObject();
            JsonObject pins = manifest.getAsJsonArray("files").get(0).getAsJsonObject();
            assertEquals("skipped_symlink", pins.get("status").getAsString());
            assertTrue(pins.get("sha256").isJsonNull());
            assertFalse(new String(entries.get("manifest.json"), StandardCharsets.UTF_8)
                .contains("secret-outside-world"));
        } finally {
            Files.deleteIfExists(link);
            Files.deleteIfExists(target);
        }
    }

    @Test void readsExternalExperimentsFileOnlyFromAllowlistedBasename() throws Exception {
        Path world = Files.createDirectories(tempDir.resolve("world"));
        Files.writeString(world.resolve("mcwebview-pins.json"), "{\"pins\":[]}");
        Files.writeString(world.resolve("mcwebview-experiments.json"), "{\"source\":\"world\"}");
        Path configDir = Files.createDirectories(tempDir.resolve("config"));
        String secretToken = "external-admin-token-" + "112233445566";
        String botToken = "external-bot-token-" + "zzz999";
        String webhook = "https://discord.com/api/" + "webhooks/987654321/secret-token";
        Files.writeString(configDir.resolve("mcwebview.json"), "{\"adminToken\":\"" + secretToken
            + "\",\"botToken\":\"" + botToken + "\",\"webhook\":\"" + webhook
            + "\",\"hostPath\":\"" + configDir.toString().replace("\\", "\\\\") + "\"}");
        Path externalExperiments = configDir.resolve("mcwebview-experiments.json");
        Files.writeString(externalExperiments, "{\"enabled\":[\"extendedHistory\"]}");

        long exportedAt = Instant.parse("2026-12-29T02:00:00Z").toEpochMilli();
        WorldAtlasBackup.Bundle bundle = WorldAtlasBackup.create(world, externalExperiments, "2.4.3", exportedAt);

        Map<String, byte[]> entries = readZip(bundle.zipBytes());
        assertTrue(entries.containsKey("manifest.json"));
        assertTrue(entries.containsKey("mcwebview-pins.json"));
        assertEquals("{\"enabled\":[\"extendedHistory\"]}",
            new String(entries.get("mcwebview-experiments.json"), StandardCharsets.UTF_8));
        assertFalse(entries.containsKey("mcwebview.json"));
        assertEquals(2, bundle.includedCount());

        String manifestText = new String(entries.get("manifest.json"), StandardCharsets.UTF_8);
        StringBuilder entryText = new StringBuilder(manifestText);
        for (byte[] bytes : entries.values()) {
            entryText.append(new String(bytes, StandardCharsets.UTF_8));
        }
        String allText = entryText.toString();
        for (String secret : List.of(secretToken, botToken, webhook,
            configDir.toString(), tempDir.toString(), "secret-token")) {
            assertFalse(manifestText.contains(secret), "manifest leaked " + secret);
            assertFalse(allText.contains(secret), "archive leaked " + secret);
        }
        for (String entryName : entries.keySet()) {
            assertFalse(entryName.contains("/"));
            assertFalse(entryName.contains("\\"));
            assertFalse(entryName.contains(":"));
        }
        JsonObject manifest = JsonParser.parseString(manifestText).getAsJsonObject();
        JsonArray files = manifest.getAsJsonArray("files");
        for (int i = 0; i < files.size(); i++) {
            String name = files.get(i).getAsJsonObject().get("name").getAsString();
            assertFalse(name.contains("mcwebview.json"));
            assertNotEquals("mcwebview.json", name);
        }
    }

    @Test void sha256HelperMatchesKnownVector() {
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            WorldAtlasBackup.sha256Hex(new byte[0]));
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            WorldAtlasBackup.sha256Hex("abc".getBytes(StandardCharsets.UTF_8)));
    }

    private static Map<String, byte[]> readZip(byte[] zipBytes) throws IOException {
        Map<String, byte[]> entries = new LinkedHashMap<>();
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(zipBytes))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                assertFalse(entries.containsKey(entry.getName()), "duplicate entry " + entry.getName());
                entries.put(entry.getName(), zip.readAllBytes());
                zip.closeEntry();
            }
        }
        return entries;
    }
}
