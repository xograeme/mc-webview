package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;

/** Integration checks for v2.1.2 review-and-clear of old records. */
public final class CommunityClearCheck {
    private static final CommunityHub hub = new CommunityHub();
    private static final TourProgressStore progress = new TourProgressStore();
    private static final List<CommunityHub.PinInfo> pins = List.of(
        new CommunityHub.PinInfo("park", "Park", "town", "minecraft:overworld", 1, 64, 1, 12));

    private static JsonObject action(String fields) {
        return hub.handleAction(JsonParser.parseString(fields).getAsJsonObject(), List.of(), pins, progress);
    }

    private static JsonObject admin() {
        return hub.adminJson(List.of(), pins, progress);
    }

    private static JsonObject preview() {
        return admin().getAsJsonObject("clearPreview");
    }

    private static void check(boolean ok, String detail) {
        if (!ok) throw new AssertionError(detail);
    }

    private static String eventIdByTitle(String title) {
        JsonArray events = admin().getAsJsonArray("events");
        for (JsonElement el : events) {
            JsonObject event = el.getAsJsonObject();
            if (title.equals(event.get("title").getAsString())) {
                return event.get("id").getAsString();
            }
        }
        throw new AssertionError("No event titled " + title);
    }

    private static String announcementIdByTitle(String title) {
        JsonArray announcements = admin().getAsJsonArray("announcements");
        for (JsonElement el : announcements) {
            JsonObject announcement = el.getAsJsonObject();
            if (title.equals(announcement.get("title").getAsString())) {
                return announcement.get("id").getAsString();
            }
        }
        throw new AssertionError("No announcement titled " + title);
    }

    private static boolean hasAnnouncement(String title) {
        JsonArray announcements = admin().getAsJsonArray("announcements");
        for (JsonElement el : announcements) {
            if (title.equals(el.getAsJsonObject().get("title").getAsString())) {
                return true;
            }
        }
        return false;
    }

    private static void stopBoth() {
        hub.stop();
        progress.stop();
    }

