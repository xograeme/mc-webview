package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.stat.ServerStatHandler;
import net.minecraft.stat.Stats;
import net.minecraft.text.Text;
import net.minecraft.text.TranslatableTextContent;
import net.minecraft.util.Identifier;
import net.minecraft.util.WorldSavePath;
import net.minecraft.util.math.BlockPos;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;
import java.util.stream.Stream;

public final class ActivityTracker implements HttpPlatform.Activity {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final Pattern FORMATTING_CODES = Pattern.compile("§[0-9a-fk-orA-FK-OR]");
    public static final int MAX_EVENTS = 500;
    public static final long MAX_FILE_BYTES = 1L * 1024L * 1024L;
    static final String STORAGE_FILENAME = "mcwebview-activity.jsonl";
    private static final long DEFAULT_DEBOUNCE_MILLIS = 500L;
    private static final int MAX_LEADERBOARD_ENTRIES = 15;
    private static final int STATS_REFRESH_TICKS = 600;

    private static final class MovementStatsHolder {
        static final List<Identifier> ALL = List.of(
            Stats.WALK_ONE_CM,
            Stats.SPRINT_ONE_CM,
            Stats.CROUCH_ONE_CM,
            Stats.SWIM_ONE_CM,
            Stats.WALK_ON_WATER_ONE_CM,
            Stats.WALK_UNDER_WATER_ONE_CM,
            Stats.CLIMB_ONE_CM,
            Stats.FLY_ONE_CM,
            Stats.AVIATE_ONE_CM,
            Stats.BOAT_ONE_CM,
            Stats.MINECART_ONE_CM,
            Stats.HORSE_ONE_CM,
            Stats.PIG_ONE_CM,
            Stats.STRIDER_ONE_CM,
            Stats.HAPPY_GHAST_ONE_CM,
            Stats.NAUTILUS_ONE_CM
        );
    }

    public record ActivityEvent(
        long id,
        String type,
        String player,
        String uuid,
        String message,
        String dimension,
        Integer x,
        Integer y,
        Integer z,
        long timestamp
    ) {}

    private static final class PlayerStats {
        final String uuid;
        String name;
        long playtimeSeconds;
        int deaths;
        long distanceBlocks;
        boolean online;

        PlayerStats(String uuid, String name) {
            this.uuid = uuid;
            this.name = name;
        }
    }

    private final Object lock = new Object();
    private final Object ioLock = new Object();
    // Bounded in-memory ring backed by a debounced JSONL file so recent activity survives restarts.
    private final ArrayDeque<ActivityEvent> events = new ArrayDeque<>(MAX_EVENTS);
    private final Map<String, PlayerStats> statsByUuid = new HashMap<>();
    private final AtomicLong nextId = new AtomicLong(1);
    private final JsonFileStore store = new JsonFileStore("mcwebview-activity", MAX_FILE_BYTES);

    private volatile JsonObject storageStatus = store.healthJson();
    private ScheduledExecutorService writer;
    private ScheduledFuture<?> pending;
    private long scheduleToken;
    private long debounceMillis = DEFAULT_DEBOUNCE_MILLIS;
    private boolean storageDirty;

    private JsonObject cachedLeaderboards = emptyLeaderboards();
    private boolean leaderboardsDirty = true;
    private int statsRefreshCounter = 0;

    public void start(MinecraftServer server) {
        Map<String, String> namesByUuid = loadUserCache(server.getRunDirectory().resolve("usercache.json"));
        Map<String, PlayerStats> loadedStats = loadWorldStats(server.getSavePath(WorldSavePath.STATS), namesByUuid);
        Path storageFile = server.getSavePath(WorldSavePath.ROOT).resolve(STORAGE_FILENAME);
        startStorage(storageFile, DEFAULT_DEBOUNCE_MILLIS);

        synchronized (lock) {
            statsByUuid.clear();
            statsByUuid.putAll(loadedStats);
            cachedLeaderboards = emptyLeaderboards();
            leaderboardsDirty = true;
            statsRefreshCounter = 0;
        }
    }

