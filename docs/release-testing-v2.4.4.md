# Release Testing — v2.4.4 (`DataSource` seam, lazy Demo Preview & live SSE push transport)

Validated release-testing record for **v2.4.4 · `DataSource` seam, lazy Demo Preview & live SSE push transport**. Eliminates all `state.demoMode` checks from `app.js` and `admin.js` (`0` remaining), extracts Demo Preview fixtures, synthetic terrain/elevation tile builders, and client-side RFC 5545 `.ics` serialization into lazy-loaded `web/shared/demo-adapter.js` (`36,978` B) and `web/shared/demo-admin-adapter.js` (`76,572` B), and adds Server-Sent Events push streams (`GET /api/stream` and `GET /api/admin/stream`) backed by Java 21 virtual-thread `SseStreamHub` with automatic single-timer polling fallback behind buffering proxies.

Local candidate built on Java 21 with candidate JAR `build/libs/mc-webview-2.4.4.jar` (SHA-256 `c5a556c6f39786b4dc4a4d32688e4d203506d4bd323fda6eff28b2b9b644ab53`). No production world or external Discord webhook was used.

## Build and integration

- **Passed** — `./gradlew clean build --offline --no-daemon --console=plain` (`BUILD SUCCESSFUL in 1m 43s`, `22` tasks executed) producing `build/libs/mc-webview-2.4.4.jar` (SHA-256 `c5a556c6f39786b4dc4a4d32688e4d203506d4bd323fda6eff28b2b9b644ab53`), running `98/98` JUnit 5 tests (including `7/7` `SseStreamTest` and `7/7` `HttpRouterUnitTest`), all `12` Java integration checks, and `:checkWebUnitTests` (`34/34` Node web unit tests in `802 ms`).
- **Passed** — `node scripts/verify-hygiene.mjs` (`7 JS files, 4 CSS files, 135 tracked files scanned`, exit `0`) and `git diff --check` clean.
- **Passed** — `node scripts/smoke-demo-preview.mjs --require-browser` (`9/9` scenarios in `7,679 ms`, including HTTP Map Demo Preview, HTTP Admin Demo Preview, and offline `file://` Map Demo Preview with `0` `/api/` requests, zero overflow at `1280/390/320`, and zero JS errors).

## Ship-check table

| # | Requirement | Observed result |
| --- | --- | --- |
| 1 | Load a live map and live `/admin` without `?demo=1` and confirm zero `demo-adapter` requests and zero remaining `state.demoMode` checks in UI handlers | **Passed** — `Select-String "state\.demoMode" web/*.js` returned `0` matches (`app.js` `357,300` → `330,731` B; `admin.js` `337,045` → `277,746` B); live isolated Fabric `1.21.11` + headless Chrome confirmed `0` requests for `demo-adapter.js` or `demo-admin-adapter.js`, `ETag`/`304` on `/shared/data-source.js`, and `typeof McWebViewMapDemoAdapter === "undefined"` / `typeof McWebViewAdminDemoAdapter === "undefined"`. |
| 2 | Verify SSE updates (`GET /api/stream` & `GET /api/admin/stream`) deliver player/pin edits and Ops alerts within one second with strict `X-Admin-Token` header auth | **Passed** — `SseStreamTest` (`7/7`) and live isolated Fabric `1.21.11` + Chrome verified pin edits pushed over `/api/stream` in `33 ms` and Ops experiment/metrics deltas pushed over `/api/admin/stream` in `6 ms`; `/api/admin/stream` returned `401` unauthenticated, `401` with `?token=...` query parameter, `405` on `POST`, and omitted `adminToken` from stream payloads. |
| 3 | Close or block `/api/stream` (simulating a buffering proxy or client cap) and confirm clean fallback to polling with zero duplicate timers | **Passed** — `test/web/data-source.test.mjs` (`13` DataSource tests covering split UTF-8 SSE chunks, stale watchdog, early close, `503` public fallback, `401`/`503` admin auth stop, reconnect cancelling polling) and live Chrome check blocking `/api/stream` with `503` confirmed automatic fallback delivering subsequent pin updates at `3` polls over ~3s (`0` duplicate timers). |
| 4 | Open `/?demo=1`, `/admin.html?demo=1`, and offline `file://` Demo Preview and confirm `0` live `/api/` requests | **Passed** — `smoke-demo-preview.mjs --require-browser` passed all `9/9` scenarios (`0` `/api/` requests, `1280/390/320` zero overflow, zero JS exceptions). |

## Recovery and rollback

`v2.4.4` adds zero server-side storage or config schema changes. World data files, `config/mcwebview.json`, links, pins, collections, portal pairs, events, tour progress, activity feed history, and consent choices remain 100% compatible with `v2.4.3`.

1. **Backup:** Use **Server Ops → Server checks → Download backup** for a redacted World Atlas ZIP, or stop the server (`/stop`) and copy the world directory, `server.properties`, and `config/mcwebview.json` together.
2. **Rollback to v2.4.3:** Stop the server, replace `mc-webview-2.4.4.jar` with `mc-webview-2.4.3.jar` (keeping only one JAR in `mods/`), and restart. No world or config edits are required.
