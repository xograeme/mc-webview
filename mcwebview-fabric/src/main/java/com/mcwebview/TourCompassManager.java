package com.mcwebview;

import net.minecraft.entity.boss.BossBar;
import net.minecraft.entity.boss.ServerBossBar;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.text.Text;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Live in-game tour/hunt compass feedback. Enrolled players default to the
 * ActionBar and can switch to a persistent BossBar or turn the compass off.
 */
final class TourCompassManager {
    enum Mode { ACTIONBAR, BOSSBAR, OFF }

    private final Map<UUID, Mode> modes = new HashMap<>();
    private final Map<UUID, ServerBossBar> bossBars = new HashMap<>();

    Mode getMode(UUID playerId) {
        if (playerId == null) {
            return Mode.ACTIONBAR;
        }
        return modes.getOrDefault(playerId, Mode.ACTIONBAR);
    }

    void setMode(ServerPlayerEntity player, Mode mode) {
        if (player == null) {
            return;
        }
        Mode next = mode == null ? Mode.ACTIONBAR : mode;
        modes.put(player.getUuid(), next);
        if (next != Mode.BOSSBAR) {
            removeBossBar(player.getUuid(), player);
        }
    }

    void tick(MinecraftServer server, CommunityHub community) {
        if (server == null || community == null || server.getPlayerManager() == null) {
            return;
        }
        for (ServerPlayerEntity player : server.getPlayerManager().getPlayerList()) {
            UUID playerId = player.getUuid();
            List<TourChecklist.Projection> projections =
                community.activeChecklistsForPlayer(player.getUuidAsString());
            TourChecklist.Projection active = null;
            if (projections != null) {
                for (TourChecklist.Projection projection : projections) {
                    if (projection != null && !projection.completed()) {
                        active = projection;
                        break;
                    }
                }
            }
            if (active == null) {
                removeBossBar(playerId, player);
                continue;
            }
            Mode mode = getMode(playerId);
            if (mode == Mode.OFF) {
                removeBossBar(playerId, player);
                continue;
            }
            String dimId = player.getEntityWorld().getRegistryKey().getValue().toString();
            String text = TourChecklist.formatCompassActionBar(active, dimId, player.getX(), player.getZ());
            if (text == null || text.isBlank()) {
                removeBossBar(playerId, player);
                continue;
            }
            float pct = TourChecklist.progressFraction(active);
            if (mode == Mode.ACTIONBAR) {
                removeBossBar(playerId, player);
                player.sendMessage(Text.literal(text), true);
            } else {
                BossBar.Color color = active.huntMode() ? BossBar.Color.PURPLE : BossBar.Color.GREEN;
                ServerBossBar bar = bossBars.get(playerId);
                if (bar == null) {
                    bar = new ServerBossBar(Text.literal(text), color, BossBar.Style.PROGRESS);
                    bossBars.put(playerId, bar);
                }
                bar.setName(Text.literal(text));
                bar.setPercent(pct);
                bar.setColor(color);
                if (!bar.getPlayers().contains(player)) {
                    bar.addPlayer(player);
                }
            }
        }
    }

    void onDisconnect(ServerPlayerEntity player) {
        if (player == null) {
            return;
        }
        removeBossBar(player.getUuid(), player);
    }

    void stop() {
        for (ServerBossBar bar : bossBars.values()) {
            bar.clearPlayers();
        }
        bossBars.clear();
        modes.clear();
    }

    private void removeBossBar(UUID playerId, ServerPlayerEntity player) {
        ServerBossBar bar = bossBars.remove(playerId);
        if (bar == null) {
            return;
        }
        if (player != null) {
            bar.removePlayer(player);
        }
        bar.clearPlayers();
    }
}
