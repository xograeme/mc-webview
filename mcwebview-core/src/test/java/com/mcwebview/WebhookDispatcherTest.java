package com.mcwebview;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.mcwebview.WebhookDispatcher.Lane;
import com.mcwebview.WebhookDispatcher.OfferResult;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

class WebhookDispatcherTest {
    private static final int CAPACITY = 64;

    @Test
    void hundredChatMessagesKeepLatestSixtyFourInFifoOrder() {
        WebhookDispatcher<String> dispatcher = new WebhookDispatcher<>(CAPACITY);
        for (int i = 0; i < 100; i++) {
            OfferResult<String> result = dispatcher.offer(Lane.CHAT, "c" + i);
            assertTrue(result.accepted());
            assertEquals(i < CAPACITY ? null : "c" + (i - CAPACITY), result.evicted());
            assertEquals(Math.min(i + 1, CAPACITY), dispatcher.size());
        }
        assertEquals(CAPACITY, dispatcher.size());
        assertEquals(CAPACITY, dispatcher.laneSize(Lane.CHAT));

        List<String> drained = new ArrayList<>();
        String item;
        while ((item = dispatcher.poll()) != null) {
            drained.add(item);
        }
        List<String> expected = new ArrayList<>();
        for (int i = 36; i < 100; i++) {
            expected.add("c" + i);
        }
        assertEquals(expected, drained);
    }

    @Test
    void eventsEvictOnlyOldestChatAndKeepFifo() {
        WebhookDispatcher<String> dispatcher = new WebhookDispatcher<>(CAPACITY);
        for (int i = 0; i < 100; i++) {
            dispatcher.offer(Lane.CHAT, "c" + i);
        }
        for (int i = 0; i < 10; i++) {
            OfferResult<String> result = dispatcher.offer(Lane.EVENT, "e" + i);
            assertTrue(result.accepted());
            assertEquals("c" + (36 + i), result.evicted());
        }
        assertEquals(CAPACITY, dispatcher.size());
        assertEquals(10, dispatcher.laneSize(Lane.EVENT));
        assertEquals(54, dispatcher.laneSize(Lane.CHAT));

        for (int i = 0; i < 10; i++) {
            assertEquals("e" + i, dispatcher.poll());
        }
        for (int i = 46; i < 100; i++) {
            assertEquals("c" + i, dispatcher.poll());
        }
        assertNull(dispatcher.poll());
    }

    @Test
    void sixtyFourEventsFitAndAreNeverEvicted() {
        WebhookDispatcher<String> dispatcher = new WebhookDispatcher<>(CAPACITY);
        for (int i = 0; i < CAPACITY; i++) {
            OfferResult<String> result = dispatcher.offer(Lane.EVENT, "e" + i);
            assertTrue(result.accepted());
            assertNull(result.evicted());
        }
        assertEquals(CAPACITY, dispatcher.size());
        assertEquals(CAPACITY, dispatcher.laneSize(Lane.EVENT));

        OfferResult<String> extraEvent = dispatcher.offer(Lane.EVENT, "e-extra");
        assertFalse(extraEvent.accepted());
        assertNull(extraEvent.evicted());
        OfferResult<String> chat = dispatcher.offer(Lane.CHAT, "chat");
        assertFalse(chat.accepted());
        OfferResult<String> alert = dispatcher.offer(Lane.ALERT, "alert");
        assertFalse(alert.accepted());
        assertEquals(CAPACITY, dispatcher.size());
        assertEquals(CAPACITY, dispatcher.laneSize(Lane.EVENT));

        for (int i = 0; i < CAPACITY; i++) {
            assertEquals("e" + i, dispatcher.poll());
        }
        assertNull(dispatcher.poll());
    }

