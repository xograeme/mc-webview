package com.mcwebview;

import net.minecraft.registry.RegistryKey;
import net.minecraft.registry.RegistryKeys;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.Identifier;
import net.minecraft.util.WorldSavePath;

import java.io.IOException;
import java.nio.file.Path;

/** Minecraft/Fabric implementation of the portable HTTP platform seam. */
public final class FabricHttpPlatform implements HttpPlatform {
    private final TerrainTileManager tileManager;
    private volatile MinecraftServer server;

    public FabricHttpPlatform(TerrainTileManager tileManager) {
        this.tileManager = tileManager;
    }

    /** Binds the running server for world lookup, save root and game-thread dispatch. */
    public void attach(MinecraftServer server) {
        this.server = server;
    }

    public void detach() {
        this.server = null;
    }

    @Override
    public boolean serverReady() {
        return server != null;
    }

    @Override
    public String serverVersion() {
        MinecraftServer current = server;
        return current == null ? "unknown" : current.getVersion();
    }

    @Override
    public String serverMotd() {
        MinecraftServer current = server;
        return current == null ? null : current.getServerMotd();
    }

    @Override
    public Path worldSaveRoot() {
        MinecraftServer current = server;
        return current == null ? null : current.getSavePath(WorldSavePath.ROOT);
    }

    @Override
    public boolean validDimension(String dimension) {
        return Identifier.tryParse(dimension) != null;
    }

    @Override
    public DimensionLookup lookupDimension(String dimension) {
        MinecraftServer current = server;
        if (current == null) {
            return DimensionLookup.failure(DimensionStatus.SERVER_NOT_READY);
        }
        Identifier dimId = Identifier.tryParse(dimension);
        if (dimId == null) {
            return DimensionLookup.failure(DimensionStatus.INVALID_IDENTIFIER);
        }
        ServerWorld world = current.getWorld(RegistryKey.of(RegistryKeys.WORLD, dimId));
        if (world == null) {
            return DimensionLookup.failure(DimensionStatus.NOT_FOUND);
        }
        return DimensionLookup.ready(new WorldHandle(current, world));
    }

    @Override
    public void queueRadiusScan(DimensionHandle dimension, int x, int z, int radiusChunks) {
        WorldHandle target = requireWorld(dimension);
        TerrainTileManager manager = tileManager;
        if (manager == null) {
            return;
        }
        target.server().execute(() -> manager.enqueueRadiusScan(
            target.world(), x >> 4, z >> 4, radiusChunks
        ));
    }

    @Override
    public int queueWorldScan(DimensionHandle dimension) {
        WorldHandle target = requireWorld(dimension);
        TerrainTileManager manager = tileManager;
        return manager == null ? 0 : manager.enqueueWorldScan(target.world());
    }

    @Override
    public boolean requestRender(DimensionHandle dimension, Integer rx, Integer rz) {
        WorldHandle target = requireWorld(dimension);
        TerrainTileManager manager = tileManager;
        return manager != null && manager.requestRender(target.world(), rx, rz);
    }

    @Override
    public void resumeRendering() throws IOException {
        TerrainTileManager manager = tileManager;
        if (manager == null) {
            throw new IOException("Terrain storage unavailable");
        }
        manager.renderPause.set(false);
    }

    private static WorldHandle requireWorld(DimensionHandle handle) {
        if (handle instanceof WorldHandle world) {
            return world;
        }
        throw new IllegalArgumentException("Unknown dimension handle");
    }

    private record WorldHandle(MinecraftServer server, ServerWorld world) implements DimensionHandle {}
}
