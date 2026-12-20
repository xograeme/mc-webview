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
import java.io.Reader;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

public final class PinStore {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Pattern HEX_COLOR_PATTERN = Pattern.compile("^#[0-9a-fA-F]{6}$");
    private static final long MAX_STORAGE_BYTES = 8L * 1024L * 1024L;

    public static final int MAX_NAME_LENGTH = 48;
    public static final int MAX_NOTE_LENGTH = 160;
    public static final int MAX_CREATED_BY_LENGTH = 32;
    public static final int MAX_DIMENSION_LENGTH = 64;
    public static final int MIN_AREA_RADIUS = 16;
    public static final int MAX_AREA_RADIUS = 2048;

    public static final List<String> CATEGORIES = List.of("base", "portal", "town", "farm", "poi", "other");

    private static final Map<String, String> CATEGORY_COLORS = Map.of(
        "base", "#22c55e",
        "portal", "#a855f7",
        "town", "#38bdf8",
        "farm", "#eab308",
        "poi", "#f97316",
        "other", "#94a3b8"
    );

    public record Pin(
        String id,
        String name,
        String category,
        String dimension,
        int x,
        int y,
        int z,
        String note,
        String color,
        String createdBy,
        long createdAt,
        long updatedAt,
        boolean locked,
        int radius
    ) {}

    public static final class PinLockedException extends IllegalStateException {
        public PinLockedException(String message) {
            super(message);
        }
    }

    public static final class PinNotFoundException extends IllegalArgumentException {
        public PinNotFoundException(String message) {
            super(message);
        }
    }

    public static final class PinLimitReachedException extends IllegalStateException {
        public PinLimitReachedException(String message) {
            super(message);
        }
    }

    public static final class PinStorageException extends IllegalStateException {
        private PinStorageException(String message) {
            super(message);
        }
    }

    private final Object lock = new Object();
    private Map<String, Pin> pinsById = new LinkedHashMap<>();
    private Path storageFile;
    private boolean storageReady;
    final WaypointCollections collections = new WaypointCollections();
    final PortalPairs portalPairs = new PortalPairs();

    public void start(MinecraftServer server) {
        Path file = server.getSavePath(WorldSavePath.ROOT).resolve("mcwebview-pins.json");
        start(file);
    }

    public void start(Path filePath) {
        synchronized (lock) {
            this.storageFile = filePath.toAbsolutePath();
            this.pinsById.clear();
            storageReady = loadFromDiskLocked();
            try {
                collections.start(filePath.toAbsolutePath().resolveSibling("mcwebview-collections.json"));
            } catch (IOException ex) {
                LOGGER.warn("Could not load waypoint collections", ex);
            }
            try {
                portalPairs.start(filePath.toAbsolutePath().resolveSibling("mcwebview-portal-pairs.json"));
            } catch (IOException ex) {
                LOGGER.warn("Could not load portal pairs", ex);
            }
            LOGGER.info("MC WebView pin store ready (storage: {}, pins: {})", filePath, pinsById.size());
        }
    }

    public void stop() {
        synchronized (lock) {
            this.storageFile = null;
            storageReady = false;
            collections.stop();
            portalPairs.stop();
            this.pinsById.clear();
        }
    }

    public int size() {
        synchronized (lock) {
            return pinsById.size();
        }
    }

    java.util.Set<String> pinIds() {
        synchronized (lock) {
            return java.util.Set.copyOf(pinsById.keySet());
        }
    }

    PortalPairs.Pair pairPortals(String overworldId, String netherId) throws IOException {
        synchronized (lock) {
            if (!PortalPairs.eligible(pinsById.get(overworldId), PortalPairs.OVERWORLD)
                || !PortalPairs.eligible(pinsById.get(netherId), PortalPairs.NETHER)) {
                throw new IllegalArgumentException("Choose an existing portal waypoint in each dimension");
            }
            return portalPairs.add(overworldId, netherId);
        }
    }

    public List<Pin> listPins(String optionalDim) {
        synchronized (lock) {
            String filterDim = (optionalDim != null && !optionalDim.isBlank()) ? optionalDim.trim() : null;
            List<Pin> result = new ArrayList<>();
            for (Pin pin : pinsById.values()) {
                if (filterDim == null || pin.dimension().equals(filterDim)) {
                    result.add(pin);
                }
            }
            return Collections.unmodifiableList(result);
        }
    }

