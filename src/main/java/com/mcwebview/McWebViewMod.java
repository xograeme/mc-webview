package com.mcwebview;

import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.server.command.CommandManager;
import net.minecraft.text.Text;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Path;

public final class McWebViewMod implements ModInitializer {
    public static final String MOD_ID = "mcwebview";
    private static final Logger LOGGER = LoggerFactory.getLogger(MOD_ID);

    private WebViewConfig config;
    private ServerStateSnapshotter snapshotter;
    private WebViewHttpServer httpServer;
    private int tickCounter = 0;

    @Override
    public void onInitialize() {
        Path configPath = getConfigPath();
        this.config = WebViewConfig.load(configPath);
        this.snapshotter = new ServerStateSnapshotter();
        this.httpServer = new WebViewHttpServer(snapshotter);

        ServerLifecycleEvents.SERVER_STARTED.register(server -> {
            this.config = WebViewConfig.load(getConfigPath());
            this.tickCounter = 0;
            snapshotter.capture(server, this.config);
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
            LOGGER.info("MC WebView HTTP server stopped.");
        });

        ServerTickEvents.END_SERVER_TICK.register(server -> {
            tickCounter++;
            if (tickCounter >= config.updateIntervalTicks) {
                tickCounter = 0;
                snapshotter.capture(server, config);
            }
        });

        CommandRegistrationCallback.EVENT.register((dispatcher, registryAccess, environment) ->
            dispatcher.register(CommandManager.literal("webview")
                .requires(source -> source.hasPermissionLevel(2))
                .then(CommandManager.literal("status").executes(ctx -> {
                    String status = httpServer.isRunning()
                        ? "MC WebView running at " + httpServer.getBoundAddress()
                        : "MC WebView HTTP server is NOT running (check server logs).";
                    ctx.getSource().sendFeedback(() -> Text.literal(status), false);
                    return 1;
                }))
                .then(CommandManager.literal("reload").executes(ctx -> {
                    this.config = WebViewConfig.load(getConfigPath());
                    snapshotter.capture(ctx.getSource().getServer(), this.config);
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
            )
        );

        LOGGER.info("MC WebView initialized (config: {})", configPath);
    }

    private static Path getConfigPath() {
        return FabricLoader.getInstance().getConfigDir().resolve("mcwebview.json");
    }
}