    @Test
    void alertsDrainBeforeEventsBeforeChatAndFifoWithinLane() {
        WebhookDispatcher<String> dispatcher = new WebhookDispatcher<>(CAPACITY);
        dispatcher.offer(Lane.CHAT, "c0");
        dispatcher.offer(Lane.CHAT, "c1");
        dispatcher.offer(Lane.EVENT, "e0");
        dispatcher.offer(Lane.EVENT, "e1");
        dispatcher.offer(Lane.ALERT, "a0");
        dispatcher.offer(Lane.ALERT, "a1");

        assertEquals("a0", dispatcher.poll());
        assertEquals("a1", dispatcher.poll());
        assertEquals("e0", dispatcher.poll());
        assertEquals("e1", dispatcher.poll());
        assertEquals("c0", dispatcher.poll());
        assertEquals("c1", dispatcher.poll());
        assertNull(dispatcher.poll());
    }

    @Test
    void alertEvictsOldestChatWhenQueueFull() {
        WebhookDispatcher<String> dispatcher = new WebhookDispatcher<>(CAPACITY);
        for (int i = 0; i < CAPACITY; i++) {
            dispatcher.offer(Lane.CHAT, "c" + i);
        }
        OfferResult<String> result = dispatcher.offer(Lane.ALERT, "a0");
        assertTrue(result.accepted());
        assertEquals("c0", result.evicted());
        assertEquals(CAPACITY, dispatcher.size());
        assertEquals(1, dispatcher.laneSize(Lane.ALERT));
        assertEquals(63, dispatcher.laneSize(Lane.CHAT));

        assertEquals("a0", dispatcher.poll());
        for (int i = 1; i < CAPACITY; i++) {
            assertEquals("c" + i, dispatcher.poll());
        }
        assertNull(dispatcher.poll());
    }

    @Test
    void closeRejectsOffersAndDrainIsPriorityOrdered() throws InterruptedException {
        WebhookDispatcher<String> dispatcher = new WebhookDispatcher<>(CAPACITY);
        assertTrue(dispatcher.offer(Lane.CHAT, "c0").accepted());
        assertTrue(dispatcher.offer(Lane.EVENT, "e0").accepted());
        assertTrue(dispatcher.offer(Lane.ALERT, "a0").accepted());

        dispatcher.close();
        assertTrue(dispatcher.isClosed());
        assertEquals(OfferResult.rejected(), dispatcher.offer(Lane.ALERT, "late"));
        assertEquals(OfferResult.rejected(), dispatcher.offer(Lane.CHAT, "late"));

        assertEquals(List.of("a0", "e0", "c0"), dispatcher.drainAll());
        assertEquals(0, dispatcher.size());
        assertNull(dispatcher.poll());
        assertNull(dispatcher.poll(1, TimeUnit.SECONDS));

        dispatcher.open();
        assertTrue(dispatcher.offer(Lane.CHAT, "new").accepted());
        assertEquals("new", dispatcher.poll(1, TimeUnit.SECONDS));
        assertNull(dispatcher.poll(0, TimeUnit.MILLISECONDS));
    }

    @Test
    void closeAndDrainReturnsQueuedItemsAndRemoveTargetsExactJob() {
        WebhookDispatcher<Integer> dispatcher = new WebhookDispatcher<>(CAPACITY);
        dispatcher.offer(Lane.CHAT, 1);
        dispatcher.offer(Lane.CHAT, 2);
        dispatcher.offer(Lane.EVENT, 3);
        assertTrue(dispatcher.remove(1));
        assertFalse(dispatcher.remove(999));
        assertEquals(List.of(3, 2), dispatcher.closeAndDrain());
        assertTrue(dispatcher.isClosed());
        assertEquals(0, dispatcher.size());
    }
    @org.junit.jupiter.api.Test
    void chatFloodCannotEvictAwaitingAlertsOrNotices() {
        var queue = new WebhookDispatcher<String>(64);
        queue.offer(WebhookDispatcher.Lane.EVENT, "notice");
        queue.offer(WebhookDispatcher.Lane.ALERT, "alert");
        for (int i = 0; i < 100; i++) queue.offer(WebhookDispatcher.Lane.CHAT, "chat-" + i);
        var jobs = queue.drainAll();
        org.junit.jupiter.api.Assertions.assertEquals(64, jobs.size());
        org.junit.jupiter.api.Assertions.assertEquals("alert", jobs.get(0));
        org.junit.jupiter.api.Assertions.assertEquals("notice", jobs.get(1));
        org.junit.jupiter.api.Assertions.assertEquals("chat-38", jobs.get(2));
    }
}
