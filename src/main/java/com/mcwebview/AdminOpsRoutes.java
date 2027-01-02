package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.registry.RegistryKey;
import net.minecraft.registry.RegistryKeys;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.world.ServerWorld;
import net.minecraft.util.Identifier;
import net.minecraft.util.WorldSavePath;

import java.io.IOException;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;

import com.mcwebview.HttpRouter.Request;
import com.mcwebview.HttpRouter.Response;

final class AdminOpsRoutes {
    private final HttpRouter router;
    private final AtomicBoolean checking = new AtomicBoolean();
    private final AtomicBoolean backupRunning = new AtomicBoolean();
    private final Supplier<ManagementDiscovery.Result> discovery;

    AdminOpsRoutes(HttpRouter router, Supplier<ManagementDiscovery.Result> discovery) {
        this.router = router;
        this.discovery = discovery;
    }

    Response handleDoctor(Request req) {
        if ("OPTIONS".equals(req.method())) return router.withPin(router.noContent());
        Response denied = router.requireAdmin(req);
        if (denied != null) return denied;
        if (!"GET".equals(req.method())) return router.withPin(router.jsonError(405, "Method Not Allowed"));
        if (!checking.compareAndSet(false, true)) {
            return router.withPin(router.jsonError(429, "A server check is already running"));
        }
        try {
            var server = router.minecraftServer();
            var report = new JsonObject();
            report.addProperty("javaVersion", Runtime.version().feature());
            report.addProperty("minecraftVersion", server == null ? "unknown" : server.getVersion());
            report.addProperty("modVersion", ModUserAgent.version());
            JsonObject storage = router.pinStore() == null ? new JsonObject() : router.pinStore().storageHealth();
            router.community().storageHealth().entrySet().forEach(e -> storage.add(e.getKey(), e.getValue()));
            storage.add("experiments", router.ops().experimentStorageHealth());
            if (router.snapshotter() != null) storage.add("lastSeen", router.snapshotter().lastSeenStorageHealth());
            if (router.activityTracker() != null) storage.add("activity", router.activityTracker().storageHealth());
            report.add("storage", storage);
            report.add("management", HttpRouter.GSON.toJsonTree(discovery.get()));
            return router.withPin(router.json(200, HttpRouter.GSON.toJson(report)));
        } finally {
            checking.set(false);
        }
    }

    Response handleBackup(Request req) {
        if ("OPTIONS".equals(req.method())) return router.withPin(router.noContent());
        Response denied = router.requireAdmin(req);
        if (denied != null) return denied;
        if (!"GET".equals(req.method())) return router.withPin(router.jsonError(405, "Method Not Allowed"));
        Path worldRoot = null;
        var server = router.minecraftServer();
        if (server != null) worldRoot = server.getSavePath(WorldSavePath.ROOT);
        if (worldRoot == null && router.pinStore() != null) worldRoot = router.pinStore().storageDirectory();
        if (worldRoot == null) {
            return router.withPin(router.jsonError(503, "World storage is not ready"));
        }
        if (!backupRunning.compareAndSet(false, true)) {
            return router.withPin(router.jsonError(429, "A backup is already running"));
        }
        try {
            WorldAtlasBackup.Bundle bundle = WorldAtlasBackup.create(
                worldRoot,
                router.ops().experimentFile(),
                ModUserAgent.version(),
                System.currentTimeMillis()
            );
            Map<String, String> headers = new LinkedHashMap<>();
            headers.put("Content-Type", "application/zip");
            headers.put("Content-Disposition", "attachment; filename=\"" + bundle.filename() + "\"");
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            return router.withPin(new Response(200, headers, bundle.zipBytes()));
        } catch (IOException ex) {
            return router.withPin(router.jsonError(500, "Could not build backup archive"));
        } finally {
            backupRunning.set(false);
        }
    }

    Response handleTuning(Request req) {
        if ("OPTIONS".equals(req.method())) return router.withPin(router.noContent());
        Response denied = router.requireAdmin(req);
        if (denied != null) return denied;
        var ops = router.ops();
        if ("GET".equals(req.method())) {
            var state = ops.tuning();
            return router.withPin(state == null ? router.jsonError(503, "Tuning unavailable")
                : router.json(200, state.toString()));
        }
        if (!"POST".equals(req.method())) return router.withPin(router.jsonError(405, "Method Not Allowed"));
        var parsed = router.parseJsonObject(req);
        if (parsed.error() != null) return router.withPin(parsed.error());
        try {
            JsonObject updated = ops.updateTuning(parsed.body());
            notifyStreams();
            return router.withPin(router.json(200, updated.toString()));
        } catch (java.util.ConcurrentModificationException ex) {
            return router.withPin(router.jsonError(409, "Settings changed. Refresh and try again."));
        } catch (IllegalArgumentException ex) {
            return router.withPin(router.jsonError(400, "Invalid tuning value or revision"));
        } catch (IOException ex) {
            return router.withPin(router.jsonError(500, "Could not save tuning settings"));
        }
    }

