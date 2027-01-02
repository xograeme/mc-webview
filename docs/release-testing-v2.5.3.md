# v2.5.3 release validation

## Local regression checks

- Java 25 and Node 22 passed `gradlew.bat build --offline --no-daemon` on the final candidate in 1m 40s with 121 JUnit tests, 12 integration suites, and 79 web tests. Java 21 also passed `check` on the candidate immediately before the dense-pin compositor was added.
- Headless Chrome passed 13 Demo Preview scenarios with zero live API requests. The new scenario rejected invalid overlay JSON, accepted a polygon and decoded a 2× PNG.
- Hygiene and whitespace checks passed. The Git index still contains only the previous scheduler checkpoint.

## Renderer and map changes

A shared renderer composes canvas layers, owns the frame scheduler and merges tile retry and marker deadlines. The application still provides individual map painters. Relative labels redraw at their next display boundary. Death markers wake the renderer when they expire. Live and Demo Preview use a shared map tile cache capped at 160 entries.

Local polygon, claim and border outlines accept validated JSON. The route panel measures elevation changes at known stop heights and converts Nether walking legs at eight Overworld blocks per Nether block. Poster export paints a fresh canvas using loaded terrain tiles and current-dimension route lines. Pin labels, player markers, notes and imported overlays are left out of the exported image.

## Isolated Fabric rehearsal

- A 16×16-region map with stationary players and snow off requested zero animation frames over five settled seconds. The status timestamp continued updating. Pin creation and wheel zoom woke the map. A blocked Biome Map request retried at its deadline, and switching reduced motion on settled the snow layer.
- An isolated near-expiry death marker disappeared on schedule without interaction, then the renderer went idle again.
- The route fixture contained 500 pins, ten stops and a confirmed cross-dimension portal pair. The live browser decoded both 2× and 4× posters at desktop and mobile widths. The PNGs had no text or EXIF chunks. Exports use a separate painter that never draws player markers or pin labels. The shared tile cache held at most 160 entries during 301 scripted map pans.

### Frame times

The same fixture ran in headless Chrome with four scripted drags at each width. Values are animation-frame intervals in milliseconds.

| Viewport | v2.5.2 p50 / p95 | v2.5.3 p50 / p95 |
| --- | ---: | ---: |
| 1280 px | 33.4 / 50.1 | 16.8 / 33.4 |
| 390 px | 16.7 / 33.3 | 16.8 / 33.4 |

The roadmap reference is 27.5 ms p50 and 51.1 ms p95 from v2.3.0. The desktop rehearsal came in below both values on two consecutive runs after the dense-pin compositor was added. Frame times reflect this local headless configuration.

The local candidate JAR has SHA-256 `af52b1752779ce385571e35ae0212b2bb3e83c189adeda5bf379f548799f03f0`.

## Rollback

Stop Fabric, preserve the save and configuration, and restore the v2.5.2 JAR. Reload browser assets after restarting and check the terrain layers and route planner. Custom outlines only live in the browser session. World tile and metadata formats are unchanged.
