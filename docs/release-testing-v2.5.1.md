# v2.5.1 local validation

The local Java 25 build produced `mc-webview-2.5.1.jar` with SHA-256 `7daecef2ce517af2b5c9978418649de4d3afe6db42378dde0d67176978a67ecd`.

- `gradlew.bat build --offline --no-daemon` passed in 2m 5s with 119 JUnit tests, 12 integration suites and 37 web tests.
- Six new tests cover synthetic terrain and elevation PNGs, negative coordinates, metadata reload, eviction on the 49th region, unsupported atomic moves and invalid region coordinates. The move fixture also checks that a general I/O failure leaves the previous file intact.
- Node 22 and Chrome passed 10 Demo Preview scenarios with zero live API requests, including invalid input, a negative region and a paused refresh.

## Fabric 1.21.11

An isolated copy of a v2.5.0 world started paused. Unauthenticated, fractional and paused requests returned 401, 400 and 409 respectively. A radius render centered at block (−8, −8) seeded four Overworld regions. The live admin form fit at 1280, 390 and 320 px. Keyboard submission refreshed region (0, 0).

During refresh, 120 sequential loopback requests to `/api/status` spaced about 90 ms apart measured 3.5 ms at the 95th percentile and 7.8 ms maximum. Only `r.0.0.png`, `e.0.0.png` and `m.0.0.dat` changed modification times. All nine neighboring file timestamps stayed unchanged. These measurements reflect one local world and a single polling client.

After Stop Queue and a clean restart, refresh returned 409 and file timestamps stayed unchanged through a five-second flush interval. Full reset returned 202. The rehearsal stopped the queue after acceptance and did not time a full dimension rebuild.

## Rollback

Stop Fabric and preserve the current save and configuration. Restore the v2.5.0 JAR and the corresponding pre-upgrade backup. Reload browser assets and check the pause state, terrain, elevation and inspection data. The tile names and metadata magic remain unchanged.
