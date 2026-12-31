package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.util.Map;
import java.util.Set;

import com.mcwebview.HttpRouter.Request;
import com.mcwebview.HttpRouter.Response;

final class PinRoutes {
    private final HttpRouter router;

    PinRoutes(HttpRouter router) {
        this.router = router;
    }

    Response handlePins(Request req) {
        try {
            String method = req.method();
            if ("OPTIONS".equalsIgnoreCase(method)) {
                return router.withPin(router.noContent());
            }
            PinStore pinStore = router.pinStore();
            if (pinStore == null) {
                return router.withPin(router.jsonError(503, "Pin store unavailable"));
            }

            if ("GET".equalsIgnoreCase(method) || "HEAD".equalsIgnoreCase(method)) {
                Map<String, String> params = req.query();
                String dim = params.get("dim");
                String payload = HttpRouter.GSON.toJson(pinStore.toJsonArray(dim));
                if ("HEAD".equalsIgnoreCase(method)) {
                    return router.withPin(new Response(200, HttpRouter.jsonHeaders(), new byte[0]));
                }
                return router.withPin(router.json(200, payload));
            }

            boolean admin = router.isAdmin(req);
            WebViewConfig cfg = router.config();

            if ("POST".equalsIgnoreCase(method)) {
                if (cfg != null && !cfg.enableWebPinEditing && !admin) {
                    return router.withPin(router.jsonError(403, "Web pin editing is disabled"));
                }
                var parsed = router.parseJsonObject(req);
                if (parsed.error() != null) {
                    return router.withPin(parsed.error());
                }
                try {
                    JsonObject body = parsed.body();
                    String name = HttpRouter.getOptionalString(body, "name");
                    String category = HttpRouter.getOptionalString(body, "category");
                    String dimension = HttpRouter.getOptionalString(body, "dimension");
                    int x = HttpRouter.getRequiredInt(body, "x");
                    int y = HttpRouter.getRequiredInt(body, "y");
                    int z = HttpRouter.getRequiredInt(body, "z");
                    String note = HttpRouter.getOptionalString(body, "note");
                    String color = HttpRouter.getOptionalString(body, "color");
                    String createdBy = HttpRouter.getOptionalString(body, "createdBy");
                    Integer radius = HttpRouter.getOptionalInt(body, "radius");
                    int maxPins = cfg != null ? cfg.maxPins : 500;

                    PinStore.Pin created = pinStore.addPin(
                        name, category, dimension, x, y, z, note, color, createdBy, maxPins, radius
                    );
                    if (router.discordBridge() != null) {
                        String creatorUuid = router.avatarManager() != null
                            ? router.avatarManager().resolveUuidByName(created.createdBy())
                            : null;
                        router.discordBridge().sendPinCreated(created, creatorUuid);
                    }
                    notifyStreams();
                    return router.withPin(router.json(201, HttpRouter.GSON.toJson(PinStore.toJsonObject(created))));
                } catch (PinStore.PinLimitReachedException e) {
                    return router.withPin(router.jsonError(409, e.getMessage()));
                } catch (IllegalArgumentException e) {
                    return router.withPin(router.jsonError(400, e.getMessage()));
                }
            }

            if ("PUT".equalsIgnoreCase(method) || "PATCH".equalsIgnoreCase(method)) {
                if (cfg != null && !cfg.enableWebPinEditing && !admin) {
                    return router.withPin(router.jsonError(403, "Web pin editing is disabled"));
                }
                Map<String, String> params = req.query();
                String id = params.get("id");
                if (id == null || id.isBlank()) {
                    return router.withPin(router.jsonError(400, "Missing id query parameter"));
                }
                var parsed = router.parseJsonObject(req);
                if (parsed.error() != null) {
                    return router.withPin(parsed.error());
                }
                try {
                    JsonObject body = parsed.body();
                    String name = HttpRouter.getOptionalString(body, "name");
                    String category = HttpRouter.getOptionalString(body, "category");
                    String dimension = HttpRouter.getOptionalString(body, "dimension");
                    Integer x = HttpRouter.getOptionalInt(body, "x");
                    Integer y = HttpRouter.getOptionalInt(body, "y");
                    Integer z = HttpRouter.getOptionalInt(body, "z");
                    String note = HttpRouter.getOptionalString(body, "note");
                    String color = HttpRouter.getOptionalString(body, "color");
                    Boolean locked = HttpRouter.getOptionalBoolean(body, "locked");
                    Integer radius = HttpRouter.getOptionalInt(body, "radius");

                    PinStore.Pin updated = pinStore.updatePin(
                        id, name, category, dimension, x, y, z, note, color, locked, radius, admin
                    );
                    notifyStreams();
                    return router.withPin(router.json(200, HttpRouter.GSON.toJson(PinStore.toJsonObject(updated))));
                } catch (PinStore.PinNotFoundException e) {
                    return router.withPin(router.jsonError(404, e.getMessage()));
                } catch (PinStore.PinLockedException e) {
                    return router.withPin(router.jsonError(403, e.getMessage()));
                } catch (IllegalArgumentException e) {
                    return router.withPin(router.jsonError(400, e.getMessage()));
                }
            }

            if ("DELETE".equalsIgnoreCase(method)) {
                if (cfg != null && !cfg.enableWebPinEditing && !admin) {
                    return router.withPin(router.jsonError(403, "Web pin editing is disabled"));
                }
                Map<String, String> params = req.query();
                String id = params.get("id");
                if (id == null || id.isBlank()) {
                    return router.withPin(router.jsonError(400, "Missing id query parameter"));
                }
                try {
                    PinStore.Pin deleted = pinStore.deletePin(id, admin);
                    JsonObject result = new JsonObject();
                    result.addProperty("deleted", true);
                    result.addProperty("id", deleted.id());
                    notifyStreams();
                    return router.withPin(router.json(200, HttpRouter.GSON.toJson(result)));
                } catch (PinStore.PinNotFoundException e) {
                    return router.withPin(router.jsonError(404, e.getMessage()));
                } catch (PinStore.PinLockedException e) {
                    return router.withPin(router.jsonError(403, e.getMessage()));
                } catch (IllegalArgumentException e) {
                    return router.withPin(router.jsonError(400, e.getMessage()));
                }
            }

            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        } catch (PinStore.PinStorageException e) {
            return router.withPin(router.jsonError(503, e.getMessage()));
        }
    }

