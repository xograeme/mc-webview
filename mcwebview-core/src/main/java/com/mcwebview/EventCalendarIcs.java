package com.mcwebview;

import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

/**
 * Generates RFC 5545 iCalendar ({@code .ics}) downloads for public upcoming events.
 * Intentionally excludes hunt clues, checkpoint/area pin IDs, player details, and admin fields.
 */
final class EventCalendarIcs {
    static final String FRESHNESS_NOTICE =
        "The map link always has the current schedule. An imported calendar copy may go stale if this event is rescheduled or cancelled.";

    private static final DateTimeFormatter UTC_FORMAT =
        DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'").withZone(ZoneOffset.UTC);
    private static final int MAX_LINE_OCTETS = 75;
    private static final int MAX_FILENAME_STEM = 48;
    private static final String DEFAULT_FILENAME_STEM = "mcwebview-event";

    record Export(String filename, String content) {}

    private EventCalendarIcs() {}

    static Export build(CommunityHub.MapEvent event, long now, String eventUrl) {
        String validUrl = sanitizeUrl(eventUrl);
        String uid = "event-" + sanitizeUid(event.id()) + "@mcwebview";
        long lastModified = event.updatedAt() > 0 ? event.updatedAt() : event.publishedAt();
        int sequence = (int) Math.min(
            Integer.MAX_VALUE,
            Math.max(0L, (event.updatedAt() - event.publishedAt()) / 1000L)
        );

        StringBuilder description = new StringBuilder();
        String eventDesc = event.description() == null ? "" : event.description().trim();
        if (!eventDesc.isEmpty()) {
            description.append(eventDesc).append("\n\n");
        }
        description.append(FRESHNESS_NOTICE);
        if (validUrl != null) {
            description.append("\n\nMap link: ").append(validUrl);
        }

        StringBuilder ics = new StringBuilder();
        appendFoldedLine(ics, "BEGIN:VCALENDAR");
        appendFoldedLine(ics, "VERSION:2.0");
        appendFoldedLine(ics, "PRODID:-//MC WebView//Community Events//EN");
        appendFoldedLine(ics, "CALSCALE:GREGORIAN");
        appendFoldedLine(ics, "METHOD:PUBLISH");
        appendFoldedLine(ics, "BEGIN:VEVENT");
        appendFoldedLine(ics, "UID:" + uid);
        appendFoldedLine(ics, "DTSTAMP:" + formatUtc(now));
        if (lastModified > 0) {
            appendFoldedLine(ics, "LAST-MODIFIED:" + formatUtc(lastModified));
        }
        appendFoldedLine(ics, "SEQUENCE:" + sequence);
        appendFoldedLine(ics, "DTSTART:" + formatUtc(event.startsAt()));
        if (event.endsAt() > event.startsAt()) {
            appendFoldedLine(ics, "DTEND:" + formatUtc(event.endsAt()));
        }
        appendFoldedLine(ics, "SUMMARY:" + escapeText(event.title()));
        appendFoldedLine(ics, "DESCRIPTION:" + escapeText(description.toString()));
        if (validUrl != null) {
            appendFoldedLine(ics, "URL:" + validUrl);
        }
        appendFoldedLine(ics, "STATUS:CONFIRMED");
        appendFoldedLine(ics, "END:VEVENT");
        appendFoldedLine(ics, "END:VCALENDAR");

        return new Export(safeFilename(event.title()), ics.toString());
    }

    static String buildEventUrl(String baseUrl, String eventId) {
        if (eventId == null || eventId.isBlank()) {
            return null;
        }
        String validBase = sanitizeUrl(baseUrl);
        if (validBase == null) {
            return null;
        }
        while (validBase.endsWith("/")) {
            validBase = validBase.substring(0, validBase.length() - 1);
        }
        return validBase + "/?event=" + URLEncoder.encode(eventId, StandardCharsets.UTF_8);
    }

