# MC WebView

![Minecraft 1.21.11](https://img.shields.io/badge/Minecraft-1.21.11-62b47a?style=flat-square)
![Mod Loader: Fabric](https://img.shields.io/badge/Loader-Fabric-dbd0b4?style=flat-square)
![Java 21](https://img.shields.io/badge/Java-21%2B-f89820?style=flat-square)
![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)

A lightweight, self-contained **server-side Fabric mod** that serves a live terrain map and player dashboard directly from your Minecraft server—showing how many players are online, where everyone is in real time, and live rendered terrain tiles across the Overworld, Nether, The End, and modded dimensions.

> **Server-side only:** Players do **not** need to install this mod on their clients.

## Screenshots

These screenshots use the built-in demo with simulated players and server metrics. Select any image to see it at full size.

| Live map | Server Ops overview |
| --- | --- |
| [![Overworld terrain with mist, waypoints and player markers](docs/screenshots/map.png)](docs/screenshots/map.png) | [![Server Ops overview with live graphs, player count and render queue](docs/screenshots/overview.png)](docs/screenshots/overview.png) |
| **24-hour performance history** | **Experiments** |
| [![Six performance charts with a gap in sampling and the loaded-chunk heatmap](docs/screenshots/performance.png)](docs/screenshots/performance.png) | [![Extended history and tick budget switches with the admin change log](docs/screenshots/experiments.png)](docs/screenshots/experiments.png) |

## Apple Design Server Ops in v1.9.8

Brought the `/admin` Server Ops panel into the same Apple Design Liquid Glass system as the live map: sticky frosted topbar, ambient depth backdrop, macOS-style segmented pill navigation and history range picker, frosted glass metric/ops cards with concentric inner wells, iOS-style experiment toggle switches, subtle view transitions, and full `prefers-reduced-motion`, `prefers-reduced-transparency`, and `prefers-contrast` support. Also removed the remaining `outline: none` overrides on form inputs and added `aria-pressed`, `aria-invalid`, list-item, and portal-pair removal label accessibility fixes.

## Atlas release testing & UI redesign in v1.9.7

Refined the floating HUD into a two-tier Liquid Glass surface system (lighter frosted pill chrome for top/bottom islands, deeper frosted sheets for panels and drawers), segmented pill controls for dimensions and sidebar tabs, iOS-style layer switches, optical typography tracking, scroll edge fade masks, materialize panel entrances, instant `0.97` pointer-down feedback, and full `prefers-reduced-motion` / `prefers-reduced-transparency` / `prefers-contrast` support.

Map panning now supports interruptible Apple-style momentum glide with velocity handoff, and the sidebar drawer supports 1:1 swipe-to-dismiss with soft rubber-band resistance. Demo Preview also includes a 4-stop **Cross-Portal Landmark Tour** (**Route → Start Portal Tour**, or `?demo=1&tour=1`) that steps from Overworld through a confirmed portal pair into the Nether.

## Shareable atlas views in v1.9.6

Use **Link** on the map to copy the current dimension, position, zoom, visible layers, and any selected collections or route. The link works in a fresh browser session. Shared routes resolve stops from the receiving map’s current waypoint records, and the viewer can return to their saved route from the route planner.

Existing coordinate and collection links still work. If a shared collection becomes unavailable, the view keeps its map position and explains which places are shown.

## Exploration coverage in v1.9.5

Open **Coverage** to see which tiles have rendered map data, which contain known queued chunks, and where the map has gaps. Select a named area to count the cached tiles that intersect its boundary. A rendered tile can still contain unmapped sections. Use **Refresh view** to update the queue snapshot.

Coverage reads existing tile index entries, queued jobs, and named area records. It never requests terrain images, loads or generates chunks, or starts a scan. The view covers up to 16 × 16 tiles at a time and flags incomplete queue reads. Demo Preview uses its existing sample tile index.

## Portal pairs in v1.9.4

Create a **Portal** waypoint in the Overworld and another in the Nether, then link them under **Server Ops → Portal pairs**. Pairing uses the actual waypoint coordinates, including portals offset from the usual 1:8 estimate. Add the two endpoints consecutively in either order to connect a cross-dimension route leg. A confirmed hop has no walking distance.

A paired portal card jumps to its saved partner. An unpaired portal card offers an estimated location. If a waypoint is deleted or stops being a portal in the expected dimension, its pair is marked broken until an operator removes it. Removing a pair leaves both waypoints intact. Pairs are saved separately in `<world>/mcwebview-portal-pairs.json`.

## Route planner in v1.9.3

Open **Route** on the live map or **Plan route** in the Pins panel. Add waypoints or named areas in the order you want to visit them. Move stops up or down to explore a different plan, or select a stop to jump to its location. The planner shows straight-line distances for same-dimension legs. Connections between dimensions are flagged as open legs.

Use **Show route on map** to hide or reveal the numbered stops and route lines. Solid cyan shows coverage the browser has verified from existing terrain tiles. Dashed amber shows uncharted or unverified sections, including very long legs that exceed the coverage sampling limit. Editing a route does not load Minecraft chunks, start a scan, or request extra tiles.

The current draft is saved in the browser for this map. Demo Preview has its own draft. If a waypoint is deleted, the planner marks the missing stop so the two neighbouring legs do not silently join.

## Waypoint collections in v1.9.2

Open **Pins → Collections** to group existing waypoints and named areas. Select one or more collections to show their combined places on the map and in the Pins list. **Show all places** clears the filter. **Copy link** opens the shared collection at one of its places.

Collections use the server's existing web pin editing setting. They are stored separately in `<world>/mcwebview-collections.json`. Existing pins are kept as they are, including when a collection is deleted. A missing shared collection falls back to showing all places.

## Find places in v1.9.1

Select **Find places** on the live map to search existing waypoints and named areas across dimensions. Enter a name, category, dimension, or a combination. Results show the dimension and coordinates, so you can distinguish places with the same name. Choose a result to open it on the map, or use **Copy link** to share its location.

The search stays available while a waypoint card is open. On a keyboard, use the arrow keys to move through results, Enter to open a place, and Escape to close the panel.

## Server Ops in v1.9.0

Open `/admin` for Overview, Performance, Players, Rendering, and Experiments. In **Demo Preview**, choose **Investigate a slowdown** to follow a low-TPS alert through the incident timeline and the reduced render budget. **Show recovery** advances the same scenario until TPS and rendering return to normal. The walkthrough uses simulated data.

All Server Ops experiments remain opt-in. Upgrading preserves the switches already saved by the server. A new installation leaves automation and Discord alert delivery off. To investigate lag without changing server behaviour, first enable **Incident capture**, **Server alerts → Low TPS**, and **Adaptive rendering**. The Rendering panel will show what the throttle would do. Enable **Automatic throttling** or **Discord notifications** individually when you want to apply them.

See the [v1.9.0 release validation](docs/release-testing-v1.9.0.md) for the live upgrade, slowdown, and recovery results.

Example settings to merge into an existing `config/mcwebview.json`:

```json
{
  "incidentThresholdMs": 50,
  "incidentSustainSeconds": 15,
  "alertTpsThreshold": 18,
  "alertTpsSeconds": 30,
  "alertDiscordCooldownSeconds": 300,
  "maxChunksPerTick": 4
}
```

### Upgrade and rollback

1. Stop the server and back up the world plus `config/mcwebview.json` and `config/mcwebview-experiments.json` if present.
2. Replace the old MC WebView JAR with v1.9.0 and start the server. Check `/webview status` and sign into `/admin`.
3. To roll back, stop the server, restore the prior JAR and its config backup, then restart. Keep the world backup available. A rollback to a version before v1.8.6 cannot enforce the saved render pause.

### Extended history in v1.8.3

Open **/admin → Experiments** and turn on **Extended history**. Under **Performance**, choose **10 min**, **1 hour** or **24 hours**. Hover over a chart to compare TPS, MSPT, heap usage, online players, loaded chunks and queued chunks at the same time. Breaks in the lines show restarts or missing samples.

The experiment starts off. When enabled, the server saves one snapshot per minute in `config/mcwebview-history-v1.bin`, a circular file with 1,440 slots (64,800 bytes). Longer views fill as samples arrive. Disabling the experiment stops writes and hides stored history. Existing records remain on disk until overwritten, and the charts exclude records older than 24 hours. The standard ten-minute view stays available.

### Incident capture in v1.8.4

Enable **Incident capture** in **/admin → Experiments** and open **Performance → Lag incidents**. By default, capture starts when sampled MSPT stays above 50 ms for at least 15 seconds. Set `incidentThresholdMs` (10–1000) and `incidentSustainSeconds` (5–120) in `config/mcwebview.json` and run `/webview reload` to change the trigger.

The timeline shows up to 30 seconds of context before the slowdown and ends after about 30 seconds without another high sample. It aligns MSPT and TPS with player join counts, net loaded-chunk changes, render queue depth and sampled render batch size. These measurements help identify coincidences. Incident capture defaults to off, works without Extended history and keeps up to 12 completed reports in memory. Disabling the experiment, reloading the mod or restarting the server clears reports.

### Chunk activity in v1.8.5

Enable **Chunk activity overlay** in **/admin → Experiments**, then choose **Recent activity** in the Performance heatmap. Select a dimension and click an area or use the inspection menu to see its chunk coordinates and event counts. Pink marks chunks with at least two loads and two unloads in the last five minutes. Nearby chunks are grouped when individual cells are too small to inspect.

The overlay starts off and records up to 32,768 events in memory across all dimensions. It shows up to 4,096 active chunks per dimension, prioritising chunks with the most events if the limit is reached. It counts chunk transitions and does not measure CPU time. Disabling or reloading clears the buffer. Viewing the overlay does not load or generate terrain.

### Adaptive rendering in v1.8.6

Turn on **Adaptive rendering** under **Experiments** to see the suggested limit in **Rendering**. Enable **Automatic throttling** separately to apply it. At 55 MSPT or higher for 10 seconds, the suggested budget drops to half of `maxChunksPerTick`, rounded down. A normal budget of one chunk per tick drops to zero. At 45 MSPT or lower for 20 seconds, recovery adds one chunk per tick to the budget every five seconds until it returns to normal. The experiment adjusts the budget for existing work.

**Stop Queue** and `/webview render stop` clear pending work and pause rendering for the world, including after restart. An operator can resume by starting a render. The pause takes priority over all adaptive settings. Previously rendered tiles remain available.

### Server alerts in v1.8.7

Enable **Server alerts** in **/admin → Experiments** and choose the rules you want. **Overview** shows active alerts and the last 24 alert or recovery events for the current session.

| Rule | Default trigger | Config keys in `config/mcwebview.json` |
| --- | --- | --- |
| Low TPS | Below 18 TPS for 30 seconds | `alertTpsThreshold`, `alertTpsSeconds` |
| High heap usage | At least 90% of the JVM heap for 60 seconds | `alertHeapPercent`, `alertHeapSeconds` |
| Stalled render | An active render batch produces no output for 120 seconds | `alertRenderStallSeconds` |

Run `/webview reload` after changing thresholds. Operator pauses and a zero adaptive budget are excluded from stall detection. Alerts and Discord delivery are off by default. With a configured webhook, turn on **Discord notifications** separately and use **Preview Discord test alert** and **Send Test Alert** to verify delivery. Discord queues one alert and at most one recovery per incident, with a per-rule cooldown that defaults to 300 seconds (`alertDiscordCooldownSeconds`). **Maintenance mute** keeps the local event log active and suppresses Discord alerts and tests. Missed messages are not sent later.

### Player session timeline in v1.8.8

Enable **Player session timeline** in **/admin → Experiments**, then choose an online player under **Players**. The two charts show ping and server MSPT on the same time axis. Hover to compare both values at a sample. Purple guides mark dimension changes. Higher ping with stable MSPT can point to a player-specific connection issue. Both charts rising together can warrant checking server load.

The experiment is off by default. It holds up to 120 samples from the last ten minutes and 32 dimension changes per tracked connection, with a cap of 512 live sessions. A join observed during tracking shows the connection time. Players already online when tracking starts show the first observation time. Disconnecting, disabling the experiment or reloading clears the relevant records. The public map does not receive session data.

### Diagnostic export in v1.8.9

Enable **Diagnostic export** under **/admin → Experiments**, then open **Overview**. Choose server metrics, incident summaries, or experiment states and select **Preview report**. **Download JSON** saves the exact preview to your device. Incident summaries are available when Incident capture is enabled. Server metrics use the existing ten-minute sample window.

Reports omit credentials, full configuration, chat, local paths, player identifiers, dimension activity, and exact coordinates. The export does not generate a file on the server or send the report to another service. Demo Preview generates a report from simulated data.

---

## Features

- **Live Terrain Map (Modded Worldgen & C2ME Ready, v1.5.0)** — Automatically renders explored and Chunky-loaded chunks into persistent `512x512` PNG region tiles (`<world>/mcwebview-tiles/`) with biome-tinted grass/foliage/water colors (vanilla, **Terralith**, **Tectonic**, etc.), continuous 3D topographic hillshading, bathymetric water depth tinting, and persistent `m.<rx>.<rz>.dat` elevation/biome metadata across server restarts.
  - **Whole-World `.mca` Region Scan:** Run `/webview render world` or click **Render Explored World** in `/admin` to read `region/*.mca` headers and gently queue every already-generated chunk in the dimension without generating new terrain.
  - **Dynamic World Height Support:** Reads each dimension's actual `bottomY`, `topY`, and `logicalHeight` with O(1) `WORLD_SURFACE` heightmap lookups—works seamlessly with **2032 World Height**, **Tectonic**, **Terralith**, **Lithostitched**, **Nullscape**, and **Stellarity**.
  - **Ceiling-Aware Nether Rendering:** Automatically detects ceiling dimensions and scans beneath the bedrock roof dynamically—works with both vanilla Nether (`Y=128`) and **Amplified Nether / Incendium** (`Y=256`).
  - **C2ME & Lithium Safe:** All chunk reads execute strictly on the server thread within a `2ms`/tick & configurable chunk budget; region stitching, hillshading, PNG encoding, and disk writes run on a single background worker thread.
- **Live Online Counter & Server Health** — Displays online/max players, server MOTD, TPS, MSPT, Minecraft day/time clock, and weather.
- **Interactive 2D Map & Multi-Dimension Tabs** — Smooth pan & zoom (mouse & touch), toggleable terrain/grid/trails layers, World Spawn & `(0, 0)` markers, compass rose, and live Nether ↔ Overworld `1:8` portal coordinate hints.
- **Real-Time Player Tracking** — Smoothly interpolated player avatars, facing-direction cones, player search, click-to-follow camera lock, health/gamemode/ping details, and one-click `Copy /tp`.
- **Shared SMP Atlas & Waypoints (v1.2.0)** — Collaborative waypoint pins persisted to `<world>/mcwebview-pins.json` and synced live between in-game `/pin` commands and the web map:
  - **6 Color-Coded Categories:** `base` (green), `portal` (purple), `town` (sky blue), `farm` (gold), `poi` (orange), and `other` (slate), each with custom vector map markers and sidebar filter chips.
  - **1:8 Portal Jump:** Portal pins in the Overworld or Nether display their paired `1:8` / `8:1` coordinates with a one-click **Jump to Nether / Overworld Portal** button that switches dimension and flies the camera straight to the linked coordinates.
  - **Interactive Pin Placement & Protection:** Right-click anywhere on the map or use **Add Pin Mode** to drop a waypoint, search/filter pins in the sidebar, and lock important server landmarks (`/pin lock`) against web edits.
- **Live Activity & Social Feed (v1.3.0)** — Real-time stream of in-game chat, player joins/leaves, deaths (with clickable map coordinates), and advancements, plus server-wide **Playtime**, **Distance Traveled**, and **Deaths** leaderboards read from `<world>/stats/*.json` and live player stat handlers.
- **Modpack-Aware Live Layers (v1.4.0)** — Built for heavily modded SMPs:
  - **2032 World Height Elevation & Contour Heatmap:** Toggleable hypsometric elevation layer (`-64` to `2032`) with crisp 32-block contour lines and a floating height legend.
  - **Cursor Biome & Elevation Readout:** Hover anywhere on rendered terrain to inspect surface `Y` level and formatted modded/vanilla biome IDs (e.g. `Terralith: Shield`) via `/api/inspect`.
  - **Optional Simple Voice Chat Hook:** Soft-dependency integration (`voicechat` entrypoint) that shows pulsing speaking rings, muted indicators, and voice group badges on the map and sidebar when Simple Voice Chat is installed—zero impact if absent.
- **Admin & Server Ops Panel (`/admin`, v1.4.0+)** — Separate token-gated dashboard (`X-Admin-Token` via `adminToken` in `config/mcwebview.json`) with 10-minute **TPS / MSPT / RAM / Loaded Chunks** sparklines, interactive **Loaded-Chunk Heatmap** per dimension, **Terrain Render Controls** (`start` / `Render Explored World` / `stop`), Discord webhook status + test trigger, detailed **Player Inspection**, and an offline **Demo Preview**.
- **Discord Webhook Integration (v1.6.0)** — Optional async webhook bridge (`discordWebhookUrl` in `config/mcwebview.json`) that pushes server online/offline status, in-game chat, joins/leaves, deaths (with coordinates), advancements, and newly created waypoint pins (with `publicUrl` links) to Discord with rate-limit pacing, `allowed_mentions` disabled, and zero server-thread blocking.
- **Full-Bleed Cartography UI (v1.7.0)** — Edge-to-edge map canvas with floating HUD islands, collapsible drawer, and an unfilled-chunk drafting bed with a subtle fog-of-war halo around explored terrain.
- **In-Game Player Avatars Everywhere (v1.7.1)** — Reads players' live `GameProfile` skin textures server-side, composites crisp `64x64` face + hat/helmet overlay heads cached to `<world>/mcwebview-avatars/`, serves them same-origin via `/api/avatar` across map markers, sidebar, player card, activity feed, leaderboards, and `/admin`, and displays matching player heads in Discord webhook notifications.
- **Shareable Deep-Links, Discord Map Jumps & Mobile Polish (v1.7.2)** — Shareable `#<dimension>/<x>/<z>/<zoom>` URL deep-links with one-click copy buttons, clickable **View on Map** jump links in Discord death and waypoint embeds when `publicUrl` is set, jitter-free coordinate/biome hover readout, and responsive mobile layout & pinch-to-zoom touch polish.
- **Reliable Discord Skin Avatars (v1.7.3)** — Uploads players' rendered `64x64` in-game skin heads directly to Discord join, leave, death, advancement, and waypoint embeds via `multipart/form-data` (`attachment://avatar.png`) off the server thread—even without a public `publicUrl`—and sets top-level webhook `avatar_url` across chat, join, leave, and death.
- **Discord Sender Avatar & Online-Count Fixes (v1.7.4–v1.7.5)** — Fixed the Fabric `JOIN` off-by-one online player count (`(0/20 online)` → `(1/20 online)`) and switched the external Discord webhook `avatar_url` fallback to Cloudflare Workers-backed `crafthead.net/helm/<id>/128.png` (with `#<skinHash>` cache-busting) so Discord's media proxy reliably renders circular player avatars on chat and join/leave/death messages.
- **Death Markers, Render Progress % & Release CI (v1.7.6)** — Plots recent player deaths (last 60 min from `ActivityTracker`, toggleable in **Layers**) as clickable skull markers with avatar, cause, time-ago, `Copy /tp`, and `Copy Link`; upgrades map and `/admin` render progress readouts to `done / total (%)` during scans; adds tag-triggered GitHub Release builds (`.github/workflows/release.yml`).
- **Cartography Tools (v1.7.7)** — Adds a two-point **Measure** ruler with live Euclidean block distance, `ΔX`/`ΔZ` breakdown, and automatic `1:8` Nether / `8:1` Overworld tunnel conversion, plus an optional **Day/Night** Overworld lighting tint layer in **Layers** that softly shades dusk, moonlight night, dawn, and overcast weather while keeping markers vivid.
- **Server-Backed Player Trails & Admin Tile Reset (v1.7.8)** — Records rolling 45-point player breadcrumbs server-side so movement trails appear immediately when opening the map; adds `/webview render reset` and a two-click **Reset Tiles** button in `/admin` (`POST /api/admin/render` `{ action: "reset", dimension }`) to purge cached `r/e/m` files for one dimension and queue a fresh world scan.
- **Two-Way Discord Chat, Offline Last-Seen & Named Areas (v1.8.0)** — Adds an optional JDK WebSocket Discord Gateway relay (`discordBotToken` + `discordChannelId`, requires **Message Content Intent**) that broadcasts `[Discord] <user>: <msg>` into Minecraft chat & feed; persists offline players' last-seen locations to `<world>/mcwebview-lastseen.json` (toggleable in **Layers → Offline**); and supports circular named **Areas/Districts** via `/pin area <category> <radius> <name>` or **Area Radius** in the pin modal (toggleable in **Layers → Areas**).
- **Fog of War (v1.8.1)** — Uncharted map space shows pixelated mist tinted for each dimension. Choose **Layers → Uncharted style** to switch between **Mist** (default) and **Classic** hatching. The browser remembers your choice. Mist follows missing map coverage independently of which chunks are loaded on the server.
- **Server Ops & Experiments (v1.8.2)** — Navigate Overview, Performance, Players, Rendering and Experiments in `/admin`. Overview reports sample age and includes the Discord test. Enable **Tick budget summary** to see peak MSPT, the 95th percentile and the number of samples over 50 ms in Performance. It uses the existing ten-minute sample history.
- **Built-in Demo Mode** — Open [`index.html`](src/main/resources/assets/mcwebview/web/index.html) or [`admin.html`](src/main/resources/assets/mcwebview/web/admin.html) directly in a browser (or click **Demo** in the UI) to preview terrain, elevation contours, voice indicators, waypoints, feed/leaderboards, and ops metrics offline.

---

## Installation

### Requirements
- **Minecraft:** `1.21.11`
- **Fabric Loader:** `>= 0.18.0` (tested with `0.19.5`)
- **Fabric API:** `1.21.11` (tested with `0.141.4+1.21.11`)
- **Java:** `21` or newer

### Quick Start
1. Build the JAR (see [Building from Source](#building-from-source)) or grab the latest `.jar` from Releases.
2. Drop `mc-webview-1.9.8.jar` into your server's `mods/` folder.
3. Start or restart your Minecraft server.
4. Open **`http://<your-server-ip>:8080`** in your browser.
5. *(Optional)* Run `/webview render world` (or `/webview render 32`) in-game or from the server console to render already-generated terrain (e.g. chunks pre-generated by **Chunky**).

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
  "allowCors": true,
  "enableTerrain": true,
  "maxChunksPerTick": 4,
  "playerAreaRefreshTicks": 100,
  "renderNetherBelowCeiling": true,
  "enableWebPinEditing": true,
  "adminToken": "",
  "maxPins": 500,
  "enableActivityFeed": true,
  "discordWebhookUrl": "",
  "publicUrl": "",
  "discordSendChat": true,
  "discordSendJoinLeave": true,
  "discordSendDeaths": true,
  "discordSendAdvancements": true,
  "discordSendPins": true,
  "discordSendServerLifecycle": true
}
```

| Option | Default | Description |
| :--- | :--- | :--- |
| `host` | `"0.0.0.0"` | Network interface to bind. Use `"127.0.0.1"` if serving behind a reverse proxy. |
| `port` | `8080` | HTTP port for the web dashboard and JSON/tile API. |
| `updateIntervalTicks` | `10` | Player/status snapshot interval in ticks (`2`–`200`; `10` = 0.5 seconds). |
| `customTitle` | `""` | Custom header title. Defaults to your server's MOTD when empty. |
| `showSpectators` | `true` | Set to `false` to hide players in Spectator mode. |
| `showHealth` | `true` | Show player health in the player details card. |
| `showGamemode` | `true` | Show player gamemode badge in the player details card. |
| `allowCors` | `true` | Include `Access-Control-Allow-Origin: *` headers on API responses. |
| `enableTerrain` | `true` | Enable live terrain tile rendering and `/api/tiles` serving. |
| `maxChunksPerTick` | `4` | Max chunks sampled per server tick (`1`–`16`, also capped at `2ms`/tick). |
| `playerAreaRefreshTicks` | `100` | How often to refresh a 2-chunk radius around online players (`100` = 5s). |
| `renderNetherBelowCeiling` | `true` | Scan below the bedrock roof in ceiling dimensions (vanilla & Amplified Nether). |
| `enableWebPinEditing` | `true` | Allow creating, editing, and deleting unlocked pins from the web dashboard. |
| `adminToken` | `""` | Optional secret token sent via `X-Admin-Token` header to enable `/admin` & `/api/admin/*` and bypass `locked` pin checks over HTTP. |
| `maxPins` | `500` | Maximum number of saved waypoint pins (`10`–`5000`). |
| `enableActivityFeed` | `true` | Stream live chat, join/leave/death/advancement events, and server-wide leaderboards. |
| `discordWebhookUrl` | `""` | Discord webhook URL (`https://discord.com/api/webhooks/...`) to enable Discord notifications (never exposed over HTTP). |
| `publicUrl` | `""` | Optional public webview URL used for `#dim/x/z/zoom` map jump links in Discord death & waypoint embeds, server-status embeds, and avatar URLs. |
| `discordSendChat` / `discordSendJoinLeave` / `discordSendDeaths` / `discordSendAdvancements` / `discordSendPins` / `discordSendServerLifecycle` | `true` | Granular toggles for each Discord notification type. |

---

## Commands

### Waypoint Commands (`/pin`)

Available to players on the server (locking/unlocking and deleting locked pins require OP level `2`+):

- `/pin add <category> <name>` — Creates a waypoint at your current position and dimension (`category`: `base`, `portal`, `town`, `farm`, `poi`, `other`).
- `/pin area <category> <radius> <name>` — Creates a named circular district/area (`radius`: `16`–`2048` blocks).
- `/pin list` — Lists saved waypoints.
- `/pin remove <name>` — Deletes a waypoint by name (OP required if locked).
- `/pin lock <name>` — *(OP 2+)* Locks a waypoint so it cannot be edited or deleted from the web dashboard without `adminToken`.
- `/pin unlock <name>` — *(OP 2+)* Unlocks a previously locked waypoint.

### Admin Commands (`/webview`)

Requires OP permission level `2` (Gamemaster) or higher:

- `/webview status` — Shows the HTTP server address, terrain status, rendered region count, queued chunks, saved pin count, and Discord webhook status.
- `/webview reload` — Reloads `config/mcwebview.json` (including Discord webhook settings) and restarts the HTTP server without restarting Minecraft.
- `/webview discord test` — Sends a test embed to your configured `discordWebhookUrl`.
- `/webview render [radiusChunks]` — Gently renders already-generated chunks within `radiusChunks` (`1`–`128`, default `16`) around the executor/spawn without generating new unexplored terrain.
- `/webview render world` — Scans `region/*.mca` headers in the current dimension and queues all already-generated chunks for C2ME-safe rendering.
- `/webview render reset` — Deletes cached tiles for the current dimension and queues a fresh world scan.
- `/webview render stop` — Clears any pending chunks from the terrain render queue.

---

## HTTP API

- `GET /api/status` — Live JSON snapshot of server info, TPS/MSPT, online players (with optional `voice` state when Simple Voice Chat is active), `voiceChatAvailable`, available terrain tile revisions (`tiles[dimension]["rx,rz"] = revisionMs`), `pins`, `pinsEnabled`, `activity`, `activityEnabled`, and `leaderboards` (`playtime`, `distance`, `deaths`).
- `GET /api/tiles?dim=<dimension>&rx=<regionX>&rz=<regionZ>[&v=<rev>][&layer=elevation]` — Returns the `512x512` PNG terrain tile (or hypsometric elevation/contour tile when `layer=elevation`) covering blocks `[rx*512 .. rx*512+511]` by `[rz*512 .. rz*512+511]`.
- `GET /api/coverage?dim=<dimension>&minRx=<rx>&maxRx=<rx>&minRz=<rz>&maxRz=<rz>` — Returns cached and queued tile coordinates in a window of up to 16 × 16 tiles. Also reports whether the dimension has any cached tiles and whether the queue read was truncated. The endpoint is available when terrain is enabled.
- `GET /api/avatar?uuid=<uuid>[&name=<name>][&v=<rev>]` — Returns the player's cached `64x64` PNG head (face + hat overlay) rendered server-side from their in-game `GameProfile` skin texture (or Mojang session fallback for offline leaderboard players).
- `GET /api/inspect?dim=<dimension>&x=<worldX>&z=<worldZ>` — Returns `{ x, z, y, biome }` from the cached terrain region buffer without blocking the server thread.
- `GET /api/pins[?dim=<dimension>]` — Returns all saved waypoint pins (optionally filtered by dimension).
- `POST /api/pins` — Creates a new waypoint pin (`{ name, category, dimension, x, y, z, note, color, createdBy }`), returning `201 Created` with the created pin JSON.
- `GET /api/collections` lists collections and their waypoint IDs. Use `POST` to create and `PUT ?id=<id>` to update with `{name, pinIds}`. `DELETE ?id=<id>` removes only the collection. The world supports up to 48 collections with up to 500 places each.
- `GET /api/admin/portal-pairs` lists pairs and eligible portal waypoints. `POST` pairs `{overworldId, netherId}`, and `DELETE ?id=<id>` removes the pair. All three require `X-Admin-Token`.
- `PUT /api/pins?id=<id>` — Updates an existing pin (`200 OK`), or `403 Forbidden` if locked (unless a matching `X-Admin-Token` header is provided).
- `DELETE /api/pins?id=<id>` — Deletes a pin (`200 OK` with `{"deleted":true,"id":"..."}`), or `403 Forbidden` if locked.
- `GET /admin` — Separate Admin & Server Ops Panel UI (requires `adminToken` configured in `config/mcwebview.json`, or use offline Demo Preview).
- `GET /api/admin/metrics[?dim=<dimension>]` — *(Requires `X-Admin-Token`)* Returns 10-minute TPS/MSPT/RAM/loaded-chunk history, render queue stats, and per-dimension loaded chunk coordinates (`503` if `adminToken` is blank, `401` if invalid).
- `GET /api/admin/players` — *(Requires `X-Admin-Token`)* Returns detailed online player telemetry (coords, health, food, XP, gamemode, ping, mainhand/offhand, armor).
- `GET /api/admin/player-session?uuid=<player-uuid>` requires `X-Admin-Token` and the Session timeline experiment. Returns ping and MSPT samples and dimension changes for a tracked live session. Returns `404` when the session is unavailable.
- `GET /api/admin/diagnostics?sections=metrics,incidents,experiments` requires `X-Admin-Token` and the Diagnostic export experiment. Returns a JSON report with the selected sections. Incident summaries are omitted if Incident capture is disabled.
- `GET /api/admin/history?range=1h` or `?range=24h` requires `X-Admin-Token` and returns timestamped snapshots with a `gap` flag for breaks in sampling. It returns `403` when disabled. Enable it by posting `{"id":"extendedHistory","enabled":true}` to `/api/admin/experiments`.
- `GET /api/admin/incidents` requires `X-Admin-Token` and returns the trigger settings and captured timelines. It returns `403` when Incident capture is disabled. Enable it by posting `{"id":"incidentCapture","enabled":true}` to `/api/admin/experiments`.
- `GET /api/admin/chunk-activity?dim=minecraft:overworld` requires `X-Admin-Token` and returns load and unload counts by chunk, the window length and a flag indicating whether the limits affected the results. It returns `403` when the overlay is disabled.
- `POST /api/admin/render` — *(Requires `X-Admin-Token`)* Starts a radius scan (`{ action: "start", dimension, x, z, radiusChunks }`), scans all already-generated `region/*.mca` chunks in a dimension (`{ action: "world", dimension }`), resets & re-renders a dimension's cached tiles (`{ action: "reset", dimension }`), or stops (`{ action: "stop" }`) terrain rendering.
- `GET /api/admin/experiments` and `POST /api/admin/experiments` require `X-Admin-Token`. Send `{"id":"tickBudget","enabled":true}` to enable the summary, or `{"id":"all","enabled":false}` to disable all experiments. Experiments default to off. The server saves enabled settings and the last 20 changes in `config/mcwebview-experiments.json`. Other admin tabs pick up changes on their next poll. Demo switches affect only the current page. If the file cannot be read, experiments stay unavailable until the file is repaired and the mod reloaded.
- `POST /api/admin/discord/test` — *(Requires `X-Admin-Token`)* Queues a test embed to the configured `discordWebhookUrl`.
- `POST /api/admin/alerts/test` requires `X-Admin-Token`, Discord alert delivery to be enabled and maintenance mute to be off. Queues a test alert at most once every 30 seconds.

---

## Building from Source

Requires **Java 21+**.

```bash
# Linux / macOS
./gradlew build

# Windows (PowerShell / CMD)
.\gradlew.bat build
```

The compiled mod JAR is output to `build/libs/mc-webview-1.9.8.jar`.

---

## Project Structure

```text
mc-webview/
├── src/main/java/com/mcwebview/
│   ├── McWebViewMod.java             # Fabric entrypoint, hooks, /webview & /pin commands
│   ├── ActivityTracker.java          # Live chat/event ring buffer & world stats leaderboards
│   ├── DiscordWebhookBridge.java     # Async rate-limited Discord webhook sender
│   ├── PlayerAvatarManager.java      # Async GameProfile skin fetcher, 64x64 face+hat compositor & disk cache
│   ├── PinStore.java                 # Thread-safe atomic JSON waypoint store (<world>/mcwebview-pins.json)
│   ├── VoiceChatHook.java            # Optional Simple Voice Chat plugin hook (soft dependency)
│   ├── ServerOpsTracker.java         # 10m metrics ring buffer, C2ME-safe chunk tracker & player inspector
│   ├── TerrainTileManager.java       # C2ME-safe dynamic-height terrain/elevation sampler, biome grid & PNG store
│   ├── ServerStateSnapshotter.java   # Main-thread server, player, voice, pin & tile index JSON serializer
│   ├── WebViewHttpServer.java        # Embedded JDK HttpServer for UI assets, /admin & /api/* endpoints
│   └── WebViewConfig.java            # config/mcwebview.json loader & sanitizer
└── src/main/resources/
    ├── fabric.mod.json               # Fabric 1.21.11 mod metadata & optional voicechat entrypoint
    └── assets/mcwebview/web/
        ├── index.html                # Dashboard, sidebar tabs, elevation legend, pin details card & modal
        ├── style.css                 # Responsive dark cartographic theme (shared with /admin)
        ├── app.js                    # Canvas terrain/elevation, voice indicators, biome inspect & polling
        ├── admin.html                # Token-gated Admin & Server Ops Panel markup
        └── admin.js                  # Sparklines, loaded-chunk heatmap, render controls & player table
```

---

## License

Released under the [MIT License](LICENSE).
