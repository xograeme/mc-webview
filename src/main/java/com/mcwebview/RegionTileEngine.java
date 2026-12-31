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
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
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

    private final Path tilesRootDir;

    RegionTileEngine(Path root) throws IOException {
        this(root, List.of());
    }

    RegionTileEngine(Path root, List<String> dimensions) throws IOException {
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

            pngCache.put(region.key, pngBytes);

            ByteArrayOutputStream elevBaos = new ByteArrayOutputStream(32 * 1024);
            ImageIO.write(region.elevationImage, "PNG", elevBaos);
            byte[] elevPngBytes = elevBaos.toByteArray();

            Path elevTmp = elevFile.resolveSibling(elevFile.getFileName() + ".tmp");
            Files.write(elevTmp, elevPngBytes);
            replaceFile(elevTmp, elevFile, Files::move);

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
