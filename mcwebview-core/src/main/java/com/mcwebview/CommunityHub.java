package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonIOException;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/**
 * Per-world optional Community Hub state. Drafts stay private: only explicitly
 * published, unexpired announcements and existing featured collections are
 * included in the public JSON payload.
 */
public final class CommunityHub {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcwebview");
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    private static final long MAX_FILE_BYTES = 1024L * 1024L;
    private static final long MAX_EXPIRY_MILLIS = 253_402_300_799_999L; // End of 9999 in UTC.

    public static final int MAX_ANNOUNCEMENTS = 50;
    public static final int MAX_FEATURED_COLLECTIONS = 8;
    public static final int MAX_TITLE_LENGTH = 80;
    public static final int MAX_BODY_LENGTH = 2000;
    private static final int MAX_ID_LENGTH = 80;
    private static final int MAX_COLLECTION_ID_LENGTH = 128;

    public static final int MAX_EVENTS = 50;
    private static final int MAX_EVENT_TITLE_LENGTH = 80;
    private static final int MAX_EVENT_DESCRIPTION_LENGTH = 1000;
    private static final int MAX_CLUE_LENGTH = 300;
    private static final int MIN_ROUTE_STOPS = 2;
    private static final int MAX_ROUTE_STOPS = 20;

    public record Announcement(String id, String title, String body, long publishedAt, long expiresAt) {}

    public record CollectionInfo(String id, String name) {}

    public record PinInfo(
        String id,
        String name,
        String category,
        String dimension,
        int x,
        int y,
        int z,
        int radius
    ) {}

    public interface WaypointCatalog {
        List<CollectionInfo> collections();
        List<PinInfo> pins();

        static WaypointCatalog empty() {
            return new WaypointCatalog() {
                public List<CollectionInfo> collections() { return List.of(); }
                public List<PinInfo> pins() { return List.of(); }
            };
        }

        static WaypointCatalog of(List<CollectionInfo> collections, List<PinInfo> pins) {
            List<CollectionInfo> safeCollections = collections == null
                ? List.of()
                : java.util.Collections.unmodifiableList(new ArrayList<>(collections));
            List<PinInfo> safePins = pins == null
                ? List.of()
                : java.util.Collections.unmodifiableList(new ArrayList<>(pins));
            return new WaypointCatalog() {
                public List<CollectionInfo> collections() { return safeCollections; }
                public List<PinInfo> pins() { return safePins; }
            };
        }

        static WaypointCatalog fromPinStore(PinStore pinStore) {
            if (pinStore == null) {
                return empty();
            }
            return new WaypointCatalog() {
                public List<CollectionInfo> collections() {
                    return pinStore.collections.list().stream()
                        .map(collection -> new CollectionInfo(collection.id(), collection.name()))
                        .toList();
                }

                public List<PinInfo> pins() {
                    return pinStore.listPins(null).stream()
                        .map(pin -> new PinInfo(
                            pin.id(),
                            pin.name(),
                            pin.category(),
                            pin.dimension(),
                            pin.x(),
                            pin.y(),
                            pin.z(),
                            pin.radius()
                        ))
                        .toList();
                }
            };
        }
    }

    public record MapEvent(
        String id,
        String title,
        String description,
        long startsAt,
        long endsAt,
        String targetType,
        String areaPinId,
        List<String> routePinIds,
        long publishedAt,
        long cancelledAt,
        long updatedAt,
        boolean huntMode,
        boolean sequentialClues,
        List<String> clues,
        boolean recapPublished,
        boolean recapNamesEnabled
    ) {
        // New and edited events require an explicit decision to publish results.
        public MapEvent(String id, String title, String description, long startsAt, long endsAt,
                        String targetType, String areaPinId, List<String> routePinIds,
                        long publishedAt, long cancelledAt, long updatedAt, boolean huntMode,
                        boolean sequentialClues, List<String> clues) {
            this(id, title, description, startsAt, endsAt, targetType, areaPinId, routePinIds,
                publishedAt, cancelledAt, updatedAt, huntMode, sequentialClues, clues, false, false);
        }

        MapEvent withRecap(boolean publish, boolean names) {
            return new MapEvent(id, title, description, startsAt, endsAt, targetType, areaPinId,
                routePinIds, publishedAt, cancelledAt, updatedAt, huntMode, sequentialClues, clues,
                publish, publish && names);
        }

        /** Backwards-compatible constructor for callers that omit hunt fields. */
        public MapEvent(
            String id,
            String title,
            String description,
            long startsAt,
            long endsAt,
            String targetType,
            String areaPinId,
            List<String> routePinIds,
            long publishedAt,
            long cancelledAt,
            long updatedAt
        ) {
            this(
                id,
                title,
                description,
                startsAt,
                endsAt,
                targetType,
                areaPinId,
                routePinIds,
                publishedAt,
                cancelledAt,
                updatedAt,
                false,
                true,
                List.of()
            );
        }
    }

    public static final class CommunityStorageException extends IllegalStateException {
        private CommunityStorageException(String message) {
            super(message);
        }
    }

    private record State(
        boolean enabled,
        boolean holidayMode,
        List<Announcement> announcements,
        List<String> featuredCollectionIds,
        List<MapEvent> events,
        Notifications notifications
    ) {}

    private record Notifications(boolean announcements, boolean reminders, boolean cancellations, Set<String> reminded) {
        static Notifications settings(JsonObject obj, Set<String> reminded) {
            return new Notifications(requireBoolean(obj, "announcements"), requireBoolean(obj, "reminders"),
                requireBoolean(obj, "cancellations"), Set.copyOf(reminded));
        }

        Notifications withReminded(Set<String> ids) {
            return new Notifications(announcements, reminders, cancellations, Set.copyOf(ids));
        }

        JsonObject settingsJson() {
            JsonObject obj = new JsonObject();
            obj.addProperty("announcements", announcements);
            obj.addProperty("reminders", reminders);
            obj.addProperty("cancellations", cancellations);
            return obj;
        }
    }

    private static final Notifications OFF = new Notifications(false, false, false, Set.of());
    private volatile DiscordWebhookBridge bridge;
    private ScheduledExecutorService scheduler;

    private final Object lock = new Object();
    private final WaypointCatalog catalog;
    private final EventDeliveryTracker.ResendLedger noticeResendLedger = new EventDeliveryTracker.ResendLedger();
    private final TourProgressStore tourProgress = new TourProgressStore();
    private volatile State current = emptyState();
    private final JsonFileStore store = new JsonFileStore("mcwebview-community", MAX_FILE_BYTES);

    public CommunityHub(WaypointCatalog catalog) {
        this.catalog = catalog != null ? catalog : WaypointCatalog.empty();
    }

    public CommunityHub() {
        this(WaypointCatalog.empty());
    }

    public void start(Path communityFile, Path progressFile) {
        synchronized (lock) {
            noticeResendLedger.clear();
            this.current = emptyState();
            loadFromDiskLocked(communityFile);
            tourProgress.start(progressFile);
            LOGGER.info(
                "MC WebView community hub ready (storage: {}, enabled: {}, announcements: {}, events: {})",
                communityFile,
                current.enabled(),
                current.announcements().size(),
                current.events().size()
            );
        }
    }

    public void stop() {
        synchronized (lock) {
            if (scheduler != null) scheduler.shutdownNow();
            scheduler = null;
            bridge = null;
            noticeResendLedger.clear();
            tourProgress.stop();
            store.reset();
            this.current = emptyState();
        }
    }

    private static State emptyState() {
        return new State(false, false, List.of(), List.of(), List.of(), OFF);
    }

    public JsonObject publicJson(long now) {
        List<CollectionInfo> collections = catalog.collections();
        List<PinInfo> pins = catalog.pins();
        State state = current;
        JsonObject result = new JsonObject();
        result.addProperty("enabled", state.enabled());
        result.addProperty("holidayMode", state.holidayMode());
        JsonArray announcements = new JsonArray();
        JsonArray featured = new JsonArray();
        JsonArray events = new JsonArray();

        if (state.enabled()) {
            List<Announcement> visible = new ArrayList<>();
            for (Announcement announcement : state.announcements()) {
                if (announcement.publishedAt() > 0
                    && (announcement.expiresAt() == 0 || announcement.expiresAt() > now)) {
                    visible.add(announcement);
                }
            }
            visible.sort(Comparator.comparingLong(Announcement::publishedAt).reversed());
            for (Announcement announcement : visible) {
                announcements.add(toJson(announcement));
            }

            Map<String, String> collectionNames = new LinkedHashMap<>();
            if (collections != null) {
                for (CollectionInfo collection : collections) {
                    if (collection == null || collection.id() == null) {
                        continue;
                    }
                    collectionNames.putIfAbsent(
                        collection.id(),
                        collection.name() == null ? "" : collection.name()
                    );
                }
            }
            Set<String> added = new HashSet<>();
            for (String id : state.featuredCollectionIds()) {
                if (collectionNames.containsKey(id) && added.add(id)) {
                    JsonObject entry = new JsonObject();
                    entry.addProperty("id", id);
                    entry.addProperty("name", collectionNames.get(id));
                    featured.add(entry);
                }
            }

            Map<String, PinInfo> pinIndex = indexPins(pins);
            List<MapEvent> published = new ArrayList<>();
            for (MapEvent event : state.events()) {
                if (event.publishedAt() > 0) {
                    published.add(event);
                }
            }
            published.sort(publicEventComparator(now));
            for (MapEvent event : published) {
                int[] counts = countsFor(tourProgress, event.id());
                JsonObject item = toPublicEventJson(event, now, pinIndex, counts);
                if (event.recapPublished() && "ended".equals(statusOf(event, now))) {
                    JsonObject recap = new JsonObject();
                    recap.addProperty("attendance", counts[0]);
                    recap.addProperty("completed", counts[1]);
                    if (event.recapNamesEnabled()) {
                        JsonArray results = tourProgress.recapResults(event.id());
                        if (!results.isEmpty()) recap.add("results", results);
                    }
                    item.add("recap", recap);
                }
                events.add(item);
            }
        }

        result.add("announcements", announcements);
        result.add("featuredCollections", featured);
        result.add("events", events);
        return result;
    }

