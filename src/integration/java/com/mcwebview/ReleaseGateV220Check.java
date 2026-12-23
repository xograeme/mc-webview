package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/**
 * End-to-end v2.2.0 Release Gate rehearsal on an upgraded v2.1.0 world:
 * 1) Load v2.1.0 files with a completed 3-stop hunt and publish its consented named recap.
 * 2) Duplicate to Edition 2 draft, publish, export .ics, reschedule into the reminder window, re-export .ics.
 * 3) Enroll a player on Edition 2 and cancel during a pending reminder retry; confirm suppression & Edition 1 invariance.
 * 4) Delete Edition 2, take a stopped-server backup, preview & clear only Edition 2 leftover progress, then restore backup.
 */
public final class ReleaseGateV220Check {
    private static final String ADMIN_TOKEN = "release-gate-admin-token";
    private static final String ED1_ID = "ed1-lantern-hunt";
    private static final String ED1_TITLE = "Lantern Hunt";
    private static final String ED2_TITLE = "Lantern Hunt \u2014 Edition 2";
    private static final String SECRET_CLUE_1 = "SECRET_CLUE_LANTERN_ONE";
    private static final String SECRET_CLUE_2 = "SECRET_CLUE_LANTERN_TWO";
    private static final String SECRET_CLUE_3 = "SECRET_CLUE_LANTERN_THREE";
    private static final DateTimeFormatter ICS_UTC =
        DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC);

    private static final List<CommunityHub.PinInfo> PINS = List.of(
        new CommunityHub.PinInfo("stop-1", "Start Gate", "poi", "minecraft:overworld", 0, 64, 0, 16),
        new CommunityHub.PinInfo("stop-2", "Clock Tower", "poi", "minecraft:overworld", 50, 72, 20, 16),
        new CommunityHub.PinInfo("stop-3", "Harbor", "poi", "minecraft:overworld", 100, 64, -30, 16)
    );

    @FunctionalInterface
    private interface WebhookHandler {
        void handle(HttpExchange exchange, String body) throws Exception;
    }

    private static void check(boolean ok, String detail) {
        if (!ok) {
            throw new AssertionError(detail);
        }
    }

    private static JsonObject action(CommunityHub hub, String json) {
        return hub.handleAction(JsonParser.parseString(json).getAsJsonObject());
    }

    private static JsonObject adminEvent(CommunityHub hub, String id) {
        for (JsonElement entry : hub.adminJson().getAsJsonArray("events")) {
            JsonObject ev = entry.getAsJsonObject();
            if (id.equals(ev.get("id").getAsString())) {
                return ev;
            }
        }
        return null;
    }

    private static JsonObject publicEvent(CommunityHub hub, String id, long now) {
        for (JsonElement entry : hub.publicJson(now).getAsJsonArray("events")) {
            JsonObject ev = entry.getAsJsonObject();
            if (id.equals(ev.get("id").getAsString())) {
                return ev;
            }
        }
        return null;
    }

    private static Set<String> allEventIds(CommunityHub hub) {
        Set<String> ids = new HashSet<>();
        for (JsonElement entry : hub.adminJson().getAsJsonArray("events")) {
            ids.add(entry.getAsJsonObject().get("id").getAsString());
        }
        return ids;
    }

    private static String newestEventId(CommunityHub hub, Set<String> before) {
        for (JsonElement entry : hub.adminJson().getAsJsonArray("events")) {
            String id = entry.getAsJsonObject().get("id").getAsString();
            if (!before.contains(id)) {
                return id;
            }
        }
        throw new AssertionError("No new event created");
    }

    private static Set<String> readRemindedIds(Path communityFile) throws IOException {
        JsonObject root = JsonParser.parseString(Files.readString(communityFile)).getAsJsonObject();
        Set<String> result = new HashSet<>();
        JsonObject notifications = root.getAsJsonObject("notifications");
        if (notifications != null && notifications.has("reminded")) {
            for (JsonElement el : notifications.getAsJsonArray("reminded")) {
                result.add(el.getAsString());
            }
        }
        return result;
    }

    private static String receiveNotice(LinkedBlockingQueue<JsonObject> queue, String prefix) throws InterruptedException {
        JsonObject payload = queue.poll(15, TimeUnit.SECONDS);
        check(payload != null, "Expected webhook notice starting with: " + prefix);
        String content = payload.get("content").getAsString();
        check(content.startsWith(prefix), "Expected webhook prefix '" + prefix + "', got: " + content);
        return content;
    }

    private static void expectNoWebhook(LinkedBlockingQueue<JsonObject> queue, String context) throws InterruptedException {
        JsonObject unexpected = queue.poll(1200, TimeUnit.MILLISECONDS);
        check(unexpected == null, "Unexpected webhook during " + context + ": " + unexpected);
    }

    private static JsonObject waitForSettledDelivery(CommunityHub hub, String kind, String label, long timeoutMs)
        throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            JsonObject delivery = hub.adminJson().getAsJsonObject("notifications").getAsJsonObject("delivery");
            for (JsonElement el : delivery.getAsJsonArray("recent")) {
                JsonObject entry = el.getAsJsonObject();
                if (kind.equals(entry.get("kind").getAsString())
                    && (label == null || label.equals(entry.get("label").getAsString()))
                    && !"queued".equals(entry.get("status").getAsString())) {
                    return entry;
                }
            }
            Thread.sleep(50);
        }
        throw new AssertionError("Timed out waiting for delivery kind=" + kind + " label=" + label + " to settle");
    }

    private static String header(HttpRouter.Response res, String name) {
        for (Map.Entry<String, String> entry : res.headers().entrySet()) {
            if (entry.getKey() != null && entry.getKey().equalsIgnoreCase(name)) {
                return entry.getValue();
            }
        }
        return null;
    }

    private static Map<String, String> parseVEvent(String ics, String label) {
        check(ics.endsWith("\r\n"), label + ": ICS must end with CRLF");
        String unfolded = ics.replace("\r\n ", "");
        String[] lines = unfolded.split("\r\n");
        check(lines.length > 0 && "BEGIN:VCALENDAR".equals(lines[0]), label + ": missing BEGIN:VCALENDAR");
        check("END:VCALENDAR".equals(lines[lines.length - 1]), label + ": missing END:VCALENDAR");

        boolean inEvent = false;
        Map<String, String> props = new LinkedHashMap<>();
        for (String line : lines) {
            if ("BEGIN:VEVENT".equals(line)) {
                inEvent = true;
                continue;
            }
            if ("END:VEVENT".equals(line)) {
                inEvent = false;
                continue;
            }
            if (!inEvent) {
                continue;
            }
            int colon = line.indexOf(':');
            check(colon > 0, label + ": malformed VEVENT line: " + line);
            props.put(line.substring(0, colon), line.substring(colon + 1));
        }
        return props;
    }

    private static String unescapeIcsText(String value) {
        StringBuilder out = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            if (ch == '\\' && i + 1 < value.length()) {
                char next = value.charAt(++i);
                switch (next) {
                    case 'n', 'N' -> out.append('\n');
                    case '\\' -> out.append('\\');
                    case ';' -> out.append(';');
                    case ',' -> out.append(',');
                    default -> out.append(next);
                }
            } else {
                out.append(ch);
            }
        }
        return out.toString();
    }

    private static HttpRouter.Response getEventIcs(HttpRouter router, String eventId) {
        String query = "id=" + URLEncoder.encode(eventId, StandardCharsets.UTF_8);
        return router.handle(new HttpRouter.Request(
            "GET",
            "/api/community/event.ics",
            query,
            Map.of("Host", "map.example.org"),
            new byte[0]
        ));
    }

    private static JsonObject measureStorage(CommunityHub hub, Path communityFile, Path progressFile) throws IOException {
        JsonObject health = hub.adminJson().getAsJsonObject("storageHealth");
        long communityBytes = Files.exists(communityFile) ? Files.size(communityFile) : 0L;
        long progressBytes = Files.exists(progressFile) ? Files.size(progressFile) : 0L;
        JsonObject m = new JsonObject();
        m.addProperty("communityBytes", communityBytes);
        m.addProperty("progressBytes", progressBytes);
        m.addProperty("totalBytes", communityBytes + progressBytes);
        m.addProperty("eventCount", health.get("eventCount").getAsInt());
        m.addProperty("orphanedGroups", health.get("orphanedGroups").getAsInt());
        return m;
    }

    private static void verifyEd1Intact(
        CommunityHub hub,
        long now,
        JsonObject baselinePublic,
        JsonObject baselineProgress
    ) {
        JsonObject currentPublic = publicEvent(hub, ED1_ID, now);
        check(currentPublic != null, "Edition 1 missing from public payload");
        check(currentPublic.equals(baselinePublic),
            "Edition 1 public payload mutated!\n  baseline=" + baselinePublic + "\n  current=" + currentPublic);

        JsonObject recap = currentPublic.getAsJsonObject("recap");
        check(recap != null, "Edition 1 recap missing");
        check(recap.get("attendance").getAsInt() == 2, "Edition 1 attendance must remain 2");
        check(recap.get("completed").getAsInt() == 2, "Edition 1 completed must remain 2");
        JsonArray results = recap.getAsJsonArray("results");
        check(results != null && results.size() == 1, "Edition 1 recap results must contain only Alpha");
        check("Alpha".equals(results.get(0).getAsJsonObject().get("name").getAsString())
            && results.get(0).getAsJsonObject().get("completed").getAsBoolean(),
            "Edition 1 consenting winner Alpha changed: " + results);
        check(!currentPublic.toString().contains("Beta") && !currentPublic.toString().contains("uuid-beta"),
            "Edition 1 unconsented player Beta leaked into public payload");

        JsonObject currentProgress = hub.adminTourProgressJson(ED1_ID);
        check(currentProgress != null, "Edition 1 tour progress missing");
        check(currentProgress.equals(baselineProgress),
            "Edition 1 tour progress mutated!\n  baseline=" + baselineProgress + "\n  current=" + currentProgress);
        check(currentProgress.get("enrolledCount").getAsInt() == 2, "Edition 1 enrolledCount must remain 2");
        check(currentProgress.get("completedCount").getAsInt() == 2, "Edition 1 completedCount must remain 2");
    }

    private static void deleteTree(Path path) throws IOException {
        if (!Files.exists(path)) {
            return;
        }
        try (var stream = Files.walk(path)) {
            for (Path entry : stream.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(entry);
            }
        }
    }

    private static WebViewConfig createConfig(HttpServer server) {
        WebViewConfig cfg = new WebViewConfig();
        cfg.discordWebhookUrl = "http://127.0.0.1:" + server.getAddress().getPort() + "/api/webhooks/release-gate-token";
        cfg.publicUrl = "https://map.example.org";
        cfg.allowCors = true;
        cfg.enableWebPinEditing = true;
        cfg.adminToken = ADMIN_TOKEN;
        return cfg;
    }

    private static void verifyReadyHealth(CommunityHub hub, int expectedEvents, int expectedOrphans, String stage) {
        JsonObject health = hub.adminJson().getAsJsonObject("storageHealth");
        JsonObject communityHealth = health.getAsJsonObject("community");
        JsonObject progressHealth = health.getAsJsonObject("progress");
        check("ready".equals(communityHealth.get("state").getAsString()) && communityHealth.get("writable").getAsBoolean(),
            stage + ": expected community storage ready & writable, got " + communityHealth);
        check("ready".equals(progressHealth.get("state").getAsString()) && progressHealth.get("writable").getAsBoolean(),
            stage + ": expected progress storage ready & writable, got " + progressHealth);
        check(health.get("eventCount").getAsInt() == expectedEvents,
            stage + ": expected eventCount=" + expectedEvents + ", got " + health.get("eventCount"));
        check(health.get("orphanedGroups").getAsInt() == expectedOrphans,
            stage + ": expected orphanedGroups=" + expectedOrphans + ", got " + health.get("orphanedGroups"));
    }

    public static void main(String[] args) throws Exception {
        LinkedBlockingQueue<JsonObject> webhookRequests = new LinkedBlockingQueue<>();
        AtomicReference<WebhookHandler> handlerRef = new AtomicReference<>((exchange, body) -> {
            webhookRequests.add(JsonParser.parseString(body).getAsJsonObject());
            exchange.sendResponseHeaders(204, -1);
        });

        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            try (exchange) {
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                handlerRef.get().handle(exchange, body);
            } catch (Exception e) {
                // Ignore client abort when shutting down server or interrupting retries.
            }
        });
        server.start();

        Path dir = Files.createTempDirectory("release-gate-v220");
        Path communityFile = dir.resolve("mcwebview-community.json");
        Path progressFile = dir.resolve("mcwebview-tour-progress.json");
        Path backupDir = dir.resolve("backup");
        Path backupCommunity = backupDir.resolve("mcwebview-community.json");
        Path backupProgress = backupDir.resolve("mcwebview-tour-progress.json");

        CommunityHub.WaypointCatalog catalog = CommunityHub.WaypointCatalog.of(List.of(), PINS);
        CommunityHub hub = new CommunityHub(catalog);
        PlayerAccessManager access = new PlayerAccessManager(null);
        DiscordWebhookBridge bridge = new DiscordWebhookBridge(true);
        HttpRouter router = new HttpRouter(new WebViewHttpServer.Dependencies(
            null, null, null, null, bridge, null, hub, access
        ));

        JsonObject measured = new JsonObject();
        try {
            WebViewConfig cfg = createConfig(server);
            router.setConfig(cfg);

            // =========================================================================
            // Stage 1 — Upgraded v2.1.0 world load & Edition 1 completion
            // =========================================================================
            long now = System.currentTimeMillis();
            long pastStart = now - 7_200_000L;
            long pastEnd = now - 3_600_000L;

            // Pure v2.1.0 community JSON (no v2.1.1+ recapPublished/recapNamesEnabled fields).
            String v210Community = """
                {
                  "enabled": true,
                  "holidayMode": false,
                  "announcements": [],
                  "featuredCollectionIds": [],
                  "notifications": {
                    "announcements": true,
                    "reminders": true,
                    "cancellations": true,
                    "reminded": []
                  },
                  "events": [
                    {
                      "id": "%s",
                      "title": "%s",
                      "description": "Follow the lantern clues across three stops.",
                      "startsAt": %d,
                      "endsAt": %d,
                      "targetType": "route",
                      "areaPinId": "",
                      "routePinIds": ["stop-1", "stop-2", "stop-3"],
                      "huntMode": true,
                      "sequentialClues": true,
                      "clues": ["%s", "%s", "%s"],
                      "publishedAt": %d,
                      "cancelledAt": 0,
                      "updatedAt": %d
                    }
                  ]
                }
                """.formatted(
                ED1_ID, ED1_TITLE, pastStart, pastEnd,
                SECRET_CLUE_1, SECRET_CLUE_2, SECRET_CLUE_3,
                pastStart - 60_000L, pastStart - 60_000L
            );

            String v210Progress = """
                {
                  "events": {
                    "%s": {
                      "uuid-alpha": {
                        "playerUuid": "uuid-alpha",
                        "playerName": "Alpha",
                        "enrolledAt": %d,
                        "completedAt": %d,
                        "recapConsent": true,
                        "checkIns": {
                          "stop-1": %d,
                          "stop-2": %d,
                          "stop-3": %d
                        }
                      },
                      "uuid-beta": {
                        "playerUuid": "uuid-beta",
                        "playerName": "Beta",
                        "enrolledAt": %d,
                        "completedAt": %d,
                        "recapConsent": false,
                        "checkIns": {
                          "stop-1": %d,
                          "stop-2": %d,
                          "stop-3": %d
                        }
                      }
                    }
                  }
                }
                """.formatted(
                ED1_ID,
                pastStart + 1_000L, pastStart + 900_000L,
                pastStart + 300_000L, pastStart + 600_000L, pastStart + 900_000L,
                pastStart + 2_000L, pastStart + 1_000_000L,
                pastStart + 350_000L, pastStart + 650_000L, pastStart + 1_000_000L
            );

            Files.writeString(communityFile, v210Community, StandardCharsets.UTF_8);
            Files.writeString(progressFile, v210Progress, StandardCharsets.UTF_8);

            JsonObject stage1Loaded = new JsonObject();
            stage1Loaded.addProperty("communityBytes", Files.size(communityFile));
            stage1Loaded.addProperty("progressBytes", Files.size(progressFile));
            stage1Loaded.addProperty("totalBytes", Files.size(communityFile) + Files.size(progressFile));
            stage1Loaded.addProperty("eventCount", 1);
            stage1Loaded.addProperty("orphanedGroups", 0);
            measured.add("stage1_v210Initial", stage1Loaded);

            bridge.start(cfg);
            hub.start(communityFile, progressFile);
            hub.startNotifications(bridge);

            verifyReadyHealth(hub, 1, 0, "Stage 1 load");

            // Publish Edition 1 recap with names enabled.
            action(hub, "{\"action\":\"setRecap\",\"id\":\"" + ED1_ID
                + "\",\"recapPublished\":true,\"recapNamesEnabled\":true}");

            JsonObject ed1PublicBaseline = publicEvent(hub, ED1_ID, now).deepCopy();
            JsonObject ed1ProgressBaseline = hub.adminTourProgressJson(ED1_ID).deepCopy();
            verifyEd1Intact(hub, now, ed1PublicBaseline, ed1ProgressBaseline);
            measured.add("stage1_afterEd1Recap", measureStorage(hub, communityFile, progressFile));

            // =========================================================================
            // Stage 2 — Duplicate Edition 1 -> Edition 2 draft, publish, export .ics, reschedule
            // =========================================================================
            long ed2InitialStart = now + 7_200_000L; // 2 hours ahead
            long ed2InitialEnd = ed2InitialStart + 3_600_000L;
            Set<String> beforeDup = allEventIds(hub);
            action(hub, """
                {"action":"duplicateEvent","id":"%s","title":"%s","startsAt":%d,"endsAt":%d}
                """.formatted(ED1_ID, ED2_TITLE, ed2InitialStart, ed2InitialEnd));
            String ed2Id = newestEventId(hub, beforeDup);
            check(!ED1_ID.equals(ed2Id), "Edition 2 must get a new UUID");

            JsonObject ed2Draft = adminEvent(hub, ed2Id);
            check("draft".equals(ed2Draft.get("status").getAsString()), "Edition 2 must start as draft");
            check(ed2Draft.get("publishedAt").getAsLong() == 0L, "Edition 2 publishedAt must be 0");
            check(ed2Draft.get("cancelledAt").getAsLong() == 0L, "Edition 2 cancelledAt must be 0");
            check("Follow the lantern clues across three stops.".equals(ed2Draft.get("description").getAsString()),
                "Edition 2 description not copied");
            check(ed2Draft.getAsJsonArray("routePinIds").equals(
                JsonParser.parseString("[\"stop-1\",\"stop-2\",\"stop-3\"]")),
                "Edition 2 routePinIds not copied");
            check(ed2Draft.get("huntMode").getAsBoolean(), "Edition 2 huntMode not copied");
            check(ed2Draft.get("sequentialClues").getAsBoolean(), "Edition 2 sequentialClues not copied");
            check(ed2Draft.getAsJsonArray("clues").size() == 3, "Edition 2 clues not copied");
            check(ed2Draft.get("enrolledCount").getAsInt() == 0, "Edition 2 enrolledCount must be 0");
            check(ed2Draft.get("completedCount").getAsInt() == 0, "Edition 2 completedCount must be 0");
            check(!ed2Draft.get("recapPublished").getAsBoolean(), "Edition 2 recapPublished must be false");
            check(!ed2Draft.get("recapNamesEnabled").getAsBoolean(), "Edition 2 recapNamesEnabled must be false");
            check(!readRemindedIds(communityFile).contains(ed2Id), "Edition 2 must not inherit reminded history");
            expectNoWebhook(webhookRequests, "Stage 2 draft duplication");

            // Publish Edition 2 and verify accepted webhook delivery.
            action(hub, "{\"action\":\"publishEvent\",\"id\":\"" + ed2Id + "\"}");
            receiveNotice(webhookRequests, "Event announced");
            JsonObject publishDelivery = waitForSettledDelivery(hub, "publish", ED2_TITLE, 5000);
            check("accepted".equals(publishDelivery.get("status").getAsString()),
                "Expected publish delivery accepted, got " + publishDelivery);
            check(publishDelivery.get("httpStatus").getAsInt() == 204,
                "Expected publish httpStatus 204, got " + publishDelivery);

            // Export Edition 2 .ics via HttpRouter.
            HttpRouter.Response icsRes1 = getEventIcs(router, ed2Id);
            check(icsRes1.status() == 200, "Expected 200 from GET /api/community/event.ics, got " + icsRes1.status());
            check("text/calendar; charset=utf-8".equals(header(icsRes1, "Content-Type")),
                "Expected text/calendar; charset=utf-8, got " + header(icsRes1, "Content-Type"));
            String ics1 = new String(icsRes1.body(), StandardCharsets.UTF_8);
            Map<String, String> ics1Props = parseVEvent(ics1, "Stage 2 initial .ics");
            String expectedUid = "event-" + ed2Id + "@mcwebview";
            check(expectedUid.equals(ics1Props.get("UID")),
                "Expected UID " + expectedUid + ", got " + ics1Props.get("UID"));
            check(ICS_UTC.format(Instant.ofEpochMilli(ed2InitialStart)).equals(ics1Props.get("DTSTART")),
                "Expected initial UTC DTSTART, got " + ics1Props.get("DTSTART"));
            check(unescapeIcsText(ics1Props.get("DESCRIPTION")).contains(EventCalendarIcs.FRESHNESS_NOTICE),
                "Expected freshness notice in .ics DESCRIPTION");
            for (String forbidden : List.of(
                SECRET_CLUE_1, SECRET_CLUE_2, SECRET_CLUE_3,
                "stop-1", "stop-2", "stop-3",
                "Alpha", "Beta", "uuid-alpha", "uuid-beta",
                "recapPublished", "recapNamesEnabled", "enrolledCount", "adminToken", ADMIN_TOKEN
            )) {
                check(!ics1.contains(forbidden), ".ics export leaked forbidden value: " + forbidden);
            }

            // Reschedule Edition 2 into the 15-minute reminder window (10 minutes ahead).
            Thread.sleep(1100L);
            long ed2ReschedStart = System.currentTimeMillis() + 600_000L;
            long ed2ReschedEnd = ed2ReschedStart + 3_600_000L;
            action(hub, """
                {
                  "action": "saveEvent",
                  "id": "%s",
                  "title": "%s",
                  "description": "Follow the lantern clues across three stops.",
                  "targetType": "route",
                  "routePinIds": ["stop-1", "stop-2", "stop-3"],
                  "huntMode": true,
                  "sequentialClues": true,
                  "clues": ["%s", "%s", "%s"],
                  "startsAt": %d,
                  "endsAt": %d
                }
                """.formatted(
                ed2Id, ED2_TITLE, SECRET_CLUE_1, SECRET_CLUE_2, SECRET_CLUE_3,
                ed2ReschedStart, ed2ReschedEnd
            ));
            receiveNotice(webhookRequests, "Event rescheduled");
            JsonObject reschedDelivery = waitForSettledDelivery(hub, "reschedule", ED2_TITLE, 5000);
            check("accepted".equals(reschedDelivery.get("status").getAsString()),
                "Expected reschedule delivery accepted, got " + reschedDelivery);

            HttpRouter.Response icsRes2 = getEventIcs(router, ed2Id);
            check(icsRes2.status() == 200, "Expected 200 from rescheduled .ics, got " + icsRes2.status());
            String ics2 = new String(icsRes2.body(), StandardCharsets.UTF_8);
            Map<String, String> ics2Props = parseVEvent(ics2, "Stage 2 rescheduled .ics");
            check(expectedUid.equals(ics2Props.get("UID")),
                "UID must remain stable after reschedule: " + ics2Props.get("UID"));
            check(ICS_UTC.format(Instant.ofEpochMilli(ed2ReschedStart)).equals(ics2Props.get("DTSTART")),
                "Expected updated UTC DTSTART after reschedule, got " + ics2Props.get("DTSTART"));
            check(Integer.parseInt(ics2Props.get("SEQUENCE")) > Integer.parseInt(ics1Props.get("SEQUENCE")),
                "Expected SEQUENCE to increment on reschedule");

            measured.add("stage2_afterEd2Rescheduled", measureStorage(hub, communityFile, progressFile));

            // =========================================================================
            // Stage 3 — Enroll player on Edition 2 & cancel during pending reminder
            // =========================================================================
            hub.joinTour(ed2Id, "uuid-gamma", "Gamma");
            check(hub.adminTourProgressJson(ed2Id).get("enrolledCount").getAsInt() == 1,
                "Expected Gamma enrolled on Edition 2");

            CountDownLatch remind503Hit = new CountDownLatch(1);
            CountDownLatch cancel204Hit = new CountDownLatch(1);
            AtomicInteger remindAttempts = new AtomicInteger();
            AtomicInteger cancelAttempts = new AtomicInteger();

            handlerRef.set((exchange, body) -> {
                JsonObject payload = JsonParser.parseString(body).getAsJsonObject();
                String content = payload.get("content").getAsString();
                if (content.startsWith("Event starting soon")) {
                    remindAttempts.incrementAndGet();
                    exchange.sendResponseHeaders(503, -1);
                    remind503Hit.countDown();
                } else if (content.startsWith("Event cancelled")) {
                    cancelAttempts.incrementAndGet();
                    exchange.sendResponseHeaders(204, -1);
                    cancel204Hit.countDown();
                } else {
                    exchange.sendResponseHeaders(204, -1);
                }
            });

            hub.checkReminders(System.currentTimeMillis());
            check(remind503Hit.await(5, TimeUnit.SECONDS), "Reminder 503 attempt did not hit loopback");

            // Cancel Edition 2 immediately while the reminder is in retry sleep.
            action(hub, "{\"action\":\"cancelEvent\",\"id\":\"" + ed2Id + "\"}");
            check(cancel204Hit.await(5, TimeUnit.SECONDS), "Cancellation notice did not hit loopback");

            // Wait past the retry interval to prove no stale reminder retry is sent.
            Thread.sleep(1800L);
            check(remindAttempts.get() == 1,
                "Expected strictly 1 reminder HTTP attempt (retry suppressed), got " + remindAttempts.get());
            check(cancelAttempts.get() == 1,
                "Expected strictly 1 cancellation HTTP attempt, got " + cancelAttempts.get());

            JsonObject remindEntry = waitForSettledDelivery(hub, "remind", ED2_TITLE, 5000);
            check("suppressed".equals(remindEntry.get("status").getAsString()),
                "Expected suppressed reminder delivery, got " + remindEntry);
            check(remindEntry.get("attempts").getAsInt() == 1,
                "Expected 1 attempt on suppressed reminder, got " + remindEntry);

            JsonObject cancelEntry = waitForSettledDelivery(hub, "cancel", ED2_TITLE, 5000);
            check("accepted".equals(cancelEntry.get("status").getAsString()),
                "Expected accepted cancellation delivery, got " + cancelEntry);
            check(cancelEntry.get("httpStatus").getAsInt() == 204,
                "Expected 204 on cancellation delivery, got " + cancelEntry);

            // Cancelled Edition 2 .ics must return 404.
            HttpRouter.Response icsCancelled = getEventIcs(router, ed2Id);
            check(icsCancelled.status() == 404,
                "Expected 404 for cancelled Edition 2 .ics, got " + icsCancelled.status());

            // Confirm Edition 1 recap, consent, enrollments, and public payload are unchanged.
            verifyEd1Intact(hub, now, ed1PublicBaseline, ed1ProgressBaseline);
            measured.add("stage3_afterEd2Cancel", measureStorage(hub, communityFile, progressFile));

            // =========================================================================
            // Stage 4 — Delete Edition 2, stopped-server backup, clear leftover progress, restore backup
            // =========================================================================
            action(hub, "{\"action\":\"deleteEvent\",\"id\":\"" + ed2Id + "\"}");
            verifyReadyHealth(hub, 1, 1, "Stage 4 after deleteEvent");

            JsonObject previewBeforeClear = hub.adminJson().getAsJsonObject("clearPreview");
            check(previewBeforeClear.get("available").getAsBoolean(), "clearPreview must be available");
            check(previewBeforeClear.get("orphanedGroupCount").getAsInt() == 1,
                "Expected orphanedGroupCount == 1, got " + previewBeforeClear);
            check(previewBeforeClear.get("orphanedProgressBytes").getAsLong() > 0L,
                "Expected orphanedProgressBytes > 0, got " + previewBeforeClear);
            JsonArray orphans = previewBeforeClear.getAsJsonArray("orphanedProgress");
            check(orphans.size() == 1 && ed2Id.equals(orphans.get(0).getAsJsonObject().get("eventId").getAsString()),
                "Expected ONLY Edition 2 in orphanedProgress, got " + orphans);
            check(orphans.get(0).getAsJsonObject().get("playerCount").getAsInt() == 1,
                "Expected Edition 2 orphaned playerCount == 1");

            JsonObject afterDeleteBytes = measureStorage(hub, communityFile, progressFile);
            measured.add("stage4_afterEd2DeleteBeforeClear", afterDeleteBytes);

            // Take a clean stopped-server backup of both files (post-delete, pre-clear snapshot).
            hub.stop();
            bridge.stop();
            Files.createDirectories(backupDir);
            Files.copy(communityFile, backupCommunity, StandardCopyOption.REPLACE_EXISTING);
            Files.copy(progressFile, backupProgress, StandardCopyOption.REPLACE_EXISTING);
            long backupCommunityBytes = Files.size(backupCommunity);
            long backupProgressBytes = Files.size(backupProgress);

            // Restart and clear ONLY Edition 2's orphaned progress.
            bridge = new DiscordWebhookBridge(true);
            bridge.start(cfg);
            hub.start(communityFile, progressFile);
            hub.startNotifications(bridge);
            verifyReadyHealth(hub, 1, 1, "Stage 4 restarted pre-clear");

            String clearRevision = hub.adminJson().getAsJsonObject("clearPreview").get("revision").getAsString();
            action(hub, """
                {"action":"clearRecords","revision":"%s","announcementIds":[],"progressEventIds":["%s"]}
                """.formatted(clearRevision, ed2Id));

            verifyReadyHealth(hub, 1, 0, "Stage 4 after clearRecords");
            JsonObject previewAfterClear = hub.adminJson().getAsJsonObject("clearPreview");
            check(previewAfterClear.get("orphanedGroupCount").getAsInt() == 0,
                "Expected orphanedGroupCount == 0 after clearRecords");
            String progressRawAfterClear = Files.readString(progressFile, StandardCharsets.UTF_8);
            check(!progressRawAfterClear.contains(ed2Id) && !progressRawAfterClear.contains("Gamma")
                && !progressRawAfterClear.contains("uuid-gamma"),
                "Cleared Edition 2 progress still present on disk");
            verifyEd1Intact(hub, now, ed1PublicBaseline, ed1ProgressBaseline);

            JsonObject afterClearBytes = measureStorage(hub, communityFile, progressFile);
            long reclaimedProgressBytes = afterDeleteBytes.get("progressBytes").getAsLong()
                - afterClearBytes.get("progressBytes").getAsLong();
            check(reclaimedProgressBytes > 0L,
                "Expected progressBytes to shrink after clearing Edition 2 orphan, delta=" + reclaimedProgressBytes);
            afterClearBytes.addProperty("reclaimedProgressBytes", reclaimedProgressBytes);
            measured.add("stage4_afterClearOrphaned", afterClearBytes);

            // Stop, restore the stopped-server backup, and restart to verify clean recovery.
            hub.stop();
            bridge.stop();
            Files.copy(backupCommunity, communityFile, StandardCopyOption.REPLACE_EXISTING);
            Files.copy(backupProgress, progressFile, StandardCopyOption.REPLACE_EXISTING);

            bridge = new DiscordWebhookBridge(true);
            bridge.start(cfg);
            hub.start(communityFile, progressFile);
            hub.startNotifications(bridge);
            verifyReadyHealth(hub, 1, 1, "Stage 4 after backup restore");

            JsonObject afterRestoreBytes = measureStorage(hub, communityFile, progressFile);
            check(afterRestoreBytes.get("communityBytes").getAsLong() == backupCommunityBytes,
                "Restored communityBytes mismatch");
            check(afterRestoreBytes.get("progressBytes").getAsLong() == backupProgressBytes,
                "Restored progressBytes mismatch");
            measured.add("stage4_afterBackupRestore", afterRestoreBytes);

            JsonObject previewRestored = hub.adminJson().getAsJsonObject("clearPreview");
            check(previewRestored.get("orphanedGroupCount").getAsInt() == 1
                && ed2Id.equals(previewRestored.getAsJsonArray("orphanedProgress")
                    .get(0).getAsJsonObject().get("eventId").getAsString()),
                "Restored backup did not recover Edition 2 orphaned progress group");
            verifyEd1Intact(hub, now, ed1PublicBaseline, ed1ProgressBaseline);

            System.out.println("MEASURED_STORAGE_JSON=" + measured);
            System.out.println("Release gate v2.2.0 checks passed");
        } finally {
            hub.stop();
            bridge.stop();
            server.stop(0);
            deleteTree(dir);
        }
    }
}
