package com.mcwebview;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.zip.GZIPInputStream;

import static org.junit.jupiter.api.Assertions.*;

class RegionTileEngineTest {
    private static final int TILE_SIZE = 512;
    private static final int OPAQUE_NO_SHADE = 0xC0000000;
    private static final int META_MAGIC = 0x4D575631;

    @TempDir Path tempDir;

    @Test
    void appliesChunkPixelsSynchronouslyAndWritesPngPixels() throws Exception {
        String dim = "minecraft:overworld";
        try (RegionTileEngine engine = new RegionTileEngine(tempDir)) {
            short plains = engine.internBiome("minecraft:plains");
            assertTrue(plains >= 0);
            assertEquals(plains, engine.internBiome("minecraft:plains"));
            assertNotEquals(plains, engine.internBiome("minecraft:forest"));
            assertEquals(0, engine.openRegionCount());

            int[] colors = new int[256];
            Arrays.fill(colors, OPAQUE_NO_SHADE | 0x336699);
            short[] heights = new short[256];
            Arrays.fill(heights, (short) 64);
            short[] biomes = new short[16];
            Arrays.fill(biomes, plains);

            engine.applyChunkPixels(new RegionTileEngine.ChunkPixels(dim, 0, 0, colors, heights, biomes));

            assertEquals(1, engine.openRegionCount());
            var inspected = engine.inspect(dim, 3, 5);
            assertEquals(3, inspected.x());
            assertEquals(5, inspected.z());
            assertEquals(Integer.valueOf(64), inspected.y());
            assertEquals("minecraft:plains", inspected.biome());

            engine.flushAllDirtyRegions();
            assertEquals(1, engine.getTotalTileCount());

            Path dimDir = tempDir.resolve("minecraft_overworld");
            assertTrue(Files.isRegularFile(dimDir.resolve("r.0.0.png")));
            assertTrue(Files.isRegularFile(dimDir.resolve("e.0.0.png")));
            assertTrue(Files.isRegularFile(dimDir.resolve("m.0.0.dat")));

            byte[] png = engine.getTilePng(dim, 0, 0);
            assertNotNull(png);
            BufferedImage image = ImageIO.read(new ByteArrayInputStream(png));
            assertNotNull(image);
            assertEquals(TILE_SIZE, image.getWidth());
            assertEquals(TILE_SIZE, image.getHeight());
            assertEquals(0xFF336699, image.getRGB(0, 0));
            assertEquals(0xFF336699, image.getRGB(15, 15));
            assertEquals(0, image.getRGB(16, 0) >>> 24);
            assertEquals(0, image.getRGB(0, 16) >>> 24);

            byte[] elevationPng = engine.getElevationTilePng(dim, 0, 0);
            assertNotNull(elevationPng);
            BufferedImage elevation = ImageIO.read(new ByteArrayInputStream(elevationPng));
            assertNotNull(elevation);
            assertEquals(TILE_SIZE, elevation.getWidth());
            assertEquals(TILE_SIZE, elevation.getHeight());
            assertEquals(0xFF1CA39B, elevation.getRGB(0, 0));
            assertEquals(0xFF1CA39B, elevation.getRGB(15, 15));
            assertEquals(0, elevation.getRGB(16, 0) >>> 24);
        }
    }

    @Test
    void placesNegativeChunkCoordinatesAtTheCorrectTilePixels() throws Exception {
        String dim = "minecraft:overworld";
        try (RegionTileEngine engine = new RegionTileEngine(tempDir)) {
            short plains = engine.internBiome("minecraft:plains");
            engine.applyChunkPixels(chunk(dim, -1, -1, 0xAA5500, 100, plains));

            var firstPixel = engine.inspect(dim, -16, -16);
            assertEquals(-16, firstPixel.x());
            assertEquals(-16, firstPixel.z());
            assertEquals(Integer.valueOf(100), firstPixel.y());
            assertEquals("minecraft:plains", firstPixel.biome());

            var lastPixel = engine.inspect(dim, -1, -1);
            assertEquals(Integer.valueOf(100), lastPixel.y());
            assertEquals("minecraft:plains", lastPixel.biome());

            var missing = engine.inspect(dim, 0, 0);
            assertNull(missing.y());
            assertNull(missing.biome());

            engine.flushAllDirtyRegions();
            assertEquals(1, engine.getTotalTileCount());

            Path dimDir = tempDir.resolve("minecraft_overworld");
            assertTrue(Files.isRegularFile(dimDir.resolve("r.-1.-1.png")));
            assertTrue(Files.isRegularFile(dimDir.resolve("e.-1.-1.png")));
            assertTrue(Files.isRegularFile(dimDir.resolve("m.-1.-1.dat")));

            byte[] png = engine.getTilePng(dim, -1, -1);
            assertNotNull(png);
            BufferedImage image = ImageIO.read(new ByteArrayInputStream(png));
            assertNotNull(image);
            assertEquals(0xFFAA5500, image.getRGB(496, 496));
            assertEquals(0xFFAA5500, image.getRGB(511, 511));
            assertEquals(0, image.getRGB(495, 496) >>> 24);
            assertEquals(0, image.getRGB(496, 495) >>> 24);

            byte[] elevationPng = engine.getElevationTilePng(dim, -1, -1);
            assertNotNull(elevationPng);
            BufferedImage elevation = ImageIO.read(new ByteArrayInputStream(elevationPng));
            assertNotNull(elevation);
            assertEquals(0xFF4DB857, elevation.getRGB(496, 496));
            assertEquals(0xFF4DB857, elevation.getRGB(511, 511));
        }
    }