    public void stop() {
        detachWriterAndFlush();
        synchronized (lock) {
            events.clear();
            statsByUuid.clear();
            cachedLeaderboards = emptyLeaderboards();
            leaderboardsDirty = false;
            storageDirty = false;
            pending = null;
        }
    }

    void startStorage(Path file, long debounceMillis) {
        detachWriterAndFlush();

        store.reset();
        storageStatus = store.healthJson();

        List<ActivityEvent> loaded = new ArrayList<>();
        try {
            if (file != null) {
                String text = store.readUtf8(file);
                if (text != null) {
                    parseJsonl(text, loaded);
                }
                store.markLoaded();
            }
        } catch (IOException | RuntimeException invalid) {
            LOGGER.warn("Could not read activity storage: {}", invalid.getMessage());
            loaded.clear();
        }

        long maxLoadedId = 0L;
        for (ActivityEvent event : loaded) {
            maxLoadedId = Math.max(maxLoadedId, event.id());
        }
        loaded.sort(Comparator.comparingLong(ActivityEvent::id).reversed());
        int retained = Math.min(MAX_EVENTS, loaded.size());
        long resolvedDebounce = Math.max(0L, debounceMillis);

        synchronized (lock) {
            events.clear();
            for (int i = 0; i < retained; i++) {
                events.addLast(loaded.get(i));
            }
            nextId.set(maxLoadedId == Long.MAX_VALUE ? Long.MAX_VALUE : maxLoadedId + 1);
            storageDirty = false;
            this.debounceMillis = resolvedDebounce;
            scheduleToken++;
            pending = null;
            storageStatus = store.healthJson();
            if (store.isReady() && storageStatus.get("writable").getAsBoolean()) {
                writer = Executors.newSingleThreadScheduledExecutor(
                    Thread.ofPlatform().daemon().name("mc-webview-activity").factory());
            } else {
                writer = null;
            }
        }
    }

    void flushStorage() {
        synchronized (lock) {
            scheduleToken++;
            if (pending != null) {
                pending.cancel(false);
                pending = null;
            }
        }
        saveSnapshot();
    }

    public JsonObject storageHealth() {
        JsonObject snapshot = storageStatus;
        return snapshot == null ? store.healthJson() : snapshot.deepCopy();
    }

    private void detachWriterAndFlush() {
        ScheduledExecutorService active;
        synchronized (lock) {
            scheduleToken++;
            if (pending != null) {
                pending.cancel(false);
                pending = null;
            }
            active = writer;
            writer = null;
            if (active != null) {
                try {
                    active.execute(this::saveSnapshot);
                } catch (RejectedExecutionException ignored) {
                }
            }
        }
        if (active != null) {
            active.close();
        }
    }

    public void tick(MinecraftServer server, WebViewConfig config) {
        if (!config.enableActivityFeed) {
            return;
        }
        statsRefreshCounter++;
        if (statsRefreshCounter < STATS_REFRESH_TICKS) {
            return;
        }
        statsRefreshCounter = 0;

        synchronized (lock) {
            for (ServerPlayerEntity player : server.getPlayerManager().getPlayerList()) {
                updatePlayerStatsLocked(player, true);
            }
        }
    }

    public void recordChat(ServerPlayerEntity sender, String content) {
        if (sender == null || content == null) {
            return;
        }
        recordRawEvent(
            "chat",
            sender.getName().getString(),
            sender.getUuidAsString(),
            content,
            null,
            null,
            null,
            null
        );
    }

    public void recordJoin(ServerPlayerEntity player) {
        if (player == null) {
            return;
        }
        synchronized (lock) {
            updatePlayerStatsLocked(player, true);
        }
        recordRawEvent(
            "join",
            player.getName().getString(),
            player.getUuidAsString(),
            "joined the server",
            null,
            null,
            null,
            null
        );
    }

    public void recordLeave(ServerPlayerEntity player) {
        if (player == null) {
            return;
        }
        synchronized (lock) {
            updatePlayerStatsLocked(player, false);
        }
        recordRawEvent(
            "leave",
            player.getName().getString(),
            player.getUuidAsString(),
            "left the server",
            null,
            null,
            null,
            null
        );
    }

