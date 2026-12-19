package com.mcwebview;

import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.BooleanSupplier;

/** Admin-only observations tied to a single live connection. */
final class PlayerSessions {
    static final long WINDOW_MS = 600_000;
    private static final int MAX_SESSIONS = 512;
    private static final int MAX_POINTS = 120;
    private static final int MAX_CHANGES = 32;
    record Point(long ts, int ping, double mspt) {}
    record DimensionChange(long ts, String from, String to) {}
    record Timeline(long observedAt, Long connectedAt, String initialDimension, String dimension,
                    long serverTime, List<Point> points, List<DimensionChange> changes) {}

    private static final class Session {
        final Object connection;
        final long observedAt;
        final Long connectedAt;
        final String initialDimension;
        final ArrayDeque<Point> points = new ArrayDeque<>();
        final ArrayDeque<DimensionChange> changes = new ArrayDeque<>();
        String dimension;

        Session(Object connection, long now, boolean joined, String dimension) {
            this.connection = connection;
            observedAt = now;
            connectedAt = joined ? now : null;
            initialDimension = this.dimension = dimension;
        }
    }

    private final Map<UUID, Session> sessions = new HashMap<>();
    private volatile boolean enabled;

    boolean enabled() {
        return enabled;
    }

    synchronized void configure(boolean enabled) {
        this.enabled = enabled;
        if (!enabled) sessions.clear();
    }

    synchronized void joined(UUID uuid, Object connection, long now, String dimension) {
        if (enabled && (sessions.containsKey(uuid) || sessions.size() < MAX_SESSIONS)) {
            sessions.put(uuid, new Session(connection, now, true, dimension));
        }
    }

    synchronized void disconnected(UUID uuid, Object connection) {
        Session session = sessions.get(uuid);
        if (session != null && session.connection == connection) sessions.remove(uuid);
    }

    synchronized void changedDimension(UUID uuid, Object connection, long now, String dimension) {
        Session session = sessions.get(uuid);
        if (session != null && session.connection == connection) recordDimension(session, now, dimension);
    }

    synchronized void sample(UUID uuid, Object connection, BooleanSupplier open, long now,
                             String dimension, int ping, double mspt) {
        if (!enabled) return;
        Session session = sessions.get(uuid);
        if (session == null || session.connection != connection) {
            if ((session == null && sessions.size() >= MAX_SESSIONS) || !open.getAsBoolean()) return;
            session = new Session(connection, now, false, dimension);
            sessions.put(uuid, session);
        }
        recordDimension(session, now, dimension);
        session.points.addLast(new Point(now, Math.max(0, ping), mspt));
        prune(session, now);
    }

    private static void recordDimension(Session session, long now, String dimension) {
        if (session.dimension.equals(dimension)) return;
        session.changes.addLast(new DimensionChange(now, session.dimension, dimension));
        if (session.changes.size() > MAX_CHANGES) session.changes.removeFirst();
        session.dimension = dimension;
    }

    private static void prune(Session session, long now) {
        while (!session.points.isEmpty() && (session.points.size() > MAX_POINTS
            || now - session.points.getFirst().ts() > WINDOW_MS)) session.points.removeFirst();
    }

    synchronized Timeline timeline(UUID uuid, long now) {
        Session session = sessions.get(uuid);
        if (session == null) return null;
        prune(session, now);
        return new Timeline(session.observedAt, session.connectedAt, session.initialDimension, session.dimension,
            now, List.copyOf(session.points), List.copyOf(session.changes));
    }
}
