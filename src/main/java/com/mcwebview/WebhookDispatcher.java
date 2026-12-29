package com.mcwebview;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.TimeUnit;

/**
 * Bounded, synchronized priority dispatcher for webhook jobs.
 *
 * Lanes are drained in ALERT, EVENT, CHAT order with FIFO ordering inside each lane.
 * Total capacity is shared across all lanes. When full, only the oldest CHAT job may
 * be evicted to make room for a new job; EVENT and ALERT jobs are never evicted.
 */
final class WebhookDispatcher<T> {
    enum Lane {
        ALERT,
        EVENT,
        CHAT
    }

    record OfferResult<T>(boolean accepted, T evicted) {
        static <T> OfferResult<T> rejected() {
            return new OfferResult<>(false, null);
        }

        static <T> OfferResult<T> accepted(T evicted) {
            return new OfferResult<>(true, evicted);
        }
    }

    private final int capacity;
    private final Deque<T> alerts = new ArrayDeque<>();
    private final Deque<T> events = new ArrayDeque<>();
    private final Deque<T> chats = new ArrayDeque<>();
    private boolean closed = false;

    WebhookDispatcher(int capacity) {
        if (capacity <= 0) {
            throw new IllegalArgumentException("capacity must be positive");
        }
        this.capacity = capacity;
    }

    synchronized int capacity() {
        return capacity;
    }

    synchronized int size() {
        return alerts.size() + events.size() + chats.size();
    }

    synchronized int laneSize(Lane lane) {
        Objects.requireNonNull(lane, "lane");
        return switch (lane) {
            case ALERT -> alerts.size();
            case EVENT -> events.size();
            case CHAT -> chats.size();
        };
    }

    synchronized boolean isClosed() {
        return closed;
    }

    synchronized void open() {
        closed = false;
    }

    synchronized void close() {
        closed = true;
        notifyAll();
    }

    synchronized OfferResult<T> offer(Lane lane, T item) {
        Objects.requireNonNull(lane, "lane");
        Objects.requireNonNull(item, "item");
        if (closed) {
            return OfferResult.rejected();
        }
        T evicted = null;
        if (size() >= capacity) {
            T oldestChat = chats.pollFirst();
            if (oldestChat == null) {
                return OfferResult.rejected();
            }
            evicted = oldestChat;
        }
        enqueue(lane, item);
        notifyAll();
        return OfferResult.accepted(evicted);
    }

    synchronized T poll() {
        return pollLocked();
    }

    synchronized T poll(long timeout, TimeUnit unit) throws InterruptedException {
        Objects.requireNonNull(unit, "unit");
        long remainingNanos = unit.toNanos(Math.max(0L, timeout));
        while (true) {
            T item = pollLocked();
            if (item != null) {
                return item;
            }
            if (closed || remainingNanos <= 0L) {
                return null;
            }
            long start = System.nanoTime();
            TimeUnit.NANOSECONDS.timedWait(this, remainingNanos);
            long elapsed = System.nanoTime() - start;
            remainingNanos = elapsed >= remainingNanos ? 0L : remainingNanos - elapsed;
        }
    }

    synchronized boolean remove(T item) {
        if (item == null) {
            return false;
        }
        if (alerts.remove(item)) {
            return true;
        }
        if (events.remove(item)) {
            return true;
        }
        return chats.remove(item);
    }

    synchronized List<T> drainAll() {
        List<T> drained = new ArrayList<>(size());
        drained.addAll(alerts);
        drained.addAll(events);
        drained.addAll(chats);
        alerts.clear();
        events.clear();
        chats.clear();
        return drained;
    }

    synchronized List<T> closeAndDrain() {
        close();
        return drainAll();
    }

    private void enqueue(Lane lane, T item) {
        switch (lane) {
            case ALERT -> alerts.addLast(item);
            case EVENT -> events.addLast(item);
            case CHAT -> chats.addLast(item);
        }
    }

    private T pollLocked() {
        T item = alerts.pollFirst();
        if (item != null) {
            return item;
        }
        item = events.pollFirst();
        if (item != null) {
            return item;
        }
        return chats.pollFirst();
    }
}
