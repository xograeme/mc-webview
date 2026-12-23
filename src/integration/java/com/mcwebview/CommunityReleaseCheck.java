package com.mcwebview;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.util.List;

/** Release smoke check for Community Hub events and tour progress persistence. */
public final class CommunityReleaseCheck {
    private static final List<CommunityHub.PinInfo> pins = List.of(
        new CommunityHub.PinInfo("park", "Park", "town", "minecraft:overworld", 1, 64, 1, 12));
    private static final CommunityHub hub = new CommunityHub(
        CommunityHub.WaypointCatalog.of(List.of(), pins));

    private static JsonObject action(String fields) {
        return hub.handleAction(JsonParser.parseString(fields).getAsJsonObject());
    }

    private static JsonObject publicJson() {
        return hub.publicJson(System.currentTimeMillis());
    }

    private static JsonObject publicEvent(String id) {
        for (var entry : publicJson().getAsJsonArray("events")) {
            JsonObject event = entry.getAsJsonObject();
            if (event.get("id").getAsString().equals(id)) return event;
        }
        return null;
    }

    private static JsonObject adminEvent(String id) {
        for (var entry : hub.adminJson().getAsJsonArray("events")) {
            JsonObject event = entry.getAsJsonObject();
            if (event.get("id").getAsString().equals(id)) return event;
        }
        throw new AssertionError("Missing admin event " + id);
    }

    private static String eventIdByTitle(String title) {
        for (var entry : hub.adminJson().getAsJsonArray("events")) {
            JsonObject event = entry.getAsJsonObject();
            if (event.get("title").getAsString().equals(title)) return event.get("id").getAsString();
        }
        throw new AssertionError("Missing event titled " + title);
    }

    private static int enrolledCount(String id) {
        JsonObject progress = hub.adminTourProgressJson(id);
        return progress == null ? 0 : progress.get("enrolledCount").getAsInt();
    }

    private static int completedCount(String id) {
        JsonObject progress = hub.adminTourProgressJson(id);
        return progress == null ? 0 : progress.get("completedCount").getAsInt();
    }

    private static void check(boolean ok, String detail) {
        if (!ok) throw new AssertionError(detail);
    }

    private static String recapAction(String id, boolean names) {
        return """
            {"action":"setRecap","id":"%s","recapPublished":true,"recapNamesEnabled":%s}
            """.formatted(id, names);
    }