    private JsonObject storageHealth(State snapshot) {
        JsonObject summary = new JsonObject();
        summary.addProperty("eventLimit", MAX_EVENTS);
        summary.addProperty("eventCount", store.isReady() ? snapshot.events().size() : null);
        summary.add("community", store.healthJson());
        tourProgress.addStorageHealth(summary, store.isReady() ? snapshot.events() : null);
        return summary;
    }

    JsonObject storageHealth() {
        JsonObject result = new JsonObject();
        synchronized (lock) {
            result.add("community", store.healthJson());
        }
        result.add("progress", tourProgress.storageHealth());
        return result;
    }

    private static boolean isExpiredAnnouncement(Announcement a, long now) {
        return a.publishedAt() > 0 && a.expiresAt() > 0 && a.expiresAt() <= now;
    }

    private static long estimateAnnouncementBytes(Announcement a) {
        return GSON.toJson(toJson(a)).getBytes(StandardCharsets.UTF_8).length;
    }

    private static String sha256Prefix(String input, int chars) {
        try {
            byte[] digest = java.security.MessageDigest.getInstance("SHA-256").digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (byte b : digest) hex.append(String.format("%02x", b));
            return hex.substring(0, Math.min(chars, hex.length()));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String clearRevision(List<Announcement> expired, List<TourProgressStore.OrphanGroup> orphans) {
        StringBuilder text = new StringBuilder();
        if (expired != null) {
            for (Announcement announcement : expired) {
                text.append("A|")
                    .append(announcement.id()).append('|')
                    .append(announcement.title()).append('|')
                    .append(announcement.publishedAt()).append('|')
                    .append(announcement.expiresAt()).append('\n');
            }
        }
        if (orphans != null) {
            for (TourProgressStore.OrphanGroup orphan : orphans) {
                text.append("P|")
                    .append(orphan.eventId()).append('|')
                    .append(orphan.playerCount()).append('\n');
            }
        }
        return sha256Prefix(text.toString(), 12);
    }

    private JsonObject clearPreview(State state, long now) {
        JsonObject result = new JsonObject();
        if (!store.isReady()) {
            result.addProperty("available", false);
            result.add("revision", JsonNull.INSTANCE);
            result.addProperty("reason", "Community storage could not be loaded.");
            result.add("expiredAnnouncements", new JsonArray());
            result.add("expiredAnnouncementCount", JsonNull.INSTANCE);
            result.add("expiredAnnouncementBytes", JsonNull.INSTANCE);
            result.add("orphanedProgress", new JsonArray());
            result.add("orphanedGroupCount", JsonNull.INSTANCE);
            result.add("orphanedProgressBytes", JsonNull.INSTANCE);
            return result;
        }
        List<Announcement> expired = new ArrayList<>();
        for (Announcement announcement : state.announcements()) {
            if (isExpiredAnnouncement(announcement, now)) {
                expired.add(announcement);
            }
        }
        expired.sort(Comparator.comparingLong(Announcement::expiresAt).thenComparing(Announcement::id));
        List<TourProgressStore.OrphanGroup> orphans = tourProgress.orphanedGroups(state.events());

        result.addProperty("available", true);
        result.addProperty("revision", clearRevision(expired, orphans));

        JsonArray expiredArray = new JsonArray();
        long expiredBytes = 0;
        for (Announcement announcement : expired) {
            JsonObject entry = new JsonObject();
            entry.addProperty("id", announcement.id());
            entry.addProperty("title", announcement.title());
            entry.addProperty("publishedAt", announcement.publishedAt());
            entry.addProperty("expiresAt", announcement.expiresAt());
            expiredArray.add(entry);
            expiredBytes += estimateAnnouncementBytes(announcement);
        }
        result.add("expiredAnnouncements", expiredArray);
        result.addProperty("expiredAnnouncementCount", expired.size());
        result.addProperty("expiredAnnouncementBytes", expiredBytes);

        JsonArray orphanArray = new JsonArray();
        long orphanBytes = 0;
        for (TourProgressStore.OrphanGroup orphan : orphans) {
            JsonObject entry = new JsonObject();
            entry.addProperty("eventId", orphan.eventId());
            entry.addProperty("playerCount", orphan.playerCount());
            entry.addProperty("estimatedBytes", orphan.estimatedBytes());
            orphanArray.add(entry);
            orphanBytes += orphan.estimatedBytes();
        }
        result.add("orphanedProgress", orphanArray);
        result.addProperty("orphanedGroupCount", orphans.size());
        result.addProperty("orphanedProgressBytes", orphanBytes);
        return result;
    }

    public JsonObject adminJson() {
        List<CollectionInfo> safeCollections = catalog.collections();
        if (safeCollections == null) safeCollections = List.of();
        List<PinInfo> safePins = catalog.pins();
        if (safePins == null) safePins = List.of();
        State state;
        JsonObject result = new JsonObject();
        synchronized (lock) {
            state = current;
            result.add("storageHealth", storageHealth(state));
            result.add("clearPreview", clearPreview(state, System.currentTimeMillis()));
        }

        result.addProperty("enabled", state.enabled());
        result.addProperty("holidayMode", state.holidayMode());

        JsonObject notifications = state.notifications().settingsJson();
        DiscordWebhookBridge sender = bridge;
        notifications.addProperty("configured", sender != null && sender.isEventConfigured());
        notifications.addProperty("preview", sampleMessage());
        notifications.add("delivery", deliveryStatusJson(sender));
        result.add("notifications", notifications);

        List<Announcement> sorted = new ArrayList<>(state.announcements());
        sorted.sort(Comparator.comparingLong(Announcement::publishedAt).reversed());
        JsonArray announcements = new JsonArray();
        for (Announcement announcement : sorted) {
            announcements.add(toJson(announcement));
        }
        result.add("announcements", announcements);

        Set<String> validCollectionIds = new LinkedHashSet<>();
        JsonArray collectionArray = new JsonArray();
        for (CollectionInfo collection : safeCollections) {
            if (collection == null || collection.id() == null) {
                continue;
            }
            if (!validCollectionIds.add(collection.id())) {
                continue;
            }
            JsonObject entry = new JsonObject();
            entry.addProperty("id", collection.id());
            entry.addProperty("name", collection.name() == null ? "" : collection.name());
            collectionArray.add(entry);
        }
        result.add("collections", collectionArray);

        JsonArray featured = new JsonArray();
        for (String id : state.featuredCollectionIds()) {
            if (validCollectionIds.contains(id)) {
                featured.add(id);
            }
        }
        result.add("featuredCollectionIds", featured);

        Map<String, PinInfo> pinIndex = indexPins(safePins);
        List<MapEvent> eventList = new ArrayList<>(state.events());
        eventList.sort(Comparator.comparingLong(MapEvent::startsAt).reversed()
            .thenComparing(Comparator.comparingLong(MapEvent::updatedAt).reversed()));
        long now = System.currentTimeMillis();
        JsonArray events = new JsonArray();
        for (MapEvent event : eventList) {
            events.add(toAdminEventJson(event, now, pinIndex, countsFor(tourProgress, event.id())));
        }
        result.add("events", events);

        JsonArray areas = new JsonArray();
        JsonArray places = new JsonArray();
        for (PinInfo pin : safePins) {
            if (pin == null || pin.id() == null) {
                continue;
            }
            JsonObject place = new JsonObject();
            place.addProperty("id", pin.id());
            place.addProperty("name", pin.name() == null ? "" : pin.name());
            place.addProperty("dimension", pin.dimension() == null ? "" : pin.dimension());
            place.addProperty("x", pin.x());
            place.addProperty("z", pin.z());
            place.addProperty("radius", pin.radius());
            place.addProperty("category", pin.category() == null ? "" : pin.category());
            places.add(place);

            if (pin.radius() > 0) {
                JsonObject area = new JsonObject();
                area.addProperty("id", pin.id());
                area.addProperty("name", pin.name() == null ? "" : pin.name());
                area.addProperty("dimension", pin.dimension() == null ? "" : pin.dimension());
                area.addProperty("x", pin.x());
                area.addProperty("z", pin.z());
                area.addProperty("radius", pin.radius());
                areas.add(area);
            }
        }
        result.add("areas", areas);
        result.add("places", places);
        return result;
    }

    public JsonObject handleAction(JsonObject body) {
        if (body == null) {
            throw new IllegalArgumentException("Request body must be a JSON object");
        }
        String action = requireString(body, "action");
        if (action.isBlank()) {
            throw new IllegalArgumentException("Field 'action' is required");
        }
        List<CollectionInfo> safeCollections = catalog.collections();
        if (safeCollections == null) safeCollections = List.of();
        List<PinInfo> safePins = catalog.pins();
        if (safePins == null) safePins = List.of();

        synchronized (lock) {
            requireWritableStorage();
            State state = current;
            switch (action) {
                case "setNotifications": {
                    Notifications settings = Notifications.settings(body, state.notifications().reminded());
                    return commit(new State(state.enabled(), state.holidayMode(), state.announcements(),
                        state.featuredCollectionIds(), state.events(), settings));
                }
                case "resendEventNotice": {
                    return resendEventNotice(requireString(body, "deliveryId"));
                }
                case "testNotifications": {
                    if (bridge == null || !bridge.sendEventNotice("test", "Test notification", sampleMessage(), () -> true)) {
                        throw new IllegalArgumentException("Check the Discord webhook configuration or try again later.");
                    }
                    return adminJson();
                }
                case "setEnabled": {
                    boolean enabled = requireBoolean(body, "enabled");
                    if (enabled == state.enabled()) {
                        return adminJson();
                    }
                    return commit(new State(enabled, state.holidayMode(), state.announcements(), state.featuredCollectionIds(), state.events(), state.notifications()));
                }
                case "setHolidayMode": {
                    boolean enabled = requireBoolean(body, "enabled");
                    if (enabled == state.holidayMode()) {
                        return adminJson();
                    }
                    return commit(new State(state.enabled(), enabled, state.announcements(), state.featuredCollectionIds(), state.events(), state.notifications()));
                }
                case "setFeatured": {
                    List<String> requested = parseCollectionIds(body, safeCollections);
                    if (requested.equals(state.featuredCollectionIds())) {
                        return adminJson();
                    }
                    return commit(new State(state.enabled(), state.holidayMode(), state.announcements(), requested, state.events(), state.notifications()));
                }
                case "save": {
                    String id = optionalString(body, "id");
                    if (id != null) {
                        id = id.trim();
                        if (id.isEmpty()) {
                            id = null;
                        }
                    }
                    String title = validateTitle(requireString(body, "title"));
                    String announcementBody = validateBody(requireString(body, "body"));
                    long expiresAt = requireEpochMillis(body, "expiresAt");

                    List<Announcement> next = new ArrayList<>(state.announcements());
                    if (id == null) {
                        if (next.size() >= MAX_ANNOUNCEMENTS) {
                            throw new IllegalArgumentException(
                                "Maximum of " + MAX_ANNOUNCEMENTS + " announcements reached"
                            );
                        }
                        next.add(new Announcement(
                            UUID.randomUUID().toString(),
                            title,
                            announcementBody,
                            0,
                            expiresAt
                        ));
                    } else {
                        int index = indexOfAnnouncement(next, id);
                        if (index < 0) {
                            throw new IllegalArgumentException("Announcement not found: " + id);
                        }
                        Announcement existing = next.get(index);
                        long now = System.currentTimeMillis();
                        long publishedAt = existing.publishedAt();
                        if (existing.expiresAt() > 0 && existing.expiresAt() <= now
                            && (expiresAt == 0 || expiresAt > now)) {
                            publishedAt = 0;
                        }
                        next.set(index, new Announcement(
                            existing.id(),
                            title,
                            announcementBody,
                            publishedAt,
                            expiresAt
                        ));
                    }
                    return commit(new State(state.enabled(), state.holidayMode(), List.copyOf(next), state.featuredCollectionIds(), state.events(), state.notifications()));
                }
                case "publish": {
                    String id = requireId(body);
                    List<Announcement> next = new ArrayList<>(state.announcements());
                    int index = indexOfAnnouncement(next, id);
                    if (index < 0) {
                        throw new IllegalArgumentException("Announcement not found: " + id);
                    }
                    Announcement existing = next.get(index);
                    long now = System.currentTimeMillis();
                    if (existing.expiresAt() != 0 && existing.expiresAt() <= now) {
                        throw new IllegalArgumentException(
                            "Cannot publish an announcement whose expiry is not in the future"
                        );
                    }
                    next.set(index, new Announcement(
                        existing.id(),
                        existing.title(),
                        existing.body(),
                        now,
                        existing.expiresAt()
                    ));
                    return commit(new State(state.enabled(), state.holidayMode(), List.copyOf(next), state.featuredCollectionIds(), state.events(), state.notifications()));
                }
                case "expire": {
                    String id = requireId(body);
                    List<Announcement> next = new ArrayList<>(state.announcements());
                    int index = indexOfAnnouncement(next, id);
                    if (index < 0) {
                        throw new IllegalArgumentException("Announcement not found: " + id);
                    }
                    Announcement existing = next.get(index);
                    if (existing.publishedAt() == 0) {
                        throw new IllegalArgumentException("Only published announcements can be expired");
                    }
                    long now = System.currentTimeMillis();
                    next.set(index, new Announcement(
                        existing.id(),
                        existing.title(),
                        existing.body(),
                        existing.publishedAt(),
                        now
                    ));
                    return commit(new State(state.enabled(), state.holidayMode(), List.copyOf(next), state.featuredCollectionIds(), state.events(), state.notifications()));
                }
                case "delete": {
                    String id = requireId(body);
                    List<Announcement> next = new ArrayList<>(state.announcements());
                    int index = indexOfAnnouncement(next, id);
                    if (index < 0) {
                        throw new IllegalArgumentException("Announcement not found: " + id);
                    }
                    next.remove(index);
                    return commit(new State(state.enabled(), state.holidayMode(), List.copyOf(next), state.featuredCollectionIds(), state.events(), state.notifications()));
                }
                case "setRecap": {
                    String id = requireId(body);
                    int index = indexOfEvent(state.events(), id);
                    if (index < 0) throw new IllegalArgumentException("Event not found");
                    MapEvent event = state.events().get(index);
                    boolean publish = requireBoolean(body, "recapPublished");
                    boolean names = requireBoolean(body, "recapNamesEnabled");
                    if (publish && !"ended".equals(statusOf(event, System.currentTimeMillis()))) {
                        throw new IllegalArgumentException("Only ended events can have a public recap.");
                    }
                    List<MapEvent> next = new ArrayList<>(state.events());
                    next.set(index, event.withRecap(publish, names));
                    return commitEvents(state, id, next);
                }
                case "saveEvent": {
                    String id = optionalString(body, "id");
                    if (id != null) {
                        id = id.trim();
                        if (id.isEmpty()) {
                            id = null;
                        }
                    }
                    String title = validateEventTitle(requireString(body, "title"));
                    String description = validateEventDescription(optionalString(body, "description"));
                    long startsAt = requirePositiveEpochMillis(body, "startsAt");
                    long endsAt = requireOptionalEpochMillis(body, "endsAt");
                    if (endsAt != 0 && endsAt <= startsAt) {
                        throw new IllegalArgumentException("Field 'endsAt' must be 0 or after startsAt");
                    }
                    String targetType = requireString(body, "targetType");
                    if (!"area".equals(targetType) && !"route".equals(targetType)) {
                        throw new IllegalArgumentException("Field 'targetType' must be 'area' or 'route'");
                    }

                    String areaPinId = "";
                    List<String> routePinIds = List.of();
                    if ("area".equals(targetType)) {
                        areaPinId = validateAreaPin(requireString(body, "areaPinId"), safePins);
                    } else {
                        routePinIds = validateRoutePinIds(body, safePins);
                    }

                    boolean huntMode = optionalBoolean(body, "huntMode", false);
                    boolean sequentialClues = optionalBoolean(body, "sequentialClues", true);
                    List<String> clues = validateClues(body);
                    if (huntMode && !"route".equals(targetType)) {
                        throw new IllegalArgumentException("Field 'huntMode' is only allowed for route events");
                    }

                    long now = System.currentTimeMillis();
                    List<MapEvent> next = new ArrayList<>(state.events());
                    if (id == null) {
                        if (next.size() >= MAX_EVENTS) {
                            throw new IllegalArgumentException(
                                "Maximum of " + MAX_EVENTS + " events reached"
                            );
                        }
                        next.add(new MapEvent(
                            UUID.randomUUID().toString(),
                            title,
                            description,
                            startsAt,
                            endsAt,
                            targetType,
                            areaPinId,
                            routePinIds,
                            0,
                            0,
                            now,
                            huntMode,
                            sequentialClues,
                            clues
                        ));
                    } else {
                        int index = indexOfEvent(next, id);
                        if (index < 0) {
                            throw new IllegalArgumentException("Event not found: " + id);
                        }
                        MapEvent existing = next.get(index);
                        next.set(index, new MapEvent(
                            existing.id(),
                            title,
                            description,
                            startsAt,
                            endsAt,
                            targetType,
                            areaPinId,
                            routePinIds,
                            existing.publishedAt(),
                            existing.cancelledAt(),
                            now,
                            huntMode,
                            sequentialClues,
                            clues
                        ));
                    }
                    return commitEvents(state, id, next);
                }
                case "duplicateEvent": {
                    String id = requireId(body);
                    List<MapEvent> next = new ArrayList<>(state.events());
                    int index = indexOfEvent(next, id);
                    if (index < 0) {
                        throw new IllegalArgumentException("Event not found: " + id);
                    }
                    if (next.size() >= MAX_EVENTS) {
                        throw new IllegalArgumentException(
                            "Maximum of " + MAX_EVENTS + " events reached"
                        );
                    }
                    MapEvent source = next.get(index);
                    long startsAt = requirePositiveEpochMillis(body, "startsAt");
                    long endsAt = requireOptionalEpochMillis(body, "endsAt");
                    if (endsAt != 0 && endsAt <= startsAt) {
                        throw new IllegalArgumentException("Field 'endsAt' must be 0 or after startsAt");
                    }
                    String title = (body.has("title") && !body.get("title").isJsonNull())
                        ? validateEventTitle(requireString(body, "title"))
                        : source.title();
                    long now = System.currentTimeMillis();
                    next.add(new MapEvent(
                        UUID.randomUUID().toString(),
                        title,
                        source.description(),
                        startsAt,
                        endsAt,
                        source.targetType(),
                        source.areaPinId(),
                        source.routePinIds() == null ? List.of() : List.copyOf(source.routePinIds()),
                        0,
                        0,
                        now,
                        source.huntMode(),
                        source.sequentialClues(),
                        source.clues() == null ? List.of() : List.copyOf(source.clues())
                    ));
                    return commitEvents(state, null, next);
                }
                case "publishEvent": {
                    String id = requireId(body);
                    List<MapEvent> next = new ArrayList<>(state.events());
                    int index = indexOfEvent(next, id);
                    if (index < 0) {
                        throw new IllegalArgumentException("Event not found: " + id);
                    }
                    MapEvent existing = next.get(index);
                    Map<String, PinInfo> pinIndex = indexPins(safePins);
                    if ("area".equals(existing.targetType())) {
                        PinInfo areaPin = existing.areaPinId() == null ? null : pinIndex.get(existing.areaPinId());
                        if (areaPin == null || areaPin.radius() <= 0) {
                            throw new IllegalArgumentException(
                                "Cannot publish event: the selected map area is missing or has no radius."
                            );
                        }
                    } else if ("route".equals(existing.targetType())) {
                        List<String> routeIds = existing.routePinIds() == null ? List.of() : existing.routePinIds();
                        int missing = 0;
                        for (String pinId : routeIds) {
                            if (pinId == null || !pinIndex.containsKey(pinId)) {
                                missing++;
                            }
                        }
                        if (missing > 0) {
                            throw new IllegalArgumentException(
                                "Cannot publish event: fix " + missing + " missing place" + (missing == 1 ? "" : "s") + " before publishing."
                            );
                        }
                        if (routeIds.size() < MIN_ROUTE_STOPS) {
                            throw new IllegalArgumentException(
                                "Cannot publish event: add at least " + MIN_ROUTE_STOPS + " valid route stops before publishing."
                            );
                        }
                    }
                    long now = System.currentTimeMillis();
                    long publishedAt = existing.publishedAt() > 0 ? existing.publishedAt() : now;
                    next.set(index, new MapEvent(
                        existing.id(),
                        existing.title(),
                        existing.description(),
                        existing.startsAt(),
                        existing.endsAt(),
                        existing.targetType(),
                        existing.areaPinId(),
                        existing.routePinIds(),
                        publishedAt,
                        0,
                        now,
                        existing.huntMode(),
                        existing.sequentialClues(),
                        existing.clues()
                    ));
                    return commitEvents(state, id, next);
                }
                case "cancelEvent": {
                    String id = requireId(body);
                    List<MapEvent> next = new ArrayList<>(state.events());
                    int index = indexOfEvent(next, id);
                    if (index < 0) {
                        throw new IllegalArgumentException("Event not found: " + id);
                    }
                    MapEvent existing = next.get(index);
                    if (existing.publishedAt() <= 0) {
                        throw new IllegalArgumentException("Only published events can be cancelled");
                    }
                    long now = System.currentTimeMillis();
                    next.set(index, new MapEvent(
                        existing.id(),
                        existing.title(),
                        existing.description(),
                        existing.startsAt(),
                        existing.endsAt(),
                        existing.targetType(),
                        existing.areaPinId(),
                        existing.routePinIds(),
                        existing.publishedAt(),
                        now,
                        now,
                        existing.huntMode(),
                        existing.sequentialClues(),
                        existing.clues()
                    ));
                    return commitEvents(state, id, next);
                }
                case "deleteEvent": {
                    String id = requireId(body);
                    List<MapEvent> next = new ArrayList<>(state.events());
                    int index = indexOfEvent(next, id);
                    if (index < 0) {
                        throw new IllegalArgumentException("Event not found: " + id);
                    }
                    next.remove(index);
                    return commitEvents(state, id, next);
                }
                case "clearRecords": {
                    String revision = requireString(body, "revision").trim();
                    List<String> announcementIds = parseStringList(body, "announcementIds");
                    List<String> progressEventIds = parseStringList(body, "progressEventIds");
                    long now = System.currentTimeMillis();
                    List<Announcement> expired = new ArrayList<>();
                    for (Announcement a : state.announcements()) {
                        if (isExpiredAnnouncement(a, now)) expired.add(a);
                    }
                    expired.sort(Comparator.comparingLong(Announcement::expiresAt).thenComparing(Announcement::id));
                    List<TourProgressStore.OrphanGroup> orphans = tourProgress.orphanedGroups(state.events());
                    String currentRevision = clearRevision(expired, orphans);
                    if (!currentRevision.equals(revision)) {
                        throw new IllegalArgumentException("Records changed since you reviewed them. Review again before clearing.");
                    }
                    boolean clearingProgress = !progressEventIds.isEmpty();
                    if (clearingProgress) {
                        tourProgress.requireWritableStorage();
                    }
                    State prevState = state;
                    Set<String> removeAnnouncements = new HashSet<>(announcementIds);
                    List<Announcement> nextAnnouncements = null;
                    if (!removeAnnouncements.isEmpty()) {
                        List<Announcement> kept = new ArrayList<>();
                        for (Announcement a : state.announcements()) {
                            if (isExpiredAnnouncement(a, now) && removeAnnouncements.contains(a.id())) continue;
                            kept.add(a);
                        }
                        if (kept.size() != state.announcements().size()) nextAnnouncements = List.copyOf(kept);
                    }
                    State next = state;
                    boolean announcementsModified = false;
                    if (nextAnnouncements != null) {
                        next = new State(state.enabled(), state.holidayMode(), nextAnnouncements,
                            state.featuredCollectionIds(), state.events(), state.notifications());
                        persist(next);
                        current = next;
                        announcementsModified = true;
                    }
                    if (clearingProgress) {
                        try {
                            tourProgress.clearOrphans(progressEventIds, next.events());
                        } catch (RuntimeException e) {
                            if (announcementsModified) {
                                try {
                                    persist(prevState);
                                    current = prevState;
                                } catch (RuntimeException rollbackError) {
                                    LOGGER.error(
                                        "Could not roll back community announcements after progress clear failed",
                                        rollbackError
                                    );
                                }
                            }
                            throw e;
                        }
                    }
                    return adminJson();
                }
                default:
                    throw new IllegalArgumentException("Unknown community action: " + action);
            }
        }
    }

    public JsonObject adminTourProgressJson(String eventId) {
        MapEvent event = findEventById(eventId);
        if (event == null) {
            return null;
        }
        return tourProgress.adminProgressJson(event, catalog.pins());
    }

    public TourProgressStore.PlayerProgress joinTour(String eventId, String playerUuid, String playerName) {
        return tourProgress.join(eventId, playerUuid, playerName);
    }

    public boolean leaveTour(String eventId, String playerUuid) {
        return tourProgress.leave(eventId, playerUuid);
    }

    public TourProgressStore.PlayerProgress tourStatus(String eventId, String playerUuid) {
        return tourProgress.status(eventId, playerUuid);
    }

    /**
     * Single spoiler-free checklist projection for one player and one event.
     * Reads the volatile community snapshot, then tour progress and pin data
     * without nesting locks across the stores.
     */
    public TourChecklist.Projection playerChecklist(String eventId, String playerUuid) {
        MapEvent event = findEventById(eventId);
        if (event == null) {
            return null;
        }
        TourProgressStore.PlayerProgress progress = tourProgress.progressFor(event.id(), playerUuid);
        Map<String, PinInfo> pinIndex = indexPins(catalog.pins());
        return TourChecklist.build(event, progress, pinIndex);
    }

    /** Projections for active events where the player is enrolled, in active-event order. */
    public List<TourChecklist.Projection> activeChecklistsForPlayer(String playerUuid) {
        if (playerUuid == null || playerUuid.isBlank()) {
            return List.of();
        }
        List<MapEvent> active = getActiveEvents();
        if (active.isEmpty()) {
            return List.of();
        }
        Map<String, PinInfo> pinIndex = indexPins(catalog.pins());
        List<TourChecklist.Projection> result = new ArrayList<>();
        for (MapEvent event : active) {
            TourProgressStore.PlayerProgress progress = tourProgress.progressFor(event.id(), playerUuid);
            if (progress == null) {
                continue;
            }
            result.add(TourChecklist.build(event, progress, pinIndex));
        }
        return List.copyOf(result);
    }

    public boolean setRecapConsent(String eventId, String playerUuid, boolean consent) {
        return tourProgress.setRecapConsent(eventId, playerUuid, consent);
    }

    /**
     * Loader-neutral automatic check-in tick. Player samples and pins are
     * requested lazily and only when storage is writable and an event is
     * active. The returned chat feedback is keyed by player UUID.
     */
    public Map<String, List<String>> tickTourCheckIns(Supplier<List<TourProgressStore.PlayerSample>> playerSamples) {
        return tickTourCheckIns(playerSamples, System.currentTimeMillis());
    }

    public Map<String, List<String>> tickTourCheckIns(
        Supplier<List<TourProgressStore.PlayerSample>> playerSamples,
        long now
    ) {
        return tourProgress.tickCheckIns(playerSamples, this, catalog::pins, now);
    }

    Map<String, List<String>> recordTourCheckInSamples(List<TourProgressStore.PlayerSample> samples, long now) {
        return tourProgress.recordCheckInSamples(samples, this, catalog.pins(), now);
    }

    void startNotifications(DiscordWebhookBridge sender) {
        synchronized (lock) {
            bridge = sender;
            scheduler = Executors.newSingleThreadScheduledExecutor(
                Thread.ofPlatform().daemon().name("mc-webview-reminders").factory());
            scheduler.scheduleWithFixedDelay(() -> {
                try {
                    checkReminders(System.currentTimeMillis());
                } catch (RuntimeException ex) {
                    LOGGER.warn("Could not schedule event reminders", ex);
                }
            }, 1, 10, TimeUnit.SECONDS);
        }
    }

    private static String sampleMessage() {
        return "[Test] Event announced · Community build night · Saturday at 18:00 UTC";
    }

    private enum Notice {
        PUBLISH("Event announced"), RESCHEDULE("Event rescheduled"),
        CANCEL("Event cancelled"), REMIND("Event starting soon");

        final String label;
        Notice(String label) { this.label = label; }

        boolean enabled(Notifications settings) {
            return switch (this) {
                case CANCEL -> settings.cancellations();
                case REMIND -> settings.reminders();
                default -> settings.announcements();
            };
        }

        static Notice fromKind(String kind) {
            if (kind == null) return null;
            for (Notice notice : values()) {
                if (notice.name().equalsIgnoreCase(kind)) return notice;
            }
            return null;
        }
    }



    private JsonObject commitEvents(State before, String id, List<MapEvent> events) {
        // New events are always drafts. Only explicit transitions of existing events send notices.
        MapEvent prior = findEventById(id);
        int index = indexOfEvent(events, id);
        MapEvent event = index < 0 ? null : events.get(index);
        Notifications settings = before.notifications();
        if (prior != null && (event == null || prior.startsAt() != event.startsAt())) {
            Set<String> reminded = new HashSet<>(settings.reminded());
            reminded.remove(id);
            settings = settings.withReminded(reminded);
        }
        State next = new State(before.enabled(), before.holidayMode(), before.announcements(),
            before.featuredCollectionIds(), List.copyOf(events), settings);
        JsonObject result = commit(next);
        if (prior != null && event != null && event.publishedAt() > 0) {
            if (event.cancelledAt() > 0) {
                if (prior.cancelledAt() == 0) enqueueNotice(event, Notice.CANCEL);
            } else if (prior.publishedAt() == 0 || prior.cancelledAt() > 0) {
                enqueueNotice(event, Notice.PUBLISH);
            } else if (prior.startsAt() != event.startsAt()) {
                enqueueNotice(event, Notice.RESCHEDULE);
            }
        }
        return result;
    }

    private boolean enqueueNotice(MapEvent event, Notice notice) {
        return sendNotice(event, notice, null).queued();
    }

    private DiscordWebhookBridge.NoticeSendResult sendNotice(MapEvent event, Notice notice, String resendOf) {
        DiscordWebhookBridge sender = bridge;
        if (sender == null || !current.enabled() || !notice.enabled(current.notifications())) {
            return new DiscordWebhookBridge.NoticeSendResult(false, null);
        }
        String link = sender.eventLink(event.id());
        String message = notice.label + " · " + event.title() + " · <t:" + event.startsAt() / 1000 + ":F>"
            + (link.isEmpty() ? "" : "\n" + link);
        String kind = notice.name().toLowerCase(Locale.ROOT);
        var result = sender.queueEventNotice(kind, event.title(), message, () -> {
            synchronized (lock) {
                MapEvent latest = findEventById(event.id());
                return current.enabled() && notice.enabled(current.notifications()) && latest != null
                    && latest.publishedAt() > 0 && latest.startsAt() == event.startsAt()
                    && (resendOf == null || latest.updatedAt() == event.updatedAt())
                    && (latest.cancelledAt() > 0) == (notice == Notice.CANCEL)
                    // The queue worker acquires this lock after checkReminders persists the batch.
                    && (notice != Notice.REMIND || (current.notifications().reminded().contains(event.id())
                        && latest.startsAt() > System.currentTimeMillis()));
            }
        });
        String entryId = result.entryId();
        if (entryId != null) {
            noticeResendLedger.register(entryId, event.id(), kind, event.startsAt(), event.updatedAt(), resendOf);
        }
        return result;
    }

    private JsonObject resendEventNotice(String rawDeliveryId) {
        String deliveryId = rawDeliveryId == null ? "" : rawDeliveryId.trim();
        if (deliveryId.isEmpty() || deliveryId.length() > 32
            || deliveryId.chars().anyMatch(ch -> ch < 0x20 || ch == 0x7f)) {
            throw new IllegalArgumentException("Invalid event notice delivery id");
        }
        DiscordWebhookBridge sender = bridge;
        if (sender == null) {
            throw new IllegalArgumentException("Event notifications are not available");
        }
        JsonObject delivery = sender.eventDeliveryStatusJson();
        JsonObject entry = findDeliveryEntry(delivery, deliveryId);
        if (entry == null) {
            throw new IllegalArgumentException("Event notice delivery not found");
        }
        decorateDelivery(delivery, current, System.currentTimeMillis());
        JsonObject decorated = entry;
        String blockedReason = decorated != null && decorated.has("resendBlockedReason")
            ? decorated.get("resendBlockedReason").getAsString()
            : "Event notice is not eligible for manual resend";
        if (decorated == null || !decorated.has("resendEligible")
            || !decorated.get("resendEligible").getAsBoolean()) {
            throw new IllegalArgumentException(blockedReason);
        }
        EventDeliveryTracker.ResendLedger.Record claimed = noticeResendLedger.claim(deliveryId);
        if (claimed == null) {
            throw new IllegalArgumentException("Event notice has already been resent");
        }
        Notice notice = Notice.fromKind(claimed.noticeKind);
        MapEvent event = findEventById(claimed.eventId);
        if (notice == null || event == null) {
            noticeResendLedger.release(deliveryId);
            throw new IllegalArgumentException("Event notice is no longer eligible");
        }
        var result = sendNotice(event, notice, deliveryId);
        if (result.entryId() == null) {
            noticeResendLedger.release(deliveryId);
            throw new IllegalArgumentException("Check the Discord webhook configuration or try again later.");
        }
        if (!result.queued()) {
            throw new IllegalArgumentException("Event notice could not be queued. Check the Discord delivery status.");
        }
        return adminJson();
    }

    private JsonObject deliveryStatusJson(DiscordWebhookBridge sender) {
        synchronized (lock) {
            JsonObject delivery = sender != null
                ? sender.eventDeliveryStatusJson()
                : EventDeliveryTracker.emptyJson(DiscordWebhookBridge.MAX_QUEUE_CAPACITY);
            decorateDelivery(delivery, current, System.currentTimeMillis());
            return delivery;
        }
    }

    private void decorateDelivery(JsonObject delivery, State state, long now) {
        JsonArray recent = delivery.getAsJsonArray("recent");
        if (recent == null) return;
        Set<String> liveIds = new HashSet<>();
        for (JsonElement element : recent) {
            if (element.isJsonObject() && element.getAsJsonObject().has("id")) {
                liveIds.add(element.getAsJsonObject().get("id").getAsString());
            }
        }
        noticeResendLedger.prune(liveIds);
        for (JsonElement element : recent) {
            if (!element.isJsonObject()) continue;
            JsonObject obj = element.getAsJsonObject();
            String id = obj.has("id") ? obj.get("id").getAsString() : "";
            String status = obj.has("status") ? obj.get("status").getAsString() : "";
            EventDeliveryTracker.ResendLedger.Record record = noticeResendLedger.get(id);
            boolean currentlyEligible = record != null && noticeCurrentlyEligible(state, record, now);
            String reason = EventDeliveryTracker.resendBlockReason(
                status,
                record != null,
                record != null && record.claimed,
                currentlyEligible
            );
            obj.addProperty("resendEligible", reason == null);
            if (reason == null) {
                obj.remove("resendBlockedReason");
            } else {
                obj.addProperty("resendBlockedReason", reason);
            }
        }
    }

    private boolean noticeCurrentlyEligible(State state, EventDeliveryTracker.ResendLedger.Record record, long now) {
        if (!state.enabled() || bridge == null || !bridge.isEventConfigured()) return false;
        Notice notice = Notice.fromKind(record.noticeKind);
        if (notice == null) return false;
        MapEvent event = findEventIn(state.events(), record.eventId);
        if (event == null || event.publishedAt() <= 0) return false;
        if (event.startsAt() != record.startsAt || event.updatedAt() != record.eventUpdatedAt) return false;
        if (!notice.enabled(state.notifications())) return false;
        if ((event.cancelledAt() > 0) != (notice == Notice.CANCEL)) return false;
        return notice != Notice.REMIND
            || (state.notifications().reminded().contains(event.id()) && event.startsAt() > now);
    }

    private static MapEvent findEventIn(List<MapEvent> events, String id) {
        int index = indexOfEvent(events, id);
        return index < 0 ? null : events.get(index);
    }

    private static JsonObject findDeliveryEntry(JsonObject delivery, String id) {
        if (delivery == null) return null;
        JsonArray recent = delivery.getAsJsonArray("recent");
        if (recent == null) return null;
        for (JsonElement element : recent) {
            if (!element.isJsonObject()) continue;
            JsonObject entry = element.getAsJsonObject();
            if (entry.has("id") && id.equals(entry.get("id").getAsString())) return entry;
        }
        return null;
    }

    void checkReminders(long now) {
        synchronized (lock) {
            Notifications settings = current.notifications();
            if (!current.enabled() || !settings.reminders() || bridge == null || !bridge.isEventConfigured()) return;
            Set<String> reminded = new HashSet<>(settings.reminded());
            for (MapEvent event : current.events()) {
                if (event.publishedAt() > 0 && event.cancelledAt() == 0 && event.startsAt() > now
                    && event.startsAt() - now <= TimeUnit.MINUTES.toMillis(15)
                    && !reminded.contains(event.id()) && enqueueNotice(event, Notice.REMIND)) {
                    reminded.add(event.id());
                }
            }
            if (reminded.size() == settings.reminded().size()) return;
            State next = new State(current.enabled(), current.holidayMode(), current.announcements(),
                current.featuredCollectionIds(), current.events(), settings.withReminded(reminded));
            persist(next);
            current = next;
        }
    }

    private JsonObject commit(State next) {
        persist(next);
        current = next;
        return adminJson();
    }

    private void requireWritableStorage() {
        if (!store.isReady()) {
            throw new CommunityStorageException(
                "Community storage is unavailable. Check the server log and restart after recovering the community file."
            );
        }
    }

    private boolean loadFromDiskLocked(Path communityFile) {
        State defaults = emptyState();
        current = defaults;
        try {
            String text = store.readUtf8(communityFile);
            if (text == null) {
                store.markLoaded();
                return true;
            }
            JsonElement parsed = JsonParser.parseString(text);
            if (parsed == null || !parsed.isJsonObject()) {
                throw new IOException("Expected a community JSON object");
            }
            JsonObject root = parsed.getAsJsonObject();

            boolean enabled = false;
            JsonElement enabledEl = root.get("enabled");
            if (enabledEl != null) {
                if (!enabledEl.isJsonPrimitive() || !enabledEl.getAsJsonPrimitive().isBoolean()) {
                    throw new IOException("Field 'enabled' must be a boolean");
                }
                enabled = enabledEl.getAsBoolean();
            }

            boolean holidayMode = false;
            JsonElement holidayModeEl = root.get("holidayMode");
            if (holidayModeEl != null) {
                if (!holidayModeEl.isJsonPrimitive() || !holidayModeEl.getAsJsonPrimitive().isBoolean()) {
                    throw new IOException("Field 'holidayMode' must be a boolean");
                }
                holidayMode = holidayModeEl.getAsBoolean();
            }

            List<Announcement> announcements = new ArrayList<>();
            JsonElement announcementsEl = root.get("announcements");
            if (announcementsEl != null) {
                if (!announcementsEl.isJsonArray()) {
                    throw new IOException("Field 'announcements' must be an array");
                }
                JsonArray array = announcementsEl.getAsJsonArray();
                if (array.size() > MAX_ANNOUNCEMENTS) {
                    throw new IOException("Too many announcements in community file");
                }
                Set<String> seenIds = new HashSet<>();
                for (JsonElement entry : array) {
                    if (!entry.isJsonObject()) {
                        throw new IOException("Announcement entries must be objects");
                    }
                    JsonObject obj = entry.getAsJsonObject();
                    String id = requireString(obj, "id");
                    if (id.isBlank() || id.length() > MAX_ID_LENGTH || !seenIds.add(id)) {
                        throw new IOException("Invalid or duplicate announcement ID");
                    }
                    String title = requireString(obj, "title");
                    if (title.isBlank() || title.length() > MAX_TITLE_LENGTH) {
                        throw new IOException("Invalid announcement title");
                    }
                    String body = requireString(obj, "body");
                    if (body.length() > MAX_BODY_LENGTH) {
                        throw new IOException("Invalid announcement body");
                    }
                    long publishedAt = requireEpochMillis(obj, "publishedAt");
                    long expiresAt = requireEpochMillis(obj, "expiresAt");
                    announcements.add(new Announcement(id, title, body, publishedAt, expiresAt));
                }
            }

            List<String> featuredCollectionIds = new ArrayList<>();
            JsonElement featuredEl = root.get("featuredCollectionIds");
            if (featuredEl != null) {
                if (!featuredEl.isJsonArray()) {
                    throw new IOException("Field 'featuredCollectionIds' must be an array");
                }
                JsonArray array = featuredEl.getAsJsonArray();
                if (array.size() > MAX_FEATURED_COLLECTIONS) {
                    throw new IOException("Too many featured collections in community file");
                }
                Set<String> seen = new HashSet<>();
                for (JsonElement entry : array) {
                    if (!entry.isJsonPrimitive() || !entry.getAsJsonPrimitive().isString()) {
                        throw new IOException("Featured collection IDs must be strings");
                    }
                    String id = entry.getAsString();
                    if (id.isBlank() || id.length() > MAX_COLLECTION_ID_LENGTH || !seen.add(id)) {
                        throw new IOException("Invalid or duplicate featured collection ID");
                    }
                    featuredCollectionIds.add(id);
                }
            }

            List<MapEvent> events = new ArrayList<>();
            JsonElement eventsEl = root.get("events");
            if (eventsEl != null) {
                if (!eventsEl.isJsonArray()) {
                    throw new IOException("Field 'events' must be an array");
                }
                JsonArray array = eventsEl.getAsJsonArray();
                if (array.size() > MAX_EVENTS) {
                    throw new IOException("Too many events in community file");
                }
                Set<String> seenEventIds = new HashSet<>();
                for (JsonElement entry : array) {
                    if (!entry.isJsonObject()) {
                        throw new IOException("Event entries must be objects");
                    }
                    events.add(parseEvent(entry.getAsJsonObject(), seenEventIds));
                }
            }

            Notifications notifications = OFF;
            if (root.has("notifications")) {
                JsonObject obj = root.getAsJsonObject("notifications");
                Set<String> reminded = new HashSet<>();
                for (JsonElement entry : obj.getAsJsonArray("reminded")) {
                    String id = entry.getAsString();
                    if (indexOfEvent(events, id) >= 0) reminded.add(id);
                }
                notifications = Notifications.settings(obj, reminded);
            }
            current = new State(
                enabled,
                holidayMode,
                List.copyOf(announcements),
                List.copyOf(featuredCollectionIds),
                List.copyOf(events), notifications
            );
            store.markLoaded();
            return true;
        } catch (IOException | RuntimeException e) {
            current = defaults;
            LOGGER.error("Failed to load community hub from {}. Community writes disabled", store.file(), e);
            return false;
        }
    }

    private void persist(State next) {
        if (store.file() == null) {
            throw new CommunityStorageException("Community storage is unavailable");
        }
        try {
            String content = GSON.toJson(toStorageJson(next));
            long size = content.getBytes(StandardCharsets.UTF_8).length;
            if (size > MAX_FILE_BYTES) {
                throw new CommunityStorageException("The change would exceed the community storage limit.");
            }
            store.saveUtf8(content);
        } catch (IOException | JsonIOException e) {
            LOGGER.error("Failed to save community data to {}", store.file(), e);
            throw new CommunityStorageException("Could not save community data. Check the server log.");
        }
    }

    private static JsonObject toStorageJson(State state) {
        JsonObject root = new JsonObject();
        root.addProperty("enabled", state.enabled());
        root.addProperty("holidayMode", state.holidayMode());
        JsonObject settings = state.notifications().settingsJson();
        settings.add("reminded", GSON.toJsonTree(state.notifications().reminded()));
        root.add("notifications", settings);
        JsonArray announcements = new JsonArray();
        for (Announcement announcement : state.announcements()) {
            announcements.add(toJson(announcement));
        }
        root.add("announcements", announcements);
        JsonArray featured = new JsonArray();
        for (String id : state.featuredCollectionIds()) {
            featured.add(id);
        }
        root.add("featuredCollectionIds", featured);
        JsonArray events = new JsonArray();
        for (MapEvent event : state.events()) {
            events.add(toStorageJson(event));
        }
        root.add("events", events);
        return root;
    }

    private static JsonObject toStorageJson(MapEvent event) {
        JsonObject obj = eventFields(event);
        obj.addProperty("recapPublished", event.recapPublished());
        obj.addProperty("recapNamesEnabled", event.recapNamesEnabled());
        return obj;
    }

    private static JsonObject eventFields(MapEvent event) {
        JsonObject obj = new JsonObject();
        obj.addProperty("id", event.id());
        obj.addProperty("title", event.title());
        obj.addProperty("description", event.description());
        obj.addProperty("startsAt", event.startsAt());
        obj.addProperty("endsAt", event.endsAt());
        obj.addProperty("targetType", event.targetType());
        obj.addProperty("areaPinId", event.areaPinId());
        JsonArray routePinIds = new JsonArray();
        if (event.routePinIds() != null) {
            for (String id : event.routePinIds()) {
                routePinIds.add(id);
            }
        }
        obj.add("routePinIds", routePinIds);
        obj.addProperty("huntMode", event.huntMode());
        obj.addProperty("sequentialClues", event.sequentialClues());
        JsonArray clues = new JsonArray();
        if (event.clues() != null) {
            for (String clue : event.clues()) {
                clues.add(clue == null ? "" : clue);
            }
        }
        obj.add("clues", clues);
        obj.addProperty("publishedAt", event.publishedAt());
        obj.addProperty("cancelledAt", event.cancelledAt());
        obj.addProperty("updatedAt", event.updatedAt());
        return obj;
    }

    private static JsonObject toAdminEventJson(
        MapEvent event,
        long now,
        Map<String, PinInfo> pinIndex,
        int[] counts
    ) {
        JsonObject obj = toStorageJson(event);
        obj.addProperty("status", statusOf(event, now));
        obj.add("destination", destinationOf(event, pinIndex));
        obj.addProperty("enrolledCount", counts[0]);
        obj.addProperty("completedCount", counts[1]);
        return obj;
    }

    private static JsonObject toPublicEventJson(
        MapEvent event,
        long now,
        Map<String, PinInfo> pinIndex,
        int[] counts
    ) {
        if (!event.huntMode()) {
            JsonObject obj = eventFields(event);
            obj.addProperty("status", statusOf(event, now));
            obj.add("destination", destinationOf(event, pinIndex));
            obj.addProperty("enrolledCount", counts[0]);
            obj.addProperty("completedCount", counts[1]);
            return obj;
        }

        JsonObject obj = eventFields(event);
        obj.addProperty("status", statusOf(event, now));
        List<String> routeIds = event.routePinIds() == null ? List.of() : event.routePinIds();
        String firstClue = TourChecklist.firstClue(event);

        // Spoiler-free public payload: hide all checkpoint IDs and future clues.
        obj.add("routePinIds", new JsonArray());
        obj.addProperty("huntMode", true);
        obj.addProperty("sequentialClues", event.sequentialClues());
        obj.addProperty("stageCount", routeIds.size());
        obj.addProperty("firstClue", firstClue);
        JsonArray publicClues = new JsonArray();
        for (String clue : TourChecklist.publicVisibleClues(event)) {
            publicClues.add(clue);
        }
        obj.add("clues", publicClues);
        obj.add("destination", huntDestination(event, pinIndex));
        obj.addProperty("enrolledCount", counts[0]);
        obj.addProperty("completedCount", counts[1]);
        return obj;
    }

    private static JsonObject huntDestination(MapEvent event, Map<String, PinInfo> pinIndex) {
        List<String> routeIds = event.routePinIds() == null ? List.of() : event.routePinIds();
        int stopCount = routeIds.size();
        int missingStops = 0;
        for (String id : routeIds) {
            PinInfo pin = id == null ? null : pinIndex.get(id);
            if (pin == null) {
                missingStops++;
            }
        }
        JsonObject dest = new JsonObject();
        dest.addProperty("type", "hunt");
        dest.addProperty("available", missingStops < stopCount);
        dest.addProperty("stageCount", stopCount);
        dest.addProperty("sequentialClues", event.sequentialClues());
        dest.addProperty("firstClue", TourChecklist.firstClue(event));
        return dest;
    }

    private static int[] countsFor(TourProgressStore tourProgress, String eventId) {
        if (tourProgress == null) {
            return new int[] {0, 0};
        }
        int[] counts = tourProgress.aggregateCounts(eventId);
        if (counts == null || counts.length < 2) {
            return new int[] {0, 0};
        }
        return new int[] {Math.max(0, counts[0]), Math.max(0, counts[1])};
    }

    /** Published, non-cancelled events currently open for participation. */
    public List<MapEvent> getActiveEvents() {
        State state = current;
        if (!state.enabled()) return List.of();
        List<MapEvent> result = new ArrayList<>();
        long now = System.currentTimeMillis();
        for (MapEvent event : state.events()) {
            if (isActiveStatus(statusOf(event, now))) {
                result.add(event);
            }
        }
        result.sort(publicEventComparator(System.currentTimeMillis()));
        return List.copyOf(result);
    }

    public MapEvent findEventById(String id) {
        if (id == null) {
            return null;
        }
        String target = id.trim();
        if (target.isEmpty()) {
            return null;
        }
        for (MapEvent event : current.events()) {
            if (event.id().equals(target)) {
                return event;
            }
        }
        return null;
    }

    EventCalendarIcs.Export eventCalendarIcs(String eventId, long now, String baseUrl) {
        if (eventId == null) {
            return null;
        }
        String target = eventId.trim();
        if (target.isEmpty()) {
            return null;
        }
        State state = current;
        if (!state.enabled()) {
            return null;
        }
        MapEvent event = null;
        for (MapEvent candidate : state.events()) {
            if (target.equals(candidate.id())) {
                event = candidate;
                break;
            }
        }
        if (event == null || event.publishedAt() <= 0 || event.cancelledAt() > 0 || now >= event.startsAt()) {
            return null;
        }
        String eventUrl = EventCalendarIcs.buildEventUrl(baseUrl, event.id());
        return EventCalendarIcs.build(event, now, eventUrl);
    }

    public MapEvent findPublishedEventByIdOrTitle(String query) {
        return findPublishedEventByIdOrTitle(query, false);
    }

    MapEvent findPublishedEventByIdOrTitle(String query, boolean requireUniqueTitle) {
        if (query == null) {
            return null;
        }
        String target = query.trim();
        if (target.isEmpty()) {
            return null;
        }
        State state = current;
        if (!state.enabled()) return null;
        MapEvent titleMatch = null;
        boolean ambiguous = false;
        for (MapEvent event : state.events()) {
            if (event.publishedAt() <= 0 || event.cancelledAt() != 0) {
                continue;
            }
            if (event.id().equals(target)) {
                return event;
            }
            if (event.title().equalsIgnoreCase(target)) {
                if (titleMatch == null) titleMatch = event;
                else ambiguous = true;
            }
        }
        if (ambiguous && requireUniqueTitle) {
            throw new IllegalArgumentException("Several events have this title. Use the event ID from the map link.");
        }
        return titleMatch;
    }

    private static String statusOf(MapEvent event, long now) {
        if (event.publishedAt() == 0) {
            return "draft";
        }
        if (event.cancelledAt() > 0) {
            return "cancelled";
        }
        if (now < event.startsAt()) {
            return "scheduled";
        }
        if (event.endsAt() > 0 && now >= event.endsAt()) {
            return "ended";
        }
        return "live";
    }

    private static boolean isActiveStatus(String status) {
        return "live".equals(status) || "scheduled".equals(status);
    }

    private static Comparator<MapEvent> publicEventComparator(long now) {
        return (a, b) -> {
            boolean aActive = isActiveStatus(statusOf(a, now));
            boolean bActive = isActiveStatus(statusOf(b, now));
            if (aActive != bActive) {
                return aActive ? -1 : 1;
            }
            if (aActive) {
                return Long.compare(a.startsAt(), b.startsAt());
            }
            return Long.compare(b.startsAt(), a.startsAt());
        };
    }

    private static JsonObject destinationOf(MapEvent event, Map<String, PinInfo> pinIndex) {
        if ("route".equals(event.targetType())) {
            return routeDestination(event.routePinIds(), pinIndex);
        }
        return areaDestination(event.areaPinId(), pinIndex);
    }

    private static JsonObject areaDestination(String areaPinId, Map<String, PinInfo> pinIndex) {
        JsonObject dest = new JsonObject();
        dest.addProperty("type", "area");
        dest.addProperty("pinId", areaPinId == null ? "" : areaPinId);
        PinInfo pin = areaPinId == null ? null : pinIndex.get(areaPinId);
        boolean available = pin != null && pin.radius() > 0;
        dest.addProperty("available", available);
        dest.addProperty("name", available ? pin.name() : "");
        dest.addProperty("dimension", available ? pin.dimension() : "");
        dest.addProperty("x", available ? pin.x() : 0);
        dest.addProperty("y", available ? pin.y() : 0);
        dest.addProperty("z", available ? pin.z() : 0);
        dest.addProperty("radius", available ? pin.radius() : 0);
        return dest;
    }

    private static JsonObject routeDestination(List<String> routePinIds, Map<String, PinInfo> pinIndex) {
        JsonObject dest = new JsonObject();
        dest.addProperty("type", "route");
        int stopCount = routePinIds.size();
        int missingStops = 0;
        JsonArray stops = new JsonArray();
        JsonObject firstStop = null;
        for (String id : routePinIds) {
            PinInfo pin = pinIndex.get(id);
            boolean missing = pin == null;
            if (missing) {
                missingStops++;
            }
            JsonObject stop = new JsonObject();
            stop.addProperty("id", id);
            stop.addProperty("name", missing ? "" : pin.name());
            stop.addProperty("dimension", missing ? "" : pin.dimension());
            stop.addProperty("x", missing ? 0 : pin.x());
            stop.addProperty("z", missing ? 0 : pin.z());
            stop.addProperty("missing", missing);
            stops.add(stop);
            if (!missing && firstStop == null) {
                JsonObject fs = new JsonObject();
                fs.addProperty("id", pin.id());
                fs.addProperty("name", pin.name());
                fs.addProperty("dimension", pin.dimension());
                fs.addProperty("x", pin.x());
                fs.addProperty("z", pin.z());
                firstStop = fs;
            }
        }
        dest.addProperty("available", missingStops < stopCount);
        dest.addProperty("stopCount", stopCount);
        dest.addProperty("missingStops", missingStops);
        dest.add("firstStop", firstStop == null ? JsonNull.INSTANCE : firstStop);
        dest.add("stops", stops);
        return dest;
    }

    private static Map<String, PinInfo> indexPins(List<PinInfo> pins) {
        Map<String, PinInfo> index = new LinkedHashMap<>();
        if (pins != null) {
            for (PinInfo pin : pins) {
                if (pin != null && pin.id() != null) {
                    index.putIfAbsent(pin.id(), pin);
                }
            }
        }
        return index;
    }

    private static JsonObject toJson(Announcement announcement) {
        JsonObject obj = new JsonObject();
        obj.addProperty("id", announcement.id());
        obj.addProperty("title", announcement.title());
        obj.addProperty("body", announcement.body());
        obj.addProperty("publishedAt", announcement.publishedAt());
        obj.addProperty("expiresAt", announcement.expiresAt());
        return obj;
    }

    private static int indexOfAnnouncement(List<Announcement> announcements, String id) {
        for (int i = 0; i < announcements.size(); i++) {
            if (announcements.get(i).id().equals(id)) {
                return i;
            }
        }
        return -1;
    }

    private static int indexOfEvent(List<MapEvent> events, String id) {
        for (int i = 0; i < events.size(); i++) {
            if (events.get(i).id().equals(id)) {
                return i;
            }
        }
        return -1;
    }

    private static MapEvent parseEvent(JsonObject obj, Set<String> seenIds) throws IOException {
        String id = requireString(obj, "id");
        if (id.isBlank() || id.length() > MAX_ID_LENGTH || !seenIds.add(id)) {
            throw new IOException("Invalid or duplicate event ID");
        }
        String title = requireString(obj, "title");
        if (title.isBlank() || title.length() > MAX_EVENT_TITLE_LENGTH) {
            throw new IOException("Invalid event title");
        }
        String description = requireString(obj, "description");
        if (description.length() > MAX_EVENT_DESCRIPTION_LENGTH) {
            throw new IOException("Invalid event description");
        }
        long startsAt = requireEpochMillis(obj, "startsAt");
        if (startsAt <= 0) {
            throw new IOException("Invalid event startsAt");
        }
        long endsAt = requireEpochMillis(obj, "endsAt");
        if (endsAt != 0 && endsAt <= startsAt) {
            throw new IOException("Invalid event endsAt");
        }
        String targetType = requireString(obj, "targetType");
        if (!"area".equals(targetType) && !"route".equals(targetType)) {
            throw new IOException("Invalid event targetType");
        }
        String areaPinId = requireString(obj, "areaPinId");
        List<String> routePinIds = parseRoutePinIds(obj);
        if ("area".equals(targetType)) {
            if (areaPinId.isBlank()) {
                throw new IOException("Area event must reference an area pin");
            }
            if (!routePinIds.isEmpty()) {
                throw new IOException("Area event must not have route pins");
            }
        } else {
            if (!areaPinId.isEmpty()) {
                throw new IOException("Route event must not have an area pin");
            }
            if (routePinIds.size() < MIN_ROUTE_STOPS || routePinIds.size() > MAX_ROUTE_STOPS) {
                throw new IOException(
                    "Route event must have " + MIN_ROUTE_STOPS + " to " + MAX_ROUTE_STOPS + " route pins"
                );
            }
        }
        boolean huntMode = parseOptionalBoolean(obj, "huntMode", false);
        boolean sequentialClues = parseOptionalBoolean(obj, "sequentialClues", true);
        List<String> clues = parseCluesForLoad(obj);
        if (huntMode && !"route".equals(targetType)) {
            throw new IOException("huntMode is only allowed for route events");
        }
        long publishedAt = requireEpochMillis(obj, "publishedAt");
        long cancelledAt = requireEpochMillis(obj, "cancelledAt");
        long updatedAt = requireEpochMillis(obj, "updatedAt");
        return new MapEvent(
            id,
            title,
            description,
            startsAt,
            endsAt,
            targetType,
            areaPinId,
            routePinIds,
            publishedAt,
            cancelledAt,
            updatedAt,
            huntMode,
            sequentialClues,
            clues
        ).withRecap(parseOptionalBoolean(obj, "recapPublished", false),
            parseOptionalBoolean(obj, "recapNamesEnabled", false));
    }

    private static List<String> parseCluesForLoad(JsonObject obj) throws IOException {
        JsonElement el = obj.get("clues");
        if (el == null || el.isJsonNull()) {
            return List.of();
        }
        if (!el.isJsonArray()) {
            throw new IOException("Field 'clues' must be an array of strings");
        }
        JsonArray array = el.getAsJsonArray();
        if (array.size() > MAX_ROUTE_STOPS) {
            throw new IOException("Too many clues");
        }
        List<String> clues = new ArrayList<>();
        for (JsonElement entry : array) {
            if (entry == null || !entry.isJsonPrimitive() || !entry.getAsJsonPrimitive().isString()) {
                throw new IOException("Clues must be strings");
            }
            String clue = entry.getAsString().trim();
            if (clue.length() > MAX_CLUE_LENGTH) {
                throw new IOException("Clue exceeds maximum length");
            }
            clues.add(clue);
        }
        return List.copyOf(clues);
    }

    private static boolean optionalBoolean(
        JsonObject obj,
        String key,
        boolean defaultValue
    ) {
        if (!obj.has(key) || obj.get(key).isJsonNull()) {
            return defaultValue;
        }
        JsonElement el = obj.get(key);
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isBoolean()) {
            throw new IllegalArgumentException("Field '" + key + "' must be a boolean");
        }
        return el.getAsBoolean();
    }

    private static boolean parseOptionalBoolean(
        JsonObject obj,
        String key,
        boolean defaultValue
    ) throws IOException {
        if (!obj.has(key) || obj.get(key).isJsonNull()) {
            return defaultValue;
        }
        JsonElement el = obj.get(key);
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isBoolean()) {
            throw new IOException("Field '" + key + "' must be a boolean");
        }
        return el.getAsBoolean();
    }

