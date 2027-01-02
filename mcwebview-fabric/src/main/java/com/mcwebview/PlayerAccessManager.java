package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.minecraft.server.BannedPlayerEntry;
import net.minecraft.server.BannedPlayerList;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.PlayerConfigEntry;
import net.minecraft.server.PlayerManager;
import net.minecraft.server.Whitelist;
import net.minecraft.server.WhitelistEntry;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.text.Text;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.LinkedHashSet;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Supplier;

/**
 * Admin-only whitelist / blacklist management on top of the vanilla player list
 * APIs. All reads and mutations run on the Minecraft server thread.
 */
public final class PlayerAccessManager implements HttpPlatform.PlayerAccess {
    public static final String DEFAULT_BAN_REASON = "Blocked via MC WebView Admin";
    private static final String BAN_SOURCE = "MC WebView Admin";
    private static final int MAX_NAME_LENGTH = 64;
    private static final int MAX_REASON_LENGTH = 512;
    private static final long SERVER_ACTION_TIMEOUT_SECONDS = 15L;

    private record AccessEntry(String name, String uuid) {}
    private record RecentPlayerInfo(
        String name,
        String uuid,
        boolean online,
        long lastSeen,
        String dimension
    ) {}
    private record Target(String uuid, String name) {}

    private final ServerStateSnapshotter snapshotter;
    private volatile MinecraftServer server;

    public PlayerAccessManager(ServerStateSnapshotter snapshotter) {
        this(snapshotter, null);
    }

    public PlayerAccessManager(ServerStateSnapshotter snapshotter, MinecraftServer server) {
        this.snapshotter = snapshotter;
        this.server = server;
    }

    public void setMinecraftServer(MinecraftServer server) {
        this.server = server;
    }

    public boolean isAvailable() {
        return server != null;
    }

    public JsonObject getAccessJson() {
        return onServerThread(this::buildAccessJson);
    }

    public JsonObject handleAction(JsonObject body) {
        if (body == null) {
            throw new IllegalArgumentException("Request body must be a JSON object");
        }
        String action = requireStringField(body, "action").trim();
        if (action.isEmpty()) {
            throw new IllegalArgumentException("Field 'action' is required");
        }
        return onServerThread(mc -> applyAction(mc, action, body));
    }

    private JsonObject onServerThread(java.util.function.Function<MinecraftServer, JsonObject> action) {
        MinecraftServer mc = this.server;
        if (mc == null) {
            throw new IllegalStateException("Minecraft server not ready");
        }
        if (mc.isOnThread()) {
            return action.apply(mc);
        }
        CompletableFuture<JsonObject> future;
        try {
            Supplier<JsonObject> supplier = () -> action.apply(mc);
            future = mc.submit(supplier);
        } catch (RuntimeException e) {
            throw new IllegalStateException("Minecraft server not ready", e);
        }
        try {
            return future.get(SERVER_ACTION_TIMEOUT_SECONDS, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted while waiting for the Minecraft server");
        } catch (ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof IllegalArgumentException iae) {
                throw iae;
            }
            if (cause instanceof IllegalStateException ise) {
                throw ise;
            }
            throw new IllegalStateException(
                "Minecraft server action failed: " + (cause != null ? cause.getMessage() : "unknown"),
                cause
            );
        } catch (TimeoutException e) {
            throw new IllegalStateException("Timed out waiting for the Minecraft server");
        }
    }

    private JsonObject applyAction(MinecraftServer mc, String action, JsonObject body) {
        PlayerManager playerManager = mc.getPlayerManager();
        if (playerManager == null) {
            throw new IllegalStateException("Minecraft server not ready");
        }
        switch (action) {
            case "setWhitelistEnabled" -> {
                boolean enabled = requireBooleanField(body, "enabled");
                mc.setUseAllowlist(enabled);
                if (enabled) {
                    mc.kickNonWhitelistedPlayers();
                }
            }
            case "whitelistAdd" -> {
                Target target = resolveTarget(mc, playerManager, body, true);
                Whitelist whitelist = playerManager.getWhitelist();
                whitelist.add(new WhitelistEntry(configEntry(target)));
            }
            case "whitelistRemove" -> {
                Target target = resolveTarget(mc, playerManager, body, true);
                playerManager.getWhitelist().remove(configEntry(target));
            }
            case "blacklistAdd" -> {
                Target target = resolveTarget(mc, playerManager, body, false);
                String reason = parseReason(body);
                BannedPlayerList banList = playerManager.getUserBanList();
                BannedPlayerEntry entry = new BannedPlayerEntry(
                    configEntry(target),
                    new Date(),
                    BAN_SOURCE,
                    null,
                    reason
                );
                banList.add(entry);
                ServerPlayerEntity online = findOnlinePlayer(playerManager, target);
                if (online != null && online.networkHandler != null) {
                    online.networkHandler.disconnect(
                        Text.literal("You are banned from this server.\nReason: " + reason)
                    );
                }
            }
            case "blacklistRemove" -> {
                Target target = resolveTarget(mc, playerManager, body, false);
                playerManager.getUserBanList().remove(configEntry(target));
            }
            default -> throw new IllegalArgumentException("Unknown access action: " + action);
        }
        return buildAccessJson(mc);
    }

