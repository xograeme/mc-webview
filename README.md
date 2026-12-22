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

## Community storage health in v2.1.1

Open **Server Ops → Community** to check the 50 event slots, Community file usage (1 MiB), tour progress usage (2 MiB) and write status. The read-only card flags files at 90% of capacity. Each orphaned group represents one deleted or missing event with saved progress, regardless of player count. Cancelling an event keeps the event and its progress linked.

The authenticated `/api/admin/community` response includes aggregate `storageHealth` values. Sizes and write status reflect the last load or save attempt. Refreshing the card never rereads or changes world files. **Not created** is normal before the first save. A valid empty JSON object (`{}`) shows **Ready**. An empty or damaged file can block writes and leave counts **Unknown**.

If a file fails to load, stop the server and copy both `mcwebview-community.json` and `mcwebview-tour-progress.json` from the world folder if present. Keep those copies separate. Restore the affected file from a known-good backup within its limit, restart and check the card again. For a failed save, check free space and permissions before retrying.

## Review and clear old records in v2.1.2

Open **Server Ops → Community → Review and clear old records** to preview expired announcements and saved progress for deleted events. Each record shows its count and estimated space. Select the records to remove and confirm. Automatic cleanup stays off, and a backup still keeps the prior data.

Clearing an expired announcement removes it from the Community file. Clearing progress removes only saved progress whose event no longer exists; progress for cancelled events is kept because those events can reopen. The preview never lists progress as orphaned when the Community file could not be loaded.

The authenticated `/api/admin/community` response includes a `clearPreview` summary, and the `clearRecords` action only applies a preview that has not changed since it was shown. Run `./gradlew checkCommunityClear` to test previewing, stale-preview rejection, clearing, failed saves and recovery. The standard build also runs this check.

## Community & Events in v2.1.0

Publish announcements, schedule a route or area, and run a guided tour or scavenger hunt. Players join in Minecraft and can opt into named results after the event. Community and all three Discord event notifications start off.

- [Run your first event](docs/first-event.md) or try the interactive walkthrough in **Demo Preview → Community**.
- [Release checks, upgrades, retention and rollback](docs/release-testing-v2.1.0.md) cover the two supported upgrade rehearsals.

Scheduled events accept early enrollment. Check-ins only count while the event is live and Community is enabled. Players can still use an event ID to leave or withdraw consent when the panel is off.

## Event recaps in v2.0.6

Give a published event an end time. Once it ends, open **Server Ops → Community** and choose **Publish recap**. The public Community panel must be enabled. Attendance is the number of players still enrolled, including anyone who joined without checking in. Completions count players who reached every required stop. Ended events stop accepting new joins and check-ins.

**Copy recap link** shares the event and opens its route or area on the map. Hunt links keep unreleased checkpoints hidden. Editing an event withdraws its recap. **Withdraw recap** removes the recap from that link and resets the organiser’s names option. The event itself and its existing aggregate counts remain public.

Names are off by default. To show a player’s name and completion status, the organiser must select **Include consenting names** and that player must run `/tour share <event>` in Minecraft. Use the event ID or title. Players can run `/tour unshare <event>` after the event ends. These choices are per event and survive server restarts. Public recaps omit player IDs, check-in times and personal checklists.

Run `./gradlew checkEventRecaps` to test publishing, consent, restart and withdrawal. The standard build also runs this check.

## Discord event notifications in v2.0.5

Set `discordWebhookUrl` in `config/mcwebview.json` and run `/webview reload`. Open **Server Ops → Community → Discord event notifications** to preview a sample. **Send test notification** queues that sample even when automatic notices are off. Demo Preview only simulates the test.

Enable the public Community panel and choose any of the three options. All start off and are saved per world.

- **Announcements** post when you publish an event or change its start time.
- **Reminders** queue once per scheduled start, 15 minutes beforehand or at the next check if the event is already within that window. Changing the start time resets the reminder.
- **Cancellations** post when you cancel a published event. Cancelling suppresses pending reminders and retries even if cancellation notices are off.

