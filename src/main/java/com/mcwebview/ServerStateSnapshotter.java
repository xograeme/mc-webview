package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.BlockPos;

import java.io.IOException;
import java.io.Reader;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

public final class ServerStateSnapshotter {
    private static final Gson GSON = new GsonBuilder().create();
    private static final Pattern FORMATTING_CODES = Pattern.compile("§[0-9a-fk-orA-FK-OR]");
    static final int TRAIL_MAX_POINTS = 45;
    private static final int MAX_OFFLINE_PLAYERS = 50;
    private static final double TRAIL_MIN_STEP_SQ = 2.5 * 2.5;
    private static final double TRAIL_JUMP_DIST_SQ = 120.0 * 120.0;

    public record OfflinePlayer(String uuid, String name, String dimension, double x, double y, double z, long lastSeen) {}

    private static final class PlayerTrail {
        String dimension;
        final ArrayDeque<double[]> points = new ArrayDeque<>(TRAIL_MAX_POINTS);
    }

    private final Map<String, PlayerTrail> trailsByUuid = new HashMap<>();
    private final Map<String, OfflinePlayer> lastSeenByUuid = new ConcurrentHashMap<>();
    private volatile Path lastSeenFile;

    private final AtomicReference<byte[]> latestJsonBytes = new AtomicReference<>(
        "{\"onlineCount\":0,\"maxPlayers\":0,\"serverName\":\"Minecraft Server\",\"version\":\"\",\"tps\":20.0,\"mspt\":0.0,\"worldTime\":0,\"weather\":\"clear\",\"spawn\":{\"x\":0,\"y\":64,\"z\":0},\"dimensions\":[\"minecraft:overworld\",\"minecraft:the_nether\",\"minecraft:the_end\"],\"players\":[],\"offlinePlayers\":[],\"voiceChatAvailable\":false,\"terrainEnabled\":true,\"tiles\":{},\"tileStats\":{\"regions\":0,\"queuedChunks\":0,\"renderTotal\":0,\"renderDone\":0},\"pins\":[],\"portalPairs\":[],\"pinsEnabled\":true,\"activityEnabled\":true,\"activity\":[],\"leaderboards\":{\"playtime\":[],\"distance\":[],\"deaths\":[]},\"updatedAt\":0}".getBytes(StandardCharsets.UTF_8)
    );

    public void capture(MinecraftServer server, WebViewConfig config, TerrainTileManager tileManager) {
        capture(server, config, tileManager, null, null);
    }

    public void capture(MinecraftServer server, WebViewConfig config, TerrainTileManager tileManager, PinStore pinStore) {
        capture(server, config, tileManager, pinStore, null);
    }

    public void capture(
        MinecraftServer server,
        WebViewConfig config,
        TerrainTileManager tileManager,
        PinStore pinStore,
        ActivityTracker activityTracker
    ) {
        capture(server, config, tileManager, pinStore, activityTracker, null);
    }

