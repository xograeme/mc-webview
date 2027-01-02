package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** Bounded, redacted in-memory delivery status tracker for one webhook lane. */
final class EventDeliveryTracker {
    static final int MAX_RECENT = 24;
    static final int MAX_LABEL_LENGTH = 80;

    private static final Pattern FORMATTING_CODES = Pattern.compile("§[0-9a-fk-orA-FK-OR]");
    private static final Pattern URL_PATTERN = Pattern.compile("(?i)(?:https?://|www\\.)\\S+");
    private static final Pattern CONTROL_CHARS = Pattern.compile("[\\p{Cntrl}]+");
    private static final Pattern MULTI_SPACE = Pattern.compile("\\s+");
    private static final Set<String> VALID_KINDS = Set.of("publish", "reschedule", "cancel", "remind", "test", "chat", "alert");

    enum Status {
        QUEUED("queued"),
        ACCEPTED("accepted"),
        REJECTED("rejected"),
        SUPPRESSED("suppressed"),
        UNKNOWN("unknown");

        final String wire;

        Status(String wire) {
            this.wire = wire;
        }
    }

    static final class Entry {
        final String id;
        final String kind;
        final String label;
        final long createdAt;

        Status status;
        String reason;
        Integer httpStatus;
        Integer retryAfterSec;
        int attempts;
        long updatedAt;

        private Entry(String id, String kind, String label, Status status, String reason, long now) {
            this.id = id;
            this.kind = kind;
            this.label = label;
            this.status = status;
            this.reason = reason;
            this.createdAt = now;
            this.updatedAt = now;
        }
    }

    private final Deque<Entry> recent = new ArrayDeque<>(MAX_RECENT);
    private long nextSeq = 1L;
    private long queueFullDrops = 0L;

    synchronized Entry recordQueued(String kind, String label) {
        long now = System.currentTimeMillis();
        Entry entry = new Entry(
            "d-" + nextSeq++,
            sanitizeKind(kind),
            sanitizeLabel(label),
            Status.QUEUED,
            "Queued for delivery",
            now
        );
        appendEntry(entry);
        return entry;
    }

    synchronized Entry recordRejectedImmediate(String kind, String label, String reason) {
        long now = System.currentTimeMillis();
        Entry entry = new Entry(
            "d-" + nextSeq++,
            sanitizeKind(kind),
            sanitizeLabel(label),
            Status.REJECTED,
            reason,
            now
        );
        appendEntry(entry);
        return entry;
    }

    synchronized void markRejectedQueueFull(Entry entry, String reason) {
        queueFullDrops++;
        markRejected(entry, null, null, reason);
    }

    synchronized void markAttempt(Entry entry) {
        if (entry == null) return;
        entry.attempts++;
        entry.updatedAt = System.currentTimeMillis();
    }

    synchronized void markAccepted(Entry entry, int httpStatus) {
        if (entry == null) return;
        entry.status = Status.ACCEPTED;
        entry.httpStatus = httpStatus;
        entry.retryAfterSec = null;
        entry.reason = "alert".equals(entry.kind) ? "Accepted by receiver" : "Accepted by Discord";
        entry.updatedAt = System.currentTimeMillis();
    }

    synchronized void markRejected(Entry entry, Integer httpStatus, Integer retryAfterSec, String reason) {
        if (entry == null) return;
        entry.status = Status.REJECTED;
        entry.httpStatus = httpStatus;
        entry.retryAfterSec = retryAfterSec;
        entry.reason = reason;
        entry.updatedAt = System.currentTimeMillis();
    }

    synchronized void markSuppressed(Entry entry, String reason) {
        if (entry == null) return;
        entry.status = Status.SUPPRESSED;
        entry.reason = reason;
        entry.updatedAt = System.currentTimeMillis();
    }

    synchronized void markUnknown(Entry entry, String reason) {
        if (entry == null) return;
        entry.status = Status.UNKNOWN;
        entry.reason = reason;
        entry.updatedAt = System.currentTimeMillis();
    }

    synchronized void markAllQueuedUnknown(String reason) {
        long now = System.currentTimeMillis();
        for (Entry entry : recent) {
            if (entry.status == Status.QUEUED) {
                entry.status = Status.UNKNOWN;
                entry.reason = reason;
                entry.updatedAt = now;
            }
        }
    }

    synchronized JsonObject toJson(int queueDepth, int queueCapacity) {
        int queued = 0;
        int accepted = 0;
        int rejected = 0;
        int suppressed = 0;
        int unknown = 0;

        List<Entry> snapshot = new ArrayList<>(recent);
        JsonArray recentArray = new JsonArray();
        for (int i = snapshot.size() - 1; i >= 0; i--) {
            Entry entry = snapshot.get(i);
            switch (entry.status) {
                case QUEUED -> queued++;
                case ACCEPTED -> accepted++;
                case REJECTED -> rejected++;
                case SUPPRESSED -> suppressed++;
                case UNKNOWN -> unknown++;
            }
            recentArray.add(entryToJson(entry));
        }

        JsonObject counts = new JsonObject();
        counts.addProperty("queued", queued);
        counts.addProperty("accepted", accepted);
        counts.addProperty("rejected", rejected);
        counts.addProperty("suppressed", suppressed);
        counts.addProperty("unknown", unknown);

        JsonObject root = new JsonObject();
        root.addProperty("queueDepth", queueDepth);
        root.addProperty("queueCapacity", queueCapacity);
        root.addProperty("queueFull", queueDepth >= queueCapacity);
        root.addProperty("queueFullDrops", queueFullDrops);
        root.add("counts", counts);
        root.add("recent", recentArray);
        return root;
    }

