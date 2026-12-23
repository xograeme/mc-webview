# v2.2.1 Find places, collections and events together validation

Validated release record for **v2.2.1 · Find places, collections and events together**. The feature extends **Find places** (`#atlasSearchPanel`) to search visible collections and published events alongside places, groups results by kind and dimension, opens the existing pin card, collection view, or event card, and labels cancelled events clearly. Only public visitor-visible fields are searched; future sequential hunt clues and private drafts never match.

Local candidate built on Java 21; tested via Gradle integration checks and a live isolated Minecraft 1.21.11 Fabric server + Chrome run (candidate JAR SHA-256 `89e763600f580e716b9c42da2e4b5c65d7baa722d6f2f857d24d72c35fbc20a9`). No production world or external Discord webhook was used.

## Build and integration

- `./gradlew clean build checkEventNotifications --offline --no-daemon` passed (`BUILD SUCCESSFUL in 1m 30s`, all 11 integration suites passed). Gradle reported deprecations for Gradle 10.
- `node --check src/main/resources/assets/mcwebview/web/app.js` and `admin.js` passed. CSS checks report zero `transition: all` and zero `outline: none`.

## Ship check

| Check | Observed result |
| --- | --- |
| Same-name grouping | Seeded a place, a collection, and a sequential scavenger hunt all named `Solstice` plus a cancelled walk; **Find places** grouped results under `Places` (`Overworld`), `Collections` (`Overworld`), and `Events` (`Scavenger hunts` + `Overworld`). |
| Open every result by keyboard and touch | `Enter` on the search input opened the place pin card (`#pinCard`); `ArrowDown` navigation focused and opened the collection view (`#collectionPanel`, showing `Solstice`); activating the hunt opened `#communityPanel` highlighted on the hunt card. Touch targets meet `>= 40px` with `touch-action: manipulation`. |
| Disable Community while results are open | Disabling Community via `/api/admin/community` while `#atlasSearchPanel` remained open removed all event results immediately on refresh while leaving the place and collection results visible and usable. |
| Future clue or private draft search | Searching for the stage-2 future sequential clue (`HIDDEN_FUTURE_CLUE_XYZ`) and private draft title (`Secret Draft`) returned `0` results; searching the public stage-1 clue (`PUBLIC_FIRST_CLUE_ABC`) matched the hunt. |
| Cancelled events labeled clearly | `Solstice Cancelled Walk` rendered a prominent `.status-cancelled` `Cancelled` badge and opened the event card in its cancelled state. |
| Demo Preview offline | Searching `Spawn` in `/?demo=1` rendered grouped results across kinds offline with `0` `/api/community` and `0` `/api/collections` network requests and zero JS errors. |
| Responsive widths | Verified `1280px`, `390px`, and `320px` viewports in Chrome with zero horizontal overflow (`scrollWidth <= innerWidth`) and zero console/page exceptions. |

## Recovery and rollback

v2.2.1 adds no storage migration and never runs automatic cleanup. Stop the server before replacing JARs and keep a stopped-server backup of the world and `config/mcwebview.json`. To roll back, stop the server, replace `mc-webview-2.2.1.jar` with `mc-webview-2.2.0.jar` (keeping only one JAR in `mods/`), and restart.

These checks cover the local candidate on an isolated loopback server and emulated mobile viewports. Verification of the downloaded GitHub Actions release JAR remains separate.
