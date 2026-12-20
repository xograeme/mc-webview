# Atlas & Exploration v2.0.0 release validation

## Test environment

The release checks use a disposable, loopback-only Minecraft Java 1.21.11 world with Fabric Loader 0.19.5, Fabric API 0.141.4, and Temurin Java 25. The mod targets Java 21. The fixture uses a 512 MiB initial heap, a 1.5 GiB maximum heap, and four JVM-visible processors. The v1.9.0 baseline JAR was built from the tagged source. Offline authentication applies only to the local test server.

Candidate SHA-256 `76818c9934b760d202470739efb75f4d19fd52de5235727f77acae842d0fed4d`.

## Results

| Check | Result |
| --- | --- |
| Build and syntax | Offline Gradle build passed. `node --check` passed for `app.js` and `admin.js`. The candidate contains Java 21 class files. |
| Direct upgrade from v1.9.0 | Booted the tagged v1.9.0 JAR, then booted v2.0.0 with the same world. Both legacy pins appeared, the pin file was byte-for-byte unchanged, and absent collection and portal-pair files appeared as empty lists. |
| Pin storage safeguards | Oversized and malformed pin files survived rejected HTTP and console edits byte for byte. An existing 8 MiB file loaded, a change that would exceed the cap was rejected, and a smaller save persisted across restart. An induced disk replacement failure returned HTTP `503`, preserved the in-memory pin, and removed the temporary file. |
| Atlas journey with a connected player | Edge found the custom-dimension landmark in a 120-pin atlas, used a collection filter, saved a pin, planned a confirmed Overworld–Nether route, opened Coverage, and copied a shared view. A loopback player remained connected during the journey. The map then reported the player's moves into the test datapack dimension and the Nether, followed by disconnect. |
| Read-only coverage | With terrain paused, Overworld and empty custom-dimension requests left the chunk load and generation counters unchanged. The atlas journey ended with rendering still paused and an empty render queue. A malformed percent escape returned HTTP `400`. |
| Share and responsive layout | A fresh Chrome session restored the copied route and collection. At 390 and 320 CSS pixels the map had no horizontal overflow or clipped map controls in the tested views. Server Ops navigation fit at 660, 390, and 320 CSS pixels. |
| Legacy links and missing data | Edge opened a legacy Nether coordinate and collection link. Fresh Chrome and mobile emulation restored camera, layers, collection, and route while preserving the browser's saved draft. After collection deletion, the same link kept its camera and showed a fallback. Unavailable route stops stayed unavailable, and chunk counters stayed unchanged throughout the read-only test. |
| Demo Preview and keyboard behavior | The cross-portal demo tour opened and its copied link omitted `tour=1`. The pin editor made the background inert while open. Escape closed the active pin editor, search, Coverage, and Route panels in the tested sequence. Server Ops player table headers exposed column scope. |
| Rollback and atlas restore | Booted v1.9.0 with the legacy pin backup and confirmed the newer atlas sidecar files stayed unchanged. Restored v2.0.0 with 121 pins, a collection, and a portal pair. `/pin add`, `/pin area`, and `/pin list` worked after restore. |

Mobile checks used desktop browser emulation. Production modpacks, online-mode login, physical touch devices, and a server running on Java 21 were outside this run.

## Measurements

The server samples came from the upgraded two-pin world after an eight-second settle period with terrain rendering paused. The browser samples came from headless Edge at 1280 × 800 on the 120-pin fixture with four cached terrain regions and a connected test player. Each browser sample is the interval between consecutive `requestAnimationFrame` callbacks. These short runs characterize this fixture and viewport. Sustained multiplayer load and GPU-accelerated rendering require separate measurements.

| Check | Samples | Median | Peak or 95th percentile |
| --- | ---: | ---: | ---: |
| Server tick time | 5 | 0.4 ms | 1.2 ms peak |
| Used JVM heap | 5 | 226 MiB | |
| Browser frame interval at 1× zoom | 30 | 25.0 ms | 33.4 ms p95 |
| Browser frame interval at 0.015× zoom | 30 | 25.0 ms | 33.4 ms p95 |

## Upgrade, backup, and rollback

1. Stop the server. Keep a copy of the installed JAR, the server configuration, and the complete world. For a separate atlas backup, copy `mcwebview-pins.json`, `mcwebview-collections.json`, and `mcwebview-portal-pairs.json` from the world directory if present. Record any files that were absent so the backup can be restored as a set. Keep `mcwebview-tiles/` if you want to preserve existing rendered coverage.
2. Replace the old mod JAR with `mc-webview-2.0.0.jar` and start the server. Open the map and check saved pins, coordinate links, collections, and portal pairs before resuming terrain rendering. An upgrade from v1.9.0 starts with empty collections and portal pairs when those files are absent.
3. If the server log reports that pin storage could not load, keep a copy of the affected file. Restore a known-good copy while the server is stopped, then restart. A file larger than 8 MiB or one that fails to load causes pin edits to be rejected for that server run. To recover an oversized atlas, use a backup or make a separate, valid copy under the limit before replacing the original.
4. To roll back, stop the server and restore the old JAR, configuration, and matching world backup. Keep a separate copy of the v2.0.0 atlas if you intend to return to it. To restore just the atlas on v2.0.0, stop the server and restore all three atlas files from the same backup, then restart. Routes and some map preferences are stored in the browser. Save a shareable atlas link if you need to retain a route across browsers.
