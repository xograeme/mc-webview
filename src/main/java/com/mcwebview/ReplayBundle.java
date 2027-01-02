package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Read-only, allowlisted replay payloads reconstructed from public event projections
 * and aggregate incident samples. No names, labels, IDs, or absolute timestamps leave here.
 */
final class ReplayBundle {
    static final int SCHEMA_VERSION = 1;
    static final int MAX_PINS = 64;
    static final int MAX_ROUTE = 32;
    static final int MAX_FRAMES = 120;
    static final int MAX_TILES = 4;
    static final int MAX_TILE_BYTES = 512 * 1024;
    static final int OVERVIEW_SCALE = 16;
    static final int OVERVIEW_BLOCK_SPAN = RegionTileEngine.TILE_SIZE * OVERVIEW_SCALE;
    private static final int MAX_TILE_ATTEMPTS = 8;
    private static final long MAX_RELATIVE_MS = 30L * 24 * 60 * 60 * 1000;
    private static final int MAX_XZ = 30_000_000;
    private static final int MIN_Y = -2048;
    private static final int MAX_Y = 2048;
    private static final int MAX_MSPT = 1_000_000;
    private static final int MAX_COUNT = 100_000_000;
    private static final Set<String> DIMENSIONS = Set.of(
        "minecraft:overworld",
        "minecraft:the_nether",
        "minecraft:the_end"
    );

    @FunctionalInterface
    interface TileSource {
        byte[] overviewPng(String dim, int rx, int rz);
    }

    static final class ReplayException extends Exception {
        private final int status;

        ReplayException(int status, String message) {
            super(message);
            this.status = status;
        }

        int status() {
            return status;
        }
    }

    private record Point(String dimension, int x, int y, int z) {}
    private record TileKey(String dim, int rx, int rz) {}

    static JsonObject buildTour(
        CommunityHub community,
        PinStore pinStore,
        long now,
        String eventId,
        TileSource tileSource
    ) throws ReplayException {
        if (community == null || eventId == null) {
            throw new ReplayException(404, "Published ended recap not found");
        }
        JsonObject publicRoot = community.publicJson(now);
        JsonObject event = findPublicEvent(publicRoot, eventId);
        if (event == null) {
            throw new ReplayException(404, "Published ended recap not found");
        }
        if (!"ended".equals(stringOrNull(event, "status"))) {
            throw new ReplayException(404, "Published ended recap not found");
        }
        JsonObject recap = objectOrNull(event, "recap");
        if (recap == null) {
            throw new ReplayException(404, "Published ended recap not found");
        }
        boolean hunt = booleanOrFalse(event, "huntMode");
        String targetType = stringOrNull(event, "targetType");
        if (!"route".equals(targetType) && !"area".equals(targetType)) {
            throw new ReplayException(404, "Replay is unavailable for this event");
        }
        Long startsAt = readLong(event.get("startsAt"));
        Long endsAt = readLong(event.get("endsAt"));
        if (startsAt == null || endsAt == null || startsAt <= 0 || endsAt <= startsAt) {
            throw new ReplayException(404, "Published ended recap not found");
        }
        long duration;
        try {
            duration = Math.subtractExact(endsAt, startsAt);
        } catch (ArithmeticException ex) {
            throw new ReplayException(404, "Published ended recap not found");
        }
        if (duration > MAX_RELATIVE_MS) throw new ReplayException(400, "Replay cannot exceed 30 days");
        Integer attendance = readBoundedInt(recap.get("attendance"), 0, MAX_COUNT);
        Integer completed = readBoundedInt(recap.get("completed"), 0, MAX_COUNT);
        if (attendance == null || completed == null) {
            throw new ReplayException(404, "Published ended recap not found");
        }

        List<Point> pins = new ArrayList<>();
        List<Integer> route = new ArrayList<>();
        JsonObject destination = objectOrNull(event, "destination");
        if (!hunt && destination != null && "route".equals(targetType)
            && "route".equals(stringOrNull(destination, "type"))) {
            collectRoute(destination, pinStore, pins, route);
        } else if (!hunt && destination != null && "area".equals(targetType)
            && "area".equals(stringOrNull(destination, "type"))) {
            collectArea(destination, pins);
        }

        JsonArray frameArray = new JsonArray();
        JsonObject startFrame = new JsonObject();
        startFrame.addProperty("atMs", 0L);
        startFrame.addProperty("phase", "start");
        frameArray.add(startFrame);
        JsonObject endFrame = new JsonObject();
        endFrame.addProperty("atMs", duration);
        endFrame.addProperty("phase", "end");
        endFrame.addProperty("attendance", attendance);
        endFrame.addProperty("completed", completed);
        frameArray.add(endFrame);

        return bundle("tour", pins, route, buildTiles(pins, tileSource), frameArray);
    }