    public void capture(
        MinecraftServer server,
        WebViewConfig config,
        TerrainTileManager tileManager,
        PinStore pinStore,
        ActivityTracker activityTracker,
        PlayerAvatarManager avatarManager
    ) {
        JsonObject root = new JsonObject();

        String rawMotd = server.getServerMotd();
        String cleanMotd = rawMotd != null ? FORMATTING_CODES.matcher(rawMotd).replaceAll("").trim() : "";
        String serverName = !config.customTitle.isBlank()
            ? config.customTitle.trim()
            : (!cleanMotd.isEmpty() ? cleanMotd : "Minecraft Server");

        double avgTickMs = server.getAverageNanosPerTick() / 1_000_000.0;
        double mspt = round1(avgTickMs);
        double tps = round1(Math.min(20.0, 1000.0 / Math.max(50.0, avgTickMs)));

        ServerWorld overworld = server.getOverworld();
        long worldTime = 0L;
        String weather = "clear";
        JsonObject spawnObj = new JsonObject();
        spawnObj.addProperty("x", 0);
        spawnObj.addProperty("y", 64);
        spawnObj.addProperty("z", 0);

        if (overworld != null) {
            worldTime = overworld.getTimeOfDay();
            if (overworld.isThundering()) {
                weather = "thunder";
            } else if (overworld.isRaining()) {
                weather = "rain";
            }
            BlockPos spawnPos = overworld.getSpawnPoint().getPos();
            spawnObj.addProperty("x", spawnPos.getX());
            spawnObj.addProperty("y", spawnPos.getY());
            spawnObj.addProperty("z", spawnPos.getZ());
        }

        JsonArray dimensionsArr = new JsonArray();
        List<String> dimList = new ArrayList<>();
        for (ServerWorld world : server.getWorlds()) {
            String dimId = world.getRegistryKey().getValue().toString();
            dimList.add(dimId);
        }
        dimList.sort(Comparator.comparingInt(ServerStateSnapshotter::dimensionOrder).thenComparing(Comparator.naturalOrder()));
        for (String dimId : dimList) {
            dimensionsArr.add(dimId);
        }

        List<ServerPlayerEntity> playerList = new ArrayList<>(server.getPlayerManager().getPlayerList());
        playerList.sort(Comparator.comparing(p -> p.getName().getString().toLowerCase()));

        JsonArray playersArr = new JsonArray();
        Set<String> onlineUuids = new HashSet<>();
        for (ServerPlayerEntity player : playerList) {
            if (!config.showSpectators && player.isSpectator()) {
                continue;
            }
            JsonObject pObj = new JsonObject();
            String uuidStr = player.getUuidAsString();
            onlineUuids.add(uuidStr);
            String playerDim = player.getEntityWorld().getRegistryKey().getValue().toString();
            pObj.addProperty("name", player.getName().getString());
            pObj.addProperty("uuid", uuidStr);
            if (avatarManager != null) {
                avatarManager.observePlayer(player);
                String avatarRev = avatarManager.getAvatarHash(uuidStr);
                if (avatarRev != null) {
                    pObj.addProperty("avatarRev", avatarRev);
                }
            }
            double px = round1(player.getX());
            double py = round1(player.getY());
            double pz = round1(player.getZ());
            pObj.addProperty("x", px);
            pObj.addProperty("y", py);
            pObj.addProperty("z", pz);
            pObj.addProperty("yaw", round1(player.getYaw()));
            pObj.addProperty("dimension", playerDim);
            recordTrailPoint(uuidStr, playerDim, px, pz);
            pObj.add("trail", buildTrailJson(uuidStr));
            if (config.showHealth) {
                pObj.addProperty("health", round1(player.getHealth()));
                pObj.addProperty("maxHealth", round1(player.getMaxHealth()));
            }
            if (config.showGamemode) {
                pObj.addProperty("gamemode", player.interactionManager.getGameMode().asString());
            }
            pObj.addProperty("ping", player.networkHandler != null ? player.networkHandler.getLatency() : 0);
            VoiceChatHook.VoiceState voice = VoiceChatHook.getVoiceState(player.getUuid());
            if (voice != null) {
                JsonObject vObj = new JsonObject();
                vObj.addProperty("connected", voice.connected());
                vObj.addProperty("speaking", voice.speaking());
                vObj.addProperty("muted", voice.muted());
                vObj.addProperty("group", voice.group() != null ? voice.group() : "");
                pObj.add("voice", vObj);
            }
            playersArr.add(pObj);
        }
        pruneTrails(onlineUuids);

        root.addProperty("serverName", serverName);
        root.addProperty("version", server.getVersion());
        root.addProperty("onlineCount", playersArr.size());
        root.addProperty("totalOnlineCount", server.getCurrentPlayerCount());
        root.addProperty("maxPlayers", server.getMaxPlayerCount());
        root.addProperty("tps", tps);
        root.addProperty("mspt", mspt);
        root.addProperty("worldTime", worldTime);
        root.addProperty("weather", weather);
        root.add("spawn", spawnObj);
        root.add("dimensions", dimensionsArr);
        root.add("players", playersArr);
        root.addProperty("voiceChatAvailable", VoiceChatHook.isActive());
        root.addProperty("terrainEnabled", config.enableTerrain);

        if (tileManager != null && config.enableTerrain) {
            root.add("tiles", tileManager.buildTileIndexJson());
            JsonObject tileStats = new JsonObject();
            tileStats.addProperty("regions", tileManager.getTotalTileCount());
            tileStats.addProperty("queuedChunks", tileManager.getQueuedChunkCount());
            tileStats.addProperty("renderTotal", tileManager.getRenderBatchTotal());
            tileStats.addProperty("renderDone", tileManager.getRenderBatchDone());
            tileStats.addProperty("tileSize", TerrainTileManager.TILE_SIZE);
            root.add("tileStats", tileStats);
        } else {
            root.add("tiles", new JsonObject());
            JsonObject tileStats = new JsonObject();
            tileStats.addProperty("regions", 0);
            tileStats.addProperty("queuedChunks", 0);
            tileStats.addProperty("renderTotal", 0);
            tileStats.addProperty("renderDone", 0);
            tileStats.addProperty("tileSize", TerrainTileManager.TILE_SIZE);
            root.add("tileStats", tileStats);
        }

        root.add("offlinePlayers", buildOfflinePlayersJson(onlineUuids, avatarManager));
        root.add("pins", pinStore != null ? pinStore.toJsonArray() : new JsonArray());
        root.add("portalPairs", pinStore != null ? GSON.toJsonTree(pinStore.portalPairs.list()) : new JsonArray());
        root.addProperty("pinsEnabled", config.enableWebPinEditing);
        boolean activityOn = activityTracker != null && config.enableActivityFeed;
        root.addProperty("activityEnabled", config.enableActivityFeed);
        root.add("activity", activityOn ? activityTracker.toEventsJsonArray() : new JsonArray());
        if (activityOn) {
            root.add("leaderboards", activityTracker.getLeaderboardsJson());
        } else {
            JsonObject emptyBoards = new JsonObject();
            emptyBoards.add("playtime", new JsonArray());
            emptyBoards.add("distance", new JsonArray());
            emptyBoards.add("deaths", new JsonArray());
            root.add("leaderboards", emptyBoards);
        }
        root.addProperty("updatedAt", System.currentTimeMillis());

        latestJsonBytes.set(GSON.toJson(root).getBytes(StandardCharsets.UTF_8));
    }

