package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.reflect.TypeToken;
import java.io.IOException;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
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
    private Path file;

    synchronized void start(Path file) throws IOException {
        stop();
        if (Files.exists(file)) {
            if (Files.size(file) > MAX_FILE_BYTES) {
                throw new IOException("Portal pairs file exceeds size limit");
            }
            try {
                List<Pair> loaded = GSON.fromJson(Files.readString(file), new TypeToken<List<Pair>>() {}.getType());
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
        this.file = file;
    }

    synchronized void stop() {
        pairs = List.of();
        file = null;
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
        if (file == null) throw new IOException("Portal pair storage unavailable");
        if (file.getParent() != null) Files.createDirectories(file.getParent());
        Path temp = Files.createTempFile(file.getParent(), "mcwebview-portals", ".tmp");
        try {
            Files.writeString(temp, GSON.toJson(next));
            try {
                Files.move(temp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (AtomicMoveNotSupportedException ex) {
                Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING);
            }
            pairs = List.copyOf(next);
        } finally {
            Files.deleteIfExists(temp);
        }
    }
}
