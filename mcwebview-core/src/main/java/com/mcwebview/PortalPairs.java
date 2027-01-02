package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.google.gson.reflect.TypeToken;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;

/** Explicit portal links. Missing endpoints remain visible until an operator removes the link. */
final class PortalPairs {
    private static final Gson GSON = new Gson();
    private static final int MAX_PAIRS = 128;
    private static final long MAX_FILE_BYTES = 512L * 1024L;
    static final String OVERWORLD = "minecraft:overworld";
    static final String NETHER = "minecraft:the_nether";
    record Pair(String id, String overworldId, String netherId) {}
    private volatile List<Pair> pairs = List.of();
    private final JsonFileStore store = new JsonFileStore("mcwebview-portals", MAX_FILE_BYTES);

    synchronized void start(Path file) throws IOException {
        stop();
        String text = store.readUtf8(file);
        if (text != null) {
            try {
                List<Pair> loaded = GSON.fromJson(text, new TypeToken<List<Pair>>() {}.getType());
                if (loaded == null || loaded.size() > MAX_PAIRS) throw new IllegalArgumentException();
                var ids = new HashSet<String>();
                var endpoints = new HashSet<String>();
                for (Pair pair : loaded) {
                    if (!UUID.fromString(pair.id()).toString().equals(pair.id()) || !ids.add(pair.id())
                        || !validId(pair.overworldId()) || !validId(pair.netherId())
                        || !endpoints.add(pair.overworldId()) || !endpoints.add(pair.netherId())) {
                        throw new IllegalArgumentException();
                    }
                }
                pairs = List.copyOf(loaded);
            } catch (RuntimeException ex) {
                throw new IOException("Invalid portal pair data", ex);
            }
        }
        store.markLoaded();
    }

    synchronized void stop() {
        pairs = List.of();
        store.reset();
    }

    synchronized JsonObject storageHealth() {
        return store.healthJson();
    }

    List<Pair> list() {
        return pairs;
    }

    static boolean eligible(PinStore.Pin pin, String dimension) {
        return pin != null && "portal".equals(pin.category()) && pin.radius() == 0 && dimension.equals(pin.dimension());
    }

    synchronized Pair add(String overworldId, String netherId) throws IOException {
        if (!validId(overworldId) || !validId(netherId)) throw new IllegalArgumentException("Invalid portal endpoint ID");
        if (pairs.size() >= MAX_PAIRS) throw new IllegalArgumentException("Portal pair limit reached");
        for (Pair pair : pairs) {
            if (pair.overworldId().equals(overworldId) || pair.netherId().equals(overworldId)
                || pair.overworldId().equals(netherId) || pair.netherId().equals(netherId)) {
                throw new IllegalArgumentException("An endpoint is already paired. Remove its existing pair first.");
            }
        }
        Pair pair = new Pair(UUID.randomUUID().toString(), overworldId, netherId);
        var next = new ArrayList<>(pairs);
        next.add(pair);
        save(next);
        return pair;
    }

    synchronized boolean remove(String id) throws IOException {
        var next = new ArrayList<>(pairs);
        if (!next.removeIf(pair -> pair.id().equals(id))) return false;
        save(next);
        return true;
    }

    private static boolean validId(String id) {
        return id != null && !id.isBlank() && id.length() <= 120;
    }

    private void save(List<Pair> next) throws IOException {
        store.saveUtf8(GSON.toJson(next));
        pairs = List.copyOf(next);
    }
}