    public Pin getPin(String id) {
        if (id == null || id.isBlank()) {
            return null;
        }
        synchronized (lock) {
            return pinsById.get(id.trim());
        }
    }

    public Pin findByName(String name, String optionalDim) {
        if (name == null || name.isBlank()) {
            return null;
        }
        String target = name.trim();
        String filterDim = (optionalDim != null && !optionalDim.isBlank()) ? optionalDim.trim() : null;
        synchronized (lock) {
            for (Pin pin : pinsById.values()) {
                if (filterDim != null && !pin.dimension().equals(filterDim)) {
                    continue;
                }
                if (pin.name().equalsIgnoreCase(target)) {
                    return pin;
                }
            }
            return null;
        }
    }

    public List<Pin> findAllByName(String name) {
        if (name == null || name.isBlank()) {
            return List.of();
        }
        String target = name.trim();
        synchronized (lock) {
            List<Pin> matches = new ArrayList<>();
            for (Pin pin : pinsById.values()) {
                if (pin.name().equalsIgnoreCase(target)) {
                    matches.add(pin);
                }
            }
            return Collections.unmodifiableList(matches);
        }
    }

    public Pin addPin(
        String name,
        String category,
        String dimension,
        int x,
        int y,
        int z,
        String note,
        String color,
        String createdBy,
        int maxPins
    ) {
        return addPin(name, category, dimension, x, y, z, note, color, createdBy, maxPins, 0);
    }

    public Pin addPin(
        String name,
        String category,
        String dimension,
        int x,
        int y,
        int z,
        String note,
        String color,
        String createdBy,
        int maxPins,
        Integer radius
    ) {
        String cleanName = validateName(name);
        String cleanCategory = normalizeCategory(category, true);
        String cleanDimension = validateDimension(dimension);
        String cleanNote = validateNote(note);
        String cleanColor = normalizeColor(color, cleanCategory);
        String cleanCreatedBy = normalizeCreatedBy(createdBy);
        int cleanRadius = normalizeRadius(radius);

        synchronized (lock) {
            requireWritableStorage();
            int limit = Math.max(1, maxPins);
            if (pinsById.size() >= limit) {
                throw new PinLimitReachedException("Maximum pin limit (" + limit + ") reached");
            }
            String id = generateIdLocked();
            long now = System.currentTimeMillis();
            Pin pin = new Pin(
                id,
                cleanName,
                cleanCategory,
                cleanDimension,
                x,
                y,
                z,
                cleanNote,
                cleanColor,
                cleanCreatedBy,
                now,
                now,
                false,
                cleanRadius
            );
            persistPinChange(id, pin);
            return pin;
        }
    }

    public Pin updatePin(
        String id,
        String name,
        String category,
        String dimension,
        Integer x,
        Integer y,
        Integer z,
        String note,
        String color,
        Boolean locked,
        boolean isAdmin
    ) {
        return updatePin(id, name, category, dimension, x, y, z, note, color, locked, null, isAdmin);
    }

    public Pin updatePin(
        String id,
        String name,
        String category,
        String dimension,
        Integer x,
        Integer y,
        Integer z,
        String note,
        String color,
        Boolean locked,
        Integer radius,
        boolean isAdmin
    ) {
        if (id == null || id.isBlank()) {
            throw new IllegalArgumentException("Pin id is required");
        }
        synchronized (lock) {
            requireWritableStorage();
            Pin existing = pinsById.get(id.trim());
            if (existing == null) {
                throw new PinNotFoundException("Pin not found: " + id);
            }
            if (existing.locked() && !isAdmin) {
                throw new PinLockedException("Pin '" + existing.name() + "' is locked by an admin");
            }

            String nextName = name != null ? validateName(name) : existing.name();
            String nextCategory = category != null ? normalizeCategory(category, false) : existing.category();
            String nextDimension = dimension != null ? validateDimension(dimension) : existing.dimension();
            int nextX = x != null ? x : existing.x();
            int nextY = y != null ? y : existing.y();
            int nextZ = z != null ? z : existing.z();
            String nextNote = note != null ? validateNote(note) : existing.note();

            String nextColor;
            if (color != null && !color.isBlank()) {
                nextColor = normalizeColor(color, nextCategory);
            } else if (!nextCategory.equals(existing.category())
                && existing.color().equalsIgnoreCase(defaultColorForCategory(existing.category()))) {
                nextColor = defaultColorForCategory(nextCategory);
            } else {
                nextColor = existing.color();
            }

            boolean nextLocked = (locked != null && isAdmin) ? locked : existing.locked();
            int nextRadius = radius != null ? normalizeRadius(radius) : existing.radius();

            Pin updated = new Pin(
                existing.id(),
                nextName,
                nextCategory,
                nextDimension,
                nextX,
                nextY,
                nextZ,
                nextNote,
                nextColor,
                existing.createdBy(),
                existing.createdAt(),
                System.currentTimeMillis(),
                nextLocked,
                nextRadius
            );
            persistPinChange(existing.id(), updated);
            return updated;
        }
    }

