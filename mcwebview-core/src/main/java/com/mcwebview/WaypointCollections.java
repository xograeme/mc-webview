package com.mcwebview;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.google.gson.reflect.TypeToken;
import java.io.IOException;
import java.lang.reflect.Type;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Collection records refer to waypoints by ID. Pins are stored and edited separately. */
final class WaypointCollections {
    private static final Gson GSON = new Gson();
    private static final Type LIST_TYPE = new TypeToken<List<Collection>>() {}.getType();
    static final int MAX_COLLECTIONS = 48;
    static final int MAX_MEMBERS = 500;
    private static final long MAX_FILE_BYTES = 4L * 1024L * 1024L;
    record Collection(String id, String name, List<String> pinIds) {}

    private volatile List<Collection> current = List.of();
    private final JsonFileStore store = new JsonFileStore("mcwebview-collections", MAX_FILE_BYTES);

    synchronized void start(Path file) throws IOException {
        stop();
        String text = store.readUtf8(file);
        if (text != null) {
            List<Collection> loaded;
            try {
                loaded = GSON.fromJson(text, LIST_TYPE);
                if (loaded == null || loaded.size() > MAX_COLLECTIONS) throw new IllegalArgumentException();
                var ids = new LinkedHashSet<String>();
                for (var item : loaded) {
                    if (!UUID.fromString(item.id()).toString().equals(item.id()) || !ids.add(item.id())
                        || !cleanName(item.name()).equals(item.name()) || item.pinIds().size() > MAX_MEMBERS
                        || item.pinIds().stream().anyMatch(id -> id == null || id.length() > 80)) {
                        throw new IllegalArgumentException();
                    }
                }
            } catch (RuntimeException ex) {
                throw new IOException("Invalid waypoint collection data", ex);
            }
            current = loaded.stream().map(c -> new Collection(c.id(), c.name(), List.copyOf(c.pinIds()))).toList();
        }
        store.markLoaded();
    }

    synchronized void stop() {
        current = List.of();
        store.reset();
    }

    synchronized JsonObject storageHealth() {
        return store.healthJson();
    }

    List<Collection> list() {
        return current;
    }

    List<Collection> list(Set<String> validPins) {
        return current.stream().map(c -> new Collection(c.id(), c.name(),
            c.pinIds().stream().filter(validPins::contains).toList())).toList();
    }

    synchronized Collection save(String id, String name, List<String> requested, Set<String> validPins) throws IOException {
        if (requested.size() > MAX_MEMBERS) throw new IllegalArgumentException("Collections can contain up to 500 places");
        var pinIds = new LinkedHashSet<>(requested);
        if (pinIds.stream().anyMatch(pinId -> pinId == null || pinId.length() > 80)) {
            throw new IllegalArgumentException("Invalid waypoint ID");
        }
        if (!validPins.containsAll(pinIds)) throw new IllegalArgumentException("One or more waypoints no longer exist");
        var next = new ArrayList<>(current);
        int index = indexOf(id);
        if (id != null && index < 0) return null;
        if (id == null && next.size() >= MAX_COLLECTIONS) throw new IllegalArgumentException("Collection limit reached");
        var item = new Collection(id == null ? UUID.randomUUID().toString() : id, cleanName(name), List.copyOf(pinIds));
        if (index < 0) next.add(item); else next.set(index, item);
        persist(next);
        return item;
    }

    synchronized boolean delete(String id) throws IOException {
        int index = indexOf(id);
        if (index < 0) return false;
        var next = new ArrayList<>(current);
        next.remove(index);
        persist(next);
        return true;
    }

    private int indexOf(String id) {
        if (id != null) {
            for (int i = 0; i < current.size(); i++) if (current.get(i).id().equals(id)) return i;
        }
        return -1;
    }

    private static String cleanName(String name) {
        String value = name == null ? "" : name.strip();
        if (value.isEmpty() || value.length() > 64 || value.codePoints().anyMatch(Character::isISOControl)) {
            throw new IllegalArgumentException("Enter a collection name of 1 to 64 characters");
        }
        return value;
    }

    private void persist(List<Collection> next) throws IOException {
        store.saveUtf8(GSON.toJson(next));
        current = List.copyOf(next);
    }
}