    private JsonObject buildAccessJson(MinecraftServer mc) {
        PlayerManager playerManager = mc.getPlayerManager();
        if (playerManager == null) {
            throw new IllegalStateException("Minecraft server not ready");
        }

        List<AccessEntry> whitelistEntries = new ArrayList<>();
        Set<String> whitelistedUuids = new LinkedHashSet<>();
        for (WhitelistEntry entry : playerManager.getWhitelist().values()) {
            if (entry == null || entry.getKey() == null) {
                continue;
            }
            PlayerConfigEntry key = entry.getKey();
            if (key.id() == null) {
                continue;
            }
            String uuid = key.id().toString();
            String name = key.name() == null ? "" : key.name();
            whitelistEntries.add(new AccessEntry(name, uuid));
            whitelistedUuids.add(uuid.toLowerCase(Locale.ROOT));
        }
        whitelistEntries.sort(Comparator
            .comparing((AccessEntry e) -> e.name().toLowerCase(Locale.ROOT))
            .thenComparing(AccessEntry::uuid));

        List<AccessEntryWithReason> blacklistEntries = new ArrayList<>();
        Set<String> blacklistedUuids = new LinkedHashSet<>();
        Date now = new Date();
        for (BannedPlayerEntry entry : playerManager.getUserBanList().values()) {
            if (entry == null || entry.getKey() == null) {
                continue;
            }
            PlayerConfigEntry key = entry.getKey();
            if (key.id() == null) {
                continue;
            }
            if (entry.getExpiryDate() != null && !entry.getExpiryDate().after(now)) {
                continue;
            }
            String uuid = key.id().toString();
            String name = key.name() == null ? "" : key.name();
            String reason = entry.getReason() == null ? "" : entry.getReason();
            blacklistedUuids.add(uuid.toLowerCase(Locale.ROOT));
            blacklistEntries.add(new AccessEntryWithReason(name, uuid, reason));
        }
        blacklistEntries.sort(Comparator
            .comparing((AccessEntryWithReason e) -> e.name().toLowerCase(Locale.ROOT))
            .thenComparing(AccessEntryWithReason::uuid));

        JsonObject root = new JsonObject();
        root.addProperty("whitelistEnabled", mc.getUseAllowlist());

        JsonArray whitelistArr = new JsonArray();
        for (AccessEntry entry : whitelistEntries) {
            JsonObject obj = new JsonObject();
            obj.addProperty("name", entry.name());
            obj.addProperty("uuid", entry.uuid());
            whitelistArr.add(obj);
        }
        root.add("whitelist", whitelistArr);

        JsonArray blacklistArr = new JsonArray();
        for (AccessEntryWithReason entry : blacklistEntries) {
            JsonObject obj = new JsonObject();
            obj.addProperty("name", entry.name());
            obj.addProperty("uuid", entry.uuid());
            obj.addProperty("reason", entry.reason());
            blacklistArr.add(obj);
        }
        root.add("blacklist", blacklistArr);

        JsonArray recentArr = new JsonArray();
        for (RecentPlayerInfo recent : collectRecentPlayers(playerManager)) {
            JsonObject obj = new JsonObject();
            obj.addProperty("name", recent.name());
            obj.addProperty("uuid", recent.uuid());
            obj.addProperty("online", recent.online());
            obj.addProperty("lastSeen", recent.lastSeen());
            obj.addProperty("dimension", recent.dimension());
            obj.addProperty(
                "whitelisted",
                whitelistedUuids.contains(recent.uuid().toLowerCase(Locale.ROOT))
            );
            obj.addProperty(
                "blacklisted",
                blacklistedUuids.contains(recent.uuid().toLowerCase(Locale.ROOT))
            );
            recentArr.add(obj);
        }
        root.add("recentPlayers", recentArr);
        return root;
    }

