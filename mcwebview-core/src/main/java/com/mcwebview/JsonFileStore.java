package com.mcwebview;

import com.google.gson.JsonObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

/** Updated under the owning store's lock. Dashboard reads never touch the filesystem. */
final class JsonFileStore {
    private final String tempPrefix;
    private final long limitBytes;
    private Path file;
    private boolean ready;
    private String state = "unavailable";
    private Long bytes;
    private boolean writable;

    JsonFileStore(String tempPrefix, long limitBytes) {
        this.tempPrefix = tempPrefix;
        this.limitBytes = limitBytes;
    }

    void reset() {
        file = null;
        ready = false;
        state = "unavailable";
        bytes = null;
        writable = false;
    }

    boolean isReady() {
        return ready && file != null;
    }

    Path file() {
        return file;
    }

    long limitBytes() {
        return limitBytes;
    }

    byte[] openAndRead(Path target) throws IOException {
        reset();
        this.file = target.toAbsolutePath();
        state = "unreadable";
        if (Files.notExists(file, LinkOption.NOFOLLOW_LINKS)) {
            state = "missing";
            bytes = 0L;
            Path parent = file.getParent();
            while (parent != null && Files.notExists(parent)) parent = parent.getParent();
            writable = parent != null && Files.isDirectory(parent) && Files.isWritable(parent);
            return null;
        }
        if (!Files.isRegularFile(file)) {
            throw new IOException("Expected a regular storage file");
        }
        bytes = Files.size(file);
        if (bytes > limitBytes) {
            state = "oversized";
            throw new IOException("Storage file exceeds " + limitBytes + " bytes");
        }
        try (var stream = Files.newInputStream(file)) {
            byte[] raw = stream.readNBytes(Math.toIntExact(limitBytes + 1));
            if (raw.length > limitBytes) {
                bytes = Files.size(file);
                state = "oversized";
                throw new IOException("Storage file exceeds " + limitBytes + " bytes");
            }
            bytes = (long) raw.length;
            return raw;
        }
    }

    String readUtf8(Path target) throws IOException {
        byte[] raw = openAndRead(target);
        return raw == null ? null : new String(raw, StandardCharsets.UTF_8);
    }

    void markLoaded() {
        ready = true;
        if (!"missing".equals(state)) {
            state = "ready";
            writable = Files.isWritable(file) && (file.getParent() == null || Files.isWritable(file.getParent()));
        }
    }

    void saveUtf8(String content) throws IOException {
        if (!isReady()) {
            throw new IOException("Storage is unavailable");
        }
        byte[] encoded = content.getBytes(StandardCharsets.UTF_8);
        Path temp = null;
        try {
            if (encoded.length > limitBytes) {
                throw new IOException("Storage write exceeds " + limitBytes + " bytes");
            }
            if (Files.exists(file, LinkOption.NOFOLLOW_LINKS) && !Files.isWritable(file)) {
                throw new IOException("Storage file is read-only");
            }
            Path parent = file.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            temp = Files.createTempFile(parent, tempPrefix, ".tmp");
            Files.write(temp, encoded);
            try {
                Files.move(temp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (AtomicMoveNotSupportedException ex) {
                Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING);
            }
            state = "ready";
            bytes = (long) encoded.length;
            writable = true;
        } catch (IOException ex) {
            state = "write_failed";
            writable = false;
            throw ex;
        } finally {
            if (temp != null) {
                try {
                    Files.deleteIfExists(temp);
                } catch (IOException ignored) {}
            }
        }
    }

    JsonObject healthJson() {
        JsonObject result = new JsonObject();
        result.addProperty("state", state);
        result.addProperty("bytes", bytes);
        result.addProperty("limitBytes", limitBytes);
        result.addProperty("writable", writable);
        return result;
    }
}
