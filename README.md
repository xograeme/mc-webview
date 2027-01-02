# MC WebView

![Minecraft 1.21.11](https://img.shields.io/badge/Minecraft-1.21.11-62b47a?style=flat-square)
![Mod Loader: Fabric](https://img.shields.io/badge/Loader-Fabric-dbd0b4?style=flat-square)
![Java 21](https://img.shields.io/badge/Java-21%2B-f89820?style=flat-square)
![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)

MC WebView adds a live map and an operator dashboard to your Minecraft server. It runs entirely on the server. Players open the map in a browser and can join events in Minecraft without installing a client mod.

**[Download the latest release](https://github.com/xograeme/mc-webview/releases/latest)** · [Installation](#installation) · [Run your first event](docs/first-event.md) · [Server reference](docs/reference.md)

## Installation

You'll need Minecraft **1.21.11**, Fabric Loader **0.18.0 or newer**, Fabric API for Minecraft **1.21.11** and **Java 21+**.

1. Stop the server and put the MC WebView and Fabric API JARs in its `mods/` folder.
2. Start the server. MC WebView creates `config/mcwebview.json` on first launch.
3. Open [http://localhost:8080](http://localhost:8080) on the server machine. From another computer, replace `localhost` with the server address.
4. To map terrain you've already explored, run `/webview render world` as an operator in the dimension you want to map. This queues existing chunks without generating new terrain.

**Before sharing the map**, review the [visibility and editing settings](docs/reference.md#configuration). By default, the map shows player positions and the activity feed, and visitors can edit unlocked waypoints.

## Explore the map

- **Find players and places.** Follow a player, search across dimensions, or save a landmark with `/pin add town Spawn`.
- **Plan a journey.** Compare routes through confirmed portals, [share a route pack](docs/reference.md#sharing-a-route-pack) or use **Link** to share the current view.
- **Read the terrain.** Inspect biomes and elevation, turn on contours, or check which parts of the world have been mapped.
- **Run an event.** Publish announcements, schedule a tour or set up a scavenger hunt. Players can use `/tour list` to find events and `/tour join <event>` to take part.

Press **Ctrl+K** (**⌘K** on Mac) to find commands or change themes. You can also [embed a map on your server wiki](docs/reference.md#embedding-a-map).

## Screenshots

Try the map at `/?demo=1` or Server Ops at `/admin?demo=1`. Both previews use simulated data. Select a screenshot to enlarge it.

| Live map | Server Ops overview |
| --- | --- |
| [![Overworld terrain with mist, waypoints and player markers](docs/screenshots/map.png)](docs/screenshots/map.png) | [![Server Ops overview with live graphs, player count and render queue](docs/screenshots/overview.png)](docs/screenshots/overview.png) |
| **24-hour performance history** | **Experiments** |
| [![Six performance charts with a gap in sampling and the loaded-chunk heatmap](docs/screenshots/performance.png)](docs/screenshots/performance.png) | [![Extended history and tick budget switches with the admin change log](docs/screenshots/experiments.png)](docs/screenshots/experiments.png) |

## Server Ops

Set a private `adminToken` in `config/mcwebview.json`, run `/webview reload` and sign in at `/admin`. Keep the token private and use HTTPS for remote access.

| Task | Where to go |
| --- | --- |
| [Check server versions, storage and management connectivity](docs/reference.md#server-checks) | **Overview → Server checks** |
| Investigate lag or inspect loaded chunks | **Performance** |
| Inspect players and manage server access | **Players** |
| Start, pause or reset a terrain render | **Rendering** |
| Connect Overworld and Nether waypoints | **Portal pairs** |
| Publish events, review progress and manage saved records | **Community** |
| Enable longer history, incident capture or alerts | **Experiments** |

Community and experiments start off. To try either before changing your server, open **Demo Preview**.

## Documentation

- [Configuration](docs/reference.md#configuration) and [Discord setup](docs/reference.md#discord)
- [Player and operator commands](docs/reference.md#commands)
- [First event walkthrough](docs/first-event.md) and [Community storage and cleanup](docs/reference.md#community-storage)
- [Performance monitoring and alerts](docs/reference.md#server-ops)
- [HTTP API](docs/reference.md#http-api)
- [Backups and recovery](docs/reference.md#backups-and-recovery) and [release history](https://github.com/xograeme/mc-webview/releases)

## Building from source

With Java 21 or newer and Node.js 22, run `./gradlew build` on Linux or macOS, or `.\gradlew.bat build` on Windows. The build packages `mcwebview-core` and `mcwebview-fabric` into a single mod JAR in `build/libs/`.

Run `./gradlew :mcwebview-core:check` for the standalone Java tests. The core can compile and run its tests without Minecraft, Fabric, or Simple Voice Chat on the classpath.

## License

Released under the [MIT License](LICENSE).
