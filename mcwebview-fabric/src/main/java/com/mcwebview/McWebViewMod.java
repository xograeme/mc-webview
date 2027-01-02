package com.mcwebview;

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
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.text.Text;
import net.minecraft.text.TranslatableTextContent;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.WorldSavePath;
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
    private PinStore pinStore;
    private CommunityHub community;
    private ActivityTracker activityTracker;
    private ServerOpsTracker opsTracker;
    private FabricServerOps opsAdapter;
    private DiscordWebhookBridge discordBridge;
    private PlayerAvatarManager avatarManager;
    private PlayerAccessManager playerAccessManager;
    private WebViewHttpServer httpServer;
    private FabricHttpPlatform httpPlatform;
    private DiscordGatewayBridge gatewayBridge;
    private TourCompassManager tourCompass;
    private int tickCounter = 0;

    @Override
    public void onInitialize() {
        FabricLoader.getInstance().getModContainer(MOD_ID).ifPresent(container ->
            ModUserAgent.setVersion(container.getMetadata().getVersion().getFriendlyString()));
        Path configPath = getConfigPath();
        this.config = WebViewConfig.load(configPath);
        this.snapshotter = new ServerStateSnapshotter();
        this.tileManager = new TerrainTileManager();
        this.pinStore = new PinStore();
        this.community = new CommunityHub(CommunityHub.WaypointCatalog.fromPinStore(pinStore));
        this.activityTracker = new ActivityTracker();
        this.opsTracker = new ServerOpsTracker();

        this.discordBridge = new DiscordWebhookBridge();
        this.gatewayBridge = new DiscordGatewayBridge();
        this.avatarManager = new PlayerAvatarManager();
        this.playerAccessManager = new PlayerAccessManager(snapshotter);
        this.tourCompass = new TourCompassManager();
        this.opsAdapter = new FabricServerOps(opsTracker, tileManager, avatarManager);
        this.discordBridge.setAvatarManager(avatarManager);
        this.httpPlatform = new FabricHttpPlatform(tileManager);
        this.httpServer = new WebViewHttpServer(new WebViewHttpServer.Dependencies(
            snapshotter,
            tileManager,
            pinStore,
            opsTracker,
            discordBridge,
            avatarManager,
            community,
            playerAccessManager,
            httpPlatform
        ));
        this.httpServer.setActivityTracker(activityTracker);

        ServerLifecycleEvents.SERVER_STARTED.register(server -> {
            this.config = WebViewConfig.load(getConfigPath());
            this.tickCounter = 0;
            tileManager.start(server);
            Path worldRoot = server.getSavePath(WorldSavePath.ROOT);
            pinStore.start(worldRoot.resolve("mcwebview-pins.json"));
            community.start(worldRoot.resolve("mcwebview-community.json"), worldRoot.resolve("mcwebview-tour-progress.json"));
            activityTracker.start(server);
            avatarManager.start(worldRoot.resolve("mcwebview-avatars"),
                server.getRunDirectory().resolve("usercache.json"));
            opsAdapter.start(server);
            discordBridge.start(this.config);
            community.startNotifications(discordBridge);
            gatewayBridge.start(server, activityTracker, this.config);
            snapshotter.loadLastSeen(worldRoot.resolve("mcwebview-lastseen.json"));
            playerAccessManager.setMinecraftServer(server);
            httpPlatform.attach(server);
            snapshotter.capture(server, this.config, tileManager, pinStore, activityTracker, avatarManager);
            try {
                startHttp(this.config);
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
            tourCompass.stop();
            playerAccessManager.setMinecraftServer(null);
            httpPlatform.detach();
            httpServer.stop();
            snapshotter.stopLastSeen();
            tileManager.stop();
            pinStore.stop();
            community.stop();
            activityTracker.stop();
            opsAdapter.stop();
            avatarManager.stop();
            discordBridge.stop();
            gatewayBridge.stop();
            LOGGER.info("MC WebView HTTP server and terrain renderer stopped.");
        });

        ServerPlayConnectionEvents.JOIN.register((handler, sender, server) -> {
            ServerPlayerEntity player = handler.getPlayer();
            httpServer.ops().recordPlayerJoin(player.getUuid(), handler,
                player.getEntityWorld().getRegistryKey().getValue().toString());
            FabricPlayerAvatars.observe(avatarManager, player);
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
            httpServer.ops().recordPlayerDisconnect(player.getUuid(), handler);
            tourCompass.onDisconnect(player);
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
            httpServer.ops().recordPlayerChangedDimension(player.getUuid(), player.networkHandler,
                destination.getRegistryKey().getValue().toString());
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
            opsAdapter.onChunkLoad(world, chunk);
        });

        ServerChunkEvents.CHUNK_UNLOAD.register((world, chunk) ->
            opsAdapter.onChunkUnload(world, chunk)
        );

        ServerTickEvents.END_SERVER_TICK.register(server -> {
            tileManager.tick(server, config);
            activityTracker.tick(server, config);
            opsAdapter.tick(server);
            tickCounter++;
            if (tickCounter >= config.updateIntervalTicks) {
                tickCounter = 0;
                FabricTourCheckIns.tick(server, community);
                tourCompass.tick(server, community);
                snapshotter.capture(server, config, tileManager, pinStore, activityTracker, avatarManager);
            }
        });

        CommandRegistrationCallback.EVENT.register((dispatcher, registryAccess, environment) ->
            ModCommands.register(dispatcher, this)
        );

        LOGGER.info("MC WebView initialized (config: {})", configPath);
    }

    static int computePostEventPlayerCount(int currentCount, boolean playerInManager, boolean joined) {
        if (joined) {
            return Math.max(1, currentCount + (playerInManager ? 0 : 1));
        }
        return Math.max(0, currentCount - (playerInManager ? 1 : 0));
    }

    String resolveServerName(net.minecraft.server.MinecraftServer server) {
        if (config != null && !config.customTitle.isBlank()) {
            return config.customTitle;
        }
        String motd = server != null ? server.getServerMotd() : "";
        return (motd != null && !motd.isBlank()) ? motd : "Minecraft Server";
    }

    WebViewConfig config() {
        return config;
    }

    WebViewConfig reloadConfig() {
        this.config = WebViewConfig.load(getConfigPath());
        return this.config;
    }

    ServerStateSnapshotter snapshotter() {
        return snapshotter;
    }

    TerrainTileManager tileManager() {
        return tileManager;
    }

    PinStore pinStore() {
        return pinStore;
    }

    CommunityHub community() {
        return community;
    }

    ActivityTracker activityTracker() {
        return activityTracker;
    }

    DiscordWebhookBridge discordBridge() {
        return discordBridge;
    }

    PlayerAvatarManager avatarManager() {
        return avatarManager;
    }

    WebViewHttpServer httpServer() {
        return httpServer;
    }

    DiscordGatewayBridge gatewayBridge() {
        return gatewayBridge;
    }

    TourCompassManager tourCompass() {
        return tourCompass;
    }

    void startHttp(WebViewConfig config) throws IOException {
        httpServer.start(config, getConfigPath().resolveSibling("mcwebview-experiments.json"));
    }

    static Path getConfigPath() {
        return FabricLoader.getInstance().getConfigDir().resolve("mcwebview.json");
    }
}
