package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.ItemStack;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.world.chunk.WorldChunk;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** Minecraft/Fabric adapter for portable server ops sampling and lifecycle callbacks. */
public final class FabricServerOps {
    private static final int METRIC_SAMPLE_INTERVAL_TICKS = 100;
    private static final int PLAYER_SAMPLE_INTERVAL_TICKS = 20;
    private static final EquipmentSlot[] ARMOR_SLOTS = {
        EquipmentSlot.HEAD,
        EquipmentSlot.CHEST,
        EquipmentSlot.LEGS,
        EquipmentSlot.FEET
    };

    private final ServerOpsTracker tracker;
    private volatile PlayerAvatarManager avatarManager;
    private int metricTickCounter = 0;
    private int playerTickCounter = 0;

    public FabricServerOps(ServerOpsTracker tracker) {
        this(tracker, null, null);
    }

    public FabricServerOps(ServerOpsTracker tracker, ServerOpsTracker.TerrainMetrics terrain) {
        this(tracker, terrain, null);
    }

    public FabricServerOps(ServerOpsTracker tracker, ServerOpsTracker.TerrainMetrics terrain,
                           PlayerAvatarManager avatarManager) {
        this.tracker = tracker;
        if (tracker != null && terrain != null) tracker.setTerrainManager(terrain);
        this.avatarManager = avatarManager;
    }

    public void setTerrainMetrics(ServerOpsTracker.TerrainMetrics terrain) {
        if (tracker != null) tracker.setTerrainManager(terrain);
    }

    public void setTerrainManager(ServerOpsTracker.TerrainMetrics terrain) {
        setTerrainMetrics(terrain);
    }

    public void setAvatarManager(PlayerAvatarManager avatarManager) {
        this.avatarManager = avatarManager;
    }

    public void start(MinecraftServer server) {
        metricTickCounter = 0;
        playerTickCounter = 0;
        if (tracker == null) return;
        if (server != null) {
            List<String> dimensions = new ArrayList<>();
            for (ServerWorld world : server.getWorlds()) {
                dimensions.add(world.getRegistryKey().getValue().toString());
            }
            tracker.start(dimensions);
            recordMetricSample(server);
            captureAdminPlayers(server);
        } else {
            tracker.start();
        }
    }

    public void stop() {
        metricTickCounter = 0;
        playerTickCounter = 0;
        if (tracker != null) tracker.stop();
    }

    public void tick(MinecraftServer server) {
        if (tracker == null || server == null) return;
        playerTickCounter++;
        if (playerTickCounter >= PLAYER_SAMPLE_INTERVAL_TICKS) {
            playerTickCounter = 0;
            captureAdminPlayers(server);
        }
        metricTickCounter++;
        if (metricTickCounter >= METRIC_SAMPLE_INTERVAL_TICKS) {
            metricTickCounter = 0;
            recordMetricSample(server);
        }
    }

    public void onChunkLoad(ServerWorld world, WorldChunk chunk) {
        if (tracker == null || world == null || chunk == null) return;
        String dimId = world.getRegistryKey().getValue().toString();
        var pos = chunk.getPos();
        tracker.onChunkLoad(dimId, pos.x, pos.z);
    }

    public void onChunkUnload(ServerWorld world, WorldChunk chunk) {
        if (tracker == null || world == null || chunk == null) return;
        String dimId = world.getRegistryKey().getValue().toString();
        var pos = chunk.getPos();
        tracker.onChunkUnload(dimId, pos.x, pos.z);
    }

    private void recordMetricSample(MinecraftServer server) {
        double avgTickMs = server.getAverageNanosPerTick() / 1_000_000.0;
        double mspt = round1(avgTickMs);
        double tps = round1(Math.min(20.0, 1000.0 / Math.max(50.0, avgTickMs)));
        Runtime rt = Runtime.getRuntime();
        long ramUsedMb = (rt.totalMemory() - rt.freeMemory()) / (1024L * 1024L);
        long ramMaxMb = rt.maxMemory() / (1024L * 1024L);
        int onlineCount = server.getCurrentPlayerCount();

        List<ServerOpsTracker.PlayerObservation> players = List.of();
        if (tracker.playerSessionsEnabled()) {
            List<ServerOpsTracker.PlayerObservation> observations = new ArrayList<>();
            for (ServerPlayerEntity player : server.getPlayerManager().getPlayerList()) {
                var connection = player.networkHandler;
                if (connection == null) continue;
                observations.add(new ServerOpsTracker.PlayerObservation(
                    player.getUuid(),
                    connection,
                    connection::isConnectionOpen,
                    player.getEntityWorld().getRegistryKey().getValue().toString(),
                    connection.getLatency()
                ));
            }
            players = observations;
        }
        tracker.recordMetricSample(tps, mspt, ramUsedMb, ramMaxMb, onlineCount, players);
    }

    private void captureAdminPlayers(MinecraftServer server) {
        List<ServerPlayerEntity> playerList = new ArrayList<>(server.getPlayerManager().getPlayerList());
        playerList.sort(Comparator.comparing(p -> p.getName().getString().toLowerCase()));

        JsonArray arr = new JsonArray();
        PlayerAvatarManager avatars = this.avatarManager;
        for (ServerPlayerEntity player : playerList) {
            JsonObject pObj = new JsonObject();
            String uuidStr = player.getUuidAsString();
            pObj.addProperty("name", player.getName().getString());
            pObj.addProperty("uuid", uuidStr);
            if (avatars != null) {
                String avatarRev = avatars.getAvatarHash(uuidStr);
                if (avatarRev != null) {
                    pObj.addProperty("avatarRev", avatarRev);
                }
            }
            pObj.addProperty("dimension", player.getEntityWorld().getRegistryKey().getValue().toString());
            pObj.addProperty("x", round1(player.getX()));
            pObj.addProperty("y", round1(player.getY()));
            pObj.addProperty("z", round1(player.getZ()));
            pObj.addProperty("health", round1(player.getHealth()));
            pObj.addProperty("maxHealth", round1(player.getMaxHealth()));
            pObj.addProperty("food", player.getHungerManager().getFoodLevel());
            pObj.addProperty("xpLevel", player.experienceLevel);
            pObj.addProperty("gamemode", player.interactionManager.getGameMode().asString());
            pObj.addProperty("ping", player.networkHandler != null ? player.networkHandler.getLatency() : 0);
            pObj.addProperty("mainHand", formatItemStack(player.getMainHandStack()));
            pObj.addProperty("offHand", formatItemStack(player.getOffHandStack()));

            JsonArray armorArr = new JsonArray();
            for (EquipmentSlot slot : ARMOR_SLOTS) {
                armorArr.add(formatItemStack(player.getEquippedStack(slot)));
            }
            pObj.add("armor", armorArr);
            arr.add(pObj);
        }
        tracker.setAdminPlayers(arr);
    }

    private static String formatItemStack(ItemStack stack) {
        if (stack == null || stack.isEmpty()) {
            return "";
        }
        return stack.getName().getString();
    }

    private static double round1(double value) {
        return Math.round(value * 10.0) / 10.0;
    }
}
