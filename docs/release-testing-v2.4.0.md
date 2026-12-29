# v2.4.0 release checks

This candidate builds on [v2.3.4](release-testing-v2.3.4.md). The [route pack guide](reference.md#sharing-a-route-pack) explains the browser controls. The [embed guide](reference.md#embedding-a-map) includes a wiki example.

## Upgrade and recovery

The test started with the [published v2.3.0 JAR](https://github.com/xograeme/mc-webview/releases/tag/v2.3.0) on an isolated Fabric 1.21.11 server. Its SHA-256 matched GitHub's digest. After editing a pin through the old server, enabling Community and pausing rendering, the test stopped the server, backed up the world and started v2.4.0 against the same data and configuration.

| Check | Observed result |
| --- | --- |
| World and settings | All 12 pins and four portal pairs matched the original API responses. The pin, pair, Community and render pause files were byte-for-byte unchanged on upgrade. |
| Planner | The preferred route between two Overworld points 2,000 blocks apart used two confirmed portal pairs, including an offset pair. The planner estimated 135 blocks of walking. It added four portal stops only after confirmation and blocked a change that would exceed 20 stops. |
| Share and import | In Chrome, the first browser saved three named routes. The downloaded JSON and copied link contained identical names and ordered stops. A fresh browser previewed the pack with an empty library, imported it and reopened all six stops of the hub journey in order. Both portal hops and the 135-block estimate survived. |
| Conflicts | After deleting one pin, a third browser reported one missing stop and one name collision. Preview kept the draft and library unchanged. **Skip duplicates** retained the original and **Keep both** renamed the incoming route. |
| Map display | Daylight at 800×450 and High contrast at 360×300 both supported pan, zoom and pin inspection in a frame. The full-map link kept the selected pin. No edit controls, admin requests or overflow appeared. Map and Server Ops keyboard commands worked at 1280, 390 and 320 pixels. |
| Pause and restart | The server reported a manual pause, zero queued chunks and unchanged region and rendered-chunk counts throughout planning and sharing. A v2.4.0 restart kept the pin deletion, four pairs and pause. |
| Rollback rehearsal | v2.3.0 started with the stopped-server backup. All 12 original pins, including the deleted one, and all four portal pairs matched the original responses. Rendering stayed paused. |

The local candidate JAR SHA-256 was `98ff38f90ca1e537e8e3947cc572a3373a077e08b5eb59f021098a5f161ef968`. The test used a synthetic world, disposable browser profiles and emulated mobile viewports. Clipboard writes were captured in the exporting browser. No production world, physical phones, third-party wiki or external Discord delivery was involved.

## Verification time

The local build (`gradlew.bat build --offline --no-daemon --rerun-tasks`) passed in 1m 35s. The [v2.3.0 report](release-testing-v2.3.0.md) recorded 1m 32s for a clean build. The following comparison uses fresh Gradle processes with warm dependency caches on the same Windows machine, Java 25 targeting Java 21, and Node 26. It measures a single sequential run per version. Wall times include process startup.

| Wall time | v2.3.0 | v2.4.0 |
| --- | ---: | ---: |
| Gradle checks | 91.44 s | 92.58 s |
| Full suite, including hygiene and Chrome where available | 91.50 s | 99.62 s |

The full candidate run took 8.12 s longer. The Node tests took 103 ms inside Gradle and the Chrome script reported 6.53 s.

Both runs used `--offline --no-daemon --rerun-tasks`. The old tag needs `check checkEventNotifications` to run all 12 Java integration checks. The candidate runs all 12 under `check`, including notification delivery to a local webhook. It also ran 21 JUnit tests and 21 Node tests. The candidate's full time includes `node scripts/verify-hygiene.mjs` and `node scripts/smoke-demo-preview.mjs --require-browser`. All seven Chrome scenarios passed with zero live API requests. Gradle still reports deprecations.

These checks ran locally. The hosted [CI workflow](../.github/workflows/ci.yml) runs on Java 21 and Node 22 when a pull request opens or main changes.

## Initial map transfer

Chrome loaded the same pin on a fresh 1280×800 map with caching disabled, rendering paused and Holiday Mode off. The table compares local Windows builds from the v2.3.0 tag and this candidate. Transfer counts come from `PerformanceResourceTiming.transferSize`, including Chrome's header estimate. The first three rows exclude HTML, API responses, tiles and assets loaded only by Server Ops or Holiday Mode.

| Bytes | v2.3.0 | v2.4.0 | Change |
| --- | ---: | ---: | ---: |
| Initial CSS transfer | 162,992 | 99,764 | −38.8% |
| Initial JavaScript transfer | 361,107 | 417,512 | +15.6% |
| **Initial CSS and JS transfer** | **524,099** | **517,276** | **−1.3%** |
| All web resources, uncompressed in the JAR | 937,478 | 997,764 | +6.4% |

The map loaded two stylesheets and three scripts. Smaller CSS offset the extra JavaScript. The raw CSS body fell from 162,692 to 99,164 bytes. Server Ops and Holiday styles were absent from the initial load.

Line endings affect the comparison. During the upgrade rehearsal the GitHub-built v2.3.0 JAR transferred 508,191 bytes for CSS and JS, compared with 517,276 from the local Windows candidate. With both sets of CSS and JS normalized to LF and headers excluded, their bodies totalled 507,591 and 502,323 bytes respectively, a 1.0% reduction.

## Operator rollback

1. Before upgrading, stop the server and back up the entire world, `server.properties`, `config/mcwebview.json` and the current mod JAR together. Protect the configuration backup. Export saved route packs separately from each browser that needs them.
2. To roll back, stop the server, preserve the newer world separately and restore the matching world and configuration backup. Keep only the previous MC WebView JAR in `mods/`. Restoring a backup discards changes since that backup.
3. Restart and verify pins, confirmed portal pairs, Community settings and render pause before resuming play. Refresh open tabs. When returning to v2.3.0, remove wiki embeds first and keep exported packs for a version that supports importing them.
