package com.mcwebview;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.util.List;
import java.util.Set;

/** Verify both consent gates on the public payload, including reload and withdrawal. */
public final class EventRecapsCheck {
    private static final CommunityHub hub = new CommunityHub();
    private static final TourProgressStore progress = new TourProgressStore();
    private static final List<CommunityHub.PinInfo> pins = List.of(
        new CommunityHub.PinInfo("park", "Park", "town", "minecraft:overworld", 1, 64, 1, 12));

    private static JsonObject action(String fields) {
        return hub.handleAction(JsonParser.parseString(fields).getAsJsonObject(), List.of(), pins);
    }

    private static JsonObject event() {
        return hub.publicJson(System.currentTimeMillis(), List.of(), pins, progress)
            .getAsJsonArray("events").get(0).getAsJsonObject();
    }

    private static void check(boolean ok, String detail) {
        if (!ok) throw new AssertionError(detail);
    }

    public static void main(String[] args) throws Exception {
        var dir = Files.createTempDirectory("recap-check");
        var community = dir.resolve("community.json");
        var tours = dir.resolve("tours.json");
        try {
            hub.start(community);
            progress.start(tours);
            action("{\"action\":\"setEnabled\",\"enabled\":true}");
            var data = action("""
                {"action":"saveEvent","title":"Walk","targetType":"area","areaPinId":"park","startsAt":1,"endsAt":2}
                """);
            String id = data.getAsJsonArray("events").get(0).getAsJsonObject().get("id").getAsString();
            String publish = """
                {"action":"setRecap","id":"%s","recapPublished":true,"recapNamesEnabled":%s}
                """;
            try {
                action(publish.formatted(id, true));
                throw new AssertionError("Draft recap accepted");
            } catch (IllegalArgumentException expected) {
                check(expected.getMessage().contains("ended"), "Wrong rejection reason");
            }
            action("{\"action\":\"publishEvent\",\"id\":\"" + id + "\"}");
            progress.join(id, "first", "Alpha");
            progress.join(id, "second", "Beta");
            check(!progress.setRecapConsent(id, "missing", true), "Implicit enrollment");
            check(!event().has("recap"), "Unexpected recap");
            action(publish.formatted(id, true));
            check(!event().getAsJsonObject("recap").has("results"), "Names enabled by default");
            action(publish.formatted(id, false));
            progress.setRecapConsent(id, "first", true);
            var summary = event().getAsJsonObject("recap");
            check(summary.keySet().equals(Set.of("attendance", "completed")), "Unexpected private fields");
            check(summary.get("attendance").getAsInt() == 2 && summary.get("completed").getAsInt() == 0, "Totals");
            action(publish.formatted(id, true));
            hub.stop();
            progress.stop();
            hub.start(community);
            progress.start(tours);
            var results = event().getAsJsonObject("recap").getAsJsonArray("results");
            check(results.size() == 1 && results.get(0).equals(JsonParser.parseString("""
                {"name":"Alpha","completed":false}
                """)), "Consent or field filtering after restart");
            check(!event().has("recapNamesEnabled") && !event().toString().contains("Beta"), "Private data exposed");
            progress.setRecapConsent(id, "first", false);
            check(!event().getAsJsonObject("recap").has("results"), "Stale consent");
            action(publish.formatted(id, true).replace("Published\":true", "Published\":false"));
            check(!event().has("recap"), "Withdrawal failed");
            System.out.println("Event recap checks passed");
        } finally {
            hub.stop();
            progress.stop();
            Files.deleteIfExists(community);
            Files.deleteIfExists(tours);
            Files.deleteIfExists(dir);
        }
    }
}