    public static void main(String[] args) throws Exception {
        var dir = Files.createTempDirectory("community-release-check");
        var community = dir.resolve("community.json");
        var tours = dir.resolve("tours.json");
        var legacyCommunity = dir.resolve("legacy-community.json");
        var legacyTours = dir.resolve("legacy-tours.json");
        try {
            hub.start(community, tours);
            var pub = publicJson();
            var admin = hub.adminJson();
            var notices = admin.getAsJsonObject("notifications");
            check(!pub.get("enabled").getAsBoolean() && !pub.get("holidayMode").getAsBoolean(), "Hub defaults");
            check(pub.getAsJsonArray("announcements").isEmpty()
                && pub.getAsJsonArray("featuredCollections").isEmpty()
                && pub.getAsJsonArray("events").isEmpty(), "Public default lists");
            check(!notices.get("announcements").getAsBoolean() && !notices.get("reminders").getAsBoolean()
                && !notices.get("cancellations").getAsBoolean()
                && !notices.get("configured").getAsBoolean(), "Notification defaults");
            check(hub.tourStatus("none", "nobody") == null
                && hub.adminTourProgressJson("none") == null
                && hub.adminJson().getAsJsonObject("storageHealth").get("orphanedGroups").getAsInt() == 0
                && hub.adminJson().getAsJsonObject("clearPreview").getAsJsonArray("orphanedProgress").isEmpty(),
                "Progress defaults");
            check(!Files.exists(community) && !Files.exists(tours), "Defaults wrote storage");

            action("{\"action\":\"setEnabled\",\"enabled\":true}");
            action("{\"action\":\"save\",\"title\":\"Draft notice\",\"body\":\"Hidden\",\"expiresAt\":0}");
            check(publicJson().getAsJsonArray("announcements").isEmpty(), "Draft announcement visible");
            check(hub.adminJson().getAsJsonArray("announcements").size() == 1,
                "Draft announcement missing from admin");

            action("""
                {"action":"saveEvent","title":"Night Walk","targetType":"area","areaPinId":"park","startsAt":1,"endsAt":2}
                """);
            String id = eventIdByTitle("Night Walk");
            var draft = adminEvent(id);
            check("draft".equals(draft.get("status").getAsString()), "Event draft status");
            check(!draft.get("huntMode").getAsBoolean() && draft.get("sequentialClues").getAsBoolean()
                && draft.getAsJsonArray("clues").isEmpty(), "Event hunt defaults");
            check(!draft.get("recapPublished").getAsBoolean() && !draft.get("recapNamesEnabled").getAsBoolean(),
                "Recap opt-in default");
            check(publicEvent(id) == null, "Draft event publicly visible");
            action("{\"action\":\"publishEvent\",\"id\":\"" + id + "\"}");
            check("ended".equals(publicEvent(id).get("status").getAsString()) && !publicEvent(id).has("recap"),
                "Ended draft recap state");
            hub.joinTour(id, "p1", "Alpha");
            hub.joinTour(id, "p2", "Beta");
            action(recapAction(id, true));
            check(hub.setRecapConsent(id, "p1", true), "Consent save failed");
            action("""
                {"action":"saveEvent","title":"Upcoming","targetType":"area","areaPinId":"park","startsAt":4102444800000}
                """);
            String upcoming = eventIdByTitle("Upcoming");
            action("{\"action\":\"publishEvent\",\"id\":\"" + upcoming + "\"}");
            check(hub.getActiveEvents().size() == 1, "Expected the scheduled tour");
            action("{\"action\":\"setEnabled\",\"enabled\":false}");
            check(hub.getActiveEvents().isEmpty() && hub.findPublishedEventByIdOrTitle(upcoming) == null
                && publicEvent(id) == null, "Disabled hub exposed events");
            action("{\"action\":\"setEnabled\",\"enabled\":true}");

            action("""
                {"action":"saveEvent","title":"Cancelled Walk","targetType":"area","areaPinId":"park","startsAt":10,"endsAt":20}
                """);
            String cancelledId = eventIdByTitle("Cancelled Walk");
            action("{\"action\":\"publishEvent\",\"id\":\"" + cancelledId + "\"}");
            action(recapAction(cancelledId, true));
            check(publicEvent(cancelledId).getAsJsonObject("recap").has("attendance"), "Missing pre-cancel recap");
            action("{\"action\":\"cancelEvent\",\"id\":\"" + cancelledId + "\"}");
            var cancelled = publicEvent(cancelledId);
            check("cancelled".equals(cancelled.get("status").getAsString()) && !cancelled.has("recap")
                && "cancelled".equals(adminEvent(cancelledId).get("status").getAsString()),
                "Cancelled event exposed a recap");
            check(hub.getActiveEvents().stream().noneMatch(event -> event.id().equals(cancelledId)),
                "Cancelled event still active");

            hub.stop();
            hub.start(community, tours);
            var persisted = hub.tourStatus(id, "p1");
            check(persisted != null && "Alpha".equals(persisted.playerName())
                && persisted.completedAt() == 0 && persisted.checkIns().isEmpty(), "Progress lost after restart");
            check(enrolledCount(id) == 2, "Aggregate counts lost after restart");
            var persistedResults = publicEvent(id).getAsJsonObject("recap").getAsJsonArray("results");
            check(persistedResults.size() == 1
                && persistedResults.get(0).getAsJsonObject().get("name").getAsString().equals("Alpha"),
                "Consent lost after restart");
            check(!publicEvent(cancelledId).has("recap"), "Cancelled recap returned after restart");

            check(hub.setRecapConsent(id, "p1", false), "Consent withdrawal failed");
            check(!publicEvent(id).getAsJsonObject("recap").has("results"), "Withdrawn consent exposed");
            check(hub.leaveTour(id, "p1") && hub.tourStatus(id, "p1") == null
                && !hub.leaveTour(id, "p1"), "Leaving did not remove record");
            check(enrolledCount(id) == 1, "Leave count");
            hub.stop();
            hub.start(community, tours);
            check(hub.tourStatus(id, "p1") == null && enrolledCount(id) == 1,
                "Leave lost after restart");
            check(hub.leaveTour(id, "p2") && enrolledCount(id) == 0
                && hub.tourStatus(id, "p2") == null, "Final leave failed");
            check(!Files.readString(tours).contains(id), "Empty event progress retained");

            hub.stop();
            Files.writeString(legacyCommunity, """
                {
                  "enabled": true,
                  "announcements": [{"id":"old-note","title":"Legacy notice","body":"Still here","publishedAt":1,"expiresAt":0}],
                  "events": [
                    {"id":"old-event","title":"Legacy Walk","description":"","startsAt":1,"endsAt":2,
                     "targetType":"area","areaPinId":"park","routePinIds":[],"publishedAt":1,"cancelledAt":0,"updatedAt":1},
                    {"id":"old-cancelled","title":"Legacy Cancelled","description":"","startsAt":1,"endsAt":2,
                     "targetType":"area","areaPinId":"park","routePinIds":[],"publishedAt":1,"cancelledAt":2,"updatedAt":2,
                     "recapPublished":true,"recapNamesEnabled":true}
                  ]
                }
                """);
            Files.writeString(legacyTours, """
                {"events":{"old-event":{"old-1":{"playerName":"Veteran","enrolledAt":1,"completedAt":2}}}}
                """);
            hub.start(legacyCommunity, legacyTours);
            var legacyAdminEvent = adminEvent("old-event");
            check(!legacyAdminEvent.get("huntMode").getAsBoolean()
                && legacyAdminEvent.get("sequentialClues").getAsBoolean()
                && legacyAdminEvent.getAsJsonArray("clues").isEmpty()
                && !legacyAdminEvent.get("recapPublished").getAsBoolean()
                && !legacyAdminEvent.get("recapNamesEnabled").getAsBoolean(), "Legacy event defaults");
            check(!publicEvent("old-event").has("recap") && !publicEvent("old-cancelled").has("recap"),
                "Legacy recap defaults or cancelled suppression");
            var legacyPublic = publicJson();
            check("Legacy notice".equals(legacyPublic.getAsJsonArray("announcements").get(0)
                .getAsJsonObject().get("title").getAsString()), "Legacy announcement lost");
            check(!legacyPublic.get("holidayMode").getAsBoolean() && legacyPublic
                .getAsJsonArray("featuredCollections").isEmpty(), "Legacy hub defaults");
            check(!hub.adminJson().getAsJsonObject("notifications")
                .get("reminders").getAsBoolean(), "Legacy notification defaults");
            action("{\"action\":\"setHolidayMode\",\"enabled\":true}");
            check(publicJson().get("holidayMode").getAsBoolean(), "Legacy hub not writable");
            check(enrolledCount("old-event") == 1
                && completedCount("old-event") == 1
                && hub.tourStatus("old-event", "old-1").completedAt() == 2
                && !publicEvent("old-event").has("recap"), "Legacy progress defaults");
            check(hub.setRecapConsent("old-event", "old-1", true), "Legacy progress not writable");
            action(recapAction("old-event", true));
            check(publicEvent("old-event").getAsJsonObject("recap").getAsJsonArray("results")
                .equals(JsonParser.parseString("[{\"name\":\"Veteran\",\"completed\":true}]")),
                "Legacy progress not writable");
            System.out.println("Community release checks passed");
        } finally {
            hub.stop();
            for (var file : List.of(community, tours, legacyCommunity, legacyTours)) Files.deleteIfExists(file);
            Files.deleteIfExists(dir);
        }
    }
}
