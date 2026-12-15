package com.mcwebview;

import com.google.gson.JsonObject;
import net.minecraft.block.BlockState;
import net.minecraft.block.MapColor;
import net.minecraft.registry.RegistryKey;
import net.minecraft.registry.RegistryKeys;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.Identifier;
import net.minecraft.util.WorldSavePath;
import net.minecraft.util.math.BlockPos;
import net.minecraft.world.Heightmap;
import net.minecraft.world.World;
import net.minecraft.world.chunk.Chunk;
import net.minecraft.world.chunk.ChunkStatus;
import net.minecraft.world.chunk.WorldChunk;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.awt.image.DataBufferInt;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * C2ME-safe, dynamic-height terrain tile renderer.
 *
 * Design guarantees:
 * - WorldChunk reads happen ONLY on the Minecraft server thread with a strict per-tick chunk & time budget.
 * - Never hardcodes world height (reads world.getBottomY() / getTopYInclusive() / logicalHeight()),
 *   supporting 2032 World Height, Tectonic, Terralith, Amplified Nether, Incendium, Nullscape, and Stellarity.
 * - Region stitching, topographic hillshading, PNG encoding, and disk persistence run on a single daemon thread.
 */
public final class TerrainTileManager {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);

    public static final int CHUNKS_PER_REGION = 32;
    public static final int TILE_SIZE = CHUNKS_PER_REGION * 16; // 512x512 px = 512x512 blocks
    private static final long MAX_TICK_BUDGET_NANOS = 2_000_000L; // 2ms max per server tick
    private static final int MAX_OPEN_REGIONS = 48;
    private static final int MAX_PNG_CACHE = 96;
    private static final int MAX_QUEUE_SIZE = 32_768;
    private static final long FLUSH_INTERVAL_MS = 5_000L;
    private static final short VOID_HEIGHT = Short.MIN_VALUE;
    private static final int FLAG_NO_SHADE = 1 << 30;
    private static final Pattern REGION_FILE_PATTERN = Pattern.compile("^r\\.(-?\\d+)\\.(-?\\d+)\\.png$");

    public record InspectResult(int x, int z, Integer y, String biome) {}

    private static final int[] ELEV_STOPS = {-64, 0, 64, 100, 160, 240, 360, 800, 1400, 2032};
    private static final int[] ELEV_COLORS = {
        0x0B1D51, 0x164E87, 0x1CA39B, 0x4DB857, 0xE6D84A,
        0xEE7B2D, 0xD63031, 0xB833C9, 0xE58CF0, 0xFFFFFF
    };

    private record ChunkJob(String dimId, int cx, int cz, boolean loadExistingFromDisk) {}
    private record RegionKey(String dimId, int rx, int rz) {}
    private record ChunkPixels(String dimId, int cx, int cz, int[] colors, short[] heights, short[] biomes) {}

    private static final class RegionBuffer {
        final RegionKey key;
        final int[] baseColors = new int[TILE_SIZE * TILE_SIZE];
        final short[] heights = new short[TILE_SIZE * TILE_SIZE];
        final short[] biomeGrid = new short[128 * 128];
        final BufferedImage image;
        final int[] imagePixels;
        final BufferedImage elevationImage;
        final int[] elevationPixels;
        boolean dirty = false;

        RegionBuffer(RegionKey key, BufferedImage existing, BufferedImage existingElevation) {
            this.key = key;
            this.image = new BufferedImage(TILE_SIZE, TILE_SIZE, BufferedImage.TYPE_INT_ARGB);
            this.imagePixels = ((DataBufferInt) this.image.getRaster().getDataBuffer()).getData();
            this.elevationImage = new BufferedImage(TILE_SIZE, TILE_SIZE, BufferedImage.TYPE_INT_ARGB);
            this.elevationPixels = ((DataBufferInt) this.elevationImage.getRaster().getDataBuffer()).getData();
            java.util.Arrays.fill(heights, VOID_HEIGHT);
            java.util.Arrays.fill(biomeGrid, (short) -1);
            if (existing != null && existing.getWidth() == TILE_SIZE && existing.getHeight() == TILE_SIZE) {
                existing.getRGB(0, 0, TILE_SIZE, TILE_SIZE, this.imagePixels, 0, TILE_SIZE);
                System.arraycopy(this.imagePixels, 0, baseColors, 0, baseColors.length);
            }
            if (existingElevation != null && existingElevation.getWidth() == TILE_SIZE && existingElevation.getHeight() == TILE_SIZE) {
                existingElevation.getRGB(0, 0, TILE_SIZE, TILE_SIZE, this.elevationPixels, 0, TILE_SIZE);
            }
        }
    }

    private final ConcurrentLinkedQueue<ChunkJob> chunkQueue = new ConcurrentLinkedQueue<>();
    private final Set<String> queuedChunkKeys = ConcurrentHashMap.newKeySet();
    private final ConcurrentHashMap<String, ConcurrentHashMap<String, Long>> tileRevisions = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> folderToDimId = new ConcurrentHashMap<>();
    private final AtomicInteger chunksRenderedTotal = new AtomicInteger(0);
    private final List<String> biomePalette = new CopyOnWriteArrayList<>();
    private final ConcurrentHashMap<String, Short> biomeToIdx = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<RegionKey, RegionBuffer> inspectRegions = new ConcurrentHashMap<>();

    // Worker-owned LRU of active editable regions
    private final Map<RegionKey, RegionBuffer> openRegions = new LinkedHashMap<>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<RegionKey, RegionBuffer> eldest) {
            if (size() > MAX_OPEN_REGIONS) {
                RegionBuffer buf = eldest.getValue();
                if (buf.dirty) {
                    flushRegionToDisk(buf);
                }
                inspectRegions.remove(eldest.getKey());
                return true;
            }
            return false;
        }
    };

    // Thread-safe LRU cache of encoded PNG bytes for fast HTTP responses
    private final Map<RegionKey, byte[]> pngCache = Collections.synchronizedMap(
        new LinkedHashMap<>(128, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<RegionKey, byte[]> eldest) {
                return size() > MAX_PNG_CACHE;
            }
        }
    );

    private final Map<RegionKey, byte[]> elevationPngCache = Collections.synchronizedMap(
        new LinkedHashMap<>(128, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<RegionKey, byte[]> eldest) {
                return size() > MAX_PNG_CACHE;
            }
        }
    );

    private volatile Path tilesRootDir;
    private volatile boolean running = false;
    private ExecutorService worker;
    private int playerRefreshCounter = 0;
    private long lastFlushTime = 0L;
    private final BlockPos.Mutable mutablePos = new BlockPos.Mutable();

    public synchronized void start(MinecraftServer server) {
        stop();
        this.tilesRootDir = server.getSavePath(WorldSavePath.ROOT).resolve("mcwebview-tiles");
        this.tileRevisions.clear();
        this.folderToDimId.clear();
        this.pngCache.clear();
        this.elevationPngCache.clear();
        this.inspectRegions.clear();
        this.chunkQueue.clear();
        this.queuedChunkKeys.clear();

        for (ServerWorld world : server.getWorlds()) {
            String dimId = world.getRegistryKey().getValue().toString();
            folderToDimId.put(sanitizeDimId(dimId), dimId);
        }

        try {
            Files.createDirectories(tilesRootDir);
            scanExistingTiles();
        } catch (IOException e) {
            LOGGER.error("Failed to initialize terrain tiles directory {}", tilesRootDir, e);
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
        this.chunkQueue.clear();
        this.queuedChunkKeys.clear();
        if (worker != null) {
            worker.submit(() -> {
                flushAllDirtyRegions();
                openRegions.clear();
                inspectRegions.clear();
            });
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
        folderToDimId.putIfAbsent(sanitizeDimId(dimId), dimId);
        enqueueChunk(dimId, chunk.getPos().x, chunk.getPos().z, false);
    }

    public int enqueueRadiusScan(ServerWorld world, int centerChunkX, int centerChunkZ, int radiusChunks) {
        if (!running) {
            return 0;
        }
        int clamped = Math.max(1, Math.min(128, radiusChunks));
        String dimId = world.getRegistryKey().getValue().toString();
        folderToDimId.putIfAbsent(sanitizeDimId(dimId), dimId);

        int added = 0;
        // Spiral outward from center so nearby terrain renders first
        for (int r = 0; r <= clamped; r++) {
            if (r == 0) {
                if (enqueueChunk(dimId, centerChunkX, centerChunkZ, true)) added++;
                continue;
            }
            for (int dx = -r; dx <= r; dx++) {
                if (enqueueChunk(dimId, centerChunkX + dx, centerChunkZ - r, true)) added++;
                if (enqueueChunk(dimId, centerChunkX + dx, centerChunkZ + r, true)) added++;
            }
            for (int dz = -r + 1; dz <= r - 1; dz++) {
                if (enqueueChunk(dimId, centerChunkX - r, centerChunkZ + dz, true)) added++;
                if (enqueueChunk(dimId, centerChunkX + r, centerChunkZ + dz, true)) added++;
            }
        }
        return added;
    }

    public int clearQueue() {
        int count = chunkQueue.size();
        chunkQueue.clear();
        queuedChunkKeys.clear();
        return count;
    }

    private boolean enqueueChunk(String dimId, int cx, int cz, boolean loadExistingFromDisk) {
        if (queuedChunkKeys.size() >= MAX_QUEUE_SIZE) {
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
            return;
        }

        // Periodically refresh small 2-chunk area around online players so builds appear live
        playerRefreshCounter++;
        if (playerRefreshCounter >= config.playerAreaRefreshTicks) {
            playerRefreshCounter = 0;
            for (ServerPlayerEntity player : server.getPlayerManager().getPlayerList()) {
                ServerWorld world = player.getEntityWorld();
                String dimId = world.getRegistryKey().getValue().toString();
                folderToDimId.putIfAbsent(sanitizeDimId(dimId), dimId);
                int pcx = player.getChunkPos().x;
                int pcz = player.getChunkPos().z;
                for (int dx = -2; dx <= 2; dx++) {
                    for (int dz = -2; dz <= 2; dz++) {
                        enqueueChunk(dimId, pcx + dx, pcz + dz, false);
                    }
                }
            }
        }

        if (!chunkQueue.isEmpty()) {
            long startNanos = System.nanoTime();
            int processed = 0;

            while (processed < config.maxChunksPerTick && (System.nanoTime() - startNanos) < MAX_TICK_BUDGET_NANOS) {
                ChunkJob job = chunkQueue.poll();
                if (job == null) {
                    break;
                }
                queuedChunkKeys.remove(job.dimId + "|" + job.cx + "|" + job.cz);

                ServerWorld world = findWorld(server, job.dimId);
                if (world == null) {
                    continue;
                }

                WorldChunk chunk = null;
                if (world.getChunkManager().isChunkLoaded(job.cx, job.cz)) {
                    chunk = world.getChunkManager().getWorldChunk(job.cx, job.cz, false);
                } else if (job.loadExistingFromDisk) {
                    // create = false: only loads ALREADY-GENERATED chunks (e.g. from Chunky), never generates new terrain
                    Chunk loaded = world.getChunk(job.cx, job.cz, ChunkStatus.FULL, false);
                    if (loaded instanceof WorldChunk wc) {
                        chunk = wc;
                    }
                }

                if (chunk == null) {
                    continue;
                }

                ChunkPixels pixels = sampleChunkOnMainThread(world, chunk, config, this.mutablePos);
                processed++;
                chunksRenderedTotal.incrementAndGet();

                ExecutorService exec = this.worker;
                if (exec != null && !exec.isShutdown()) {
                    exec.submit(() -> applyChunkPixels(pixels));
                }
            }
        }

        long now = System.currentTimeMillis();
        if (now - lastFlushTime >= FLUSH_INTERVAL_MS) {
            lastFlushTime = now;
            ExecutorService exec = this.worker;
            if (exec != null && !exec.isShutdown()) {
                exec.submit(this::flushAllDirtyRegions);
            }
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
                biomes[(bz << 2) | bx] = internBiome(biomeId);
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
                    colors[idx] = 0xFF000000 | FLAG_NO_SHADE | waterColor;
                    heights[idx] = clampShort(y);
                    return;
                }
                if (state.getFluidState().isIn(FluidTags.LAVA)) {
                    colors[idx] = 0xFF000000 | FLAG_NO_SHADE | 0xE85D1A;
                    heights[idx] = clampShort(y);
                    return;
                }
                MapColor mapColor = state.getMapColor(world, pos);
                if (mapColor != MapColor.CLEAR) {
                    colors[idx] = 0xFF000000 | (mapColor.color & 0xFFFFFF);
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
                        colors[idx] = 0xFF000000 | FLAG_NO_SHADE | 0xE85D1A;
                        heights[idx] = clampShort(y);
                        return;
                    }
                }
            } else {
                if (isLava) {
                    colors[idx] = 0xFF000000 | FLAG_NO_SHADE | 0xE85D1A;
                    heights[idx] = clampShort(y);
                    return;
                }
                if (isWater) {
                    colors[idx] = 0xFF000000 | FLAG_NO_SHADE | 0x2F78B5;
                    heights[idx] = clampShort(y);
                    return;
                }
                if (!isOpen) {
                    MapColor mapColor = state.getMapColor(world, pos);
                    if (mapColor != MapColor.CLEAR) {
                        colors[idx] = 0xFF000000 | (mapColor.color & 0xFFFFFF);
                        heights[idx] = clampShort(y);
                        return;
                    }
                }
            }
            y--;
        }

        // Solid rock column from roof to bedrock -> subdued wall tone so caverns & lava pop
        colors[idx] = 0xFF000000 | FLAG_NO_SHADE | 0x2A1415;
        heights[idx] = clampShort(startY);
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

        // Smooth bathymetric gradient: shallow turquoise -> mid blue -> deep ocean navy
        double t = Math.min(1.0, (depth - 1) / 18.0);
        int wr = (int) Math.round(58 * (1.0 - t) + 22 * t);
        int wg = (int) Math.round(142 * (1.0 - t) + 56 * t);
        int wb = (int) Math.round(196 * (1.0 - t) + 114 * t);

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

    // Background Worker Methods
    private void applyChunkPixels(ChunkPixels chunk) {
        int rx = Math.floorDiv(chunk.cx, CHUNKS_PER_REGION);
        int rz = Math.floorDiv(chunk.cz, CHUNKS_PER_REGION);
        RegionKey rKey = new RegionKey(chunk.dimId, rx, rz);

        RegionBuffer region = openRegions.get(rKey);
        if (region == null) {
            BufferedImage existing = loadRegionImageFromDisk(rKey);
            BufferedImage existingElevation = loadElevationImageFromDisk(rKey);
            region = new RegionBuffer(rKey, existing, existingElevation);
            openRegions.put(rKey, region);
            inspectRegions.put(rKey, region);
        }

        int basePx = Math.floorMod(chunk.cx, CHUNKS_PER_REGION) * 16;
        int basePz = Math.floorMod(chunk.cz, CHUNKS_PER_REGION) * 16;

        for (int lz = 0; lz < 16; lz++) {
            int pz = basePz + lz;
            int rowOffset = pz * TILE_SIZE;
            int chunkRow = lz << 4;
            for (int lx = 0; lx < 16; lx++) {
                int px = basePx + lx;
                region.baseColors[rowOffset + px] = chunk.colors[chunkRow | lx];
                region.heights[rowOffset + px] = chunk.heights[chunkRow | lx];
            }
        }

        int baseBx = basePx >> 2;
        int baseBz = basePz >> 2;
        for (int bz = 0; bz < 4; bz++) {
            int rowOffset = (baseBz + bz) * 128;
            int chunkRow = bz << 2;
            for (int bx = 0; bx < 4; bx++) {
                region.biomeGrid[rowOffset + baseBx + bx] = chunk.biomes[chunkRow | bx];
            }
        }

        // Shade updated chunk + 1px south/east border inside the tile for seamless hillshading & contours
        int maxPx = Math.min(TILE_SIZE - 1, basePx + 16);
        int maxPz = Math.min(TILE_SIZE - 1, basePz + 16);
        for (int pz = basePz; pz <= maxPz; pz++) {
            int rowOffset = pz * TILE_SIZE;
            for (int px = basePx; px <= maxPx; px++) {
                int idx = rowOffset + px;
                int raw = region.baseColors[idx];
                if ((raw & 0xFF000000) == 0) {
                    region.imagePixels[idx] = 0;
                    region.elevationPixels[idx] = 0;
                    continue;
                }

                int rgb = raw & 0x00FFFFFF;
                short h = region.heights[idx];
                if (h != VOID_HEIGHT) {
                    short northH = (pz > 0 && region.heights[idx - TILE_SIZE] != VOID_HEIGHT)
                        ? region.heights[idx - TILE_SIZE]
                        : h;
                    short westH = (px > 0 && region.heights[idx - 1] != VOID_HEIGHT)
                        ? region.heights[idx - 1]
                        : h;
                    if ((raw & FLAG_NO_SHADE) == 0) {
                        double slope = (h - northH) * 0.65 + (h - westH) * 0.35;
                        double shade = 1.0 + Math.tanh(slope * 0.14) * 0.28;
                        rgb = applyShade(rgb, shade);
                    }
                    int elevRgb = computeElevationColor(h);
                    int band = Math.floorDiv(h, 32);
                    if (band != Math.floorDiv(northH, 32) || band != Math.floorDiv(westH, 32)) {
                        elevRgb = applyShade(elevRgb, 0.55);
                    }
                    region.elevationPixels[idx] = 0xFF000000 | elevRgb;
                } else {
                    region.elevationPixels[idx] = 0;
                }

                region.imagePixels[idx] = 0xFF000000 | rgb;
            }
        }

        region.dirty = true;
    }

    private void flushAllDirtyRegions() {
        for (RegionBuffer region : openRegions.values()) {
            if (region.dirty) {
                flushRegionToDisk(region);
            }
        }
    }

    private void flushRegionToDisk(RegionBuffer region) {
        region.dirty = false;
        try {
            ByteArrayOutputStream baos = new ByteArrayOutputStream(32 * 1024);
            ImageIO.write(region.image, "PNG", baos);
            byte[] pngBytes = baos.toByteArray();

            Path file = getRegionFilePath(region.key);
            Files.createDirectories(file.getParent());
            Path tmp = file.resolveSibling(file.getFileName() + ".tmp");
            Files.write(tmp, pngBytes);
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);

            pngCache.put(region.key, pngBytes);

            ByteArrayOutputStream elevBaos = new ByteArrayOutputStream(32 * 1024);
            ImageIO.write(region.elevationImage, "PNG", elevBaos);
            byte[] elevPngBytes = elevBaos.toByteArray();

            Path elevFile = getElevationFilePath(region.key);
            Path elevTmp = elevFile.resolveSibling(elevFile.getFileName() + ".tmp");
            Files.write(elevTmp, elevPngBytes);
            Files.move(elevTmp, elevFile, StandardCopyOption.REPLACE_EXISTING);

            elevationPngCache.put(region.key, elevPngBytes);

            long rev = System.currentTimeMillis();
            tileRevisions
                .computeIfAbsent(region.key.dimId, k -> new ConcurrentHashMap<>())
                .put(region.key.rx + "," + region.key.rz, rev);
        } catch (IOException e) {
            LOGGER.error("Failed to save terrain tile {}", region.key, e);
        }
    }

    private BufferedImage loadRegionImageFromDisk(RegionKey key) {
        byte[] cached = pngCache.get(key);
        if (cached != null) {
            try {
                return ImageIO.read(new ByteArrayInputStream(cached));
            } catch (IOException ignored) {
                // fall through to disk
            }
        }
        Path file = getRegionFilePath(key);
        if (!Files.exists(file)) {
            return null;
        }
        try {
            return ImageIO.read(file.toFile());
        } catch (IOException e) {
            LOGGER.warn("Could not read existing tile {}, regenerating", file, e);
            return null;
        }
    }

    private BufferedImage loadElevationImageFromDisk(RegionKey key) {
        byte[] cached = elevationPngCache.get(key);
        if (cached != null) {
            try {
                return ImageIO.read(new ByteArrayInputStream(cached));
            } catch (IOException ignored) {
                // fall through to disk
            }
        }
        Path file = getElevationFilePath(key);
        if (!Files.exists(file)) {
            return null;
        }
        try {
            return ImageIO.read(file.toFile());
        } catch (IOException e) {
            LOGGER.warn("Could not read existing elevation tile {}, regenerating", file, e);
            return null;
        }
    }

    private void scanExistingTiles() throws IOException {
        if (tilesRootDir == null || !Files.exists(tilesRootDir)) {
            return;
        }
        try (Stream<Path> dimDirs = Files.list(tilesRootDir)) {
            dimDirs.filter(Files::isDirectory).forEach(dimDir -> {
                String folderName = dimDir.getFileName().toString();
                String dimId = folderToDimId.getOrDefault(folderName, unsanitizeDimId(folderName));
                ConcurrentHashMap<String, Long> map = tileRevisions.computeIfAbsent(dimId, k -> new ConcurrentHashMap<>());
                try (Stream<Path> files = Files.list(dimDir)) {
                    files.filter(Files::isRegularFile).forEach(file -> {
                        Matcher m = REGION_FILE_PATTERN.matcher(file.getFileName().toString());
                        if (m.matches()) {
                            String key = m.group(1) + "," + m.group(2);
                            try {
                                map.put(key, Files.getLastModifiedTime(file).toMillis());
                            } catch (IOException e) {
                                map.put(key, System.currentTimeMillis());
                            }
                        }
                    });
                } catch (IOException e) {
                    LOGGER.warn("Failed scanning tile directory {}", dimDir, e);
                }
            });
        }
    }

    // HTTP & Status API Accessors
    public JsonObject buildTileIndexJson() {
        JsonObject root = new JsonObject();
        for (Map.Entry<String, ConcurrentHashMap<String, Long>> entry : tileRevisions.entrySet()) {
            JsonObject dimObj = new JsonObject();
            for (Map.Entry<String, Long> tile : entry.getValue().entrySet()) {
                dimObj.addProperty(tile.getKey(), tile.getValue());
            }
            root.add(entry.getKey(), dimObj);
        }
        return root;
    }

    public byte[] getTilePng(String dimId, int rx, int rz) {
        if (tilesRootDir == null) {
            return null;
        }
        RegionKey key = new RegionKey(dimId, rx, rz);
        byte[] cached = pngCache.get(key);
        if (cached != null) {
            return cached;
        }
        Path file = getRegionFilePath(key);
        if (!Files.exists(file)) {
            return null;
        }
        try {
            byte[] bytes = Files.readAllBytes(file);
            pngCache.put(key, bytes);
            return bytes;
        } catch (IOException e) {
            LOGGER.warn("Failed reading terrain tile {}", file, e);
            return null;
        }
    }

    public byte[] getElevationTilePng(String dimId, int rx, int rz) {
        if (tilesRootDir == null) {
            return null;
        }
        RegionKey key = new RegionKey(dimId, rx, rz);
        byte[] cached = elevationPngCache.get(key);
        if (cached != null) {
            return cached;
        }
        Path file = getElevationFilePath(key);
        if (!Files.exists(file)) {
            return null;
        }
        try {
            byte[] bytes = Files.readAllBytes(file);
            elevationPngCache.put(key, bytes);
            return bytes;
        } catch (IOException e) {
            LOGGER.warn("Failed reading elevation tile {}", file, e);
            return null;
        }
    }

    public InspectResult inspect(String dimId, int worldX, int worldZ) {
        if (dimId == null) {
            return new InspectResult(worldX, worldZ, null, null);
        }
        int rx = Math.floorDiv(worldX, TILE_SIZE);
        int rz = Math.floorDiv(worldZ, TILE_SIZE);
        RegionBuffer region = inspectRegions.get(new RegionKey(dimId, rx, rz));
        if (region == null) {
            return new InspectResult(worldX, worldZ, null, null);
        }
        int px = Math.floorMod(worldX, TILE_SIZE);
        int pz = Math.floorMod(worldZ, TILE_SIZE);
        short h = region.heights[pz * TILE_SIZE + px];
        Integer y = (h == VOID_HEIGHT) ? null : (int) h;
        short biomeIdx = region.biomeGrid[(pz >> 2) * 128 + (px >> 2)];
        String biome = (biomeIdx >= 0 && biomeIdx < biomePalette.size()) ? biomePalette.get(biomeIdx) : null;
        return new InspectResult(worldX, worldZ, y, biome);
    }

    public int getTotalTileCount() {
        int total = 0;
        for (ConcurrentHashMap<String, Long> map : tileRevisions.values()) {
            total += map.size();
        }
        return total;
    }

    public int getQueuedChunkCount() {
        return chunkQueue.size();
    }

    public int getChunksRenderedTotal() {
        return chunksRenderedTotal.get();
    }

    private Path getRegionFilePath(RegionKey key) {
        return tilesRootDir
            .resolve(sanitizeDimId(key.dimId))
            .resolve("r." + key.rx + "." + key.rz + ".png");
    }

    private Path getElevationFilePath(RegionKey key) {
        return tilesRootDir
            .resolve(sanitizeDimId(key.dimId))
            .resolve("e." + key.rx + "." + key.rz + ".png");
    }

    private short internBiome(String biomeId) {
        Short existing = biomeToIdx.get(biomeId);
        if (existing != null) {
            return existing;
        }
        synchronized (biomePalette) {
            existing = biomeToIdx.get(biomeId);
            if (existing != null) {
                return existing;
            }
            if (biomePalette.size() >= Short.MAX_VALUE) {
                return -1;
            }
            short idx = (short) biomePalette.size();
            biomePalette.add(biomeId);
            biomeToIdx.put(biomeId, idx);
            return idx;
        }
    }

    private static int computeElevationColor(int y) {
        if (y <= ELEV_STOPS[0]) {
            return ELEV_COLORS[0];
        }
        int last = ELEV_STOPS.length - 1;
        if (y >= ELEV_STOPS[last]) {
            return ELEV_COLORS[last];
        }
        for (int i = 0; i < last; i++) {
            int y0 = ELEV_STOPS[i];
            int y1 = ELEV_STOPS[i + 1];
            if (y <= y1) {
                double t = (double) (y - y0) / (double) (y1 - y0);
                int c0 = ELEV_COLORS[i];
                int c1 = ELEV_COLORS[i + 1];
                int r = (int) Math.round(((c0 >> 16) & 0xFF) * (1.0 - t) + ((c1 >> 16) & 0xFF) * t);
                int g = (int) Math.round(((c0 >> 8) & 0xFF) * (1.0 - t) + ((c1 >> 8) & 0xFF) * t);
                int b = (int) Math.round((c0 & 0xFF) * (1.0 - t) + (c1 & 0xFF) * t);
                return (clampByte(r) << 16) | (clampByte(g) << 8) | clampByte(b);
            }
        }
        return ELEV_COLORS[last];
    }

    public static String sanitizeDimId(String dimId) {
        return dimId.replace(':', '_').replaceAll("[^a-zA-Z0-9._-]", "_");
    }

    private static String unsanitizeDimId(String folder) {
        int idx = folder.indexOf('_');
        if (idx > 0) {
            return folder.substring(0, idx) + ":" + folder.substring(idx + 1);
        }
        return folder;
    }

    private static short clampShort(int y) {
        if (y <= VOID_HEIGHT) return (short) (VOID_HEIGHT + 1);
        if (y > Short.MAX_VALUE) return Short.MAX_VALUE;
        return (short) y;
    }

    private static int applyShade(int rgb, double shade) {
        int r = clampByte((int) Math.round(((rgb >> 16) & 0xFF) * shade));
        int g = clampByte((int) Math.round(((rgb >> 8) & 0xFF) * shade));
        int b = clampByte((int) Math.round((rgb & 0xFF) * shade));
        return (r << 16) | (g << 8) | b;
    }

    private static int clampByte(int v) {
        return Math.max(0, Math.min(255, v));
    }
}
