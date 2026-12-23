package com.mcwebview;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/** Run with gradlew checkEventNotifications. Production URL validation stays enabled outside this fixture. */
public final class EventNotificationsCheck {
    private static final List<CommunityHub.PinInfo> pins = List.of(
        new CommunityHub.PinInfo("park", "Park", "town", "overworld", 1, 64, 1, 12));
    private static final CommunityHub hub = new CommunityHub(
        CommunityHub.WaypointCatalog.of(List.of(), pins));
    private static final LinkedBlockingQueue<JsonObject> requests = new LinkedBlockingQueue<>();

    private static JsonObject action(String name, String fields) {
        JsonObject body = JsonParser.parseString("{" + fields + "}").getAsJsonObject();
        body.addProperty("action", name);
        return hub.handleAction(body);
    }

    private static void check(boolean condition, String detail) {
        if (!condition) throw new AssertionError(detail);
    }

    private static String receive(String prefix) throws InterruptedException {
        JsonObject payload = requests.poll(15, TimeUnit.SECONDS);
        check(payload != null, "No delivery for " + prefix);
        check(payload.getAsJsonObject("allowed_mentions").getAsJsonArray("parse").isEmpty(), "Mentions enabled");
        String content = payload.get("content").getAsString();
        check(content.startsWith(prefix), "Expected " + prefix + ", got " + content);
        return content;
    }

    public static void main(String[] args) throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var status = new AtomicInteger(204);
        server.createContext("/", exchange -> {
            try (exchange) {
                var body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                int response = status.getAndSet(204);
                exchange.getResponseHeaders().set("Retry-After", "0.8");
                requests.add(JsonParser.parseString(body).getAsJsonObject());
                exchange.sendResponseHeaders(response, -1);
            }
        });
        server.start();
        var dir = Files.createTempDirectory("event-check");
        var file = dir.resolve("community.json");
        var progressFile = dir.resolve("mcwebview-tour-progress.json");
        var bridge = new DiscordWebhookBridge(true);
        try {
            var cfg = new WebViewConfig();
            cfg.discordWebhookUrl = "http://127.0.0.1:" + server.getAddress().getPort() + "/";
            cfg.publicUrl = "https://map.example.org/?private=test#anchor";
            check(!DiscordWebhookBridge.isValidWebhookUrl(cfg.discordWebhookUrl), "Production accepted loopback");
            bridge.start(cfg);
            Files.writeString(file, "{\"enabled\":true,\"events\":[]}");
            hub.start(file, progressFile);
            hub.startNotifications(bridge);
            var defaults = hub.adminJson().getAsJsonObject("notifications");
            for (String key : List.of("announcements", "reminders", "cancellations")) {
                check(!defaults.get(key).getAsBoolean(), "Unexpected default " + key);
            }
            check(!hub.publicJson(System.currentTimeMillis()).has("notifications"), "Public settings");
            action("testNotifications", "");
            check(receive("[Test]").equals(defaults.get("preview").getAsString()), "Preview mismatch");
            String settings = "\"announcements\":true,\"reminders\":true,\"cancellations\":true";
            action("setNotifications", settings);
            long start = System.currentTimeMillis() + 3_600_000;
            String event = "\"title\":\"Park @everyone\",\"targetType\":\"area\",\"areaPinId\":\"park\",\"startsAt\":";
            var draft = action("saveEvent", event + start);
            String id = draft.getAsJsonArray("events").get(0).getAsJsonObject().get("id").getAsString();
            String key = "\"id\":\"" + id + "\"";
            status.set(503);
            action("publishEvent", key);
            action("publishEvent", key);
            String published = receive("Event announced");
            check(published.endsWith("https://map.example.org?event=" + id), "Unsafe URL");
            check(receive("Event announced").equals(published), "Retry mismatch");
            hub.checkReminders(start - 900_001);
            action("saveEvent", key + "," + event + (start + 60000));
            receive("Event rescheduled");
            status.set(429);
            hub.checkReminders(start - 840_000);
            hub.checkReminders(start - 839_000);
            String reminder = receive("Event starting soon");
            check(receive("Event starting soon").equals(reminder), "Rate limit retry mismatch");
            hub.stop();
            hub.start(file, progressFile);
            hub.startNotifications(bridge);
            hub.checkReminders(start);
            action("setNotifications", settings.replace("announcements\":true", "announcements\":false"));
            action("saveEvent", key + "," + event + (start + 120000));
            status.set(429);
            hub.checkReminders(start);
            receive("Event starting soon");
            action("cancelEvent", key);
            action("cancelEvent", key);
            hub.checkReminders(start);
            receive("Event cancelled");
            check(requests.poll(2, TimeUnit.SECONDS) == null, "Duplicate delivery");
            // Exercise the real scheduler on a short-notice event with only reminders enabled.
            action("setNotifications", "\"announcements\":false,\"reminders\":true,\"cancellations\":false");
            action("saveEvent", key + "," + event + (System.currentTimeMillis() + 120000));
            action("publishEvent", key);
            receive("Event starting soon");
            action("cancelEvent", key);
            check(requests.poll(2, TimeUnit.SECONDS) == null, "Opted-out cancellation delivered");
            System.out.println("Event notification checks passed");
        } finally {
            hub.stop();
            bridge.stop();
            server.stop(0);
            Files.deleteIfExists(file);
            Files.deleteIfExists(progressFile);
            Files.deleteIfExists(dir);
        }
    }
}
