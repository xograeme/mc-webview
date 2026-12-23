# v2.1.4 Add to calendar validation

Local candidate built from v2.1.3 plus the **Add to calendar** changes. The build targets Java 21; world data and player sessions were synthetic. Tested via Gradle integration checks and a live isolated Minecraft 1.21.11 Fabric server + Chrome run (candidate JAR SHA-256 `fd79472824be24df98baa90b80c7b542997501427c9da4c27090fe4c39334372`). No production world was used.

## Build and integration

- `./gradlew clean build checkEventNotifications --offline --no-daemon` passed (`BUILD SUCCESSFUL in 56s`), including Community release, storage, clear, recap, duplicate, notification, JsonFileStore, HttpRouter, and the new [EventCalendarCheck](../src/integration/java/com/mcwebview/EventCalendarCheck.java). Gradle reported deprecations for Gradle 10.
- `node --check src/main/resources/assets/mcwebview/web/app.js` and `admin.js` passed. CSS checks report zero `transition: all` and zero `outline: none`.
- Ship checks covering the v2.1.4 requirements:

| Ship check | Observed result |
| --- | --- |
| DST-crossing UTC instant verification | Verified `DTSTART:20270314T063000Z` / `DTEND:20270314T083000Z` across the US spring-forward boundary; `EventCalendarCheck` confirmed identical UTC instants across `America/New_York` and `Europe/London`. *(Manual import into two external desktop/mobile calendar apps remains separate.)* |
| Non-ASCII titles, escaped punctuation and 75-octet folding | Exported `Café Solstice; Hunt, North \ #1` with escaped `SUMMARY` (`Café Solstice\; Hunt\, North \\ #1`), ASCII-safe filename `cafe-solstice-hunt-north-1.ics`, strict CRLF endings, and every line `<= 75` UTF-8 octets without splitting multi-byte characters. |
| Event without an end time | Open-ended upcoming event emitted `DTSTART` and omitted `DTEND` completely. |
| Reschedule and stable UID on re-export | Rescheduling via `/api/admin/community` updated `DTSTART` and `SEQUENCE` while keeping `UID:event-<id>@mcwebview` and `URL:<base>/?event=<id>` identical on re-export. |
| Cancellation and unpublished or disabled download rejection | Draft, ended, live, cancelled, and Community-disabled downloads all returned HTTP `404`; missing/invalid `id` returned `400`. |
| Zero leaked private fields | Scavenger hunt `.ics` export excluded all clues, pin/stop IDs, player names/UUIDs, and admin tokens, while including the freshness warning in `DESCRIPTION`. |
| Live isolated Fabric 1.21.11 + Demo Preview at 1280/390/320 | Live public map rendered **Add to calendar (.ics)** links + freshness notes only on scheduled upcoming cards (hidden on ended cards) with zero horizontal overflow or JS exceptions at `1280px`, `390px`, and `320px`; Demo Preview generated client-side `.ics` Blob downloads with `0` `/api/community` requests. |

## Recovery and rollback

Stop the server before replacing files. Adding calendar `.ics` exports creates no stored records and no storage migration, and never runs automatic cleanup; the map link always has the current schedule and an imported copy may go stale. For a version rollback, replace the mod with v2.1.3 while stopped, then restart and recheck events and links.

These checks cover the local candidate on an isolated loopback server and emulated mobile viewports. Manual import into two external calendar applications and verification of the downloaded GitHub Actions release JAR remain separate.
