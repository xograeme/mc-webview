package com.mcwebview;

import com.google.gson.JsonObject;

import com.mcwebview.HttpRouter.Request;
import com.mcwebview.HttpRouter.Response;

final class CommunityRoutes {
    private final HttpRouter router;

    CommunityRoutes(HttpRouter router) {
        this.router = router;
    }

    Response handleCommunity(Request req) {
        String method = req.method();
        if ("OPTIONS".equalsIgnoreCase(method)) {
            return router.withPin(router.noContent());
        }
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            Response res = router.jsonError(405, "Method Not Allowed");
            res.headers().put("Allow", "GET, HEAD, OPTIONS");
            return router.withPin(res);
        }
        JsonObject payload = router.community().publicJson(System.currentTimeMillis());
        if ("HEAD".equalsIgnoreCase(method)) {
            return router.withPin(new Response(200, HttpRouter.jsonHeaders(), new byte[0]));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(payload)));
    }

    Response handleAdminCommunity(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        if ("GET".equalsIgnoreCase(method) || "HEAD".equalsIgnoreCase(method)) {
            JsonObject payload = router.community().adminJson();
            if ("HEAD".equalsIgnoreCase(method)) {
                return router.withPin(new Response(200, HttpRouter.jsonHeaders(), new byte[0]));
            }
            return router.withPin(router.json(200, payload.toString()));
        }
        if (!"POST".equalsIgnoreCase(method)) {
            Response res = router.jsonError(405, "Method Not Allowed");
            res.headers().put("Allow", "GET, HEAD, POST, OPTIONS");
            return router.withPin(res);
        }
        var parsed = router.parseJsonObject(req, 32 * 1024);
        if (parsed.error() != null) {
            return router.withPin(parsed.error());
        }
        try {
            router.community().handleAction(parsed.body());
            JsonObject payload = router.community().adminJson();
            return router.withPin(router.json(200, payload.toString()));
        } catch (TourProgressStore.TourStorageException ex) {
            return router.withPin(router.jsonError(503, ex.getMessage()));
        } catch (CommunityHub.CommunityStorageException ex) {
            return router.withPin(router.jsonError(503, ex.getMessage()));
        } catch (IllegalArgumentException ex) {
            return router.withPin(router.jsonError(400, ex.getMessage()));
        }
    }

    Response handleAdminTourProgress(Request req) {
        String method = req.method();
        if ("OPTIONS".equals(method)) {
            return router.withPin(router.noContent());
        }
        Response denied = router.requireAdmin(req);
        if (denied != null) {
            return denied;
        }
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            Response res = router.jsonError(405, "Method Not Allowed");
            res.headers().put("Allow", "GET, HEAD, OPTIONS");
            return router.withPin(res);
        }
        String eventIdParam = req.query().get("eventId");
        if (eventIdParam == null) {
            return router.withPin(router.jsonError(400, "Missing eventId query parameter"));
        }
        String eventId = eventIdParam.trim();
        if (eventId.isEmpty() || eventId.length() > 128
            || eventId.chars().anyMatch(ch -> ch < 0x20 || ch == 0x7f)) {
            return router.withPin(router.jsonError(400, "Invalid eventId query parameter"));
        }
        JsonObject payload = router.community().adminTourProgressJson(eventId);
        if (payload == null) {
            return router.withPin(router.jsonError(404, "Event not found"));
        }
        if ("HEAD".equalsIgnoreCase(method)) {
            return router.withPin(new Response(200, HttpRouter.jsonHeaders(), new byte[0]));
        }
        return router.withPin(router.json(200, HttpRouter.GSON.toJson(payload)));
    }
}
