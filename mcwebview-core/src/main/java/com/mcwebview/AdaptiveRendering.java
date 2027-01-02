package com.mcwebview;

import java.util.concurrent.TimeUnit;

/** Adjusts only the render budget. It has no access to the queue or tile storage. */
final class AdaptiveRendering {
    enum Mode { OFF, OBSERVE, AUTOMATIC }
    record Status(Mode mode, int normalLimit, int suggestedLimit, int effectiveLimit, String reason) {}

    private static final long SAMPLE = TimeUnit.SECONDS.toNanos(1);
    private static final long HIGH = 10 * SAMPLE;
    private static final long HEALTHY = 20 * SAMPLE;
    private static final long STEP = 5 * SAMPLE;
    private Mode mode = Mode.OFF;
    private Long lastSample, highSince, healthySince, lastStep;
    private int normalLimit, limit;
    private String reason = "Disabled";

    synchronized void configure(Mode mode) {
        if (this.mode == mode) return;
        this.mode = mode;
        limit = normalLimit;
        lastSample = highSince = healthySince = lastStep = null;
        reason = mode == Mode.OFF ? "Disabled" : "Waiting for a tick sample";
    }

    synchronized int tick(long now, double mspt, int base) {
        if (normalLimit != base) {
            normalLimit = limit = base;
            lastSample = highSince = healthySince = lastStep = null;
        }
        if (mode == Mode.OFF) return base;
        if (lastSample != null && now - lastSample < SAMPLE) return effectiveLimit();
        lastSample = now;
        if (mspt >= 55) {
            healthySince = lastStep = null;
            if (highSince == null) highSince = now;
            if (now - highSince >= HIGH) {
                limit = base / 2;
                reason = "Sustained server load";
            } else {
                reason = "Monitoring high MSPT";
            }
        } else {
            highSince = null;
            if (mspt <= 45 && limit < base) {
                if (healthySince == null) healthySince = now;
                if (now - healthySince >= HEALTHY && (lastStep == null || now - lastStep >= STEP)) {
                    limit++;
                    lastStep = now;
                }
                reason = limit == base ? "Normal budget restored" : "Recovering after slowdown";
            } else {
                healthySince = lastStep = null;
                reason = limit < base ? "Holding reduced budget until MSPT recovers" : "Normal budget";
            }
        }
        return effectiveLimit();
    }

    private int effectiveLimit() {
        return mode == Mode.AUTOMATIC ? limit : normalLimit;
    }

    synchronized Status status(int base) {
        return normalLimit == base
            ? new Status(mode, base, limit, effectiveLimit(), reason)
            : new Status(mode, base, base, base, reason);
    }
}
