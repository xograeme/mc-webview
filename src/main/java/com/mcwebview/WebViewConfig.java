package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Path;

public final class WebViewConfig {
    private static final Logger LOGGER = LoggerFactory.getLogger(McWebViewMod.MOD_ID);
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    private static final long CONFIG_LIMIT = 1024L * 1024L;

    public String host = "0.0.0.0";
    public int port = 8080;
    public int updateIntervalTicks = 10;
    public String customTitle = "";
    public boolean showSpectators = true;
    public boolean showHealth = true;
    public boolean showGamemode = true;
    public boolean allowCors = true;

    // Terrain rendering settings (C2ME / 2032 World Height / Amplified Nether compatible)
    public boolean enableTerrain = true;
    public int maxChunksPerTick = 4;
    public int playerAreaRefreshTicks = 100;
    public boolean renderNetherBelowCeiling = true;

    // Shared SMP Atlas & Waypoints + Admin groundwork
    public boolean enableWebPinEditing = true;
    public String adminToken = "";
    public int incidentThresholdMs = 50;
    public int alertTpsThreshold = 18;
    public int alertTpsSeconds = 30;
    public int alertHeapPercent = 90;
    public int alertHeapSeconds = 60;
    public int alertRenderStallSeconds = 120;
    public int alertDiscordCooldownSeconds = 300;
    public int incidentSustainSeconds = 15;
    public int maxPins = 500;

    // Live activity feed & leaderboards
    public boolean enableActivityFeed = true;

    // Discord Webhook integration
    public String discordWebhookUrl = "";
    public String discordChatWebhookUrl = "";
    public String discordEventWebhookUrl = "";
    public String discordAlertWebhookUrl = "";
    public String alertJsonUrl = "";
    public String alertJsonTopic = "";
    public String publicUrl = "";
    public boolean discordSendChat = true;
    public boolean discordSendJoinLeave = true;
    public boolean discordSendDeaths = true;
    public boolean discordSendAdvancements = true;
    public boolean discordSendPins = true;
    public boolean discordSendServerLifecycle = true;

    // Optional two-way Discord -> Minecraft chat relay (requires Message Content Intent)
    public String discordBotToken = "";
    public String discordChannelId = "";
    public boolean discordRelayToMinecraft = true;

    public static WebViewConfig load(Path configPath) {
        var store = new JsonFileStore("mcwebview-config", CONFIG_LIMIT);
        try {
            String text = store.readUtf8(configPath);
            if (text == null) {
                var defaults = new WebViewConfig();
                store.markLoaded();
                store.saveUtf8(GSON.toJson(defaults));
                return defaults;
            }
            WebViewConfig config = GSON.fromJson(text, WebViewConfig.class);
            if (config == null) throw new IOException("Expected a configuration object");
            config.sanitize();
            return config;
        } catch (IOException | RuntimeException ex) {
            LOGGER.error("Cannot load mcwebview.json. Using loopback-only defaults until repaired ({})",
                ex.getClass().getSimpleName());
            var fallback = new WebViewConfig();
            fallback.host = "127.0.0.1";
            return fallback;
        }
    }

    public void sanitize() {
        alertTpsThreshold = Math.clamp(alertTpsThreshold, 1, 20);
        alertTpsSeconds = Math.clamp(alertTpsSeconds, 5, 3600);
        alertHeapPercent = Math.clamp(alertHeapPercent, 10, 100);
        alertHeapSeconds = Math.clamp(alertHeapSeconds, 5, 3600);
        alertRenderStallSeconds = Math.clamp(alertRenderStallSeconds, 15, 3600);
        alertDiscordCooldownSeconds = Math.clamp(alertDiscordCooldownSeconds, 30, 3600);
        incidentThresholdMs = Math.clamp(incidentThresholdMs, 10, 1000);
        incidentSustainSeconds = Math.clamp(incidentSustainSeconds, 5, 120);
        if (host == null || host.isBlank()) {
            host = "0.0.0.0";
        }
        if (port < 1 || port > 65535) {
            port = 8080;
        }
        if (updateIntervalTicks < 2) {
            updateIntervalTicks = 2;
        } else if (updateIntervalTicks > 200) {
            updateIntervalTicks = 200;
        }
        if (customTitle == null) {
            customTitle = "";
        }
        if (maxChunksPerTick < 1) {
            maxChunksPerTick = 1;
        } else if (maxChunksPerTick > 16) {
            maxChunksPerTick = 16;
        }
        if (playerAreaRefreshTicks < 20) {
            playerAreaRefreshTicks = 20;
        } else if (playerAreaRefreshTicks > 1200) {
            playerAreaRefreshTicks = 1200;
        }
        if (adminToken == null) {
            adminToken = "";
        }
        if (maxPins < 10) {
            maxPins = 10;
        } else if (maxPins > 5000) {
            maxPins = 5000;
        }
        discordWebhookUrl = discordWebhookUrl == null ? "" : discordWebhookUrl.trim();
        discordChatWebhookUrl = discordChatWebhookUrl == null ? "" : discordChatWebhookUrl.trim();
        discordEventWebhookUrl = discordEventWebhookUrl == null ? "" : discordEventWebhookUrl.trim();
        discordAlertWebhookUrl = discordAlertWebhookUrl == null ? "" : discordAlertWebhookUrl.trim();
        alertJsonUrl = alertJsonUrl == null ? "" : alertJsonUrl.trim();
        alertJsonTopic = alertJsonTopic == null ? "" : alertJsonTopic.trim();
        discordBotToken = discordBotToken == null ? "" : discordBotToken.trim();
        discordChannelId = discordChannelId == null ? "" : discordChannelId.trim();
        if (publicUrl == null) {
            publicUrl = "";
        } else {
            publicUrl = publicUrl.trim();
            while (publicUrl.endsWith("/")) {
                publicUrl = publicUrl.substring(0, publicUrl.length() - 1);
            }
        }
    }

    public void save(Path configPath) {
        try {
            var store = new JsonFileStore("mcwebview-config", CONFIG_LIMIT);
            String text = store.readUtf8(configPath);
            if (text != null && GSON.fromJson(text, WebViewConfig.class) == null) {
                throw new IOException("Expected a configuration object");
            }
            store.markLoaded();
            store.saveUtf8(GSON.toJson(this));
        } catch (IOException | RuntimeException e) {
            LOGGER.error("Failed to write mcwebview.json ({})", e.getClass().getSimpleName());
        }
    }
}