    public Pin deletePin(String id, boolean isAdmin) {
        if (id == null || id.isBlank()) {
            throw new IllegalArgumentException("Pin id is required");
        }
        synchronized (lock) {
            requireWritableStorage();
            Pin existing = pinsById.get(id.trim());
            if (existing == null) {
                throw new PinNotFoundException("Pin not found: " + id);
            }
            if (existing.locked() && !isAdmin) {
                throw new PinLockedException("Pin '" + existing.name() + "' is locked by an admin");
            }
            persistPinChange(existing.id(), null);
            return existing;
        }
    }

    public Pin setLocked(String idOrName, boolean locked) {
        if (idOrName == null || idOrName.isBlank()) {
            throw new IllegalArgumentException("Pin id or name is required");
        }
        String key = idOrName.trim();
        synchronized (lock) {
            requireWritableStorage();
            Pin existing = pinsById.get(key);
            if (existing == null) {
                for (Pin candidate : pinsById.values()) {
                    if (candidate.name().equalsIgnoreCase(key)) {
                        existing = candidate;
                        break;
                    }
                }
            }
            if (existing == null) {
                throw new PinNotFoundException("Pin not found: " + idOrName);
            }
            Pin updated = new Pin(
                existing.id(),
                existing.name(),
                existing.category(),
                existing.dimension(),
                existing.x(),
                existing.y(),
                existing.z(),
                existing.note(),
                existing.color(),
                existing.createdBy(),
                existing.createdAt(),
                System.currentTimeMillis(),
                locked,
                existing.radius()
            );
            persistPinChange(existing.id(), updated);
            return updated;
        }
    }

    public JsonArray toJsonArray() {
        return toJsonArray(null);
    }

    public JsonArray toJsonArray(String optionalDim) {
        JsonArray arr = new JsonArray();
        for (Pin pin : listPins(optionalDim)) {
            arr.add(toJsonObject(pin));
        }
        return arr;
    }

    public static JsonObject toJsonObject(Pin pin) {
        JsonObject obj = new JsonObject();
        obj.addProperty("id", pin.id());
        obj.addProperty("name", pin.name());
        obj.addProperty("category", pin.category());
        obj.addProperty("dimension", pin.dimension());
        obj.addProperty("x", pin.x());
        obj.addProperty("y", pin.y());
        obj.addProperty("z", pin.z());
        obj.addProperty("note", pin.note());
        obj.addProperty("color", pin.color());
        obj.addProperty("createdBy", pin.createdBy());
        obj.addProperty("createdAt", pin.createdAt());
        obj.addProperty("updatedAt", pin.updatedAt());
        obj.addProperty("locked", pin.locked());
        obj.addProperty("radius", pin.radius());
        return obj;
    }

    public static boolean isValidCategory(String category) {
        return category != null && CATEGORY_COLORS.containsKey(category.trim().toLowerCase(Locale.ROOT));
    }

    public static String defaultColorForCategory(String category) {
        if (category == null) {
            return CATEGORY_COLORS.get("other");
        }
        return CATEGORY_COLORS.getOrDefault(category.trim().toLowerCase(Locale.ROOT), CATEGORY_COLORS.get("other"));
    }

    private String generateIdLocked() {
        for (int attempt = 0; attempt < 16; attempt++) {
            int value = RANDOM.nextInt();
            String id = String.format(Locale.ROOT, "pin_%08x", value);
            if (!pinsById.containsKey(id)) {
                return id;
            }
        }
        return "pin_" + Long.toHexString(System.nanoTime());
    }

