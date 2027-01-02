package com.mcwebview;

import com.google.gson.Gson;
import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.slf4j.LoggerFactory;

/** Checkpoint aggregate incident summaries off the tick thread. Never persist the sample timeline. */
final class IncidentArchive implements AutoCloseable {
    private static final Gson GSON = new Gson();
    private final JsonFileStore store = new JsonFileStore("mcwebview-incidents", 16 * 1024);
    private final IncidentCapture capture;
    private final ScheduledExecutorService writer;
    private List<IncidentCapture.Summary> previous = List.of();
    private boolean closed;
    private volatile boolean failed;

    IncidentArchive(Path path, IncidentCapture capture) throws IOException {
        this.capture = capture;
        String json = store.readUtf8(path);
        if (json != null) {
            try {
                previous = List.of(GSON.fromJson(json, IncidentCapture.Summary[].class));
                if (previous.size() > 12 || previous.stream().anyMatch(s -> s.started() <= 0 ||
                    s.lastHigh() < s.started() || !Double.isFinite(s.peak()) || s.peak() <= 0)) {
                    throw new IOException("Invalid incident summary");
                }
                capture.restore(previous);
            } catch (RuntimeException ex) {
                throw new IOException("Unreadable incident summaries", ex);
            }
        }
        store.markLoaded();
        writer = Executors.newSingleThreadScheduledExecutor(
            Thread.ofPlatform().daemon().name("mcwebview-incident-archive").factory());
        writer.scheduleWithFixedDelay(this::flush, 15, 15, TimeUnit.SECONDS);
    }

    boolean writeFailed() {
        return failed;
    }

    synchronized void flush() {
        if (closed) return;
        var summaries = capture.summaries();
        if (previous.equals(summaries)) return;
        try {
            store.saveUtf8(GSON.toJson(summaries));
            previous = summaries;
            failed = false;
        } catch (IOException ex) {
            if (!failed) LoggerFactory.getLogger(IncidentArchive.class).warn("Could not save incident summaries");
            failed = true;
        }
    }

    @Override public synchronized void close() {
        writer.shutdown();
        flush();
        closed = true;
    }
}