    public byte[] getLatestJsonBytes() {
        return latestJsonBytes.get();
    }

    public String getLatestJson() {
        return new String(latestJsonBytes.get(), StandardCharsets.UTF_8);
    }

    /** Lightweight snapshot of recently seen players, newest first. */
    public List<OfflinePlayer> getRecentPlayers() {
        List<OfflinePlayer> recent = new ArrayList<>(lastSeenByUuid.values());
        recent.sort(Comparator.comparingLong(OfflinePlayer::lastSeen).reversed());
        return List.copyOf(recent);
    }

    void recordTrailPoint(String uuid, String dimension, double x, double z) {
        if (uuid == null || uuid.isBlank() || dimension == null || dimension.isBlank()) {
            return;
        }
        if (!Double.isFinite(x) || !Double.isFinite(z)) {
            return;
        }
        double rx = round1(x);
        double rz = round1(z);
        PlayerTrail trail = trailsByUuid.computeIfAbsent(uuid, k -> new PlayerTrail());
        if (!dimension.equals(trail.dimension)) {
            trail.dimension = dimension;
            trail.points.clear();
            trail.points.addLast(new double[]{rx, rz});
            return;
        }
        double[] last = trail.points.peekLast();
        if (last == null) {
            trail.points.addLast(new double[]{rx, rz});
            return;
        }
        double dx = rx - last[0];
        double dz = rz - last[1];
        double distSq = dx * dx + dz * dz;
        if (distSq > TRAIL_JUMP_DIST_SQ) {
            trail.points.clear();
            trail.points.addLast(new double[]{rx, rz});
        } else if (distSq >= TRAIL_MIN_STEP_SQ) {
            trail.points.addLast(new double[]{rx, rz});
            while (trail.points.size() > TRAIL_MAX_POINTS) {
                trail.points.pollFirst();
            }
        }
    }

    void pruneTrails(Set<String> onlineUuids) {
        trailsByUuid.keySet().retainAll(onlineUuids);
    }

    JsonArray buildTrailJson(String uuid) {
        JsonArray arr = new JsonArray();
        PlayerTrail trail = trailsByUuid.get(uuid);
        if (trail == null) {
            return arr;
        }
        for (double[] pt : trail.points) {
            JsonArray pair = new JsonArray();
            pair.add(pt[0]);
            pair.add(pt[1]);
            arr.add(pair);
        }
        return arr;
    }

    int getTrackedTrailCount() {
        return trailsByUuid.size();
    }

