package com.mcwebview;

import com.mcwebview.ServerOpsTracker.MetricSample;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.slf4j.LoggerFactory;

/** One fixed slot per UTC minute, overwritten on the next day. No disk I/O on the tick thread. */
final class ExtendedHistory implements AutoCloseable {
    static final int MINUTES = 24 * 60;
    // Timestamp, TPS, MSPT, used heap, players, chunks, queue and a continuity flag.
    static final int BYTES = 2 * Long.BYTES + 2 * Double.BYTES + 3 * Integer.BYTES + 1;
    record Point(long ts, double tps, double mspt, long ramUsedMb, int onlineCount,
                 int loadedChunks, int queuedChunks, boolean gap) {}

    private final Path file;
    private ScheduledExecutorService writer;
    private long lastTimestamp;
    private volatile boolean writeFailed;
    private boolean hourlyEnabled;
    private HourlyHistory hourly;

    synchronized void setHourlyEnabled(boolean enabled) {
        hourlyEnabled = enabled;
    }

    private HourlyHistory hourly() throws IOException {
        if (hourly == null) hourly = new HourlyHistory(file.resolveSibling("mcwebview-hourly.json"));
        return hourly;
    }

    synchronized List<Point> readHourly(long now) throws IOException {
        if (!hourlyEnabled) throw new IllegalStateException("Hourly history disabled");
        return hourly().read(now);
    }

    ExtendedHistory(Path file) {
        this.file = file;
    }

    synchronized void enable(ServerOpsTracker tracker) {
        if (writer != null || tracker == null) return;
        ScheduledExecutorService task = Executors.newSingleThreadScheduledExecutor(
            Thread.ofPlatform().daemon().name("mcwebview-history").factory());
        writer = task;
        task.scheduleWithFixedDelay(() -> {
            synchronized (this) {
                if (writer != task) return;
                try {
                    record(tracker.latestSample());
                    writeFailed = false;
                } catch (IOException ex) {
                    if (!writeFailed) LoggerFactory.getLogger(ExtendedHistory.class).warn("History write failed", ex);
                    writeFailed = true;
                }
            }
        }, 0, 1, TimeUnit.MINUTES);
    }

    boolean writeFailed() {
        return writeFailed;
    }

    synchronized void record(MetricSample s) throws IOException {
        if (s == null || s.ts() <= lastTimestamp) return;
        long slot = (s.ts() / 60_000) % MINUTES;
        try (RandomAccessFile out = new RandomAccessFile(file.toFile(), "rw")) {
            out.seek(slot * BYTES);
            out.writeLong(0); // Invalidate the slot until the sample is complete.
            out.writeDouble(s.tps());
            out.writeDouble(s.mspt());
            out.writeLong(s.ramUsedMb());
            out.writeInt(s.onlineCount());
            out.writeInt(s.loadedChunks());
            out.writeInt(s.queuedChunks());
            out.writeBoolean(lastTimestamp == 0 || s.ts() - lastTimestamp > 90_000);
            out.seek(slot * BYTES);
            out.writeLong(s.ts());
        }
        lastTimestamp = s.ts();
        if (hourlyEnabled) hourly().record(s);
    }

    synchronized List<Point> read(long now, int minutes) throws IOException {
        var points = new ArrayList<Point>();
        if (Files.notExists(file)) return points;
        long cutoff = now - minutes * 60_000L;
        try (RandomAccessFile in = new RandomAccessFile(file.toFile(), "r")) {
            int count = (int) Math.min(MINUTES, in.length() / BYTES);
            byte[] data = new byte[count * BYTES];
            in.readFully(data);
            var buffer = java.nio.ByteBuffer.wrap(data);
            for (int i = 0; i < count; i++) {
                buffer.position(i * BYTES);
                long ts = buffer.getLong();
                if (ts <= cutoff || ts > now || (ts / 60_000) % MINUTES != i) continue;
                Point point = new Point(ts, buffer.getDouble(), buffer.getDouble(), buffer.getLong(),
                    buffer.getInt(), buffer.getInt(), buffer.getInt(), buffer.get() != 0);
                if (Double.isFinite(point.tps()) && Double.isFinite(point.mspt())) points.add(point);
            }
        }
        points.sort(Comparator.comparingLong(Point::ts));
        return points;
    }

    @Override public synchronized void close() {
        if (writer != null) writer.shutdownNow();
        writer = null;
        hourlyEnabled = false;
        lastTimestamp = 0;
        writeFailed = false;
    }
}