    private boolean loadFromDiskLocked() {
        try {
            if (Files.size(storageFile) > MAX_STORAGE_BYTES) {
                LOGGER.warn("MC WebView pin store file exceeds {} bytes. Pin writes disabled for {}", MAX_STORAGE_BYTES, storageFile);
                return false;
            }
        } catch (NoSuchFileException e) {
            return true;
        } catch (IOException e) {
            LOGGER.warn("Failed to inspect pin store {}. Pin writes disabled", storageFile, e);
            return false;
        }
        try (Reader reader = Files.newBufferedReader(storageFile, StandardCharsets.UTF_8)) {
            JsonElement parsed = JsonParser.parseReader(reader);
            JsonArray arr = null;
            if (parsed != null && parsed.isJsonArray()) {
                arr = parsed.getAsJsonArray();
            } else if (parsed != null && parsed.isJsonObject() && parsed.getAsJsonObject().has("pins")) {
                JsonElement pinsEl = parsed.getAsJsonObject().get("pins");
                if (pinsEl != null && pinsEl.isJsonArray()) {
                    arr = pinsEl.getAsJsonArray();
                }
            }
            if (arr == null) {
                throw new IOException("Expected a pin array");
            }
            long now = System.currentTimeMillis();
            for (JsonElement el : arr) {
                if (!el.isJsonObject()) {
                    continue;
                }
                JsonObject obj = el.getAsJsonObject();
                try {
                    String id = getStringOrNull(obj, "id");
                    if (id == null || id.isBlank()) {
                        id = generateIdLocked();
                    }
                    String name = validateName(getStringOrNull(obj, "name"));
                    String category = normalizeCategory(getStringOrNull(obj, "category"), true);
                    String dimension = validateDimension(getStringOrNull(obj, "dimension"));
                    int x = getIntOrDefault(obj, "x", 0);
                    int y = getIntOrDefault(obj, "y", 64);
                    int z = getIntOrDefault(obj, "z", 0);
                    String note = truncate(getStringOrNull(obj, "note"), MAX_NOTE_LENGTH);
                    String color = normalizeColor(getStringOrNull(obj, "color"), category);
                    String createdBy = normalizeCreatedBy(getStringOrNull(obj, "createdBy"));
                    long createdAt = getLongOrDefault(obj, "createdAt", now);
                    long updatedAt = getLongOrDefault(obj, "updatedAt", createdAt);
                    boolean locked = getBoolOrDefault(obj, "locked", false);
                    int radius = normalizeRadius(getIntOrDefault(obj, "radius", 0));

                    pinsById.put(id, new Pin(
                        id, name, category, dimension, x, y, z, note, color, createdBy, createdAt, updatedAt, locked, radius
                    ));
                } catch (IllegalArgumentException e) {
                    LOGGER.warn("Skipping invalid pin entry in {}: {}", storageFile, e.getMessage());
                }
            }
        } catch (IOException | RuntimeException e) {
            pinsById.clear();
            LOGGER.error("Failed to load pins from {}. Pin writes disabled", storageFile, e);
            return false;
        }
        return true;
    }

    private void requireWritableStorage() {
        if (!storageReady) {
            throw new PinStorageException("Pin storage is unavailable. Check the server log and restart after recovering the pin file.");
        }
    }