    private static List<String> validateClues(JsonObject body) {
        JsonElement el = body.get("clues");
        if (el == null || el.isJsonNull()) {
            return List.of();
        }
        if (!el.isJsonArray()) {
            throw new IllegalArgumentException("Field 'clues' must be an array of strings");
        }
        JsonArray array = el.getAsJsonArray();
        if (array.size() > MAX_ROUTE_STOPS) {
            throw new IllegalArgumentException(
                "At most " + MAX_ROUTE_STOPS + " clues are allowed"
            );
        }
        List<String> clues = new ArrayList<>();
        for (JsonElement entry : array) {
            if (entry == null || !entry.isJsonPrimitive() || !entry.getAsJsonPrimitive().isString()) {
                throw new IllegalArgumentException("Clues must be strings");
            }
            String clue = entry.getAsString().trim();
            if (clue.length() > MAX_CLUE_LENGTH) {
                throw new IllegalArgumentException(
                    "Clues must be at most " + MAX_CLUE_LENGTH + " characters"
                );
            }
            clues.add(clue);
        }
        return List.copyOf(clues);
    }

    private static List<String> parseRoutePinIds(JsonObject obj) throws IOException {
        JsonElement el = obj.get("routePinIds");
        if (el == null || !el.isJsonArray()) {
            throw new IOException("Field 'routePinIds' must be an array");
        }
        JsonArray array = el.getAsJsonArray();
        if (array.size() > MAX_ROUTE_STOPS) {
            throw new IOException("Too many route pins");
        }
        List<String> ids = new ArrayList<>();
        for (JsonElement entry : array) {
            if (!entry.isJsonPrimitive() || !entry.getAsJsonPrimitive().isString()) {
                throw new IOException("Route pin IDs must be strings");
            }
            String id = entry.getAsString();
            if (id.isBlank() || id.length() > MAX_ID_LENGTH) {
                throw new IOException("Invalid route pin ID");
            }
            ids.add(id);
        }
        return List.copyOf(ids);
    }

