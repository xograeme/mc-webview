# v2.5.5 local validation

The release candidate is based on v2.5.4 at `9b16543`. `mcwebview-core` builds with Java 21 and contains the HTTP server, tile engine, persistence, event and tour logic, telemetry, and webhook routing. `mcwebview-fabric` supplies the game lifecycle, chunk and player sampling, commands, and optional voice integration.

## Build and tests

- The final Java 25 build passed `gradlew.bat build --offline --no-daemon --rerun-tasks` in 1 minute 50 seconds. It ran 133 JUnit tests, 12 integration suites, and 90 web tests.
- The Java 21 standalone core check passed 108 JUnit tests in 3.538 seconds of aggregate JUnit suite time. The Gradle invocation took 13 seconds. Its compile classpath contained Gson, SLF4J, and Gson's Error Prone annotations. Gradle did not configure Fabric Loom during the core-only invocation.
- The final Temurin 21.0.13.1 and Node 22.24.0 build passed `gradlew.bat build --offline --no-daemon --rerun-tasks` in 1 minute 53 seconds. It ran all 26 Gradle tasks, covering 133 JUnit tests, 12 integration suites, and 90 web tests. The smaller tile eviction fixture checks capacity, recency, tile and metadata persistence, and flush behavior. The runtime capacity remains 48 regions.
- Chrome passed all 15 Demo Preview scenarios with zero `/api/` requests. Hygiene passed for 11 JavaScript files and 4 CSS files.
- The three worker regression suites cover lazy tour samples and hunt completion, coordinate packing and metric JSON, and HTTP port dispatch, render responses, backup, tiles, and the core bytecode boundary.

## Fabric 1.21.11 rehearsal

- The single JAR booted on Temurin 21 with the same synthetic world and saved data previously exercised with v2.5.4. The rehearsal passed Admin authentication, metrics, access, existing events and drafts, replay exports, and offline playback.
- Live checks exercised saved terrain, coverage, dimension validation, radius rendering and pause, SSE updates after pin creation, waypoint collections, portal pairing, and `/webview reload`.
- Optional voice availability was false without Simple Voice Chat. With Simple Voice Chat installed, the server registered the MC WebView plugin and reported voice availability. The voice server bound to loopback. Registration, HTTP, rendering, SSE, and command reload also passed with the rebuilt Java 21 JAR. Client voice streaming was outside the rehearsal's scope. [Simple Voice Chat 2.6.21 for Fabric 1.21.11](https://modrinth.com/plugin/simple-voice-chat/version/XhWdYnkC)
- The integration suites used synthetic hunt enrollments and a loopback webhook to verify progression, Discord routing, and delivery status.

## Artifact and rollback

The local Java 21 `build/libs/mc-webview-2.5.5.jar` is 799,781 bytes and has SHA-256 `e415593cd4b24945e1246006d6395be0f324ea3115239f9cc47ccf6ecee4b54e`. The Java 25 rehearsal build is 799,863 bytes and has SHA-256 `400e73f7982460a8907c436ce38d73926ea6a4ef15ec7deceaa6f5e641515f39`. The archive includes both modules, all 16 planned core classes, and 17 web assets and has no duplicate entries, nested JARs, or bundled Minecraft, Fabric, or Voice Chat runtime classes.

The mod retains the existing config and world data formats. To roll back, stop Fabric, restore the v2.5.4 JAR, and restart.
