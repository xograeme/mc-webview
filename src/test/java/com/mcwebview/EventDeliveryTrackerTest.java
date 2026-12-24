package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class EventDeliveryTrackerTest {

    @Test
    void evictsOldestEntriesBeyondMaxRecent() {
        EventDeliveryTracker tracker = new EventDeliveryTracker();
        int total = EventDeliveryTracker.MAX_RECENT + 6;
        for (int i = 1; i <= total; i++) {
            EventDeliveryTracker.Entry entry = tracker.recordQueued("publish", "Notice " + i);
            tracker.markAccepted(entry, 204);
        }

        JsonObject json = tracker.toJson(0, 64);
        JsonArray recent = json.getAsJsonArray("recent");
        assertEquals(EventDeliveryTracker.MAX_RECENT, recent.size());
        // Most recent first.
        assertEquals("Notice " + total, recent.get(0).getAsJsonObject().get("label").getAsString());
        assertEquals("Notice 7", recent.get(recent.size() - 1).getAsJsonObject().get("label").getAsString());
        assertEquals(EventDeliveryTracker.MAX_RECENT, json.getAsJsonObject("counts").get("accepted").getAsInt());
    }

    @Test
    void tracksAllStatusCountsAndQueueFullDrops() {
        EventDeliveryTracker tracker = new EventDeliveryTracker();

        tracker.recordQueued("publish", "Still Queued");
        EventDeliveryTracker.Entry accepted = tracker.recordQueued("remind", "Accepted");
        tracker.markAttempt(accepted);
        tracker.markAccepted(accepted, 204);

        EventDeliveryTracker.Entry rejected = tracker.recordQueued("cancel", "Rejected");
        tracker.markAttempt(rejected);
        tracker.markRejected(rejected, 429, 15, "Rate limited");

        EventDeliveryTracker.Entry fullDrop = tracker.recordRejectedImmediate("publish", "Overflow", "Queue is full");
        tracker.markRejectedQueueFull(fullDrop, "Queue is full");

        EventDeliveryTracker.Entry suppressed = tracker.recordQueued("remind", "Suppressed");
        tracker.markSuppressed(suppressed, "Event cancelled");

        EventDeliveryTracker.Entry unknown = tracker.recordQueued("test", "Unknown");
        tracker.markUnknown(unknown, "Timed out");

        JsonObject json = tracker.toJson(64, 64);
        assertEquals(64, json.get("queueDepth").getAsInt());
        assertEquals(64, json.get("queueCapacity").getAsInt());
        assertTrue(json.get("queueFull").getAsBoolean());
        assertEquals(1L, json.get("queueFullDrops").getAsLong());

        JsonObject counts = json.getAsJsonObject("counts");
        assertEquals(1, counts.get("queued").getAsInt());
        assertEquals(1, counts.get("accepted").getAsInt());
        assertEquals(2, counts.get("rejected").getAsInt());
        assertEquals(1, counts.get("suppressed").getAsInt());
        assertEquals(1, counts.get("unknown").getAsInt());

        tracker.markAllQueuedUnknown("Server stopped");
        JsonObject afterStop = tracker.toJson(0, 64);
        assertEquals(0, afterStop.getAsJsonObject("counts").get("queued").getAsInt());
        assertEquals(2, afterStop.getAsJsonObject("counts").get("unknown").getAsInt());
        assertFalse(afterStop.get("queueFull").getAsBoolean());
    }

    @Test
    void redactsAndSanitizesLabelsAndKinds() {
        String syntheticWebhook = "https://discord.com/api/" + "webhooks/123/secret";
        String raw = "\u00a7a\u00a7lTitle\twith\n" + syntheticWebhook + " www.example.org "
            + "X".repeat(120);
        String cleaned = EventDeliveryTracker.sanitizeLabel(raw);
        assertTrue(cleaned.length() <= EventDeliveryTracker.MAX_LABEL_LENGTH);
        assertFalse(cleaned.contains("\u00a7"));
        assertFalse(cleaned.contains("https://"));
        assertFalse(cleaned.contains("www."));
        assertFalse(cleaned.contains("secret"));
        assertFalse(cleaned.contains("\n"));
        assertFalse(cleaned.contains("\t"));
        assertTrue(cleaned.startsWith("Title with X"));

        assertEquals("Event notice", EventDeliveryTracker.sanitizeLabel(null));
        assertEquals("Event notice", EventDeliveryTracker.sanitizeLabel("https://only-url.example/token"));
        assertEquals("publish", EventDeliveryTracker.sanitizeKind(" PUBLISH "));
        assertEquals("event", EventDeliveryTracker.sanitizeKind("unknown_kind"));
        assertEquals("event", EventDeliveryTracker.sanitizeKind(null));

        EventDeliveryTracker tracker = new EventDeliveryTracker();
        tracker.recordQueued("custom", raw);
        String serialized = tracker.toJson(0, 64).toString();
        assertFalse(serialized.contains("discord.com"));
        assertFalse(serialized.contains("webhooks"));
        assertFalse(serialized.contains("secret"));
        assertTrue(serialized.contains("\"kind\":\"event\""));

        JsonObject empty = EventDeliveryTracker.emptyJson(64);
        assertEquals(0, empty.get("queueDepth").getAsInt());
        assertEquals(64, empty.get("queueCapacity").getAsInt());
        assertFalse(empty.get("queueFull").getAsBoolean());
        assertEquals(0, empty.getAsJsonArray("recent").size());
    }
}
