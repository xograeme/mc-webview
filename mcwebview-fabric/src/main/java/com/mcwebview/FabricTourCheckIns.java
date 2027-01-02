package com.mcwebview;

import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.text.Text;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Fabric/Minecraft adapter for loader-neutral automatic tour check-ins.
 * Call {@link #tick(MinecraftServer, CommunityHub)} from the existing
 * update-interval gate (config.updateIntervalTicks) to preserve cadence.
 */
public final class FabricTourCheckIns {
    private FabricTourCheckIns() {}

    public static Map<String, List<String>> tick(MinecraftServer server, CommunityHub community) {
        if (server == null || community == null || server.getPlayerManager() == null) {
            return Map.of();
        }
        OnlinePlayers players = new OnlinePlayers(server);
        Map<String, List<String>> feedback = community.tickTourCheckIns(players::samples);
        if (feedback.isEmpty()) {
            return feedback;
        }
        Map<String, ServerPlayerEntity> playersByUuid = players.byUuid();
        for (Map.Entry<String, List<String>> entry : feedback.entrySet()) {
            ServerPlayerEntity player = playersByUuid.get(entry.getKey());
            if (player != null) {
                for (String msg : entry.getValue()) {
                    player.sendMessage(Text.literal(msg), false);
                }
            }
        }
        return feedback;
    }

    private static final class OnlinePlayers {
        private final MinecraftServer server;
        private Map<String, ServerPlayerEntity> playersByUuid;
        private List<TourProgressStore.PlayerSample> samples;

        OnlinePlayers(MinecraftServer server) {
            this.server = server;
        }

        List<TourProgressStore.PlayerSample> samples() {
            if (samples == null) {
                collect();
            }
            return samples;
        }

        Map<String, ServerPlayerEntity> byUuid() {
            if (playersByUuid == null) {
                collect();
            }
            return playersByUuid;
        }

        private void collect() {
            Map<String, ServerPlayerEntity> byUuid = new LinkedHashMap<>();
            List<TourProgressStore.PlayerSample> list = new ArrayList<>();
            List<ServerPlayerEntity> playerList = server.getPlayerManager() == null
                ? null
                : server.getPlayerManager().getPlayerList();
            if (playerList != null) {
                for (ServerPlayerEntity player : playerList) {
                    if (player == null) {
                        continue;
                    }
                    String uuid = player.getUuidAsString();
                    byUuid.put(uuid, player);
                    list.add(new TourProgressStore.PlayerSample(
                        uuid,
                        player.getName().getString(),
                        player.getEntityWorld().getRegistryKey().getValue().toString(),
                        player.getX(),
                        player.getZ()
                    ));
                }
            }
            this.playersByUuid = byUuid;
            this.samples = list;
        }
    }
}
