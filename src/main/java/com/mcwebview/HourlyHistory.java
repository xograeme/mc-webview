package com.mcwebview;

import com.google.gson.Gson;
import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.TreeMap;

/** One aggregate per UTC hour. Only the history worker writes to disk. */
final class HourlyHistory {
    static final long HOUR = 3_600_000;
    static final int HOURS = 7 * 24;
    private static final Gson GSON = new Gson();
    private final TreeMap<Long, Bucket> hours = new TreeMap<>();
    private final JsonFileStore store = new JsonFileStore("mcwebview-hourly", 128 * 1024);

    private record Bucket(long start, long last, int count, double tps, double mspt,
                          long heap, long players, long chunks, long queue) {
        Bucket append(ServerOpsTracker.MetricSample sample) {
            return new Bucket(start, sample.ts(), count + 1, tps + sample.tps(), mspt + sample.mspt(),
                heap + sample.ramUsedMb(), players + sample.onlineCount(), chunks + sample.loadedChunks(),
                queue + sample.queuedChunks());
        }

        ExtendedHistory.Point average() {
            return new ExtendedHistory.Point(start, tps / count, mspt / count, Math.round((double) heap / count),
                (int) Math.round((double) players / count), (int) Math.round((double) chunks / count),
                (int) Math.round((double) queue / count), false);
        }
    }

    HourlyHistory(Path path) throws IOException {
        String raw = store.readUtf8(path);
        if (raw != null) {
            try {
                var saved = GSON.fromJson(raw, Bucket[].class);
                if (saved.length > HOURS) throw new IOException("Too many hourly samples");
                for (var b : saved) {
                    if (b.start < 0 || b.start % HOUR != 0 || b.last < b.start || b.last - b.start >= HOUR
                        || b.count < 1 || b.count > 60 || !Double.isFinite(b.tps) || !Double.isFinite(b.mspt)
                        || hours.put(b.start, b) != null) throw new IOException("Invalid hourly sample");
                }
            } catch (RuntimeException ex) {
                throw new IOException("Unreadable hourly history", ex);
            }
        }
        store.markLoaded();
    }

    synchronized void record(ServerOpsTracker.MetricSample sample) throws IOException {
        long start = sample.ts() / HOUR * HOUR;
        var prior = hours.getOrDefault(start, new Bucket(start, -1, 0, 0, 0, 0, 0, 0, 0));
        if (prior.count > 0 && prior.last / 60_000 >= sample.ts() / 60_000) return;
        if (!hours.isEmpty() && hours.lastKey() > start) return;
        var next = new TreeMap<>(hours);
        next.headMap(start - (HOURS - 1) * HOUR).clear();
        next.put(start, prior.append(sample));
        store.saveUtf8(GSON.toJson(next.values()));
        hours.clear();
        hours.putAll(next);
    }

    synchronized List<ExtendedHistory.Point> read(long now) {
        return hours.subMap(now / HOUR * HOUR - (HOURS - 1) * HOUR, true, now, true).values().stream()
            .filter(b -> b.last <= now).map(Bucket::average).toList();
    }
}