    private Response handlePrometheus(Request req) {
        var metrics = router.ops().prometheus();
        if (metrics == null) return router.withPin(router.jsonError(403, "Prometheus export is disabled"));
        var headers = HttpRouter.jsonHeaders();
        headers.put("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
        return router.withPin(new Response(200, headers, "HEAD".equals(req.method())
            ? new byte[0] : metrics.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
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
        if ("prom".equals(params.get("format"))) return handlePrometheus(req);
        JsonObject payload = router.ops().metrics(params.get("dim"));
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
        JsonArray players = router.ops().adminPlayersJson();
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
        if (!router.ops().playerSessionsEnabled()) {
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
        var timeline = router.ops().playerSessionTimeline(uuid);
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
        var experimentStore = router.ops().experiments();
        var enabled = experimentStore == null ? java.util.Set.<String>of() : experimentStore.snapshot().enabled();
        if (!router.ops().diagnosticsEnabled()) {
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
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(
            router.ops().diagnostics(sections, enabled)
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
        OpsExperiments experiments = router.ops().experiments();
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
            result = router.ops().changeExperiment(body.get("id").getAsString(), body.get("enabled").getAsBoolean());
        } catch (IllegalArgumentException ex) {
            return router.withPin(router.jsonError(400, ex.getMessage()));
        } catch (IOException ex) {
            return router.withPin(router.jsonError(500, "Could not save experiment settings"));
        }
        notifyStreams();
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(result)));
    }

    String adminSnapshotJson() {
        JsonObject payload = new JsonObject();
        payload.add("metrics", router.ops().metrics(null));
        payload.add("players", router.ops().adminPlayersJson());
        return HttpRouter.GSON.toJson(payload);
    }

    private void notifyStreams() {
        router.sseHub().notifyPublicChanged();
        router.sseHub().notifyAdminChanged();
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
        OpsExperiments experiments = router.ops().experiments();
        if (experiments == null || !experiments.snapshot().enabled().contains("extendedHistory")) {
            return router.withPin(router.jsonError(403, "Extended history is disabled"));
        }
        String range = req.query().get("range");
        if (!"1h".equals(range) && !"24h".equals(range) && !"7d".equals(range)) {
            return router.withPin(router.jsonError(400, "Expected range=1h, 24h or 7d"));
        }
        long now = System.currentTimeMillis();
        JsonObject payload = new JsonObject();
        payload.addProperty("serverTime", now);
        ExtendedHistory history = router.ops().history();
        if (history == null) {
            return router.withPin(router.jsonError(500, "Could not read performance history"));
        }
        try {
            payload.add("history", HttpRouter.GSON.toJsonTree("7d".equals(range) ? history.readHourly(now) : history.read(now, "1h".equals(range) ? 60 : 1440)));
        } catch (IllegalStateException ex) {
            return router.withPin(router.jsonError(403, "Hourly history is disabled"));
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
        OpsExperiments experiments = router.ops().experiments();
        if (!router.ops().available() || experiments == null
            || !experiments.snapshot().enabled().contains("incidentCapture")) {
            return router.withPin(router.jsonError(403, "Incident capture is disabled"));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(router.ops().incidentsSnapshot())));
    }

    Response handleReplay(Request req) {
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        if (!"GET".equalsIgnoreCase(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        Map<String, String> params = req.query();
        String kind = params.get("kind");
        try {
            JsonObject bundle;
            if ("tour".equals(kind)) {
                String eventId = params.get("eventId");
                if (eventId == null) {
                    return router.withPin(router.jsonError(400, "Missing eventId query parameter"));
                }
                eventId = eventId.trim();
                if (eventId.isEmpty() || eventId.length() > 128
                    || eventId.chars().anyMatch(ch -> ch < 0x20 || ch == 0x7f)) {
                    return router.withPin(router.jsonError(400, "Invalid eventId query parameter"));
                }
                TerrainTileManager tileManager = router.tileManager();
                WebViewConfig activeConfig = router.config();
                ReplayBundle.TileSource tileSource = tileManager == null
                    || (activeConfig != null && !activeConfig.enableTerrain)
                    ? null
                    : (dim, rx, rz) -> tileManager.getTilePng(
                        dim, RegionTileEngine.LAYER_TERRAIN, rx, rz, ReplayBundle.OVERVIEW_SCALE
                    );
                bundle = ReplayBundle.buildTour(
                    router.community(),
                    router.pinStore(),
                    System.currentTimeMillis(),
                    eventId,
                    tileSource
                );
            } else if ("incident".equals(kind)) {
                String incident = params.get("incident");
                if (incident == null || !incident.matches("[0-9]{1,9}")) {
                    return router.withPin(router.jsonError(400, "Expected a zero-based incident index"));
                }
                int reportIndex = Integer.parseInt(incident);
                OpsExperiments experiments = router.ops().experiments();
                if (!router.ops().available() || experiments == null
                    || !experiments.snapshot().enabled().contains("incidentCapture")) {
                    return router.withPin(router.jsonError(403, "Incident capture is disabled"));
                }
                bundle = ReplayBundle.buildIncident(router.ops(), reportIndex);
            } else {
                return router.withPin(router.jsonError(400, "Expected kind=tour or kind=incident"));
            }
            Map<String, String> headers = new LinkedHashMap<>();
            headers.put("Content-Type", "application/json; charset=utf-8");
            headers.put("Cache-Control", "no-store");
            headers.put("Content-Disposition", "attachment; filename=\""
                + ("tour".equals(kind) ? "replay-tour.json" : "replay-incident.json") + "\"");
            byte[] body = HttpRouter.GSON.toJson(bundle)
                .getBytes(java.nio.charset.StandardCharsets.UTF_8);
            return router.withPin(new Response(200, headers, body));
        } catch (ReplayBundle.ReplayException ex) {
            return router.withPin(router.jsonError(ex.status(), ex.getMessage()));
        }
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
        int status = router.ops().alertTest();
        if (status == 202) {
            notifyStreams();
        }
        return switch (status) {
            case 202 -> router.withPin(router.json(202, "{\"status\":\"queued\"}"));
            case 403 -> router.withPin(router.jsonError(403, "Enable alert delivery and turn off maintenance mute"));
            case 429 -> router.withPin(router.jsonError(429, "Wait 30 seconds between alert tests"));
            default -> router.withPin(router.jsonError(503, "Alert webhook unavailable or its queue is full"));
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
        OpsExperiments experiments = router.ops().experiments();
        if (!router.ops().available() || experiments == null
            || !experiments.snapshot().enabled().contains("chunkActivity")) {
            return router.withPin(router.jsonError(403, "Chunk activity is disabled"));
        }
        String dimension = req.query().get("dim");
        if (dimension == null || dimension.isBlank() || Identifier.tryParse(dimension) == null) {
            return router.withPin(router.jsonError(400, "Expected a dimension identifier"));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(
            router.ops().chunkActivitySnapshot(dimension)
        )));
    }

    static int regionCoordinate(JsonObject body, String field) {
        var value = body.get(field);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()
            || !value.getAsString().matches("-?[0-9]{1,5}")) throw new IllegalArgumentException();
        int coordinate = value.getAsInt();
        if (coordinate < -58594 || coordinate > 58593) throw new IllegalArgumentException();
        return coordinate;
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
            return router.withPin(router.jsonError(400, "Field 'action' is required ('start', 'world', 'region', 'reset', or 'stop')"));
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
            notifyStreams();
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
            notifyStreams();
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
            notifyStreams();
            return router.withPin(router.json(200, HttpRouter.GSON.toJson(res)));
        }

        if ("reset".equalsIgnoreCase(action) || "region".equalsIgnoreCase(action)) {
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

            Integer rx = null;
            Integer rz = null;
            if ("region".equalsIgnoreCase(action)) {
                try {
                    rx = regionCoordinate(body, "rx");
                    rz = regionCoordinate(body, "rz");
                } catch (IllegalArgumentException ex) {
                    return router.withPin(router.jsonError(400, "Expected integer rx and rz within world bounds"));
                }
            } else {
                Response resumeError = resumeRendering();
                if (resumeError != null) return resumeError;
            }
            if (!tileManager.requestRender(world, rx, rz)) {
                return router.withPin(router.jsonError(409, "Renderer busy, paused or unavailable"));
            }
            JsonObject res = new JsonObject();
            res.addProperty("queued", true);
            res.addProperty("dimension", dimension);
            notifyStreams();
            return router.withPin(router.json(202, HttpRouter.GSON.toJson(res)));
        }

        return router.withPin(router.jsonError(400, "Invalid action; expected 'start', 'world', 'region', 'reset', or 'stop'"));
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
        notifyStreams();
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
            notifyStreams();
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