    Response handleCollections(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        PinStore pinStore = router.pinStore();
        if (pinStore == null) {
            return router.withPin(router.jsonError(503, "Collection storage unavailable"));
        }
        if ("GET".equals(method)) {
            return router.withPin(router.json(200, HttpRouter.GSON.toJson(pinStore.collections.list(pinStore.pinIds()))));
        }
        if (!Set.of("POST", "PUT", "DELETE").contains(method)) {
            return router.withPin(router.jsonError(405, "Method Not Allowed"));
        }
        WebViewConfig cfg = router.config();
        if ((cfg == null || !cfg.enableWebPinEditing) && !router.isAdmin(req)) {
            return router.withPin(router.jsonError(403, "Web collection editing is disabled"));
        }
        String id = req.query().get("id");
        if (!"POST".equals(method) && (id == null || id.isBlank())) {
            return router.withPin(router.jsonError(400, "Collection ID is required"));
        }
        try {
            if ("DELETE".equals(method)) {
                if (pinStore.collections.delete(id)) {
                    notifyStreams();
                    return router.withPin(router.json(200, "{\"deleted\":true}"));
                }
                return router.withPin(router.jsonError(404, "Collection not found"));
            }
            var parsed = router.parseJsonObject(req, 64 * 1024);
            if (parsed.error() != null) {
                return router.withPin(parsed.error());
            }
            JsonObject body = parsed.body();
            JsonElement members = body.get("pinIds");
            if (members == null || !members.isJsonArray() || members.getAsJsonArray().size() > WaypointCollections.MAX_MEMBERS) {
                throw new IllegalArgumentException("Expected up to 500 waypoint IDs");
            }
            var pinIds = new java.util.ArrayList<String>();
            for (JsonElement entry : members.getAsJsonArray()) {
                if (!entry.isJsonPrimitive() || !entry.getAsJsonPrimitive().isString()) {
                    throw new IllegalArgumentException("Waypoint IDs must be strings");
                }
                pinIds.add(entry.getAsString());
            }
            var saved = pinStore.collections.save(
                "POST".equals(method) ? null : id,
                HttpRouter.getOptionalString(body, "name"),
                pinIds,
                pinStore.pinIds()
            );
            if (saved == null) {
                return router.withPin(router.jsonError(404, "Collection not found"));
            }
            notifyStreams();
            return router.withPin(router.json("POST".equals(method) ? 201 : 200, HttpRouter.GSON.toJson(saved)));
        } catch (IllegalArgumentException ex) {
            return router.withPin(router.jsonError(400, ex.getMessage()));
        } catch (java.io.IOException ex) {
            return router.withPin(router.jsonError(500, "Could not save waypoint collections"));
        }
    }

    Response handlePortalPairs(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        PinStore pinStore = router.pinStore();
        if (pinStore == null) {
            return router.withPin(router.jsonError(503, "Portal pair storage unavailable"));
        }
        try {
            switch (method) {
                case "GET": {
                    JsonObject result = new JsonObject();
                    result.add("pairs", HttpRouter.GSON.toJsonTree(pinStore.portalPairs.list()));
                    JsonArray portals = new JsonArray();
                    for (var pin : pinStore.listPins(null)) {
                        if (PortalPairs.eligible(pin, PortalPairs.OVERWORLD) || PortalPairs.eligible(pin, PortalPairs.NETHER)) {
                            portals.add(PinStore.toJsonObject(pin));
                        }
                    }
                    result.add("portals", portals);
                    return router.withPin(router.json(200, HttpRouter.GSON.toJson(result)));
                }
                case "POST": {
                    var parsed = router.parseJsonObject(req);
                    if (parsed.error() != null) {
                        return router.withPin(parsed.error());
                    }
                    JsonObject body = parsed.body();
                    var pair = pinStore.pairPortals(
                        HttpRouter.getOptionalString(body, "overworldId"),
                        HttpRouter.getOptionalString(body, "netherId")
                    );
                    notifyStreams();
                    return router.withPin(router.json(201, HttpRouter.GSON.toJson(pair)));
                }
                case "DELETE": {
                    String id = req.query().get("id");
                    if (id == null || id.isBlank()) {
                        return router.withPin(router.jsonError(400, "Portal pair ID is required"));
                    }
                    if (!pinStore.portalPairs.remove(id)) {
                        return router.withPin(router.jsonError(404, "Portal pair not found"));
                    }
                    notifyStreams();
                    return router.withPin(router.json(200, "{\"deleted\":true}"));
                }
                default:
                    return router.withPin(router.jsonError(405, "Method Not Allowed"));
            }
        } catch (IllegalArgumentException ex) {
            return router.withPin(router.jsonError(400, ex.getMessage()));
        } catch (java.io.IOException ex) {
            return router.withPin(router.jsonError(500, "Could not write portal pairs"));
        }
    }

    private void notifyStreams() {
        router.sseHub().notifyPublicChanged();
        router.sseHub().notifyAdminChanged();
    }
}
