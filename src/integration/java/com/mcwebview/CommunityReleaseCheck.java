package com.mcwebview;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.util.List;

/** Release smoke check for Community Hub events and tour progress persistence. */
public final class CommunityReleaseCheck {
    private static final CommunityHub hub = new CommunityHub();
    private static final TourProgressStore progress = new TourProgressStore();
    private static final List<CommunityHub.PinInfo> pins = List.of(
        new CommunityHub.PinInfo("park", "Park", "town", "minecraft:overworld", 1, 64, 1, 12));

    private static JsonObject action(String fields) {
        return hub.handleAction(JsonParser.parseString(fields).getAsJsonObject(), List.of(), pins);
    }

    private static JsonObject publicJson() {
        return hub.publicJson(System.currentTimeMillis(), List.of(), pins, progress);
    }

    private static JsonObject publicEvent(String id) {
        for (var entry : publicJson().getAsJsonArray("events")) {
            JsonObject event = entry.getAsJsonObject();
            if (event.get("id").getAsString().equals(id)) return event;
        }
        return null;
    }

    private static JsonObject adminEvent(String id) {
        for (var entry : hub.adminJson(List.of(), pins, progress).getAsJsonArray("events")) {
            JsonObject event = entry.getAsJsonObject();
            if (event.get("id").getAsString().equals(id)) return event;
        }
        throw new AssertionError("Missing admin event " + id);
    }

    private static String eventIdByTitle(String title) {
        for (var entry : hub.adminJson(List.of(), pins, progress).getAsJsonArray("events")) {
            JsonObject event = entry.getAsJsonObject();
            if (event.get("title").getAsString().equals(title)) return event.get("id").getAsString();
        }
        throw new AssertionError("Missing event titled " + title);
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
            hub.start(community);
            progress.start(tours);
            var pub = publicJson();
            var admin = hub.adminJson(List.of(), pins, progress);
            var notices = admin.getAsJsonObject("notifications");
            check(!pub.get("enabled").getAsBoolean() && !pub.get("holidayMode").getAsBoolean(), "Hub defaults");
            check(pub.getAsJsonArray("announcements").isEmpty()
                && pub.getAsJsonArray("featuredCollections").isEmpty()
                && pub.getAsJsonArray("events").isEmpty(), "Public default lists");
            check(!notices.get("announcements").getAsBoolean() && !notices.get("reminders").getAsBoolean()
                && !notices.get("cancellations").getAsBoolean()
                && !notices.get("configured").getAsBoolean(), "Notification defaults");
            check(progress.aggregateCounts("none")[0] == 0 && progress.aggregateCounts("none")[1] == 0
                && progress.recapResults("none").isEmpty() && progress.status("none", "nobody") == null,
                "Progress defaults");
            check(!Files.exists(community) && !Files.exists(tours), "Defaults wrote storage");

            action("{\"action\":\"setEnabled\",\"enabled\":true}");
            action("{\"action\":\"save\",\"title\":\"Draft notice\",\"body\":\"Hidden\",\"expiresAt\":0}");
            check(publicJson().getAsJsonArray("announcements").isEmpty(), "Draft announcement visible");
            check(hub.adminJson(List.of(), pins, progress).getAsJsonArray("announcements").size() == 1,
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
            progress.join(id, "p1", "Alpha");
            progress.join(id, "p2", "Beta");
            action(recapAction(id, true));
            check(progress.setRecapConsent(id, "p1", true), "Consent save failed");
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
            progress.stop();
            hub.start(community);
            progress.start(tours);
            var persisted = progress.status(id, "p1");
            check(persisted != null && "Alpha".equals(persisted.playerName())
                && persisted.completedAt() == 0 && persisted.checkIns().isEmpty(), "Progress lost after restart");
            check(progress.aggregateCounts(id)[0] == 2, "Aggregate counts lost after restart");
            var persistedResults = publicEvent(id).getAsJsonObject("recap").getAsJsonArray("results");
            check(persistedResults.size() == 1
                && persistedResults.get(0).getAsJsonObject().get("name").getAsString().equals("Alpha"),
                "Consent lost after restart");
            check(!publicEvent(cancelledId).has("recap"), "Cancelled recap returned after restart");

            check(progress.setRecapConsent(id, "p1", false), "Consent withdrawal failed");
            check(!publicEvent(id).getAsJsonObject("recap").has("results"), "Withdrawn consent exposed");
            check(progress.leave(id, "p1") && progress.status(id, "p1") == null
                && !progress.leave(id, "p1"), "Leaving did not remove record");
            check(progress.aggregateCounts(id)[0] == 1, "Leave count");
            hub.stop();
            progress.stop();
            hub.start(community);
            progress.start(tours);
            check(progress.status(id, "p1") == null && progress.aggregateCounts(id)[0] == 1,
                "Leave lost after restart");
            check(progress.leave(id, "p2") && progress.aggregateCounts(id)[0] == 0
                && progress.status(id, "p2") == null, "Final leave failed");
            check(!Files.readString(tours).contains(id), "Empty event progress retained");

            hub.stop();
            progress.stop();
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
            hub.start(legacyCommunity);
            progress.start(legacyTours);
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
            check(!hub.adminJson(List.of(), pins, progress).getAsJsonObject("notifications")
                .get("reminders").getAsBoolean(), "Legacy notification defaults");
            action("{\"action\":\"setHolidayMode\",\"enabled\":true}");
            check(publicJson().get("holidayMode").getAsBoolean(), "Legacy hub not writable");
            check(progress.aggregateCounts("old-event")[0] == 1
                && progress.aggregateCounts("old-event")[1] == 1
                && progress.status("old-event", "old-1").completedAt() == 2
                && progress.recapResults("old-event").isEmpty(), "Legacy progress defaults");
            check(progress.setRecapConsent("old-event", "old-1", true)
                && progress.recapResults("old-event").equals(JsonParser.parseString("[{\"name\":\"Veteran\",\"completed\":true}]")),
                "Legacy progress not writable");
            System.out.println("Community release checks passed");
        } finally {
            hub.stop();
            progress.stop();
            for (var file : List.of(community, tours, legacyCommunity, legacyTours)) Files.deleteIfExists(file);
            Files.deleteIfExists(dir);
        }
    }
}
