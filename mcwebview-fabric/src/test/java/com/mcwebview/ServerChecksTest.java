package com.mcwebview;

import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.*;

class ServerChecksTest {
    @TempDir Path dir;

    @Test void checksAreAuthenticatedOnDemandReadOnlyAndRedacted() throws Exception {
        var pins = new PinStore();
        var snapshotter = new ServerStateSnapshotter();
        var community = new CommunityHub();
        var calls = new AtomicInteger();
        var router = new HttpRouter(new WebViewHttpServer.Dependencies(
            snapshotter, null, pins, new ServerOpsTracker(), null, null, community, null), () -> {
                calls.incrementAndGet();
                return new ManagementDiscovery.Result("disabled");
            });
        var config = new WebViewConfig();
        config.adminToken = "unit-test-access";
        config.discordEventWebhookUrl = "private-destination";
        router.setConfig(config);
        var experiments = Files.writeString(dir.resolve("experiments.json"), "invalid-content");
        var pinFile = Files.writeString(dir.resolve("pins.json"), "{corrupt-pin");
        pins.start(pinFile);
        snapshotter.loadLastSeen(dir.resolve("lastSeen.json"));
        snapshotter.recordLastSeen("private-id", "private-player", "", 0, 0, 0, 1);
        community.start(dir.resolve("community.json"), dir.resolve("progress.json"));
        router.ops().start(config, experiments);
        try {
            String url = "/api/admin/doctor";
            var headers = Map.of("X-Admin-Token", config.adminToken);
            assertEquals(401, router.handle(new HttpRouter.Request("GET", url, "", Map.of(), null)).status());
            assertEquals(405, router.handle(new HttpRouter.Request("POST", url, "", headers, null)).status());
            assertEquals(0, calls.get());
            var response = router.handle(new HttpRouter.Request("GET", url, "url=ignored", headers, null));
            assertEquals(200, response.status());
            assertTrue(response.headers().get("Cache-Control").contains("no-store"));
            assertEquals(1, calls.get());
            var text = new String(response.body(), StandardCharsets.UTF_8);
            var report = JsonParser.parseString(text).getAsJsonObject();
            assertEquals(Runtime.version().feature(), report.get("javaVersion").getAsInt());
            assertEquals("disabled", report.getAsJsonObject("management").get("state").getAsString());
            var files = report.getAsJsonObject("storage");
            assertEquals(Set.of("pins", "collections", "portals", "community", "progress", "experiments", "lastSeen"),
                files.keySet());
            for (var key : Set.of("experiments", "pins")) {
                assertEquals("unreadable", files.getAsJsonObject(key).get("state").getAsString());
                assertFalse(files.getAsJsonObject(key).get("writable").getAsBoolean());
            }
            for (var value : Set.of("private-", "unit-test-access", "corrupt-pin", "invalid-content", dir.getFileName().toString())) {
                assertFalse(text.contains(value));
            }
            assertEquals("{corrupt-pin", Files.readString(pinFile));
            assertEquals("invalid-content", Files.readString(experiments));
        } finally {
            router.ops().close();
            snapshotter.stopLastSeen();
            pins.stop();
            community.stop();
        }
    }

