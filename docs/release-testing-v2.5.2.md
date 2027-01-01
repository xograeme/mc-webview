# v2.5.2 local validation

Candidate built from v2.5.1 at `06ee395`. The local JAR is `build/libs/mc-webview-2.5.2.jar` with SHA-256 `f970881619f2dc89f75938e554557b8bd0d1a3873de8a9056b193c3d6b5ef1a0`.

## Terrain overview benchmark

Tested the published v2.5.1 JAR and local v2.5.2 candidate in isolated Fabric 1.21.11 on the same 16 × 16 region fixture spanning negative and positive coordinates. Cold Chrome loads started at zoom `0.015` with browser caching disabled. Body sizes exclude HTTP overhead.

| Initial terrain tiles | v2.5.1 | v2.5.2 |
| --- | ---: | ---: |
| Requests | 256 | 4 |
| Encoded body bytes | 582,673 | 113,085 |

The 16 × 16 regions span four scale-16 tiles because the fixture crosses the coordinate origin. Requests fell by 98.4% and encoded body bytes by 80.6%. The map uses scale 4 at or below 128 screen pixels per base region and scale 16 at or below 32. These transfer counts depend on image contents, viewport and overlap with the overview grid.

## Biome Map on paused Fabric

The browser selected Biome Map and received four overview PNGs. Direct requests returned 128 × 128 biome PNGs at all three scales. Invalid scale 2 returned 400. The render queue and loaded-chunk counts stayed at zero, and the SHA-256 of the checked metadata file stayed unchanged. Browser checks included 1280, 390 and 320 px widths.

## Regression coverage and limits

- `gradlew.bat assemble check --offline --no-daemon` passed on Java 25 and Node 22 in 1m 45s, with 121 JUnit tests, 12 integration suites and 37 web tests. Hygiene and candidate diff checks passed.
- Java tests verify negative coordinates, persisted metadata, blank biome cells, both overview scales and cache invalidation after refresh and reset.
- Node 22 and Chrome passed all 11 Demo Preview smoke scenarios. The Biome Map scenario tests shared links and switching between elevation and biome views. No live API requests occurred.
- Derived tiles are generated on first request and cached in memory. Region flush invalidates the affected cached groups. This version does not persist or precompute the overview pyramid. Cold generation can briefly return 503 so tile work cannot occupy all HTTP workers.
- The optional underground slice is outside this milestone's implementation.

## Rollback

Stop Fabric and preserve the world and configuration. Restore the v2.5.1 JAR, reload browser assets, and check terrain and elevation tiles. The region PNG and metadata formats remain compatible.