    private List<RecentPlayerInfo> collectRecentPlayers(PlayerManager playerManager) {
        Map<String, RecentPlayerInfo> byUuid = new LinkedHashMap<>();
        if (snapshotter != null) {
            List<ServerStateSnapshotter.OfflinePlayer> recent = snapshotter.getRecentPlayers();
            if (recent != null) {
                for (ServerStateSnapshotter.OfflinePlayer op : recent) {
                    if (op == null || op.uuid() == null || op.uuid().isBlank()) {
                        continue;
                    }
                    String uuid = normalizeUuid(op.uuid());
                    if (uuid == null) {
                        uuid = op.uuid().trim().toLowerCase(Locale.ROOT);
                    }
                    String name = op.name() == null ? "" : op.name();
                    String dimension = op.dimension() == null || op.dimension().isBlank()
                        ? "minecraft:overworld"
                        : op.dimension();
                    byUuid.put(uuid, new RecentPlayerInfo(
                        name,
                        uuid,
                        false,
                        Math.max(0L, op.lastSeen()),
                        dimension
                    ));
                }
            }
        }

        long now = System.currentTimeMillis();
        for (ServerPlayerEntity player : playerManager.getPlayerList()) {
            if (player == null) {
                continue;
            }
            String rawUuid = player.getUuidAsString();
            String uuid = normalizeUuid(rawUuid);
            if (uuid == null) {
                uuid = rawUuid;
            }
            RecentPlayerInfo existing = byUuid.get(uuid);
            long lastSeen = existing != null && existing.lastSeen() > 0 ? existing.lastSeen() : now;
            String name = player.getName() != null ? player.getName().getString() : "";
            String dimension = player.getEntityWorld() != null
                ? player.getEntityWorld().getRegistryKey().getValue().toString()
                : "minecraft:overworld";
            byUuid.put(uuid, new RecentPlayerInfo(name, uuid, true, lastSeen, dimension));
        }

        List<RecentPlayerInfo> result = new ArrayList<>(byUuid.values());
        result.sort(Comparator
            .comparingLong(RecentPlayerInfo::lastSeen).reversed()
            .thenComparing((a, b) -> Boolean.compare(b.online(), a.online()))
            .thenComparing(r -> r.name().toLowerCase(Locale.ROOT))
            .thenComparing(RecentPlayerInfo::uuid));
        return result;
    }

    private Target resolveTarget(
        MinecraftServer mc,
        PlayerManager playerManager,
        JsonObject body,
        boolean preferWhitelist
    ) {
        String name = requireName(body);
        String uuid = optionalUuid(body);
        if (uuid == null) {
            uuid = findUuidByName(mc, playerManager, name, preferWhitelist);
        }
        if (uuid == null) {
            uuid = UUID.nameUUIDFromBytes(
                ("OfflinePlayer:" + name).getBytes(StandardCharsets.UTF_8)
            ).toString();
        }
        return new Target(uuid, name);
    }

    private String findUuidByName(
        MinecraftServer mc,
        PlayerManager playerManager,
        String name,
        boolean preferWhitelist
    ) {
        String found = preferWhitelist
            ? findInWhitelist(playerManager, name)
            : findInBlacklist(playerManager, name);
        if (found != null) {
            return found;
        }
        for (ServerPlayerEntity player : playerManager.getPlayerList()) {
            if (player == null || player.getName() == null) {
                continue;
            }
            if (name.equalsIgnoreCase(player.getName().getString())) {
                String uuid = normalizeUuid(player.getUuidAsString());
                if (uuid != null) {
                    return uuid;
                }
            }
        }
        found = preferWhitelist
            ? findInBlacklist(playerManager, name)
            : findInWhitelist(playerManager, name);
        if (found != null) {
            return found;
        }
        if (snapshotter != null) {
            for (ServerStateSnapshotter.OfflinePlayer op : snapshotter.getRecentPlayers()) {
                if (op != null && op.name() != null && name.equalsIgnoreCase(op.name())) {
                    String uuid = normalizeUuid(op.uuid());
                    if (uuid != null) {
                        return uuid;
                    }
                }
            }
        }
        return null;
    }

