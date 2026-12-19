package com.mcwebview;

import java.util.ArrayDeque;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.concurrent.TimeUnit;

/** Observes chunk callbacks. Queries use only recorded coordinates. */
final class ChunkActivity {
    static final int WINDOW_SECONDS = 300;
    private static final long WINDOW = TimeUnit.SECONDS.toNanos(WINDOW_SECONDS);
    private static final int MAX_EVENTS = 32_768;
    private static final int MAX_CELLS = 4096;
    record Position(int x, int z) {}
    private record Event(long time, String dimension, Position position, boolean load) {}
    record Cell(int x, int z, int loads, int unloads) {}
    record Snapshot(int windowSeconds, boolean limited, List<Cell> cells) {}

    private final ArrayDeque<Event> events = new ArrayDeque<>();
    private Long lastEviction;
    private volatile boolean enabled;

    synchronized void configure(boolean enabled) {
        if (this.enabled == enabled) return;
        this.enabled = enabled;
        events.clear();
        lastEviction = null;
    }

    void record(String dimension, int x, int z, boolean load) {
        if (enabled) record(dimension, new Position(x, z), load, System.nanoTime());
    }

    synchronized void record(String dimension, Position position, boolean load, long now) {
        if (!enabled) return;
        // Callback threads can reach the lock in a different order from their timestamp.
        if (!events.isEmpty()) now = Math.max(now, events.getLast().time());
        expire(now);
        if (events.size() == MAX_EVENTS) lastEviction = events.removeFirst().time();
        events.addLast(new Event(now, dimension, position, load));
    }

    Snapshot snapshot(String dimension, long now) {
        List<Event> copy;
        boolean overflow;
        synchronized (this) {
            expire(now);
            copy = List.copyOf(events);
            overflow = lastEviction != null && now - lastEviction < WINDOW;
        }
        var counts = new HashMap<Position, int[]>();
        for (Event event : copy) {
            if (!dimension.equals(event.dimension())) continue;
            int[] pair = counts.computeIfAbsent(event.position(), ignored -> new int[2]);
            pair[event.load() ? 0 : 1]++;
        }
        boolean limited = counts.size() > MAX_CELLS || overflow;
        List<Cell> cells = counts.entrySet().stream()
            .map(e -> new Cell(e.getKey().x(), e.getKey().z(), e.getValue()[0], e.getValue()[1]))
            .sorted(Comparator.<Cell>comparingInt(cell -> cell.loads() + cell.unloads()).reversed()
                .thenComparingInt(Cell::x).thenComparingInt(Cell::z))
            .limit(MAX_CELLS).toList();
        return new Snapshot(WINDOW_SECONDS, limited, cells);
    }

    private void expire(long now) {
        while (!events.isEmpty() && now - events.getFirst().time() >= WINDOW) events.removeFirst();
    }
}