Event messages include the title, a Discord timestamp in the reader’s time zone, and an event link when a public HTTPS `publicUrl` is configured. They omit hunt clues and checkpoint details. Discord mentions are disabled.

Delivery is best effort. The server records queued reminders in `mcwebview-community.json` to prevent repeats after restart. A shutdown before delivery can lose a queued message. The webhook worker retries HTTP 429 and 5xx responses once for event notices. Run `./gradlew checkEventNotifications` to exercise delivery on loopback without contacting Discord.

## Scavenger hunts, Whitelist/Blacklist & Multi-State Block Button in v2.0.4

- **Scavenger Hunts:** Turn any route event into a scavenger hunt in **Server Ops → Community** with per-stage clues, an operator **Stage preview** selector, and a toggle requiring players to complete each stage in order before the next clue unlocks. Public `/api/community` responses and shared `/?event=<id>` links never expose unreleased checkpoints or coordinates; in-game `/tour status` and check-in prompts reveal only unlocked clues.
- **Blacklist / Whitelist & Recent Players (`/admin → Players`):** Manage the server whitelist toggle, add or remove whitelisted players, ban/unban players on the server blacklist (immediately kicking online banned players), and block or unblock recent players directly from the **Recent Players** list using an animated **Multi-State Block Button** (`Block` → 12-bar spinner `Blocking…` → `Blocked` → `Unblock`, with instant swap under `prefers-reduced-motion: reduce`).

## Tours, check-ins & Holiday Snow in v2.0.3

Players can join published map events in-game using `/tour list`, `/tour join <event>`, `/tour status [event]`, and `/tour leave <event>`. Walking into an enrolled event's named area or route stops automatically checks off stops across dimensions and persists progress to `<world>/mcwebview-tour-progress.json`. Individual progress stays private by default: public `/api/community` shows only aggregate enrolled and completed counts, while operators can inspect participant checklists under **Server Ops → Community → View progress**.

The live map also includes a **Snow** toggle inside **Layers** for world-anchored falling holiday snowflakes on the map canvas (persisted in browser storage, included in shared atlas links, and frozen as static flakes when `prefers-reduced-motion: reduce` is active), plus an operator **Holiday Mode** toggle in **Server Ops → Overview** that switches the live map to the festive winter glass theme (snowcaps, evergreen garland, pine/crimson/gold controls, Santa hats on sidebar avatars, festive gold compass, and automatic world-anchored snowfall).

## Map events in v2.0.2

Schedule events in **Server Ops → Community** against an existing named area or an ordered atlas route (2–20 stops). Events start as private drafts until published, and support rescheduling, cancellation, and two-step deletion. Published events appear in the public map's **Community** panel (when Community is enabled) with localized start/end times and time zone abbreviation, status (`Scheduled`, `Live now`, `Ended`, `Cancelled`), destination summary, **View on map** (focusing the area or loading the route read-only), and **Copy link** (`/?event=<id>`). Cancelled events remain visible publicly so shared links reflect updates.

## Community Hub in v2.0.1

Open **Community** in Server Ops to write drafts, publish announcements, set an optional expiry, and feature existing atlas collections. The public map's **Community** panel is off by default. After an operator enables it, visitors can see published, unexpired announcements and open featured collections on the atlas. Drafts and expired announcements remain in Server Ops.

Back up `mcwebview-community.json` in the world directory to preserve Community Hub settings and announcements. Keep it with the matching atlas collection backup to preserve featured links.

## What's New in v2.0.0 — Atlas & Exploration

`v2.0.0` completes the Atlas & Exploration suite alongside the Apple Design Liquid Glass redesign for both the live map (`/`) and Server Ops (`/admin`):

