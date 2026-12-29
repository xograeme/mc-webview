package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.ItemStack;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.world.chunk.WorldChunk;

import java.time.Clock;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;

public final class ServerOpsTracker {
    private static final int MAX_SAMPLES = 120;
    private static final int METRIC_SAMPLE_INTERVAL_TICKS = 100;
    private static final int PLAYER_SAMPLE_INTERVAL_TICKS = 20;
    private static final EquipmentSlot[] ARMOR_SLOTS = {
        EquipmentSlot.HEAD,
        EquipmentSlot.CHEST,
        EquipmentSlot.LEGS,
        EquipmentSlot.FEET
    };

    record MetricSample(
        long ts,
        double tps,
        double mspt,
        long ramUsedMb,
        long ramMaxMb,
        int onlineCount,
        int loadedChunks,
        int queuedChunks
    ) {}

    private final Clock clock;
    private TerrainTileManager terrain;
    final IncidentCapture incidents = new IncidentCapture();
    final ChunkActivity chunkActivity = new ChunkActivity();
    final ServerAlerts alerts = new ServerAlerts();
    final PlayerSessions playerSessions = new PlayerSessions();

    public ServerOpsTracker() {
        this(Clock.systemUTC());
    }

    ServerOpsTracker(Clock clock) {
        this.clock = clock == null ? Clock.systemUTC() : clock;
    }

    public void setTerrainManager(TerrainTileManager terrain) {
        this.terrain = terrain;
    }

    MetricSample latestSample() {
        synchronized (samplesLock) {
            return samples.peekLast();
        }
    }

    List<MetricSample> diagnosticSamples() {
        synchronized (samplesLock) {
            return List.copyOf(samples);
        }
    }

    private final Object samplesLock = new Object();
    private final ArrayDeque<MetricSample> samples = new ArrayDeque<>(MAX_SAMPLES);
    private final ConcurrentHashMap<String, Set<Long>> loadedChunksByDim = new ConcurrentHashMap<>();
    private final AtomicReference<JsonArray> latestAdminPlayers = new AtomicReference<>(new JsonArray());
    private volatile PlayerAvatarManager avatarManager;

    private int metricTickCounter = 0;
    private int playerTickCounter = 0;

    public void setAvatarManager(PlayerAvatarManager avatarManager) {
        this.avatarManager = avatarManager;
    }

    public void start(MinecraftServer server) {
        synchronized (samplesLock) {
            samples.clear();
        }
        loadedChunksByDim.clear();
        metricTickCounter = 0;
        playerTickCounter = 0;
        if (server != null) {
            for (ServerWorld world : server.getWorlds()) {
                String dimId = world.getRegistryKey().getValue().toString();
                loadedChunksByDim.putIfAbsent(dimId, ConcurrentHashMap.newKeySet());
            }
            recordMetricSample(server);
            captureAdminPlayers(server);
        } else {
            latestAdminPlayers.set(new JsonArray());
        }
    }

    public void stop() {
        synchronized (samplesLock) {
            samples.clear();
        }
        loadedChunksByDim.clear();
        latestAdminPlayers.set(new JsonArray());
        metricTickCounter = 0;
        playerTickCounter = 0;
    }

    public void tick(MinecraftServer server) {
        if (server == null) {
            return;
        }
        playerTickCounter++;
        if (playerTickCounter >= PLAYER_SAMPLE_INTERVAL_TICKS) {
            playerTickCounter = 0;
            captureAdminPlayers(server);
        }
        metricTickCounter++;
        if (metricTickCounter >= METRIC_SAMPLE_INTERVAL_TICKS) {
            metricTickCounter = 0;
            recordMetricSample(server);
        }
    }

    public void onChunkLoad(ServerWorld world, WorldChunk chunk) {
        if (world == null || chunk == null) {
            return;
        }
        String dimId = world.getRegistryKey().getValue().toString();
        ChunkPos pos = chunk.getPos();
        boolean added = loadedChunksByDim
            .computeIfAbsent(dimId, k -> ConcurrentHashMap.newKeySet())
            .add(pos.toLong());
        if (added) chunkActivity.record(dimId, pos.x, pos.z, true);
    }

    public void onChunkUnload(ServerWorld world, WorldChunk chunk) {
        if (world == null || chunk == null) {
            return;
        }
        String dimId = world.getRegistryKey().getValue().toString();
        Set<Long> set = loadedChunksByDim.get(dimId);
        ChunkPos pos = chunk.getPos();
        if (set != null && set.remove(pos.toLong())) chunkActivity.record(dimId, pos.x, pos.z, false);
    }

    public JsonObject getMetricsJson(TerrainTileManager tileManager, WebViewConfig config) {
        return getMetricsJson(tileManager, config, null);
    }