    static JsonObject buildIncident(ServerOpsRuntime ops, int reportIndex) throws ReplayException {
        if (ops == null || !ops.available()) {
            throw new ReplayException(404, "Incident report not found");
        }
        IncidentCapture.Snapshot snapshot = ops.incidentsSnapshot();
        if (snapshot == null || reportIndex < 0 || reportIndex >= snapshot.reports().size()) {
            throw new ReplayException(404, "Incident report not found");
        }
        IncidentCapture.Report report = snapshot.reports().get(reportIndex);
        Map<Long, Integer> onlineByTimestamp = new HashMap<>();
        for (ServerOpsTracker.MetricSample sample : ops.diagnosticSamples()) {
            if (sample != null) {
                onlineByTimestamp.putIfAbsent(sample.ts(), sample.onlineCount());
            }
        }
        List<IncidentCapture.Row> rows = new ArrayList<>(report.rows());
        rows.sort(Comparator.comparingLong(IncidentCapture.Row::ts));
        JsonArray frames = new JsonArray();
        for (IncidentCapture.Row row : rows) {
            if (frames.size() >= MAX_FRAMES) {
                break;
            }
            long atMs = row.ts() - report.started();
            if (atMs < 0 || atMs > MAX_RELATIVE_MS) {
                continue;
            }
            double mspt = row.mspt();
            if (!Double.isFinite(mspt) || mspt < 0.0 || mspt > MAX_MSPT) {
                continue;
            }
            JsonObject frame = new JsonObject();
            frame.addProperty("atMs", atMs);
            frame.addProperty("mspt", mspt);
            double tps = row.tps();
            if (Double.isFinite(tps) && tps >= 0.0 && tps <= 1000.0) {
                frame.addProperty("tps", tps);
            }
            if (row.chunks() >= 0 && row.chunks() <= MAX_COUNT) {
                frame.addProperty("loadedChunks", row.chunks());
            }
            if (row.queue() >= 0 && row.queue() <= MAX_COUNT) {
                frame.addProperty("queuedChunks", row.queue());
            }
            Integer online = onlineByTimestamp.get(row.ts());
            if (online != null && online >= 0 && online <= MAX_COUNT) {
                frame.addProperty("onlinePlayers", online);
            }
            frames.add(frame);
        }
        if (frames.isEmpty()) {
            double peak = report.peak();
            if (!Double.isFinite(peak) || peak < 0 || peak > MAX_MSPT) {
                throw new ReplayException(404, "Incident measurements not found");
            }
            // A server restart retains the summary but discards detailed samples.
            JsonObject frame = new JsonObject();
            frame.addProperty("atMs", 0);
            frame.addProperty("mspt", peak);
            frames.add(frame);
        }
        return bundle("incident", List.of(), List.of(), new JsonArray(), frames);
    }