    private static List<String> parseCollectionIds(JsonObject body, List<CollectionInfo> collections) {
        JsonElement el = body.get("collectionIds");
        if (el == null || !el.isJsonArray()) {
            throw new IllegalArgumentException("Field 'collectionIds' must be an array of collection IDs");
        }
        JsonArray array = el.getAsJsonArray();
        if (array.size() > MAX_FEATURED_COLLECTIONS) {
            throw new IllegalArgumentException(
                "At most " + MAX_FEATURED_COLLECTIONS + " featured collections are allowed"
            );
        }
        Set<String> existingIds = new HashSet<>();
        for (CollectionInfo collection : collections) {
            if (collection != null && collection.id() != null) {
                existingIds.add(collection.id());
            }
        }
        Set<String> requested = new LinkedHashSet<>();
        for (JsonElement entry : array) {
            if (entry == null || !entry.isJsonPrimitive() || !entry.getAsJsonPrimitive().isString()) {
                throw new IllegalArgumentException("Collection IDs must be strings");
            }
            String id = entry.getAsString();
            if (id.isBlank() || id.length() > MAX_COLLECTION_ID_LENGTH) {
                throw new IllegalArgumentException("Invalid collection ID");
            }
            if (!existingIds.contains(id)) {
                throw new IllegalArgumentException("Collection not found: " + id);
            }
            requested.add(id);
        }
        return List.copyOf(requested);
    }

