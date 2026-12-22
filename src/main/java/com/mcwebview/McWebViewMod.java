package com.mcwebview;

import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.arguments.StringArgumentType;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.fabricmc.fabric.api.entity.event.v1.ServerLivingEntityEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerChunkEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.fabric.api.message.v1.ServerMessageEvents;
import net.fabricmc.fabric.api.networking.v1.ServerPlayConnectionEvents;
import net.fabricmc.fabric.api.entity.event.v1.ServerEntityWorldChangeEvents;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.server.command.CommandManager;
import net.minecraft.server.command.ServerCommandSource;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.text.Text;
import net.minecraft.text.TranslatableTextContent;
import net.minecraft.util.math.BlockPos;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class McWebViewMod implements ModInitializer {
    public static final String MOD_ID = "mcwebview";
    private static final Logger LOGGER = LoggerFactory.getLogger(MOD_ID);

    private WebViewConfig config;
    private ServerStateSnapshotter snapshotter;
    private TerrainTileManager tileManager;
    private PinStore pinStore;
    private CommunityHub community;
    private TourProgressStore tourProgress;
    private ActivityTracker activityTracker;
    private ServerOpsTracker opsTracker;
    private DiscordWebhookBridge discordBridge;
    private PlayerAvatarManager avatarManager;
    private PlayerAccessManager playerAccessManager;
    private WebViewHttpServer httpServer;
    private DiscordGatewayBridge gatewayBridge;
    private int tickCounter = 0;

    @Override
    public void onInitialize() {
        Path configPath = getConfigPath();
        this.config = WebViewConfig.load(configPath);
        this.snapshotter = new ServerStateSnapshotter();
        this.tileManager = new TerrainTileManager();
        this.pinStore = new PinStore();
        this.community = new CommunityHub();
        this.tourProgress = new TourProgressStore();
        this.activityTracker = new ActivityTracker();
        this.opsTracker = new ServerOpsTracker();
        this.opsTracker.setTerrainManager(tileManager);
        this.discordBridge = new DiscordWebhookBridge();
        this.gatewayBridge = new DiscordGatewayBridge();
        this.avatarManager = new PlayerAvatarManager();
        this.playerAccessManager = new PlayerAccessManager(snapshotter);
        this.opsTracker.setAvatarManager(avatarManager);
        this.discordBridge.setAvatarManager(avatarManager);
        this.httpServer = new WebViewHttpServer(snapshotter, tileManager, pinStore, opsTracker, discordBridge, avatarManager, community, tourProgress, playerAccessManager);

        ServerLifecycleEvents.SERVER_STARTED.register(server -> {
            this.config = WebViewConfig.load(getConfigPath());
            this.tickCounter = 0;
            tileManager.start(server);
            pinStore.start(server);
            community.start(server);
            tourProgress.start(server);
            activityTracker.start(server);
            avatarManager.start(server);
            opsTracker.start(server);
            discordBridge.start(this.config);
            community.startNotifications(discordBridge);
            gatewayBridge.start(server, activityTracker, this.config);
            snapshotter.loadLastSeen(server.getSavePath(net.minecraft.util.WorldSavePath.ROOT).resolve("mcwebview-lastseen.json"));
            playerAccessManager.setMinecraftServer(server);
            httpServer.setMinecraftServer(server);
            snapshotter.capture(server, this.config, tileManager, pinStore, activityTracker, avatarManager);
            try {
                httpServer.start(this.config);
            } catch (IOException e) {
                LOGGER.error(
                    "Failed to start MC WebView HTTP server on {}:{}. Check if the port is already in use.",
                    this.config.host,
                    this.config.port,
                    e
                );
            }
            discordBridge.sendServerLifecycle(resolveServerName(server), true);
        });

        ServerLifecycleEvents.SERVER_STOPPING.register(server -> {
            if (server.getPlayerManager() != null) {
                for (ServerPlayerEntity p : server.getPlayerManager().getPlayerList()) {
                    snapshotter.recordLastSeen(p);
                }
            }
            discordBridge.sendServerLifecycle(resolveServerName(server), false);
            playerAccessManager.setMinecraftServer(null);
            httpServer.setMinecraftServer(null);
            httpServer.stop();
            tileManager.stop();
            pinStore.stop();
            community.stop();
            tourProgress.stop();
            activityTracker.stop();
            opsTracker.stop();
            avatarManager.stop();
            discordBridge.stop();
            gatewayBridge.stop();
            LOGGER.info("MC WebView HTTP server and terrain renderer stopped.");
        });

        ServerPlayConnectionEvents.JOIN.register((handler, sender, server) -> {
            opsTracker.incidents.joined();
            ServerPlayerEntity player = handler.getPlayer();
            if (opsTracker.playerSessions.enabled()) {
                opsTracker.playerSessions.joined(player.getUuid(), handler, System.currentTimeMillis(),
                    player.getEntityWorld().getRegistryKey().getValue().toString());
            }
            avatarManager.observePlayer(player);
            snapshotter.recordLastSeen(player);
            if (config.enableActivityFeed) {
                activityTracker.recordJoin(player);
            }
            boolean inManager = server.getPlayerManager() != null
                && server.getPlayerManager().getPlayer(player.getUuid()) != null;
            int onlineCount = computePostEventPlayerCount(server.getCurrentPlayerCount(), inManager, true);
            discordBridge.sendJoinLeave(
                player.getName().getString(),
                player.getUuidAsString(),
                true,
                onlineCount,
                server.getMaxPlayerCount()
            );
        });

        ServerPlayConnectionEvents.DISCONNECT.register((handler, server) -> {
            ServerPlayerEntity player = handler.getPlayer();
            if (opsTracker.playerSessions.enabled()) opsTracker.playerSessions.disconnected(player.getUuid(), handler);
            snapshotter.recordLastSeen(player);
            if (config.enableActivityFeed) {
                activityTracker.recordLeave(player);
            }
            // DISCONNECT can fire on Netty IO thread before PlayerManager.remove; avoid unsynchronized map read off-thread.
            boolean inManager = !server.isOnThread()
                || (server.getPlayerManager() != null && server.getPlayerManager().getPlayer(player.getUuid()) != null);
            int onlineCount = computePostEventPlayerCount(server.getCurrentPlayerCount(), inManager, false);
            discordBridge.sendJoinLeave(
                player.getName().getString(),
                player.getUuidAsString(),
                false,
                onlineCount,
                server.getMaxPlayerCount()
            );
        });

        ServerEntityWorldChangeEvents.AFTER_PLAYER_CHANGE_WORLD.register((player, origin, destination) -> {
            if (opsTracker.playerSessions.enabled()) {
                opsTracker.playerSessions.changedDimension(player.getUuid(), player.networkHandler,
                    System.currentTimeMillis(), destination.getRegistryKey().getValue().toString());
            }
        });

        ServerMessageEvents.CHAT_MESSAGE.register((message, sender, params) -> {
            String content = message.getContent().getString();
            if (config.enableActivityFeed) {
                activityTracker.recordChat(sender, content);
            }
            discordBridge.sendChat(sender.getName().getString(), sender.getUuidAsString(), content);
        });

        ServerMessageEvents.GAME_MESSAGE.register((server, message, overlay) -> {
            if (!overlay
                && message.getContent() instanceof TranslatableTextContent translatable
                && translatable.getKey().startsWith("chat.type.advancement.")) {
                String advPlayerName = "";
                if (translatable.getArgs().length > 0) {
                    Object first = translatable.getArgs()[0];
                    advPlayerName = (first instanceof Text argText) ? argText.getString() : String.valueOf(first);
                }
                ServerPlayerEntity advPlayer = !advPlayerName.isBlank()
                    ? server.getPlayerManager().getPlayer(advPlayerName)
                    : null;
                String advUuid = advPlayer != null
                    ? advPlayer.getUuidAsString()
                    : avatarManager.resolveUuidByName(advPlayerName);
                if (config.enableActivityFeed) {
                    activityTracker.recordAdvancement(message, advUuid);
                }
                discordBridge.sendAdvancement(advPlayerName, advUuid, message.getString());
            }
        });

        ServerLivingEntityEvents.AFTER_DEATH.register((entity, damageSource) -> {
            if (entity instanceof ServerPlayerEntity player) {
                String deathMsg = damageSource.getDeathMessage(player).getString();
                if (config.enableActivityFeed) {
                    activityTracker.recordDeath(player, deathMsg);
                }
                BlockPos pos = player.getBlockPos();
                discordBridge.sendDeath(
                    player.getName().getString(),
                    player.getUuidAsString(),
                    deathMsg,
                    player.getEntityWorld().getRegistryKey().getValue().toString(),
                    pos.getX(),
                    pos.getY(),
                    pos.getZ()
                );
            }
        });

        ServerChunkEvents.CHUNK_LOAD.register((world, chunk) -> {
            tileManager.onChunkLoad(world, chunk, this.config);
            opsTracker.onChunkLoad(world, chunk);
        });

        ServerChunkEvents.CHUNK_UNLOAD.register((world, chunk) ->
            opsTracker.onChunkUnload(world, chunk)
        );

        ServerTickEvents.END_SERVER_TICK.register(server -> {
            tileManager.tick(server, config);
            activityTracker.tick(server, config);
            opsTracker.tick(server);
            tickCounter++;
            if (tickCounter >= config.updateIntervalTicks) {
                tickCounter = 0;
                tourProgress.tickCheckIns(server, community, pinStore);
                snapshotter.capture(server, config, tileManager, pinStore, activityTracker, avatarManager);
            }
        });

        CommandRegistrationCallback.EVENT.register((dispatcher, registryAccess, environment) -> {
            dispatcher.register(CommandManager.literal("webview")
                .requires(CommandManager.requirePermissionLevel(CommandManager.GAMEMASTERS_CHECK))
                .then(CommandManager.literal("status").executes(ctx -> {
                    String status = httpServer.isRunning()
                        ? "MC WebView running at " + httpServer.getBoundAddress()
                            + " | Terrain: " + (config.enableTerrain ? "ON" : "OFF")
                            + " (" + tileManager.getTotalTileCount() + " region tiles, "
                            + tileManager.getQueuedChunkCount() + " chunks queued)"
                            + " | Pins: " + pinStore.size()
                            + " | Discord: " + (discordBridge.isConfigured() ? "ON" : "OFF")
                            + " | Discord Relay: " + (gatewayBridge.isConnected() ? "ON" : (gatewayBridge.isConfigured() ? "CONNECTING" : "OFF"))
                        : "MC WebView HTTP server is NOT running (check server logs).";
                    ctx.getSource().sendFeedback(() -> Text.literal(status), false);
                    return 1;
                }))
                .then(CommandManager.literal("reload").executes(ctx -> {
                    this.config = WebViewConfig.load(getConfigPath());
                    discordBridge.updateConfig(this.config);
                    gatewayBridge.updateConfig(this.config);
                    snapshotter.capture(ctx.getSource().getServer(), this.config, tileManager, pinStore, activityTracker, avatarManager);
                    try {
                        httpServer.start(this.config);
                        ctx.getSource().sendFeedback(
                            () -> Text.literal("MC WebView reloaded and listening on " + httpServer.getBoundAddress()),
                            true
                        );
                        return 1;
                    } catch (IOException e) {
                        LOGGER.error("Failed to reload MC WebView HTTP server", e);
                        ctx.getSource().sendError(Text.literal("Failed to restart MC WebView: " + e.getMessage()));
                        return 0;
                    }
                }))
                .then(CommandManager.literal("discord")
                    .then(CommandManager.literal("test").executes(ctx -> {
                        if (!discordBridge.sendTestMessage(resolveServerName(ctx.getSource().getServer()))) {
                            ctx.getSource().sendError(Text.literal(
                                "Discord webhook URL is not configured or invalid in config/mcwebview.json."
                            ));
                            return 0;
                        }
                        ctx.getSource().sendFeedback(() -> Text.literal("Queued test embed to Discord webhook."), true);
                        return 1;
                    }))
                )
                .then(CommandManager.literal("render")
                    .executes(ctx -> startRadiusRender(ctx.getSource(), 16))
                    .then(CommandManager.literal("world").executes(ctx -> startWorldRender(ctx.getSource())))
                    .then(CommandManager.literal("reset").executes(ctx -> startResetRender(ctx.getSource())))
                    .then(CommandManager.literal("stop").executes(ctx -> {
                        int cleared;
                        try {
                            cleared = tileManager.pauseRendering();
                        } catch (IOException ex) {
                            ctx.getSource().sendError(Text.literal("Could not save the render pause."));
                            return 0;
                        }
                        ctx.getSource().sendFeedback(
                            () -> Text.literal("Rendering paused. Cleared " + cleared + " queued chunks. Start a render to resume."),
                            true
                        );
                        return 1;
                    }))
                    .then(CommandManager.argument("radiusChunks", IntegerArgumentType.integer(1, 128))
                        .executes(ctx -> startRadiusRender(
                            ctx.getSource(),
                            IntegerArgumentType.getInteger(ctx, "radiusChunks")
                        ))
                    )
                )
            );

            dispatcher.register(CommandManager.literal("pin")
                .then(CommandManager.literal("add")
                    .then(CommandManager.argument("category", StringArgumentType.word())
                        .suggests((ctx, builder) -> {
                            for (String cat : PinStore.CATEGORIES) {
                                builder.suggest(cat);
                            }
                            return builder.buildFuture();
                        })
                        .then(CommandManager.argument("name", StringArgumentType.greedyString())
                            .executes(ctx -> handlePinAdd(
                                ctx.getSource(),
                                StringArgumentType.getString(ctx, "category"),
                                StringArgumentType.getString(ctx, "name"),
                                0
                            ))
                        )
                    )
                )
                .then(CommandManager.literal("area")
                    .then(CommandManager.argument("category", StringArgumentType.word())
                        .suggests((ctx, builder) -> {
                            for (String cat : PinStore.CATEGORIES) {
                                builder.suggest(cat);
                            }
                            return builder.buildFuture();
                        })
                        .then(CommandManager.argument("radius", IntegerArgumentType.integer(PinStore.MIN_AREA_RADIUS, PinStore.MAX_AREA_RADIUS))
                            .then(CommandManager.argument("name", StringArgumentType.greedyString())
                                .executes(ctx -> handlePinAdd(
                                    ctx.getSource(),
                                    StringArgumentType.getString(ctx, "category"),
                                    StringArgumentType.getString(ctx, "name"),
                                    IntegerArgumentType.getInteger(ctx, "radius")
                                ))
                            )
                        )
                    )
                )
                .then(CommandManager.literal("list")
                    .executes(ctx -> handlePinList(ctx.getSource()))
                )
                .then(CommandManager.literal("remove")
                    .then(CommandManager.argument("name", StringArgumentType.greedyString())
                        .executes(ctx -> handlePinRemove(
                            ctx.getSource(),
                            StringArgumentType.getString(ctx, "name")
                        ))
                    )
                )
                .then(CommandManager.literal("lock")
                    .requires(CommandManager.requirePermissionLevel(CommandManager.GAMEMASTERS_CHECK))
                    .then(CommandManager.argument("name", StringArgumentType.greedyString())
                        .executes(ctx -> handlePinSetLocked(
                            ctx.getSource(),
                            StringArgumentType.getString(ctx, "name"),
                            true
                        ))
                    )
                )
                .then(CommandManager.literal("unlock")
                    .requires(CommandManager.requirePermissionLevel(CommandManager.GAMEMASTERS_CHECK))
                    .then(CommandManager.argument("name", StringArgumentType.greedyString())
                        .executes(ctx -> handlePinSetLocked(
                            ctx.getSource(),
                            StringArgumentType.getString(ctx, "name"),
                            false
                        ))
                    )
                )
            );

            dispatcher.register(CommandManager.literal("tour")
                .then(CommandManager.literal("list")
                    .executes(ctx -> handleTourList(ctx.getSource()))
                )
                .then(CommandManager.literal("join")
                    .then(CommandManager.argument("event", StringArgumentType.greedyString())
                        .executes(ctx -> handleTourJoin(
                            ctx.getSource(),
                            StringArgumentType.getString(ctx, "event")
                        ))
                    )
                )
                .then(CommandManager.literal("leave")
                    .then(CommandManager.argument("event", StringArgumentType.greedyString())
                        .executes(ctx -> handleTourLeave(
                            ctx.getSource(),
                            StringArgumentType.getString(ctx, "event")
                        ))
                    )
                )
                .then(CommandManager.literal("share")
                    .then(CommandManager.argument("event", StringArgumentType.greedyString())
                        .executes(ctx -> handleTourShare(
                            ctx.getSource(),
                            StringArgumentType.getString(ctx, "event"),
                            true
                        ))
                    )
                )
                .then(CommandManager.literal("unshare")
                    .then(CommandManager.argument("event", StringArgumentType.greedyString())
                        .executes(ctx -> handleTourShare(
                            ctx.getSource(),
                            StringArgumentType.getString(ctx, "event"),
                            false
                        ))
                    )
                )
                .then(CommandManager.literal("status")
                    .executes(ctx -> handleTourStatus(ctx.getSource(), null))
                    .then(CommandManager.argument("event", StringArgumentType.greedyString())
                        .executes(ctx -> handleTourStatus(
                            ctx.getSource(),
                            StringArgumentType.getString(ctx, "event")
                        ))
                    )
                )
            );
        });

        LOGGER.info("MC WebView initialized (config: {})", configPath);
    }

    private int handlePinAdd(ServerCommandSource source, String category, String name, int radius) {
        if (!PinStore.isValidCategory(category)) {
            source.sendError(Text.literal(
                "Invalid category '" + category + "'. Valid categories: " + String.join(", ", PinStore.CATEGORIES)
            ));
            return 0;
        }
        ServerWorld world = source.getWorld();
        BlockPos pos = BlockPos.ofFloored(source.getPosition());
        String dimId = world.getRegistryKey().getValue().toString();
        String createdBy = source.getName();

        try {
            PinStore.Pin created = pinStore.addPin(
                name,
                category,
                dimId,
                pos.getX(),
                pos.getY(),
                pos.getZ(),
                "",
                null,
                createdBy,
                config.maxPins,
                radius
            );
            ServerPlayerEntity creator = source.getPlayer();
            String creatorUuid = creator != null ? creator.getUuidAsString() : avatarManager.resolveUuidByName(createdBy);
            discordBridge.sendPinCreated(created, creatorUuid);
            source.sendFeedback(
                () -> Text.literal(
                    "Added " + created.category() + " pin '" + created.name() + "' at ("
                        + created.x() + ", " + created.y() + ", " + created.z() + ") in " + created.dimension()
                ),
                false
            );
            return 1;
        } catch (PinStore.PinLimitReachedException | PinStore.PinStorageException | IllegalArgumentException e) {
            source.sendError(Text.literal("Could not add pin: " + e.getMessage()));
            return 0;
        }
    }

    private int handlePinList(ServerCommandSource source) {
        String dimId = source.getWorld().getRegistryKey().getValue().toString();
        List<PinStore.Pin> pins = pinStore.listPins(dimId);
        if (pins.isEmpty()) {
            source.sendFeedback(() -> Text.literal("No pins in " + dimId + "."), false);
            return 1;
        }
        source.sendFeedback(() -> Text.literal("Pins in " + dimId + " (" + pins.size() + "):"), false);
        for (PinStore.Pin pin : pins) {
            String lockTag = pin.locked() ? " [locked]" : "";
            String line = " - [" + pin.category() + "] " + pin.name() + lockTag
                + " (" + pin.x() + ", " + pin.y() + ", " + pin.z() + ")";
            source.sendFeedback(() -> Text.literal(line), false);
        }
        return pins.size();
    }

    private int handlePinRemove(ServerCommandSource source, String name) {
        String currentDim = source.getWorld().getRegistryKey().getValue().toString();
        PinStore.Pin target = pinStore.findByName(name, currentDim);
        if (target == null) {
            List<PinStore.Pin> allMatches = pinStore.findAllByName(name);
            if (allMatches.isEmpty()) {
                source.sendError(Text.literal("No pin found named '" + name + "'."));
                return 0;
            }
            if (allMatches.size() > 1) {
                source.sendError(Text.literal(
                    "Multiple pins named '" + name + "' exist in other dimensions. Switch to that dimension to remove it."
                ));
                return 0;
            }
            target = allMatches.get(0);
        }

        boolean isAdmin = CommandManager.requirePermissionLevel(CommandManager.GAMEMASTERS_CHECK).test(source);
        try {
            PinStore.Pin deleted = pinStore.deletePin(target.id(), isAdmin);
            source.sendFeedback(
                () -> Text.literal("Removed pin '" + deleted.name() + "' from " + deleted.dimension() + "."),
                false
            );
            return 1;
        } catch (PinStore.PinLockedException e) {
            source.sendError(Text.literal("Pin '" + target.name() + "' is locked by an admin."));
            return 0;
        } catch (PinStore.PinNotFoundException e) {
            source.sendError(Text.literal("Pin '" + name + "' no longer exists."));
            return 0;
        } catch (PinStore.PinStorageException e) {
            source.sendError(Text.literal(e.getMessage()));
            return 0;
        }
    }

    private int handlePinSetLocked(ServerCommandSource source, String name, boolean locked) {
        String currentDim = source.getWorld().getRegistryKey().getValue().toString();
        PinStore.Pin preferred = pinStore.findByName(name, currentDim);
        String key = preferred != null ? preferred.id() : name;
        try {
            PinStore.Pin updated = pinStore.setLocked(key, locked);
            String action = locked ? "Locked" : "Unlocked";
            source.sendFeedback(
                () -> Text.literal(action + " pin '" + updated.name() + "' (" + updated.dimension() + ")."),
                true
            );
            return 1;
        } catch (PinStore.PinStorageException e) {
            source.sendError(Text.literal(e.getMessage()));
            return 0;
        } catch (IllegalArgumentException e) {
            source.sendError(Text.literal("No pin found matching '" + name + "'."));
            return 0;
        }
    }

    private List<CommunityHub.PinInfo> currentPinInfos() {
        List<CommunityHub.PinInfo> result = new ArrayList<>();
        for (PinStore.Pin pin : pinStore.listPins(null)) {
            result.add(new CommunityHub.PinInfo(
                pin.id(),
                pin.name(),
                pin.category(),
                pin.dimension(),
                pin.x(),
                pin.y(),
                pin.z(),
                pin.radius()
            ));
        }
        return result;
    }

    private int handleTourList(ServerCommandSource source) {
        ServerPlayerEntity player = source.getPlayer();
        if (player == null) {
            source.sendError(Text.literal("Only players can use /tour."));
            return 0;
        }
        List<CommunityHub.MapEvent> events = community.getActiveEvents();
        if (events.isEmpty()) {
            source.sendFeedback(() -> Text.literal("No active tours."), false);
            return 1;
        }
        source.sendFeedback(() -> Text.literal("Active tours (" + events.size() + "):"), false);
        String playerUuid = player.getUuidAsString();
        for (CommunityHub.MapEvent event : events) {
            boolean enrolled = tourProgress.status(event.id(), playerUuid) != null;
            String line = (enrolled ? "[x] " : "[ ] ") + event.title() + " (" + event.id() + ")";
            source.sendFeedback(() -> Text.literal(line), false);
        }
        return 1;
    }

    private int handleTourJoin(ServerCommandSource source, String query) {
        ServerPlayerEntity player = source.getPlayer();
        if (player == null) {
            source.sendError(Text.literal("Only players can use /tour."));
            return 0;
        }
        CommunityHub.MapEvent event = community.findPublishedEventByIdOrTitle(query);
        if (event == null) {
            source.sendError(Text.literal("Tour not found: " + query));
            return 0;
        }
        if (event.endsAt() > 0 && event.endsAt() <= System.currentTimeMillis()) {
            source.sendError(Text.literal("This tour has ended."));
            return 0;
        }
        String playerUuid = player.getUuidAsString();
        try {
            boolean already = tourProgress.status(event.id(), playerUuid) != null;
            TourProgressStore.PlayerProgress progress = tourProgress.join(
                event.id(),
                playerUuid,
                player.getName().getString()
            );
            source.sendFeedback(
                () -> Text.literal(
                    (already ? "Already enrolled in tour: " : "Joined tour: ") + event.title()
                ),
                false
            );
            sendTourChecklist(source, event, progress);
            return 1;
        } catch (TourProgressStore.TourStorageException | IllegalArgumentException e) {
            source.sendError(Text.literal("Could not join tour: " + e.getMessage()));
            return 0;
        }
    }

    private int handleTourLeave(ServerCommandSource source, String query) {
        ServerPlayerEntity player = source.getPlayer();
        if (player == null) {
            source.sendError(Text.literal("Only players can use /tour."));
            return 0;
        }
        CommunityHub.MapEvent event = community.findPublishedEventByIdOrTitle(query);
        // A player can remove their own saved progress by ID even after cancellation or deletion.
        String id = event == null ? query.trim() : event.id();
        String label = event == null ? id : event.title();
        try {
            boolean removed = tourProgress.leave(id, player.getUuidAsString());
            if (!removed) {
                source.sendError(Text.literal("You are not enrolled in tour: " + label));
                return 0;
            }
            source.sendFeedback(() -> Text.literal("Left tour: " + label), false);
            return 1;
        } catch (TourProgressStore.TourStorageException | IllegalArgumentException e) {
            source.sendError(Text.literal("Could not leave tour: " + e.getMessage()));
            return 0;
        }
    }

    private int handleTourShare(ServerCommandSource source, String query, boolean consent) {
        ServerPlayerEntity player = source.getPlayer();
        if (player == null) {
            source.sendError(Text.literal("Only players can use /tour."));
            return 0;
        }
        try {
            CommunityHub.MapEvent event = community.findPublishedEventByIdOrTitle(query, true);
            if (consent && event == null) {
                source.sendError(Text.literal("Tour not found: " + query));
                return 0;
            }
            // Allow withdrawal by ID even after cancellation or deletion.
            String eventId = event != null ? event.id() : query.trim();
            String eventLabel = event != null ? event.title() : eventId;
            boolean updated = tourProgress.setRecapConsent(eventId, player.getUuidAsString(), consent);
            if (!updated) {
                source.sendError(Text.literal("You are not enrolled in tour: " + eventLabel));
                return 0;
            }
            String message = consent
                ? "Recap sharing enabled for tour: " + eventLabel
                : "Recap sharing disabled for tour: " + eventLabel;
            source.sendFeedback(() -> Text.literal(message), false);
            return 1;
        } catch (TourProgressStore.TourStorageException | IllegalArgumentException e) {
            source.sendError(Text.literal("Could not update tour recap sharing: " + e.getMessage()));
            return 0;
        }
    }

    private int handleTourStatus(ServerCommandSource source, String query) {
        ServerPlayerEntity player = source.getPlayer();
        if (player == null) {
            source.sendError(Text.literal("Only players can use /tour."));
            return 0;
        }
        String playerUuid = player.getUuidAsString();
        if (query != null) {
            CommunityHub.MapEvent event = community.findPublishedEventByIdOrTitle(query);
            if (event == null) {
                source.sendError(Text.literal("Tour not found: " + query));
                return 0;
            }
            TourProgressStore.PlayerProgress progress = tourProgress.status(event.id(), playerUuid);
            if (progress == null) {
                source.sendError(Text.literal("You are not enrolled in tour: " + event.title()));
                return 0;
            }
            sendTourChecklist(source, event, progress);
            return 1;
        }
        List<CommunityHub.MapEvent> events = community.getActiveEvents();
        boolean printed = false;
        for (CommunityHub.MapEvent event : events) {
            TourProgressStore.PlayerProgress progress = tourProgress.status(event.id(), playerUuid);
            if (progress == null) {
                continue;
            }
            sendTourChecklist(source, event, progress);
            printed = true;
        }
        if (!printed) {
            source.sendFeedback(() -> Text.literal("You are not enrolled in any active tours."), false);
        }
        return 1;
    }

    private void sendTourChecklist(
        ServerCommandSource source,
        CommunityHub.MapEvent event,
        TourProgressStore.PlayerProgress progress
    ) {
        String completedTag = progress != null && progress.completedAt() > 0 ? " [completed]" : "";
        source.sendFeedback(
            () -> Text.literal("Tour: " + event.title() + " (" + event.id() + ")" + completedTag),
            false
        );
        Map<String, CommunityHub.PinInfo> pinIndex = new LinkedHashMap<>();
        for (CommunityHub.PinInfo pin : currentPinInfos()) {
            pinIndex.putIfAbsent(pin.id(), pin);
        }
        List<String> stopIds = new ArrayList<>();
        if ("route".equals(event.targetType())) {
            for (String id : event.routePinIds()) {
                if (id != null && !stopIds.contains(id)) {
                    stopIds.add(id);
                }
            }
        } else if (event.areaPinId() != null && !event.areaPinId().isBlank()) {
            stopIds.add(event.areaPinId());
        }
        Map<String, Long> checkIns = progress == null ? Map.<String, Long>of() : progress.checkIns();
        if (stopIds.isEmpty()) {
            source.sendFeedback(() -> Text.literal(" - No stops configured."), false);
            return;
        }
        if (event.huntMode() && event.sequentialClues()) {
            List<String> clues = event.clues() == null ? List.of() : event.clues();
            for (int i = 0; i < stopIds.size(); i++) {
                String id = stopIds.get(i);
                CommunityHub.PinInfo pin = pinIndex.get(id);
                if (checkIns.containsKey(id)) {
                    String line;
                    if (pin == null) {
                        line = " - [x] " + id + " (missing waypoint)";
                    } else {
                        line = " - [x] " + pin.name()
                            + " (" + pin.dimension() + ") at ("
                            + pin.x() + ", " + pin.y() + ", " + pin.z() + ")";
                    }
                    source.sendFeedback(() -> Text.literal(line), false);
                } else {
                    String clue = i < clues.size() && clues.get(i) != null ? clues.get(i) : "";
                    String line = " - [ ] Stage " + (i + 1) + ": " + clue;
                    source.sendFeedback(() -> Text.literal(line), false);
                    return;
                }
            }
            return;
        }
        for (String id : stopIds) {
            CommunityHub.PinInfo pin = pinIndex.get(id);
            boolean checked = checkIns.containsKey(id);
            String mark = checked ? "[x]" : "[ ]";
            String line;
            if (pin == null) {
                line = " - " + mark + " " + id + " (missing waypoint)";
            } else {
                line = " - " + mark + " " + pin.name()
                    + " (" + pin.dimension() + ") at ("
                    + pin.x() + ", " + pin.y() + ", " + pin.z() + ")";
            }
            source.sendFeedback(() -> Text.literal(line), false);
        }
    }

    private int startRadiusRender(ServerCommandSource source, int radiusChunks) {
        if (!config.enableTerrain) {
            source.sendError(Text.literal("Terrain rendering is disabled in config/mcwebview.json."));
            return 0;
        }
        ServerWorld world = source.getWorld();
        BlockPos center = BlockPos.ofFloored(source.getPosition());
        if (!resumeRendering(source)) return 0;
        int queued = tileManager.enqueueRadiusScan(world, center.getX() >> 4, center.getZ() >> 4, radiusChunks);
        String dimId = world.getRegistryKey().getValue().toString();
        source.sendFeedback(
            () -> Text.literal(
                "Queued " + queued + " chunks (radius " + radiusChunks + ") in " + dimId
                    + " for C2ME-safe terrain rendering (only already-generated chunks will be rendered)."
            ),
            true
        );
        return 1;
    }

    private int startWorldRender(ServerCommandSource source) {
        if (!config.enableTerrain) {
            source.sendError(Text.literal("Terrain rendering is disabled in config/mcwebview.json."));
            return 0;
        }
        ServerWorld world = source.getWorld();
        if (!resumeRendering(source)) return 0;
        int queued = tileManager.enqueueWorldScan(world);
        String dimId = world.getRegistryKey().getValue().toString();
        source.sendFeedback(
            () -> Text.literal(
                "Discovered and queued " + queued + " already-generated chunks in " + dimId + " from region/*.mca files."
            ),
            true
        );
        return 1;
    }

    private int startResetRender(ServerCommandSource source) {
        if (!config.enableTerrain) {
            source.sendError(Text.literal("Terrain rendering is disabled in config/mcwebview.json."));
            return 0;
        }
        ServerWorld world = source.getWorld();
        String dimId = world.getRegistryKey().getValue().toString();
        if (!resumeRendering(source)) return 0;
        tileManager.clearQueue();
        int deleted = tileManager.clearDimensionTiles(dimId);
        int queued = tileManager.enqueueWorldScan(world);
        source.sendFeedback(
            () -> Text.literal(
                "Cleared " + deleted + " cached tile files in " + dimId
                    + " and queued " + queued + " already-generated chunks for fresh rendering."
            ),
            true
        );
        return 1;
    }

    static int computePostEventPlayerCount(int currentCount, boolean playerInManager, boolean joined) {
        if (joined) {
            return Math.max(1, currentCount + (playerInManager ? 0 : 1));
        }
        return Math.max(0, currentCount - (playerInManager ? 1 : 0));
    }

    private String resolveServerName(net.minecraft.server.MinecraftServer server) {
        if (config != null && !config.customTitle.isBlank()) {
            return config.customTitle;
        }
        String motd = server != null ? server.getServerMotd() : "";
        return (motd != null && !motd.isBlank()) ? motd : "Minecraft Server";
    }

    private boolean resumeRendering(ServerCommandSource source) {
        try {
            tileManager.renderPause.set(false);
            return true;
        } catch (IOException ex) {
            source.sendError(Text.literal("Could not clear the render pause."));
            return false;
        }
    }

    static Path getConfigPath() {
        return FabricLoader.getInstance().getConfigDir().resolve("mcwebview.json");
    }
}