    static JsonObject emptyJson(int queueCapacity) {
        JsonObject counts = new JsonObject();
        counts.addProperty("queued", 0);
        counts.addProperty("accepted", 0);
        counts.addProperty("rejected", 0);
        counts.addProperty("suppressed", 0);
        counts.addProperty("unknown", 0);

        JsonObject root = new JsonObject();
        root.addProperty("queueDepth", 0);
        root.addProperty("queueCapacity", queueCapacity);
        root.addProperty("queueFull", false);
        root.addProperty("queueFullDrops", 0L);
        root.add("counts", counts);
        root.add("recent", new JsonArray());
        return root;
    }

    private void appendEntry(Entry entry) {
        while (recent.size() >= MAX_RECENT) {
            recent.pollFirst();
        }
        recent.addLast(entry);
    }

    private static JsonObject entryToJson(Entry entry) {
        JsonObject obj = new JsonObject();
        obj.addProperty("id", entry.id);
        obj.addProperty("kind", entry.kind);
        obj.addProperty("label", entry.label);
        obj.addProperty("status", entry.status.wire);
        obj.addProperty("reason", entry.reason);
        if (entry.httpStatus != null) {
            obj.addProperty("httpStatus", entry.httpStatus);
        } else {
            obj.add("httpStatus", JsonNull.INSTANCE);
        }
        if (entry.retryAfterSec != null) {
            obj.addProperty("retryAfterSec", entry.retryAfterSec);
        } else {
            obj.add("retryAfterSec", JsonNull.INSTANCE);
        }
        obj.addProperty("attempts", entry.attempts);
        obj.addProperty("createdAt", entry.createdAt);
        obj.addProperty("updatedAt", entry.updatedAt);
        return obj;
    }

    static boolean isResendableFailure(String wireStatus) {
        return Status.REJECTED.wire.equals(wireStatus);
    }

    static String resendBlockReason(String wireStatus, boolean recorded, boolean alreadyClaimed,
                                    boolean currentlyEligible) {
        if (!recorded) {
            return "Event notice is not eligible for manual resend";
        }
        if (Status.QUEUED.wire.equals(wireStatus)) {
            return "Event notice is still pending";
        }
        if (Status.ACCEPTED.wire.equals(wireStatus)) {
            return "Event notice was already delivered";
        }
        if (Status.SUPPRESSED.wire.equals(wireStatus)) {
            return "Event notice was suppressed";
        }
        if (!isResendableFailure(wireStatus)) {
            return "Event notice is not eligible for manual resend";
        }
        if (alreadyClaimed) {
            return "Event notice has already been resent";
        }
        if (!currentlyEligible) {
            return "Event notice is no longer eligible";
        }
        return null;
    }

    /** Tracks event notice metadata and one-shot manual resend claims by delivery entry id. */
    static final class ResendLedger {
        static final class Record {
            final String eventId;
            final String noticeKind;
            final long startsAt;
            final long eventUpdatedAt;
            final String resendOf;
            boolean claimed;

            private Record(String eventId, String noticeKind, long startsAt, long eventUpdatedAt, String resendOf) {
                this.eventId = eventId;
                this.noticeKind = noticeKind;
                this.startsAt = startsAt;
                this.eventUpdatedAt = eventUpdatedAt;
                this.resendOf = resendOf;
            }
        }

        private final Map<String, Record> records = new HashMap<>();

        synchronized Record register(String entryId, String eventId, String noticeKind, long startsAt,
                                     long eventUpdatedAt, String resendOf) {
            if (entryId == null || entryId.isBlank() || eventId == null || noticeKind == null) return null;
            Record record = new Record(eventId, noticeKind, startsAt, eventUpdatedAt, resendOf);
            records.put(entryId, record);
            return record;
        }

        synchronized Record get(String entryId) {
            return entryId == null ? null : records.get(entryId);
        }

        synchronized boolean isClaimed(String entryId) {
            Record record = get(entryId);
            return record != null && record.claimed;
        }

        synchronized Record claim(String entryId) {
            Record record = get(entryId);
            if (record == null || record.claimed) return null;
            record.claimed = true;
            return record;
        }

        synchronized void release(String entryId) {
            Record record = get(entryId);
            if (record != null) record.claimed = false;
        }

        synchronized void prune(Set<String> liveEntryIds) {
            records.keySet().retainAll(liveEntryIds);
        }

        synchronized void clear() {
            records.clear();
        }
    }

    static String sanitizeKind(String raw) {
        if (raw == null || raw.isBlank()) {
            return "event";
        }
        String normalized = raw.trim().toLowerCase(Locale.ROOT);
        return VALID_KINDS.contains(normalized) ? normalized : "event";
    }

    static String sanitizeLabel(String raw) {
        if (raw == null) {
            return "Event notice";
        }
        String cleaned = FORMATTING_CODES.matcher(raw).replaceAll("");
        cleaned = URL_PATTERN.matcher(cleaned).replaceAll("");
        cleaned = CONTROL_CHARS.matcher(cleaned).replaceAll(" ");
        cleaned = MULTI_SPACE.matcher(cleaned).replaceAll(" ").trim();
        if (cleaned.isEmpty()) {
            return "Event notice";
        }
        return cleaned.length() <= MAX_LABEL_LENGTH ? cleaned : cleaned.substring(0, MAX_LABEL_LENGTH);
    }
}