    private void persistPinChange(String id, Pin pin) {
        Map<String, Pin> next = new LinkedHashMap<>(pinsById);
        if (pin == null) {
            next.remove(id);
        } else {
            next.put(id, pin);
        }
        JsonArray arr = new JsonArray();
        for (Pin entry : next.values()) {
            arr.add(toJsonObject(entry));
        }
        try {
            Path parent = storageFile.getParent();
            Files.createDirectories(parent);
            Path tempFile = Files.createTempFile(parent, "mcwebview-pins", ".tmp");
            try {
                try (Writer writer = Files.newBufferedWriter(tempFile, StandardCharsets.UTF_8)) {
                    GSON.toJson(arr, writer);
                }
                if (Files.size(tempFile) > MAX_STORAGE_BYTES) {
                    throw new PinStorageException("The change would exceed the 8 MiB pin storage limit.");
                }
                try {
                    Files.move(tempFile, storageFile, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
                } catch (AtomicMoveNotSupportedException e) {
                    Files.move(tempFile, storageFile, StandardCopyOption.REPLACE_EXISTING);
                }
            } finally {
                Files.deleteIfExists(tempFile);
            }
        } catch (IOException | JsonIOException e) {
            LOGGER.error("Failed to save pins to {}", storageFile, e);
            throw new PinStorageException("Could not save pins. Check the server log.");
        }
        pinsById = next;
    }

    private static String validateName(String name) {
        if (name == null) {
            throw new IllegalArgumentException("Pin name is required");
        }
        String trimmed = name.trim();
        if (trimmed.isEmpty()) {
            throw new IllegalArgumentException("Pin name cannot be empty");
        }
        if (trimmed.length() > MAX_NAME_LENGTH) {
            throw new IllegalArgumentException("Pin name must be at most " + MAX_NAME_LENGTH + " characters");
        }
        return trimmed;
    }

    private static String normalizeCategory(String category, boolean defaultWhenBlank) {
        if (category == null || category.isBlank()) {
            if (defaultWhenBlank) {
                return "other";
            }
            throw new IllegalArgumentException("Invalid category. Must be one of: " + String.join(", ", CATEGORIES));
        }
        String lower = category.trim().toLowerCase(Locale.ROOT);
        if (!CATEGORY_COLORS.containsKey(lower)) {
            throw new IllegalArgumentException("Invalid category '" + category + "'. Must be one of: " + String.join(", ", CATEGORIES));
        }
        return lower;
    }

    private static String validateDimension(String dimension) {
        if (dimension == null || dimension.isBlank()) {
            throw new IllegalArgumentException("Dimension is required");
        }
        String trimmed = dimension.trim();
        if (trimmed.length() > MAX_DIMENSION_LENGTH) {
            throw new IllegalArgumentException("Dimension id is too long");
        }
        return trimmed;
    }

    private static String validateNote(String note) {
        if (note == null) {
            return "";
        }
        String trimmed = note.trim();
        if (trimmed.length() > MAX_NOTE_LENGTH) {
            throw new IllegalArgumentException("Pin note must be at most " + MAX_NOTE_LENGTH + " characters");
        }
        return trimmed;
    }

    private static String normalizeColor(String color, String category) {
        if (color != null && !color.isBlank()) {
            String trimmed = color.trim();
            if (HEX_COLOR_PATTERN.matcher(trimmed).matches()) {
                return trimmed.toLowerCase(Locale.ROOT);
            }
        }
        return defaultColorForCategory(category);
    }

    public static int normalizeRadius(Integer radius) {
        if (radius == null || radius <= 0) {
            return 0;
        }
        if (radius < MIN_AREA_RADIUS) {
            return MIN_AREA_RADIUS;
        }
        return Math.min(MAX_AREA_RADIUS, radius);
    }

    private static String normalizeCreatedBy(String createdBy) {
        if (createdBy == null || createdBy.isBlank()) {
            return "Web";
        }
        return truncate(createdBy.trim(), MAX_CREATED_BY_LENGTH);
    }

    private static String truncate(String s, int maxLen) {
        if (s == null) {
            return "";
        }
        String trimmed = s.trim();
        return trimmed.length() <= maxLen ? trimmed : trimmed.substring(0, maxLen);
    }

    private static String getStringOrNull(JsonObject obj, String key) {
        JsonElement el = obj.get(key);
        return (el != null && el.isJsonPrimitive()) ? el.getAsString() : null;
    }

    private static int getIntOrDefault(JsonObject obj, String key, int def) {
        JsonElement el = obj.get(key);
        if (el != null && el.isJsonPrimitive()) {
            try {
                return (int) Math.round(el.getAsDouble());
            } catch (Exception ignored) {
                return def;
            }
        }
        return def;
    }

    private static long getLongOrDefault(JsonObject obj, String key, long def) {
        JsonElement el = obj.get(key);
        if (el != null && el.isJsonPrimitive()) {
            try {
                return el.getAsLong();
            } catch (Exception ignored) {
                return def;
            }
        }
        return def;
    }

    private static boolean getBoolOrDefault(JsonObject obj, String key, boolean def) {
        JsonElement el = obj.get(key);
        if (el != null && el.isJsonPrimitive()) {
            try {
                return el.getAsBoolean();
            } catch (Exception ignored) {
                return def;
            }
        }
        return def;
    }
}
