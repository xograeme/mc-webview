# v2.2.2 Save named routes in this browser validation

Validated release record for **v2.2.2 · Save named routes in this browser**. Turns the existing single route draft into a browser-local named route library (up to 24 routes per mode) with inline rename, duplicate, and delete, recoverable current draft, separate Demo Preview vs live storage, **Save a copy** on shared links, and clear warnings when browser storage is unavailable or stops are deleted.

Local candidate built on Java 21; tested via Gradle integration checks and a live isolated Minecraft 1.21.11 Fabric server + Chrome run (candidate JAR SHA-256 `aeb15a26c8d3690d092c3dca302e7cfdb4de39e88da292a5dce9e961360fc56d`). No production world or external Discord webhook was used.

## Build and integration

- `./gradlew clean build checkEventNotifications --offline --no-daemon` passed (`BUILD SUCCESSFUL in 1m 30s`, all 11 integration suites passed); final `remapJar` after CSS class alignment passed in `8s`. Gradle reported deprecations for Gradle 10.
- `node --check src/main/resources/assets/mcwebview/web/app.js` and `admin.js` passed. CSS checks report zero `transition: all` and zero `outline: none`.

## Ship check

| Check | Observed result |
| --- | --- |
| Existing v2.1.0 draft upgrade & recovery | Pre-populated `mcwebview_route_v1_live` (`pin-a`, `pin-b`) loaded cleanly into the Route Planner on startup and saved as `Morning Loop`. |
| Save two alternatives & reorder one | Duplicated `Morning Loop`, renamed the copy inline to `Reverse Loop`, opened it, and reordered its stops (`pin-b`, `pin-a`); `Morning Loop` kept (`pin-a`, `pin-b`). |
| Reopen browser & follow a shared link | Navigated to `/?atlas=1&route=pin-c&route=pin-a`; shared route opened in temporary tab mode while both `Morning Loop` and `Reverse Loop` stayed untouched in `mcwebview_route_library_v1_live`. |
| Save a copy from shared route | Clicking **Save a copy** added a 3rd named route in the browser library, exited shared mode, cleaned `?route=` params, and left existing saved routes unchanged; Delete cleanly removed the copy. |
| Unavailable browser storage | Overriding `window.localStorage` to throw `SecurityError` surfaced `#routeStorageWarning` (`"Browser storage is unavailable. Your route stays usable in this tab until you close it."`) while keeping route display and **Save a copy** usable in memory with zero uncaught exceptions. |
| Deleted stops | Opening `/?atlas=1&route=pin-a&route=deleted-pin-404&route=pin-b` surfaced `#routeMissingWarning` (`1 stop ... deleted`) while keeping the route usable in memory. |
| Demo Preview vs live isolation | `/?demo=1` displayed the Demo Preview scope notice (`mcwebview_route_library_v1_demo`) with `0` routes, isolated from live saved routes. |
| Responsive widths | Verified `1280px`, `390px`, and `320px` viewports in Chrome with zero horizontal overflow (`scrollWidth <= innerWidth`) and zero console/page exceptions. |

## Recovery and rollback

v2.2.2 stores named routes strictly in browser `localStorage` (`mcwebview_route_library_v1_live` and `mcwebview_route_library_v1_demo`) alongside the existing v2.1.0 draft keys (`mcwebview_route_v1_live` and `mcwebview_route_v1_demo`) and adds no server-side storage migration. To roll back, stop the server, replace `mc-webview-2.2.2.jar` with `mc-webview-2.2.1.jar` (keeping only one JAR in `mods/`), and restart.

These checks cover the local candidate on an isolated loopback server and emulated mobile viewports. Verification of the downloaded GitHub Actions release JAR remains separate.
