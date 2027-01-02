package com.mcwebview;

import com.google.gson.JsonObject;

import java.io.IOException;
import java.nio.file.Path;

/**
 * Portable seam between the socket-free HTTP core and the host game platform.
 *
 * <p>The core HTTP classes depend only on these narrow ports and neutral data
 * types. The Fabric/Minecraft implementation lives in the loader adapter.</p>
 */
public interface HttpPlatform {
    int TILE_SIZE = RegionTileEngine.TILE_SIZE;
    int COVERAGE_WINDOW_LIMIT = 16;
    String LAYER_TERRAIN = RegionTileEngine.LAYER_TERRAIN;
    String LAYER_ELEVATION = RegionTileEngine.LAYER_ELEVATION;
    String LAYER_BIOME = RegionTileEngine.LAYER_BIOME;

    interface Snapshotter {
        String getLatestJson();

        byte[] getLatestJsonBytes();

        JsonObject lastSeenStorageHealth();
    }

    interface Activity {
        JsonObject storageHealth();
    }

    interface Avatars {
        byte[] getAvatarPng(String uuid, String name);

        String resolveUuidByName(String name);
    }

    interface PlayerAccess {
        boolean isAvailable();

        JsonObject getAccessJson();

        JsonObject handleAction(JsonObject body);
    }

    /** Neutral tile reads and pause control implemented by TerrainTileManager. */
    interface TerrainTiles {
        byte[] getTilePng(String dim, String layer, int rx, int rz, int scale);

        JsonObject buildCoverageJson(String dim, int minRx, int maxRx, int minRz, int maxRz);

        RegionTileEngine.InspectResult inspect(String dim, int x, int z);

        int pauseRendering() throws IOException;
    }

    interface Terrain extends TerrainTiles, ServerOpsTracker.TerrainMetrics {
        void configureAdaptiveRendering(AdaptiveRendering.Mode mode);
    }

    /** Opaque host dimension handle; only the platform implementation inspects it. */
    interface DimensionHandle {}

    enum DimensionStatus {
        READY,
        SERVER_NOT_READY,
        INVALID_IDENTIFIER,
        NOT_FOUND
    }

    record DimensionLookup(DimensionStatus status, DimensionHandle handle) {
        public static DimensionLookup ready(DimensionHandle handle) {
            return new DimensionLookup(DimensionStatus.READY, handle);
        }

        public static DimensionLookup failure(DimensionStatus status) {
            return new DimensionLookup(status, null);
        }
    }

    default boolean validDimension(String dimension) {
        return isValidIdentifier(dimension);
    }

    /** Portable equivalent of Identifier.tryParse(...) != null for core-only validation. */
    static boolean isValidIdentifier(String id) {
        if (id == null || id.isEmpty()) {
            return false;
        }
        int colon = id.indexOf(':');
        String namespace;
        String path;
        if (colon < 0) {
            namespace = "minecraft";
            path = id;
        } else {
            namespace = colon == 0 ? "minecraft" : id.substring(0, colon);
            path = id.substring(colon + 1);
        }
        if (namespace.isEmpty() || path.isEmpty()) {
            return false;
        }
        for (int i = 0; i < namespace.length(); i++) {
            char c = namespace.charAt(i);
            if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.')) {
                return false;
            }
        }
        for (int i = 0; i < path.length(); i++) {
            char c = path.charAt(i);
            if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-'
                || c == '.' || c == '/')) {
                return false;
            }
        }
        return true;
    }

    boolean serverReady();

    String serverVersion();

    String serverMotd();

    Path worldSaveRoot();

    DimensionLookup lookupDimension(String dimension);

    void queueRadiusScan(DimensionHandle dimension, int x, int z, int radiusChunks);

    int queueWorldScan(DimensionHandle dimension);

    boolean requestRender(DimensionHandle dimension, Integer rx, Integer rz);

    void resumeRendering() throws IOException;
}
