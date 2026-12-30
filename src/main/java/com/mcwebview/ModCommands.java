package com.mcwebview;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.arguments.StringArgumentType;
import net.minecraft.server.command.CommandManager;
import net.minecraft.server.command.ServerCommandSource;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.text.Text;
import net.minecraft.util.math.BlockPos;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.util.List;

/**
 * Brigadier command adapter for MC WebView, pins, tours and the tour compass.
 */
final class ModCommands {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);

    private final McWebViewMod mod;

    private ModCommands(McWebViewMod mod) {
        this.mod = mod;
    }

    static void register(CommandDispatcher<ServerCommandSource> dispatcher, McWebViewMod mod) {
        new ModCommands(mod).registerAll(dispatcher);
    }

    private void registerAll(CommandDispatcher<ServerCommandSource> dispatcher) {
        dispatcher.register(CommandManager.literal("webview")
            .requires(CommandManager.requirePermissionLevel(CommandManager.GAMEMASTERS_CHECK))
            .then(CommandManager.literal("status").executes(ctx -> {
                WebViewConfig config = mod.config();
                WebViewHttpServer httpServer = mod.httpServer();
                TerrainTileManager tileManager = mod.tileManager();
                String status = httpServer.isRunning()
                    ? "MC WebView running at " + httpServer.getBoundAddress()
                        + " | Terrain: " + (config.enableTerrain ? "ON" : "OFF")
                        + " (" + tileManager.getTotalTileCount() + " region tiles, "
                        + tileManager.getQueuedChunkCount() + " chunks queued)"
                        + " | Pins: " + mod.pinStore().size()
                        + " | Discord: " + (mod.discordBridge().isConfigured() ? "ON" : "OFF")
                        + " | Discord Relay: " + (mod.gatewayBridge().isConnected() ? "ON" : (mod.gatewayBridge().isConfigured() ? "CONNECTING" : "OFF"))
                    : "MC WebView HTTP server is NOT running (check server logs).";
                ctx.getSource().sendFeedback(() -> Text.literal(status), false);
                return 1;
            }))
            .then(CommandManager.literal("reload").executes(ctx -> {
                WebViewConfig config = mod.reloadConfig();
                mod.discordBridge().updateConfig(config);
                mod.gatewayBridge().updateConfig(config);
                mod.snapshotter().capture(
                    ctx.getSource().getServer(),
                    config,
                    mod.tileManager(),
                    mod.pinStore(),
                    mod.activityTracker(),
                    mod.avatarManager()
                );
                try {
                    mod.httpServer().start(config);
                    ctx.getSource().sendFeedback(
                        () -> Text.literal("MC WebView reloaded and listening on " + mod.httpServer().getBoundAddress()),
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
                    if (!mod.discordBridge().sendTestMessage(mod.resolveServerName(ctx.getSource().getServer()))) {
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
                        cleared = mod.tileManager().pauseRendering();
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
            .then(CommandManager.literal("hint")
                .executes(ctx -> handleTourHint(ctx.getSource(), null))
                .then(CommandManager.argument("event", StringArgumentType.greedyString())
                    .executes(ctx -> handleTourHint(
                        ctx.getSource(),
                        StringArgumentType.getString(ctx, "event")
                    ))
                )
            )
            .then(CommandManager.literal("compass")
                .executes(ctx -> handleTourCompass(ctx.getSource()))
                .then(CommandManager.literal("on")
                    .executes(ctx -> handleTourCompassSet(ctx.getSource(), TourCompassManager.Mode.ACTIONBAR)))
                .then(CommandManager.literal("actionbar")
                    .executes(ctx -> handleTourCompassSet(ctx.getSource(), TourCompassManager.Mode.ACTIONBAR)))
                .then(CommandManager.literal("bossbar")
                    .executes(ctx -> handleTourCompassSet(ctx.getSource(), TourCompassManager.Mode.BOSSBAR)))
                .then(CommandManager.literal("off")
                    .executes(ctx -> handleTourCompassSet(ctx.getSource(), TourCompassManager.Mode.OFF)))
            )
        );
    }

    private int handlePinAdd(ServerCommandSource source, String category, String name, int radius) {
        PinStore pinStore = mod.pinStore();
        WebViewConfig config = mod.config();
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
            String creatorUuid = creator != null ? creator.getUuidAsString() : mod.avatarManager().resolveUuidByName(createdBy);
            mod.discordBridge().sendPinCreated(created, creatorUuid);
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
        List<PinStore.Pin> pins = mod.pinStore().listPins(dimId);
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
        PinStore pinStore = mod.pinStore();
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
        PinStore pinStore = mod.pinStore();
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

    private int handleTourList(ServerCommandSource source) {
        ServerPlayerEntity player = source.getPlayer();
        if (player == null) {
            source.sendError(Text.literal("Only players can use /tour."));
            return 0;
        }
        CommunityHub community = mod.community();
        List<CommunityHub.MapEvent> events = community.getActiveEvents();
        if (events.isEmpty()) {
            source.sendFeedback(() -> Text.literal("No active tours."), false);
            return 1;
        }
        source.sendFeedback(() -> Text.literal("Active tours (" + events.size() + "):"), false);
        String playerUuid = player.getUuidAsString();
        for (CommunityHub.MapEvent event : events) {
            boolean enrolled = community.tourStatus(event.id(), playerUuid) != null;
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
        CommunityHub community = mod.community();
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
            boolean already = community.tourStatus(event.id(), playerUuid) != null;
            community.joinTour(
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
            sendTourChecklist(source, community.playerChecklist(event.id(), playerUuid));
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
        CommunityHub community = mod.community();
        CommunityHub.MapEvent event = community.findPublishedEventByIdOrTitle(query);
        // A player can remove their own saved progress by ID even after cancellation or deletion.
        String id = event == null ? query.trim() : event.id();
        String label = event == null ? id : event.title();
        try {
            boolean removed = community.leaveTour(id, player.getUuidAsString());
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
        CommunityHub community = mod.community();
        try {
            CommunityHub.MapEvent event = community.findPublishedEventByIdOrTitle(query, true);
            if (consent && event == null) {
                source.sendError(Text.literal("Tour not found: " + query));
                return 0;
            }
            // Allow withdrawal by ID even after cancellation or deletion.
            String eventId = event != null ? event.id() : query.trim();
            String eventLabel = event != null ? event.title() : eventId;
            boolean updated = community.setRecapConsent(eventId, player.getUuidAsString(), consent);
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
        CommunityHub community = mod.community();
        String playerUuid = player.getUuidAsString();
        if (query != null) {
            CommunityHub.MapEvent event = community.findPublishedEventByIdOrTitle(query);
            if (event == null) {
                source.sendError(Text.literal("Tour not found: " + query));
                return 0;
            }
            TourProgressStore.PlayerProgress progress = community.tourStatus(event.id(), playerUuid);
            if (progress == null) {
                source.sendError(Text.literal("You are not enrolled in tour: " + event.title()));
                return 0;
            }
            sendTourChecklist(source, community.playerChecklist(event.id(), playerUuid));
            return 1;
        }
        List<TourChecklist.Projection> projections = community.activeChecklistsForPlayer(playerUuid);
        if (projections.isEmpty()) {
            source.sendFeedback(() -> Text.literal("You are not enrolled in any active tours."), false);
            return 1;
        }
        for (TourChecklist.Projection projection : projections) {
            sendTourChecklist(source, projection);
        }
        return 1;
    }

    private int handleTourHint(ServerCommandSource source, String query) {
        ServerPlayerEntity player = source.getPlayer();
        if (player == null) {
            source.sendError(Text.literal("Only players can use /tour."));
            return 0;
        }
        CommunityHub community = mod.community();
        String playerUuid = player.getUuidAsString();
        TourChecklist.Projection projection;
        if (query != null) {
            CommunityHub.MapEvent event = community.findPublishedEventByIdOrTitle(query);
            if (event == null) {
                source.sendError(Text.literal("Tour not found: " + query));
                return 0;
            }
            projection = community.playerChecklist(event.id(), playerUuid);
            if (projection == null || !projection.enrolled()) {
                source.sendError(Text.literal("You are not enrolled in tour: " + event.title()));
                return 0;
            }
        } else {
            List<TourChecklist.Projection> active = community.activeChecklistsForPlayer(playerUuid);
            if (active.isEmpty()) {
                source.sendFeedback(() -> Text.literal("You are not enrolled in any active tours."), false);
                return 1;
            }
            projection = null;
            for (TourChecklist.Projection candidate : active) {
                if (!candidate.completed()) {
                    projection = candidate;
                    break;
                }
            }
            if (projection == null) {
                projection = active.get(0);
            }
        }
        TourChecklist.Projection hintProjection = projection;
        source.sendFeedback(() -> Text.literal(TourChecklist.formatHint(hintProjection)), false);
        return 1;
    }

    private int handleTourCompass(ServerCommandSource source) {
        ServerPlayerEntity player = source.getPlayer();
        if (player == null) {
            source.sendError(Text.literal("Only players can use /tour."));
            return 0;
        }
        TourCompassManager.Mode mode = mod.tourCompass().getMode(player.getUuid());
        source.sendFeedback(() -> Text.literal("Tour compass: " + compassModeLabel(mode)), false);
        return 1;
    }

    private int handleTourCompassSet(ServerCommandSource source, TourCompassManager.Mode mode) {
        ServerPlayerEntity player = source.getPlayer();
        if (player == null) {
            source.sendError(Text.literal("Only players can use /tour."));
            return 0;
        }
        mod.tourCompass().setMode(player, mode);
        source.sendFeedback(
            () -> Text.literal("Tour compass set to " + compassModeLabel(mode) + "."),
            false
        );
        return 1;
    }

    private static String compassModeLabel(TourCompassManager.Mode mode) {
        if (mode == null) {
            return "ActionBar";
        }
        return switch (mode) {
            case ACTIONBAR -> "ActionBar";
            case BOSSBAR -> "BossBar";
            case OFF -> "Off";
        };
    }

    private void sendTourChecklist(ServerCommandSource source, TourChecklist.Projection projection) {
        if (projection == null) {
            return;
        }
        for (String line : TourChecklist.formatChatChecklist(projection)) {
            source.sendFeedback(() -> Text.literal(line), false);
        }
    }

    private int startRadiusRender(ServerCommandSource source, int radiusChunks) {
        WebViewConfig config = mod.config();
        TerrainTileManager tileManager = mod.tileManager();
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
        WebViewConfig config = mod.config();
        TerrainTileManager tileManager = mod.tileManager();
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
        WebViewConfig config = mod.config();
        TerrainTileManager tileManager = mod.tileManager();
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

    private boolean resumeRendering(ServerCommandSource source) {
        try {
            mod.tileManager().renderPause.set(false);
            return true;
        } catch (IOException ex) {
            source.sendError(Text.literal("Could not clear the render pause."));
            return false;
        }
    }
}