    private static String findInWhitelist(PlayerManager playerManager, String name) {
        for (WhitelistEntry entry : playerManager.getWhitelist().values()) {
            if (entry == null || entry.getKey() == null || entry.getKey().id() == null) {
                continue;
            }
            PlayerConfigEntry key = entry.getKey();
            if (key.name() != null && name.equalsIgnoreCase(key.name())) {
                return key.id().toString();
            }
        }
        return null;
    }

    private static String findInBlacklist(PlayerManager playerManager, String name) {
        for (BannedPlayerEntry entry : playerManager.getUserBanList().values()) {
            if (entry == null || entry.getKey() == null || entry.getKey().id() == null) {
                continue;
            }
            PlayerConfigEntry key = entry.getKey();
            if (key.name() != null && name.equalsIgnoreCase(key.name())) {
                return key.id().toString();
            }
        }
        return null;
    }

    private static ServerPlayerEntity findOnlinePlayer(PlayerManager playerManager, Target target) {
        ServerPlayerEntity online = null;
        try {
            online = playerManager.getPlayer(UUID.fromString(target.uuid()));
        } catch (IllegalArgumentException ignored) {
            // Fall through to name lookup.
        }
        if (online == null && target.name() != null && !target.name().isBlank()) {
            online = playerManager.getPlayer(target.name());
        }
        return online;
    }

    private static String requireName(JsonObject body) {
        String raw = requireStringField(body, "name");
        String name = raw.trim();
        if (name.isEmpty()) {
            throw new IllegalArgumentException("Field 'name' is required");
        }
        if (name.length() > MAX_NAME_LENGTH) {
            throw new IllegalArgumentException("Player name is too long");
        }
        if (name.chars().anyMatch(ch -> ch < 0x20 || ch == 0x7f)) {
            throw new IllegalArgumentException("Player name contains invalid characters");
        }
        return name;
    }

    private static String optionalUuid(JsonObject body) {
        if (!body.has("uuid") || body.get("uuid").isJsonNull()) {
            return null;
        }
        JsonElement el = body.get("uuid");
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isString()) {
            throw new IllegalArgumentException("Field 'uuid' must be a string");
        }
        String raw = el.getAsString();
        if (raw.isBlank()) {
            throw new IllegalArgumentException("Field 'uuid' must not be empty");
        }
        String normalized = normalizeUuid(raw);
        if (normalized == null) {
            throw new IllegalArgumentException("Invalid player UUID");
        }
        return normalized;
    }

    private static String parseReason(JsonObject body) {
        if (!body.has("reason") || body.get("reason").isJsonNull()) {
            return DEFAULT_BAN_REASON;
        }
        JsonElement el = body.get("reason");
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isString()) {
            throw new IllegalArgumentException("Field 'reason' must be a string");
        }
        String reason = el.getAsString().trim();
        if (reason.isEmpty()) {
            return DEFAULT_BAN_REASON;
        }
        if (reason.length() > MAX_REASON_LENGTH) {
            throw new IllegalArgumentException(
                "Field 'reason' must be at most " + MAX_REASON_LENGTH + " characters"
            );
        }
        return reason;
    }

    private static boolean requireBooleanField(JsonObject body, String key) {
        JsonElement el = body.get(key);
        if (el == null || !el.isJsonPrimitive() || !el.getAsJsonPrimitive().isBoolean()) {
            throw new IllegalArgumentException("Field '" + key + "' must be a boolean");
        }
        return el.getAsBoolean();
    }

    private static String requireStringField(JsonObject body, String key) {
        if (!body.has(key) || body.get(key).isJsonNull()) {
            throw new IllegalArgumentException("Field '" + key + "' is required");
        }
        JsonElement el = body.get(key);
        if (!el.isJsonPrimitive() || !el.getAsJsonPrimitive().isString()) {
            throw new IllegalArgumentException("Field '" + key + "' must be a string");
        }
        return el.getAsString();
    }

    private static String normalizeUuid(String raw) {
        return PlayerAvatarManager.normalizeUuid(raw);
    }

    private static PlayerConfigEntry configEntry(Target target) {
        return new PlayerConfigEntry(UUID.fromString(target.uuid()), target.name());
    }

    private static final class AccessEntryWithReason {
        private final String name;
        private final String uuid;
        private final String reason;

        private AccessEntryWithReason(String name, String uuid, String reason) {
            this.name = name;
            this.uuid = uuid;
            this.reason = reason;
        }

        String name() {
            return name;
        }

        String uuid() {
            return uuid;
        }

        String reason() {
            return reason;
        }
    }
}
