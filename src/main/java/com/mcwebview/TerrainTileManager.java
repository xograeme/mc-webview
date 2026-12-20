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

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.awt.image.DataBufferInt;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.lang.reflect.RecordComponent;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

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
    private static final int MAX_INSPECT_META_CACHE = 64;
    private static final int MAX_QUEUE_SIZE = 262_144;
    private static final long FLUSH_INTERVAL_MS = 5_000L;
    private static final short VOID_HEIGHT = Short.MIN_VALUE;
    // Top 2 bits of baseColors entries: bit 31 = opaque, bit 30 = skip hillshading (also naturally set on 0xFF disk PNG pixels)
    private static final int FLAG_OPAQUE = 1 << 31;
    private static final int FLAG_NO_SHADE = 1 << 30;
    private static final int META_MAGIC = 0x4D575631;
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
    private static final Pattern REGION_FILE_PATTERN = Pattern.compile("^r\\.(-?\\d+)\\.(-?\\d+)\\.png$");
    private static final Pattern CACHE_FILE_PATTERN = Pattern.compile("^[rem]\\.(-?\\d+)\\.(-?\\d+)\\.(png|dat)$");
    private static final Pattern MCA_FILE_PATTERN = Pattern.compile("^r\\.(-?\\d+)\\.(-?\\d+)\\.mca$");

    public record InspectResult(int x, int z, Integer y, String biome) {}
    public record RegionInspectMeta(short[] heights, short[] biomeGrid, String[] palette) {}

    private static final int[] ELEV_STOPS = {-64, 0, 64, 100, 160, 240, 360, 800, 1400, 2032};
    private static final int[] ELEV_COLORS = {
        0x0B1D51, 0x164E87, 0x1CA39B, 0x4DB857, 0xE6D84A,
        0xEE7B2D, 0xD63031, 0xB833C9, 0xE58CF0, 0xFFFFFF
    };

    private record ChunkJob(String dimId, int cx, int cz, boolean loadExistingFromDisk) {}
    private record InFlightChunk(ServerWorld world, int cx, int cz, CompletableFuture<OptionalChunk<Chunk>> future) {}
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

        RegionBuffer(
            RegionKey key,
            BufferedImage existing,
            BufferedImage existingElevation,
            RegionInspectMeta existingMeta,
            Function<String, Short> biomeInterner
        ) {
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
            if (existingMeta != null) {
                System.arraycopy(existingMeta.heights(), 0, this.heights, 0, this.heights.length);
                short[] localBiomes = existingMeta.biomeGrid();
                String[] localPalette = existingMeta.palette();
                for (int i = 0; i < this.biomeGrid.length; i++) {
                    short localIdx = localBiomes[i];
                    if (localIdx >= 0 && localIdx < localPalette.length) {
                        this.biomeGrid[i] = biomeInterner.apply(localPalette[localIdx]);
                    }
                }
            }
        }
    }

    private final ConcurrentLinkedQueue<ChunkJob> chunkQueue = new ConcurrentLinkedQueue<>();
    private final Set<String> queuedChunkKeys = ConcurrentHashMap.newKeySet();
    private final ConcurrentHashMap<String, ConcurrentHashMap<String, Long>> tileRevisions = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> folderToDimId = new ConcurrentHashMap<>();
    private final AtomicInteger chunksRenderedTotal = new AtomicInteger(0);
    private final AtomicInteger renderBatchTotal = new AtomicInteger(0);
    private final AtomicInteger renderBatchDone = new AtomicInteger(0);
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

    private final Map<RegionKey, RegionInspectMeta> inspectMetaCache = Collections.synchronizedMap(
        new LinkedHashMap<>(96, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<RegionKey, RegionInspectMeta> eldest) {
                return size() > MAX_INSPECT_META_CACHE;
            }
        }
    );

    private volatile Path tilesRootDir;
    private volatile boolean running = false;
    private ExecutorService worker;
    private int playerRefreshCounter = 0;
    private long lastFlushTime = 0L;
    private final BlockPos.Mutable mutablePos = new BlockPos.Mutable();
    private final List<InFlightChunk> inFlightLoads = Collections.synchronizedList(new ArrayList<>());
    final AdaptiveRendering adaptiveRendering = new AdaptiveRendering();
    final RenderPause renderPause = new RenderPause();
    private volatile boolean processingRenderWork;

    boolean isProcessingRenderWork() {
        return processingRenderWork && !renderPause.paused();
    }

    public synchronized void start(MinecraftServer server) {
        stop();
        this.tilesRootDir = server.getSavePath(WorldSavePath.ROOT).resolve("mcwebview-tiles");
        renderPause.load(tilesRootDir.resolve("render-paused"));
        this.tileRevisions.clear();
        this.folderToDimId.clear();
        this.pngCache.clear();
        this.elevationPngCache.clear();
        this.inspectMetaCache.clear();
        this.inspectRegions.clear();
        this.chunkQueue.clear();
        this.queuedChunkKeys.clear();
        this.inFlightLoads.clear();
        this.renderBatchTotal.set(0);
        this.renderBatchDone.set(0);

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
        this.inFlightLoads.clear();
        this.renderBatchTotal.set(0);
        this.renderBatchDone.set(0);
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
        if (!running || world == null) {
            return 0;
        }
        int clamped = Math.max(1, Math.min(128, radiusChunks));
        String dimId = world.getRegistryKey().getValue().toString();
        folderToDimId.putIfAbsent(sanitizeDimId(dimId), dimId);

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
        folderToDimId.putIfAbsent(sanitizeDimId(dimId), dimId);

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
        int count = chunkQueue.size() + inFlightLoads.size();
        chunkQueue.clear();
        queuedChunkKeys.clear();
        inFlightLoads.clear();
        renderBatchTotal.set(0);
        renderBatchDone.set(0);
        return count;
    }

    int pauseRendering() throws IOException {
        renderPause.set(true);
        return clearQueue();
    }

    /**
     * Deletes cached tile/elevation/meta files for one dimension and clears matching in-memory caches.
     */
    public int clearDimensionTiles(String dimId) {
        Path root = this.tilesRootDir;
        if (root == null || dimId == null || dimId.isBlank()) {
            return 0;
        }
        String trimmed = dimId.trim();
        if (".".equals(trimmed) || "..".equals(trimmed)) {
            return 0;
        }
        String safeDim = sanitizeDimId(trimmed);
        if (safeDim.isEmpty() || ".".equals(safeDim) || "..".equals(safeDim)) {
            return 0;
        }
        Path normRoot = root.toAbsolutePath().normalize();
        Path dimDir = normRoot.resolve(safeDim).normalize();
        if (!dimDir.startsWith(normRoot) || dimDir.equals(normRoot)) {
            return 0;
        }

        tileRevisions.remove(trimmed);
        synchronized (pngCache) {
            pngCache.keySet().removeIf(k -> k.dimId.equals(trimmed));
        }
        synchronized (elevationPngCache) {
            elevationPngCache.keySet().removeIf(k -> k.dimId.equals(trimmed));
        }
        synchronized (inspectMetaCache) {
            inspectMetaCache.keySet().removeIf(k -> k.dimId.equals(trimmed));
        }
        inspectRegions.keySet().removeIf(k -> k.dimId.equals(trimmed));

        java.util.concurrent.Callable<Integer> purgeTask = () -> {
            openRegions.entrySet().removeIf(entry -> {
                if (entry.getKey().dimId.equals(trimmed)) {
                    entry.getValue().dirty = false;
                    return true;
                }
                return false;
            });
            int deleted = 0;
            if (Files.isDirectory(dimDir)) {
                try (Stream<Path> files = Files.list(dimDir)) {
                    List<Path> toDelete = files
                        .filter(Files::isRegularFile)
                        .filter(p -> CACHE_FILE_PATTERN.matcher(p.getFileName().toString()).matches())
                        .toList();
                    for (Path file : toDelete) {
                        if (Files.deleteIfExists(file)) {
                            deleted++;
                        }
                    }
                } catch (IOException e) {
                    LOGGER.warn("Failed clearing cached tiles in {}", dimDir, e);
                }
            }
            return deleted;
        };

        ExecutorService exec = this.worker;
        if (exec != null && !exec.isShutdown()) {
            try {
                Future<Integer> fut = exec.submit(purgeTask);
                return fut.get(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                LOGGER.warn("Interrupted clearing cached tiles for {}", trimmed);
                return 0;
            } catch (ExecutionException | TimeoutException e) {
                LOGGER.warn("Timed out or failed clearing cached tiles for {}", trimmed, e);
                return 0;
            }
        }
        try {
            return purgeTask.call();
        } catch (Exception e) {
            LOGGER.warn("Failed clearing cached tiles for {}", trimmed, e);
            return 0;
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
                exec.submit(this::flushAllDirtyRegions);
            }
        }
    }

    private void submitSampledChunk(ServerWorld world, WorldChunk chunk, WebViewConfig config) {
        ChunkPixels pixels = sampleChunkOnMainThread(world, chunk, config, this.mutablePos);
        chunksRenderedTotal.incrementAndGet();
        ExecutorService exec = this.worker;
        if (exec != null && !exec.isShutdown()) {
            exec.submit(() -> applyChunkPixels(pixels));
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

    // Background Worker Methods
    private void applyChunkPixels(ChunkPixels chunk) {
        int rx = Math.floorDiv(chunk.cx, CHUNKS_PER_REGION);
        int rz = Math.floorDiv(chunk.cz, CHUNKS_PER_REGION);
        RegionKey rKey = new RegionKey(chunk.dimId, rx, rz);

        RegionBuffer region = openRegions.get(rKey);
        if (region == null) {
            BufferedImage existing = loadRegionImageFromDisk(rKey);
            BufferedImage existingElevation = loadElevationImageFromDisk(rKey);
            RegionInspectMeta existingMeta = loadInspectMetaFromDisk(rKey);
            region = new RegionBuffer(rKey, existing, existingElevation, existingMeta, this::internBiome);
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
                boolean inChunk = px < basePx + 16 && pz < basePz + 16;
                if ((raw & FLAG_OPAQUE) == 0) {
                    if (inChunk) {
                        region.imagePixels[idx] = 0;
                        region.elevationPixels[idx] = 0;
                    }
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
                } else if (inChunk) {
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
            Path elevFile = getElevationFilePath(region.key);
            Path metaFile = getMetaFilePath(region.key);
            if (file == null || elevFile == null || metaFile == null) {
                return;
            }
            Files.createDirectories(file.getParent());
            Path tmp = file.resolveSibling(file.getFileName() + ".tmp");
            Files.write(tmp, pngBytes);
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);

            pngCache.put(region.key, pngBytes);

            ByteArrayOutputStream elevBaos = new ByteArrayOutputStream(32 * 1024);
            ImageIO.write(region.elevationImage, "PNG", elevBaos);
            byte[] elevPngBytes = elevBaos.toByteArray();

            Path elevTmp = elevFile.resolveSibling(elevFile.getFileName() + ".tmp");
            Files.write(elevTmp, elevPngBytes);
            Files.move(elevTmp, elevFile, StandardCopyOption.REPLACE_EXISTING);

            elevationPngCache.put(region.key, elevPngBytes);

            List<String> localPalette = new ArrayList<>();
            Map<Short, Short> globalToLocal = new HashMap<>();
            short[] localBiomes = new short[region.biomeGrid.length];
            for (int i = 0; i < region.biomeGrid.length; i++) {
                short gIdx = region.biomeGrid[i];
                if (gIdx < 0 || gIdx >= biomePalette.size()) {
                    localBiomes[i] = -1;
                    continue;
                }
                Short lIdx = globalToLocal.get(gIdx);
                if (lIdx == null) {
                    lIdx = (short) localPalette.size();
                    localPalette.add(biomePalette.get(gIdx));
                    globalToLocal.put(gIdx, lIdx);
                }
                localBiomes[i] = lIdx;
            }
            writeInspectMeta(metaFile, region.heights, localBiomes, localPalette);
            inspectMetaCache.remove(region.key);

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
        if (file == null || !Files.exists(file)) {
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
        if (file == null || !Files.exists(file)) {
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


    static final int COVERAGE_WINDOW_LIMIT = 16;
    private static final int COVERAGE_QUEUE_READ_LIMIT = 16_384;

    JsonObject buildCoverageJson(String dim, int minRx, int maxRx, int minRz, int maxRz) {
        Map<String, Long> revisions = tileRevisions.get(dim);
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
        if (file == null || !Files.exists(file)) {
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
        if (file == null || !Files.exists(file)) {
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
        int px = Math.floorMod(worldX, TILE_SIZE);
        int pz = Math.floorMod(worldZ, TILE_SIZE);
        RegionKey key = new RegionKey(dimId, rx, rz);

        RegionBuffer region = inspectRegions.get(key);
        if (region != null) {
            short h = region.heights[pz * TILE_SIZE + px];
            Integer y = (h == VOID_HEIGHT) ? null : (int) h;
            short biomeIdx = region.biomeGrid[(pz >> 2) * 128 + (px >> 2)];
            String biome = (biomeIdx >= 0 && biomeIdx < biomePalette.size()) ? biomePalette.get(biomeIdx) : null;
            return new InspectResult(worldX, worldZ, y, biome);
        }

        if (tilesRootDir == null) {
            return new InspectResult(worldX, worldZ, null, null);
        }
        RegionInspectMeta meta = inspectMetaCache.get(key);
        if (meta == null) {
            meta = loadInspectMetaFromDisk(key);
            if (meta != null) {
                inspectMetaCache.put(key, meta);
            }
        }
        if (meta == null) {
            return new InspectResult(worldX, worldZ, null, null);
        }
        short h = meta.heights()[pz * TILE_SIZE + px];
        Integer y = (h == VOID_HEIGHT) ? null : (int) h;
        short biomeIdx = meta.biomeGrid()[(pz >> 2) * 128 + (px >> 2)];
        String biome = (biomeIdx >= 0 && biomeIdx < meta.palette().length) ? meta.palette()[biomeIdx] : null;
        return new InspectResult(worldX, worldZ, y, biome);
    }

    public static void writeInspectMeta(Path file, short[] heights, short[] biomeGrid, List<String> palette) throws IOException {
        if (heights.length != TILE_SIZE * TILE_SIZE || biomeGrid.length != 128 * 128) {
            throw new IllegalArgumentException("Invalid inspect meta array dimensions");
        }
        Path parent = file.getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Path tmp = file.resolveSibling(file.getFileName() + ".tmp");
        try (DataOutputStream out = new DataOutputStream(new GZIPOutputStream(Files.newOutputStream(tmp)))) {
            out.writeInt(META_MAGIC);
            out.writeInt(palette.size());
            for (String b : palette) {
                out.writeUTF(b);
            }
            for (short h : heights) {
                out.writeShort(h);
            }
            for (short b : biomeGrid) {
                out.writeShort(b);
            }
        }
        Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
    }

    public static RegionInspectMeta readInspectMeta(Path file) throws IOException {
        try (DataInputStream in = new DataInputStream(new GZIPInputStream(Files.newInputStream(file)))) {
            int magic = in.readInt();
            if (magic != META_MAGIC) {
                throw new IOException("Invalid inspect meta magic: 0x" + Integer.toHexString(magic));
            }
            int paletteSize = in.readInt();
            if (paletteSize < 0 || paletteSize > Short.MAX_VALUE) {
                throw new IOException("Invalid inspect meta palette size: " + paletteSize);
            }
            String[] palette = new String[paletteSize];
            for (int i = 0; i < paletteSize; i++) {
                palette[i] = in.readUTF();
            }
            short[] heights = new short[TILE_SIZE * TILE_SIZE];
            for (int i = 0; i < heights.length; i++) {
                heights[i] = in.readShort();
            }
            short[] biomeGrid = new short[128 * 128];
            for (int i = 0; i < biomeGrid.length; i++) {
                biomeGrid[i] = in.readShort();
            }
            return new RegionInspectMeta(heights, biomeGrid, palette);
        }
    }

    private RegionInspectMeta loadInspectMetaFromDisk(RegionKey key) {
        if (tilesRootDir == null) {
            return null;
        }
        Path file = getMetaFilePath(key);
        if (file == null || !Files.exists(file)) {
            return null;
        }
        try {
            return readInspectMeta(file);
        } catch (IOException e) {
            LOGGER.warn("Failed reading inspect metadata {}", file, e);
            return null;
        }
    }

    public int getTotalTileCount() {
        int total = 0;
        for (ConcurrentHashMap<String, Long> map : tileRevisions.values()) {
            total += map.size();
        }
        return total;
    }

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

    private Path getRegionFilePath(RegionKey key) {
        return resolveSafeTilePath(key.dimId, "r." + key.rx + "." + key.rz + ".png");
    }

    private Path getElevationFilePath(RegionKey key) {
        return resolveSafeTilePath(key.dimId, "e." + key.rx + "." + key.rz + ".png");
    }

    private Path getMetaFilePath(RegionKey key) {
        return resolveSafeTilePath(key.dimId, "m." + key.rx + "." + key.rz + ".dat");
    }

    private Path resolveSafeTilePath(String dimId, String fileName) {
        Path root = this.tilesRootDir;
        if (root == null || dimId == null || dimId.isBlank()) {
            return null;
        }
        String trimmed = dimId.trim();
        if (".".equals(trimmed) || "..".equals(trimmed)) {
            return null;
        }
        String safeDim = sanitizeDimId(trimmed);
        if (safeDim.isEmpty() || ".".equals(safeDim) || "..".equals(safeDim)) {
            return null;
        }
        Path normRoot = root.toAbsolutePath().normalize();
        Path resolved = normRoot.resolve(safeDim).resolve(fileName).normalize();
        return resolved.startsWith(normRoot) ? resolved : null;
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
        if (dimId == null || dimId.isBlank()) {
            return "_";
        }
        String sanitized = dimId.replace(':', '_').replaceAll("[^a-zA-Z0-9._-]", "_");
        if (".".equals(sanitized) || "..".equals(sanitized) || sanitized.contains("..")) {
            sanitized = sanitized.replace('.', '_');
        }
        return sanitized;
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