    public JsonObject getMetricsJson(TerrainTileManager tileManager, WebViewConfig config, String optionalDim) {
        JsonObject root = new JsonObject();
        JsonArray history = new JsonArray();
        MetricSample latest = null;
        synchronized (samplesLock) {
            for (MetricSample s : samples) {
                history.add(toSampleJson(s));
                latest = s;
            }
        }
        root.add("history", history);
        if (latest != null) {
            root.add("current", toSampleJson(latest));
        } else {
            Runtime rt = Runtime.getRuntime();
            long usedMb = (rt.totalMemory() - rt.freeMemory()) / (1024L * 1024L);
            long maxMb = rt.maxMemory() / (1024L * 1024L);
            root.add("current", toSampleJson(new MetricSample(
                clock.millis(), 20.0, 0.0, usedMb, maxMb, 0, getTotalLoadedChunkCount(),
                tileManager == null ? 0 : tileManager.getQueuedChunkCount()
            )));
        }

        JsonObject render = new JsonObject();
        render.addProperty("enabled", config != null && config.enableTerrain);
        if (tileManager != null && config != null) {
            render.addProperty("paused", tileManager.renderPause.paused());
            var budget = tileManager.adaptiveRendering.status(config.maxChunksPerTick);
            JsonObject adaptive = new JsonObject();
            adaptive.addProperty("mode", budget.mode().name());
            adaptive.addProperty("normalLimit", budget.normalLimit());
            adaptive.addProperty("suggestedLimit", budget.suggestedLimit());
            adaptive.addProperty("effectiveLimit", budget.effectiveLimit());
            adaptive.addProperty("reason", budget.reason());
            render.add("adaptive", adaptive);
        }
        render.addProperty("regions", tileManager != null ? tileManager.getTotalTileCount() : 0);
        render.addProperty("queuedChunks", tileManager != null ? tileManager.getQueuedChunkCount() : 0);
        render.addProperty("renderTotal", tileManager != null ? tileManager.getRenderBatchTotal() : 0);
        render.addProperty("renderDone", tileManager != null ? tileManager.getRenderBatchDone() : 0);
        render.addProperty("renderedTotal", tileManager != null ? tileManager.getChunksRenderedTotal() : 0);
        root.add("render", render);
        root.addProperty("discordConfigured", config != null && DiscordWebhookBridge.isValidWebhookUrl(
            config.discordChatWebhookUrl == null || config.discordChatWebhookUrl.isBlank()
                ? config.discordWebhookUrl : config.discordChatWebhookUrl));
        root.addProperty("alertConfigured", JsonAlertAdapter.selected(config)
            ? JsonAlertAdapter.endpoint(config) != null
            : config != null && DiscordWebhookBridge.isValidWebhookUrl(
                config.discordAlertWebhookUrl == null || config.discordAlertWebhookUrl.isBlank()
                    ? config.discordWebhookUrl : config.discordAlertWebhookUrl));

        root.add("loadedChunks", getLoadedChunksJson(optionalDim));
        return root;
    }

    public JsonObject getLoadedChunksJson(String optionalDim) {
        JsonObject result = new JsonObject();
        if (optionalDim != null && !optionalDim.isBlank()) {
            Set<Long> coords = loadedChunksByDim.get(optionalDim);
            result.add(optionalDim, buildChunkCoordArray(coords));
            return result;
        }
        for (Map.Entry<String, Set<Long>> entry : loadedChunksByDim.entrySet()) {
            result.add(entry.getKey(), buildChunkCoordArray(entry.getValue()));
        }
        return result;
    }

    public JsonArray getAdminPlayersJson() {
        return latestAdminPlayers.get();
    }

    private void recordMetricSample(MinecraftServer server) {
        double avgTickMs = server.getAverageNanosPerTick() / 1_000_000.0;
        double mspt = round1(avgTickMs);
        double tps = round1(Math.min(20.0, 1000.0 / Math.max(50.0, avgTickMs)));
        Runtime rt = Runtime.getRuntime();
        long ramUsedMb = (rt.totalMemory() - rt.freeMemory()) / (1024L * 1024L);
        long ramMaxMb = rt.maxMemory() / (1024L * 1024L);
        int onlineCount = server.getCurrentPlayerCount();
        int loadedChunks = getTotalLoadedChunkCount();

        MetricSample sample = new MetricSample(
            clock.millis(),
            tps,
            mspt,
            ramUsedMb,
            ramMaxMb,
            onlineCount,
            loadedChunks,
            terrain == null ? 0 : terrain.getQueuedChunkCount()
        );
        recordSample(sample, terrain == null ? 0 : terrain.getRenderBatchTotal(),
            terrain == null ? 0 : terrain.getChunksRenderedTotal(), server);
    }

