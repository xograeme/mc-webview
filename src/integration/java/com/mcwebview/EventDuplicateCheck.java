package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/** Integration checks for MC WebView v2.1.3 ("Repeat an event as a draft"). */
public final class EventDuplicateCheck {
    private static final CommunityHub.PinInfo STOP_1 =
        new CommunityHub.PinInfo("stop-1", "Start Gate", "poi", "minecraft:overworld", 0, 64, 0, 0);
    private static final CommunityHub.PinInfo STOP_2 =
        new CommunityHub.PinInfo("stop-2", "Clock Tower", "poi", "minecraft:overworld", 50, 72, 20, 0);
    private static final CommunityHub.PinInfo STOP_3 =
        new CommunityHub.PinInfo("stop-3", "Harbor", "poi", "minecraft:overworld", 100, 64, -30, 0);
    private static final CommunityHub.PinInfo PARK =
        new CommunityHub.PinInfo("park", "Park", "town", "minecraft:overworld", 1, 64, 1, 12);

    private static final List<CommunityHub.PinInfo> mutablePins = new ArrayList<>(List.of(STOP_1, STOP_2, STOP_3, PARK));
    private static final CommunityHub.WaypointCatalog catalog = new CommunityHub.WaypointCatalog() {
        @Override
        public List<CommunityHub.CollectionInfo> collections() {
            return List.of();
        }

        @Override
        public List<CommunityHub.PinInfo> pins() {
            return List.copyOf(mutablePins);
        }
    };
    private static final CommunityHub hub = new CommunityHub(catalog);
    private static final LinkedBlockingQueue<JsonObject> webhookRequests = new LinkedBlockingQueue<>();

    private static void check(boolean ok, String detail) {
        if (!ok) throw new AssertionError(detail);
    }

    private static JsonObject action(String json) {
        return hub.handleAction(JsonParser.parseString(json).getAsJsonObject());
    }

    private static JsonObject adminEvent(String id) {
        for (JsonElement entry : hub.adminJson().getAsJsonArray("events")) {
            JsonObject ev = entry.getAsJsonObject();
            if (id.equals(ev.get("id").getAsString())) return ev;
        }
        return null;
    }

    private static JsonObject publicEvent(String id, long now) {
        for (JsonElement entry : hub.publicJson(now).getAsJsonArray("events")) {
            JsonObject ev = entry.getAsJsonObject();
            if (id.equals(ev.get("id").getAsString())) return ev;
        }
        return null;
    }

    private static Set<String> allEventIds() {
        Set<String> ids = new HashSet<>();
        for (JsonElement entry : hub.adminJson().getAsJsonArray("events")) {
            ids.add(entry.getAsJsonObject().get("id").getAsString());
        }
        return ids;
    }

    private static String newestEventId(Set<String> before) {
        for (JsonElement entry : hub.adminJson().getAsJsonArray("events")) {
            String id = entry.getAsJsonObject().get("id").getAsString();
            if (!before.contains(id)) return id;
        }
        throw new AssertionError("No new event created");
    }

    private static String receiveNotice(String prefix) throws InterruptedException {
        JsonObject payload = webhookRequests.poll(15, TimeUnit.SECONDS);
        check(payload != null, "Expected webhook notice: " + prefix);
        String content = payload.get("content").getAsString();
        check(content.startsWith(prefix), "Expected prefix '" + prefix + "', got: " + content);
        return content;
    }

    private static void expectNoWebhook(String context) throws InterruptedException {
        JsonObject unexpected = webhookRequests.poll(1200, TimeUnit.MILLISECONDS);
        check(unexpected == null, "Unexpected webhook during " + context + ": " + unexpected);
    }

    private static void expectRejected(Runnable operation, String expectedSubstring, String context) {
        try {
            operation.run();
            throw new AssertionError("Expected IllegalArgumentException during " + context);
        } catch (IllegalArgumentException expected) {
            check(expected.getMessage() != null && expected.getMessage().contains(expectedSubstring),
                "Wrong rejection message during " + context + ": " + expected.getMessage());
        }
    }

