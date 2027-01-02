package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.MapColor;
import net.minecraft.registry.RegistryKey;
import net.minecraft.registry.RegistryKeys;
import net.minecraft.registry.tag.BlockTags;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.OptionalChunk;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.Identifier;
import net.minecraft.util.WorldSavePath;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.world.Heightmap;
import net.minecraft.world.World;
import net.minecraft.world.biome.Biome;
import net.minecraft.world.biome.BiomeEffects;
import net.minecraft.world.chunk.Chunk;
import net.minecraft.world.chunk.ChunkStatus;
import net.minecraft.world.chunk.WorldChunk;
import net.minecraft.world.dimension.DimensionType;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.io.DataInputStream;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.lang.reflect.RecordComponent;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import com.mcwebview.RegionTileEngine.ChunkPixels;
import static com.mcwebview.RegionTileEngine.*;


/**
 * C2ME-safe, dynamic-height terrain tile renderer.
 *
 * Design guarantees:
 * - WorldChunk reads happen ONLY on the Minecraft server thread with a strict per-tick chunk & time budget.
 * - Never hardcodes world height (reads world.getBottomY() / getTopYInclusive() / logicalHeight()),
 *   supporting 2032 World Height, Tectonic, Terralith, Amplified Nether, Incendium, Nullscape, and Stellarity.
 * - Region stitching, topographic hillshading, PNG encoding, and disk persistence run on a single daemon thread.
 */
public final class TerrainTileManager implements HttpPlatform.Terrain {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    public static final int CHUNKS_PER_REGION = RegionTileEngine.CHUNKS_PER_REGION;
    public static final int TILE_SIZE = RegionTileEngine.TILE_SIZE;
    private volatile RegionTileEngine engine;
    private static final long MAX_TICK_BUDGET_NANOS = 2_000_000L; // 2ms max per server tick
    private static final int MAX_QUEUE_SIZE = 262_144;
    private static final long FLUSH_INTERVAL_MS = 5_000L;
    private static final int DEFAULT_WATER_COLOR = 0x3F76E4;
    private static final Field BIOME_WEATHER_FIELD;
    private static final Field WEATHER_DOWNFALL_FIELD;

    static {
        Field weatherField = null;
        Field downfallField = null;
        try {
            for (Field f : Biome.class.getDeclaredFields()) {
                Class<?> type = f.getType();
                if (!type.isRecord() || type == BiomeEffects.class) {
                    continue;
                }
                RecordComponent[] comps = type.getRecordComponents();
                if (comps != null && comps.length == 4
                    && comps[0].getType() == boolean.class
                    && comps[1].getType() == float.class
                    && comps[2].getType() == Biome.TemperatureModifier.class
                    && comps[3].getType() == float.class) {
                    f.setAccessible(true);
                    Field df = type.getDeclaredField(comps[3].getName());
                    df.setAccessible(true);
                    weatherField = f;
                    downfallField = df;
                    break;
                }
            }
        } catch (ReflectiveOperationException | SecurityException e) {
            LOGGER.warn("Could not bind Biome weather downfall field; falling back to precipitation estimate", e);
        }
        BIOME_WEATHER_FIELD = weatherField;
        WEATHER_DOWNFALL_FIELD = downfallField;
    }
    private static final Pattern MCA_FILE_PATTERN = Pattern.compile("^r\\.(-?\\d+)\\.(-?\\d+)\\.mca$");

    private record ChunkJob(String dimId, int cx, int cz, boolean loadExistingFromDisk) {}
    private record InFlightChunk(ServerWorld world, int cx, int cz, CompletableFuture<OptionalChunk<Chunk>> future) {}
    private final ConcurrentLinkedQueue<ChunkJob> chunkQueue = new ConcurrentLinkedQueue<>();
    private final Set<String> queuedChunkKeys = ConcurrentHashMap.newKeySet();
    private final AtomicInteger chunksRenderedTotal = new AtomicInteger(0);
    private final AtomicInteger renderBatchTotal = new AtomicInteger(0);
    private final AtomicInteger renderBatchDone = new AtomicInteger(0);
    private volatile boolean running = false;
    private ExecutorService worker;
    private int playerRefreshCounter = 0;
    private long lastFlushTime = 0L;
    private final BlockPos.Mutable mutablePos = new BlockPos.Mutable();
    private final List<InFlightChunk> inFlightLoads = Collections.synchronizedList(new ArrayList<>());
    final AdaptiveRendering adaptiveRendering = new AdaptiveRendering();
    final RenderPause renderPause = new RenderPause();
    private volatile boolean processingRenderWork;

    @Override
    public boolean isProcessingRenderWork() {
        return processingRenderWork && !renderPause.paused();
    }