    private static String validateTitle(String title) {
        String trimmed = title.trim();
        if (trimmed.isEmpty()) {
            throw new IllegalArgumentException("Announcement title cannot be empty");
        }
        if (trimmed.length() > MAX_TITLE_LENGTH) {
            throw new IllegalArgumentException(
                "Announcement title must be at most " + MAX_TITLE_LENGTH + " characters"
            );
        }
        return trimmed;
    }

    private static String validateBody(String body) {
        String trimmed = body.trim();
        if (trimmed.isEmpty()) {
            throw new IllegalArgumentException("Announcement body cannot be empty");
        }
        if (trimmed.length() > MAX_BODY_LENGTH) {
            throw new IllegalArgumentException(
                "Announcement body must be at most " + MAX_BODY_LENGTH + " characters"
            );
        }
        return trimmed;
    }

    private static String validateEventTitle(String title) {
        String trimmed = title.trim();
        if (trimmed.isEmpty()) {
            throw new IllegalArgumentException("Event title cannot be empty");
        }
        if (trimmed.length() > MAX_EVENT_TITLE_LENGTH) {
            throw new IllegalArgumentException(
                "Event title must be at most " + MAX_EVENT_TITLE_LENGTH + " characters"
            );
        }
        return trimmed;
    }

    private static String validateEventDescription(String description) {
        if (description == null) {
            return "";
        }
        String trimmed = description.trim();
        if (trimmed.length() > MAX_EVENT_DESCRIPTION_LENGTH) {
            throw new IllegalArgumentException(
                "Event description must be at most " + MAX_EVENT_DESCRIPTION_LENGTH + " characters"
            );
        }
        return trimmed;
    }

