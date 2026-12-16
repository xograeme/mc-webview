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
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;
import java.util.stream.Stream;

public final class ActivityTracker {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final Pattern FORMATTING_CODES = Pattern.compile("§[0-9a-fk-orA-FK-OR]");
    public static final int MAX_EVENTS = 100;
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
    // shortcut: in-memory ring buffer (100 events) resets on restart; persist to JSONL if cross-restart history is needed
    private final ArrayDeque<ActivityEvent> events = new ArrayDeque<>(MAX_EVENTS);
    private final Map<String, PlayerStats> statsByUuid = new HashMap<>();
    private final AtomicLong nextId = new AtomicLong(1);

    private JsonObject cachedLeaderboards = emptyLeaderboards();
    private boolean leaderboardsDirty = true;
    private int statsRefreshCounter = 0;

    public void start(MinecraftServer server) {
        synchronized (lock) {
            events.clear();
            statsByUuid.clear();
            nextId.set(1);
            cachedLeaderboards = emptyLeaderboards();
            leaderboardsDirty = true;
            statsRefreshCounter = 0;

            Map<String, String> namesByUuid = loadUserCache(server.getRunDirectory().resolve("usercache.json"));
            loadWorldStats(server.getSavePath(WorldSavePath.STATS), namesByUuid);
        }
    }

    public void stop() {
        synchronized (lock) {
            events.clear();
            statsByUuid.clear();
            cachedLeaderboards = emptyLeaderboards();
            leaderboardsDirty = false;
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
        }
        return event;
    }

    public JsonArray toEventsJsonArray() {
        JsonArray arr = new JsonArray();
        synchronized (lock) {
            for (ActivityEvent event : events) {
                JsonObject obj = new JsonObject();
                obj.addProperty("id", event.id());
                obj.addProperty("type", event.type());
                obj.addProperty("player", event.player());
                obj.addProperty("uuid", event.uuid());
                obj.addProperty("message", event.message());
                if (event.dimension() != null && event.x() != null && event.y() != null && event.z() != null) {
                    obj.addProperty("dimension", event.dimension());
                    obj.addProperty("x", event.x());
                    obj.addProperty("y", event.y());
                    obj.addProperty("z", event.z());
                }
                obj.addProperty("timestamp", event.timestamp());
                arr.add(obj);
            }
        }
        return arr;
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

    private void loadWorldStats(Path statsDir, Map<String, String> namesByUuid) {
        if (statsDir == null || !Files.exists(statsDir)) {
            return;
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
                    statsByUuid.put(uuid, ps);
                } catch (Exception e) {
                    LOGGER.warn("Skipping unreadable stats file {}: {}", fileName, e.getMessage());
                }
            });
        } catch (Exception e) {
            LOGGER.warn("Failed scanning world stats directory {}: {}", statsDir, e.getMessage());
        }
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
