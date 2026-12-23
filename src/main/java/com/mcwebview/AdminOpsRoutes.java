package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.registry.RegistryKey;
import net.minecraft.registry.RegistryKeys;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.Identifier;

import java.io.IOException;
import java.util.UUID;

import com.mcwebview.HttpRouter.Request;
import com.mcwebview.HttpRouter.Response;

final class AdminOpsRoutes {
    private final HttpRouter router;

    AdminOpsRoutes(HttpRouter router) {
        this.router = router;
    }

    Response handleMetrics(Request req) {
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return router.withPin(router.noContent());
        }
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        var params = req.query();
        String dim = params.get("dim");
        ServerOpsTracker opsTracker = router.opsTracker();
        OpsExperiments experiments = router.experiments();
        JsonObject payload = opsTracker != null
            ? opsTracker.getMetricsJson(router.tileManager(), router.config(), dim)
            : new ServerOpsTracker().getMetricsJson(router.tileManager(), router.config(), dim);
        if (experiments != null) payload.add("experiments", HttpRouter.GSON.toJsonTree(experiments.snapshot()));
        if (opsTracker != null && experiments != null && experiments.snapshot().enabled().contains("serverAlerts")) {
            payload.add("alerts", HttpRouter.GSON.toJsonTree(opsTracker.alerts.snapshot()));
        }
        ExtendedHistory history = router.history();
        payload.addProperty("historyWriteFailed", history != null && history.writeFailed());
        payload.addProperty("serverTime", System.currentTimeMillis());
        if ("HEAD".equalsIgnoreCase(method)) {
            return router.withPin(new Response(200, HttpRouter.jsonHeaders(), new byte[0]));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(payload)));
    }

    Response handlePlayers(Request req) {
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return router.withPin(router.noContent());
        }
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        ServerOpsTracker opsTracker = router.opsTracker();
        JsonArray players = opsTracker != null ? opsTracker.getAdminPlayersJson() : new JsonArray();
        if ("HEAD".equalsIgnoreCase(method)) {
            return router.withPin(new Response(200, HttpRouter.jsonHeaders(), new byte[0]));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(players)));
    }

    Response handlePlayerSession(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        if (!"GET".equals(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        ServerOpsTracker opsTracker = router.opsTracker();
        if (opsTracker == null || !opsTracker.playerSessions.enabled()) {
            return router.withPin(router.jsonError(403, "Session timeline is disabled"));
        }
        String id = req.query().getOrDefault("uuid", "");
        UUID uuid;
        try {
            uuid = UUID.fromString(id);
            if (!uuid.toString().equalsIgnoreCase(id)) throw new IllegalArgumentException();
        } catch (IllegalArgumentException ex) {
            return router.withPin(router.jsonError(400, "Expected a player UUID"));
        }
        var timeline = opsTracker.playerSessions.timeline(uuid, System.currentTimeMillis());
        if (timeline == null) {
            return router.withPin(router.jsonError(404, "No tracked session for this player"));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(timeline)));
    }

    Response handleDiagnostics(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        if (!"GET".equals(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        var experimentStore = router.experiments();
        var enabled = experimentStore == null ? java.util.Set.<String>of() : experimentStore.snapshot().enabled();
        ServerOpsTracker opsTracker = router.opsTracker();
        if (opsTracker == null || !enabled.contains("diagnosticExport")) {
            return router.withPin(router.jsonError(403, "Diagnostic export is disabled"));
        }
        var params = req.query();
        var sections = new java.util.HashSet<>(java.util.Arrays.asList(
            params.getOrDefault("sections", "metrics,incidents,experiments").split(",", -1)
        ));
        if (!DiagnosticReport.SECTIONS.containsAll(sections)) {
            return router.withPin(router.jsonError(400, "Expected metrics, incidents or experiments"));
        }
        if (!enabled.contains("incidentCapture")) sections.remove("incidents");
        if (sections.isEmpty()) {
            return router.withPin(router.jsonError(400, "No selected sections are available"));
        }
        var samples = sections.contains("metrics")
            ? opsTracker.diagnosticSamples()
            : java.util.List.<ServerOpsTracker.MetricSample>of();
        var incidents = sections.contains("incidents") ? opsTracker.incidents.snapshot() : null;
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(
            DiagnosticReport.build(System.currentTimeMillis(), sections, enabled, samples, incidents)
        )));
    }

    Response handleExperiments(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        OpsExperiments experiments = router.experiments();
        if (experiments == null) {
            return router.withPin(router.jsonError(503, "Experiment settings unavailable"));
        }
        if ("GET".equals(method)) {
            return router.withPin(router.json(200, HttpRouter.GSON.toJson(experiments.snapshot())));
        }
        if (!"POST".equals(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        var parsed = router.parseJsonObject(req);
        if (parsed.error() != null) {
            return router.withPin(parsed.error());
        }
        JsonObject body = parsed.body();
        if (!body.has("id") || !body.get("id").isJsonPrimitive() || !body.getAsJsonPrimitive("id").isString()
            || !body.has("enabled") || !body.get("enabled").isJsonPrimitive() || !body.getAsJsonPrimitive("enabled").isBoolean()) {
            return router.withPin(router.jsonError(400, "Expected a string id and boolean enabled"));
        }
        OpsExperiments.Snapshot result;
        try {
            result = experiments.update(body.get("id").getAsString(), body.get("enabled").getAsBoolean());
            router.syncExperiments();
        } catch (IllegalArgumentException ex) {
            return router.withPin(router.jsonError(400, ex.getMessage()));
        } catch (IOException ex) {
            return router.withPin(router.jsonError(500, "Could not save experiment settings"));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(result)));
    }

    Response handleHistory(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        if (!"GET".equals(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        OpsExperiments experiments = router.experiments();
        if (experiments == null || !experiments.snapshot().enabled().contains("extendedHistory")) {
            return router.withPin(router.jsonError(403, "Extended history is disabled"));
        }
        String range = req.query().get("range");
        if (!"1h".equals(range) && !"24h".equals(range)) {
            return router.withPin(router.jsonError(400, "Expected range=1h or 24h"));
        }
        long now = System.currentTimeMillis();
        JsonObject payload = new JsonObject();
        payload.addProperty("serverTime", now);
        ExtendedHistory history = router.history();
        if (history == null) {
            return router.withPin(router.jsonError(500, "Could not read performance history"));
        }
        try {
            payload.add("history", HttpRouter.GSON.toJsonTree(history.read(now, "1h".equals(range) ? 60 : 1440)));
        } catch (IOException ex) {
            return router.withPin(router.jsonError(500, "Could not read performance history"));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(payload)));
    }

    Response handleIncidents(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        if (!"GET".equals(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        ServerOpsTracker opsTracker = router.opsTracker();
        OpsExperiments experiments = router.experiments();
        if (opsTracker == null || experiments == null
            || !experiments.snapshot().enabled().contains("incidentCapture")) {
            return router.withPin(router.jsonError(403, "Incident capture is disabled"));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(opsTracker.incidents.snapshot())));
    }

    Response handleAlertTest(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        if (!"POST".equals(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        ServerOpsTracker opsTracker = router.opsTracker();
        int status = opsTracker == null ? 503 : opsTracker.alerts.test(System.currentTimeMillis());
        return switch (status) {
            case 202 -> router.withPin(router.json(202, "{\"status\":\"queued\"}"));
            case 403 -> router.withPin(router.jsonError(403, "Enable Discord alert delivery and turn off maintenance mute"));
            case 429 -> router.withPin(router.jsonError(429, "Wait 30 seconds between alert tests"));
            default -> router.withPin(router.jsonError(503, "Discord webhook unavailable or its queue is full"));
        };
    }

    Response handleChunkActivity(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        if (!"GET".equals(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        ServerOpsTracker opsTracker = router.opsTracker();
        OpsExperiments experiments = router.experiments();
        if (opsTracker == null || experiments == null
            || !experiments.snapshot().enabled().contains("chunkActivity")) {
            return router.withPin(router.jsonError(403, "Chunk activity is disabled"));
        }
        String dimension = req.query().get("dim");
        if (dimension == null || dimension.isBlank() || Identifier.tryParse(dimension) == null) {
            return router.withPin(router.jsonError(400, "Expected a dimension identifier"));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(
            opsTracker.chunkActivity.snapshot(dimension, System.nanoTime())
        )));
    }

    Response handleRender(Request req) {
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return router.withPin(router.noContent());
        }
        if (!"POST".equalsIgnoreCase(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        var parsed = router.parseJsonObject(req);
        if (parsed.error() != null) {
            return router.withPin(parsed.error());
        }
        JsonObject body = parsed.body();

        String action;
        try {
            action = HttpRouter.getOptionalString(body, "action");
        } catch (IllegalArgumentException e) {
            return router.withPin(router.jsonError(400, e.getMessage()));
        }
        if (action == null || action.isBlank()) {
            return router.withPin(router.jsonError(400, "Field 'action' is required ('start', 'world', 'reset', or 'stop')"));
        }

        TerrainTileManager tileManager = router.tileManager();
        WebViewConfig activeConfig = router.config();
        MinecraftServer minecraftServer = router.minecraftServer();

        if ("stop".equalsIgnoreCase(action)) {
            if (tileManager == null || minecraftServer == null) {
                return router.withPin(router.jsonError(503, "Minecraft server not ready"));
            }
            int cleared;
            try {
                cleared = tileManager.pauseRendering();
            } catch (IOException ex) {
                return router.withPin(router.jsonError(500, "Could not save the render pause"));
            }
            JsonObject res = new JsonObject();
            res.addProperty("status", "stopped");
            res.addProperty("cleared", cleared);
            return router.withPin(router.json(200, HttpRouter.GSON.toJson(res)));
        }

        if ("start".equalsIgnoreCase(action)) {
            if (tileManager == null || activeConfig == null || !activeConfig.enableTerrain) {
                return router.withPin(router.jsonError(400, "Terrain rendering is disabled"));
            }
            MinecraftServer mcServer = minecraftServer;
            if (mcServer == null) {
                return router.withPin(router.jsonError(503, "Minecraft server not ready"));
            }
            String dimension;
            int x;
            int z;
            int radius;
            try {
                String dimRaw = HttpRouter.getOptionalString(body, "dimension");
                dimension = (dimRaw == null || dimRaw.isBlank()) ? "minecraft:overworld" : dimRaw.trim();
                Integer xObj = HttpRouter.getOptionalInt(body, "x");
                Integer zObj = HttpRouter.getOptionalInt(body, "z");
                Integer rObj = HttpRouter.getOptionalInt(body, "radiusChunks");
                x = xObj != null ? xObj : 0;
                z = zObj != null ? zObj : 0;
                radius = Math.max(1, Math.min(128, rObj != null ? rObj : 16));
            } catch (IllegalArgumentException e) {
                return router.withPin(router.jsonError(400, e.getMessage()));
            }

            Identifier dimId = Identifier.tryParse(dimension);
            if (dimId == null) {
                return router.withPin(router.jsonError(400, "Invalid dimension identifier"));
            }
            ServerWorld world = mcServer.getWorld(RegistryKey.of(RegistryKeys.WORLD, dimId));
            if (world == null) {
                return router.withPin(router.jsonError(404, "Dimension not found: " + dimension));
            }

            Response resumeError = resumeRendering();
            if (resumeError != null) return resumeError;
            mcServer.execute(() -> tileManager.enqueueRadiusScan(world, x >> 4, z >> 4, radius));

            JsonObject res = new JsonObject();
            res.addProperty("status", "queued");
            res.addProperty("dimension", dimension);
            res.addProperty("x", x);
            res.addProperty("z", z);
            res.addProperty("radiusChunks", radius);
            return router.withPin(router.json(200, HttpRouter.GSON.toJson(res)));
        }

        if ("world".equalsIgnoreCase(action)) {
            if (tileManager == null || activeConfig == null || !activeConfig.enableTerrain) {
                return router.withPin(router.jsonError(400, "Terrain rendering is disabled"));
            }
            MinecraftServer mcServer = minecraftServer;
            if (mcServer == null) {
                return router.withPin(router.jsonError(503, "Minecraft server not ready"));
            }
            String dimension;
            try {
                String dimRaw = HttpRouter.getOptionalString(body, "dimension");
                dimension = (dimRaw == null || dimRaw.isBlank()) ? "minecraft:overworld" : dimRaw.trim();
            } catch (IllegalArgumentException e) {
                return router.withPin(router.jsonError(400, e.getMessage()));
            }

            Identifier dimId = Identifier.tryParse(dimension);
            if (dimId == null) {
                return router.withPin(router.jsonError(400, "Invalid dimension identifier"));
            }
            ServerWorld world = mcServer.getWorld(RegistryKey.of(RegistryKeys.WORLD, dimId));
            if (world == null) {
                return router.withPin(router.jsonError(404, "Dimension not found: " + dimension));
            }

            Response resumeError = resumeRendering();
            if (resumeError != null) return resumeError;
            int queued = tileManager.enqueueWorldScan(world);

            JsonObject res = new JsonObject();
            res.addProperty("status", "queued");
            res.addProperty("mode", "world");
            res.addProperty("dimension", dimension);
            res.addProperty("queued", queued);
            return router.withPin(router.json(200, HttpRouter.GSON.toJson(res)));
        }

        if ("reset".equalsIgnoreCase(action)) {
            if (tileManager == null || activeConfig == null || !activeConfig.enableTerrain) {
                return router.withPin(router.jsonError(400, "Terrain rendering is disabled"));
            }
            MinecraftServer mcServer = minecraftServer;
            if (mcServer == null) {
                return router.withPin(router.jsonError(503, "Minecraft server not ready"));
            }
            String dimension;
            try {
                String dimRaw = HttpRouter.getOptionalString(body, "dimension");
                dimension = (dimRaw == null || dimRaw.isBlank()) ? "minecraft:overworld" : dimRaw.trim();
            } catch (IllegalArgumentException e) {
                return router.withPin(router.jsonError(400, e.getMessage()));
            }

            Identifier dimId = Identifier.tryParse(dimension);
            if (dimId == null) {
                return router.withPin(router.jsonError(400, "Invalid dimension identifier"));
            }
            ServerWorld world = mcServer.getWorld(RegistryKey.of(RegistryKeys.WORLD, dimId));
            if (world == null) {
                return router.withPin(router.jsonError(404, "Dimension not found: " + dimension));
            }

            Response resumeError = resumeRendering();
            if (resumeError != null) return resumeError;
            tileManager.clearQueue();
            int deleted = tileManager.clearDimensionTiles(dimension);
            mcServer.execute(() -> tileManager.enqueueWorldScan(world));

            JsonObject res = new JsonObject();
            res.addProperty("status", "reset");
            res.addProperty("dimension", dimension);
            res.addProperty("deletedFiles", deleted);
            return router.withPin(router.json(200, HttpRouter.GSON.toJson(res)));
        }

        return router.withPin(router.jsonError(400, "Invalid action; expected 'start', 'world', 'reset', or 'stop'"));
    }

    private Response resumeRendering() {
        try {
            router.tileManager().renderPause.set(false);
            return null;
        } catch (IOException ex) {
            return router.withPin(router.jsonError(500, "Could not clear the render pause"));
        }
    }

    Response handleDiscordTest(Request req) {
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return router.withPin(router.noContent());
        }
        if (!"POST".equalsIgnoreCase(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        MinecraftServer mcServer = router.minecraftServer();
        WebViewConfig activeConfig = router.config();
        String serverName = mcServer != null && mcServer.getServerMotd() != null && !mcServer.getServerMotd().isBlank()
            ? mcServer.getServerMotd()
            : (activeConfig != null && !activeConfig.customTitle.isBlank() ? activeConfig.customTitle : "Minecraft Server");
        if (router.discordBridge() == null || !router.discordBridge().sendTestMessage(serverName)) {
            return router.withPin(router.jsonError(400, "Discord webhook URL not configured"));
        }
        JsonObject res = new JsonObject();
        res.addProperty("status", "sent");
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(res)));
    }

    Response handleAccess(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        if (!"GET".equalsIgnoreCase(method)
            && !"HEAD".equalsIgnoreCase(method)
            && !"POST".equalsIgnoreCase(method)) {
            Response res = router.jsonError(405, "Method Not Allowed");
            res.headers().put("Allow", "GET, HEAD, POST, OPTIONS");
            return router.withPin(res);
        }
        PlayerAccessManager access = router.playerAccessManager();
        if (access == null || !access.isAvailable()) {
            return router.withPin(router.jsonError(503, "Minecraft server not ready"));
        }
        if ("GET".equalsIgnoreCase(method) || "HEAD".equalsIgnoreCase(method)) {
            JsonObject payload;
            try {
                payload = access.getAccessJson();
            } catch (IllegalStateException ex) {
                return router.withPin(router.jsonError(
                    503,
                    ex.getMessage() == null ? "Minecraft server not ready" : ex.getMessage()
                ));
            }
            if ("HEAD".equalsIgnoreCase(method)) {
                return router.withPin(new Response(200, HttpRouter.jsonHeaders(), new byte[0]));
            }
            return router.withPin(router.json(200, HttpRouter.GSON.toJson(payload)));
        }
        var parsed = router.parseJsonObject(req, 16 * 1024);
        if (parsed.error() != null) {
            return router.withPin(parsed.error());
        }
        try {
            JsonObject payload = access.handleAction(parsed.body());
            return router.withPin(router.json(200, HttpRouter.GSON.toJson(payload)));
        } catch (IllegalArgumentException ex) {
            return router.withPin(router.jsonError(400, ex.getMessage()));
        } catch (IllegalStateException ex) {
            return router.withPin(router.jsonError(
                503,
                ex.getMessage() == null ? "Minecraft server not ready" : ex.getMessage()
            ));
        }
    }
}
