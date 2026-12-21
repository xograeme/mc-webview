package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonIOException;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.server.MinecraftServer;
import net.minecraft.util.WorldSavePath;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.io.InputStream;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Per-world optional Community Hub state. Drafts stay private: only explicitly
 * published, unexpired announcements and existing featured collections are
 * included in the public JSON payload.
 */
public final class CommunityHub {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    private static final long MAX_FILE_BYTES = 1024L * 1024L;
    private static final long MAX_EXPIRY_MILLIS = 253_402_300_799_999L; // End of 9999 in UTC.

    public static final int MAX_ANNOUNCEMENTS = 50;
    public static final int MAX_FEATURED_COLLECTIONS = 8;
    public static final int MAX_TITLE_LENGTH = 80;
    public static final int MAX_BODY_LENGTH = 2000;
    private static final int MAX_ID_LENGTH = 80;
    private static final int MAX_COLLECTION_ID_LENGTH = 128;

    public record Announcement(String id, String title, String body, long publishedAt, long expiresAt) {}

    public record CollectionInfo(String id, String name) {}

    public static final class CommunityStorageException extends IllegalStateException {
        private CommunityStorageException(String message) {
            super(message);
        }
    }

    private record State(boolean enabled, List<Announcement> announcements, List<String> featuredCollectionIds) {}

    private final Object lock = new Object();
    private volatile State current = emptyState();
    private Path storageFile;
    private boolean storageReady;

    public void start(MinecraftServer server) {
        Path file = server.getSavePath(WorldSavePath.ROOT).resolve("mcwebview-community.json");
        start(file);
    }

    public void start(Path filePath) {
        synchronized (lock) {
            this.storageFile = filePath.toAbsolutePath();
            this.storageReady = false;
            this.current = emptyState();
            this.storageReady = loadFromDiskLocked();
            LOGGER.info(
                "MC WebView community hub ready (storage: {}, enabled: {}, announcements: {})",
                filePath,
                current.enabled(),
                current.announcements().size()
            );
        }
    }

    public void stop() {
        synchronized (lock) {
            this.storageFile = null;
            this.storageReady = false;
            this.current = emptyState();
        }
    }

    private static State emptyState() {
        return new State(false, List.of(), List.of());
    }

    public JsonObject publicJson(long now, List<CollectionInfo> collections) {
        State state = current;
        JsonObject result = new JsonObject();
        result.addProperty("enabled", state.enabled());
        JsonArray announcements = new JsonArray();
        JsonArray featured = new JsonArray();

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
        }