    private static String validateAreaPin(String areaPinId, List<PinInfo> pins) {
        String id = areaPinId.trim();
        if (id.isEmpty()) {
            throw new IllegalArgumentException("Field 'areaPinId' is required for area events");
        }
        PinInfo pin = findPin(pins, id);
        if (pin == null || pin.radius() <= 0) {
            throw new IllegalArgumentException("Area pin not found or has no radius: " + id);
        }
        return id;
    }

    private static List<String> validateRoutePinIds(JsonObject body, List<PinInfo> pins) {
        JsonElement el = body.get("routePinIds");
        if (el == null || !el.isJsonArray()) {
            throw new IllegalArgumentException("Field 'routePinIds' must be an array of pin IDs");
        }
        JsonArray array = el.getAsJsonArray();
        if (array.size() < MIN_ROUTE_STOPS || array.size() > MAX_ROUTE_STOPS) {
            throw new IllegalArgumentException(
                "Route events require " + MIN_ROUTE_STOPS + " to " + MAX_ROUTE_STOPS + " route pins"
            );
        }
        List<String> ids = new ArrayList<>();
        for (JsonElement entry : array) {
            if (entry == null || !entry.isJsonPrimitive() || !entry.getAsJsonPrimitive().isString()) {
                throw new IllegalArgumentException("Route pin IDs must be strings");
            }
            String id = entry.getAsString().trim();
            if (id.isEmpty()) {
                throw new IllegalArgumentException("Route pin IDs cannot be empty");
            }
            if (findPin(pins, id) == null) {
                throw new IllegalArgumentException("Route pin not found: " + id);
            }
            ids.add(id);
        }
        return List.copyOf(ids);
    }

