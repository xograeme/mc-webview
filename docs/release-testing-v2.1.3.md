# v2.1.3 Repeat an event as a draft validation

Local candidate built from v2.1.2 plus the **Duplicate as draft** changes. The build targets Java 21; world data and player sessions were synthetic. Tested via Gradle integration checks and a live isolated Minecraft 1.21.11 Fabric server + Chrome dashboard run (candidate JAR SHA-256 `0a308af011ceee0d3840916cd856a529356e5f894d27979a837b9063f041fef4`). No production world was used.

## Build and integration

- `./gradlew clean build checkEventNotifications --offline --no-daemon` passed (`BUILD SUCCESSFUL in 53s`), including Community release, storage, clear, recap, notification, JsonFileStore, HttpRouter, and the new [EventDuplicateCheck](../src/integration/java/com/mcwebview/EventDuplicateCheck.java). Gradle reported deprecations for Gradle 10.
- `node --check src/main/resources/assets/mcwebview/web/admin.js` and `app.js` passed. CSS checks report zero `transition: all` and zero `outline: none`.
- Ship checks covering the v2.1.3 requirements:

| Ship check | Observed result |
| --- | --- |
| Duplicate a completed hunt with named results | `duplicateEvent` and `/admin` **Duplicate as draft** copied description, target, ordered stops (`stop-1`, `stop-2`, `stop-3`), hunt mode, sequential clue rule, and all 3 clues into a new draft with a fresh UUID; missing or zero `startsAt` was rejected both in the UI (`aria-invalid`) and on the server. |
| Zero carried-over state on the copy | Duplicated copy reported `enrolledCount: 0`, `completedCount: 0`, empty `participants`, `recapPublished: false`, `recapNamesEnabled: false`, and was absent from `notifications.reminded` (and eligible for a fresh reminder once published). |
| Zero webhooks before publication | Loopback webhook receiver recorded `0` deliveries during duplication, rejected requests, and while the copy stayed a draft. |
| Deleted stop failure and missing-place flag | Deleting `stop-2` flagged `missingStops: 1` and `stops[1].missing: true` in `adminJson()`, displayed an inline missing-place warning on the draft card and highlighted the missing stop row in the duplicate form, and blocked both `publishEvent` and `saveEvent` with zero webhooks sent. |
| Full event list failure | Filling the store to `MAX_EVENTS` (50) rejected `duplicateEvent` with `Maximum of 50 events reached`, left the count at 50, and wrote no partial records. |
| Original event survival | Original completed hunt kept its ID, public payload, published recap with consenting player name (`Alpha` only; `Beta` omitted), enrollment progress, and reminder history across duplication and both failure cases. |
| Live dashboard & isolated Fabric 1.21.11 + Demo Preview | Authenticated `/admin` (unauthenticated rejected `401`) duplicated the completed hunt with focus landing on `#eventStartsAt`, flagged missing places on the broken draft, rendered cleanly at `1280px`, `390px`, and `320px` with zero horizontal overflow or JS exceptions, and Demo Preview duplicated `Autumn Clue Hunt` offline with `0` `/api/admin/community` requests. |

## Recovery and rollback

Stop the server before replacing files. Duplicating an event creates a separate draft record with a new ID and does not modify the original event, its link, or its recap. If needed, delete the unwanted draft from the event list or restore the affected file from a verified backup while stopped, then restart and recheck. For a version rollback, replace the mod with v2.1.2 while stopped. This change adds no storage migration and never runs automatic cleanup.

These checks cover the local candidate on an isolated loopback server and emulated mobile viewports. Verification of the downloaded GitHub Actions release JAR remains separate.