    private static void restart(Path community, Path tours) {
        hub.start(community);
        progress.start(tours);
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
        Path dir = Files.createTempDirectory("community-clear-check");
        Path community = dir.resolve("mcwebview-community.json");
        Path tours = dir.resolve("mcwebview-tour-progress.json");
        Path backupCommunity = dir.resolve("backup-community.json");
        Path backupTours = dir.resolve("backup-tour-progress.json");
        try {
            hub.start(community);
            progress.start(tours);
            long now = System.currentTimeMillis();

            // --- Section 1: a mixed world and an accurate preview. ---
            action("{\"action\":\"save\",\"title\":\"Expired\",\"body\":\"old\",\"expiresAt\":" + (now + 60000) + "}");
            String expiredAnn = announcementIdByTitle("Expired");
            action("{\"action\":\"publish\",\"id\":\"" + expiredAnn + "\"}");
            action("{\"action\":\"expire\",\"id\":\"" + expiredAnn + "\"}");

            action("{\"action\":\"save\",\"title\":\"Published\",\"body\":\"keep\",\"expiresAt\":0}");
            String pubAnn = announcementIdByTitle("Published");
            action("{\"action\":\"publish\",\"id\":\"" + pubAnn + "\"}");

            action("{\"action\":\"save\",\"title\":\"Draft\",\"body\":\"hidden\",\"expiresAt\":0}");

            action("{\"action\":\"saveEvent\",\"title\":\"Active\",\"targetType\":\"area\",\"areaPinId\":\"park\",\"startsAt\":" + (now + 3600000) + ",\"endsAt\":0}");
            String active = eventIdByTitle("Active");
            action("{\"action\":\"publishEvent\",\"id\":\"" + active + "\"}");
            progress.join(active, "p1", "One");

            action("{\"action\":\"saveEvent\",\"title\":\"Cancelled\",\"targetType\":\"area\",\"areaPinId\":\"park\",\"startsAt\":" + (now + 7200000) + ",\"endsAt\":0}");
            String cancelled = eventIdByTitle("Cancelled");
            action("{\"action\":\"publishEvent\",\"id\":\"" + cancelled + "\"}");
            progress.join(cancelled, "p2", "Two");
            action("{\"action\":\"cancelEvent\",\"id\":\"" + cancelled + "\"}");

            action("{\"action\":\"saveEvent\",\"title\":\"Ended\",\"targetType\":\"area\",\"areaPinId\":\"park\",\"startsAt\":" + (now - 7200000) + ",\"endsAt\":" + (now - 3600000) + "}");
            String ended = eventIdByTitle("Ended");
            action("{\"action\":\"publishEvent\",\"id\":\"" + ended + "\"}");
            progress.join(ended, "p3", "Three");

            action("{\"action\":\"saveEvent\",\"title\":\"Deleted\",\"targetType\":\"area\",\"areaPinId\":\"park\",\"startsAt\":" + (now + 10800000) + ",\"endsAt\":0}");
            String deleted = eventIdByTitle("Deleted");
            action("{\"action\":\"publishEvent\",\"id\":\"" + deleted + "\"}");
            progress.join(deleted, "p4", "Four");
            action("{\"action\":\"deleteEvent\",\"id\":\"" + deleted + "\"}");

            JsonObject p = preview();
            check(p.get("available").getAsBoolean(), "Preview must be available");
            check(p.get("expiredAnnouncementCount").getAsInt() == 1, "One expired announcement expected");
            check(p.get("expiredAnnouncementBytes").getAsLong() > 0, "Expired announcement bytes must be positive");
            check(p.get("orphanedGroupCount").getAsInt() == 1, "One orphaned progress group expected");
            check(p.get("orphanedProgressBytes").getAsLong() > 0, "Orphaned progress bytes must be positive");
            JsonArray orphans = p.getAsJsonArray("orphanedProgress");
            check(orphans.size() == 1, "orphanedProgress must list exactly one group");
            JsonObject orphan = orphans.get(0).getAsJsonObject();
            check(deleted.equals(orphan.get("eventId").getAsString()), "Only the deleted event is orphaned");
            check(orphan.get("playerCount").getAsInt() == 1, "Orphaned group player count");
            check(orphan.get("estimatedBytes").getAsLong() > 0, "Orphaned group estimated bytes");
            // Cancelled and ended events keep their progress (not orphaned).
            for (JsonElement el : orphans) {
                String id = el.getAsJsonObject().get("eventId").getAsString();
                check(!id.equals(cancelled) && !id.equals(ended) && !id.equals(active), "Live/cancelled/ended progress must not be orphaned");
            }
            String revision = p.get("revision").getAsString();
            check(!revision.isEmpty(), "Revision token must be present");

            // --- Section 2: a stale preview is rejected. ---
            action("{\"action\":\"saveEvent\",\"title\":\"Deleted2\",\"targetType\":\"area\",\"areaPinId\":\"park\",\"startsAt\":" + (now + 14400000) + ",\"endsAt\":0}");
            String deleted2 = eventIdByTitle("Deleted2");
            action("{\"action\":\"publishEvent\",\"id\":\"" + deleted2 + "\"}");
            progress.join(deleted2, "p5", "Five");
            action("{\"action\":\"deleteEvent\",\"id\":\"" + deleted2 + "\"}");
            check(preview().get("orphanedGroupCount").getAsInt() == 2, "Two orphaned groups after second deletion");

            boolean staleRejected = false;
            try {
                action("{\"action\":\"clearRecords\",\"revision\":\"" + revision + "\",\"announcementIds\":[\"" + expiredAnn + "\"],\"progressEventIds\":[\"" + deleted + "\"]}");
            } catch (IllegalArgumentException expected) {
                staleRejected = true;
            }
            check(staleRejected, "Stale revision must be rejected");
            check(preview().get("orphanedGroupCount").getAsInt() == 2, "Nothing cleared after stale reject");
            check(preview().get("expiredAnnouncementCount").getAsInt() == 1, "Expired announcement untouched after stale reject");

            // --- Section 3: an unchanged preview clears selected records. ---
            String revision2 = preview().get("revision").getAsString();
            action("{\"action\":\"clearRecords\",\"revision\":\"" + revision2 + "\",\"announcementIds\":[\"" + expiredAnn + "\"],\"progressEventIds\":[\"" + deleted + "\",\"" + deleted2 + "\"]}");
            JsonObject p2 = preview();
            check(p2.get("expiredAnnouncementCount").getAsInt() == 0, "Expired announcement cleared");
            check(p2.get("orphanedGroupCount").getAsInt() == 0, "Orphaned groups cleared");
            check(!hasAnnouncement("Expired"), "Expired announcement removed");
            check(hasAnnouncement("Published"), "Published announcement retained");
            check(hasAnnouncement("Draft"), "Draft announcement retained");
            check(progress.aggregateCounts(active)[0] == 1, "Active progress retained");
            check(progress.aggregateCounts(cancelled)[0] == 1, "Cancelled progress retained");
            check(progress.aggregateCounts(ended)[0] == 1, "Ended progress retained");
            check(progress.aggregateCounts(deleted)[0] == 0, "Deleted progress cleared");
            check(progress.aggregateCounts(deleted2)[0] == 0, "Second deleted progress cleared");

            // --- Section 4: consent withdrawal and leave-by-ID still work. ---
            check(progress.setRecapConsent(active, "p1", true), "Consent can still be set");
            check(progress.leave(active, "p1"), "Leave by ID still works");
            check(progress.aggregateCounts(active)[0] == 0, "Left the active event");

            // --- Section 5: a failed save preserves records. ---
            action("{\"action\":\"save\",\"title\":\"Expired3\",\"body\":\"old\",\"expiresAt\":" + (now + 60000) + "}");
            String expired3 = announcementIdByTitle("Expired3");
            action("{\"action\":\"publish\",\"id\":\"" + expired3 + "\"}");
            action("{\"action\":\"expire\",\"id\":\"" + expired3 + "\"}");
            progress.join("ghost", "p6", "Six");
            check(preview().get("expiredAnnouncementCount").getAsInt() == 1, "Fresh expired announcement present");
            check(preview().get("orphanedGroupCount").getAsInt() == 1, "Fresh orphaned group present");
            Files.copy(community, backupCommunity, StandardCopyOption.REPLACE_EXISTING);
            Files.copy(tours, backupTours, StandardCopyOption.REPLACE_EXISTING);

            // 5a: block the community file write path (store stays loaded in memory).
            Files.delete(community);
            Files.createDirectory(community);
            Files.writeString(community.resolve("blocker"), "x");
            boolean communitySaveFailed = false;
            try {
                action("{\"action\":\"clearRecords\",\"revision\":\"" + preview().get("revision").getAsString() + "\",\"announcementIds\":[\"" + expired3 + "\"],\"progressEventIds\":[]}");
            } catch (CommunityHub.CommunityStorageException expected) {
                communitySaveFailed = true;
            }
            check(communitySaveFailed, "Community save failure must surface");
            check(preview().get("expiredAnnouncementCount").getAsInt() == 1, "Community records unchanged after failed save");

            stopBoth();
            deleteTree(community);
            Files.copy(backupCommunity, community);
            restart(community, tours);
            check(preview().get("expiredAnnouncementCount").getAsInt() == 1, "Community records intact after restart");
            check(preview().get("orphanedGroupCount").getAsInt() == 1, "Progress intact after community restore");

            // 5b: block the progress file write path.
            Files.delete(tours);
            Files.createDirectory(tours);
            Files.writeString(tours.resolve("blocker"), "x");
            boolean progressSaveFailed = false;
            try {
                action("{\"action\":\"clearRecords\",\"revision\":\"" + preview().get("revision").getAsString() + "\",\"announcementIds\":[],\"progressEventIds\":[\"ghost\"]}");
            } catch (TourProgressStore.TourStorageException expected) {
                progressSaveFailed = true;
            }
            check(progressSaveFailed, "Progress save failure must surface");
            check(preview().get("orphanedGroupCount").getAsInt() == 1, "Progress records unchanged after failed save");

            stopBoth();
            deleteTree(tours);
            Files.copy(backupTours, tours);
            restart(community, tours);
            check(preview().get("orphanedGroupCount").getAsInt() == 1, "Progress records intact after restart");
            check(preview().get("expiredAnnouncementCount").getAsInt() == 1, "Community records intact after progress restore");

            // --- Section 6: an unloaded event store classifies nothing as orphaned. ---
            stopBoth();
            Files.writeString(community, "{broken");
            restart(community, tours);
            JsonObject p3 = preview();
            check(!p3.get("available").getAsBoolean(), "Preview unavailable when community storage failed to load");
            check(p3.get("orphanedGroupCount").isJsonNull(), "Orphaned count null when event store did not load");
            check(p3.get("expiredAnnouncementCount").isJsonNull(), "Expired count null when event store did not load");
            boolean clearRejected = false;
            try {
                action("{\"action\":\"clearRecords\",\"revision\":\"any\",\"announcementIds\":[],\"progressEventIds\":[\"ghost\"]}");
            } catch (CommunityHub.CommunityStorageException expected) {
                clearRejected = true;
            }
            check(clearRejected, "Clear must be rejected when storage is unavailable");

            System.out.println("Community clear checks passed");
        } finally {
            stopBoth();
            deleteTree(dir);
        }
    }
}
