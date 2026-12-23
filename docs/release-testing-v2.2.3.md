# Release Testing — v2.2.3 (Suggest a portal crossing)

Validated release record for **v2.2.3 · Suggest a portal crossing**. Adds explicit portal-crossing suggestions on open Overworld–Nether route legs: compare confirmed portal pairs ranked by combined horizontal walking distance, with both legs, dimension change, known coverage gaps, an estimate disclaimer, a 20-stop limit warning, and stops inserted only when the player chooses a pair.

Local candidate built on Java 21 and verified via Gradle integration checks plus a live isolated Minecraft 1.21.11 Fabric server + Chrome run (candidate JAR SHA-256 `a3e8b470889829e6dc846ca78e9073eda884dee72a88a0e1c9681f917bee0012`). No production world or external Discord webhook was used.

## Build and integration

- **Passed** — `./gradlew clean build checkEventNotifications --offline --no-daemon` (`BUILD SUCCESSFUL in 1m 30s`; all 11 Java integration suites passed: `checkCommunityClear`, `checkCommunityRelease`, `checkCommunityStorage`, `checkEventCalendar`, `checkEventDeliveryStatus`, `checkEventDuplicate`, `checkEventRecaps`, `checkHttpRouter`, `checkJsonFileStore`, `checkReleaseGateV220`, `checkEventNotifications`; standard Gradle 9/Loom deprecation notice only).
- **Passed** — `node --check src/main/resources/assets/mcwebview/web/app.js` and `admin.js`; CSS checks confirmed `0` `transition: all` and `0` `outline: none`; `git diff --check` clean.

## Ship check

| Check | Observed result |
| --- | --- |
| Compare two confirmed portal pairs on an open Overworld–Nether leg, one offset from the 1:8 estimate | **Passed** — Offset pair (`110 blocks total`: `80` + `30`) ranked ahead of 1:8 standard pair (`340 blocks total`: `160` + `180`); chooser displayed both walking legs, dimension change (`Overworld → The Nether`), coverage gap status, and `"Straight-line estimates only — cannot establish passable terrain."`; route remained 2 stops until explicit **Choose pair**. |
| Remove an endpoint pin while the chooser is open | **Passed** — Live `DELETE /api/pins?id=ne-off` while the chooser was open automatically dropped the invalidated offset pair on the next status update with zero JS errors; selecting the remaining standard pair cleanly inserted both stops (`4` stops, `340 blocks · 1 portal hop`). |
| Unresolvable legs | **Passed** — Missing-stop leg (`missing-404`), End leg (`minecraft:the_end`), and custom-dimension leg (`custom:skylands`) rendered `0` portal crossing toggles and remained unresolved. |
| 20-stop limit enforcement | **Passed** — On a 19-stop route ending with an open Overworld–Nether leg, the chooser displayed the 20-stop limit warning, disabled **Choose pair**, and preserved all 19 stops without truncation. |
| Read-only crossing planning | **Passed** — After pausing terrain rendering (`POST /api/admin/render` `action: "stop"`), opening the chooser, comparing pairs, and inserting a crossing left `queuedChunks === 0` and rendered tile counts unchanged. |
| Offline Demo Preview and responsive widths | **Passed** — `/?demo=1` compared both Demo Preview confirmed portal pairs (including offset `demo-east-link`) with `0` live `/api/` requests; `1280px`, `390px`, and `320px` viewports had zero horizontal overflow and zero JS errors. |
| Clean Gradle build + integration suites | **Passed** — `BUILD SUCCESSFUL in 1m 30s`; candidate JAR `build/libs/mc-webview-2.2.3.jar` SHA-256 `a3e8b470889829e6dc846ca78e9073eda884dee72a88a0e1c9681f917bee0012`. |

## Recovery and rollback

v2.2.3 adds no server-side storage migration. Portal crossing suggestions read existing confirmed portal pairs and insert chosen portal-pair stops into the existing browser route draft data (`mcwebview_route_v1_live` and `mcwebview_route_v1_demo`, plus shared `?route=` links). To roll back, stop the server, replace `mc-webview-2.2.3.jar` with `mc-webview-2.2.2.jar` (keeping only one JAR in `mods/`), and restart.

These checks cover the local candidate on an isolated loopback server and emulated mobile viewports. Verification of the downloaded GitHub Actions release JAR remains separate.
