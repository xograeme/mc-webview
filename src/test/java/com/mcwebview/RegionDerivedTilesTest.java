package com.mcwebview;

import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import static org.junit.jupiter.api.Assertions.*;

class RegionDerivedTilesTest {
    private static final String DIM = "minecraft:overworld";
    private static final int RED = 0xFFCC0000;
    private static final int BLUE = 0xFF0033BB;

    @TempDir Path directory;

    @Test
    void biomeReadsPersistedMetadataAndLeavesMissingCellsTransparent() throws Exception {
        persistChunk(-1, 0, RED, "minecraft:forest");
        Path metadata = directory.resolve("minecraft_overworld/m.-1.0.dat");
        byte[] original = Files.readAllBytes(metadata);
        try (RegionTileEngine engine = new RegionTileEngine(directory)) {
            BufferedImage biome = decode(tile(engine, "biome", 1, -1, 0));
            assertEquals(128, biome.getWidth());
            assertEquals(128, biome.getHeight());
            assertEquals(255, biome.getRGB(127, 0) >>> 24);
            assertEquals(0, biome.getRGB(0, 0) >>> 24);
            assertEquals(0, engine.openRegionCount());
        }
        assertArrayEquals(original, Files.readAllBytes(metadata));
    }

    @Test
    void overviewKeepsNegativeCoordinatesAndInvalidatesAfterFlushAndReset() throws Exception {
        persistChunk(-128, -128, RED, "minecraft:forest");
        try (RegionTileEngine engine = new RegionTileEngine(directory)) {
            for (int scale : new int[]{4, 16}) {
                int offset = (scale - 4) * 512 / scale;
                BufferedImage overview = decode(tile(engine, "terrain", scale, -1, -1));
                assertEquals(512, overview.getWidth());
                assertEquals(RED, overview.getRGB(offset, offset));
                assertEquals(0, overview.getRGB(511, 511) >>> 24);
            }
            assertNull(tile(engine, "terrain", 4, 0, 0));
            apply(engine, -128, -128, BLUE, "minecraft:desert");
            engine.flushAllDirtyRegions();
            assertEquals(BLUE, decode(tile(engine, "terrain", 4, -1, -1)).getRGB(0, 0));
            assertNotNull(tile(engine, "biome", 16, -1, -1));
            engine.clearDimensionTiles(DIM);
            assertNull(tile(engine, "terrain", 4, -1, -1));
            assertNull(tile(engine, "biome", 16, -1, -1));
        }
    }

    private static BufferedImage decode(byte[] png) throws Exception {
        assertNotNull(png);
        BufferedImage image = ImageIO.read(new ByteArrayInputStream(png));
        assertNotNull(image);
        return image;
    }

    private void persistChunk(int cx, int cz, int color, String biome) throws Exception {
        try (RegionTileEngine engine = new RegionTileEngine(directory)) {
            apply(engine, cx, cz, color, biome);
        }
    }

    private static void apply(RegionTileEngine engine, int cx, int cz, int color, String biome) {
        int[] colors = new int[256];
        Arrays.fill(colors, color | RegionTileEngine.FLAG_NO_SHADE);
        short[] heights = new short[256];
        Arrays.fill(heights, (short) 64);
        short[] biomes = new short[16];
        Arrays.fill(biomes, engine.internBiome(biome));
        engine.applyChunkPixels(new RegionTileEngine.ChunkPixels(DIM, cx, cz, colors, heights, biomes));
    }

    private static byte[] tile(RegionTileEngine engine, String layer, int scale, int rx, int rz) {
        return engine.getTilePng(DIM, layer, rx, rz, scale);
    }
}
