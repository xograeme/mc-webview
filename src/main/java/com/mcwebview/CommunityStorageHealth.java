package com.mcwebview;

import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

/** Updated under the owning store's lock. Dashboard reads never touch the filesystem. */
final class CommunityStorageHealth {
    private final long limit;
    private String state = "unavailable";
    private Long bytes;
    private boolean writable;

    CommunityStorageHealth(long limit) {
        this.limit = limit;
    }

    void reset() {
        state = "unavailable";
        bytes = null;
        writable = false;
    }

    // Return null only for a new store. Keep the failure state until parsing has succeeded.
    byte[] read(Path file) throws IOException {
        reset();
        state = "unreadable";
        if (Files.notExists(file, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            state = "missing";
            bytes = 0L;
            Path parent = file.getParent();
            while (parent != null && Files.notExists(parent)) parent = parent.getParent();
            writable = parent != null && Files.isDirectory(parent) && Files.isWritable(parent);
            return null;
        }
        if (!Files.isRegularFile(file)) throw new IOException("Expected a regular storage file");
        bytes = Files.size(file);
        if (bytes > limit) throw oversized();
        try (var stream = Files.newInputStream(file)) {
            byte[] raw = stream.readNBytes(Math.toIntExact(limit + 1));
            if (raw.length > limit) {
                bytes = Files.size(file);
                throw oversized();
            }
            bytes = (long) raw.length;
            return raw;
        }
    }

    private IOException oversized() {
        state = "oversized";
        return new IOException("Storage file exceeds " + limit + " bytes");
    }

    void loaded(Path file) {
        state = "ready";
        writable = Files.isWritable(file) && Files.isWritable(file.getParent());
    }

    void saved(long size) {
        state = "ready";
        bytes = size;
        writable = true;
    }

    void writeFailed() {
        state = "write_failed";
        writable = false;
    }

    JsonObject json() {
        JsonObject result = new JsonObject();
        result.addProperty("state", state);
        result.addProperty("bytes", bytes);
        result.addProperty("limitBytes", limit);
        result.addProperty("writable", writable);
        return result;
    }
}
