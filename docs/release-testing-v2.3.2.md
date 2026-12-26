# Release Testing — v2.3.2 (Shared AtlasDomain module & HttpRouter static seam)

Validated release-testing record for **v2.3.2 · Shared AtlasDomain module & HttpRouter static seam**. Extracts shared Atlas URL/deep-link codecs, route library sanitizers, portal crossing ranking, event status/destination rules, and unified search ranking into a reusable pure-JS module (`web/shared/atlas-domain.js`, 32 frozen exports, removing 526 net duplicated lines across `app.js` and `admin.js`), exposes it through an explicit `HttpRouter` static allowlist with strong SHA-256 `ETag` and `304 Not Modified` handling, adds a fast `node --test` unit suite wired into Gradle `check`, and adds a repo-tracked headless Chrome Demo Preview smoke check (`scripts/smoke-demo-preview.mjs`) wired into PR CI.

Local candidate built on Java 21 with candidate JAR `build/libs/mc-webview-2.3.2.jar` (SHA-256 `8b4495eea2e708885c384e5cc9c64af7784d0654cdfd66527cfe85654d5f3b97`). No production world or external Discord webhook was used.

## Build and integration

- **Passed** — `./gradlew clean build --offline --no-daemon` (`BUILD SUCCESSFUL in 1m 54s`, 22/22 actionable tasks executed): ran `:test` (21/21 JUnit 5 tests including `HttpRouterUnitTest` ETag/304 & traversal tests), all 12 Java integration checks, and `:checkWebUnitTests` (`node --test test/web/atlas-domain.test.mjs`, 10/10 passed in `143.7 ms`).
- **Passed** — `node scripts/verify-hygiene.mjs` (`Hygiene checks passed: 3 JS files, 1 CSS files, 88 tracked files scanned`; exit `0`) and `git diff --check` clean.
- **Passed** — `node scripts/smoke-demo-preview.mjs --require-browser` (`2,157 ms`, `0` `/api/` requests across HTTP Map Demo Preview, HTTP Admin Demo Preview, and offline `file://` Map Demo Preview at `1280px`, `390px`, and `320px`).

## Ship-check table

| # | Requirement | Observed result |
| --- | --- | --- |
| 1 | `node --test` unit suite (`<1s`: URL round-trips, malformed parameter rejection, route library sanitization, portal crossing ranking, event status transitions, unified search ranking) | **Passed** — `node --test test/web/atlas-domain.test.mjs` passed 10/10 tests in `95–144 ms` (also executed via `:checkWebUnitTests` inside `./gradlew check`). |
| 2 | `GET /web/shared/atlas-domain.js` and `/shared/atlas-domain.js` return `200` + strong `ETag`, `If-None-Match` returns `304 Not Modified`, and `../` traversal probes return `404` | **Passed** — Verified both in JUnit (`HttpRouterUnitTest`: exact match, comma list, `W/` weak match, `*`, mismatch, `HEAD`, 405, and 8 traversal paths) and live against isolated Minecraft `1.21.11` Fabric (`v232_atlas_domain_live_check.mjs`: `200` + quoted 16-hex SHA-256 `ETag`, `304` empty body on `If-None-Match`, `404` on `/web/shared/../app.js`, `/web/shared/%2e%2e/app.js`, `/web/shared/missing.js`). |
| 3 | Backward-compatible restoration of `v2.1`–`v2.3` `?atlas=1`, `?event=`, `&pin=`, and `&area=` links in Live and Demo Preview modes (including `file://` local Demo Preview) | **Passed** — Live Fabric + Chrome check verified `?atlas=1&collection=...&route=...&pin=...`, portal crossing chooser, `&area=...`, `?event=...`, and `/admin.html` route import via `window.McWebViewAtlasDomain`; `smoke-demo-preview.mjs` verified HTTP `?demo=1` map/admin and offline `file://.../index.html` boot with zero CORS or JS errors. |
| 4 | Repo-tracked headless Chrome Demo Preview smoke check at `1280px`, `390px`, and `320px` (zero overflow, zero JS errors, `0` live `/api/` requests) wired into PR CI | **Passed** — `node scripts/smoke-demo-preview.mjs --require-browser` passed all 3 suites in `2,157 ms` with `0` `/api/` requests and zero overflow at `1280×800`, `390×844`, and `320×568`; wired into `.github/workflows/ci.yml`. |
| 5 | Clean `./gradlew clean build --no-daemon` + `node scripts/verify-hygiene.mjs` producing `mc-webview-2.3.2.jar` | **Passed** — `BUILD SUCCESSFUL in 1m 54s`; candidate JAR `build/libs/mc-webview-2.3.2.jar` SHA-256 `8b4495eea2e708885c384e5cc9c64af7784d0654cdfd66527cfe85654d5f3b97`. |

## PR CI workflow

`.github/workflows/ci.yml` (`CI`) runs on pushes to `main` and on every `pull_request` with `contents: read` permissions on `ubuntu-latest` with Temurin Java 21 and Node 22, executing `./gradlew check --no-daemon` (JUnit 5 + 12 Java integration checks + `checkWebUnitTests`), `node scripts/verify-hygiene.mjs`, and `node scripts/smoke-demo-preview.mjs --require-browser`.

- **Note:** GitHub-hosted runner execution of `.github/workflows/ci.yml` will be verified when this commit/PR is pushed to GitHub.

## Recovery and rollback

`v2.3.2` adds zero server-side storage or protocol schema changes. World data, configuration, event IDs, links, progress, pins, collections, portal pairs, consent choices, and browser-local route storage remain compatible with `v2.3.1`.

1. **Backup (stopped server):** Stop the server cleanly (`/stop`). Copy the whole world directory, `server.properties`, and `config/mcwebview.json` together, including `mcwebview-community.json`, `mcwebview-tour-progress.json`, `mcwebview-pins.json`, `mcwebview-collections.json`, and `mcwebview-portal-pairs.json`. Keep `adminToken` and webhook URLs in protected backup storage.
2. **Restore (stopped server):** Stop the server, preserve the current files in a separate folder for inspection, copy the verified backup files into place, and restart. Verify **Server Ops → Community → Community storage** reports both files `Ready` and `Writable` before re-enabling automatic Discord notifications.
3. **Rollback to v2.3.1:** Stop the server, replace `mc-webview-2.3.2.jar` with `mc-webview-2.3.1.jar`, keeping only one JAR in `mods/`, and restart. No world or config edits are required.
