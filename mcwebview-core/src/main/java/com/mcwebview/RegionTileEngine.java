package com.mcwebview;

import com.google.gson.JsonObject;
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
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Semaphore;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/** Single-writer region store with concurrent HTTP readers. No game objects cross this boundary. */
final class RegionTileEngine implements AutoCloseable {
    private static final Logger LOGGER = LoggerFactory.getLogger(RegionTileEngine.class);

    public static final int CHUNKS_PER_REGION = 32;
    public static final int TILE_SIZE = CHUNKS_PER_REGION * 16; // 512x512 px = 512x512 blocks
    private static final int MAX_INSPECT_META_CACHE = 64;
    private static final int MAX_OPEN_REGIONS = 48;
    private static final int MAX_PNG_CACHE = 96;
    private static final int MAX_DERIVED_CACHE_ENTRIES = 128;
    private static final long MAX_DERIVED_CACHE_BYTES = 32L * 1024L * 1024L;
    private static final int MAX_CONCURRENT_DERIVED_BUILDS = 2;
    static final String LAYER_TERRAIN = "terrain";
    static final String LAYER_ELEVATION = "elevation";
    static final String LAYER_BIOME = "biome";
    static final short VOID_HEIGHT = Short.MIN_VALUE;
    // Top 2 bits of baseColors entries: bit 31 = opaque, bit 30 = skip hillshading (also naturally set on 0xFF disk PNG pixels)
    static final int FLAG_OPAQUE = 1 << 31;
    static final int FLAG_NO_SHADE = 1 << 30;
    private static final int META_MAGIC = 0x4D575631;
    private static final Pattern REGION_FILE_PATTERN = Pattern.compile("^r\\.(-?\\d+)\\.(-?\\d+)\\.png$");
    private static final Pattern CACHE_FILE_PATTERN = Pattern.compile("^[rem]\\.(-?\\d+)\\.(-?\\d+)\\.(png|dat)$");
    public record InspectResult(int x, int z, Integer y, String biome) {}
    public record RegionInspectMeta(short[] heights, short[] biomeGrid, String[] palette) {}

    private static final int[] ELEV_STOPS = {-64, 0, 64, 100, 160, 240, 360, 800, 1400, 2032};
    private static final int[] ELEV_COLORS = {
        0x0B1D51, 0x164E87, 0x1CA39B, 0x4DB857, 0xE6D84A,
        0xEE7B2D, 0xD63031, 0xB833C9, 0xE58CF0, 0xFFFFFF
    };

    private record RegionKey(String dimId, int rx, int rz) {}
    private record DerivedKey(String dimId, String layer, int scale, int rx, int rz) {}
    private record BiomeMeta(short[] grid, String[] palette) {}
    record ChunkPixels(String dimId, int cx, int cz, int[] colors, short[] heights, short[] biomes) {}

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

    private final ConcurrentHashMap<String, ConcurrentHashMap<String, Long>> tileRevisions = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, String> folderToDimId = new ConcurrentHashMap<>();
    private final List<String> biomePalette = new CopyOnWriteArrayList<>();
    private final ConcurrentHashMap<String, Short> biomeToIdx = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<RegionKey, RegionBuffer> inspectRegions = new ConcurrentHashMap<>();

