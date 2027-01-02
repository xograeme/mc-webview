package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/** Run with gradlew checkEventDeliveryStatus. Exercises delivery status, retries, caps, unknown outcomes, and redaction. */
public final class EventDeliveryStatusCheck {
    private static final List<CommunityHub.PinInfo> PINS = List.of(
        new CommunityHub.PinInfo("park", "Park", "town", "overworld", 1, 64, 1, 12)
    );

    private static void check(boolean condition, String detail) {
        TestFixtures.check(condition, detail);
    }

    private static JsonObject action(CommunityHub hub, String name, String fields) {
        JsonObject body = JsonParser.parseString("{" + fields + "}").getAsJsonObject();
        body.addProperty("action", name);
        return TestFixtures.action(hub, body.toString());
    }

    private static JsonObject findByLabel(JsonObject delivery, String label) {
        for (JsonElement elem : delivery.getAsJsonArray("recent")) {
            JsonObject obj = elem.getAsJsonObject();
            if (label.equals(obj.get("label").getAsString())) {
                return obj;
            }
        }
        return null;
    }

    private static JsonObject findByKind(JsonObject delivery, String kind) {
        for (JsonElement elem : delivery.getAsJsonArray("recent")) {
            JsonObject obj = elem.getAsJsonObject();
            if (kind.equals(obj.get("kind").getAsString())) {
                return obj;
            }
        }
        return null;
    }

