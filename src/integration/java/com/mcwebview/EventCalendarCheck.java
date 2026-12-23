package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Integration checks for RFC 5545 .ics export and EventCalendarIcs rules. */
public final class EventCalendarCheck {
    private static final DateTimeFormatter ICS_UTC =
        DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC);

    private static void check(boolean ok, String detail) {
        if (!ok) {
            throw new AssertionError(detail);
        }
    }

    private static void deleteTree(Path path) throws IOException {
        if (!Files.exists(path)) {
            return;
        }
        try (var stream = Files.walk(path)) {
            for (Path entry : stream.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(entry);
            }
        }
    }

    private static void verifyWireFormat(String ics, String label) {
        byte[] bytes = ics.getBytes(StandardCharsets.UTF_8);
        try {
            StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes));
        } catch (CharacterCodingException ex) {
            throw new AssertionError(label + ": invalid UTF-8 output", ex);
        }

        check(ics.endsWith("\r\n"), label + ": ICS must end with CRLF");
        for (int i = 0; i < ics.length(); i++) {
            char ch = ics.charAt(i);
            if (ch == '\r') {
                check(i + 1 < ics.length() && ics.charAt(i + 1) == '\n',
                    label + ": found bare CR");
                i++;
            } else if (ch == '\n') {
                throw new AssertionError(label + ": found bare LF");
            }
        }

        String[] rawLines = ics.split("\r\n", -1);
        check(rawLines[rawLines.length - 1].isEmpty(), label + ": expected trailing CRLF");
        for (int i = 0; i < rawLines.length - 1; i++) {
            int octets = rawLines[i].getBytes(StandardCharsets.UTF_8).length;
            check(octets <= 75,
                label + ": line " + (i + 1) + " exceeds 75 UTF-8 octets (" + octets + "): " + rawLines[i]);
        }
    }

    private static Map<String, String> parseVEvent(String ics, String label) {
        verifyWireFormat(ics, label);
        String unfolded = ics.replace("\r\n ", "");
        String[] lines = unfolded.split("\r\n");
        check(lines.length > 0 && "BEGIN:VCALENDAR".equals(lines[0]), label + ": missing BEGIN:VCALENDAR");
        check("END:VCALENDAR".equals(lines[lines.length - 1]), label + ": missing END:VCALENDAR");

        boolean inEvent = false;
        Map<String, String> props = new LinkedHashMap<>();
        for (String line : lines) {
            if ("BEGIN:VEVENT".equals(line)) {
                inEvent = true;
                continue;
            }
            if ("END:VEVENT".equals(line)) {
                inEvent = false;
                continue;
            }
            if (!inEvent) {
                continue;
            }
            int colon = line.indexOf(':');
            check(colon > 0, label + ": malformed VEVENT line: " + line);
            props.put(line.substring(0, colon), line.substring(colon + 1));
        }
        return props;
    }

    private static String unescapeText(String value) {
        StringBuilder out = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            if (ch == '\\' && i + 1 < value.length()) {
                char next = value.charAt(++i);
                switch (next) {
                    case 'n', 'N' -> out.append('\n');
                    case '\\' -> out.append('\\');
                    case ';' -> out.append(';');
                    case ',' -> out.append(',');
                    default -> out.append(next);
                }
            } else {
                out.append(ch);
            }
        }
        return out.toString();
    }

    private static String eventIdByTitle(JsonObject admin, String title) {
        for (var el : admin.getAsJsonArray("events")) {
            JsonObject obj = el.getAsJsonObject();
            if (title.equals(obj.get("title").getAsString())) {
                return obj.get("id").getAsString();
            }
        }
        throw new AssertionError("Event not found by title: " + title);
    }

    private static JsonObject action(CommunityHub hub, String json) {
        return hub.handleAction(com.google.gson.JsonParser.parseString(json).getAsJsonObject());
    }

    private static JsonObject saveEventJson(
        String id,
        String title,
        String description,
        long startsAt,
        long endsAt,
        String targetType,
        String areaPinId,
        List<String> routePinIds,
        boolean huntMode,
        List<String> clues
    ) {
        JsonObject obj = new JsonObject();
        obj.addProperty("action", "saveEvent");
        if (id != null) {
            obj.addProperty("id", id);
        }
        obj.addProperty("title", title);
        obj.addProperty("description", description);
        obj.addProperty("startsAt", startsAt);
        obj.addProperty("endsAt", endsAt);
        obj.addProperty("targetType", targetType);
        if ("area".equals(targetType)) {
            obj.addProperty("areaPinId", areaPinId);
        } else {
            JsonArray arr = new JsonArray();
            for (String stop : routePinIds) {
                arr.add(stop);
            }
            obj.add("routePinIds", arr);
            obj.addProperty("huntMode", huntMode);
            obj.addProperty("sequentialClues", true);
            JsonArray clueArr = new JsonArray();
            for (String clue : clues) {
                clueArr.add(clue);
            }
            obj.add("clues", clueArr);
        }
        return obj;
    }

    public static void main(String[] args) throws Exception {
        Path dir = Files.createTempDirectory("event-calendar-check");
        CommunityHub.WaypointCatalog catalog = CommunityHub.WaypointCatalog.of(
            List.of(),
            List.of(
                new CommunityHub.PinInfo("pin-area-1", "Town Plaza", "poi", "minecraft:overworld", 0, 64, 0, 32),
                new CommunityHub.PinInfo("pin-stop-1", "North Gate", "poi", "minecraft:overworld", 10, 64, -20, 0),
                new CommunityHub.PinInfo("pin-stop-2", "South Harbor", "poi", "minecraft:overworld", -15, 64, 30, 0)
            )
        );
        CommunityHub hub = new CommunityHub(catalog);
        try {
            hub.start(dir.resolve("mcwebview-community.json"), dir.resolve("mcwebview-tour-progress.json"));
            action(hub, "{\"action\":\"setEnabled\",\"enabled\":true}");

            // 1) DST-crossing event in UTC verified against America/New_York and Europe/London.
            Instant dstStart = Instant.parse("2027-03-14T07:30:00Z");
            Instant dstEnd = Instant.parse("2027-03-14T09:30:00Z");
            Instant beforeDst = Instant.parse("2027-03-13T12:00:00Z");
            String dstTitle = "DST Bridge Crossing";
            JsonObject savedDst = hub.handleAction(saveEventJson(
                null, dstTitle, "Crosses US spring-forward boundary.",
                dstStart.toEpochMilli(), dstEnd.toEpochMilli(),
                "area", "pin-area-1", List.of(), false, List.of()
            ));
            String dstId = eventIdByTitle(savedDst, dstTitle);

            // Draft must be rejected.
            check(hub.eventCalendarIcs(dstId, beforeDst.toEpochMilli(), "https://map.example.com/") == null,
                "Draft event must not export .ics");

            action(hub, "{\"action\":\"publishEvent\",\"id\":\"" + dstId + "\"}");
            EventCalendarIcs.Export dstExport = hub.eventCalendarIcs(
                dstId, beforeDst.toEpochMilli(), "https://map.example.com/"
            );
            check(dstExport != null, "Published upcoming DST event must export .ics");
            Map<String, String> dstProps = parseVEvent(dstExport.content(), "DST export");
            check("20270314T073000Z".equals(dstProps.get("DTSTART")),
                "Expected UTC DTSTART across DST, got " + dstProps.get("DTSTART"));
            check("20270314T093000Z".equals(dstProps.get("DTEND")),
                "Expected UTC DTEND across DST, got " + dstProps.get("DTEND"));
            Instant parsedStart = LocalDateTime.parse(dstProps.get("DTSTART"), DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'"))
                .toInstant(ZoneOffset.UTC);
            check(parsedStart.equals(dstStart), "Parsed DTSTART must match original UTC instant");
            ZonedDateTime nyStart = parsedStart.atZone(ZoneId.of("America/New_York"));
            ZonedDateTime londonStart = parsedStart.atZone(ZoneId.of("Europe/London"));
            check(nyStart.toInstant().equals(londonStart.toInstant()) && nyStart.toInstant().equals(dstStart),
                "UTC instant must be identical in America/New_York and Europe/London");
            check(dstProps.get("URL").equals("https://map.example.com/?event=" + dstId),
                "Expected event URL in DST export, got " + dstProps.get("URL"));

            // 2) Live and ended events must be rejected.
            check(hub.eventCalendarIcs(dstId, dstStart.toEpochMilli(), "https://map.example.com") == null,
                "Live event (now == startsAt) must not export .ics");
            check(hub.eventCalendarIcs(dstId, dstStart.toEpochMilli() + 60_000L, "https://map.example.com") == null,
                "Live event must not export .ics");
            check(hub.eventCalendarIcs(dstId, dstEnd.toEpochMilli() + 60_000L, "https://map.example.com") == null,
                "Ended event must not export .ics");

            // 3) Non-ASCII title, escaped punctuation, multi-line description, and 75-octet folding.
            String specialTitle = "Café Solstice; Park, North \\ Route — 🎉";
            String specialDesc = "Bring lanterns; torches, and maps\\compass.\nSecond line; with, punctuation\\slashes.";
            Instant futureStart = Instant.parse("2027-06-01T18:00:00Z");
            Instant futureBefore = Instant.parse("2027-05-01T18:00:00Z");
            JsonObject savedSpecial = hub.handleAction(saveEventJson(
                null, specialTitle, specialDesc,
                futureStart.toEpochMilli(), 0L,
                "area", "pin-area-1", List.of(), false, List.of()
            ));
            String specialId = eventIdByTitle(savedSpecial, specialTitle);
            action(hub, "{\"action\":\"publishEvent\",\"id\":\"" + specialId + "\"}");

            EventCalendarIcs.Export specialExport = hub.eventCalendarIcs(
                specialId, futureBefore.toEpochMilli(), "https://map.example.com"
            );
            check(specialExport != null, "Special title upcoming event must export .ics");
            check(specialExport.filename().matches("[a-z0-9-]+\\.ics") && specialExport.filename().length() <= 52,
                "Filename must be ASCII-safe and bounded, got " + specialExport.filename());
            Map<String, String> specialProps = parseVEvent(specialExport.content(), "Special escaping export");

            // Event without end time must omit DTEND completely.
            check(specialProps.containsKey("DTSTART"), "DTSTART must be present");
            check(!specialProps.containsKey("DTEND"), "DTEND must be omitted when endsAt == 0");

            // Check raw RFC 5545 escapes before unescaping.
            String rawSummary = specialProps.get("SUMMARY");
            check(rawSummary.contains("\\;") && rawSummary.contains("\\,") && rawSummary.contains("\\\\"),
                "SUMMARY must escape ; , and \\, got: " + rawSummary);
            check(unescapeText(rawSummary).equals(specialTitle),
                "Unescaped SUMMARY mismatch: " + unescapeText(rawSummary));

            String rawDesc = specialProps.get("DESCRIPTION");
            check(rawDesc.contains("\\n") && rawDesc.contains("\\;") && rawDesc.contains("\\,") && rawDesc.contains("\\\\"),
                "DESCRIPTION must escape newlines and punctuation, got: " + rawDesc);
            String unescapedDesc = unescapeText(rawDesc);
            check(unescapedDesc.contains(specialDesc), "Unescaped DESCRIPTION must contain event description");
            check(unescapedDesc.contains(EventCalendarIcs.FRESHNESS_NOTICE),
                "DESCRIPTION must include freshness notice");
            check(unescapedDesc.contains("https://map.example.com/?event=" + specialId),
                "DESCRIPTION must include map link");

            // Invalid URL must be omitted cleanly.
            EventCalendarIcs.Export noUrlExport = hub.eventCalendarIcs(
                specialId, futureBefore.toEpochMilli(), "javascript:alert(1)"
            );
            check(noUrlExport != null, "Export should succeed even with invalid baseUrl");
            Map<String, String> noUrlProps = parseVEvent(noUrlExport.content(), "Invalid URL export");
            check(!noUrlProps.containsKey("URL"), "Invalid URL scheme must not be emitted");

            // 4) Rescheduling keeps UID stable, updates DTSTART/DTEND & URL, and increments SEQUENCE.
            String initialUid = dstProps.get("UID");
            int initialSeq = Integer.parseInt(dstProps.get("SEQUENCE"));
            Thread.sleep(1100L);
            Instant rescheduledStart = Instant.parse("2027-03-15T10:00:00Z");
            Instant rescheduledEnd = Instant.parse("2027-03-15T12:00:00Z");
            hub.handleAction(saveEventJson(
                dstId, dstTitle, "Rescheduled description.",
                rescheduledStart.toEpochMilli(), rescheduledEnd.toEpochMilli(),
                "area", "pin-area-1", List.of(), false, List.of()
            ));
            EventCalendarIcs.Export rescheduledExport = hub.eventCalendarIcs(
                dstId, beforeDst.toEpochMilli(), "https://map.example.com"
            );
            check(rescheduledExport != null, "Rescheduled upcoming event must export .ics");
            Map<String, String> rescheduledProps = parseVEvent(rescheduledExport.content(), "Rescheduled export");
            check(initialUid.equals(rescheduledProps.get("UID")),
                "UID must remain stable across reschedule");
            check("20270315T100000Z".equals(rescheduledProps.get("DTSTART")),
                "DTSTART must update on reschedule, got " + rescheduledProps.get("DTSTART"));
            check("20270315T120000Z".equals(rescheduledProps.get("DTEND")),
                "DTEND must update on reschedule, got " + rescheduledProps.get("DTEND"));
            check(rescheduledProps.get("URL").equals("https://map.example.com/?event=" + dstId),
                "URL must remain accurate on reschedule");
            int rescheduledSeq = Integer.parseInt(rescheduledProps.get("SEQUENCE"));
            check(rescheduledSeq > initialSeq,
                "SEQUENCE must increment on reschedule (initial=" + initialSeq + ", new=" + rescheduledSeq + ")");

            // 5) Scavenger hunt privacy: clues, pin IDs, player names/UUIDs, and admin fields never leak.
            String huntTitle = "Lantern Scavenger Hunt";
            String secretClue1 = "SECRET_CLUE_ALPHA";
            String secretClue2 = "SECRET_CLUE_OMEGA";
            String secretPlayer = "SecretPlayerOne";
            String secretUuid = "11111111-2222-3333-4444-555555555555";
            JsonObject savedHunt = hub.handleAction(saveEventJson(
                null, huntTitle, "Meet at spawn for the hunt briefing.",
                futureStart.toEpochMilli(), futureStart.toEpochMilli() + 3_600_000L,
                "route", "", List.of("pin-stop-1", "pin-stop-2"), true,
                List.of(secretClue1, secretClue2)
            ));
            String huntId = eventIdByTitle(savedHunt, huntTitle);
            action(hub, "{\"action\":\"publishEvent\",\"id\":\"" + huntId + "\"}");
            hub.joinTour(huntId, secretUuid, secretPlayer);
            EventCalendarIcs.Export huntExport = hub.eventCalendarIcs(
                huntId, futureBefore.toEpochMilli(), "https://map.example.com"
            );
            check(huntExport != null, "Published upcoming hunt must export .ics");
            String huntIcs = huntExport.content();
            check(!huntIcs.contains(secretClue1) && !huntIcs.contains(secretClue2),
                "Hunt clues must never appear in .ics");
            check(!huntIcs.contains("pin-stop-1") && !huntIcs.contains("pin-stop-2"),
                "Checkpoint pin IDs must never appear in .ics");
            check(!huntIcs.contains(secretPlayer) && !huntIcs.contains(secretUuid),
                "Player details must never appear in .ics");
            check(!huntIcs.contains("recapPublished") && !huntIcs.contains("recapNamesEnabled")
                && !huntIcs.contains("enrolledCount") && !huntIcs.contains("adminToken"),
                "Admin/internal fields must never appear in .ics");
            Map<String, String> huntProps = parseVEvent(huntIcs, "Hunt privacy export");
            check(unescapeText(huntProps.get("DESCRIPTION")).contains(EventCalendarIcs.FRESHNESS_NOTICE),
                "Hunt .ics DESCRIPTION must contain freshness notice");

            // 6) Cancellation must reject download.
            action(hub, "{\"action\":\"cancelEvent\",\"id\":\"" + dstId + "\"}");
            check(hub.eventCalendarIcs(dstId, beforeDst.toEpochMilli(), "https://map.example.com") == null,
                "Cancelled event must not export .ics");

            // 7) Disabling Community must reject download.
            action(hub, "{\"action\":\"setEnabled\",\"enabled\":false}");
            check(hub.eventCalendarIcs(specialId, futureBefore.toEpochMilli(), "https://map.example.com") == null,
                "Events must not export .ics when Community is disabled");

            // Sanity check UTC format for DST timestamp helper.
            check("20270314T073000Z".equals(ICS_UTC.format(dstStart)), "Formatter sanity check");
        } finally {
            try {
                hub.stop();
            } finally {
                deleteTree(dir);
            }
        }
        System.out.println("Event calendar checks passed");
    }
}
