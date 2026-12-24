# Release Testing — v2.3.0 (Release gate — Plan a journey)

Validated release-gate record for **v2.3.0 · Release gate — Plan a journey**. Rolls up the `v2.2.1`–`v2.2.5` journey-planning features—unified **Find places** search across places, collections and published events; confirmed Overworld–Nether portal-crossing comparison and ranking with known coverage gaps; locally saved browser route libraries; exact-destination pin and coverage-area atlas links; and local Admin Ops **New map event → Import from atlas route link**—verified end-to-end on a world upgraded from `v2.2.0`.

Local candidate built on Java 21 and verified via all 12 Gradle integration suites plus an isolated Minecraft 1.21.11 Fabric server + Chrome release-gate & benchmark run (candidate JAR `build/libs/mc-webview-2.3.0.jar`, SHA-256 `04f08e38c56139cc992873286e238b002266b96ae0ad590cf33c1e30b633a9d1`). No production world or external Discord webhook was used.

## Build and integration

- **Passed** — `./gradlew clean build checkEventNotifications --offline --no-daemon` (`BUILD SUCCESSFUL in 1m 32s`; candidate JAR SHA-256 `04f08e38c56139cc992873286e238b002266b96ae0ad590cf33c1e30b633a9d1`). All 12 Java integration suites passed: `checkCommunityClear`, `checkCommunityRelease`, `checkCommunityStorage`, `checkEventCalendar`, `checkEventDeliveryStatus`, `checkEventDuplicate`, `checkEventRecaps`, `checkEventNotifications`, `checkHttpRouter`, `checkJsonFileStore`, `checkReleaseGateV220`, and `checkReleaseGateV230` (standard Gradle 9/Loom deprecation notice only).
- **Passed** — `node --check src/main/resources/assets/mcwebview/web/app.js` and `admin.js`; CSS checks confirmed `0` `transition: all` and `0` `outline: none`; `git diff --check` and secret scan clean.

## End-to-end release gate checks

Executed against an isolated Minecraft 1.21.11 Fabric server and headless Chrome (`v230_release_gate_check.mjs`) plus the in-process multi-player restart check (`ReleaseGateV230Check.java`).

| # | Check | Observed result |
| --- | --- | --- |
| 1 | Upgraded v2.2.0 world → unified **Find places** search → compare portal crossings (offset from 1:8 vs standard 1:8) → save two named routes in Browser 1 → share a route link to Browser 2 without altering saved routes | **Passed** — Browser 1 found `Harbor Market` via unified search, compared both confirmed portal pairs on `Harbor Market → Basalt Keep` (offset pair ranked #1 ahead of 1:8 pair), inserted both stops explicitly, saved two named routes (`Portal Express` + duplicate), and copied an `atlas=1` 4-stop route link; Browser 2 opened the shared link cleanly with an isolated empty route library. |
| 2 | Import shared cross-dimension route link into Admin Ops **New map event → Import from atlas route link** → require title, schedule, and explicit publication → two live players complete all 4 stops across Overworld & The Nether through a server restart (`checkReleaseGateV230` + live server) | **Passed** — Browser 2 signed into `/admin.html`, previewed and loaded all 4 stops locally, saved draft, and explicitly published `Release Gate Crossing`. `checkReleaseGateV230` verified unauthenticated `POST /api/admin/community` (`401`/`403`), draft isolation before publish, Player Alpha (`2/4` Overworld before restart → `4/4` Nether after restart) and Player Beta (`1/4` before restart → `4/4` across Overworld + Nether after restart) completing with `enrolledCount=2`, `completedCount=2`. |
| 3 | Remove a portal pin live → verify graceful recovery in map route planner, portal chooser, and published event card with no 500s or JS errors → verify server restart persistence and stopped-server backup restore | **Passed** — Live `DELETE /api/pins?id=ne-off` kept `GET /api/community` HTTP `200` (`missingStops=1`, `available=true` for surviving 3 stops), kept portal pair records readable without throwing, and displayed the 1-stop missing warning in the map route planner with zero JS errors. Restarting the isolated Fabric server preserved `Release Gate Crossing`; `checkReleaseGateV230` verified stopped-server backup restore recovered all 6 pins and `missingStops=0`. |
| 4 | Offline Demo Preview (`/?demo=1`) with 0 live `/api/` requests; `1280px`, `390px`, and `320px` viewports with zero horizontal overflow and zero JS errors | **Passed** — `/?demo=1&atlas=1&...&pin=demo-spawn-town` restored the destination pin with `0` live `/api/` requests; `1280px`, `390px`, and `320px` viewports had zero horizontal overflow and zero JS errors. |

## Performance comparison vs v2.2.0 (identical fixtures)

Measured in headless Chrome (`1280×800`, terrain rendering paused) against the exact same live isolated Minecraft 1.21.11 Fabric world fixture (60 pins, 2 portal pairs, 1 collection, 1 published event). `v2.2.0` served its committed web assets over a loopback proxy directly in front of the same live `/api/*` backend so server payloads and hardware were identical.

| Metric | v2.2.0 | v2.3.0 | Notes |
| --- | --- | --- | --- |
| Search latency (p50 / p95 ms) | 62.6 / 98.6 ms | 65.3 / 103.4 ms | 15 timed queries (input → 2-rAF paint); `v2.3.0` searches Places + Collections + Events together (+2.7 ms p50) |
| Route calculation time (p50 / p95 ms) | 59.3 / 101.5 ms | 60.0 / 77.9 ms | 12 timed route sync passes on a 4-stop cross-dimension route (input → 2-rAF paint) |
| Map frame time (p50 / p95 ms) | 26.7 / 48.9 ms | 27.5 / 51.1 ms | 60 consecutive `requestAnimationFrame` intervals with 4-stop route overlay rendered (+0.8 ms p50, within run-to-run variance) |

## Recovery and rollback

`v2.3.0` adds no server-side storage schema migration. Existing world data, event IDs, links, progress and consent remain compatible; saved browser routes live client-side under `mcwebview_route_library_v1_*` and safely coexist with `v2.1`/`v2.2` `mcwebview_route_v1_*` drafts.

1. **Backup (stopped server):** Stop the server cleanly (`/stop`). Copy the whole world directory, `server.properties`, and `config/mcwebview.json` together, including `mcwebview-community.json`, `mcwebview-tour-progress.json`, `mcwebview-pins.json`, `mcwebview-collections.json`, and `mcwebview-portal-pairs.json`. Keep `adminToken` and webhook URLs in protected backup storage.
2. **Restore (stopped server):** Stop the server, preserve the current/broken files in a separate folder for inspection, copy the verified backup files into place, and restart. Verify **Server Ops → Community → Community storage** reports both files `Ready` and `Writable`, and confirm active event links, consent choices, pins and portals before re-enabling automatic Discord notifications.
3. **Rollback to v2.2.5 or v2.2.0:** Stop the server, replace `mc-webview-2.3.0.jar` with `mc-webview-2.2.5.jar` (or `mc-webview-2.2.0.jar`), keeping only one JAR in `mods/`, and restart. No world or config edits are required; browser local routes in `mcwebview_route_library_v1_*` remain stored locally and do not affect the older version's `mcwebview_route_v1_*` draft storage.

These checks cover the local candidate on an isolated loopback server and emulated mobile viewports. Verification of the downloaded GitHub Actions release JAR remains separate.
