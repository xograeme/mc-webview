# Release Testing — v2.3.1 (Fast verification harness & PR CI)

Validated release-testing record for **v2.3.1 · Fast verification harness & PR CI** (first build of the `v2.4.0` release arc). Consolidates duplicated integration-check boilerplate into shared `TestFixtures`, populates `src/test/java/com/mcwebview/` with a fast single-JVM JUnit 5 test suite (19 tests in ~1.0s), wires the previously omitted `checkEventNotifications` task into `tasks.named('check')` so all 12 integration checks + JUnit 5 run in one invocation, fixes Gradle 9 `processResources` property capture, and adds a cross-platform `scripts/verify-hygiene.mjs` script wired into `.github/workflows/ci.yml`.

Local candidate built on Java 21 with candidate JAR `build/libs/mc-webview-2.3.1.jar` (SHA-256 `ed0ab3264a2e5bb3d31b6d364c3591538689ed6bf89ca6dd7ac32db9f16d832b`). No production world or external Discord webhook was used.

## Build and integration

- **Passed** — `./gradlew clean build --no-daemon` (`BUILD SUCCESSFUL in 1m 50s`, 21 actionable tasks executed, including first-time JUnit 5 resolution from Maven Central). Single-invocation `check` executed `test` (19 JUnit 5 tests, 0 failures, ~1.00s total: `EventCalendarIcsTest` 3, `EventDeliveryTrackerTest` 3, `HttpRouterUnitTest` 4, `JsonFileStoreTest` 4, `PortalAndCollectionTest` 5) plus all 12 integration checks (`checkCommunityClear`, `checkCommunityRelease`, `checkCommunityStorage`, `checkEventCalendar`, `checkEventDeliveryStatus`, `checkEventDuplicate`, `checkEventRecaps`, `checkEventNotifications`, `checkHttpRouter`, `checkJsonFileStore`, `checkReleaseGateV220`, `checkReleaseGateV230`).
- **Passed** — `node scripts/verify-hygiene.mjs` (`Hygiene checks passed: 2 JS files, 1 CSS files, 80 tracked files scanned`; exit `0`); `git diff --check` clean.

## Ship-check table

| # | Requirement | Observed result |
| --- | --- | --- |
| 1 | Single-invocation verification: `./gradlew check --no-daemon` executes JUnit 5 pure-Java tests plus all 12 integration checks, including newly wired `checkEventNotifications` | **Passed** — `./gradlew clean build --no-daemon` executed `:test` (19/19 passed in `1.003s`) and all 12 integration checks including `> Task :checkEventNotifications` in one invocation (`BUILD SUCCESSFUL in 1m 50s`). |
| 2 | Gradle 9 provider-safe `processResources` capture produces zero new configuration-cache regressions | **Passed** — `processResources` now captures `final String` `modVersion`, `mcVersion`, and `loaderVersion` outside `filesMatching("fabric.mod.json")`; clean build passed with zero new configuration-cache or deprecation warnings beyond existing Fabric Loom 1.15.5 notice. |
| 3 | Shared `TestFixtures` consolidates duplicated boilerplate across all 12 integration checks without weakening assertions | **Passed** — `TestFixtures.java` (67 lines) replaced 135 net duplicated lines across all 12 integration checks (`91 insertions(+), 226 deletions(-)`); all 12 suites passed cleanly. |
| 4 | Deliberate negative verification: a JS syntax error and a dummy Discord webhook URL each fail `node scripts/verify-hygiene.mjs`, and the script passes cleanly after reverting | **Passed** — Tested in an isolated temp git repo: clean state exited `0`; deliberate `app.js` syntax error exited `1` reporting exact file/line; deliberate dummy Discord webhook URL exited `1` reporting exact file/line; live repo exited `0`. |
| 5 | Clean build produces `build/libs/mc-webview-2.3.1.jar` | **Passed** — `build/libs/mc-webview-2.3.1.jar` built cleanly with SHA-256 `ed0ab3264a2e5bb3d31b6d364c3591538689ed6bf89ca6dd7ac32db9f16d832b`. |

## PR CI workflow

The new `.github/workflows/ci.yml` (`CI`) runs on pushes to `main` and on every `pull_request` with `contents: read` permissions. Its `verify` job on `ubuntu-latest` checks out the repository, sets up Temurin Java 21 (with Gradle cache) and Node 22, marks `gradlew` executable, runs `./gradlew check --no-daemon`, and runs `node scripts/verify-hygiene.mjs`.

- **Note:** GitHub-hosted runner execution of `.github/workflows/ci.yml` will be verified when this commit/PR is pushed to GitHub.

## Recovery and rollback

`v2.3.1` adds zero server-side storage, protocol, or runtime UI behavior changes. World data, configuration, event IDs, links, progress, pins, collections, portal pairs, consent choices, and browser-local route storage are unchanged.

1. **Backup (stopped server):** Stop the server cleanly (`/stop`). Copy the whole world directory, `server.properties`, and `config/mcwebview.json` together, including `mcwebview-community.json`, `mcwebview-tour-progress.json`, `mcwebview-pins.json`, `mcwebview-collections.json`, and `mcwebview-portal-pairs.json`. Keep `adminToken` and webhook URLs in protected backup storage.
2. **Restore (stopped server):** Stop the server, preserve the current files in a separate folder for inspection, copy the verified backup files into place, and restart. Verify **Server Ops → Community → Community storage** reports both files `Ready` and `Writable` before re-enabling automatic Discord notifications.
3. **Rollback to v2.3.0:** Stop the server, replace `mc-webview-2.3.1.jar` with `mc-webview-2.3.0.jar`, keeping only one JAR in `mods/`, and restart. No world or config edits are required.