- **Atlas Tools (`v1.9.1`–`v1.9.6`):** Cross-dimension **Find places** search, **Waypoint collections** (`<world>/mcwebview-collections.json`), client-side **Route planner** with charted/uncharted coverage lines, operator-confirmed **Portal pairs** (`<world>/mcwebview-portal-pairs.json`), **Exploration coverage** overlay (never loads or generates chunks), and **Shareable atlas views** (`?atlas=1` via **Link**).
- **Apple Design Liquid Glass UI (`v1.9.7`–`v1.9.8`, polished in `v2.0.0`):** Two-tier frosted glass chrome/sheets, segmented pill controls, iOS-style switches, interruptible momentum pan and swipe-to-dismiss drawer, plus `v2.0.0` WCAG 2.2 AA contrast polish (`--text-dim`, `--surface-chrome`, `#c084fc` End/Portal accent, `#fb923c` bronze rank, `#15803d` active switch track), safe-area layout fixes, mobile icon-rail label & panel clipping fixes, `660px` `.ops-nav` wrapping, modal `inert` focus trapping, top-most `Escape` closing order, `tour=1` stripping from shared links, and full `prefers-reduced-motion`, `prefers-reduced-transparency`, and `prefers-contrast: more` parity.
- **Performance & Hardening (`v2.0.0`):** Tile cache pruning targets 160 entries while retaining pending and recently used tiles. Zoomed-out views can scan the sparse terrain index, and cached pin sprites avoid per-frame shadows. Atlas stores use size limits and temporary-file replacement. If the pin file cannot be loaded, pin edits are rejected and the original file is preserved. HTTP config snapshots are volatile, and malformed query strings return HTTP `400`.

See the [v2.0.0 release validation](docs/release-testing-v2.0.0.md) for the live upgrade, Atlas journey, responsive/a11y checks, and measured performance results. Earlier release testing is documented in [v1.9.0 release validation](docs/release-testing-v1.9.0.md).

## Server Ops in v1.9.0

Open `/admin` for Overview, Performance, Players, Rendering, Portal pairs, and Experiments. In **Demo Preview**, choose **Investigate a slowdown** to follow a low-TPS alert through the incident timeline and the reduced render budget. **Show recovery** advances the same scenario until TPS and rendering return to normal. The walkthrough uses simulated data.

All Server Ops experiments remain opt-in. Upgrading preserves the switches already saved by the server. A new installation leaves automation and Discord alert delivery off. To investigate lag without changing server behaviour, first enable **Incident capture**, **Server alerts → Low TPS**, and **Adaptive rendering**. The Rendering panel will show what the throttle would do. Enable **Automatic throttling** or **Discord notifications** individually when you want to apply them.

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

1. Stop the server and back up the world (including `mcwebview-pins.json`, `mcwebview-collections.json`, and `mcwebview-portal-pairs.json` if present) plus `config/mcwebview.json` and `config/mcwebview-experiments.json`.
2. Replace the old MC WebView JAR with `mc-webview-2.0.0.jar` and start the server. Check `/webview status` and sign into `/admin`.
3. To roll back, stop the server, restore the prior JAR and its config/world backups, then restart. `v1.9.0` safely ignores `mcwebview-collections.json` and `mcwebview-portal-pairs.json`. A rollback to a version before `v1.8.6` cannot enforce the saved render pause. See [v2.0.0 release validation](docs/release-testing-v2.0.0.md) for compatibility notes.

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

The compiled mod JAR is output to `build/libs/mc-webview-2.1.2.jar`.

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
│   ├── WaypointCollections.java      # Waypoint collection store (<world>/mcwebview-collections.json)
│   ├── PortalPairs.java              # Confirmed Overworld/Nether portal pairs (<world>/mcwebview-portal-pairs.json)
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
        ├── style.css                 # Apple Design Liquid Glass theme (shared with /admin)
        ├── app.js                    # Canvas terrain/elevation, voice indicators, biome inspect & polling
        ├── admin.html                # Token-gated Admin & Server Ops Panel markup
        └── admin.js                  # Sparklines, loaded-chunk heatmap, render controls & player table
```

---

## License

Released under the [MIT License](LICENSE).
