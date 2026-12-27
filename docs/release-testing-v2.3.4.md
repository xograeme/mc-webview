# v2.3.4 · Map themes, embeds and shared controls

This release builds on v2.3.3 (`9062bf1`). The [server reference](reference.md#embedding-a-map) includes a wiki example and keyboard controls.

## Verification

| Check | Observed result |
| --- | --- |
| `gradlew.bat build --offline --no-daemon` | Passed in 1m 23s. Gradle ran 21 JUnit tests, 12 Java integration checks including loopback notification delivery, and 20 Node tests. |
| `node scripts/verify-hygiene.mjs` | Passed for four browser scripts and four stylesheets. The router integration check verified allowed asset paths, HEAD requests, ETags, 304 responses and rejection of unknown paths. |
| `node scripts/smoke-demo-preview.mjs --require-browser` | Six headless Chrome scenarios passed with zero API requests. The map loaded base and map CSS. Server Ops loaded base and admin CSS. Holiday CSS stayed unloaded until requested. |
| Keyboard and visual review | Ctrl+K, text filtering, arrow selection, Enter and Escape passed on both pages at 1280, 390 and 320 pixels. Dark, Daylight and High contrast were exercised on each. Edge screenshots were inspected for contrast, wrapping and compact layouts. |
| Embedded map | Same-origin 800×450 and 360×300 frames passed in Demo Preview and on isolated Fabric. Pan, zoom and pin selection worked without horizontal overflow. The full-map link retained the pin and removed embed mode. The embed exposed no admin link or visible edit controls. |
| Live server | On isolated Minecraft 1.21.11 with Fabric and Java 25, the admin Community API returned 401 without credentials. Authenticated Holiday Mode changes loaded the stylesheet once and retained the saved snow preference. The public map made no admin requests. |
| Journey regression | The four-pair hub scenario passed with rendering paused, zero queued chunks and unchanged tile counts. Three-route import in a second browser preserved the draft and handled a deleted stop and a name collision under both conflict policies. |

The final local build with `--rerun-tasks` passed in 1m 42s and reproduced the candidate JAR with SHA-256 `c7434cf0e4911f66f8de6d155f98b066895f7ab9a91a51de8348164777493137`. All six Chrome scenarios passed again. Script syntax, repository hygiene and staged whitespace checks passed.

## Initial map resources

Uncompressed asset bytes from the published v2.3.3 JAR and local v2.3.4 JAR, with line endings normalized to LF. The table excludes HTML, tiles and optional Holiday styling. These are resource sizes before HTTP compression.

| Resource | v2.3.3 | v2.3.4 |
| --- | ---: | ---: |
| CSS | 159,594 | 95,067 |
| JavaScript | 396,216 | 407,256 |
| Total | 555,810 | 502,323 |

## Limits and rollback

Mobile dimensions were emulated. A third-party wiki, physical phones, production worlds and external Discord delivery were outside these checks. Existing Gradle deprecation warnings remain.

To roll back, stop the server, back up the world and configuration, replace the mod JAR with v2.3.3, restart and refresh open browser tabs. Remove wiki embeds before rolling back because the older map ignores embed mode. No world data migration is required.
