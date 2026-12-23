# Release Testing — v2.2.4 (Share the exact destination)

Validated release record for **v2.2.4 · Share the exact destination**. Extends the existing atlas link (`?atlas=1`) to restore a selected public pin (`&pin=...`) or coverage area (`&area=...`) while preserving dimension, camera, layers, collections, and route. Validates referenced IDs against current visibility, provides clean fallback notices when targets disappear or are filtered out, and never replaces a saved browser route draft.

Local candidate built on Java 21 and verified via Gradle integration checks plus a live isolated Minecraft 1.21.11 Fabric server + Chrome run (candidate JAR SHA-256 `11225deb9a839b48c2846c4eb9248bd8e5b14c1f5f5711423c901f85db16f4a3`). No production world or external Discord webhook was used.

## Build and integration

- **Passed** — `./gradlew clean build checkEventNotifications --offline --no-daemon` (`BUILD SUCCESSFUL in 1m 30s`; all 11 Java integration suites passed: `checkCommunityClear`, `checkCommunityRelease`, `checkCommunityStorage`, `checkEventCalendar`, `checkEventDeliveryStatus`, `checkEventDuplicate`, `checkEventRecaps`, `checkHttpRouter`, `checkJsonFileStore`, `checkReleaseGateV220`, `checkEventNotifications`; standard Gradle 9/Loom deprecation notice only).
- **Passed** — `node --check src/main/resources/assets/mcwebview/web/app.js` and `admin.js`; CSS checks confirmed `0` `transition: all` and `0` `outline: none`; `git diff --check` clean.

## Ship check

| Check | Observed result |
| --- | --- |
| 1. Exact-destination atlas links for public pin (`?atlas=1&pin=...`) and coverage area (`?atlas=1&area=...`), preserving dimension, camera, layers, collections, and route | **Passed** — Opening `?atlas=1&...&pin=pin-market` restored `#pinCard` (`Harbor Market`) alongside the collection filter, layers, and 2-stop shared route; opening `?atlas=1&...&area=pin-area` opened Exploration coverage with `North District` selected. Both `#pinCardCopyLinkBtn` and `#coverageCopyLink` emitted valid `atlas=1` destination links. |
| 2. Backward compatibility for old coordinate hash links, old v2.1/v2.2 atlas links, and event links (`?event=...`) alongside new links on desktop and mobile | **Passed** — Legacy `/#minecraft:the_nether/32/-48/1.5`, legacy `/?event=<id>` (`Market Opening`), and legacy `/?atlas=1&layers=...&collection=...&route=...` links all opened cleanly alongside the new `pin` and `area` links. |
| 3. Deleted/missing target pins or areas and collection/layer visibility filtering: verify graceful fallback notices without exposing hidden data | **Passed** — Pin outside active collection (`pin-other`) stayed hidden with collection fallback notice; deleting `pin-market` and reopening its link showed `"Shared place is no longer available."` while keeping `#pinCard` hidden; private draft event ID exposed zero private draft title or text. |
| 4. Dimension changes and malformed pin/area/atlas/hash parameters: map opens cleanly with zero JS errors and never replaces a saved browser route draft | **Passed** — Switching to The Nether after restoring an Overworld pin stayed in The Nether without re-forcing back; malformed `pin=<script>...`, `area=../secret`, and `#bad:dim/NaN/NaN/oops` rendered safe text notices with zero JS errors; existing `mcwebview_route_v1_live` draft and `mcwebview_route_library_v1_live` (`My Saved Draft`) remained untouched. |
| 5. Offline Demo Preview (`/?demo=1`) exact-destination links with 0 live `/api/` requests, plus 1280px, 390px, and 320px zero horizontal overflow and zero JS errors | **Passed** — `/?demo=1&atlas=1&...&pin=demo-spawn-town` restored `Spawn Plaza` with `0` live `/api/` calls; `1280px`, `390px`, and `320px` viewports had zero horizontal overflow and zero JS errors across coverage panel and fallback notice views. |
| 6. Clean Gradle build + all 11 Java integration suites | **Passed** — `BUILD SUCCESSFUL in 1m 30s`; candidate JAR `build/libs/mc-webview-2.2.4.jar` SHA-256 `11225deb9a839b48c2846c4eb9248bd8e5b14c1f5f5711423c901f85db16f4a3`. |

## Recovery and rollback

v2.2.4 adds no server-side storage migration. Destination sharing extends browser URL query handling (`pin` and `area` under `atlas=1`) without altering saved browser routes or server files. To roll back, stop the server, replace `mc-webview-2.2.4.jar` with `mc-webview-2.2.3.jar` (keeping only one JAR in `mods/`), and restart.

These checks cover the local candidate on an isolated loopback server and emulated mobile viewports. Verification of the downloaded GitHub Actions release JAR remains separate.
