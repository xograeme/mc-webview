# Server Ops v1.9.0 release testing

## Live server

Tested Minecraft Java 1.21.11 with Fabric Loader 0.19.5, Fabric API 0.141.4, and Java 25 in a disposable world bound to localhost. The release JAR still targets Java 21. The server used a 512 MiB initial heap, a 1 GiB maximum heap, and four available processors for the runs below.

| Check | Result |
| --- | --- |
| Direct upgrade from v1.8.0 | Same world and server configuration loaded. Experiments defaulted to off |
| Upgrade with saved settings | Enabled switches saved by a v1.8.9 server loaded in v1.9.0 |
| Live slowdown | An isolated test mod delayed world ticks by 85 ms. The server reached about 11.5 TPS. Server Ops raised a low-TPS alert and captured an incident with a peak of 87.2 MSPT |
| Render protection and recovery | With a real render queue active, automatic throttling reduced the configured limit from 4 to 2 chunks per tick. Removing the test load restored the limit to 4, closed the incident, and recorded a recovery |
| Operator pause | The pause survived a full restart and Disable All. Starting a render explicitly cleared it |
| Private diagnostics | The authenticated export included metrics and the completed incident. Admin data stayed out of the public status response. Disable All revoked export and extended-history access |
| Live player session | A loopback test player logged in, received paired ping and MSPT samples, changed from the Overworld to the Nether, and disconnected. The session required admin access and returned 404 after disconnect |
| Browser walkthrough | The demo reached the alert, active incident, reduced render budget, completion, and recovery. Ending the walkthrough restored the previous demo switches |

The player check used a second disposable world and the [PrismarineJS Minecraft protocol client](https://github.com/PrismarineJS/node-minecraft-protocol/blob/master/docs/README.md). Offline authentication was limited to that loopback fixture.

## Measurements

Each smoke run sampled about 22 seconds after an eight-second settle period with the same flat world seed and a 36-chunk force-load region. The v1.8.0 run prepared the fresh world. The upgrade runs reused the generated world and cached map tiles. Heap readings are used JVM heap at the sample times. The runs include startup and garbage collection variation and are too short to estimate sustained multiplayer overhead.

| Profile | Samples | Median MSPT | Peak MSPT | Median heap | Experiment files |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1.8.0 baseline | 5 | 0.3 ms | 6.9 ms | 377 MiB | 0 B |
| v1.9.0, experiments off | 5 | 0.3 ms | 1.1 ms | 241 MiB | 0 B |
| v1.9.0, experiments enabled | 5 | 0.3 ms | 1.5 ms | 235 MiB | 61,438 B |

The enabled run used 60,390 bytes for the history ring and 1,048 bytes for the settings file. History storage is capped at 64,800 bytes, with one minute per slot. Diagnostic export writes the download on the browser's device. The earlier component replay is documented in [v1.8.9 release testing](release-testing-v1.8.9.md).

## Release limits

- Keep the switches marked experimental. This isolated run did not exercise a production modpack or a sustained multiplayer workload.
- Discord delivery was checked against a loopback webhook during v1.8.7 and v1.8.9 testing. No message was sent to a real Discord channel during this release test.
- Reload clears the in-memory incident and session records. A player disconnect also clears that player's session. Active feature settings and operator render pauses persist.