    @Test
    void persistsMetadataAndTilesAcrossCloseAndReopen() throws Exception {
        String dim = "minecraft:overworld";
        Path dimDir = tempDir.resolve("minecraft_overworld");
        Path metaFile = dimDir.resolve("m.0.0.dat");

        try (RegionTileEngine engine = new RegionTileEngine(tempDir)) {
            short plains = engine.internBiome("minecraft:plains");
            short forest = engine.internBiome("minecraft:forest");

            int[] colors = new int[256];
            Arrays.fill(colors, OPAQUE_NO_SHADE | 0x2288CC);
            short[] heights = new short[256];
            Arrays.fill(heights, (short) 72);
            short[] biomes = new short[16];
            for (int bz = 0; bz < 4; bz++) {
                for (int bx = 0; bx < 4; bx++) {
                    biomes[(bz << 2) | bx] = bx < 2 ? plains : forest;
                }
            }

            engine.applyChunkPixels(new RegionTileEngine.ChunkPixels(dim, 0, 0, colors, heights, biomes));
            engine.flushAllDirtyRegions();

            assertTrue(Files.isRegularFile(dimDir.resolve("r.0.0.png")));
            assertTrue(Files.isRegularFile(dimDir.resolve("e.0.0.png")));
            assertTrue(Files.isRegularFile(metaFile));
            assertEquals(1, engine.getTotalTileCount());
        }

        List<String> palette = readMetaPalette(metaFile);
        assertTrue(palette.contains("minecraft:plains"));
        assertTrue(palette.contains("minecraft:forest"));

        try (RegionTileEngine reloaded = new RegionTileEngine(tempDir)) {
            assertEquals(1, reloaded.getTotalTileCount());
            assertEquals(0, reloaded.openRegionCount());

            var plainsResult = reloaded.inspect(dim, 2, 6);
            assertEquals(Integer.valueOf(72), plainsResult.y());
            assertEquals("minecraft:plains", plainsResult.biome());

            var forestResult = reloaded.inspect(dim, 10, 6);
            assertEquals(Integer.valueOf(72), forestResult.y());
            assertEquals("minecraft:forest", forestResult.biome());

            var outside = reloaded.inspect(dim, 20, 20);
            assertNull(outside.y());
            assertNull(outside.biome());

            assertNotNull(reloaded.getTilePng(dim, 0, 0));
            assertNotNull(reloaded.getElevationTilePng(dim, 0, 0));
        }
    }

