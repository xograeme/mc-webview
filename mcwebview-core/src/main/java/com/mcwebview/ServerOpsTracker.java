package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.time.Clock;
import java.util.ArrayDeque;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

public final class ServerOpsTracker {
    private static final int MAX_SAMPLES = 120;

    /** Narrow terrain seam so portable sampling never depends on Minecraft terrain classes. */
    public interface TerrainMetrics {
        default int getTotalTileCount() {
            return 0;
        }

        default int getQueuedChunkCount() {
            return 0;
        }

        default int getRenderBatchTotal() {
            return 0;
        }

        default int getRenderBatchDone() {
            return 0;
        }

        default int getChunksRenderedTotal() {
            return 0;
        }

        default boolean isProcessingRenderWork() {
            return false;
        }

        default boolean isRenderPaused() {
            return false;
        }

        default AdaptiveRendering.Status adaptiveRenderingStatus(int maxChunksPerTick) {
            return new AdaptiveRendering.Status(AdaptiveRendering.Mode.OFF, maxChunksPerTick,
                maxChunksPerTick, maxChunksPerTick, "Disabled");
        }
    }

    public record PlayerObservation(
        UUID uuid,
        Object connection,
        BooleanSupplier connectionOpen,
        String dimension,
        int ping
    ) {}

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
    private TerrainMetrics terrain;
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

    public void setTerrainManager(TerrainMetrics terrain) {
        this.terrain = terrain;
    }

    public void setTerrainMetrics(TerrainMetrics terrain) {
        setTerrainManager(terrain);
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

    public void start() {
        start(List.of());
    }

    public void start(Collection<String> dimensions) {
        synchronized (samplesLock) {
            samples.clear();
        }
        loadedChunksByDim.clear();
        latestAdminPlayers.set(new JsonArray());
        if (dimensions != null) {
            for (String dimId : dimensions) {
                if (dimId != null) loadedChunksByDim.putIfAbsent(dimId, ConcurrentHashMap.newKeySet());
            }
        }
    }

    public void stop() {
        synchronized (samplesLock) {
            samples.clear();
        }
        loadedChunksByDim.clear();
        latestAdminPlayers.set(new JsonArray());
    }

    public void onChunkLoad(String dimId, int chunkX, int chunkZ) {
        if (dimId == null) {
            return;
        }
        boolean added = loadedChunksByDim
            .computeIfAbsent(dimId, k -> ConcurrentHashMap.newKeySet())
            .add(packChunkPos(chunkX, chunkZ));
        if (added) chunkActivity.record(dimId, chunkX, chunkZ, true);
    }

    public void onChunkUnload(String dimId, int chunkX, int chunkZ) {
        if (dimId == null) {
            return;
        }
        Set<Long> set = loadedChunksByDim.get(dimId);
        if (set != null && set.remove(packChunkPos(chunkX, chunkZ))) {
            chunkActivity.record(dimId, chunkX, chunkZ, false);
        }
    }

    public JsonObject getMetricsJson(TerrainMetrics tileManager, WebViewConfig config) {
        return getMetricsJson(tileManager, config, null);
    }

    public JsonObject getMetricsJson(TerrainMetrics tileManager, WebViewConfig config, String optionalDim) {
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
            render.addProperty("paused", tileManager.isRenderPaused());
            var budget = tileManager.adaptiveRenderingStatus(config.maxChunksPerTick);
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

    public void setAdminPlayers(JsonArray players) {
        latestAdminPlayers.set(players == null ? new JsonArray() : players);
    }

    public boolean playerSessionsEnabled() {
        return playerSessions.enabled();
    }

    public void recordMetricSample(double tps, double mspt, long ramUsedMb, long ramMaxMb, int onlineCount) {
        recordMetricSample(tps, mspt, ramUsedMb, ramMaxMb, onlineCount, List.of());
    }

    public void recordMetricSample(double tps, double mspt, long ramUsedMb, long ramMaxMb, int onlineCount,
                                   List<PlayerObservation> players) {
        TerrainMetrics metrics = this.terrain;
        MetricSample sample = new MetricSample(
            clock.millis(),
            tps,
            mspt,
            ramUsedMb,
            ramMaxMb,
            onlineCount,
            getTotalLoadedChunkCount(),
            metrics == null ? 0 : metrics.getQueuedChunkCount()
        );
        recordSample(sample,
            metrics == null ? 0 : metrics.getRenderBatchTotal(),
            metrics == null ? 0 : metrics.getChunksRenderedTotal(),
            players);
    }

    void recordSample(MetricSample sample) {
        recordSample(sample, 0, 0, List.of());
    }

    void recordSample(MetricSample sample, int renderBatchTotal, long chunksRenderedTotal) {
        recordSample(sample, renderBatchTotal, chunksRenderedTotal, List.of());
    }

    void recordSample(MetricSample sample, int renderBatchTotal, long chunksRenderedTotal,
                      List<PlayerObservation> players) {
        synchronized (samplesLock) {
            if (samples.size() >= MAX_SAMPLES) {
                samples.removeFirst();
            }
            samples.addLast(sample);
        }
        incidents.sample(sample, renderBatchTotal);
        TerrainMetrics metrics = this.terrain;
        boolean working = metrics != null && sample.queuedChunks() > 0 && renderBatchTotal > 0
            && metrics.isProcessingRenderWork();
        alerts.sample(sample.ts(), sample.tps(), sample.ramUsedMb() * 100.0 / Math.max(1, sample.ramMaxMb()), working,
            chunksRenderedTotal);
        if (playerSessions.enabled() && players != null) {
            for (PlayerObservation player : players) {
                if (player == null || player.connection() == null) continue;
                BooleanSupplier open = player.connectionOpen() == null ? () -> true : player.connectionOpen();
                playerSessions.sample(player.uuid(), player.connection(), open, sample.ts(),
                    player.dimension(), player.ping(), sample.mspt());
            }
        }
    }

    private int getTotalLoadedChunkCount() {
        int total = 0;
        for (Set<Long> set : loadedChunksByDim.values()) {
            total += set.size();
        }
        return total;
    }

    private static long packChunkPos(int x, int z) {
        return ((long) x & 0xffffffffL) | (((long) z & 0xffffffffL) << 32);
    }

    private static int unpackChunkX(long packed) {
        return (int) packed;
    }

    private static int unpackChunkZ(long packed) {
        return (int) (packed >> 32);
    }

    private static JsonArray buildChunkCoordArray(Set<Long> packedCoords) {
        JsonArray arr = new JsonArray();
        if (packedCoords == null) {
            return arr;
        }
        for (long packed : packedCoords) {
            JsonArray pair = new JsonArray(2);
            pair.add(unpackChunkX(packed));
            pair.add(unpackChunkZ(packed));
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
}