    public synchronized void start(MinecraftServer server) {
        stop();
        Path tilesRootDir = server.getSavePath(WorldSavePath.ROOT).resolve("mcwebview-tiles");
        renderPause.load(tilesRootDir.resolve("render-paused"));
        this.chunkQueue.clear();
        this.queuedChunkKeys.clear();
        this.inFlightLoads.clear();
        this.renderBatchTotal.set(0);
        this.renderBatchDone.set(0);

        List<String> dimensions = new ArrayList<>();
        for (ServerWorld world : server.getWorlds()) {
            dimensions.add(world.getRegistryKey().getValue().toString());
        }
        try {
            engine = new RegionTileEngine(tilesRootDir, dimensions);
        } catch (IOException e) {
            LOGGER.error("Failed to initialize terrain tiles directory {}", tilesRootDir, e);
            return;
        }

        this.running = true;
        this.lastFlushTime = System.currentTimeMillis();
        this.worker = Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "mc-webview-tile-worker");
            t.setDaemon(true);
            return t;
        });

        LOGGER.info("MC WebView terrain renderer ready (storage: {}, cached regions: {})", tilesRootDir, getTotalTileCount());
    }

    public synchronized void stop() {
        this.running = false;
        queueEpoch++;
        maintenance.set(false);
        this.chunkQueue.clear();
        this.queuedChunkKeys.clear();
        this.inFlightLoads.clear();
        this.renderBatchTotal.set(0);
        this.renderBatchDone.set(0);
        if (worker != null) {
            worker.submit(engine::close);
            worker.shutdown();
            try {
                if (!worker.awaitTermination(5, TimeUnit.SECONDS)) {
                    worker.shutdownNow();
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                worker.shutdownNow();
            }
            worker = null;
        }
    }

    public void onChunkLoad(ServerWorld world, WorldChunk chunk, WebViewConfig config) {
        if (!running || !config.enableTerrain) {
            return;
        }
        String dimId = world.getRegistryKey().getValue().toString();
        engine.registerDimension(dimId);
        enqueueChunk(dimId, chunk.getPos().x, chunk.getPos().z, false);
    }

    public int enqueueRadiusScan(ServerWorld world, int centerChunkX, int centerChunkZ, int radiusChunks) {
        if (!running || world == null) {
            return 0;
        }
        int clamped = Math.max(1, Math.min(128, radiusChunks));
        String dimId = world.getRegistryKey().getValue().toString();
        engine.registerDimension(dimId);

        Path regionDir = DimensionType.getSaveDirectory(
            world.getRegistryKey(),
            world.getServer().getSavePath(WorldSavePath.ROOT)
        ).resolve("region");
        List<int[]> existingList = scanRegionDirForExistingChunks(regionDir);
        Set<Long> existingOnDisk = new HashSet<>(existingList.size() * 2 + 1);
        for (int[] c : existingList) {
            existingOnDisk.add(ChunkPos.toLong(c[0], c[1]));
        }

        int added = 0;
        // Spiral outward from center; only enqueue loaded or already-generated (.mca) chunks
        for (int r = 0; r <= clamped; r++) {
            if (r == 0) {
                if (isChunkLoadedOrOnDisk(world, centerChunkX, centerChunkZ, existingOnDisk)
                    && enqueueChunk(dimId, centerChunkX, centerChunkZ, true)) {
                    added++;
                }
                continue;
            }
            for (int dx = -r; dx <= r; dx++) {
                if (isChunkLoadedOrOnDisk(world, centerChunkX + dx, centerChunkZ - r, existingOnDisk)
                    && enqueueChunk(dimId, centerChunkX + dx, centerChunkZ - r, true)) {
                    added++;
                }
                if (isChunkLoadedOrOnDisk(world, centerChunkX + dx, centerChunkZ + r, existingOnDisk)
                    && enqueueChunk(dimId, centerChunkX + dx, centerChunkZ + r, true)) {
                    added++;
                }
            }
            for (int dz = -r + 1; dz <= r - 1; dz++) {
                if (isChunkLoadedOrOnDisk(world, centerChunkX - r, centerChunkZ + dz, existingOnDisk)
                    && enqueueChunk(dimId, centerChunkX - r, centerChunkZ + dz, true)) {
                    added++;
                }
                if (isChunkLoadedOrOnDisk(world, centerChunkX + r, centerChunkZ + dz, existingOnDisk)
                    && enqueueChunk(dimId, centerChunkX + r, centerChunkZ + dz, true)) {
                    added++;
                }
            }
        }
        if (added > 0) {
            renderBatchTotal.addAndGet(added);
        }
        return added;
    }

    private static boolean isChunkLoadedOrOnDisk(ServerWorld world, int cx, int cz, Set<Long> existingOnDisk) {
        return world.getChunkManager().isChunkLoaded(cx, cz) || existingOnDisk.contains(ChunkPos.toLong(cx, cz));
    }

    public int enqueueWorldScan(ServerWorld world) {
        if (!running || world == null) {
            return 0;
        }
        Path regionDir = DimensionType.getSaveDirectory(
            world.getRegistryKey(),
            world.getServer().getSavePath(WorldSavePath.ROOT)
        ).resolve("region");

        List<int[]> discovered = scanRegionDirForExistingChunks(regionDir);
        if (discovered.isEmpty()) {
            return 0;
        }

        BlockPos spawn = world.getSpawnPoint() != null ? world.getSpawnPoint().getPos() : BlockPos.ORIGIN;
        final int spawnCx = spawn.getX() >> 4;
        final int spawnCz = spawn.getZ() >> 4;
        discovered.sort((a, b) -> {
            long dax = (long) a[0] - spawnCx;
            long daz = (long) a[1] - spawnCz;
            long dbx = (long) b[0] - spawnCx;
            long dbz = (long) b[1] - spawnCz;
            return Long.compare(dax * dax + daz * daz, dbx * dbx + dbz * dbz);
        });

        String dimId = world.getRegistryKey().getValue().toString();
        engine.registerDimension(dimId);

        int added = 0;
        for (int[] chunk : discovered) {
            if (queuedChunkKeys.size() >= MAX_QUEUE_SIZE) {
                break;
            }
            if (enqueueChunk(dimId, chunk[0], chunk[1], true)) {
                added++;
            }
        }
        if (added > 0) {
            renderBatchTotal.addAndGet(added);
        }
        return added;
    }

    public static List<int[]> scanRegionDirForExistingChunks(Path regionDir) {
        if (regionDir == null || !Files.isDirectory(regionDir)) {
            return Collections.emptyList();
        }
        List<int[]> chunks = new ArrayList<>();
        byte[] header = new byte[4096];
        try (Stream<Path> files = Files.list(regionDir)) {
            files.filter(Files::isRegularFile).forEach(file -> {
                Matcher m = MCA_FILE_PATTERN.matcher(file.getFileName().toString());
                if (!m.matches()) {
                    return;
                }
                int rx;
                int rz;
                try {
                    rx = Integer.parseInt(m.group(1));
                    rz = Integer.parseInt(m.group(2));
                } catch (NumberFormatException e) {
                    return;
                }
                try (InputStream in = Files.newInputStream(file)) {
                    int read = 0;
                    while (read < header.length) {
                        int n = in.read(header, read, header.length - read);
                        if (n < 0) {
                            break;
                        }
                        read += n;
                    }
                    if (read < header.length) {
                        return;
                    }
                    int baseCx = rx * CHUNKS_PER_REGION;
                    int baseCz = rz * CHUNKS_PER_REGION;
                    for (int i = 0; i < 1024; i++) {
                        int off = i << 2;
                        int entry = ((header[off] & 0xFF) << 24)
                            | ((header[off + 1] & 0xFF) << 16)
                            | ((header[off + 2] & 0xFF) << 8)
                            | (header[off + 3] & 0xFF);
                        if (entry != 0) {
                            chunks.add(new int[]{baseCx + (i & 31), baseCz + (i >> 5)});
                        }
                    }
                } catch (IOException e) {
                    LOGGER.warn("Failed reading region header {}", file, e);
                }
            });
        } catch (IOException e) {
            LOGGER.warn("Failed scanning region directory {}", regionDir, e);
        }
        return chunks;
    }

    public int clearQueue() {
        queueEpoch++;
        int count = chunkQueue.size() + inFlightLoads.size();
        chunkQueue.clear();
        queuedChunkKeys.clear();
        inFlightLoads.clear();
        renderBatchTotal.set(0);
        renderBatchDone.set(0);
        return count;
    }

    public int pauseRendering() throws IOException {
        renderPause.set(true);
        return clearQueue();
    }


    private final java.util.concurrent.atomic.AtomicBoolean maintenance = new java.util.concurrent.atomic.AtomicBoolean();
    private volatile long queueEpoch;

    // Submit from the game thread so queue mutations and sampling stay ordered.
    boolean requestRender(ServerWorld world, Integer rx, Integer rz) {
        ExecutorService exec = worker;
        if (!running || exec == null || renderPause.paused() || !maintenance.compareAndSet(false, true)) return false;
        long epoch = queueEpoch;
        MinecraftServer server = world.getServer();
        String dim = world.getRegistryKey().getValue().toString();
        Path dir = DimensionType.getSaveDirectory(world.getRegistryKey(), server.getSavePath(WorldSavePath.ROOT)).resolve("region");
        RegionTileEngine store = engine;
        try {
            server.execute(() -> {
                if (!running || engine != store || epoch != queueEpoch || renderPause.paused()) {
                    maintenance.set(false);
                    return;
                }
                if (rx == null) {
                    chunkQueue.removeIf(job -> job.dimId.equals(dim));
                    queuedChunkKeys.removeIf(key -> key.startsWith(dim + "|"));
                    inFlightLoads.removeIf(load -> load.world == world);
                    renderBatchDone.set(0);
                    renderBatchTotal.set((int) chunkQueue.stream().filter(ChunkJob::loadExistingFromDisk).count() + inFlightLoads.size());
                }
                try {
                    exec.execute(() -> {
                        try {
                            if (!running || engine != store || epoch != queueEpoch || renderPause.paused()) return;
                            if (rx == null) {
                                store.clearDimensionTiles(dim);
                                List<int[]> chunks = scanRegionDirForExistingChunks(dir);
                                for (int[] pos : chunks) {
                                    if (!running || epoch != queueEpoch || engine != store || renderPause.paused()) break;
                                    if (enqueueChunk(dim, pos[0], pos[1], true)) renderBatchTotal.incrementAndGet();
                                }
                            } else {
                                queueRegion(dir, dim, rx, rz, epoch);
                            }
                        } catch (IOException ex) {
                            LOGGER.warn("Could not read region for {}", dim, ex);
                        } finally {
                            maintenance.set(false);
                        }
                    });
                } catch (java.util.concurrent.RejectedExecutionException closed) {
                    maintenance.set(false);
                }
            });
            return true;
        } catch (java.util.concurrent.RejectedExecutionException closed) {
            maintenance.set(false);
            return false;
        }
    }

    private void queueRegion(Path dir, String dim, int rx, int rz, long epoch) throws IOException {
        Path file = dir.resolve("r." + rx + "." + rz + ".mca");
        byte[] header = new byte[4096];
        if (Files.isRegularFile(file)) {
            try (DataInputStream in = new DataInputStream(Files.newInputStream(file))) {
                in.readFully(header);
            }
        }
        for (int i = 0; i < 1024; i++) {
            if (!running || epoch != queueEpoch || renderPause.paused()) break;
            int offset = i * 4;
            boolean onDisk = (header[offset] | header[offset + 1] | header[offset + 2]) != 0 && header[offset + 3] != 0;
            // Unsaved positions may already be loaded. Never request a disk load for a missing entry.
            if (enqueueChunk(dim, rx * 32 + i % 32, rz * 32 + i / 32, onDisk) && onDisk) {
                renderBatchTotal.incrementAndGet();
            }
        }
    }

    private boolean enqueueChunk(String dimId, int cx, int cz, boolean loadExistingFromDisk) {
        if (renderPause.paused() || queuedChunkKeys.size() >= MAX_QUEUE_SIZE) {
            return false;
        }
        String key = dimId + "|" + cx + "|" + cz;
        if (queuedChunkKeys.add(key)) {
            chunkQueue.add(new ChunkJob(dimId, cx, cz, loadExistingFromDisk));
            return true;
        }
        return false;
    }

    /**
     * Called on the main Minecraft server thread at END_SERVER_TICK.
     * Strictly time- and chunk-budgeted to protect TPS and stay 100% C2ME-safe.
     */
    public void tick(MinecraftServer server, WebViewConfig config) {
        if (!running || !config.enableTerrain) {
            processingRenderWork = false;
            return;
        }

        int limit = adaptiveRendering.tick(System.nanoTime(), server.getAverageNanosPerTick() / 1_000_000.0,
            config.maxChunksPerTick);
        if (renderPause.paused()) limit = 0;
        processingRenderWork = limit > 0;

        // Periodically refresh small 2-chunk area around online players so builds appear live
        playerRefreshCounter++;
        if (limit > 0 && playerRefreshCounter >= config.playerAreaRefreshTicks) {
            playerRefreshCounter = 0;
            for (ServerPlayerEntity player : server.getPlayerManager().getPlayerList()) {
                ServerWorld world = player.getEntityWorld();
                String dimId = world.getRegistryKey().getValue().toString();
                engine.registerDimension(dimId);
                int pcx = player.getChunkPos().x;
                int pcz = player.getChunkPos().z;
                for (int dx = -2; dx <= 2; dx++) {
                    for (int dz = -2; dz <= 2; dz++) {
                        enqueueChunk(dimId, pcx + dx, pcz + dz, false);
                    }
                }
            }
        }

        if (limit > 0 && (!inFlightLoads.isEmpty() || !chunkQueue.isEmpty())) {
            long startNanos = System.nanoTime();
            int processed = 0;

            synchronized (inFlightLoads) {
                Iterator<InFlightChunk> it = inFlightLoads.iterator();
                while (it.hasNext() && processed < limit && (System.nanoTime() - startNanos) < MAX_TICK_BUDGET_NANOS) {
                    InFlightChunk pending = it.next();
                    if (!pending.future().isDone()) {
                        continue;
                    }
                    it.remove();
                    renderBatchDone.incrementAndGet();
                    OptionalChunk<Chunk> opt;
                    try {
                        opt = pending.future().getNow(null);
                    } catch (CompletionException | CancellationException e) {
                        continue;
                    }
                    if (opt != null && opt.orElse(null) instanceof WorldChunk wc) {
                        submitSampledChunk(pending.world(), wc, config);
                        processed++;
                    }
                }
            }

            while (processed < limit && (System.nanoTime() - startNanos) < MAX_TICK_BUDGET_NANOS) {
                ChunkJob next = chunkQueue.peek();
                if (next == null) {
                    break;
                }

                ServerWorld world = findWorld(server, next.dimId);
                if (world == null) {
                    chunkQueue.poll();
                    queuedChunkKeys.remove(next.dimId + "|" + next.cx + "|" + next.cz);
                    if (next.loadExistingFromDisk) {
                        renderBatchDone.incrementAndGet();
                    }
                    continue;
                }

                boolean loaded = world.getChunkManager().isChunkLoaded(next.cx, next.cz);
                if (!loaded && next.loadExistingFromDisk && inFlightLoads.size() >= limit) {
                    // Keep async disk loads strictly bounded per tick so we never overwhelm C2ME/IO
                    break;
                }

                ChunkJob job = chunkQueue.poll();
                if (job == null) {
                    break;
                }
                queuedChunkKeys.remove(job.dimId + "|" + job.cx + "|" + job.cz);

                if (loaded) {
                    WorldChunk chunk = world.getChunkManager().getWorldChunk(job.cx, job.cz, false);
                    if (chunk != null) {
                        submitSampledChunk(world, chunk, config);
                        processed++;
                    }
                    if (job.loadExistingFromDisk) {
                        renderBatchDone.incrementAndGet();
                    }
                } else if (job.loadExistingFromDisk) {
                    // Load already-generated chunk asynchronously on C2ME/IO worker without blocking server tick
                    CompletableFuture<OptionalChunk<Chunk>> fut =
                        world.getChunkManager().getChunkFutureSyncOnMainThread(job.cx, job.cz, ChunkStatus.FULL, true);
                    inFlightLoads.add(new InFlightChunk(world, job.cx, job.cz, fut));
                }
            }
            if (chunkQueue.isEmpty() && inFlightLoads.isEmpty() && renderBatchTotal.get() > 0) {
                renderBatchTotal.set(0);
                renderBatchDone.set(0);
            }
        }

        long now = System.currentTimeMillis();
        if (now - lastFlushTime >= FLUSH_INTERVAL_MS) {
            lastFlushTime = now;
            ExecutorService exec = this.worker;
            if (exec != null && !exec.isShutdown()) {
                exec.submit(engine::flushAllDirtyRegions);
            }
        }
    }

    private void submitSampledChunk(ServerWorld world, WorldChunk chunk, WebViewConfig config) {
        ChunkPixels pixels = sampleChunkOnMainThread(world, chunk, config, this.mutablePos);
        chunksRenderedTotal.incrementAndGet();
        ExecutorService exec = this.worker;
        if (exec != null && !exec.isShutdown()) {
            RegionTileEngine store = engine;
            exec.submit(() -> store.applyChunkPixels(pixels));
        }
    }

    private ServerWorld findWorld(MinecraftServer server, String dimId) {
        Identifier id = Identifier.tryParse(dimId);
        if (id == null) {
            return null;
        }
        RegistryKey<World> key = RegistryKey.of(RegistryKeys.WORLD, id);
        return server.getWorld(key);
    }

    /**
     * Samples a 16x16 chunk into flat color + height arrays on the main thread.
     * Supports arbitrary world heights (including 2032 World Height) and ceiling dimensions (Amplified Nether / Incendium).
     */
    private ChunkPixels sampleChunkOnMainThread(
        ServerWorld world,
        WorldChunk chunk,
        WebViewConfig config,
        BlockPos.Mutable pos
    ) {
        int[] colors = new int[256];
        short[] heights = new short[256];

        int bottomY = world.getBottomY();
        int topY = world.getTopYInclusive();
        boolean hasCeiling = world.getDimension().hasCeiling() && config.renderNetherBelowCeiling;
        int ceilingStartY = Math.min(topY - 2, bottomY + world.getDimension().logicalHeight() - 2);
        int baseX = chunk.getPos().getStartX();
        int baseZ = chunk.getPos().getStartZ();

        for (int lz = 0; lz < 16; lz++) {
            int worldZ = baseZ + lz;
            for (int lx = 0; lx < 16; lx++) {
                int worldX = baseX + lx;
                int idx = (lz << 4) | lx;

                if (hasCeiling) {
                    sampleCeilingColumn(world, chunk, pos, worldX, worldZ, bottomY, ceilingStartY, colors, heights, idx);
                } else {
                    sampleOpenSkyColumn(world, chunk, pos, lx, lz, worldX, worldZ, bottomY, topY, colors, heights, idx);
                }
            }
        }

        short[] biomes = new short[16];
        for (int bz = 0; bz < 4; bz++) {
            int lz = (bz << 2) + 2;
            int worldZ = baseZ + lz;
            for (int bx = 0; bx < 4; bx++) {
                int lx = (bx << 2) + 2;
                int worldX = baseX + lx;
                short h = heights[(lz << 4) | lx];
                int sampleY = (h == VOID_HEIGHT) ? Math.max(bottomY, 64) : h;
                pos.set(worldX, Math.min(topY, Math.max(bottomY, sampleY)), worldZ);
                String biomeId = world.getBiome(pos).getKey()
                    .map(k -> k.getValue().toString())
                    .orElse("unknown");
                biomes[(bz << 2) | bx] = engine.internBiome(biomeId);
            }
        }

        return new ChunkPixels(
            world.getRegistryKey().getValue().toString(),
            chunk.getPos().x,
            chunk.getPos().z,
            colors,
            heights,
            biomes
        );
    }

    private void sampleOpenSkyColumn(
        ServerWorld world,
        WorldChunk chunk,
        BlockPos.Mutable pos,
        int lx,
        int lz,
        int worldX,
        int worldZ,
        int bottomY,
        int topY,
        int[] colors,
        short[] heights,
        int idx
    ) {
        // O(1) heightmap lookup: works identically for vanilla 384 height AND 2032 World Height
        int startY = chunk.sampleHeightmap(Heightmap.Type.WORLD_SURFACE, lx, lz);
        int y = Math.min(topY, Math.max(bottomY, startY));

        while (y >= bottomY) {
            pos.set(worldX, y, worldZ);
            BlockState state = chunk.getBlockState(pos);
            if (!state.isAir()) {
                if (state.getFluidState().isIn(FluidTags.WATER)) {
                    int waterColor = computeWaterColor(world, chunk, pos, worldX, y, worldZ, bottomY);
                    colors[idx] = FLAG_OPAQUE | FLAG_NO_SHADE | waterColor;
                    heights[idx] = clampShort(y);
                    return;
                }
                if (state.getFluidState().isIn(FluidTags.LAVA)) {
                    colors[idx] = FLAG_OPAQUE | FLAG_NO_SHADE | 0xE85D1A;
                    heights[idx] = clampShort(y);
                    return;
                }
                MapColor mapColor = state.getMapColor(world, pos);
                if (mapColor != MapColor.CLEAR) {
                    int rgb = resolveBlockColor(world, pos, state, mapColor);
                    colors[idx] = FLAG_OPAQUE | rgb;
                    heights[idx] = clampShort(y);
                    return;
                }
            }
            y--;
        }

        // Void column (e.g. End void around Nullscape/Stellarity islands) -> transparent
        colors[idx] = 0;
        heights[idx] = VOID_HEIGHT;
    }

    private void sampleCeilingColumn(
        ServerWorld world,
        WorldChunk chunk,
        BlockPos.Mutable pos,
        int worldX,
        int worldZ,
        int bottomY,
        int startY,
        int[] colors,
        short[] heights,
        int idx
    ) {
        boolean foundCavern = false;
        int y = startY;

        while (y >= bottomY) {
            pos.set(worldX, y, worldZ);
            BlockState state = chunk.getBlockState(pos);
            boolean isLava = state.getFluidState().isIn(FluidTags.LAVA);
            boolean isWater = state.getFluidState().isIn(FluidTags.WATER);
            boolean isOpen = state.isAir() || (!isLava && !isWater && state.getMapColor(world, pos) == MapColor.CLEAR);

            if (!foundCavern) {
                if (isOpen || isLava) {
                    foundCavern = true;
                    if (isLava) {
                        colors[idx] = FLAG_OPAQUE | FLAG_NO_SHADE | 0xE85D1A;
                        heights[idx] = clampShort(y);
                        return;
                    }
                }
            } else {
                if (isLava) {
                    colors[idx] = FLAG_OPAQUE | FLAG_NO_SHADE | 0xE85D1A;
                    heights[idx] = clampShort(y);
                    return;
                }
                if (isWater) {
                    colors[idx] = FLAG_OPAQUE | FLAG_NO_SHADE | 0x2F78B5;
                    heights[idx] = clampShort(y);
                    return;
                }
                if (!isOpen) {
                    MapColor mapColor = state.getMapColor(world, pos);
                    if (mapColor != MapColor.CLEAR) {
                        colors[idx] = FLAG_OPAQUE | (mapColor.color & 0xFFFFFF);
                        heights[idx] = clampShort(y);
                        return;
                    }
                }
            }
            y--;
        }

        // Solid rock column from roof to bedrock -> subdued wall tone so caverns & lava pop
        colors[idx] = FLAG_OPAQUE | FLAG_NO_SHADE | 0x2A1415;
        heights[idx] = clampShort(startY);
    }

    private int resolveBlockColor(
        ServerWorld world,
        BlockPos pos,
        BlockState state,
        MapColor mapColor
    ) {
        if (state.isOf(Blocks.GRASS_BLOCK)
            || state.isOf(Blocks.SHORT_GRASS)
            || state.isOf(Blocks.TALL_GRASS)
            || state.isOf(Blocks.FERN)
            || state.isOf(Blocks.LARGE_FERN)
            || state.isOf(Blocks.SUGAR_CANE)) {
            Biome biome = world.getBiome(pos).value();
            BiomeEffects effects = biome.getEffects();
            return computeGrassTint(
                effects.grassColor(),
                biome.getTemperature(),
                getBiomeDownfall(biome),
                effects.grassColorModifier()
            );
        }
        if (state.isOf(Blocks.SPRUCE_LEAVES)) {
            return 0x619961;
        }
        if (state.isOf(Blocks.BIRCH_LEAVES)) {
            return 0x80A755;
        }
        if ((state.isIn(BlockTags.LEAVES)
            && !state.isOf(Blocks.CHERRY_LEAVES)
            && !state.isOf(Blocks.AZALEA_LEAVES)
            && !state.isOf(Blocks.FLOWERING_AZALEA_LEAVES))
            || state.isOf(Blocks.VINE)
            || state.isOf(Blocks.LILY_PAD)) {
            Biome biome = world.getBiome(pos).value();
            return computeFoliageTint(
                biome.getEffects().foliageColor(),
                biome.getTemperature(),
                getBiomeDownfall(biome)
            );
        }
        return mapColor.color & 0xFFFFFF;
    }

    /**
     * Server-safe biome grass tint (avoids GrassColors.colorMap which stays all-zeros on dedicated servers).
     */
    public static int computeGrassTint(
        Optional<Integer> explicitColor,
        float temperature,
        float downfall,
        BiomeEffects.GrassColorModifier modifier
    ) {
        int rgb = (explicitColor != null && explicitColor.isPresent())
            ? (explicitColor.get() & 0xFFFFFF)
            : bilerpColor(0x80B497, 0xBFB755, 0x79C05A, 0x48B518, temperature, downfall);
        if (modifier == BiomeEffects.GrassColorModifier.DARK_FOREST) {
            return ((rgb & 0xFEFEFE) + 0x28340A) >> 1;
        }
        if (modifier == BiomeEffects.GrassColorModifier.SWAMP) {
            return 0x6A7039;
        }
        return rgb;
    }

    /**
     * Server-safe biome foliage tint (avoids FoliageColors.colorMap which stays all-zeros on dedicated servers).
     */
    public static int computeFoliageTint(
        Optional<Integer> explicitColor,
        float temperature,
        float downfall
    ) {
        if (explicitColor != null && explicitColor.isPresent()) {
            return explicitColor.get() & 0xFFFFFF;
        }
        return bilerpColor(0x60A17B, 0xAEA42A, 0x59AE30, 0x1FBF00, temperature, downfall);
    }

    private static float getBiomeDownfall(Biome biome) {
        if (BIOME_WEATHER_FIELD != null && WEATHER_DOWNFALL_FIELD != null) {
            try {
                Object weather = BIOME_WEATHER_FIELD.get(biome);
                if (weather != null) {
                    return WEATHER_DOWNFALL_FIELD.getFloat(weather);
                }
            } catch (IllegalAccessException ignored) {
                // fall through to precipitation estimate
            }
        }
        return biome.hasPrecipitation() ? 0.5f : 0.0f;
    }

    private static int bilerpColor(int cold, int arid, int temperate, int lush, float temperature, float downfall) {
        double t = clampUnit(temperature);
        double d = clampUnit(downfall);
        double w00 = (1.0 - t) * (1.0 - d);
        double w10 = t * (1.0 - d);
        double w01 = (1.0 - t) * d;
        double w11 = t * d;
        int r = clampByte((int) Math.round(
            ((cold >> 16) & 0xFF) * w00
            + ((arid >> 16) & 0xFF) * w10
            + ((temperate >> 16) & 0xFF) * w01
            + ((lush >> 16) & 0xFF) * w11
        ));
        int g = clampByte((int) Math.round(
            ((cold >> 8) & 0xFF) * w00
            + ((arid >> 8) & 0xFF) * w10
            + ((temperate >> 8) & 0xFF) * w01
            + ((lush >> 8) & 0xFF) * w11
        ));
        int b = clampByte((int) Math.round(
            (cold & 0xFF) * w00
            + (arid & 0xFF) * w10
            + (temperate & 0xFF) * w01
            + (lush & 0xFF) * w11
        ));
        return (r << 16) | (g << 8) | b;
    }

    private static double clampUnit(float v) {
        if (Float.isNaN(v)) {
            return 0.5;
        }
        return Math.max(0.0, Math.min(1.0, v));
    }

    private int computeWaterColor(
        ServerWorld world,
        WorldChunk chunk,
        BlockPos.Mutable pos,
        int worldX,
        int surfaceY,
        int worldZ,
        int bottomY
    ) {
        int rawWater = world.getBiome(pos).value().getEffects().waterColor() & 0xFFFFFF;
        int waterTint = (rawWater > 0) ? rawWater : DEFAULT_WATER_COLOR;
        int depth = 1;
        int floorRgb = 0x2A6699;
        int minScanY = Math.max(bottomY, surfaceY - 24);

        for (int y = surfaceY - 1; y >= minScanY; y--) {
            pos.set(worldX, y, worldZ);
            BlockState below = chunk.getBlockState(pos);
            if (below.getFluidState().isIn(FluidTags.WATER)) {
                depth++;
            } else {
                MapColor mc = below.getMapColor(world, pos);
                if (mc != MapColor.CLEAR) {
                    floorRgb = mc.color & 0xFFFFFF;
                }
                break;
            }
        }

        // Bathymetric depth darkening on the biome's actual water RGB: 1.0 (shallow) -> 0.42 (deep)
        double t = Math.min(1.0, (depth - 1) / 18.0);
        double scale = 1.0 - t * 0.58;
        int wr = (int) Math.round(((waterTint >> 16) & 0xFF) * scale);
        int wg = (int) Math.round(((waterTint >> 8) & 0xFF) * scale);
        int wb = (int) Math.round((waterTint & 0xFF) * scale);

        if (depth <= 6) {
            double floorBlend = (7 - depth) * 0.04;
            int fr = (floorRgb >> 16) & 0xFF;
            int fg = (floorRgb >> 8) & 0xFF;
            int fb = floorRgb & 0xFF;
            wr = (int) Math.round(wr * (1.0 - floorBlend) + fr * floorBlend);
            wg = (int) Math.round(wg * (1.0 - floorBlend) + fg * floorBlend);
            wb = (int) Math.round(wb * (1.0 - floorBlend) + fb * floorBlend);
        }

        return (clampByte(wr) << 16) | (clampByte(wg) << 8) | clampByte(wb);
    }


    static final int COVERAGE_WINDOW_LIMIT = HttpPlatform.COVERAGE_WINDOW_LIMIT;
    private static final int COVERAGE_QUEUE_READ_LIMIT = 16_384;

    public JsonObject buildCoverageJson(String dim, int minRx, int maxRx, int minRz, int maxRz) {
        Map<String, Long> revisions = engine == null ? null : engine.revisions(dim);
        JsonArray rendered = new JsonArray();
        if (revisions != null) {
            for (int rz = minRz; rz <= maxRz; rz++) {
                for (int rx = minRx; rx <= maxRx; rx++) {
                    String key = rx + "," + rz;
                    if (revisions.containsKey(key)) rendered.add(key);
                }
            }
        }

        Set<String> queued = new HashSet<>();
        int inspected = 0;
        boolean queueTruncated = false;
        for (ChunkJob job : chunkQueue) {
            if (inspected++ == COVERAGE_QUEUE_READ_LIMIT) {
                queueTruncated = true;
                break;
            }
            if (!job.dimId().equals(dim)) continue;
            int rx = Math.floorDiv(job.cx(), CHUNKS_PER_REGION);
            int rz = Math.floorDiv(job.cz(), CHUNKS_PER_REGION);
            if (rx >= minRx && rx <= maxRx && rz >= minRz && rz <= maxRz) {
                queued.add(rx + "," + rz);
            }
        }

        JsonArray queuedTiles = new JsonArray();
        for (String key : queued) queuedTiles.add(key);
        JsonObject result = new JsonObject();
        result.add("rendered", rendered);
        result.add("queued", queuedTiles);
        result.addProperty("hasRenderedTiles", revisions != null && !revisions.isEmpty());
        result.addProperty("queueTruncated", queueTruncated);
        return result;
    }


    public JsonObject buildTileIndexJson() { return engine == null ? new JsonObject() : engine.buildTileIndexJson(); }
    public byte[] getTilePng(String dim, int rx, int rz) { return engine == null ? null : engine.getTilePng(dim, rx, rz); }
    public byte[] getTilePng(String dim, int rx, int rz, int scale) { return engine == null ? null : engine.getTilePng(dim, rx, rz, scale); }
    public byte[] getTilePng(String dim, String layer, int rx, int rz, int scale) {
        return engine == null ? null : engine.getTilePng(dim, layer, rx, rz, scale);
    }
    public byte[] getElevationTilePng(String dim, int rx, int rz) { return engine == null ? null : engine.getElevationTilePng(dim, rx, rz); }
    public byte[] getElevationTilePng(String dim, int rx, int rz, int scale) {
        return engine == null ? null : engine.getElevationTilePng(dim, rx, rz, scale);
    }
    public byte[] getBiomeTilePng(String dim, int rx, int rz) { return engine == null ? null : engine.getBiomeTilePng(dim, rx, rz); }
    public byte[] getBiomeTilePng(String dim, int rx, int rz, int scale) {
        return engine == null ? null : engine.getBiomeTilePng(dim, rx, rz, scale);
    }
    public byte[] getDerivedTilePng(String dim, String layer, int rx, int rz, int scale) {
        return engine == null ? null : engine.getDerivedTilePng(dim, layer, rx, rz, scale);
    }
    public InspectResult inspect(String dim, int x, int z) { return engine == null ? null : engine.inspect(dim, x, z); }
    @Override
    public boolean isRenderPaused() {
        return renderPause.paused();
    }

    @Override
    public AdaptiveRendering.Status adaptiveRenderingStatus(int maxChunksPerTick) {
        return adaptiveRendering.status(maxChunksPerTick);
    }

    @Override
    public void configureAdaptiveRendering(AdaptiveRendering.Mode mode) {
        adaptiveRendering.configure(mode);
    }

    public int getTotalTileCount() { return engine == null ? 0 : engine.getTotalTileCount(); }
    public static String sanitizeDimId(String dim) { return RegionTileEngine.sanitizeDimId(dim); }

    public int getQueuedChunkCount() {
        return chunkQueue.size() + inFlightLoads.size();
    }

    public int getRenderBatchTotal() {
        return renderBatchTotal.get();
    }

    public int getRenderBatchDone() {
        int total = renderBatchTotal.get();
        return Math.max(0, Math.min(total, renderBatchDone.get()));
    }

    public int getChunksRenderedTotal() {
        return chunksRenderedTotal.get();
    }

    private static short clampShort(int y) {
        if (y <= VOID_HEIGHT) return (short) (VOID_HEIGHT + 1);
        if (y > Short.MAX_VALUE) return Short.MAX_VALUE;
        return (short) y;
    }

}