    // Worker-owned LRU of active editable regions
    private final int openRegionLimit;
    private final Map<RegionKey, RegionBuffer> openRegions = new LinkedHashMap<>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<RegionKey, RegionBuffer> eldest) {
            if (size() > openRegionLimit) {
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

    // All in-memory caches and dimension mutation versions share one lock so
    // cache updates and invalidations stay ordered with respect to flush/reset.
    private final Object cacheLock = new Object();
    private final Map<RegionKey, byte[]> pngCache = new LinkedHashMap<>(128, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<RegionKey, byte[]> eldest) {
            return size() > MAX_PNG_CACHE;
        }
    };
    private final Map<RegionKey, byte[]> elevationPngCache = new LinkedHashMap<>(128, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<RegionKey, byte[]> eldest) {
            return size() > MAX_PNG_CACHE;
        }
    };
    private final Map<RegionKey, RegionInspectMeta> inspectMetaCache = new LinkedHashMap<>(96, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<RegionKey, RegionInspectMeta> eldest) {
            return size() > MAX_INSPECT_META_CACHE;
        }
    };
    private final Map<DerivedKey, byte[]> derivedCache = new LinkedHashMap<>(128, 0.75f, true);
    private long derivedCacheBytes = 0L;
    private final AtomicLong cacheGeneration = new AtomicLong();
    private final Semaphore derivedBuildPermits = new Semaphore(MAX_CONCURRENT_DERIVED_BUILDS);

    private final Path tilesRootDir;

    RegionTileEngine(Path root) throws IOException {
        this(root, List.of());
    }

    RegionTileEngine(Path root, List<String> dimensions) throws IOException {
        this(root, dimensions, MAX_OPEN_REGIONS);
    }

    RegionTileEngine(Path root, List<String> dimensions, int openRegionLimit) throws IOException {
        if (openRegionLimit < 1) throw new IllegalArgumentException("At least one open region is required");
        this.openRegionLimit = openRegionLimit;
        tilesRootDir = root;
        for (String dim : dimensions) registerDimension(dim);
        if (root != null) {
            Files.createDirectories(root);
            scanExistingTiles();
        }
    }

    void registerDimension(String dim) {
        folderToDimId.putIfAbsent(sanitizeDimId(dim), dim);
    }

    int openRegionCount() { return openRegions.size(); }

    Map<String, Long> revisions(String dim) { return tileRevisions.get(dim); }

    @Override
    public void close() {
        flushAllDirtyRegions();
        openRegions.clear();
        inspectRegions.clear();
        synchronized (cacheLock) {
            pngCache.clear();
            elevationPngCache.clear();
            inspectMetaCache.clear();
            derivedCache.clear();
            derivedCacheBytes = 0L;
        }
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
        inspectRegions.keySet().removeIf(k -> k.dimId.equals(trimmed));

        openRegions.entrySet().removeIf(entry -> {
            if (entry.getKey().dimId.equals(trimmed)) {
                entry.getValue().dirty = false;
                return true;
            }
            return false;
        });
        int deleted = 0;
        if (Files.isDirectory(dimDir, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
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
        synchronized (cacheLock) {
            cacheGeneration.incrementAndGet();
            pngCache.keySet().removeIf(k -> k.dimId.equals(trimmed));
            elevationPngCache.keySet().removeIf(k -> k.dimId.equals(trimmed));
            inspectMetaCache.keySet().removeIf(k -> k.dimId.equals(trimmed));
            clearDerivedForDimLocked(trimmed);
        }
        return deleted;
    }

    // Background Worker Methods
    void applyChunkPixels(ChunkPixels chunk) {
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

    void flushAllDirtyRegions() {
        for (RegionBuffer region : openRegions.values()) {
            if (region.dirty) {
                flushRegionToDisk(region);
            }
        }
    }

    private void flushRegionToDisk(RegionBuffer region) {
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
            replaceFile(tmp, file, Files::move);

            ByteArrayOutputStream elevBaos = new ByteArrayOutputStream(32 * 1024);
            ImageIO.write(region.elevationImage, "PNG", elevBaos);
            byte[] elevPngBytes = elevBaos.toByteArray();

            Path elevTmp = elevFile.resolveSibling(elevFile.getFileName() + ".tmp");
            Files.write(elevTmp, elevPngBytes);
            replaceFile(elevTmp, elevFile, Files::move);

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
            synchronized (cacheLock) {
                cacheGeneration.incrementAndGet();
                pngCache.put(region.key, pngBytes);
                elevationPngCache.put(region.key, elevPngBytes);
                inspectMetaCache.remove(region.key);
                invalidateDerivedGroupsLocked(region.key);
            }
            region.dirty = false;

            long rev = System.currentTimeMillis();
            tileRevisions
                .computeIfAbsent(region.key.dimId, k -> new ConcurrentHashMap<>())
                .put(region.key.rx + "," + region.key.rz, rev);
        } catch (IOException e) {
            LOGGER.error("Failed to save terrain tile {}", region.key, e);
        }
    }

    private BufferedImage loadRegionImageFromDisk(RegionKey key) {
        byte[] cached;
        synchronized (cacheLock) {
            cached = pngCache.get(key);
        }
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
        byte[] cached;
        synchronized (cacheLock) {
            cached = elevationPngCache.get(key);
        }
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
        if (tilesRootDir == null || dimId == null) {
            return null;
        }
        RegionKey key = new RegionKey(dimId, rx, rz);
        long version = cacheGeneration.get();
        synchronized (cacheLock) {
            byte[] cached = pngCache.get(key);
            if (cached != null) {
                return cached;
            }
        }
        Path file = getRegionFilePath(key);
        if (file == null || !Files.exists(file)) {
            return null;
        }
        try {
            byte[] bytes = Files.readAllBytes(file);
            synchronized (cacheLock) {
                if (cacheGeneration.get() == version) {
                    pngCache.put(key, bytes);
                }
            }
            return bytes;
        } catch (IOException e) {
            LOGGER.warn("Failed reading terrain tile {}", file, e);
            return null;
        }
    }

    public byte[] getElevationTilePng(String dimId, int rx, int rz) {
        if (tilesRootDir == null || dimId == null) {
            return null;
        }
        RegionKey key = new RegionKey(dimId, rx, rz);
        long version = cacheGeneration.get();
        synchronized (cacheLock) {
            byte[] cached = elevationPngCache.get(key);
            if (cached != null) {
                return cached;
            }
        }
        Path file = getElevationFilePath(key);
        if (file == null || !Files.exists(file)) {
            return null;
        }
        try {
            byte[] bytes = Files.readAllBytes(file);
            synchronized (cacheLock) {
                if (cacheGeneration.get() == version) {
                    elevationPngCache.put(key, bytes);
                }
            }
            return bytes;
        } catch (IOException e) {
            LOGGER.warn("Failed reading elevation tile {}", file, e);
            return null;
        }
    }

    public byte[] getTilePng(String dimId, int rx, int rz, int scale) {
        if (scale == 1) {
            return getTilePng(dimId, rx, rz);
        }
        return getDerivedTilePng(dimId, LAYER_TERRAIN, rx, rz, scale);
    }

    public byte[] getElevationTilePng(String dimId, int rx, int rz, int scale) {
        if (scale == 1) {
            return getElevationTilePng(dimId, rx, rz);
        }
        return getDerivedTilePng(dimId, LAYER_ELEVATION, rx, rz, scale);
    }

    public byte[] getBiomeTilePng(String dimId, int rx, int rz) {
        return getDerivedTilePng(dimId, LAYER_BIOME, rx, rz, 1);
    }

    public byte[] getBiomeTilePng(String dimId, int rx, int rz, int scale) {
        return getDerivedTilePng(dimId, LAYER_BIOME, rx, rz, scale);
    }

    public byte[] getTilePng(String dimId, String layer, int rx, int rz, int scale) {
        if (LAYER_BIOME.equals(layer)) {
            return getBiomeTilePng(dimId, rx, rz, scale);
        }
        if (LAYER_ELEVATION.equals(layer)) {
            return getElevationTilePng(dimId, rx, rz, scale);
        }
        if (LAYER_TERRAIN.equals(layer)) {
            return getTilePng(dimId, rx, rz, scale);
        }
        return null;
    }

    public byte[] getDerivedTilePng(String dimId, String layer, int rx, int rz, int scale) {
        if (tilesRootDir == null || dimId == null || dimId.isBlank()) {
            return null;
        }
        if (scale != 1 && scale != 4 && scale != 16) {
            return null;
        }
        if (!LAYER_TERRAIN.equals(layer) && !LAYER_ELEVATION.equals(layer) && !LAYER_BIOME.equals(layer)) {
            return null;
        }
        if (scale == 1 && LAYER_TERRAIN.equals(layer)) {
            return getTilePng(dimId, rx, rz);
        }
        if (scale == 1 && LAYER_ELEVATION.equals(layer)) {
            return getElevationTilePng(dimId, rx, rz);
        }
        if (!validSupertileRange(rx, scale) || !validSupertileRange(rz, scale)) {
            return null;
        }
        DerivedKey key = new DerivedKey(dimId, layer, scale, rx, rz);
        synchronized (cacheLock) {
            byte[] cached = derivedCache.get(key);
            if (cached != null) return cached;
        }
        if (!derivedBuildPermits.tryAcquire()) throw new TileBusyException();
        try {
            long generation = cacheGeneration.get();
            byte[] png = buildDerivedTile(dimId, layer, rx, rz, scale);
            synchronized (cacheLock) {
                if (generation != cacheGeneration.get()) throw new TileBusyException();
                if (png != null) putDerivedCacheLocked(key, png);
                return png;
            }
        } finally {
            derivedBuildPermits.release();
        }
    }

    static final class TileBusyException extends RuntimeException {}

    private byte[] buildDerivedTile(String dimId, String layer, int gx, int gz, int scale) {
        boolean biomeLayer = LAYER_BIOME.equals(layer);
        int outSize = biomeLayer ? 128 : TILE_SIZE;
        int blockSize = outSize / scale;
        int[] output = new int[outSize * outSize];
        boolean anySource = false;

        if (biomeLayer) {
            for (int iz = 0; iz < scale; iz++) {
                int regionZ = gz * scale + iz;
                int outBaseZ = iz * blockSize;
                for (int ix = 0; ix < scale; ix++) {
                    int regionX = gx * scale + ix;
                    RegionKey regionKey = new RegionKey(dimId, regionX, regionZ);
                    BiomeMeta meta = loadBiomeMetaFromDisk(regionKey);
                    if (meta == null) {
                        continue;
                    }
                    anySource = true;
                    int[] paletteColors = new int[meta.palette().length];
                    for (int i = 0; i < paletteColors.length; i++) {
                        paletteColors[i] = biomeColor(meta.palette()[i]);
                    }
                    int outBaseX = ix * blockSize;
                    short[] grid = meta.grid();
                    for (int dy = 0; dy < blockSize; dy++) {
                        int cellY = dy * scale;
                        int gridRow = cellY * 128;
                        int outRow = (outBaseZ + dy) * 128 + outBaseX;
                        for (int dx = 0; dx < blockSize; dx++) {
                            int cellX = dx * scale;
                            short idx = grid[gridRow + cellX];
                            if (idx >= 0 && idx < paletteColors.length) {
                                output[outRow + dx] = paletteColors[idx];
                            }
                        }
                    }
                }
            }
        } else {
            boolean elevationLayer = LAYER_ELEVATION.equals(layer);
            int[] sourcePixels = new int[TILE_SIZE * TILE_SIZE];
            for (int iz = 0; iz < scale; iz++) {
                int regionZ = gz * scale + iz;
                int outBaseZ = iz * blockSize;
                for (int ix = 0; ix < scale; ix++) {
                    int regionX = gx * scale + ix;
                    RegionKey regionKey = new RegionKey(dimId, regionX, regionZ);
                    BufferedImage source = loadDerivedSourceImage(regionKey, elevationLayer);
                    if (source == null) {
                        continue;
                    }
                    anySource = true;
                    source.getRGB(0, 0, TILE_SIZE, TILE_SIZE, sourcePixels, 0, TILE_SIZE);
                    int outBaseX = ix * blockSize;
                    for (int dy = 0; dy < blockSize; dy++) {
                        int sourceY = dy * scale;
                        int sourceRow = sourceY * TILE_SIZE;
                        int outRow = (outBaseZ + dy) * TILE_SIZE + outBaseX;
                        for (int dx = 0; dx < blockSize; dx++) {
                            int sourceX = dx * scale;
                            int argb = sourcePixels[sourceRow + sourceX];
                            output[outRow + dx] = (argb & 0xFF000000) == 0 ? 0 : argb;
                        }
                    }
                }
            }
        }

        if (!anySource) {
            return null;
        }
        try {
            BufferedImage image = new BufferedImage(outSize, outSize, BufferedImage.TYPE_INT_ARGB);
            int[] destination = ((DataBufferInt) image.getRaster().getDataBuffer()).getData();
            System.arraycopy(output, 0, destination, 0, output.length);
            ByteArrayOutputStream baos = new ByteArrayOutputStream(biomeLayer ? 8 * 1024 : 32 * 1024);
            ImageIO.write(image, "PNG", baos);
            return baos.toByteArray();
        } catch (IOException e) {
            LOGGER.warn("Failed encoding derived {} tile for {} at {},{} scale {}", layer, dimId, gx, gz, scale, e);
            return null;
        }
    }

    private BufferedImage loadDerivedSourceImage(RegionKey key, boolean elevation) {
        Path file = elevation ? getElevationFilePath(key) : getRegionFilePath(key);
        if (file == null || !Files.exists(file)) {
            return null;
        }
        try {
            byte[] bytes = Files.readAllBytes(file);
            BufferedImage image = ImageIO.read(new ByteArrayInputStream(bytes));
            if (image == null || image.getWidth() != TILE_SIZE || image.getHeight() != TILE_SIZE) {
                return null;
            }
            return image;
        } catch (IOException e) {
            LOGGER.warn("Could not read persisted tile {}, skipping", file, e);
            return null;
        }
    }

    private BiomeMeta loadBiomeMetaFromDisk(RegionKey key) {
        Path file = getMetaFilePath(key);
        if (file == null || !Files.exists(file)) {
            return null;
        }
        try (DataInputStream in = new DataInputStream(new GZIPInputStream(Files.newInputStream(file)))) {
            int magic = in.readInt();
            if (magic != META_MAGIC) {
                return null;
            }
            int paletteSize = in.readInt();
            if (paletteSize < 0 || paletteSize > Short.MAX_VALUE) {
                return null;
            }
            String[] palette = new String[paletteSize];
            for (int i = 0; i < paletteSize; i++) {
                palette[i] = in.readUTF();
            }
            in.skipNBytes((long) TILE_SIZE * TILE_SIZE * 2L);
            short[] grid = new short[128 * 128];
            for (int i = 0; i < grid.length; i++) {
                grid[i] = in.readShort();
            }
            return new BiomeMeta(grid, palette);
        } catch (IOException e) {
            LOGGER.warn("Failed reading biome metadata {}", file, e);
            return null;
        }
    }

    private static boolean validSupertileRange(int supertile, int scale) {
        long low = (long) supertile * scale;
        long high = low + scale - 1L;
        return low >= Integer.MIN_VALUE && high <= Integer.MAX_VALUE;
    }

    private void putDerivedCacheLocked(DerivedKey key, byte[] bytes) {
        byte[] previous = derivedCache.put(key, bytes);
        if (previous != null) {
            derivedCacheBytes -= previous.length;
        }
        derivedCacheBytes += bytes.length;
        Iterator<Map.Entry<DerivedKey, byte[]>> iterator = derivedCache.entrySet().iterator();
        while (iterator.hasNext() && (derivedCache.size() > MAX_DERIVED_CACHE_ENTRIES
            || (derivedCacheBytes > MAX_DERIVED_CACHE_BYTES && derivedCache.size() > 1))) {
            Map.Entry<DerivedKey, byte[]> eldest = iterator.next();
            if (eldest.getKey().equals(key) && derivedCache.size() == 1) {
                break;
            }
            derivedCacheBytes -= eldest.getValue().length;
            iterator.remove();
        }
        if (derivedCacheBytes < 0L) {
            derivedCacheBytes = 0L;
        }
    }

    private void invalidateDerivedGroupsLocked(RegionKey region) {
        Iterator<Map.Entry<DerivedKey, byte[]>> iterator = derivedCache.entrySet().iterator();
        while (iterator.hasNext()) {
            Map.Entry<DerivedKey, byte[]> entry = iterator.next();
            DerivedKey key = entry.getKey();
            if (!key.dimId.equals(region.dimId)) {
                continue;
            }
            if (Math.floorDiv(region.rx, key.scale) == key.rx
                && Math.floorDiv(region.rz, key.scale) == key.rz) {
                derivedCacheBytes -= entry.getValue().length;
                iterator.remove();
            }
        }
        if (derivedCacheBytes < 0L) {
            derivedCacheBytes = 0L;
        }
    }

    private void clearDerivedForDimLocked(String dimId) {
        Iterator<Map.Entry<DerivedKey, byte[]>> iterator = derivedCache.entrySet().iterator();
        while (iterator.hasNext()) {
            Map.Entry<DerivedKey, byte[]> entry = iterator.next();
            if (entry.getKey().dimId.equals(dimId)) {
                derivedCacheBytes -= entry.getValue().length;
                iterator.remove();
            }
        }
        if (derivedCacheBytes < 0L) {
            derivedCacheBytes = 0L;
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
        long version = cacheGeneration.get();
        RegionInspectMeta meta;
        synchronized (cacheLock) {
            meta = inspectMetaCache.get(key);
        }
        if (meta == null) {
            meta = loadInspectMetaFromDisk(key);
            if (meta != null) {
                synchronized (cacheLock) {
                    if (cacheGeneration.get() == version) {
                        inspectMetaCache.put(key, meta);
                    }
                }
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

    @FunctionalInterface
    interface Move {
        Path move(Path from, Path to, java.nio.file.CopyOption... options) throws IOException;
    }

    static void replaceFile(Path tmp, Path target, Move move) throws IOException {
        try {
            move.move(tmp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (java.nio.file.AtomicMoveNotSupportedException unsupported) {
            move.move(tmp, target, StandardCopyOption.REPLACE_EXISTING);
        }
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
        replaceFile(tmp, file, Files::move);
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

    short internBiome(String biomeId) {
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

    static int biomeColor(String biomeId) {
        if (biomeId == null) {
            return 0xFF808080;
        }
        long hash = 0xcbf29ce484222325L;
        for (byte b : biomeId.getBytes(StandardCharsets.UTF_8)) {
            hash ^= (b & 0xFFL);
            hash *= 0x100000001b3L;
        }
        hash ^= hash >>> 33;
        hash *= 0xff51afd7ed558ccdL;
        hash ^= hash >>> 33;
        hash *= 0xc4ceb9fe1a85ec53L;
        hash ^= hash >>> 33;
        int hue = (int) ((hash & 0xFFFFL) % 360L);
        int saturation = 45 + (int) (((hash >>> 16) & 0xFFL) % 31L);
        int value = 55 + (int) (((hash >>> 24) & 0xFFL) % 31L);
        return 0xFF000000 | hsvToRgb(hue, saturation, value);
    }

    private static int hsvToRgb(int hue, int saturationPercent, int valuePercent) {
        double h = ((hue % 360) + 360) % 360 / 60.0;
        double s = saturationPercent / 100.0;
        double v = valuePercent / 100.0;
        double c = v * s;
        double x = c * (1.0 - Math.abs((h % 2.0) - 1.0));
        double r = 0.0;
        double g = 0.0;
        double b = 0.0;
        int sector = (int) Math.floor(h) % 6;
        switch (sector) {
            case 0 -> { r = c; g = x; }
            case 1 -> { r = x; g = c; }
            case 2 -> { g = c; b = x; }
            case 3 -> { g = x; b = c; }
            case 4 -> { r = x; b = c; }
            default -> { r = c; b = x; }
        }
        double m = v - c;
        int red = clampByte((int) Math.round((r + m) * 255.0));
        int green = clampByte((int) Math.round((g + m) * 255.0));
        int blue = clampByte((int) Math.round((b + m) * 255.0));
        return (red << 16) | (green << 8) | blue;
    }

    private static int applyShade(int rgb, double shade) {
        int r = clampByte((int) Math.round(((rgb >> 16) & 0xFF) * shade));
        int g = clampByte((int) Math.round(((rgb >> 8) & 0xFF) * shade));
        int b = clampByte((int) Math.round((rgb & 0xFF) * shade));
        return (r << 16) | (g << 8) | b;
    }

    static int clampByte(int v) {
        return Math.max(0, Math.min(255, v));
    }
}