    private static PinInfo findPin(List<PinInfo> pins, String id) {
        if (pins == null) {
            return null;
        }
        for (PinInfo pin : pins) {
            if (pin != null && id.equals(pin.id())) {
                return pin;
            }
        }
        return null;
    }

    private static String requireString(JsonObject obj, String key) {
        String value = optionalString(obj, key);
        if (value == null) {
            throw new IllegalArgumentException("Field '" + key + "' is required");
        }
        return value;
    }

    private static String requireId(JsonObject obj) {
        String id = requireString(obj, "id").trim();
        if (id.isEmpty()) {
            throw new IllegalArgumentException("Field 'id' is required");
        }
        return id;
    }

    private static List<String> parseStringList(JsonObject obj, String key) {
        JsonElement el = obj.get(key);
        if (el == null || el.isJsonNull()) return List.of();
        if (!el.isJsonArray()) throw new IllegalArgumentException("Field '" + key + "' must be an array of strings");
        List<String> result = new ArrayList<>();
        for (JsonElement entry : el.getAsJsonArray()) {
            if (entry == null || !entry.isJsonPrimitive() || !entry.getAsJsonPrimitive().isString()) {
                throw new IllegalArgumentException("Field '" + key + "' must contain only strings");
            }
            result.add(entry.getAsString());
        }
        return List.copyOf(result);
    }