    private static String sanitizeUrl(String raw) {
        if (raw == null) {
            return null;
        }
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) {
            return null;
        }
        for (int i = 0; i < trimmed.length(); i++) {
            char ch = trimmed.charAt(i);
            if (ch <= 0x20 || ch == 0x7f) {
                return null;
            }
        }
        try {
            URI uri = URI.create(trimmed);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || (!scheme.equalsIgnoreCase("http") && !scheme.equalsIgnoreCase("https"))) {
                return null;
            }
            if (host == null || host.isBlank()) {
                return null;
            }
            return trimmed;
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    private static String sanitizeUid(String id) {
        if (id == null || id.isEmpty()) {
            return "unknown";
        }
        StringBuilder out = new StringBuilder(id.length());
        for (int i = 0; i < id.length(); i++) {
            char ch = id.charAt(i);
            if ((ch >= 'a' && ch <= 'z')
                || (ch >= 'A' && ch <= 'Z')
                || (ch >= '0' && ch <= '9')
                || ch == '.' || ch == '_' || ch == '-') {
                out.append(ch);
            } else {
                out.append('-');
            }
        }
        return out.isEmpty() ? "unknown" : out.toString();
    }

    private static String formatUtc(long epochMillis) {
        return UTC_FORMAT.format(Instant.ofEpochMilli(epochMillis));
    }

    private static String escapeText(String value) {
        if (value == null || value.isEmpty()) {
            return "";
        }
        StringBuilder out = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            if (ch == '\r') {
                if (i + 1 < value.length() && value.charAt(i + 1) == '\n') {
                    i++;
                }
                out.append("\\n");
            } else if (ch == '\n') {
                out.append("\\n");
            } else if (ch == '\\') {
                out.append("\\\\");
            } else if (ch == ';') {
                out.append("\\;");
            } else if (ch == ',') {
                out.append("\\,");
            } else if (ch < 0x20 || ch == 0x7f) {
                // Strip disallowed control characters.
            } else {
                out.append(ch);
            }
        }
        return out.toString();
    }

    private static void appendFoldedLine(StringBuilder out, String line) {
        int lineOctets = 0;
        int i = 0;
        while (i < line.length()) {
            int cp = line.codePointAt(i);
            int charCount = Character.charCount(cp);
            int octets = utf8OctetLength(cp);
            if (lineOctets > 0 && lineOctets + octets > MAX_LINE_OCTETS) {
                out.append("\r\n ");
                lineOctets = 1;
            }
            out.appendCodePoint(cp);
            lineOctets += octets;
            i += charCount;
        }
        out.append("\r\n");
    }

    private static int utf8OctetLength(int codePoint) {
        if (codePoint <= 0x7F) {
            return 1;
        }
        if (codePoint <= 0x7FF) {
            return 2;
        }
        if (codePoint <= 0xFFFF) {
            // Lone surrogates are encoded as a 1-byte replacement char in UTF-8.
            return Character.isSurrogate((char) codePoint) ? 1 : 3;
        }
        return 4;
    }

    private static String safeFilename(String title) {
        if (title == null || title.isBlank()) {
            return DEFAULT_FILENAME_STEM + ".ics";
        }
        String normalized = Normalizer.normalize(title, Normalizer.Form.NFD)
            .replaceAll("\\p{M}+", "")
            .toLowerCase(Locale.ROOT);
        StringBuilder slug = new StringBuilder();
        boolean lastDash = true;
        for (int i = 0; i < normalized.length(); i++) {
            char ch = normalized.charAt(i);
            if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
                slug.append(ch);
                lastDash = false;
            } else if (!lastDash) {
                slug.append('-');
                lastDash = true;
            }
            if (slug.length() >= MAX_FILENAME_STEM) {
                break;
            }
        }
        while (!slug.isEmpty() && slug.charAt(slug.length() - 1) == '-') {
            slug.setLength(slug.length() - 1);
        }
        return (slug.isEmpty() ? DEFAULT_FILENAME_STEM : slug.toString()) + ".ics";
    }
}