    public void loadLastSeen(Path file) {
        this.lastSeenFile = file;
        lastSeenByUuid.clear();
        if (file == null || !Files.exists(file)) {
            return;
        }
        try (Reader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
            JsonElement parsed = JsonParser.parseReader(reader);
            if (parsed == null || !parsed.isJsonArray()) {
                return;
            }
            for (JsonElement el : parsed.getAsJsonArray()) {
                if (!el.isJsonObject()) {
                    continue;
                }
                JsonObject obj = el.getAsJsonObject();
                String uuid = obj.has("uuid") ? obj.get("uuid").getAsString() : "";
                String name = obj.has("name") ? obj.get("name").getAsString() : "";
                String dim = obj.has("dimension") ? obj.get("dimension").getAsString() : "minecraft:overworld";
                if (uuid.isBlank() || name.isBlank()) {
                    continue;
                }
                double x = obj.has("x") ? obj.get("x").getAsDouble() : 0.0;
                double y = obj.has("y") ? obj.get("y").getAsDouble() : 64.0;
                double z = obj.has("z") ? obj.get("z").getAsDouble() : 0.0;
                long ts = obj.has("lastSeen") ? obj.get("lastSeen").getAsLong() : 0L;
                lastSeenByUuid.put(uuid, new OfflinePlayer(uuid, name, dim, round1(x), round1(y), round1(z), ts));
            }
        } catch (Exception ignored) {
            // Keep empty map on unreadable last-seen file
        }
    }

    public void recordLastSeen(ServerPlayerEntity player) {
        if (player == null) {
            return;
        }
        recordLastSeen(
            player.getUuidAsString(),
            player.getName().getString(),
            player.getEntityWorld().getRegistryKey().getValue().toString(),
            player.getX(),
            player.getY(),
            player.getZ(),
            System.currentTimeMillis()
        );
    }

    public void recordLastSeen(String uuid, String name, String dimension, double x, double y, double z, long timestamp) {
        if (uuid == null || uuid.isBlank() || name == null || name.isBlank()) {
            return;
        }
        String dim = (dimension == null || dimension.isBlank()) ? "minecraft:overworld" : dimension;
        lastSeenByUuid.put(uuid, new OfflinePlayer(uuid, name, dim, round1(x), round1(y), round1(z), timestamp));
        saveLastSeenToDisk();
    }

    private synchronized void saveLastSeenToDisk() {
        Path file = this.lastSeenFile;
        if (file == null) {
            return;
        }
        try {
            Path parent = file.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            JsonArray arr = new JsonArray();
            List<OfflinePlayer> sorted = new ArrayList<>(lastSeenByUuid.values());
            sorted.sort(Comparator.comparingLong(OfflinePlayer::lastSeen).reversed());
            int count = 0;
            for (OfflinePlayer op : sorted) {
                if (count++ >= MAX_OFFLINE_PLAYERS) {
                    break;
                }
                JsonObject obj = new JsonObject();
                obj.addProperty("uuid", op.uuid());
                obj.addProperty("name", op.name());
                obj.addProperty("dimension", op.dimension());
                obj.addProperty("x", op.x());
                obj.addProperty("y", op.y());
                obj.addProperty("z", op.z());
                obj.addProperty("lastSeen", op.lastSeen());
                arr.add(obj);
            }
            Path tmp = file.resolveSibling(file.getFileName().toString() + ".tmp");
            try (Writer writer = Files.newBufferedWriter(tmp, StandardCharsets.UTF_8)) {
                GSON.toJson(arr, writer);
            }
            try {
                Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (AtomicMoveNotSupportedException e) {
                Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
            }
        } catch (IOException ignored) {
            // Best-effort persistence
        }
    }

    JsonArray buildOfflinePlayersJson(Set<String> onlineUuids, PlayerAvatarManager avatarManager) {
        JsonArray arr = new JsonArray();
        List<OfflinePlayer> list = new ArrayList<>();
        for (OfflinePlayer op : lastSeenByUuid.values()) {
            if (onlineUuids == null || !onlineUuids.contains(op.uuid())) {
                list.add(op);
            }
        }
        list.sort(Comparator.comparingLong(OfflinePlayer::lastSeen).reversed());
        int count = 0;
        for (OfflinePlayer op : list) {
            if (count++ >= MAX_OFFLINE_PLAYERS) {
                break;
            }
            JsonObject obj = new JsonObject();
            obj.addProperty("uuid", op.uuid());
            obj.addProperty("name", op.name());
            obj.addProperty("dimension", op.dimension());
            obj.addProperty("x", op.x());
            obj.addProperty("y", op.y());
            obj.addProperty("z", op.z());
            obj.addProperty("lastSeen", op.lastSeen());
            if (avatarManager != null) {
                String hash = avatarManager.getAvatarHash(op.uuid());
                if (hash != null) {
                    obj.addProperty("avatarRev", hash);
                }
            }
            arr.add(obj);
        }
        return arr;
    }

    private static double round1(double value) {
        return Math.round(value * 10.0) / 10.0;
    }

    private static int dimensionOrder(String id) {
        return switch (id) {
            case "minecraft:overworld" -> 0;
            case "minecraft:the_nether" -> 1;
            case "minecraft:the_end" -> 2;
            default -> 3;
        };
    }
}