    public void recordDeath(ServerPlayerEntity player, String deathMessage) {
        if (player == null) {
            return;
        }
        synchronized (lock) {
            updatePlayerStatsLocked(player, true);
        }
        BlockPos pos = player.getBlockPos();
        String dimId = player.getEntityWorld().getRegistryKey().getValue().toString();
        String msg = (deathMessage == null || deathMessage.isBlank())
            ? player.getName().getString() + " died"
            : deathMessage;
        recordRawEvent(
            "death",
            player.getName().getString(),
            player.getUuidAsString(),
            msg,
            dimId,
            pos.getX(),
            pos.getY(),
            pos.getZ()
        );
    }

    public void recordAdvancement(Text text) {
        recordAdvancement(text, null);
    }

    public void recordAdvancement(Text text, String playerUuid) {
        if (text == null) {
            return;
        }
        String playerName = "";
        if (text.getContent() instanceof TranslatableTextContent translatable && translatable.getArgs().length > 0) {
            Object first = translatable.getArgs()[0];
            playerName = (first instanceof Text argText) ? argText.getString() : String.valueOf(first);
        }
        String resolvedUuid = playerUuid == null ? "" : playerUuid.trim();
        if (resolvedUuid.isEmpty() && !playerName.isBlank()) {
            synchronized (lock) {
                for (PlayerStats ps : statsByUuid.values()) {
                    if (playerName.equalsIgnoreCase(ps.name)) {
                        resolvedUuid = ps.uuid;
                        break;
                    }
                }
            }
        }
        recordRawEvent(
            "advancement",
            playerName,
            resolvedUuid,
            text.getString(),
            null,
            null,
            null,
            null
        );
    }

    public ActivityEvent recordRawEvent(
        String type,
        String player,
        String uuid,
        String message,
        String dimension,
        Integer x,
        Integer y,
        Integer z
    ) {
        String cleanType = (type == null || type.isBlank()) ? "event" : type.trim().toLowerCase(Locale.ROOT);
        String cleanPlayer = cleanText(player, 48);
        String cleanUuid = uuid == null ? "" : uuid.trim();
        String cleanMessage = cleanText(message, 256);
        String cleanDim = (dimension == null || dimension.isBlank()) ? null : dimension.trim();

        ActivityEvent event = new ActivityEvent(
            nextId.getAndIncrement(),
            cleanType,
            cleanPlayer,
            cleanUuid,
            cleanMessage,
            cleanDim,
            x,
            y,
            z,
            System.currentTimeMillis()
        );

        synchronized (lock) {
            if (events.size() >= MAX_EVENTS) {
                events.removeLast();
            }
            events.addFirst(event);
            storageDirty = true;
            if (writer != null && store.isReady() && pending == null) {
                long token = ++scheduleToken;
                try {
                    pending = writer.schedule(() -> runScheduledSave(token), debounceMillis, TimeUnit.MILLISECONDS);
                } catch (RejectedExecutionException ignored) {
                    pending = null;
                }
            }
        }
        return event;
    }

    public JsonArray toEventsJsonArray() {
        JsonArray arr = new JsonArray();
        synchronized (lock) {
            for (ActivityEvent event : events) {
                arr.add(eventToJson(event));
            }
        }
        return arr;
    }

    private void runScheduledSave(long token) {
        synchronized (lock) {
            if (token != scheduleToken) {
                return;
            }
            pending = null;
        }
        saveSnapshot();
    }

    private void saveSnapshot() {
        List<ActivityEvent> snapshot;
        synchronized (lock) {
            if (!storageDirty) {
                return;
            }
            storageDirty = false;
            snapshot = new ArrayList<>(events);
        }
        boolean saved = false;
        synchronized (ioLock) {
            if (store.isReady()) {
                try {
                    store.saveUtf8(serializeWithinLimit(snapshot));
                    saved = true;
                } catch (IOException | RuntimeException failure) {
                    LOGGER.warn("Could not write activity storage: {}", failure.getMessage());
                }
                storageStatus = store.healthJson();
            }
        }
        if (!saved) {
            synchronized (lock) {
                storageDirty = true;
            }
        }
    }

