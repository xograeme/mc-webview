package com.mcwebview;

import com.mojang.brigadier.arguments.IntegerArgumentType;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerChunkEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.server.command.CommandManager;
import net.minecraft.server.command.ServerCommandSource;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.text.Text;
import net.minecraft.util.math.BlockPos;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Path;

public final class McWebViewMod implements ModInitializer {
    public static final String MOD_ID = "mcwebview";
    private static final Logger LOGGER = LoggerFactory.getLogger(MOD_ID);

    private WebViewConfig config;
    private ServerStateSnapshotter snapshotter;
    private TerrainTileManager tileManager;
    private WebViewHttpServer httpServer;
    private int tickCounter = 0;

    @Override
    public void onInitialize() {
        Path configPath = getConfigPath();
        this.config = WebViewConfig.load(configPath);
        this.snapshotter = new ServerStateSnapshotter();
        this.tileManager = new TerrainTileManager();
        this.httpServer = new WebViewHttpServer(snapshotter, tileManager);

        ServerLifecycleEvents.SERVER_STARTED.register(server -> {
            this.config = WebViewConfig.load(getConfigPath());
            this.tickCounter = 0;
            tileManager.start(server);
            snapshotter.capture(server, this.config, tileManager);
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
        });

        ServerLifecycleEvents.SERVER_STOPPING.register(server -> {
            httpServer.stop();
            tileManager.stop();
            LOGGER.info("MC WebView HTTP server and terrain renderer stopped.");
        });

        ServerChunkEvents.CHUNK_LOAD.register((world, chunk) ->
            tileManager.onChunkLoad(world, chunk, this.config)
        );

        ServerTickEvents.END_SERVER_TICK.register(server -> {
            tileManager.tick(server, config);
            tickCounter++;
            if (tickCounter >= config.updateIntervalTicks) {
                tickCounter = 0;
                snapshotter.capture(server, config, tileManager);
            }
        });

        CommandRegistrationCallback.EVENT.register((dispatcher, registryAccess, environment) ->
            dispatcher.register(CommandManager.literal("webview")
                .requires(CommandManager.requirePermissionLevel(CommandManager.GAMEMASTERS_CHECK))
                .then(CommandManager.literal("status").executes(ctx -> {
                    String status = httpServer.isRunning()
                        ? "MC WebView running at " + httpServer.getBoundAddress()
                            + " | Terrain: " + (config.enableTerrain ? "ON" : "OFF")
                            + " (" + tileManager.getTotalTileCount() + " region tiles, "
                            + tileManager.getQueuedChunkCount() + " chunks queued)"
                        : "MC WebView HTTP server is NOT running (check server logs).";
                    ctx.getSource().sendFeedback(() -> Text.literal(status), false);
                    return 1;
                }))
                .then(CommandManager.literal("reload").executes(ctx -> {
                    this.config = WebViewConfig.load(getConfigPath());
                    snapshotter.capture(ctx.getSource().getServer(), this.config, tileManager);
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
                .then(CommandManager.literal("render")
                    .executes(ctx -> startRadiusRender(ctx.getSource(), 16))
                    .then(CommandManager.literal("stop").executes(ctx -> {
                        int cleared = tileManager.clearQueue();
                        ctx.getSource().sendFeedback(
                            () -> Text.literal("Cleared " + cleared + " queued chunks from MC WebView render queue."),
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
            )
        );

        LOGGER.info("MC WebView initialized (config: {})", configPath);
    }

    private int startRadiusRender(ServerCommandSource source, int radiusChunks) {
        if (!config.enableTerrain) {
            source.sendError(Text.literal("Terrain rendering is disabled in config/mcwebview.json."));
            return 0;
        }
        ServerWorld world = source.getWorld();
        BlockPos center = BlockPos.ofFloored(source.getPosition());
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

    private static Path getConfigPath() {
        return FabricLoader.getInstance().getConfigDir().resolve("mcwebview.json");
    }
}