    private static Set<String> readRemindedIds(Path communityFile) throws IOException {
        JsonObject root = JsonParser.parseString(Files.readString(communityFile)).getAsJsonObject();
        Set<String> result = new HashSet<>();
        JsonArray arr = root.getAsJsonObject("notifications").getAsJsonArray("reminded");
        for (JsonElement el : arr) result.add(el.getAsString());
        return result;
    }

    private static void deleteTree(Path path) throws IOException {
        if (!Files.exists(path)) return;
        try (var stream = Files.walk(path)) {
            for (Path entry : stream.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(entry);
            }
        }
    }

    public static void main(String[] args) throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            try (exchange) {
                String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                webhookRequests.add(JsonParser.parseString(body).getAsJsonObject());
                exchange.sendResponseHeaders(204, -1);
            }
        });
        server.start();

        Path dir = Files.createTempDirectory("event-duplicate-check");
        Path communityFile = dir.resolve("mcwebview-community.json");
        Path progressFile = dir.resolve("mcwebview-tour-progress.json");
        DiscordWebhookBridge bridge = new DiscordWebhookBridge(true);
        try {
            WebViewConfig cfg = new WebViewConfig();
            cfg.discordWebhookUrl = "http://127.0.0.1:" + server.getAddress().getPort() + "/";
            cfg.publicUrl = "https://map.example.org";
            bridge.start(cfg);

            hub.start(communityFile, progressFile);
            hub.startNotifications(bridge);
            action("{\"action\":\"setEnabled\",\"enabled\":true}");
            action("{\"action\":\"setNotifications\",\"announcements\":true,\"reminders\":true,\"cancellations\":true}");

            long now = System.currentTimeMillis();
            long pastStart = now - 7_200_000L;
            long pastEnd = now - 3_600_000L;

            // 1. Create and complete a scavenger hunt with named results.
            Set<String> before = allEventIds();
            action("""
                {
                  "action": "saveEvent",
                  "title": "Spring Hunt",
                  "description": "Find all three landmarks in order",
                  "targetType": "route",
                  "routePinIds": ["stop-1", "stop-2", "stop-3"],
                  "huntMode": true,
                  "sequentialClues": true,
                  "clues": ["Clue one", "Clue two", "Clue three"],
                  "startsAt": %d,
                  "endsAt": %d
                }
                """.formatted(pastStart, pastEnd));
            String huntId = newestEventId(before);
            action("{\"action\":\"publishEvent\",\"id\":\"" + huntId + "\"}");
            receiveNotice("Event announced");

            hub.joinTour(huntId, "uuid-alpha", "Alpha");
            hub.joinTour(huntId, "uuid-beta", "Beta");
            hub.setRecapConsent(huntId, "uuid-alpha", true);
            hub.setRecapConsent(huntId, "uuid-beta", false);
            action("{\"action\":\"setRecap\",\"id\":\"" + huntId
                + "\",\"recapPublished\":true,\"recapNamesEnabled\":true}");

            // Seed reminder history for huntId to verify it never copies to duplicates.
            JsonObject seeded = JsonParser.parseString(Files.readString(communityFile)).getAsJsonObject();
            seeded.getAsJsonObject("notifications").getAsJsonArray("reminded").add(huntId);
            Files.writeString(communityFile, seeded.toString());
            hub.stop();
            hub.start(communityFile, progressFile);
            hub.startNotifications(bridge);
            check(readRemindedIds(communityFile).contains(huntId), "Seeded reminded history lost on reload");

            // 2. Reject missing/zero startsAt and invalid endsAt on duplicateEvent.
            expectRejected(
                () -> action("{\"action\":\"duplicateEvent\",\"id\":\"" + huntId + "\"}"),
                "startsAt", "missing startsAt");
            expectRejected(
                () -> action("{\"action\":\"duplicateEvent\",\"id\":\"" + huntId + "\",\"startsAt\":0}"),
                "startsAt", "zero startsAt");
            expectRejected(
                () -> action("{\"action\":\"duplicateEvent\",\"id\":\"" + huntId
                    + "\",\"startsAt\":" + (now + 3_600_000L) + ",\"endsAt\":" + (now + 3_600_000L) + "}"),
                "endsAt", "endsAt equal to startsAt");
            expectRejected(
                () -> action("{\"action\":\"duplicateEvent\",\"id\":\"does-not-exist\",\"startsAt\":"
                    + (now + 3_600_000L) + "}"),
                "Event not found", "missing source event");
            expectNoWebhook("rejected duplicateEvent calls");

            // 3. Duplicate the completed hunt with a new start time (and verify field copy & isolation).
            long nextStart = now + 86_400_000L;
            long nextEnd = nextStart + 3_600_000L;
            before = allEventIds();
            action("{\"action\":\"duplicateEvent\",\"id\":\"" + huntId
                + "\",\"startsAt\":" + nextStart + ",\"endsAt\":" + nextEnd + "}");
            String copyId = newestEventId(before);
            check(!copyId.equals(huntId), "Duplicate must receive a new UUID");

            JsonObject copyAdmin = adminEvent(copyId);
            check("draft".equals(copyAdmin.get("status").getAsString()), "Duplicate must be a draft");
            check(copyAdmin.get("publishedAt").getAsLong() == 0, "Duplicate publishedAt must be 0");
            check(copyAdmin.get("cancelledAt").getAsLong() == 0, "Duplicate cancelledAt must be 0");
            check("Spring Hunt".equals(copyAdmin.get("title").getAsString()), "Title copied");
            check("Find all three landmarks in order".equals(copyAdmin.get("description").getAsString()),
                "Description copied");
            check(copyAdmin.get("startsAt").getAsLong() == nextStart, "New startsAt applied");
            check(copyAdmin.get("endsAt").getAsLong() == nextEnd, "New endsAt applied");
            check("route".equals(copyAdmin.get("targetType").getAsString()), "targetType copied");
            check(copyAdmin.getAsJsonArray("routePinIds")
                .equals(JsonParser.parseString("[\"stop-1\",\"stop-2\",\"stop-3\"]")),
                "Ordered routePinIds copied");
            check(copyAdmin.get("huntMode").getAsBoolean(), "huntMode copied");
            check(copyAdmin.get("sequentialClues").getAsBoolean(), "sequentialClues copied");
            check(copyAdmin.getAsJsonArray("clues")
                .equals(JsonParser.parseString("[\"Clue one\",\"Clue two\",\"Clue three\"]")),
                "Clues copied");
            check(!copyAdmin.get("recapPublished").getAsBoolean(), "recapPublished must be false on copy");
            check(!copyAdmin.get("recapNamesEnabled").getAsBoolean(), "recapNamesEnabled must be false on copy");
            check(copyAdmin.get("enrolledCount").getAsInt() == 0, "enrolledCount must be 0 on copy");
            check(copyAdmin.get("completedCount").getAsInt() == 0, "completedCount must be 0 on copy");

            JsonObject copyProgress = hub.adminTourProgressJson(copyId);
            check(copyProgress.get("enrolledCount").getAsInt() == 0, "copy tour enrolledCount must be 0");
            check(copyProgress.get("completedCount").getAsInt() == 0, "copy tour completedCount must be 0");
            check(copyProgress.getAsJsonArray("participants").isEmpty(), "copy tour participants must be empty");

            // Confirm reminder history was NOT copied to duplicate, while original retains it.
            Set<String> remindedAfterDup = readRemindedIds(communityFile);
            check(remindedAfterDup.contains(huntId), "Original lost reminder history");
            check(!remindedAfterDup.contains(copyId), "Duplicate inherited reminder history");

            // Confirm public payload keeps original recap with named results and hides draft.
            check(publicEvent(copyId, now) == null, "Draft copy leaked to public payload");
            JsonObject origPublic = publicEvent(huntId, now);
            check(origPublic != null && origPublic.has("recap"), "Original recap missing");
            JsonArray origResults = origPublic.getAsJsonObject("recap").getAsJsonArray("results");
            check(origResults.size() == 1
                && "Alpha".equals(origResults.get(0).getAsJsonObject().get("name").getAsString()),
                "Original named recap results changed");
            check(!origPublic.toString().contains("Beta"), "Unconsented player leaked");
            expectNoWebhook("duplicating hunt");

            // Optional title override works.
            before = allEventIds();
            action("{\"action\":\"duplicateEvent\",\"id\":\"" + huntId
                + "\",\"title\":\"Autumn Hunt\",\"startsAt\":" + nextStart + "}");
            String renamedCopyId = newestEventId(before);
            check("Autumn Hunt".equals(adminEvent(renamedCopyId).get("title").getAsString()),
                "Optional title override not applied");
            action("{\"action\":\"deleteEvent\",\"id\":\"" + renamedCopyId + "\"}");

            // 4. Deleted stop failure: duplicate succeeds (flagging missing stop), publish & saveEvent fail.
            mutablePins.remove(STOP_2);
            before = allEventIds();
            action("{\"action\":\"duplicateEvent\",\"id\":\"" + huntId
                + "\",\"startsAt\":" + nextStart + "}");
            String brokenRouteCopyId = newestEventId(before);
            JsonObject brokenDest = adminEvent(brokenRouteCopyId).getAsJsonObject("destination");
            check(brokenDest.get("missingStops").getAsInt() == 1, "Expected missingStops == 1");
            check(brokenDest.get("available").getAsBoolean(), "Partial route remains available when surviving stops exist");
            check(brokenDest.getAsJsonArray("stops").get(1).getAsJsonObject().get("missing").getAsBoolean(),
                "Expected stop-2 flagged missing");
            expectRejected(
                () -> action("{\"action\":\"publishEvent\",\"id\":\"" + brokenRouteCopyId + "\"}"),
                "1 missing place", "publishEvent with deleted stop");
            check(adminEvent(brokenRouteCopyId).get("publishedAt").getAsLong() == 0,
                "Draft with deleted stop must stay unpublished");
            check(publicEvent(huntId, now).has("recap"), "Original recap must survive failed publish");
            expectRejected(
                () -> action("""
                    {"action":"saveEvent","id":"%s","title":"Spring Hunt","targetType":"route",
                     "routePinIds":["stop-1","stop-2","stop-3"],"startsAt":%d}
                    """.formatted(brokenRouteCopyId, nextStart)),
                "Route pin not found", "saveEvent with deleted stop");
            check(adminEvent(huntId) != null && hub.adminTourProgressJson(huntId).get("enrolledCount").getAsInt() == 2,
                "Original must survive failed saveEvent");
            expectNoWebhook("deleted stop failures");
            mutablePins.add(1, STOP_2);
            JsonObject restoredDest = adminEvent(brokenRouteCopyId).getAsJsonObject("destination");
            check(restoredDest.get("missingStops").getAsInt() == 0
                && restoredDest.get("available").getAsBoolean(), "Restored stop should clear missing flag");

            // 5. Deleted area failure.
            before = allEventIds();
            action("{\"action\":\"saveEvent\",\"title\":\"Park Walk\",\"targetType\":\"area\","
                + "\"areaPinId\":\"park\",\"startsAt\":" + (now + 7_200_000L) + "}");
            String areaId = newestEventId(before);
            action("{\"action\":\"publishEvent\",\"id\":\"" + areaId + "\"}");
            receiveNotice("Event announced");
            mutablePins.remove(PARK);
            before = allEventIds();
            action("{\"action\":\"duplicateEvent\",\"id\":\"" + areaId
                + "\",\"startsAt\":" + (now + 10_800_000L) + "}");
            String brokenAreaCopyId = newestEventId(before);
            check(!adminEvent(brokenAreaCopyId).getAsJsonObject("destination").get("available").getAsBoolean(),
                "Expected area destination unavailable");
            expectRejected(
                () -> action("{\"action\":\"publishEvent\",\"id\":\"" + brokenAreaCopyId + "\"}"),
                "missing or has no radius", "publishEvent with deleted area");
            check(adminEvent(brokenAreaCopyId).get("publishedAt").getAsLong() == 0,
                "Area draft must stay unpublished");
            check(adminEvent(areaId) != null && adminEvent(areaId).get("publishedAt").getAsLong() > 0,
                "Original area event must survive failed publish");
            expectNoWebhook("deleted area failure");
            mutablePins.add(PARK);

            // 6. Real reminder eligibility check: copy of a reminded event gets a fresh reminder.
            long remindStart = now + 600_000L; // 10 minutes out (inside 15-minute reminder window)
            before = allEventIds();
            action("{\"action\":\"saveEvent\",\"title\":\"Soon Event\",\"targetType\":\"area\","
                + "\"areaPinId\":\"park\",\"startsAt\":" + remindStart + "}");
            String remindedOrigId = newestEventId(before);
            action("{\"action\":\"publishEvent\",\"id\":\"" + remindedOrigId + "\"}");
            receiveNotice("Event announced");
            hub.checkReminders(now);
            receiveNotice("Event starting soon");
            check(readRemindedIds(communityFile).contains(remindedOrigId), "Original should be in reminded set");

            before = allEventIds();
            action("{\"action\":\"duplicateEvent\",\"id\":\"" + remindedOrigId
                + "\",\"startsAt\":" + remindStart + "}");
            String remindedCopyId = newestEventId(before);
            hub.checkReminders(now);
            expectNoWebhook("draft copy inside reminder window");
            check(!readRemindedIds(communityFile).contains(remindedCopyId), "Draft copy must not be marked reminded");

            action("{\"action\":\"publishEvent\",\"id\":\"" + remindedCopyId + "\"}");
            receiveNotice("Event announced");
            hub.checkReminders(now);
            String copyReminder = receiveNotice("Event starting soon");
            check(copyReminder.contains(remindedCopyId), "Reminder must be for the duplicated copy ID");
            expectNoWebhook("after fresh reminder sent for copy");

            // 7. Full event list failure (MAX_EVENTS = 50).
            while (allEventIds().size() < CommunityHub.MAX_EVENTS) {
                action("{\"action\":\"saveEvent\",\"title\":\"Filler\",\"targetType\":\"area\","
                    + "\"areaPinId\":\"park\",\"startsAt\":" + (now + 7_200_000L) + "}");
            }
            check(allEventIds().size() == CommunityHub.MAX_EVENTS, "Expected MAX_EVENTS");
            expectRejected(
                () -> action("{\"action\":\"duplicateEvent\",\"id\":\"" + huntId
                    + "\",\"startsAt\":" + nextStart + "}"),
                "Maximum of " + CommunityHub.MAX_EVENTS + " events reached", "duplicateEvent at MAX_EVENTS");
            check(allEventIds().size() == CommunityHub.MAX_EVENTS, "Event count changed after rejected duplicate");
            check(adminEvent(huntId) != null && publicEvent(huntId, now).has("recap"),
                "Original hunt must survive MAX_EVENTS failure");
            expectNoWebhook("MAX_EVENTS failure");

            System.out.println("Event duplicate checks passed");
        } finally {
            hub.stop();
            bridge.stop();
            server.stop(0);
            deleteTree(dir);
        }
    }
}
