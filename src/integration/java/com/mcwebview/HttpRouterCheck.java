package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Fast, socket-free in-process checks for HttpRouter.handle(Request). */
public final class HttpRouterCheck {
    private static final String TOKEN = "test-secret-token";

    private static void check(boolean ok, String detail) {
        TestFixtures.check(ok, detail);
    }

    private static HttpRouter.Request request(String method, String path) {
        return request(method, path, null, Map.of(), null);
    }

    private static HttpRouter.Request request(String method, String path, String rawQuery,
                                              Map<String, String> headers, String body) {
        return new HttpRouter.Request(
            method,
            path,
            rawQuery,
            headers == null ? Map.of() : headers,
            body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8)
        );
    }

    private static Map<String, String> headers(String... keyValues) {
        Map<String, String> headers = new LinkedHashMap<>();
        for (int i = 0; i < keyValues.length; i += 2) {
            headers.put(keyValues[i], keyValues[i + 1]);
        }
        return headers;
    }

    private static Map<String, String> adminHeaders() {
        return headers("X-Admin-Token", TOKEN);
    }

    private static Map<String, String> mixedCaseAdminHeaders() {
        return headers("x-admin-token", TOKEN);
    }

    private static String bodyText(HttpRouter.Response res) {
        return new String(res.body(), StandardCharsets.UTF_8);
    }

    private static String header(HttpRouter.Response res, String name) {
        if (res.headers() == null) return null;
        for (Map.Entry<String, String> entry : res.headers().entrySet()) {
            if (entry.getKey() != null && entry.getKey().equalsIgnoreCase(name)) {
                return entry.getValue();
            }
        }
        return null;
    }

    private static void expectStatus(HttpRouter.Response res, int expected, String label) {
        check(res.status() == expected,
            label + ": expected " + expected + " but got " + res.status() + " body=" + bodyText(res));
    }

    private static void expectHeader(HttpRouter.Response res, String name, String expected, String label) {
        String actual = header(res, name);
        check(expected.equals(actual),
            label + ": expected " + name + "=" + expected + " but got " + actual);
    }

    private static void expectStaticAsset(HttpRouter router, String path, String contentType) {
        String label = "GET " + path;
        HttpRouter.Response res = router.handle(request("GET", path));
        expectStatus(res, 200, label);
        expectHeader(res, "Content-Type", contentType, label);
        expectHeader(res, "Cache-Control", "no-cache", label);
        expectHeader(res, "X-Content-Type-Options", "nosniff", label);
        check(res.body().length > 0, label + ": expected non-empty body");
        String etag = header(res, "ETag");
        check(etag != null && etag.length() > 2 && etag.startsWith("\"") && etag.endsWith("\""),
            label + ": expected quoted ETag, got " + etag);

        HttpRouter.Response notModified = router.handle(request("GET", path, null,
            headers("If-None-Match", etag), null));
        expectStatus(notModified, 304, label + " If-None-Match");
        check(notModified.body().length == 0, label + " If-None-Match: expected empty body");
        expectHeader(notModified, "ETag", etag, label + " If-None-Match");
        expectHeader(notModified, "Cache-Control", "no-cache", label + " If-None-Match");

        HttpRouter.Response head = router.handle(request("HEAD", path));
        expectStatus(head, 200, label + " HEAD");
        check(head.body().length == 0, label + " HEAD: expected empty body");
        expectHeader(head, "Content-Type", contentType, label + " HEAD");
        expectHeader(head, "ETag", etag, label + " HEAD");
    }

    private static JsonElement json(HttpRouter.Response res, String label) {
        try {
            return JsonParser.parseString(bodyText(res));
        } catch (RuntimeException ex) {
            throw new AssertionError(label + ": invalid JSON body=" + bodyText(res), ex);
        }
    }

    private static JsonObject jsonObject(HttpRouter.Response res, String label) {
        JsonElement el = json(res, label);
        check(el != null && el.isJsonObject(), label + ": expected JSON object but got " + bodyText(res));
        return el.getAsJsonObject();
    }

    private static JsonArray jsonArray(HttpRouter.Response res, String label) {
        JsonElement el = json(res, label);
        check(el != null && el.isJsonArray(), label + ": expected JSON array but got " + bodyText(res));
        return el.getAsJsonArray();
    }

    private static boolean arrayContainsId(JsonArray array, String id) {
        for (JsonElement entry : array) {
            if (entry.isJsonObject()
                && entry.getAsJsonObject().has("id")
                && id.equals(entry.getAsJsonObject().get("id").getAsString())) {
                return true;
            }
        }
        return false;
    }

    private static String queryId(String id) {
        return "id=" + URLEncoder.encode(id, StandardCharsets.UTF_8);
    }

    public static void main(String[] args) throws Exception {
        Path dir = TestFixtures.createTempDir("http-router-check");
        PinStore pinStore = new PinStore();
        CommunityHub community = new CommunityHub(CommunityHub.WaypointCatalog.fromPinStore(pinStore));
        PlayerAccessManager access = new PlayerAccessManager(null);
        try {
            pinStore.start(dir.resolve("mcwebview-pins.json"));
            community.start(dir.resolve("mcwebview-community.json"), dir.resolve("mcwebview-tour-progress.json"));

            HttpRouter router = new HttpRouter(new WebViewHttpServer.Dependencies(
                null, null, pinStore, null, null, null, community, access
            ));

            WebViewConfig config = new WebViewConfig();
            config.allowCors = true;
            // Current WebViewConfig exposes enableWebPinEditing; the older
            // enablePins/allowPublicPinCreation names are not fields on this class.
            config.enableWebPinEditing = true;
            config.adminToken = TOKEN;
            router.setConfig(config);

            // a) OPTIONS preflight headers.
            HttpRouter.Response preflight = router.handle(request("OPTIONS", "/api/pins"));
            expectStatus(preflight, 204, "OPTIONS preflight");
            expectHeader(preflight, "Access-Control-Allow-Origin", "*", "OPTIONS preflight");
            expectHeader(preflight, "X-Content-Type-Options", "nosniff", "OPTIONS preflight");
            check(preflight.body().length == 0, "OPTIONS preflight: expected empty body");

            // b) HEAD responses for JSON and static routes.
            HttpRouter.Response headCommunity = router.handle(request("HEAD", "/api/community"));
            expectStatus(headCommunity, 200, "HEAD /api/community");
            check(headCommunity.body().length == 0, "HEAD /api/community: expected empty body");
            expectHeader(headCommunity, "Content-Type", "application/json; charset=utf-8", "HEAD /api/community");

            HttpRouter.Response headRoot = router.handle(request("HEAD", "/"));
            expectStatus(headRoot, 200, "HEAD /");
            check(headRoot.body().length == 0, "HEAD /: expected empty body");
            expectHeader(headRoot, "Content-Type", "text/html; charset=utf-8", "HEAD /");

            // c) Admin auth enforcement on /api/admin/community.
            WebViewConfig blankConfig = new WebViewConfig();
            blankConfig.allowCors = true;
            blankConfig.enableWebPinEditing = true;
            blankConfig.adminToken = "";
            router.setConfig(blankConfig);
            HttpRouter.Response blankToken = router.handle(request("GET", "/api/admin/community"));
            expectStatus(blankToken, 503, "blank adminToken");
            expectHeader(blankToken, "Content-Type", "application/json; charset=utf-8", "blank adminToken");

            blankConfig.adminToken = null;
            expectStatus(router.handle(request("GET", "/api/admin/community")), 503, "null adminToken");
            router.setConfig(config);

            expectStatus(router.handle(request("GET", "/api/admin/community")), 401, "missing admin token");
            expectStatus(router.handle(request("GET", "/api/admin/community", null,
                headers("X-Admin-Token", "wrong-token"), null)), 401, "wrong admin token");
            HttpRouter.Response validAdmin = router.handle(request("GET", "/api/admin/community", null,
                adminHeaders(), null));
            expectStatus(validAdmin, 200, "valid admin token");
            expectHeader(validAdmin, "Content-Type", "application/json; charset=utf-8", "valid admin token");
            HttpRouter.Response mixedCaseAdmin = router.handle(request("GET", "/api/admin/community", null,
                mixedCaseAdminHeaders(), null));
            expectStatus(mixedCaseAdmin, 200, "mixed-case admin token header");

            // d) Community routes.
            HttpRouter.Response initialCommunity = router.handle(request("GET", "/api/community"));
            expectStatus(initialCommunity, 200, "GET /api/community");
            expectHeader(initialCommunity, "Content-Type", "application/json; charset=utf-8", "GET /api/community");
            JsonObject initialCommunityJson = jsonObject(initialCommunity, "GET /api/community");
            check(initialCommunityJson.has("enabled")
                && !initialCommunityJson.get("enabled").getAsBoolean(),
                "GET /api/community: expected enabled=false, body=" + bodyText(initialCommunity));

            HttpRouter.Response enableCommunity = router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"setEnabled\",\"enabled\":true}"));
            expectStatus(enableCommunity, 200, "POST setEnabled");
            JsonObject enabledAdminJson = jsonObject(enableCommunity, "POST setEnabled");
            check(enabledAdminJson.get("enabled").getAsBoolean(),
                "POST setEnabled: expected enabled=true in admin response");

            HttpRouter.Response enabledCommunity = router.handle(request("GET", "/api/community"));
            expectStatus(enabledCommunity, 200, "GET /api/community enabled");
            JsonObject enabledCommunityJson = jsonObject(enabledCommunity, "GET /api/community enabled");
            check(enabledCommunityJson.get("enabled").getAsBoolean(),
                "GET /api/community: expected enabled=true after setEnabled");

            HttpRouter.Response invalidCommunityAction = router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"notARealAction\"}"));
            expectStatus(invalidCommunityAction, 400, "POST invalid community action");

            HttpRouter.Response missingTour = router.handle(request(
                "GET", "/api/admin/tour-progress", "eventId=missing", adminHeaders(), null));
            expectStatus(missingTour, 404, "GET tour-progress missing event");

            HttpRouter.Response missingTourParam = router.handle(request(
                "GET", "/api/admin/tour-progress", null, adminHeaders(), null));
            expectStatus(missingTourParam, 400, "GET tour-progress missing param");

            // d2) Event duplication and missing-place publish guard via /api/admin/community.
            HttpRouter.Response routeStop1 = router.handle(request(
                "POST", "/api/pins", null, Map.of(),
                "{\"name\":\"Stop One\",\"category\":\"poi\",\"dimension\":\"minecraft:overworld\","
                    + "\"x\":1,\"y\":64,\"z\":1}"));
            expectStatus(routeStop1, 201, "POST stop 1");
            String stop1Id = jsonObject(routeStop1, "POST stop 1").get("id").getAsString();

            HttpRouter.Response routeStop2 = router.handle(request(
                "POST", "/api/pins", null, Map.of(),
                "{\"name\":\"Stop Two\",\"category\":\"poi\",\"dimension\":\"minecraft:overworld\","
                    + "\"x\":20,\"y\":64,\"z\":20}"));
            expectStatus(routeStop2, 201, "POST stop 2");
            String stop2Id = jsonObject(routeStop2, "POST stop 2").get("id").getAsString();

            long routerEventStart = System.currentTimeMillis() + 3_600_000L;
            HttpRouter.Response savedRouteEvent = router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"saveEvent\",\"title\":\"Router Route\",\"targetType\":\"route\","
                    + "\"routePinIds\":[\"" + stop1Id + "\",\"" + stop2Id + "\"],"
                    + "\"startsAt\":" + routerEventStart + "}"));
            expectStatus(savedRouteEvent, 200, "POST saveEvent route");
            String sourceEventId = jsonObject(savedRouteEvent, "POST saveEvent route")
                .getAsJsonArray("events").get(0).getAsJsonObject().get("id").getAsString();

            HttpRouter.Response dupMissingStart = router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"duplicateEvent\",\"id\":\"" + sourceEventId + "\"}"));
            expectStatus(dupMissingStart, 400, "POST duplicateEvent missing startsAt");

            long dupStart = routerEventStart + 86_400_000L;
            HttpRouter.Response duplicated = router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"duplicateEvent\",\"id\":\"" + sourceEventId + "\",\"startsAt\":" + dupStart + "}"));
            expectStatus(duplicated, 200, "POST duplicateEvent valid");
            JsonArray dupEvents = jsonObject(duplicated, "POST duplicateEvent valid").getAsJsonArray("events");
            check(dupEvents.size() == 2, "POST duplicateEvent: expected 2 events");
            String dupEventId = null;
            for (JsonElement entry : dupEvents) {
                JsonObject ev = entry.getAsJsonObject();
                String evId = ev.get("id").getAsString();
                if (!evId.equals(sourceEventId)) {
                    dupEventId = evId;
                    check("draft".equals(ev.get("status").getAsString()),
                        "POST duplicateEvent: expected draft status");
                }
            }
            check(dupEventId != null, "POST duplicateEvent: expected new event id");

            expectStatus(router.handle(request("DELETE", "/api/pins", queryId(stop2Id), Map.of(), null)),
                200, "DELETE stop 2");
            HttpRouter.Response publishMissingStop = router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"publishEvent\",\"id\":\"" + dupEventId + "\"}"));
            expectStatus(publishMissingStop, 400, "POST publishEvent with deleted stop");
            expectStatus(router.handle(request("DELETE", "/api/pins", queryId(stop1Id), Map.of(), null)),
                200, "DELETE stop 1 cleanup");
            expectStatus(router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"deleteEvent\",\"id\":\"" + dupEventId + "\"}")), 200, "cleanup dup event");
            expectStatus(router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"deleteEvent\",\"id\":\"" + sourceEventId + "\"}")), 200, "cleanup source event");

            // d3) Public RFC 5545 calendar download route: GET/HEAD /api/community/event.ics.
            expectStatus(router.handle(request("OPTIONS", "/api/community/event.ics")),
                204, "OPTIONS /api/community/event.ics");
            HttpRouter.Response icsPost = router.handle(request("POST", "/api/community/event.ics"));
            expectStatus(icsPost, 405, "POST /api/community/event.ics");
            expectHeader(icsPost, "Allow", "GET, HEAD, OPTIONS", "POST /api/community/event.ics");

            expectStatus(router.handle(request("GET", "/api/community/event.ics")),
                400, "GET /api/community/event.ics missing id");
            expectStatus(router.handle(request("GET", "/api/community/event.ics", "id=%0A", Map.of(), null)),
                400, "GET /api/community/event.ics invalid id");

            HttpRouter.Response icsAreaPin = router.handle(request(
                "POST", "/api/pins", null, Map.of(),
                "{\"name\":\"Calendar Plaza\",\"category\":\"poi\",\"dimension\":\"minecraft:overworld\","
                    + "\"x\":5,\"y\":64,\"z\":5,\"radius\":20}"));
            expectStatus(icsAreaPin, 201, "POST calendar area pin");
            String icsAreaPinId = jsonObject(icsAreaPin, "POST calendar area pin").get("id").getAsString();

            long icsStart = System.currentTimeMillis() + 7_200_000L;
            HttpRouter.Response icsDraft = router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"saveEvent\",\"title\":\"Calendar Meetup\",\"targetType\":\"area\","
                    + "\"areaPinId\":\"" + icsAreaPinId + "\",\"startsAt\":" + icsStart + "}"));
            expectStatus(icsDraft, 200, "POST saveEvent calendar draft");
            String icsEventId = jsonObject(icsDraft, "POST saveEvent calendar draft")
                .getAsJsonArray("events").get(0).getAsJsonObject().get("id").getAsString();

            expectStatus(router.handle(request("GET", "/api/community/event.ics", queryId(icsEventId), Map.of(), null)),
                404, "GET /api/community/event.ics draft event");

            expectStatus(router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"publishEvent\",\"id\":\"" + icsEventId + "\"}")), 200, "publish calendar event");

            HttpRouter.Response icsOk = router.handle(request(
                "GET", "/api/community/event.ics", queryId(icsEventId),
                headers("Host", "map.example.com"), null));
            expectStatus(icsOk, 200, "GET /api/community/event.ics published upcoming");
            expectHeader(icsOk, "Content-Type", "text/calendar; charset=utf-8", "GET /api/community/event.ics");
            String disposition = header(icsOk, "Content-Disposition");
            check(disposition != null && disposition.startsWith("attachment; filename=\"") && disposition.endsWith(".ics\""),
                "GET /api/community/event.ics: expected .ics attachment Content-Disposition, got " + disposition);
            String icsBody = bodyText(icsOk);
            check(icsBody.contains("BEGIN:VCALENDAR"), "GET /api/community/event.ics: missing BEGIN:VCALENDAR");
            check(icsBody.contains("URL:http://map.example.com/?event=" + icsEventId),
                "GET /api/community/event.ics: expected Host-derived URL, body=" + icsBody);

            HttpRouter.Response icsHead = router.handle(request(
                "HEAD", "/api/community/event.ics", queryId(icsEventId),
                headers("Host", "map.example.com"), null));
            expectStatus(icsHead, 200, "HEAD /api/community/event.ics");
            expectHeader(icsHead, "Content-Type", "text/calendar; charset=utf-8", "HEAD /api/community/event.ics");
            check(icsHead.body().length == 0, "HEAD /api/community/event.ics: expected empty body");

            expectStatus(router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"setEnabled\",\"enabled\":false}")), 200, "disable community for ics");
            expectStatus(router.handle(request("GET", "/api/community/event.ics", queryId(icsEventId), Map.of(), null)),
                404, "GET /api/community/event.ics while community disabled");
            expectStatus(router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"setEnabled\",\"enabled\":true}")), 200, "re-enable community after ics");

            expectStatus(router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"cancelEvent\",\"id\":\"" + icsEventId + "\"}")), 200, "cancel calendar event");
            expectStatus(router.handle(request("GET", "/api/community/event.ics", queryId(icsEventId), Map.of(), null)),
                404, "GET /api/community/event.ics cancelled event");

            expectStatus(router.handle(request(
                "POST", "/api/admin/community", null, adminHeaders(),
                "{\"action\":\"deleteEvent\",\"id\":\"" + icsEventId + "\"}")), 200, "cleanup calendar event");
            expectStatus(router.handle(request("DELETE", "/api/pins", queryId(icsAreaPinId), Map.of(), null)),
                200, "cleanup calendar area pin");

            // e) Pin, collection, and portal-pair routes.
            HttpRouter.Response createdPin = router.handle(request(
                "POST", "/api/pins", null, Map.of(),
                "{\"name\":\"Check Pin\",\"category\":\"poi\",\"dimension\":\"minecraft:overworld\","
                    + "\"x\":10,\"y\":64,\"z\":20}"));
            expectStatus(createdPin, 201, "POST /api/pins");
            JsonObject createdPinJson = jsonObject(createdPin, "POST /api/pins");
            String pinId = createdPinJson.get("id").getAsString();
            check(!pinId.isBlank(), "POST /api/pins: expected non-empty id");

            HttpRouter.Response listedPins = router.handle(request("GET", "/api/pins"));
            expectStatus(listedPins, 200, "GET /api/pins");
            JsonArray pinsArray = jsonArray(listedPins, "GET /api/pins");
            check(arrayContainsId(pinsArray, pinId), "GET /api/pins: expected created pin " + pinId);

            HttpRouter.Response updatedPin = router.handle(request(
                "PUT", "/api/pins", queryId(pinId), Map.of(),
                "{\"name\":\"Updated Pin\",\"note\":\"updated in process\"}"));
            expectStatus(updatedPin, 200, "PUT /api/pins");
            JsonObject updatedPinJson = jsonObject(updatedPin, "PUT /api/pins");
            check("Updated Pin".equals(updatedPinJson.get("name").getAsString()),
                "PUT /api/pins: expected updated name");

            HttpRouter.Response oversizedPin = router.handle(request(
                "POST", "/api/pins", null, Map.of(),
                "{\"name\":\"Big Pin\",\"x\":0,\"y\":0,\"z\":0,\"note\":\""
                    + "a".repeat(HttpRouter.MAX_PIN_BODY_BYTES + 1) + "\"}"));
            expectStatus(oversizedPin, 413, "POST /api/pins oversized body");

            HttpRouter.Response deletedPin = router.handle(request("DELETE", "/api/pins", queryId(pinId), Map.of(), null));
            expectStatus(deletedPin, 200, "DELETE /api/pins");
            check(jsonObject(deletedPin, "DELETE /api/pins").get("deleted").getAsBoolean(),
                "DELETE /api/pins: expected deleted=true");

            HttpRouter.Response deletedUnknownPin = router.handle(request(
                "DELETE", "/api/pins", queryId("pin_does_not_exist"), Map.of(), null));
            expectStatus(deletedUnknownPin, 404, "DELETE unknown pin");

            HttpRouter.Response createdCollection = router.handle(request(
                "POST", "/api/collections", null, adminHeaders(),
                "{\"name\":\"Check Collection\",\"pinIds\":[]}"));
            expectStatus(createdCollection, 201, "POST /api/collections");
            JsonObject createdCollectionJson = jsonObject(createdCollection, "POST /api/collections");
            String collectionId = createdCollectionJson.get("id").getAsString();
            check("Check Collection".equals(createdCollectionJson.get("name").getAsString()),
                "POST /api/collections: expected saved name");

            HttpRouter.Response listedCollections = router.handle(request("GET", "/api/collections"));
            expectStatus(listedCollections, 200, "GET /api/collections");
            JsonArray collectionsArray = jsonArray(listedCollections, "GET /api/collections");
            check(arrayContainsId(collectionsArray, collectionId),
                "GET /api/collections: expected created collection " + collectionId);

            HttpRouter.Response portalPairs = router.handle(request(
                "GET", "/api/admin/portal-pairs", null, adminHeaders(), null));
            expectStatus(portalPairs, 200, "GET /api/admin/portal-pairs");
            JsonObject portalPairsJson = jsonObject(portalPairs, "GET /api/admin/portal-pairs");
            check(portalPairsJson.has("pairs") && portalPairsJson.get("pairs").isJsonArray(),
                "GET /api/admin/portal-pairs: expected pairs array");
            check(portalPairsJson.has("portals") && portalPairsJson.get("portals").isJsonArray(),
                "GET /api/admin/portal-pairs: expected portals array");

            // f) Admin access route. With the required PlayerAccessManager(null)
            // there is no MinecraftServer, so the route's availability guard
            // returns 503 JSON for both GET and POST (before action validation).
            HttpRouter.Response accessGet = router.handle(request(
                "GET", "/api/admin/access", null, adminHeaders(), null));
            expectStatus(accessGet, 503, "GET /api/admin/access without MinecraftServer");
            expectHeader(accessGet, "Content-Type", "application/json; charset=utf-8", "GET /api/admin/access");
            JsonObject accessGetJson = jsonObject(accessGet, "GET /api/admin/access");
            check(accessGetJson.has("error")
                && accessGetJson.get("error").getAsString().toLowerCase(Locale.ROOT).contains("not ready"),
                "GET /api/admin/access: expected not-ready JSON error, body=" + bodyText(accessGet));

            HttpRouter.Response accessInvalidAction = router.handle(request(
                "POST", "/api/admin/access", null, adminHeaders(),
                "{\"action\":\"notARealAction\"}"));
            expectStatus(accessInvalidAction, 503, "POST /api/admin/access without MinecraftServer");

            // g) Static routes.
            HttpRouter.Response root = router.handle(request("GET", "/"));
            expectStatus(root, 200, "GET /");
            expectHeader(root, "Content-Type", "text/html; charset=utf-8", "GET /");
            check(root.body().length > 0, "GET /: expected non-empty body");

            HttpRouter.Response adminPage = router.handle(request("GET", "/admin"));
            expectStatus(adminPage, 200, "GET /admin");
            expectHeader(adminPage, "Content-Type", "text/html; charset=utf-8", "GET /admin");
            check(adminPage.body().length > 0, "GET /admin: expected non-empty body");

            String cssType = "text/css; charset=utf-8";
            String jsType = "application/javascript; charset=utf-8";
            for (String cssPath : List.of("/base.css", "/map.css", "/admin.css", "/holiday.css")) {
                expectStaticAsset(router, cssPath, cssType);
            }
            for (String jsPath : List.of(
                "/shared/core.js",
                "/web/shared/core.js",
                "/shared/atlas-domain.js",
                "/web/shared/atlas-domain.js"
            )) {
                expectStaticAsset(router, jsPath, jsType);
            }

            for (String unknownPath : List.of(
                "/does-not-exist",
                "/style.css",
                "/web/base.css",
                "/shared/missing.js",
                "/web/shared/missing.js",
                "/shared/core.js/extra",
                "/web/shared/core.js/",
                "/web/shared//core.js"
            )) {
                expectStatus(router.handle(request("GET", unknownPath)), 404, "GET " + unknownPath);
            }

            HttpRouter.Response postRoot = router.handle(request("POST", "/"));
            expectStatus(postRoot, 405, "POST /");
        } finally {
            try {
                community.stop();
            } finally {
                try {
                    pinStore.stop();
                } finally {
                    TestFixtures.deleteTree(dir);
                }
            }
        }
        System.out.println("HttpRouter checks passed");
    }
}