    private static String serializeWithinLimit(List<ActivityEvent> newestFirst) {
        List<String> lines = new ArrayList<>(newestFirst.size());
        long totalBytes = 0L;
        for (ActivityEvent event : newestFirst) {
            String line = eventToJson(event).toString();
            long lineBytes = line.getBytes(StandardCharsets.UTF_8).length;
            long separator = lines.isEmpty() ? 0L : 1L;
            if (totalBytes + separator + lineBytes > MAX_FILE_BYTES) {
                break;
            }
            lines.add(line);
            totalBytes += separator + lineBytes;
        }
        return String.join("\n", lines);
    }

    private void parseJsonl(String text, List<ActivityEvent> loaded) {
        String[] lines = text.split("\\R", -1);
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i].trim();
            if (i == 0 && line.startsWith("\uFEFF")) {
                line = line.substring(1).trim();
            }
            if (line.isEmpty()) {
                continue;
            }
            try {
                loaded.add(parseEventLine(line));
            } catch (RuntimeException invalid) {
                LOGGER.warn("Skipping malformed activity event at line {}: {}", i + 1, invalid.getMessage());
            }
        }
    }

    private static ActivityEvent parseEventLine(String line) {
        JsonElement parsed = JsonParser.parseString(line);
        if (parsed == null || !parsed.isJsonObject()) {
            throw new IllegalArgumentException("Expected JSON object");
        }
        JsonObject obj = parsed.getAsJsonObject();
        JsonElement idEl = obj.get("id");
        if (idEl == null || !idEl.isJsonPrimitive() || !idEl.getAsJsonPrimitive().isNumber()) {
            throw new IllegalArgumentException("Invalid event id");
        }
        long id;
        try {
            id = idEl.getAsBigDecimal().longValueExact();
        } catch (ArithmeticException | NumberFormatException ex) {
            throw new IllegalArgumentException("Invalid event id", ex);
        }
        return new ActivityEvent(
            id,
            stringValue(obj, "type", "event"),
            stringValue(obj, "player", ""),
            stringValue(obj, "uuid", ""),
            stringValue(obj, "message", ""),
            optionalString(obj, "dimension"),
            optionalInt(obj, "x"),
            optionalInt(obj, "y"),
            optionalInt(obj, "z"),
            optionalLong(obj, "timestamp", 0L)
        );
    }

    private static String stringValue(JsonObject obj, String key, String fallback) {
        JsonElement el = obj.get(key);
        if (el == null || el.isJsonNull()) {
            return fallback;
        }
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isString()) {
            throw new IllegalArgumentException("Invalid string field " + key);
        }
        return el.getAsString();
    }

    private static String optionalString(JsonObject obj, String key) {
        JsonElement el = obj.get(key);
        if (el == null || el.isJsonNull()) {
            return null;
        }
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isString()) {
            throw new IllegalArgumentException("Invalid string field " + key);
        }
        String value = el.getAsString();
        return value.isEmpty() ? null : value;
    }

    private static Integer optionalInt(JsonObject obj, String key) {
        JsonElement el = obj.get(key);
        if (el == null || el.isJsonNull()) {
            return null;
        }
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isNumber()) {
            throw new IllegalArgumentException("Invalid number field " + key);
        }
        try {
            return el.getAsBigDecimal().intValueExact();
        } catch (ArithmeticException | NumberFormatException ex) {
            throw new IllegalArgumentException("Invalid number field " + key, ex);
        }
    }

    private static long optionalLong(JsonObject obj, String key, long fallback) {
        JsonElement el = obj.get(key);
        if (el == null || el.isJsonNull()) {
            return fallback;
        }
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isNumber()) {
            throw new IllegalArgumentException("Invalid number field " + key);
        }
        try {
            return el.getAsBigDecimal().longValueExact();
        } catch (ArithmeticException | NumberFormatException ex) {
            throw new IllegalArgumentException("Invalid number field " + key, ex);
        }
    }

    private static JsonObject eventToJson(ActivityEvent event) {
        JsonObject obj = new JsonObject();
        obj.addProperty("id", event.id());
        obj.addProperty("type", event.type());
        obj.addProperty("player", event.player());
        obj.addProperty("uuid", event.uuid());
        obj.addProperty("message", event.message());
        if (event.dimension() != null) {
            obj.addProperty("dimension", event.dimension());
        }
        if (event.x() != null) {
            obj.addProperty("x", event.x());
        }
        if (event.y() != null) {
            obj.addProperty("y", event.y());
        }
        if (event.z() != null) {
            obj.addProperty("z", event.z());
        }
        obj.addProperty("timestamp", event.timestamp());
        return obj;
    }

    public JsonObject getLeaderboardsJson() {
        synchronized (lock) {
            if (leaderboardsDirty) {
                cachedLeaderboards = buildLeaderboardsLocked();
                leaderboardsDirty = false;
            }
            return cachedLeaderboards;
        }
    }

    private void updatePlayerStatsLocked(ServerPlayerEntity player, boolean online) {
        String uuid = player.getUuidAsString().toLowerCase(Locale.ROOT);
        String name = player.getName().getString();
        PlayerStats entry = statsByUuid.computeIfAbsent(uuid, k -> new PlayerStats(uuid, name));
        entry.name = name;
        entry.online = online;

        ServerStatHandler handler = player.getStatHandler();
        long playtimeTicks = Math.max(0L, handler.getStat(Stats.CUSTOM, Stats.PLAY_TIME));
        int deaths = Math.max(0, handler.getStat(Stats.CUSTOM, Stats.DEATHS));
        long totalCm = 0L;
        for (Identifier statId : MovementStatsHolder.ALL) {
            totalCm += Math.max(0L, handler.getStat(Stats.CUSTOM, statId));
        }

        entry.playtimeSeconds = playtimeTicks / 20L;
        entry.deaths = deaths;
        entry.distanceBlocks = totalCm / 100L;
        leaderboardsDirty = true;
    }

    private JsonObject buildLeaderboardsLocked() {
        JsonObject root = new JsonObject();
        root.add("playtime", topEntries(Comparator.comparingLong((PlayerStats s) -> s.playtimeSeconds).reversed(), s -> s.playtimeSeconds));
        root.add("distance", topEntries(Comparator.comparingLong((PlayerStats s) -> s.distanceBlocks).reversed(), s -> s.distanceBlocks));
        root.add("deaths", topEntries(Comparator.comparingInt((PlayerStats s) -> s.deaths).reversed(), s -> (long) s.deaths));
        return root;
    }

    private JsonArray topEntries(Comparator<PlayerStats> comparator, java.util.function.ToLongFunction<PlayerStats> metricFn) {
        List<PlayerStats> list = new ArrayList<>();
        for (PlayerStats s : statsByUuid.values()) {
            if (metricFn.applyAsLong(s) > 0L) {
                list.add(s);
            }
        }
        list.sort(comparator.thenComparing(s -> s.name, String.CASE_INSENSITIVE_ORDER));

        JsonArray arr = new JsonArray();
        int limit = Math.min(MAX_LEADERBOARD_ENTRIES, list.size());
        for (int i = 0; i < limit; i++) {
            PlayerStats s = list.get(i);
            JsonObject obj = new JsonObject();
            obj.addProperty("name", s.name);
            obj.addProperty("uuid", s.uuid);
            obj.addProperty("value", metricFn.applyAsLong(s));
            obj.addProperty("online", s.online);
            arr.add(obj);
        }
        return arr;
    }

    private Map<String, String> loadUserCache(Path userCachePath) {
        Map<String, String> map = new HashMap<>();
        if (userCachePath == null || !Files.exists(userCachePath)) {
            return map;
        }
        try (Reader reader = Files.newBufferedReader(userCachePath, StandardCharsets.UTF_8)) {
            JsonElement parsed = JsonParser.parseReader(reader);
            if (parsed == null || !parsed.isJsonArray()) {
                return map;
            }
            for (JsonElement el : parsed.getAsJsonArray()) {
                if (!el.isJsonObject()) {
                    continue;
                }
                JsonObject obj = el.getAsJsonObject();
                JsonElement nameEl = obj.get("name");
                JsonElement uuidEl = obj.get("uuid");
                if (nameEl != null && uuidEl != null && nameEl.isJsonPrimitive() && uuidEl.isJsonPrimitive()) {
                    map.put(uuidEl.getAsString().trim().toLowerCase(Locale.ROOT), nameEl.getAsString().trim());
                }
            }
        } catch (Exception e) {
            LOGGER.warn("Could not read usercache.json for leaderboard names: {}", e.getMessage());
        }
        return map;
    }

    private Map<String, PlayerStats> loadWorldStats(Path statsDir, Map<String, String> namesByUuid) {
        Map<String, PlayerStats> loaded = new HashMap<>();
        if (statsDir == null || !Files.exists(statsDir)) {
            return loaded;
        }
        try (Stream<Path> files = Files.list(statsDir)) {
            files.filter(p -> Files.isRegularFile(p) && p.getFileName().toString().endsWith(".json")).forEach(file -> {
                String fileName = file.getFileName().toString();
                String uuid = fileName.substring(0, fileName.length() - 5).toLowerCase(Locale.ROOT);
                try (Reader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
                    JsonElement parsed = JsonParser.parseReader(reader);
                    if (parsed == null || !parsed.isJsonObject()) {
                        return;
                    }
                    JsonObject statsRoot = parsed.getAsJsonObject().getAsJsonObject("stats");
                    if (statsRoot == null) {
                        return;
                    }
                    JsonObject custom = statsRoot.getAsJsonObject("minecraft:custom");
                    if (custom == null) {
                        return;
                    }

                    long playTicks = 0L;
                    int deaths = 0;
                    long totalCm = 0L;
                    for (Map.Entry<String, JsonElement> entry : custom.entrySet()) {
                        if (!entry.getValue().isJsonPrimitive()) {
                            continue;
                        }
                        String key = entry.getKey();
                        long val = Math.max(0L, entry.getValue().getAsLong());
                        if ("minecraft:play_time".equals(key)) {
                            playTicks = val;
                        } else if ("minecraft:deaths".equals(key)) {
                            deaths = (int) Math.min(Integer.MAX_VALUE, val);
                        } else if (key.endsWith("_one_cm") && !"minecraft:fall_one_cm".equals(key)) {
                            totalCm += val;
                        }
                    }

                    String shortUuid = uuid.length() >= 8 ? uuid.substring(0, 8) : uuid;
                    String displayName = namesByUuid.getOrDefault(uuid, shortUuid);
                    PlayerStats ps = new PlayerStats(uuid, displayName);
                    ps.playtimeSeconds = playTicks / 20L;
                    ps.deaths = deaths;
                    ps.distanceBlocks = totalCm / 100L;
                    loaded.put(uuid, ps);
                } catch (Exception e) {
                    LOGGER.warn("Skipping unreadable stats file {}: {}", fileName, e.getMessage());
                }
            });
        } catch (Exception e) {
            LOGGER.warn("Failed scanning world stats directory {}: {}", statsDir, e.getMessage());
        }
        return loaded;
    }

    private static String cleanText(String text, int maxLen) {
        if (text == null) {
            return "";
        }
        String stripped = FORMATTING_CODES.matcher(text).replaceAll("").trim();
        return stripped.length() <= maxLen ? stripped : stripped.substring(0, maxLen);
    }

    private static JsonObject emptyLeaderboards() {
        JsonObject obj = new JsonObject();
        obj.add("playtime", new JsonArray());
        obj.add("distance", new JsonArray());
        obj.add("deaths", new JsonArray());
        return obj;
    }
}