        result.add("announcements", announcements);
        result.add("featuredCollections", featured);
        return result;
    }

    public JsonObject adminJson(List<CollectionInfo> collections) {
        State state = current;
        List<CollectionInfo> safeCollections = collections == null ? List.of() : collections;

        JsonObject result = new JsonObject();
        result.addProperty("enabled", state.enabled());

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
        return result;
    }

    public JsonObject handleAction(JsonObject body, List<CollectionInfo> collections) {
        if (body == null) {
            throw new IllegalArgumentException("Request body must be a JSON object");
        }
        String action = requireString(body, "action");
        if (action.isBlank()) {
            throw new IllegalArgumentException("Field 'action' is required");
        }
        List<CollectionInfo> safeCollections = collections == null ? List.of() : collections;

        synchronized (lock) {
            requireWritableStorage();
            State state = current;
            switch (action) {
                case "setEnabled": {
                    boolean enabled = requireBoolean(body, "enabled");
                    if (enabled == state.enabled()) {
                        return adminJson(safeCollections);
                    }
                    return commit(new State(enabled, state.announcements(), state.featuredCollectionIds()), safeCollections);
                }
                case "setFeatured": {
                    List<String> requested = parseCollectionIds(body, safeCollections);
                    if (requested.equals(state.featuredCollectionIds())) {
                        return adminJson(safeCollections);
                    }
                    return commit(new State(state.enabled(), state.announcements(), requested), safeCollections);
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
                    return commit(new State(state.enabled(), List.copyOf(next), state.featuredCollectionIds()), safeCollections);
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
                    return commit(new State(state.enabled(), List.copyOf(next), state.featuredCollectionIds()), safeCollections);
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
                    return commit(new State(state.enabled(), List.copyOf(next), state.featuredCollectionIds()), safeCollections);
                }
                case "delete": {
                    String id = requireId(body);
                    List<Announcement> next = new ArrayList<>(state.announcements());
                    int index = indexOfAnnouncement(next, id);
                    if (index < 0) {
                        throw new IllegalArgumentException("Announcement not found: " + id);
                    }
                    next.remove(index);
                    return commit(new State(state.enabled(), List.copyOf(next), state.featuredCollectionIds()), safeCollections);
                }
                default:
                    throw new IllegalArgumentException("Unknown community action: " + action);
            }
        }
    }

    private JsonObject commit(State next, List<CollectionInfo> collections) {
        persist(next);
        current = next;
        return adminJson(collections);
    }

    private void requireWritableStorage() {
        if (!storageReady || storageFile == null) {
            throw new CommunityStorageException(
                "Community storage is unavailable. Check the server log and restart after recovering the community file."
            );
        }
    }

    private boolean loadFromDiskLocked() {
        State defaults = emptyState();
        current = defaults;
        try {
            if (Files.notExists(storageFile)) {
                return true;
            }
            if (Files.size(storageFile) > MAX_FILE_BYTES) {
                LOGGER.warn(
                    "MC WebView community file exceeds {} bytes. Community writes disabled for {}",
                    MAX_FILE_BYTES,
                    storageFile
                );
                return false;
            }
            byte[] raw;
            try (InputStream in = Files.newInputStream(storageFile)) {
                raw = in.readNBytes((int) MAX_FILE_BYTES + 1);
            }
            if (raw.length > MAX_FILE_BYTES) {
                LOGGER.warn(
                    "MC WebView community file exceeds {} bytes. Community writes disabled for {}",
                    MAX_FILE_BYTES,
                    storageFile
                );
                return false;
            }
            String text = new String(raw, StandardCharsets.UTF_8);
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

            current = new State(
                enabled,
                List.copyOf(announcements),
                List.copyOf(featuredCollectionIds)
            );
            return true;
        } catch (NoSuchFileException e) {
            return true;
        } catch (IOException | RuntimeException e) {
            current = defaults;
            LOGGER.error("Failed to load community hub from {}. Community writes disabled", storageFile, e);
            return false;
        }
    }

    private void persist(State next) {
        if (storageFile == null) {
            throw new CommunityStorageException("Community storage is unavailable");
        }
        try {
            Path parent = storageFile.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            Path tempFile = Files.createTempFile(parent, "mcwebview-community", ".tmp");
            try {
                try (Writer writer = Files.newBufferedWriter(tempFile, StandardCharsets.UTF_8)) {
                    GSON.toJson(toStorageJson(next), writer);
                }
                if (Files.size(tempFile) > MAX_FILE_BYTES) {
                    throw new CommunityStorageException("The change would exceed the community storage limit.");
                }
                try {
                    Files.move(
                        tempFile,
                        storageFile,
                        StandardCopyOption.REPLACE_EXISTING,
                        StandardCopyOption.ATOMIC_MOVE
                    );
                } catch (AtomicMoveNotSupportedException e) {
                    Files.move(tempFile, storageFile, StandardCopyOption.REPLACE_EXISTING);
                }
            } finally {
                Files.deleteIfExists(tempFile);
            }
        } catch (IOException | JsonIOException e) {
            LOGGER.error("Failed to save community data to {}", storageFile, e);
            throw new CommunityStorageException("Could not save community data. Check the server log.");
        }
    }

    private static JsonObject toStorageJson(State state) {
        JsonObject root = new JsonObject();
        root.addProperty("enabled", state.enabled());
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
        return root;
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

}
