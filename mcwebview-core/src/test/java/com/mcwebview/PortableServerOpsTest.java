package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class PortableServerOpsTest {
    @Test void portableSamplingKeepsClockCadenceDataAndJsonShapes() {
        var clock = Clock.fixed(Instant.ofEpochMilli(123_456), ZoneOffset.UTC);
        var tracker = new ServerOpsTracker(clock);
        var terrain = new ServerOpsTracker.TerrainMetrics() {
            @Override public int getTotalTileCount() { return 7; }
            @Override public int getQueuedChunkCount() { return 3; }
            @Override public int getRenderBatchTotal() { return 11; }
            @Override public int getRenderBatchDone() { return 4; }
            @Override public int getChunksRenderedTotal() { return 99; }
            @Override public boolean isProcessingRenderWork() { return true; }
            @Override public boolean isRenderPaused() { return true; }
            @Override public AdaptiveRendering.Status adaptiveRenderingStatus(int max) {
                return new AdaptiveRendering.Status(AdaptiveRendering.Mode.OBSERVE, max, max, max, "Normal budget");
            }
        };
        tracker.setTerrainManager(terrain);

        tracker.start(List.of("minecraft:overworld"));
        assertTrue(tracker.getLoadedChunksJson(null).has("minecraft:overworld"));
        tracker.onChunkLoad("minecraft:overworld", -2, 3);
        tracker.onChunkLoad("minecraft:overworld", 5, -7);
        tracker.onChunkUnload("minecraft:overworld", 5, -7);
        JsonArray coords = tracker.getLoadedChunksJson("minecraft:overworld")
            .getAsJsonArray("minecraft:overworld");
        assertEquals(1, coords.size());
        assertEquals(-2, coords.get(0).getAsJsonArray().get(0).getAsInt());
        assertEquals(3, coords.get(0).getAsJsonArray().get(1).getAsInt());

        JsonArray players = new JsonArray();
        JsonObject player = new JsonObject();
        player.addProperty("name", "Synthetic");
        players.add(player);
        tracker.setAdminPlayers(players);
        assertEquals("Synthetic", tracker.getAdminPlayersJson().get(0).getAsJsonObject().get("name").getAsString());

        tracker.recordMetricSample(19.5, 42.25, 128, 512, 1);
        var latest = tracker.latestSample();
        assertEquals(123_456L, latest.ts());
        assertEquals(1, latest.onlineCount());
        assertEquals(1, latest.loadedChunks());
        assertEquals(3, latest.queuedChunks());

        var config = new WebViewConfig();
        config.enableTerrain = true;
        config.maxChunksPerTick = 4;
        JsonObject metrics = JsonParser.parseString(
            tracker.getMetricsJson(terrain, config).toString()
        ).getAsJsonObject();
        assertEquals(List.of("history", "current", "render", "discordConfigured", "alertConfigured", "loadedChunks"),
            List.copyOf(metrics.keySet()));
        assertEquals(1, metrics.getAsJsonArray("history").size());
        JsonObject current = metrics.getAsJsonObject("current");
        assertEquals(List.of("ts", "tps", "mspt", "ramUsedMb", "ramMaxMb", "onlineCount",
            "loadedChunks", "queuedChunks"), List.copyOf(current.keySet()));
        JsonObject render = metrics.getAsJsonObject("render");
        assertTrue(render.get("enabled").getAsBoolean());
        assertTrue(render.get("paused").getAsBoolean());
        assertEquals("OBSERVE", render.getAsJsonObject("adaptive").get("mode").getAsString());
        assertEquals(7, render.get("regions").getAsInt());
        assertEquals(3, render.get("queuedChunks").getAsInt());
        assertEquals(11, render.get("renderTotal").getAsInt());
        assertEquals(4, render.get("renderDone").getAsInt());
        assertEquals(99, render.get("renderedTotal").getAsInt());

        tracker.stop();
        assertNull(tracker.latestSample());
        assertEquals(0, tracker.getAdminPlayersJson().size());
    }
}
