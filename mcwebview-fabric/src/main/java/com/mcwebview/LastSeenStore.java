package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.Strictness;
import com.mcwebview.ServerStateSnapshotter.OfflinePlayer;

import java.io.IOException;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/** One writer per world. The player lock is never held while reading or writing files. */
final class LastSeenStore {
    static final long MAX_FILE_BYTES = 4L * 1024L * 1024L;
    private static final Gson GSON = new GsonBuilder().setStrictness(Strictness.STRICT).create();
    private final Map<String, OfflinePlayer> players = new HashMap<>();
    private final JsonFileStore store = new JsonFileStore("mcwebview-lastseen", MAX_FILE_BYTES);
    private final long debounceMillis;
    private volatile JsonObject status = store.healthJson();
    private ScheduledExecutorService writer;
    private ScheduledFuture<?> pending;
    private boolean dirty;

    LastSeenStore() { this(500); }
    LastSeenStore(long debounceMillis) { this.debounceMillis = debounceMillis; }

    synchronized void load(Path file) {
        stop();
        store.reset();
        Map<String, OfflinePlayer> loaded = new HashMap<>();
        try {
            if (file != null) {
                String text = store.readUtf8(file);
                if (text != null) parse(text, loaded);
                store.markLoaded();
            }
        } catch (IOException | RuntimeException invalid) {
            // Never replace a damaged or oversized file with partial data.
            loaded.clear();
        }
        status = store.healthJson();
        synchronized (players) {
            players.clear();
            players.putAll(loaded);
            dirty = false;
            if (store.isReady() && status.get("writable").getAsBoolean()) {
                writer = Executors.newSingleThreadScheduledExecutor(
                    Thread.ofPlatform().daemon().name("mc-webview-last-seen").factory());
            }
        }
    }

    void record(OfflinePlayer player) {
        synchronized (players) {
            players.put(player.uuid(), player);
            if (writer == null) return;
            dirty = true;
            // Coalesce bursts without indefinitely postponing a save on busy servers.
            if (pending == null) pending = writer.schedule(this::save, debounceMillis, TimeUnit.MILLISECONDS);
        }
    }

    List<OfflinePlayer> getRecentPlayers() {
        synchronized (players) {
            return players.values().stream().sorted(Comparator.comparingLong(OfflinePlayer::lastSeen).reversed()).toList();
        }
    }

    JsonObject health() { return status.deepCopy(); }

    synchronized void stop() {
        ScheduledExecutorService active;
        synchronized (players) {
            active = writer;
            if (active == null) return;
            writer = null;
            if (pending != null) pending.cancel(false);
            pending = null;
            // A running save may still fail. Check for dirty state again after it completes.
            active.execute(this::save);
        }
        active.close();
    }

    private void save() {
        List<OfflinePlayer> snapshot;
        synchronized (players) {
            pending = null;
            if (!dirty) return;
            dirty = false;
            snapshot = List.copyOf(players.values());
        }
        try {
            var newest = snapshot.stream().sorted(Comparator.comparingLong(OfflinePlayer::lastSeen).reversed())
                .limit(ServerStateSnapshotter.MAX_OFFLINE_PLAYERS).toList();
            store.saveUtf8(GSON.toJson(newest));
        } catch (IOException failure) {
            synchronized (players) { dirty = true; }
        }
        status = store.healthJson();
    }

    private static void parse(String text, Map<String, OfflinePlayer> loaded) throws IOException {
        JsonArray array = GSON.fromJson(text, JsonArray.class);
        if (array == null) throw new IOException("Expected last-seen array");
        for (var entry : array) {
            var obj = entry.getAsJsonObject();
            String uuid = stringField(obj, "uuid");
            String name = stringField(obj, "name");
            if (uuid.isBlank() || name.isBlank() || loaded.containsKey(uuid)) {
                throw new IOException("Invalid last-seen record");
            }
            String dim = obj.has("dimension") ? stringField(obj, "dimension") : "minecraft:overworld";
            long ts = obj.has("lastSeen") ? obj.getAsJsonPrimitive("lastSeen").getAsBigDecimal().longValueExact() : 0L;
            loaded.put(uuid, new OfflinePlayer(uuid, name, dim,
                coordinate(obj, "x", 0), coordinate(obj, "y", 64), coordinate(obj, "z", 0), ts));
        }
    }

    private static String stringField(JsonObject obj, String key) throws IOException {
        var field = obj.getAsJsonPrimitive(key);
        if (field == null || !field.isString()) throw new IOException("Invalid last-seen field");
        return field.getAsString();
    }

    private static double coordinate(JsonObject obj, String key, double fallback) throws IOException {
        double value = obj.has(key) ? obj.getAsJsonPrimitive(key).getAsDouble() : fallback;
        if (!Double.isFinite(value)) throw new IOException("Invalid last-seen coordinate");
        return Math.round(value * 10.0) / 10.0;
    }
}