    @Test
    void evictsAndFlushesLeastRecentlyUsedRegionAtCapacity() throws Exception {
        String dim = "minecraft:overworld";
        Path dimDir = tempDir.resolve("minecraft_overworld");
        int capacity = 3;

        try (RegionTileEngine engine = new RegionTileEngine(tempDir, List.of(dim), capacity)) {
            short plains = engine.internBiome("minecraft:plains");
            for (int rx = 0; rx < capacity; rx++) {
                engine.applyChunkPixels(chunk(dim, rx * 32, 0, colorForRegion(rx), 64, plains));
            }
            assertEquals(capacity, engine.openRegionCount());

            // Touch region 0 so region 1 becomes the least-recently-used entry.
            engine.applyChunkPixels(chunk(dim, 0, 0, colorForRegion(0), 64, plains));
            assertEquals(capacity, engine.openRegionCount());

            engine.applyChunkPixels(chunk(dim, capacity * 32, 0, colorForRegion(capacity), 64, plains));
            assertEquals(capacity, engine.openRegionCount());

            Path region1File = dimDir.resolve("r.1.0.png");
            Path region0File = dimDir.resolve("r.0.0.png");
            assertTrue(Files.isRegularFile(region1File), "evicted dirty region should be flushed to disk");
            assertFalse(Files.exists(region0File), "recently touched region should remain open");

            byte[] evictedPng = engine.getTilePng(dim, 1, 0);
            assertNotNull(evictedPng);
            BufferedImage evicted = ImageIO.read(new ByteArrayInputStream(evictedPng));
            assertNotNull(evicted);
            assertEquals(0xFF000000 | colorForRegion(1), evicted.getRGB(0, 0));
            var evictedInspect = engine.inspect(dim, 512, 0);
            assertEquals(Integer.valueOf(64), evictedInspect.y());
            assertEquals("minecraft:plains", evictedInspect.biome());

            engine.flushAllDirtyRegions();
            assertEquals(capacity + 1, engine.getTotalTileCount());
            assertTrue(Files.isRegularFile(region0File));
            assertTrue(Files.isRegularFile(dimDir.resolve("r." + capacity + ".0.png")));
            assertNotNull(engine.getTilePng(dim, 0, 0));
            assertNotNull(engine.getTilePng(dim, capacity, 0));
        }
    }

    @Test
    void onlyUnsupportedAtomicMovesFallBack() throws IOException {
        Path target = Files.writeString(tempDir.resolve("tile"), "old");
        Path tmp = Files.writeString(tempDir.resolve("tile.tmp"), "new");
        assertThrows(IOException.class, () -> RegionTileEngine.replaceFile(tmp, target,
            (from, to, options) -> { throw new IOException("disk unavailable"); }));
        assertEquals("old", Files.readString(target));
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        RegionTileEngine.replaceFile(tmp, target, (from, to, options) -> {
            if (calls.incrementAndGet() == 1) {
                assertTrue(Arrays.asList(options).contains(java.nio.file.StandardCopyOption.ATOMIC_MOVE));
                throw new java.nio.file.AtomicMoveNotSupportedException("tmp", "target", "fixture");
            }
            assertFalse(Arrays.asList(options).contains(java.nio.file.StandardCopyOption.ATOMIC_MOVE));
            return Files.move(from, to, options);
        });
        assertEquals(2, calls.get());
        assertEquals("new", Files.readString(target));
    }

    @Test
    void regionCoordinatesRequireBoundedIntegers() {
        for (String json : List.of("null", "1.5", "58594", "-58595", "true", "[]", "\"12\"")) {
            var body = new com.google.gson.JsonObject();
            body.add("rx", com.google.gson.JsonParser.parseString(json));
            assertThrows(IllegalArgumentException.class, () -> AdminOpsRoutes.regionCoordinate(body, "rx"));
        }
        var body = new com.google.gson.JsonObject();
        for (int coordinate : new int[]{-58594, -1, 0, 58593}) {
            body.addProperty("rx", coordinate);
            assertEquals(coordinate, AdminOpsRoutes.regionCoordinate(body, "rx"));
        }
    }

    private static RegionTileEngine.ChunkPixels chunk(
        String dim,
        int cx,
        int cz,
        int rgb,
        int height,
        short biome
    ) {
        int[] colors = new int[256];
        Arrays.fill(colors, OPAQUE_NO_SHADE | (rgb & 0xFFFFFF));
        short[] heights = new short[256];
        Arrays.fill(heights, (short) height);
        short[] biomes = new short[16];
        Arrays.fill(biomes, biome);
        return new RegionTileEngine.ChunkPixels(dim, cx, cz, colors, heights, biomes);
    }

    private static int colorForRegion(int rx) {
        return 0x102030 + rx * 0x010101;
    }

    private static List<String> readMetaPalette(Path metaFile) throws IOException {
        try (DataInputStream in = new DataInputStream(new GZIPInputStream(Files.newInputStream(metaFile)))) {
            assertEquals(META_MAGIC, in.readInt());
            int paletteSize = in.readInt();
            assertTrue(paletteSize >= 0 && paletteSize <= Short.MAX_VALUE);
            List<String> palette = new ArrayList<>(paletteSize);
            for (int i = 0; i < paletteSize; i++) {
                palette.add(in.readUTF());
            }
            return palette;
        }
    }
}
