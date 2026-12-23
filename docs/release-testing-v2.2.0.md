# v2.2.0 Run the next event release gate

Validated rehearsal record for the **v2.2.0 · Run the next event** release gate (consolidating v2.1.1 storage health, v2.1.2 selective clear, v2.1.3 duplicate as draft, v2.1.4 `.ics` calendar export, and v2.1.5 Discord delivery status). The build targets Java 21; world data, loopback webhooks, and player sessions were synthetic. Tested via Gradle integration checks and a live isolated Minecraft 1.21.11 Fabric server + Chrome dashboard run (candidate JAR SHA-256 `db991a99edea659924bb01f11984ec3fc246216bd697c6f464be2f7c31ee71f5`). No production world or external Discord webhook was used.

## Build and integration

- `./gradlew clean build checkEventNotifications --offline --no-daemon` passed (`BUILD SUCCESSFUL in 1m 29s`, 18 tasks executed), covering all 11 integration suites: `checkCommunityClear`, `checkCommunityRelease`, `checkCommunityStorage`, `checkEventCalendar`, `checkEventDeliveryStatus`, `checkEventDuplicate`, `checkEventRecaps`, `checkHttpRouter`, `checkJsonFileStore`, `checkReleaseGateV220`, and `checkEventNotifications`. Gradle reported deprecations for Gradle 10.
- `node --check src/main/resources/assets/mcwebview/web/admin.js` and `app.js` passed. CSS checks report zero `transition: all` and zero `outline: none`.

## Release gate rehearsal

Executed end-to-end via [ReleaseGateV220Check](../src/integration/java/com/mcwebview/ReleaseGateV220Check.java) (with loopback Discord webhook + in-process `HttpRouter`) and live on an isolated Minecraft 1.21.11 Fabric server upgraded from a v2.1.0-format world:

| Check | Observed result |
| --- | --- |
| Upgrade from v2.1.0 world | Pre-v2.1.1 JSON files loaded with zero migration (`802 B` Community, `729 B` progress); `storageHealth` reported both stores `ready` and `writable: true`, `eventCount: 1`, `orphanedGroups: 0`. |
| Two-edition hunt — first edition & recap | Completed 3-stop hunt with 2 players (`Alpha` consenting, `Beta` non-consenting); publishing named recap exposed `attendance: 2`, `completed: 2`, and `Alpha` only (`Beta` omitted). |
| Duplicate as draft & reschedule | Duplicating Edition 1 created Edition 2 with a fresh UUID, `draft` status, copied stops/hunt rules/clues, zero carried-over enrollments/recap/reminded, and zero draft webhooks. Publishing sent an `accepted` (`204`) announcement; rescheduling into the 15-minute window sent an `accepted` reschedule notice and updated `.ics` `DTSTART` + `SEQUENCE` while keeping `UID:event-<ed2>@mcwebview` identical. |
| Cancel during pending reminder | Enrolled `Gamma` on Edition 2; loopback returned `503` on the first reminder attempt to enter retry sleep; cancelling Edition 2 during the wait suppressed the retry (`remind` status `suppressed`, strictly `1` reminder attempt, zero stale reminders), delivered the cancellation (`cancel` status `accepted`, `204`), rejected `.ics` download with `404`, and left Edition 1's recap, consent, and enrollments 100% unchanged. |
| Delete & selective clear | Deleting Edition 2 surfaced exactly `1` orphaned progress group (`Gamma`, `267 B`); clearing only Edition 2's orphaned progress dropped `orphanedGroups` to `0`, reclaimed `267 B`, and left Edition 1's 2 enrollments, consent, and published named recap intact. |
| Stopped-server backup & restore | Stopping the server, restoring the stopped-server backup of both JSON files, and restarting recovered `storageHealth` (`ready`, `writable: true`), exact byte counts, and Edition 1's recap and consent cleanly on both `ReleaseGateV220Check` and the live isolated Fabric 1.21.11 server. |
| Storage health, `.ics` & Discord delivery | Authenticated-only health & delivery status (`401` without token, absent from public JSON); `.ics` omitted hunt clues, pin IDs, player details, and admin fields; delivery diagnostics contained zero message bodies or webhook URLs. |
| Browsers & responsive widths | Live `/admin` on isolated Fabric 1.21.11 (`v2.2.0` badge) rendered with zero horizontal overflow and zero JS errors at `1280px`, `390px`, and `320px`. |

## Measured storage impact

Measured on-disk file sizes from `ReleaseGateV220Check` across the upgraded v2.1.0 world lifecycle (limits: `1,048,576 B` Community, `2,097,152 B` tour progress, `50` event slots):

| Stage | Event slots | Community bytes (1 MiB cap) | Progress bytes (2 MiB cap) | Total bytes | Orphaned groups | Delta / Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Upgraded v2.1.0 baseline | `1 / 50` | `802 B` | `729 B` | `1,531 B` | `0` | Zero migration bytes on load |
| Edition 1 recap published | `1 / 50` | `928 B` | `729 B` | `1,657 B` | `0` | `+126 B` (recap + notification fields) |
| Edition 2 duplicated & rescheduled | `2 / 50` | `1,653 B` | `729 B` | `2,382 B` | `0` | `+725 B` for 3-stop hunt edition |
| Edition 2 enrolled (`Gamma`) & cancelled | `2 / 50` | `1,715 B` | `995 B` | `2,710 B` | `0` | `+266 B` progress; cancelled kept |
| Edition 2 deleted (before clear) | `1 / 50` | `928 B` | `995 B` | `1,923 B` | `1` | `-787 B` Community; `1` orphan left |
| Selective clear of Edition 2 orphan | `1 / 50` | `928 B` | `728 B` | `1,656 B` | `0` | Reclaimed `267 B`; Edition 1 intact |
| Stopped-server backup restored | `1 / 50` | `928 B` | `995 B` | `1,923 B` | `1` | Exact post-delete backup recovered |

## Stopped-server backup and restore

1. Stop the server cleanly (`/stop`). Copy the world directory, `server.properties`, and `config/mcwebview.json` together, including `mcwebview-community.json`, `mcwebview-tour-progress.json`, `mcwebview-pins.json`, `mcwebview-collections.json`, and `mcwebview-portal-pairs.json`. Keep `adminToken` and webhook URLs in protected backup storage.
2. To recover after a mistake or file corruption, stop the server, preserve the broken files in a separate folder for inspection, copy the verified backup files into place, and restart.
3. Verify **Server Ops → Community → Community storage** shows both files `Ready` and `Writable`, and confirm active event links and consent choices before re-enabling automatic Discord notifications.

## Recovery and rollback

Stop the server before replacing JARs or world files. v2.2.0 adds no storage migration and never runs automatic cleanup; existing links, event IDs, progress, and consent remain backward-compatible. To roll back to `v2.1.5`, stop the server, replace `mc-webview-2.2.0.jar` with `mc-webview-2.1.5.jar` (keeping only one JAR in `mods/`), and restart. See the updated [operator guide](first-event.md) for day-to-day workflows.

These checks cover the local candidate on an isolated loopback receiver and emulated mobile viewports. Verification of the downloaded GitHub Actions release JAR remains separate.
