package com.mcwebview;

import java.io.IOException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;

/** A per-world operator setting independent of the experiment. */
final class RenderPause {
    private Path marker;
    private volatile boolean paused;

    synchronized void load(Path marker) {
        this.marker = marker;
        paused = Files.exists(marker);
    }

    boolean paused() {
        return paused;
    }

    synchronized void set(boolean paused) throws IOException {
        if (marker == null) throw new IOException("Terrain storage unavailable");
        if (paused) {
            try {
                Files.createFile(marker);
            } catch (FileAlreadyExistsException ignored) {
                // Already paused on disk.
            }
        } else {
            Files.deleteIfExists(marker);
        }
        this.paused = paused;
    }
}
