# Release Testing — v2.2.5 (Turn a route into an event)

Validated release record for **v2.2.5 · Turn a route into an event**. Extends the **New map event** form in Admin Ops with an optional local import from an atlas route link (`/?atlas=1&route=…`), previewing the resolved ordered stops before loading them into a draft. Importing parses locally in the browser, never fetches remote URLs, never adds credentials, and requires a title, schedule, and explicit save/publication.

Local candidate built on Java 21 and verified via Gradle integration checks plus a live isolated Minecraft 1.21.11 Fabric server + Chrome run (candidate JAR SHA-256 `fa00e706a7bf707e47dd9a7df0de59b01cae9af7b3498cc2ad4e7c8b98650172`). No production world or external Discord webhook was used.

## Build and integration

- **Passed** — `./gradlew clean build checkEventNotifications --offline --no-daemon` (`BUILD SUCCESSFUL in 1m 30s`; all 11 Java integration suites passed: `checkCommunityClear`, `checkCommunityRelease`, `checkCommunityStorage`, `checkEventCalendar`, `checkEventDeliveryStatus`, `checkEventDuplicate`, `checkEventRecaps`, `checkHttpRouter`, `checkJsonFileStore`, `checkReleaseGateV220`, `checkEventNotifications`; standard Gradle 9/Loom deprecation notice only).
- **Passed** — `node --check src/main/resources/assets/mcwebview/web/admin.js` and `app.js`; CSS checks confirmed `0` `transition: all` and `0` `outline: none`; `git diff --check` clean.

## Ship check

| Check | Observed result |
| --- | --- |
| 1. Import a cross-dimension atlas route link locally into New map event, preview the ordered list, load it into the draft, require title + schedule + explicit save/publication, and verify zero remote URL fetches and zero credentials added | **Passed** — Pasting a 4-stop Overworld–Nether route link previewed all 4 ordered stops (`cross-dimension`), loaded them into the draft only on **Use imported route**, enforced title and start time before saving, kept the saved draft off `/api/community` until explicit **Publish**, and made `0` external URL fetches. |
| 2. Reject incompatible inputs cleanly without partial saves: a link from another server, a route with missing stops, a scavenger hunt / event link (`?event=...`), and embedded-credential / malformed links | **Passed** — Rejected `https://other-server.example/...`, a route containing `deleted-pin-404`, a live scavenger hunt `/?event=...` link, and an `http://admin:secret@...` link with clear error messages, hidden preview, `0` draft stops added, and `0` partial saves. |
| 3. Confirm public (unauthenticated) visitors cannot create or publish events (HTTP 401/403) | **Passed** — Unauthenticated `POST /api/admin/community` (`saveEvent`) rejected with HTTP `401`/`403`. |
| 4. Confirm editing the imported event draft leaves browser-saved routes (`mcwebview_route_v1_*` and `mcwebview_route_library_v1_*`) completely untouched | **Passed** — Editing stops and saving/publishing the imported event draft left both `mcwebview_route_v1_live` and `mcwebview_route_library_v1_live` (`Saved Commute`) identical. |
| 5. Offline Admin Demo Preview (`/admin.html?demo=1`) local import works with 0 live `/api/` requests, and 1280px, 390px, and 320px viewports have zero horizontal overflow and zero JS errors | **Passed** — `/admin.html?demo=1` previewed and applied `/?atlas=1&demo=1&route=demo-pin-spawn&route=demo-pin-nether-hub` with `0` live `/api/` requests; `1280px`, `390px`, and `320px` viewports had zero horizontal overflow and zero JS errors. |
| 6. Clean Gradle build + all 11 Java integration suites | **Passed** — `BUILD SUCCESSFUL in 1m 30s`; candidate JAR `build/libs/mc-webview-2.2.5.jar` SHA-256 `fa00e706a7bf707e47dd9a7df0de59b01cae9af7b3498cc2ad4e7c8b98650172`. |

## Recovery and rollback

v2.2.5 adds no server-side storage migration. Atlas route link import is browser-only admin form parsing that populates the event draft and never alters saved browser routes or server files. To roll back, stop the server, replace `mc-webview-2.2.5.jar` with `mc-webview-2.2.4.jar` (keeping only one JAR in `mods/`), and restart.

These checks cover the local candidate on an isolated loopback server and emulated mobile viewports. Verification of the downloaded GitHub Actions release JAR remains separate.
