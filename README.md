# MC WebView

![Minecraft 1.21.1](https://img.shields.io/badge/Minecraft-1.21.1-62b47a?style=flat-square)
![Mod Loader: Fabric](https://img.shields.io/badge/Loader-Fabric-dbd0b4?style=flat-square)
![Java 21](https://img.shields.io/badge/Java-21%2B-f89820?style=flat-square)
![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)

A lightweight, self-contained **server-side Fabric mod** that serves a live web dashboard directly from your Minecraft server—showing how many players are online and where everyone is in real time across the Overworld, Nether, The End, and modded dimensions.

> **Server-side only:** Players do **not** need to install this mod on their clients.

---

## Features

- **Live Online Counter & Server Health** — Displays online/max players, server MOTD, TPS, MSPT, Minecraft day/time clock, and weather.
- **Interactive 2D Live Map** — Smooth pan and zoom (mouse & touch), dynamic chunk/block coordinate grid, World Spawn & `(0, 0)` markers, compass rose, and live Nether ↔ Overworld `1:8` portal coordinate hints.
- **Multi-Dimension Support** — Switch between Overworld, The Nether, The End, and any custom modded dimensions with per-dimension player counts.
- **Real-Time Player Tracking** — Smoothly interpolated player avatars, facing-direction cones, toggleable movement trails, player search, click-to-follow camera lock, health/gamemode/ping details, and one-click `Copy /tp`.
- **Zero-Lag Architecture** — Captures server state on the main thread every 10 ticks (`0.5s`) into an immutable JSON snapshot served off-thread via Java's built-in `HttpServer` (no external web server required).
- **Built-in Demo Mode** — Open [`index.html`](src/main/resources/assets/mcwebview/web/index.html) directly in a browser (or click **Demo** in the UI) to preview the dashboard with simulated players.

---

## Installation

### Requirements
- **Minecraft:** `1.21.1`
- **Fabric Loader:** `>= 0.15.0`
- **Fabric API:** `1.21.1`
- **Java:** `21` or newer

### Quick Start
1. Build the JAR (see [Building from Source](#building-from-source)) or grab the latest `.jar` from Releases.
2. Drop `mc-webview-1.0.0.jar` into your server's `mods/` folder.
3. Start or restart your Minecraft server.
4. Open **`http://<your-server-ip>:8080`** in your browser.

> If hosting remotely or behind a firewall/router, make sure TCP port `8080` (or your configured port) is open, or place the dashboard behind a reverse proxy like Caddy or Nginx.

---

## Configuration

On first startup, the mod generates `config/mcwebview.json`:

```json
{
  "host": "0.0.0.0",
  "port": 8080,
  "updateIntervalTicks": 10,
  "customTitle": "",
  "showSpectators": true,
  "showHealth": true,
  "showGamemode": true,
  "allowCors": true
}
```

| Option | Default | Description |
| :--- | :--- | :--- |
| `host` | `"0.0.0.0"` | Network interface to bind. Use `"127.0.0.1"` if serving behind a reverse proxy. |
| `port` | `8080` | HTTP port for the web dashboard and JSON API. |
| `updateIntervalTicks` | `10` | Snapshot interval in server ticks (`2`–`200`; `10` ticks = 0.5 seconds). |
| `customTitle` | `""` | Custom header title. Defaults to your server's MOTD when empty. |
| `showSpectators` | `true` | Set to `false` to hide players in Spectator mode. |
| `showHealth` | `true` | Show player health in the player details card. |
| `showGamemode` | `true` | Show player gamemode badge in the player details card. |
| `allowCors` | `true` | Include `Access-Control-Allow-Origin: *` headers on API responses. |

---

## Admin Commands

Requires OP permission level `2` or higher:

- `/webview status` — Prints whether the dashboard HTTP server is running and its bound address.
- `/webview reload` — Reloads `config/mcwebview.json` and restarts the HTTP server without restarting Minecraft.

---

## JSON API

The web UI polls `GET /api/status`, which you can also consume from Discord bots, status pages, or custom frontends:

```json
{
  "serverName": "My Fabric Server",
  "version": "1.21.1",
  "onlineCount": 2,
  "totalOnlineCount": 2,
  "maxPlayers": 20,
  "tps": 20.0,
  "mspt": 11.4,
  "worldTime": 342100,
  "weather": "clear",
  "spawn": { "x": 0, "y": 64, "z": 0 },
  "dimensions": [
    "minecraft:overworld",
    "minecraft:the_nether",
    "minecraft:the_end"
  ],
  "players": [
    {
      "name": "Alex",
      "uuid": "00000000-0000-0000-0000-000000000001",
      "x": 124.5,
      "y": 71.0,
      "z": -38.2,
      "yaw": 135.0,
      "dimension": "minecraft:overworld",
      "health": 20.0,
      "maxHealth": 20.0,
      "gamemode": "survival",
      "ping": 24
    }
  ],
  "updatedAt": 1730000000000
}
```

---

## Building from Source

Requires **Java 21+**.

```bash
# Linux / macOS
./gradlew build

# Windows (PowerShell / CMD)
.\gradlew.bat build
```

The compiled mod JAR will be output to `build/libs/mc-webview-1.0.0.jar`.

---

## Project Structure

```text
mc-webview/
├── src/main/java/com/mcwebview/
│   ├── McWebViewMod.java             # Fabric entrypoint, lifecycle hooks & /webview commands
│   ├── ServerStateSnapshotter.java   # Main-thread server & player state JSON serializer
│   ├── WebViewHttpServer.java        # Embedded JDK HttpServer for UI assets & /api/status
│   └── WebViewConfig.java            # config/mcwebview.json loader & sanitizer
└── src/main/resources/
    ├── fabric.mod.json               # Fabric mod metadata
    └── assets/mcwebview/web/
        ├── index.html                # Dashboard markup
        ├── style.css                 # Responsive dark cartographic theme
        └── app.js                    # Canvas map renderer, interpolation, pan/zoom & polling
```

---

## License

Released under the [MIT License](LICENSE).
