package com.mcwebview;

import org.junit.jupiter.api.Test;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class EventCalendarIcsTest {

    private static Map<String, String> parseVEvent(String ics) {
        assertValidUtf8AndFolding(ics);
        String unfolded = ics.replace("\r\n ", "");
        String[] lines = unfolded.split("\r\n");
        assertEquals("BEGIN:VCALENDAR", lines[0]);
        assertEquals("END:VCALENDAR", lines[lines.length - 1]);

        boolean inEvent = false;
        Map<String, String> props = new LinkedHashMap<>();
        for (String line : lines) {
            if ("BEGIN:VEVENT".equals(line)) {
                inEvent = true;
            } else if ("END:VEVENT".equals(line)) {
                inEvent = false;
            } else if (inEvent) {
                int colon = line.indexOf(':');
                assertTrue(colon > 0, "Malformed VEVENT line: " + line);
                props.put(line.substring(0, colon), line.substring(colon + 1));
            }
        }
        return props;
    }

    private static void assertValidUtf8AndFolding(String ics) {
        byte[] bytes = ics.getBytes(StandardCharsets.UTF_8);
        try {
            StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes));
        } catch (CharacterCodingException ex) {
            fail("Invalid UTF-8 in ICS output", ex);
        }
        assertTrue(ics.endsWith("\r\n"), "ICS must end with CRLF");
        for (int i = 0; i < ics.length(); i++) {
            char ch = ics.charAt(i);
            if (ch == '\r') {
                assertTrue(i + 1 < ics.length() && ics.charAt(i + 1) == '\n', "Bare CR found");
                i++;
            } else if (ch == '\n') {
                fail("Bare LF found");
            }
        }
        String[] rawLines = ics.split("\r\n", -1);
        for (int i = 0; i < rawLines.length - 1; i++) {
            int octets = rawLines[i].getBytes(StandardCharsets.UTF_8).length;
            assertTrue(octets <= 75, "Line " + (i + 1) + " exceeds 75 octets: " + octets);
        }
    }

    private static String unescape(String value) {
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

    @Test
    void formatsUtcTimestampsAndKeepsStableUidAcrossReschedule() {
        long publishedAt = Instant.parse("2027-03-01T10:00:00Z").toEpochMilli();
        long now = Instant.parse("2027-03-13T12:00:00Z").toEpochMilli();
        long start1 = Instant.parse("2027-03-14T07:30:00Z").toEpochMilli();
        long end1 = Instant.parse("2027-03-14T09:30:00Z").toEpochMilli();

        CommunityHub.MapEvent initial = new CommunityHub.MapEvent(
            "evt-dst-1", "DST Bridge Crossing", "Crosses US spring-forward.",
            start1, end1, "area", "pin-area-1", List.of(),
            publishedAt, 0L, publishedAt
        );
        String url = EventCalendarIcs.buildEventUrl("https://map.example.com/", initial.id());
        Map<String, String> p1 = parseVEvent(EventCalendarIcs.build(initial, now, url).content());

        assertEquals("event-evt-dst-1@mcwebview", p1.get("UID"));
        assertEquals("20270313T120000Z", p1.get("DTSTAMP"));
        assertEquals("20270314T073000Z", p1.get("DTSTART"));
        assertEquals("20270314T093000Z", p1.get("DTEND"));
        assertEquals("20270301T100000Z", p1.get("LAST-MODIFIED"));
        assertEquals("0", p1.get("SEQUENCE"));
        assertEquals("https://map.example.com/?event=evt-dst-1", p1.get("URL"));

        long start2 = Instant.parse("2027-03-15T10:00:00Z").toEpochMilli();
        long end2 = Instant.parse("2027-03-15T12:00:00Z").toEpochMilli();
        long updatedAt = publishedAt + 12_000L;
        CommunityHub.MapEvent rescheduled = new CommunityHub.MapEvent(
            "evt-dst-1", "DST Bridge Crossing", "Rescheduled.",
            start2, end2, "area", "pin-area-1", List.of(),
            publishedAt, 0L, updatedAt
        );
        Map<String, String> p2 = parseVEvent(EventCalendarIcs.build(rescheduled, now, url).content());

        assertEquals(p1.get("UID"), p2.get("UID"));
        assertEquals("20270315T100000Z", p2.get("DTSTART"));
        assertEquals("20270315T120000Z", p2.get("DTEND"));
        assertEquals("20270301T100012Z", p2.get("LAST-MODIFIED"));
        assertEquals("12", p2.get("SEQUENCE"));
    }

    @Test
    void escapesNonAsciiPunctuationAndFoldsAt75Octets() {
        String title = "Caf\u00e9 Solstice; Park, North \\ Route \u2014 \uD83C\uDF89 " + "\u00e9".repeat(30);
        String desc = "Bring lanterns; torches, and maps\\compass.\r\nSecond line\u0007; ok, done\\now.";
        long start = Instant.parse("2027-06-01T18:00:00Z").toEpochMilli();

        CommunityHub.MapEvent event = new CommunityHub.MapEvent(
            "evt-special", title, desc, start, 0L,
            "area", "pin-1", List.of(), start - 10_000L, 0L, start - 10_000L
        );
        EventCalendarIcs.Export export = EventCalendarIcs.build(
            event, start - 5_000L, "https://map.example.com/?event=evt-special"
        );
        assertTrue(export.filename().matches("[a-z0-9-]+\\.ics"));
        assertTrue(export.filename().length() <= 52);

        Map<String, String> props = parseVEvent(export.content());
        assertFalse(props.containsKey("DTEND"), "Open-ended event must omit DTEND");

        String rawSummary = props.get("SUMMARY");
        assertTrue(rawSummary.contains("\\;") && rawSummary.contains("\\,") && rawSummary.contains("\\\\"));
        assertEquals(title, unescape(rawSummary));

        String rawDesc = props.get("DESCRIPTION");
        assertTrue(rawDesc.contains("\\n") && rawDesc.contains("\\;") && rawDesc.contains("\\,") && rawDesc.contains("\\\\"));
        String expectedCleanDesc = "Bring lanterns; torches, and maps\\compass.\nSecond line; ok, done\\now.";
        String unescapedDesc = unescape(rawDesc);
        assertTrue(unescapedDesc.contains(expectedCleanDesc));
        assertTrue(unescapedDesc.contains(EventCalendarIcs.FRESHNESS_NOTICE));
    }

    @Test
    void omitsHuntCluesPinIdsAndPrivateFieldsAndRejectsBadUrls() {
        long start = Instant.parse("2027-08-01T18:00:00Z").toEpochMilli();
        CommunityHub.MapEvent hunt = new CommunityHub.MapEvent(
            "evt-hunt", "Lantern Hunt", "Meet at spawn.",
            start, start, "route", "secret-area-pin",
            List.of("secret-stop-1", "secret-stop-2"),
            start - 5_000L, 0L, start - 5_000L,
            true, true, List.of("SECRET_CLUE_ALPHA", "SECRET_CLUE_OMEGA"),
            true, true
        );

        EventCalendarIcs.Export export = EventCalendarIcs.build(hunt, start - 1_000L, "javascript:alert(1)");
        String ics = export.content();
        Map<String, String> props = parseVEvent(ics);

        assertFalse(props.containsKey("DTEND"), "endsAt == startsAt must omit DTEND");
        assertFalse(props.containsKey("URL"), "Non-http(s) URL must be omitted");
        assertNull(EventCalendarIcs.buildEventUrl("ftp://map.example.com", "evt-hunt"));
        assertNull(EventCalendarIcs.buildEventUrl("https://map.example.com/path with space", "evt-hunt"));

        for (String forbidden : List.of(
            "SECRET_CLUE_ALPHA", "SECRET_CLUE_OMEGA",
            "secret-area-pin", "secret-stop-1", "secret-stop-2",
            "recapPublished", "recapNamesEnabled", "huntMode", "sequentialClues", "clues"
        )) {
            assertFalse(ics.contains(forbidden), "ICS leaked private field or clue: " + forbidden);
        }
    }
}