    private static void collectRoute(
        JsonObject destination,
        PinStore pinStore,
        List<Point> pins,
        List<Integer> route
    ) {
        JsonElement stopsElement = destination.get("stops");
        if (stopsElement == null || !stopsElement.isJsonArray()) {
            return;
        }
        Map<String, Integer> indexById = new LinkedHashMap<>();
        for (JsonElement element : stopsElement.getAsJsonArray()) {
            if (route.size() >= MAX_ROUTE) {
                break;
            }
            if (!element.isJsonObject()) {
                continue;
            }
            JsonObject stop = element.getAsJsonObject();
            if (booleanOrFalse(stop, "missing")) {
                continue;
            }
            String id = stringOrNull(stop, "id");
            String dimension = stringOrNull(stop, "dimension");
            Integer x = readBoundedInt(stop.get("x"), -MAX_XZ, MAX_XZ);
            Integer z = readBoundedInt(stop.get("z"), -MAX_XZ, MAX_XZ);
            if (x == null || z == null) {
                continue;
            }
            Integer y = resolveRouteY(pinStore, id, dimension, x, z);
            if (y == null || !validPoint(dimension, x, y, z)) {
                continue;
            }
            Integer index = id == null ? null : indexById.get(id);
            if (index == null) {
                if (pins.size() >= MAX_PINS) {
                    continue;
                }
                index = pins.size();
                pins.add(new Point(dimension, x, y, z));
                if (id != null) {
                    indexById.put(id, index);
                }
            }
            route.add(index);
        }
    }

    private static Integer resolveRouteY(
        PinStore pinStore,
        String id,
        String dimension,
        int x,
        int z
    ) {
        if (pinStore != null && id != null && dimension != null) {
            PinStore.Pin pin = pinStore.getPin(id);
            if (pin != null && dimension.equals(pin.dimension()) && pin.x() == x && pin.z() == z) {
                return pin.y();
            }
        }
        return 0;
    }

    private static void collectArea(JsonObject destination, List<Point> pins) {
        if (!booleanOrFalse(destination, "available")) {
            return;
        }
        String dimension = stringOrNull(destination, "dimension");
        Integer x = readBoundedInt(destination.get("x"), -MAX_XZ, MAX_XZ);
        Integer y = readBoundedInt(destination.get("y"), MIN_Y, MAX_Y);
        Integer z = readBoundedInt(destination.get("z"), -MAX_XZ, MAX_XZ);
        if (x != null && y != null && z != null && validPoint(dimension, x, y, z)) {
            pins.add(new Point(dimension, x, y, z));
        }
    }

    private static boolean validPoint(String dimension, int x, int y, int z) {
        return dimension != null
            && DIMENSIONS.contains(dimension)
            && x >= -MAX_XZ && x <= MAX_XZ
            && y >= MIN_Y && y <= MAX_Y
            && z >= -MAX_XZ && z <= MAX_XZ;
    }

    private static JsonArray buildTiles(List<Point> pins, TileSource tileSource) {
        JsonArray tiles = new JsonArray();
        if (tileSource == null || pins.isEmpty()) {
            return tiles;
        }
        Set<TileKey> seen = new HashSet<>();
        int attempts = 0;
        for (Point point : pins) {
            if (tiles.size() >= MAX_TILES || attempts >= MAX_TILE_ATTEMPTS) {
                break;
            }
            TileKey key = new TileKey(
                point.dimension(),
                Math.floorDiv(point.x(), OVERVIEW_BLOCK_SPAN),
                Math.floorDiv(point.z(), OVERVIEW_BLOCK_SPAN)
            );
            if (!seen.add(key)) {
                continue;
            }
            attempts++;
            byte[] png;
            try {
                png = tileSource.overviewPng(key.dim(), key.rx(), key.rz());
            } catch (RuntimeException ignored) {
                continue;
            }
            if (!validOverviewPng(png)) {
                continue;
            }
            JsonObject tile = new JsonObject();
            tile.addProperty("dim", key.dim());
            tile.addProperty("rx", key.rx());
            tile.addProperty("rz", key.rz());
            tile.addProperty("png", Base64.getEncoder().encodeToString(png));
            tiles.add(tile);
        }
        return tiles;
    }