    private static JsonObject waitForSettled(DiscordWebhookBridge bridge, String label, long timeoutMs)
        throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            JsonObject entry = findByLabel(bridge.eventDeliveryStatusJson(), label);
            if (entry != null && !"queued".equals(entry.get("status").getAsString())) {
                return entry;
            }
            Thread.sleep(50);
        }
        JsonObject last = findByLabel(bridge.eventDeliveryStatusJson(), label);
        throw new AssertionError("Timed out waiting for delivery '" + label + "' to settle; last=" + last);
    }

    private static JsonObject waitForSettledKind(DiscordWebhookBridge bridge, String kind, String expectedIdNot, long timeoutMs)
        throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            for (JsonElement elem : bridge.eventDeliveryStatusJson().getAsJsonArray("recent")) {
                JsonObject obj = elem.getAsJsonObject();
                if (kind.equals(obj.get("kind").getAsString())
                    && (expectedIdNot == null || !expectedIdNot.equals(obj.get("id").getAsString()))
                    && !"queued".equals(obj.get("status").getAsString())) {
                    return obj;
                }
            }
            Thread.sleep(50);
        }
        throw new AssertionError("Timed out waiting for kind '" + kind + "' to settle");
    }

    private static WebViewConfig webhookConfig(HttpServer server) {
        WebViewConfig cfg = new WebViewConfig();
        cfg.discordWebhookUrl = "http://127.0.0.1:" + server.getAddress().getPort() + "/api/webhooks/test-token";
        cfg.publicUrl = "https://map.example.org/?private=secret#frag";
        return cfg;
    }

    @FunctionalInterface
    private interface Handler {
        void handle(com.sun.net.httpserver.HttpExchange exchange) throws Exception;
    }

    private static void verifyChannelRouting() throws Exception {
        HttpServer[] servers = new HttpServer[3];
        String[] urls = new String[3];
        String[] markers = {"chat-only", "notice-only", "alert-only"};
        var bodies = new java.util.concurrent.ConcurrentHashMap<Integer, String>();
        var received = new CountDownLatch(3);
        var requests = new AtomicInteger();
        var sender = new DiscordWebhookBridge(true, HttpTransport.jdk(), millis -> {});
        try {
            for (int i = 0; i < servers.length; i++) {
                int index = i;
                HttpServer receiver = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
                servers[i] = receiver;
                receiver.createContext("/private-route", exchange -> {
                    try (exchange) {
                        requests.incrementAndGet();
                        bodies.put(index, new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                        exchange.sendResponseHeaders(204, -1);
                        received.countDown();
                    }
                });
                receiver.start();
                urls[i] = "http://127.0.0.1:" + receiver.getAddress().getPort() + "/private-route";
            }
            WebViewConfig config = new WebViewConfig();
            config.discordChatWebhookUrl = urls[0];
            config.discordEventWebhookUrl = urls[1];
            config.discordAlertWebhookUrl = urls[2];
            sender.start(config);
            sender.sendChat("TestPlayer", null, markers[0]);
            check(sender.sendEventNotice(markers[1], () -> true), "Notice was not queued");
            check(sender.sendServerAlert("Alert", markers[2], false, () -> true), "Alert was not queued");
            check(received.await(8, TimeUnit.SECONDS), "Three loopback deliveries did not complete");
            check(requests.get() == 3 && bodies.size() == 3, "Expected one request per receiver");
            for (int i = 0; i < markers.length; i++) {
                check(bodies.get(i).contains(markers[i]), "Incorrect channel destination");
                check(!sender.eventDeliveryStatusJson().toString().contains(markers[i]), "Message in status");
            }
            check(!sender.eventDeliveryStatusJson().toString().contains("private-route"), "Route in status");
        } finally {
            sender.stop();
            for (HttpServer server : servers) if (server != null) server.stop(0);
        }
    }

    public static void main(String[] args) throws Exception {
        verifyChannelRouting();
        AtomicReference<Handler> handlerRef = new AtomicReference<>(exchange -> {
            exchange.getRequestBody().readAllBytes();
            exchange.sendResponseHeaders(204, -1);
        });
        AtomicInteger requestCount = new AtomicInteger();

        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            try (exchange) {
                requestCount.incrementAndGet();
                handlerRef.get().handle(exchange);
            } catch (Exception e) {
                // Ignore client abort when tests interrupt/timeout stalled connections.
            }
        });
        server.start();

        Path dir = TestFixtures.createTempDir("delivery-status-check");
        Path file = dir.resolve("community.json");
        Path progressFile = dir.resolve("mcwebview-tour-progress.json");
        CommunityHub hub = new CommunityHub(CommunityHub.WaypointCatalog.of(List.of(), PINS));
        DiscordWebhookBridge bridge = null;
        try {
            // Test 1: Queue full & saturation (64 slots)
            CountDownLatch t1Entered = new CountDownLatch(1);
            CountDownLatch t1Release = new CountDownLatch(1);
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                t1Entered.countDown();
                t1Release.await(10, TimeUnit.SECONDS);
                exchange.sendResponseHeaders(204, -1);
            });
            bridge = new DiscordWebhookBridge(true);
            bridge.start(webhookConfig(server));
            check(bridge.sendEventNotice("publish", "Blocker", "Event announced · Blocker", () -> true),
                "Blocker enqueue failed");
            check(t1Entered.await(5, TimeUnit.SECONDS), "Worker did not enter loopback handler");
            for (int i = 0; i < 64; i++) {
                check(bridge.sendEventNotice("publish", "Fill " + i, "Event announced · Fill " + i, () -> true),
                    "Queue fill failed at index " + i);
            }
            check(!bridge.sendEventNotice("publish", "Overflow", "Event announced · Overflow", () -> true),
                "65th queued notice should be rejected");
            JsonObject fullStatus = bridge.eventDeliveryStatusJson();
            check(fullStatus.get("queueDepth").getAsInt() == 64, "Expected queueDepth=64, got " + fullStatus);
            check(fullStatus.get("queueCapacity").getAsInt() == 64, "Expected queueCapacity=64");
            check(fullStatus.get("queueFull").getAsBoolean(), "Expected queueFull=true");
            check(fullStatus.get("queueFullDrops").getAsLong() >= 1, "Expected queueFullDrops>=1");
            JsonObject overflow = findByLabel(fullStatus, "Overflow");
            check(overflow != null && "rejected".equals(overflow.get("status").getAsString()),
                "Overflow entry must be rejected: " + overflow);
            check(overflow.get("reason").getAsString().toLowerCase().contains("queue is full"),
                "Overflow reason should mention queue is full: " + overflow);
            bridge.stop();
            t1Release.countDown();

            // Test 2a: 429 with Retry-After: 15 (> 10s cap) -> immediate rejected, NO retry
            bridge = new DiscordWebhookBridge(true);
            requestCount.set(0);
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                byte[] resp = "{\"message\":\"raw-secret-body\"}".getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Retry-After", "15");
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(429, resp.length);
                exchange.getResponseBody().write(resp);
            });
            bridge.start(webhookConfig(server));
            check(bridge.sendEventNotice("publish", "Header Cap", "Event announced · Header Cap", () -> true),
                "Enqueue failed for 429 header test");
            JsonObject rlHeader = waitForSettled(bridge, "Header Cap", 5000);
            check("rejected".equals(rlHeader.get("status").getAsString()), "Expected rejected for 429>10s: " + rlHeader);
            check(rlHeader.get("httpStatus").getAsInt() == 429, "Expected httpStatus 429: " + rlHeader);
            check(rlHeader.get("retryAfterSec").getAsInt() == 15, "Expected retryAfterSec 15: " + rlHeader);
            check(rlHeader.get("attempts").getAsInt() == 1, "Expected 1 attempt: " + rlHeader);
            Thread.sleep(1500);
            check(requestCount.get() == 1, "Expected strictly 1 request for Retry-After: 15, got " + requestCount.get());

            // Test 2b: 429 with JSON retry_after: 12.5 (> 10s cap) -> immediate rejected, NO retry
            requestCount.set(0);
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                byte[] resp = "{\"retry_after\":12.5,\"detail\":\"raw-secret-body\"}".getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(429, resp.length);
                exchange.getResponseBody().write(resp);
            });
            check(bridge.sendEventNotice("publish", "Body Cap", "Event announced · Body Cap", () -> true),
                "Enqueue failed for 429 body test");
            JsonObject rlBody = waitForSettled(bridge, "Body Cap", 5000);
            check("rejected".equals(rlBody.get("status").getAsString()), "Expected rejected for body retry_after>10s: " + rlBody);
            check(rlBody.get("httpStatus").getAsInt() == 429, "Expected httpStatus 429: " + rlBody);
            check(rlBody.get("retryAfterSec").getAsInt() == 13, "Expected retryAfterSec 13: " + rlBody);
            check(rlBody.get("attempts").getAsInt() == 1, "Expected 1 attempt: " + rlBody);
            Thread.sleep(1500);
            check(requestCount.get() == 1, "Expected strictly 1 request for retry_after 12.5, got " + requestCount.get());

            // Test 3a: 503 then 204 -> accepted after 2 attempts
            requestCount.set(0);
            AtomicInteger seq3a = new AtomicInteger();
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                if (seq3a.incrementAndGet() == 1) {
                    byte[] resp = "{\"error\":\"raw-secret-body\"}".getBytes(StandardCharsets.UTF_8);
                    exchange.sendResponseHeaders(503, resp.length);
                    exchange.getResponseBody().write(resp);
                } else {
                    exchange.sendResponseHeaders(204, -1);
                }
            });
            check(bridge.sendEventNotice("publish", "Retry OK", "Event announced · Retry OK", () -> true),
                "Enqueue failed for 503->204 test");
            JsonObject retryOk = waitForSettled(bridge, "Retry OK", 8000);
            check("accepted".equals(retryOk.get("status").getAsString()), "Expected accepted: " + retryOk);
            check(retryOk.get("httpStatus").getAsInt() == 204, "Expected 204: " + retryOk);
            check(retryOk.get("attempts").getAsInt() == 2, "Expected 2 attempts: " + retryOk);
            check(requestCount.get() == 2, "Expected 2 requests for 503->204, got " + requestCount.get());

            // Test 3b: 503 then 503 -> rejected after 2 attempts
            requestCount.set(0);
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                byte[] resp = "{\"error\":\"raw-secret-body\"}".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(503, resp.length);
                exchange.getResponseBody().write(resp);
            });
            check(bridge.sendEventNotice("publish", "Retry Fail", "Event announced · Retry Fail", () -> true),
                "Enqueue failed for 503->503 test");
            JsonObject retryFail = waitForSettled(bridge, "Retry Fail", 8000);
            check("rejected".equals(retryFail.get("status").getAsString()), "Expected rejected: " + retryFail);
            check(retryFail.get("httpStatus").getAsInt() == 503, "Expected 503: " + retryFail);
            check(retryFail.get("attempts").getAsInt() == 2, "Expected 2 attempts: " + retryFail);
            check(requestCount.get() == 2, "Expected 2 requests for 503->503, got " + requestCount.get());
            bridge.stop();

            // Test 4: Timeout -> unknown (never accepted)
            bridge = new DiscordWebhookBridge(true);
            bridge.setRequestTimeoutForTest(Duration.ofMillis(400));
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                Thread.sleep(1500);
                exchange.sendResponseHeaders(204, -1);
            });
            bridge.start(webhookConfig(server));
            check(bridge.sendEventNotice("publish", "Timed Out", "Event announced · Timed Out", () -> true),
                "Enqueue failed for timeout test");
            JsonObject timedOut = waitForSettled(bridge, "Timed Out", 5000);
            check("unknown".equals(timedOut.get("status").getAsString()), "Expected unknown on timeout: " + timedOut);
            check(timedOut.get("reason").getAsString().toLowerCase().contains("timed out"),
                "Expected timeout reason: " + timedOut);
            check(bridge.eventDeliveryStatusJson().getAsJsonObject("counts").get("unknown").getAsInt() >= 1,
                "Expected counts.unknown >= 1");
            bridge.stop();

            // Test 5: stop() while in-flight and queued -> unknown (never accepted)
            CountDownLatch t5Entered = new CountDownLatch(1);
            CountDownLatch t5Release = new CountDownLatch(1);
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                t5Entered.countDown();
                t5Release.await(10, TimeUnit.SECONDS);
                exchange.sendResponseHeaders(204, -1);
            });
            bridge = new DiscordWebhookBridge(true);
            bridge.start(webhookConfig(server));
            check(bridge.sendEventNotice("publish", "In Flight", "Event announced · In Flight", () -> true),
                "Enqueue failed for in-flight stop test");
            check(t5Entered.await(5, TimeUnit.SECONDS), "Worker did not enter handler for stop test");
            check(bridge.sendEventNotice("remind", "Still Queued", "Event starting soon · Still Queued", () -> true),
                "Enqueue failed for queued stop test");
            JsonObject beforeStop = findByLabel(bridge.eventDeliveryStatusJson(), "Still Queued");
            check(beforeStop != null && "queued".equals(beforeStop.get("status").getAsString()),
                "Expected Still Queued to be queued before stop: " + beforeStop);
            bridge.stop();
            t5Release.countDown();
            JsonObject afterStopStatus = bridge.eventDeliveryStatusJson();
            JsonObject inFlightAfter = findByLabel(afterStopStatus, "In Flight");
            JsonObject queuedAfter = findByLabel(afterStopStatus, "Still Queued");
            check(inFlightAfter != null && "unknown".equals(inFlightAfter.get("status").getAsString()),
                "In-flight notice must become unknown on stop: " + inFlightAfter);
            check(queuedAfter != null && "unknown".equals(queuedAfter.get("status").getAsString()),
                "Queued notice must become unknown on stop: " + queuedAfter);
            check(inFlightAfter.get("reason").getAsString().contains("Server stopped before delivery completed"),
                "Unexpected stop reason: " + inFlightAfter);
            check(afterStopStatus.getAsJsonObject("counts").get("queued").getAsInt() == 0,
                "Expected 0 queued after stop: " + afterStopStatus);
            check(afterStopStatus.getAsJsonObject("counts").get("unknown").getAsInt() >= 2,
                "Expected >= 2 unknown after stop: " + afterStopStatus);

            // Test 6: Cancel / reschedule / opt-out during retry wait -> suppressed, no stale retry
            Files.writeString(file, "{\"enabled\":true,\"events\":[]}");
            bridge = new DiscordWebhookBridge(true);
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                exchange.sendResponseHeaders(204, -1);
            });
            bridge.start(webhookConfig(server));
            hub.start(file, progressFile);
            hub.startNotifications(bridge);
            String allOn = "\"announcements\":true,\"reminders\":true,\"cancellations\":true";
            action(hub, "setNotifications", allOn);

            long now = System.currentTimeMillis();
            long soon = now + TimeUnit.MINUTES.toMillis(10);

            // 6a: Cancel during 503 retry wait
            String title6a = "Cancel Race";
            String ev6a = "\"title\":\"" + title6a + "\",\"targetType\":\"area\",\"areaPinId\":\"park\",\"startsAt\":";
            String id6a = action(hub, "saveEvent", ev6a + soon).getAsJsonArray("events").get(0).getAsJsonObject().get("id").getAsString();
            action(hub, "publishEvent", "\"id\":\"" + id6a + "\"");
            waitForSettled(bridge, title6a, 5000);

            CountDownLatch retryWait6a = new CountDownLatch(1);
            AtomicInteger remindReqs6a = new AtomicInteger();
            handlerRef.set(exchange -> {
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                if (body.contains("Event starting soon")) {
                    remindReqs6a.incrementAndGet();
                    exchange.sendResponseHeaders(503, -1);
                    retryWait6a.countDown();
                } else {
                    exchange.sendResponseHeaders(204, -1);
                }
            });
            hub.checkReminders(now);
            check(retryWait6a.await(5, TimeUnit.SECONDS), "Reminder 503 did not fire for 6a");
            action(hub, "cancelEvent", "\"id\":\"" + id6a + "\"");
            Thread.sleep(1800);
            check(remindReqs6a.get() == 1, "Cancelled event reminder must not retry, got " + remindReqs6a.get());
            JsonObject sup6a = findByKind(bridge.eventDeliveryStatusJson(), "remind");
            check(sup6a != null && "suppressed".equals(sup6a.get("status").getAsString()),
                "Expected suppressed reminder after cancel: " + sup6a);
            check(sup6a.get("attempts").getAsInt() == 1, "Expected 1 attempt on suppressed reminder: " + sup6a);

            // 6b: Reschedule during 503 retry wait
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                exchange.sendResponseHeaders(204, -1);
            });
            String prevRemindId = sup6a.get("id").getAsString();
            String title6b = "Reschedule Race";
            String ev6b = "\"title\":\"" + title6b + "\",\"targetType\":\"area\",\"areaPinId\":\"park\",\"startsAt\":";
            JsonArray eventsAfter6b = action(hub, "saveEvent", ev6b + soon).getAsJsonArray("events");
            String id6b = findEventId(eventsAfter6b, title6b);
            action(hub, "publishEvent", "\"id\":\"" + id6b + "\"");
            waitForSettled(bridge, title6b, 5000);

            CountDownLatch retryWait6b = new CountDownLatch(1);
            AtomicInteger remindReqs6b = new AtomicInteger();
            handlerRef.set(exchange -> {
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                if (body.contains("Event starting soon")) {
                    remindReqs6b.incrementAndGet();
                    exchange.sendResponseHeaders(503, -1);
                    retryWait6b.countDown();
                } else {
                    exchange.sendResponseHeaders(204, -1);
                }
            });
            hub.checkReminders(now);
            check(retryWait6b.await(5, TimeUnit.SECONDS), "Reminder 503 did not fire for 6b");
            action(hub, "saveEvent", "\"id\":\"" + id6b + "\"," + ev6b + (soon + TimeUnit.MINUTES.toMillis(30)));
            Thread.sleep(1800);
            check(remindReqs6b.get() == 1, "Rescheduled event reminder must not retry, got " + remindReqs6b.get());
            JsonObject sup6b = waitForSettledKind(bridge, "remind", prevRemindId, 5000);
            check("suppressed".equals(sup6b.get("status").getAsString()),
                "Expected suppressed reminder after reschedule: " + sup6b);

            // 6c: Opt-out reminders during 503 retry wait
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                exchange.sendResponseHeaders(204, -1);
            });
            prevRemindId = sup6b.get("id").getAsString();
            String title6c = "OptOut Race";
            String ev6c = "\"title\":\"" + title6c + "\",\"targetType\":\"area\",\"areaPinId\":\"park\",\"startsAt\":";
            JsonArray eventsAfter6c = action(hub, "saveEvent", ev6c + soon).getAsJsonArray("events");
            String id6c = findEventId(eventsAfter6c, title6c);
            action(hub, "publishEvent", "\"id\":\"" + id6c + "\"");
            waitForSettled(bridge, title6c, 5000);

            CountDownLatch retryWait6c = new CountDownLatch(1);
            AtomicInteger remindReqs6c = new AtomicInteger();
            handlerRef.set(exchange -> {
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                if (body.contains("Event starting soon")) {
                    remindReqs6c.incrementAndGet();
                    exchange.sendResponseHeaders(503, -1);
                    retryWait6c.countDown();
                } else {
                    exchange.sendResponseHeaders(204, -1);
                }
            });
            hub.checkReminders(now);
            check(retryWait6c.await(5, TimeUnit.SECONDS), "Reminder 503 did not fire for 6c");
            action(hub, "setNotifications", "\"announcements\":true,\"reminders\":false,\"cancellations\":true");
            Thread.sleep(1800);
            check(remindReqs6c.get() == 1, "Opted-out reminder must not retry, got " + remindReqs6c.get());
            JsonObject sup6c = waitForSettledKind(bridge, "remind", prevRemindId, 5000);
            check("suppressed".equals(sup6c.get("status").getAsString()),
                "Expected suppressed reminder after opt-out: " + sup6c);

            // A rejected notice may be retried once while the exact event is still eligible.
            action(hub, "setNotifications", "\"announcements\":true,\"reminders\":false,\"cancellations\":false");
            for (boolean cancel : new boolean[]{false, true}) {
                String title = cancel ? "Cancelled retry" : "Manual retry";
                String fields = "\"title\":\"" + title + "\",\"targetType\":\"area\",\"areaPinId\":\"park\",\"startsAt\":"
                    + (soon + 7200000L);
                var drafts = action(hub, "saveEvent", fields).getAsJsonArray("events");
                String eventId = null;
                for (var element : drafts) {
                    var draft = element.getAsJsonObject();
                    if (draft.get("title").getAsString().equals(title)) eventId = draft.get("id").getAsString();
                }
                check(eventId != null, "Expected a new draft");
                var sends = new java.util.concurrent.atomic.AtomicInteger();
                handlerRef.set(exchange -> {
                    exchange.getRequestBody().readAllBytes();
                    exchange.sendResponseHeaders(sends.incrementAndGet() == 1 ? 400 : 204, -1);
                });
                String target = "\"id\":\"" + eventId + "\"";
                action(hub, "publishEvent", target);
                var failure = waitForSettled(bridge, title, 6000);
                check("rejected".equals(failure.get("status").getAsString()), "Expected a rejected notice");
                String failedId = failure.get("id").getAsString();
                String retry = "\"deliveryId\":\"" + failedId + "\"";
                if (cancel) {
                    action(hub, "cancelEvent", target);
                } else {
                    action(hub, "resendEventNotice", retry);
                    var success = waitForSettled(bridge, title, 6000);
                    check(!failedId.equals(success.get("id").getAsString()), "Expected a new attempt");
                    check("accepted".equals(success.get("status").getAsString()), "Expected successful manual resend");
                }
                try {
                    action(hub, "resendEventNotice", retry);
                    throw new AssertionError("Duplicate or cancelled resend accepted");
                } catch (IllegalArgumentException expected) {
                    check(sends.get() == (cancel ? 1 : 2), "Unexpected dispatch count for " + title + ": " + sends.get());
                }
            }

            // Test 7: Redaction & zero-leak check
            handlerRef.set(exchange -> {
                exchange.getRequestBody().readAllBytes();
                exchange.sendResponseHeaders(204, -1);
            });
            String rawLabel = "Bad\nTitle\thttps://secret.example/token " + "X".repeat(100);
            check(bridge.sendEventNotice("publish", rawLabel, "Event announced · Secret body text", () -> true),
                "Enqueue failed for redaction test");
            String expectedPrefix = "Bad Title X";
            JsonObject redactedEntry = null;
            long deadline = System.currentTimeMillis() + 5000;
            while (System.currentTimeMillis() < deadline) {
                for (JsonElement elem : bridge.eventDeliveryStatusJson().getAsJsonArray("recent")) {
                    JsonObject obj = elem.getAsJsonObject();
                    if (obj.get("label").getAsString().startsWith(expectedPrefix)
                        && !"queued".equals(obj.get("status").getAsString())) {
                        redactedEntry = obj;
                        break;
                    }
                }
                if (redactedEntry != null) break;
                Thread.sleep(50);
            }
            check(redactedEntry != null, "Redacted entry did not settle");
            String cleanedLabel = redactedEntry.get("label").getAsString();
            check(cleanedLabel.length() <= 80, "Label exceeded 80 chars: " + cleanedLabel.length());
            check(!cleanedLabel.contains("https://") && !cleanedLabel.contains("\n") && !cleanedLabel.contains("\t"),
                "Label not sanitized: " + cleanedLabel);

            JsonObject admin = hub.adminJson();
            JsonObject notifications = admin.getAsJsonObject("notifications");
            JsonObject delivery = notifications.getAsJsonObject("delivery");
            check(delivery != null, "Missing notifications.delivery in adminJson");
            String deliveryStr = delivery.toString();
            String bridgeStr = bridge.eventDeliveryStatusJson().toString();
            for (String forbidden : List.of(
                "Event starting soon", "Event announced", "Event cancelled", "Event rescheduled",
                "Secret body text", "https://", "http://", "127.0.0.1", "webhooks",
                "test-token", "secret.example", "raw-secret-body"
            )) {
                check(!deliveryStr.contains(forbidden), "admin delivery leaked '" + forbidden + "'");
                check(!bridgeStr.contains(forbidden), "bridge delivery leaked '" + forbidden + "'");
            }
            String adminStr = admin.toString();
            for (String forbidden : List.of("127.0.0.1", "webhooks", "test-token", "raw-secret-body")) {
                check(!adminStr.contains(forbidden), "adminJson leaked '" + forbidden + "'");
            }

            JsonObject pub = hub.publicJson(System.currentTimeMillis());
            check(!pub.has("notifications"), "publicJson leaked notifications");
            check(!pub.has("delivery"), "publicJson leaked delivery");
            String pubStr = pub.toString();
            check(!pubStr.contains("queueDepth") && !pubStr.contains("retryAfterSec") && !pubStr.contains("delivery"),
                "publicJson leaked delivery fields");

            System.out.println("Event delivery status checks passed");
        } finally {
            hub.stop();
            if (bridge != null) bridge.stop();
            server.stop(0);
            TestFixtures.deleteTree(dir);
        }
    }

    private static String findEventId(JsonArray events, String title) {
        for (JsonElement elem : events) {
            JsonObject obj = elem.getAsJsonObject();
            if (title.equals(obj.get("title").getAsString())) {
                return obj.get("id").getAsString();
            }
        }
        throw new AssertionError("Event not found: " + title);
    }
}