    @Test void backupEndpointRequiresAdminAndReturnsRedactedZip() throws Exception {
        Path world = Files.createDirectories(dir.resolve("world"));
        Path configDir = Files.createDirectories(dir.resolve("config"));
        String adminToken = "unit-test-backup-access";
        String secretToken = "synthetic-admin-token-" + "backup7788";
        String botToken = "synthetic-bot-token-" + "backup99";
        String webhook = "https://discord.com/api/" + "webhooks/424242/secret-webhook-token";
        Files.writeString(configDir.resolve("mcwebview.json"), "{\"adminToken\":\"" + secretToken
            + "\",\"botToken\":\"" + botToken + "\",\"webhook\":\"" + webhook
            + "\",\"hostPath\":\"" + configDir.toString().replace("\\", "\\\\") + "\"}");

        Path pinFile = world.resolve("mcwebview-pins.json");
        Files.writeString(pinFile, "[]");
        Files.writeString(world.resolve("mcwebview-collections.json"), "{\"collections\":[]}");
        Files.writeString(world.resolve("mcwebview-portal-pairs.json"), "{\"pairs\":[]}");
        Files.writeString(world.resolve("mcwebview-community.json"), "{\"events\":[]}");
        Files.writeString(world.resolve("mcwebview-tour-progress.json"), "{\"players\":{}}");
        Files.writeString(world.resolve("mcwebview-lastseen.json"), "{\"players\":{}}");
        Path activityFile = world.resolve("mcwebview-activity.jsonl");
        Files.writeString(activityFile, "");
        Path experimentsFile = configDir.resolve("mcwebview-experiments.json");
        Files.writeString(experimentsFile, "{\"enabled\":[],\"changes\":[],\"revision\":0}");

        var pins = new PinStore();
        var snapshotter = new ServerStateSnapshotter();
        var community = new CommunityHub();
        var activity = new ActivityTracker();
        var router = new HttpRouter(new WebViewHttpServer.Dependencies(
            snapshotter, null, pins, new ServerOpsTracker(), null, null, community, null), () ->
                new ManagementDiscovery.Result("disabled"));
        var config = new WebViewConfig();
        config.adminToken = adminToken;
        config.discordEventWebhookUrl = webhook;
        router.setConfig(config);
        pins.start(pinFile);
        activity.startStorage(activityFile, 60_000);
        router.setActivityTracker(activity);
        router.ops().start(config, experimentsFile);
        try {
            var headers = Map.of("X-Admin-Token", adminToken);
            String backupUrl = "/api/admin/backup";
            assertEquals(401, router.handle(new HttpRouter.Request("GET", backupUrl, "", Map.of(), null)).status());
            assertEquals(405, router.handle(new HttpRouter.Request("POST", backupUrl, "", headers, null)).status());

            var doctorResponse = router.handle(new HttpRouter.Request("GET", "/api/admin/doctor", "", headers, null));
            assertEquals(200, doctorResponse.status());
            var doctorText = new String(doctorResponse.body(), StandardCharsets.UTF_8);
            var doctor = JsonParser.parseString(doctorText).getAsJsonObject();
            var storage = doctor.getAsJsonObject("storage");
            assertTrue(storage.has("activity"), "doctor storage missing activity health");
            assertEquals("ready", storage.getAsJsonObject("activity").get("state").getAsString());

            var response = router.handle(new HttpRouter.Request("GET", backupUrl, "", headers, null));
            assertEquals(200, response.status());
            assertEquals("application/zip", response.headers().get("Content-Type"));
            assertEquals("no-store", response.headers().get("Cache-Control"));
            assertEquals("nosniff", response.headers().get("X-Content-Type-Options"));
            String disposition = response.headers().get("Content-Disposition");
            assertNotNull(disposition);
            assertTrue(disposition.matches("attachment; filename=\"mc-webview-atlas-backup-\\d{8}-\\d{6}Z\\.zip\""),
                "unexpected Content-Disposition: " + disposition);
            assertNotNull(response.body());
            assertTrue(response.body().length > 0);

            Map<String, byte[]> entries = new LinkedHashMap<>();
            try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(response.body()))) {
                ZipEntry entry;
                while ((entry = zip.getNextEntry()) != null) {
                    entries.put(entry.getName(), zip.readAllBytes());
                    zip.closeEntry();
                }
            }
            assertTrue(entries.containsKey("manifest.json"));
            for (String name : List.of("mcwebview-pins.json", "mcwebview-collections.json",
                "mcwebview-portal-pairs.json", "mcwebview-community.json", "mcwebview-tour-progress.json",
                "mcwebview-experiments.json", "mcwebview-lastseen.json", "mcwebview-activity.jsonl")) {
                assertTrue(entries.containsKey(name), "missing backup entry " + name);
            }
            assertFalse(entries.containsKey("mcwebview.json"));
            assertFalse(entries.containsKey("config/mcwebview.json"));
            assertArrayEquals("{\"enabled\":[],\"changes\":[],\"revision\":0}".getBytes(StandardCharsets.UTF_8),
                entries.get("mcwebview-experiments.json"));

            String manifestText = new String(entries.get("manifest.json"), StandardCharsets.UTF_8);
            StringBuilder allText = new StringBuilder(manifestText);
            for (Map.Entry<String, byte[]> entry : entries.entrySet()) {
                allText.append('\n').append(entry.getKey()).append('\n')
                    .append(new String(entry.getValue(), StandardCharsets.UTF_8));
            }
            String text = allText.toString();
            for (String forbidden : List.of(adminToken, secretToken, botToken, webhook,
                configDir.toString(), configDir.toString().replace("\\", "/"), dir.toString(),
                "secret-webhook-token")) {
                assertFalse(manifestText.contains(forbidden), "manifest leaked " + forbidden);
                assertFalse(text.contains(forbidden), "backup leaked " + forbidden);
            }
        } finally {
            router.ops().close();
            activity.stop();
            pins.stop();
            community.stop();
        }
    }

    @Test void oversizedWriteLeavesValidFileIntact() throws Exception {
        Path file = Files.writeString(dir.resolve("tiny.json"), "[]");
        var store = new JsonFileStore("tiny", 5);
        store.readUtf8(file);
        store.markLoaded();
        assertThrows(java.io.IOException.class, () -> store.saveUtf8("[12345]"));
        assertEquals("[]", Files.readString(file));
        assertEquals("write_failed", store.healthJson().get("state").getAsString());
        assertEquals(2, store.healthJson().get("bytes").getAsLong());
    }
}
