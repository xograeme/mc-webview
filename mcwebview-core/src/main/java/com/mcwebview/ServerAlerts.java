package com.mcwebview;

import java.util.ArrayDeque;
import java.util.EnumMap;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.BooleanSupplier;

final class ServerAlerts {
    enum Rule {
        TPS("alertLowTps", "Low TPS"),
        HEAP("alertHighHeap", "High heap usage"),
        RENDER("alertRenderStalled", "Stalled render");

        final String flag;
        final String title;

        Rule(String flag, String title) {
            this.flag = flag;
            this.title = title;
        }
    }

    record Settings(int tps, int tpsSeconds, int heapPercent, int heapSeconds, int stallSeconds, int cooldownSeconds) {}
    record Event(long ts, String title, String state, String detail, boolean discordQueued) {}
    record Status(String title, boolean firing) {}
    record Snapshot(Settings settings, List<Status> rules, List<Event> events) {}

    @FunctionalInterface
    interface Delivery {
        boolean send(String title, String detail, boolean recovered, BooleanSupplier allowed);
    }

    private static final long RECOVERY_MS = 15_000;
    private static final long TEST_COOLDOWN_MS = 30_000;
    static final String TEST_TITLE = "Test alert";
    static final String TEST_DETAIL = "This is a test of MC WebView Server Alerts.";
    private static final Delivery NO_DELIVERY = (title, detail, recovered, allowed) -> false;

    private static final class RuleState {
        Long badSince, healthySince, lastNotice;
        boolean firing, paired;
    }

    private final EnumMap<Rule, RuleState> rules = new EnumMap<>(Rule.class);
    private final ArrayDeque<Event> events = new ArrayDeque<>();
    private record Permissions(Set<String> flags, long generation) {
        boolean canSend() {
            return flags.contains("serverAlertDiscord") && !flags.contains("serverAlertMute");
        }
    }
    private volatile Permissions permission = new Permissions(Set.of(), 0);
    private Settings settings;
    private Delivery delivery = NO_DELIVERY;
    private Long lastTest;
    private long lastRendered = -1;

    synchronized void configure(Set<String> flags, Settings settings, Delivery delivery) {
        if (!flags.equals(permission.flags())) {
            boolean wasDelivering = permission.canSend();
            var next = new Permissions(Set.copyOf(flags), permission.generation());
            if (wasDelivering != next.canSend()) {
                next = new Permissions(next.flags(), next.generation() + 1);
                rules.values().forEach(rule -> rule.paired = false);
            }
            permission = next;
        }
        this.settings = settings;
        this.delivery = delivery == null ? NO_DELIVERY : delivery;
        for (Rule rule : Rule.values()) {
            if (flags.contains(rule.flag)) rules.computeIfAbsent(rule, ignored -> new RuleState());
            else rules.remove(rule);
        }
        if (!rules.containsKey(Rule.RENDER)) lastRendered = -1;
        if (!flags.contains("serverAlerts")) events.clear();
    }

    synchronized void sample(long now, double tps, double heap, boolean renderWorking, long rendered) {
        if (rules.isEmpty()) return;
        evaluate(Rule.TPS, now, tps < settings.tps(), tps >= Math.min(20, settings.tps() + 1),
            settings.tpsSeconds(), String.format(Locale.ROOT, "%.1f TPS", tps));
        evaluate(Rule.HEAP, now, heap >= settings.heapPercent(), heap <= settings.heapPercent() - 5,
            settings.heapSeconds(), String.format(Locale.ROOT, "%.1f%% of the configured JVM heap", heap));
        boolean progress = lastRendered != -1 && rendered != lastRendered;
        lastRendered = rendered;
        if (!renderWorking && rules.containsKey(Rule.RENDER)) {
            RuleState state = rules.get(Rule.RENDER);
            state.badSince = null;
            if (state.firing) recover(Rule.RENDER, state, now, "No active render work");
        } else {
            evaluate(Rule.RENDER, now, !progress, progress, settings.stallSeconds(),
                progress ? "Render output advanced" : "Queued render work has produced no new chunks");
        }
    }

    private void evaluate(Rule rule, long now, boolean bad, boolean healthy, int duration, String detail) {
        RuleState state = rules.get(rule);
        if (state == null) return;
        if (state.firing) {
            if (rule == Rule.RENDER && healthy) {
                recover(rule, state, now, detail);
                return;
            }
            if (!healthy) state.healthySince = null;
            else {
                if (state.healthySince == null) state.healthySince = now;
                if (now - state.healthySince >= RECOVERY_MS) recover(rule, state, now, detail);
            }
            return;
        }
        if (!bad) {
            state.badSince = null;
            return;
        }
        if (state.badSince == null) state.badSince = now;
        if (now - state.badSince < duration * 1000L) return;
        state.firing = true;
        boolean cooled = state.lastNotice == null || now - state.lastNotice >= settings.cooldownSeconds() * 1000L;
        state.paired = cooled && send(rule, rule.title, detail, false);
        if (state.paired) state.lastNotice = now;
        add(new Event(now, rule.title, "Alert", detail, state.paired));
    }

    private void recover(Rule rule, RuleState state, long now, String detail) {
        boolean notify = state.paired && send(rule, rule.title, detail, true);
        state.firing = state.paired = false;
        state.badSince = state.healthySince = null;
        add(new Event(now, rule.title, "Recovered", detail, notify));
    }

    private boolean send(Rule rule, String title, String detail, boolean recovered) {
        Permissions current = permission;
        return current.canSend() && delivery.send(title, detail, recovered, () -> {
            Permissions active = permission;
            return active.canSend() && active.generation() == current.generation()
                && (rule == null || active.flags().contains(rule.flag));
        });
    }

    synchronized int test(long now) {
        if (!permission.canSend()) return 403;
        if (lastTest != null && now - lastTest < TEST_COOLDOWN_MS) return 429;
        if (!send(null, TEST_TITLE, TEST_DETAIL, false)) return 503;
        lastTest = now;
        return 202;
    }

    private void add(Event event) {
        events.addFirst(event);
        if (events.size() > 24) events.removeLast();
    }

    synchronized Snapshot snapshot() {
        return new Snapshot(settings, rules.entrySet().stream()
            .map(e -> new Status(e.getKey().title, e.getValue().firing)).toList(), List.copyOf(events));
    }
}