    void recordSample(MetricSample sample, int renderBatchTotal, long chunksRenderedTotal,
                              MinecraftServer server) {
        synchronized (samplesLock) {
            if (samples.size() >= MAX_SAMPLES) {
                samples.removeFirst();
            }
            samples.addLast(sample);
        }
        incidents.sample(sample, renderBatchTotal);
        boolean working = terrain != null && sample.queuedChunks() > 0 && renderBatchTotal > 0
            && terrain.isProcessingRenderWork();
        alerts.sample(sample.ts(), sample.tps(), sample.ramUsedMb() * 100.0 / Math.max(1, sample.ramMaxMb()), working,
            chunksRenderedTotal);
        if (playerSessions.enabled() && server != null) {
            for (ServerPlayerEntity player : server.getPlayerManager().getPlayerList()) {
                var connection = player.networkHandler;
                if (connection == null) continue;
                playerSessions.sample(player.getUuid(), connection, connection::isConnectionOpen, sample.ts(),
                    player.getEntityWorld().getRegistryKey().getValue().toString(), connection.getLatency(), sample.mspt());
            }
        }
    }

    private void captureAdminPlayers(MinecraftServer server) {
        List<ServerPlayerEntity> playerList = new ArrayList<>(server.getPlayerManager().getPlayerList());
        playerList.sort(Comparator.comparing(p -> p.getName().getString().toLowerCase()));

        JsonArray arr = new JsonArray();
        PlayerAvatarManager avatars = this.avatarManager;
        for (ServerPlayerEntity player : playerList) {
            JsonObject pObj = new JsonObject();
            String uuidStr = player.getUuidAsString();
            pObj.addProperty("name", player.getName().getString());
            pObj.addProperty("uuid", uuidStr);
            if (avatars != null) {
                String avatarRev = avatars.getAvatarHash(uuidStr);
                if (avatarRev != null) {
                    pObj.addProperty("avatarRev", avatarRev);
                }
            }
            pObj.addProperty("dimension", player.getEntityWorld().getRegistryKey().getValue().toString());
            pObj.addProperty("x", round1(player.getX()));
            pObj.addProperty("y", round1(player.getY()));
            pObj.addProperty("z", round1(player.getZ()));
            pObj.addProperty("health", round1(player.getHealth()));
            pObj.addProperty("maxHealth", round1(player.getMaxHealth()));
            pObj.addProperty("food", player.getHungerManager().getFoodLevel());
            pObj.addProperty("xpLevel", player.experienceLevel);
            pObj.addProperty("gamemode", player.interactionManager.getGameMode().asString());
            pObj.addProperty("ping", player.networkHandler != null ? player.networkHandler.getLatency() : 0);
            pObj.addProperty("mainHand", formatItemStack(player.getMainHandStack()));
            pObj.addProperty("offHand", formatItemStack(player.getOffHandStack()));

            JsonArray armorArr = new JsonArray();
            for (EquipmentSlot slot : ARMOR_SLOTS) {
                armorArr.add(formatItemStack(player.getEquippedStack(slot)));
            }
            pObj.add("armor", armorArr);
            arr.add(pObj);
        }
        latestAdminPlayers.set(arr);
    }

    private int getTotalLoadedChunkCount() {
        int total = 0;
        for (Set<Long> set : loadedChunksByDim.values()) {
            total += set.size();
        }
        return total;
    }

    private static JsonArray buildChunkCoordArray(Set<Long> packedCoords) {
        JsonArray arr = new JsonArray();
        if (packedCoords == null) {
            return arr;
        }
        for (long packed : packedCoords) {
            JsonArray pair = new JsonArray(2);
            pair.add(ChunkPos.getPackedX(packed));
            pair.add(ChunkPos.getPackedZ(packed));
            arr.add(pair);
        }
        return arr;
    }

    private static JsonObject toSampleJson(MetricSample s) {
        JsonObject obj = new JsonObject();
        obj.addProperty("ts", s.ts());
        obj.addProperty("tps", s.tps());
        obj.addProperty("mspt", s.mspt());
        obj.addProperty("ramUsedMb", s.ramUsedMb());
        obj.addProperty("ramMaxMb", s.ramMaxMb());
        obj.addProperty("onlineCount", s.onlineCount());
        obj.addProperty("loadedChunks", s.loadedChunks());
        obj.addProperty("queuedChunks", s.queuedChunks());
        return obj;
    }

    private static String formatItemStack(ItemStack stack) {
        if (stack == null || stack.isEmpty()) {
            return "";
        }
        return stack.getName().getString();
    }

    private static double round1(double value) {
        return Math.round(value * 10.0) / 10.0;
    }
}