    private static boolean validOverviewPng(byte[] png) {
        if (png == null || png.length < 24 || png.length > MAX_TILE_BYTES) {
            return false;
        }
        int[] signature = {0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
        for (int i = 0; i < signature.length; i++) {
            if ((png[i] & 0xFF) != signature[i]) {
                return false;
            }
        }
        if (png[12] != 'I' || png[13] != 'H' || png[14] != 'D' || png[15] != 'R') {
            return false;
        }
        long width = readUnsignedInt(png, 16);
        long height = readUnsignedInt(png, 20);
        if (width < 1 || height < 1 || width > 512 || height > 512) {
            return false;
        }
        try {
            BufferedImage image = ImageIO.read(new ByteArrayInputStream(png));
            return image != null && image.getWidth() == width && image.getHeight() == height;
        } catch (Exception ex) {
            return false;
        }
    }

    private static long readUnsignedInt(byte[] bytes, int offset) {
        return ((long) (bytes[offset] & 0xFF) << 24)
            | ((long) (bytes[offset + 1] & 0xFF) << 16)
            | ((long) (bytes[offset + 2] & 0xFF) << 8)
            | (long) (bytes[offset + 3] & 0xFF);
    }

    private static JsonObject bundle(
        String kind,
        List<Point> pins,
        List<Integer> route,
        JsonArray tiles,
        JsonArray frames
    ) {
        JsonObject root = new JsonObject();
        root.addProperty("schemaVersion", SCHEMA_VERSION);
        root.addProperty("kind", kind);
        JsonArray pinArray = new JsonArray();
        for (Point point : pins) {
            JsonObject pin = new JsonObject();
            pin.addProperty("dimension", point.dimension());
            pin.addProperty("x", point.x());
            pin.addProperty("y", point.y());
            pin.addProperty("z", point.z());
            pinArray.add(pin);
        }
        root.add("pins", pinArray);
        JsonArray routeArray = new JsonArray();
        for (Integer index : route) {
            routeArray.add(index);
        }
        root.add("route", routeArray);
        root.add("tiles", tiles);
        root.add("frames", frames);
        return root;
    }

    private static JsonObject findPublicEvent(JsonObject publicRoot, String eventId) {
        if (publicRoot == null || eventId == null) {
            return null;
        }
        JsonElement eventsElement = publicRoot.get("events");
        if (eventsElement == null || !eventsElement.isJsonArray()) {
            return null;
        }
        for (JsonElement element : eventsElement.getAsJsonArray()) {
            if (!element.isJsonObject()) {
                continue;
            }
            JsonObject event = element.getAsJsonObject();
            if (eventId.equals(stringOrNull(event, "id"))) {
                return event;
            }
        }
        return null;
    }

    private static JsonObject objectOrNull(JsonObject obj, String key) {
        JsonElement element = obj == null ? null : obj.get(key);
        return element != null && element.isJsonObject() ? element.getAsJsonObject() : null;
    }

    private static String stringOrNull(JsonObject obj, String key) {
        JsonElement element = obj == null ? null : obj.get(key);
        if (element == null || !element.isJsonPrimitive()
            || !element.getAsJsonPrimitive().isString()) {
            return null;
        }
        return element.getAsString();
    }

    private static boolean booleanOrFalse(JsonObject obj, String key) {
        JsonElement element = obj == null ? null : obj.get(key);
        return element != null && element.isJsonPrimitive()
            && element.getAsJsonPrimitive().isBoolean()
            && element.getAsBoolean();
    }

    private static Long readLong(JsonElement element) {
        if (element == null || !element.isJsonPrimitive()
            || !element.getAsJsonPrimitive().isNumber()) {
            return null;
        }
        try {
            double value = element.getAsDouble();
            if (!Double.isFinite(value) || value != Math.rint(value)) {
                return null;
            }
            return element.getAsLong();
        } catch (RuntimeException ex) {
            return null;
        }
    }

    private static Integer readBoundedInt(JsonElement element, int min, int max) {
        Long value = readLong(element);
        if (value == null || value < min || value > max) {
            return null;
        }
        return value.intValue();
    }
}