    private static String optionalString(JsonObject obj, String key) {
        if (!obj.has(key) || obj.get(key).isJsonNull()) {
            return null;
        }
        JsonElement el = obj.get(key);
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isString()) {
            throw new IllegalArgumentException("Field '" + key + "' must be a string");
        }
        return el.getAsString();
    }

    private static boolean requireBoolean(JsonObject obj, String key) {
        JsonElement el = obj.get(key);
        if (el == null || !el.isJsonPrimitive() || !el.getAsJsonPrimitive().isBoolean()) {
            throw new IllegalArgumentException("Field '" + key + "' must be a boolean");
        }
        return el.getAsBoolean();
    }

    private static long requireEpochMillis(JsonObject obj, String key) {
        JsonElement el = obj.get(key);
        if (el == null || !el.isJsonPrimitive() || !el.getAsJsonPrimitive().isNumber()) {
            throw new IllegalArgumentException("Field '" + key + "' must be an epoch millis number");
        }
        try {
            long value = el.getAsBigDecimal().longValueExact();
            if (value < 0 || value > MAX_EXPIRY_MILLIS) {
                throw new IllegalArgumentException(
                    "Field '" + key + "' must be a valid epoch millis value through year 9999"
                );
            }
            return value;
        } catch (ArithmeticException | NumberFormatException e) {
            throw new IllegalArgumentException(
                "Field '" + key + "' must be a non-negative integer epoch millis value"
            );
        }
    }

    private static long requirePositiveEpochMillis(JsonObject obj, String key) {
        long value = requireEpochMillis(obj, key);
        if (value <= 0) {
            throw new IllegalArgumentException(
                "Field '" + key + "' must be a positive epoch millis value"
            );
        }
        return value;
    }

    private static long requireOptionalEpochMillis(JsonObject obj, String key) {
        if (!obj.has(key) || obj.get(key).isJsonNull()) {
            return 0;
        }
        return requireEpochMillis(obj, key);
    }

}
