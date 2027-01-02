# MC WebView server reference

[README](../README.md) · [Route packs](#sharing-a-route-pack) · [Embeds](#embedding-a-map) · [Configuration](#configuration) · [Commands](#commands) · [Community](#community) · [Server Ops](#server-ops) · [HTTP API](#http-api)

## Commands and themes in the browser

Press **Ctrl+K** or **⌘K** on the map or in Server Ops. On a touchscreen, use **Commands & themes** in the map sidebar or **Commands** in the Server Ops header. Type to filter the list, use the arrow keys to move between results, press **Enter** to choose one or **Esc** to dismiss the list.

Choose **Dark**, **Daylight** or **High contrast**. The browser remembers your choices separately for each page when storage is available. The map also offers **Holiday** and **Follow server**. The default, **Follow server**, uses the operator's Holiday Mode setting. A personal theme choice leaves other visitors and your saved **Layers → Snow** preference unchanged.

## Sharing a route pack

1. Open **Route** and add stops with **Find a stop**. For a long Overworld trip, try **Suggest portal hub route** when available. Review the walking distances, dimension changes and gaps in map coverage. **Choose path** inserts the portal stops. Distances are straight-line estimates, so check the terrain before setting out.
2. Name the journey and select **Save route**. Each browser can keep 24 routes with up to 20 stops each. Demo Preview has a separate library.
3. Under **Saved routes**, tick the routes to share. Leaving all boxes clear exports the whole library. Use **Copy pack link** or **Export JSON**. If the link is too long, send the JSON file.
4. On the same server map, open the link or choose **Import pack** and select the file. Review missing stops and name collisions. **Keep both** renames incoming duplicates. **Skip duplicates** keeps the originals. Select **Import routes** to add the routes that fit. Your current draft stays in place.

Packs contain route names and ordered waypoint IDs. If a waypoint has been deleted, importing the pack cannot restore it.

### Exporting a map poster

The route planner also summarizes elevation changes between stops and Overworld-equivalent distance. Nether walking legs count at eight times their length for that comparison. Portal transitions and open connections do not contribute. Elevation uses stop heights and does not sample the terrain between them.

Open **Route** and choose **Download 2× PNG** or **Download 4× PNG**. The poster includes loaded terrain from the current viewport, route lines for the current dimension, a scale bar, and a legend. It omits players, pin labels, and imported overlays. Wait for the tiles to finish loading before exporting. Large viewports can exceed the 4× size limit, so choose 2× or resize the window.

### Adding local map overlays

Open **Layers → Custom overlays** and paste a JSON array of outlines. Each outline uses `type` (`polygon`, `claim`, or `border`), `dimension`, and a `vertices` array of block coordinates written as `{"x":0,"z":0}`. Optional fields are `label` and a six-digit hex `color`. Paste `[]` to clear the overlays. The map keeps overlays for the current session. Claim and border outlines come from the JSON you supply.

## Sharing an offline replay

Admins can download a replay JSON file from a published recap for an ended tour or from a selected incident in Server Ops. The tour replay has the event’s relative start and end times and aggregate counts. A published hunt includes the aggregates without revealing checkpoints. Incident replay includes the available measurements. An archived incident whose detailed samples are gone has one frame showing the recorded peak.

Open **Offline replay** from the map’s **Commands & themes** menu and select the JSON file. Use the timeline slider to move between frames. For playback away from the server, extract the browser files from the matching release JAR using `jar xf mc-webview-2.5.4.jar assets/mcwebview/web`, then open `assets/mcwebview/web/index.html?replay=1` as a local file. You can also serve those files over local static HTTP.

The export excludes identities, event titles and notes, chat, configuration, webhook URLs, absolute timestamps and hidden hunt checkpoints. Tour bundles can include a small set of overview tiles and public waypoint positions without their names. Share the bundle only with people who should see those coordinates and terrain.

## Embedding a map

Copy a map link with **Link** and add `embed=1` to the query before the `#`. Keep any existing atlas parameters and coordinates. For a wiki, replace the example host with your public map address.

```html
<iframe
  title="Server map"
  src="https://map.example.org/?embed=1&amp;atlas=1&amp;theme=daylight#minecraft:overworld/0/0/1"
  width="800" height="450" style="max-width:100%;border:0" loading="lazy">
</iframe>
```

Visitors can drag to pan, zoom, inspect pins and choose **Open full map**. The embed omits editing and admin controls. It uses the public map data and leaves server permissions unchanged. Review [visibility settings](#configuration) before sharing. A wiki and its reverse proxy must allow the map to load in a frame.

Use `theme=dark`, `theme=daylight`, `theme=high-contrast`, `theme=holiday` or `theme=auto` to set the map appearance for a link. Embeds without a theme follow the server. Opening a themed link leaves the visitor's saved choice untouched.

## Configuration

The server creates `config/mcwebview.json` on first launch. Edit the settings you need and run `/webview reload` as an operator. Keep tokens and webhook URLs out of shared configuration examples. Reloading leaves the existing file untouched, including its formatting and any unknown keys. If the file is unreadable, invalid or larger than 1 MiB, the dashboard falls back to loopback with admin access disabled. Repair the file and reload.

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
| `discordBotToken` | `""` | Bot token for relaying Discord messages into Minecraft. |
| `discordChannelId` | `""` | Discord channel to read for the relay. |
| `discordRelayToMinecraft` | `true` | Allow incoming messages when the bot and channel are configured. |

See [Incident capture](#incident-capture) and [Server alerts](#server-alerts) for performance thresholds.

## Discord

To split deliveries across Discord channels, set `discordChatWebhookUrl` for chat and activity, `discordEventWebhookUrl` for event notices, or `discordAlertWebhookUrl` for Server Ops alerts. Each blank value uses `discordWebhookUrl`. An invalid override disables that destination. The shared queue holds 64 messages. It serves alerts first, then notices and then chat. A full queue can evict only an older chat message.

For an alternative alert destination, set `alertJsonUrl` in the server configuration to a trusted HTTPS endpoint. The server posts `title` and `message` as JSON. Use a Gotify message endpoint or set `alertJsonTopic` to include a `topic` for an ntfy server. Keep the endpoint private. A nonblank value replaces Discord for alerts only, and a malformed destination blocks alert delivery. The same cooldown, mute and test controls apply.

The authenticated Community response retains up to 24 recent outcomes per lane in memory. Under `notifications.delivery`, event notices remain in `recent`. The `chat` and `alert` objects have separate counts and recent entries with fixed labels. Queue depth and capacity refer to the shared queue. Chat and alert entries omit message content, player names and destinations.

In **Server Ops → Community**, choose **Resend failed notice** and confirm to retry a rejected notice. Each rejected attempt can be retried once while the event and notification preferences still allow it. The option is unavailable after restart, when the entry expires, or when a timeout left delivery uncertain.

Set `discordWebhookUrl` to send server activity to Discord. Review the `discordSend` switches before enabling the webhook. Use `/webview discord test` to send a sample. For messages in the other direction, configure `discordBotToken` and `discordChannelId` and enable **Message Content Intent** for the bot.

### Event notifications

Set `discordWebhookUrl` in `config/mcwebview.json` and run `/webview reload`. Open **Server Ops → Community → Discord event notifications** to preview a sample. **Send test notification** queues that sample even when automatic notices are off. Demo Preview only simulates the test.

Enable the public Community panel and choose any of the three options. All start off and are saved per world.

- **Announcements** post when you publish an event or change its start time.
- **Reminders** queue once per scheduled start, 15 minutes beforehand or at the next check if the event is already within that window. Changing the start time resets the reminder.
- **Cancellations** post when you cancel a published event. Cancelling suppresses pending reminders and retries even if cancellation notices are off.

Event messages include the title, a Discord timestamp in the reader’s time zone, and an event link when a public HTTPS `publicUrl` is configured. They omit hunt clues and checkpoint details. Discord mentions are disabled.

Delivery is best effort. The server records queued reminders in `mcwebview-community.json` to prevent repeats after restart. A shutdown before delivery can lose a queued message. The webhook worker retries HTTP 429 and 5xx responses once for event notices. Run `./gradlew checkEventNotifications` to exercise delivery on loopback without contacting Discord.

## Commands

### Waypoints (`/pin`)

Available to players on the server (locking/unlocking and deleting locked pins require OP level `2`+):

- `/pin add <category> <name>` — Creates a waypoint at your current position and dimension (`category`: `base`, `portal`, `town`, `farm`, `poi`, `other`).
- `/pin area <category> <radius> <name>` — Creates a named circular district/area (`radius`: `16`–`2048` blocks).
- `/pin list` — Lists saved waypoints.
- `/pin remove <name>` — Deletes a waypoint by name (OP required if locked).
- `/pin lock <name>` — *(OP 2+)* Locks a waypoint so it cannot be edited or deleted from the web dashboard without `adminToken`.
- `/pin unlock <name>` — *(OP 2+)* Unlocks a previously locked waypoint.

### Tours (`/tour`)

- `/tour list` lists events and their IDs.
- `/tour join <event>` enrols you by title or ID. Use the ID if titles repeat.
- `/tour status [event]` shows your progress.
- `/tour leave <event>` removes your enrolment and progress for that event.
- `/tour share <event>` allows your name and completion status to appear in a recap. Use `/tour unshare <event>` to withdraw consent.

### Server administration (`/webview`)

Requires OP permission level `2` (Gamemaster) or higher:

- `/webview status` — Shows the HTTP server address, terrain status, rendered region count, queued chunks, saved pin count, and Discord webhook status.
- `/webview reload` — Reloads `config/mcwebview.json` (including Discord webhook settings) and restarts the HTTP server without restarting Minecraft.
- `/webview discord test` — Sends a test embed to the Discord chat destination.
- `/webview render [radiusChunks]` — Gently renders already-generated chunks within `radiusChunks` (`1`–`128`, default `16`) around the executor/spawn without generating new unexplored terrain.
- `/webview render world` — Scans `region/*.mca` headers in the current dimension and queues all already-generated chunks for C2ME-safe rendering.
- `/webview render reset` — Queues a background reset of the current dimension and a fresh scan of explored chunks.
- `/webview render stop` — Clears queued work and pauses rendering across restarts. Start a render to resume.

## Community

Open **Community** in Server Ops to write drafts, publish announcements, set an optional expiry, and feature existing atlas collections. The public map's **Community** panel is off by default. After an operator enables it, visitors can see published, unexpired announcements and open featured collections on the atlas. Drafts and expired announcements remain in Server Ops.

Schedule events in **Server Ops → Community** against an existing named area or an ordered atlas route (2–20 stops). Events start as private drafts until published, and support rescheduling, cancellation, and two-step deletion. Published events appear in the public map's **Community** panel (when Community is enabled) with localized start/end times and time zone abbreviation, status (`Scheduled`, `Live now`, `Ended`, `Cancelled`), destination summary, **View on map** (focusing the area or loading the route read-only), and **Copy link** (`/?event=<id>`). Cancelled events remain visible publicly so shared links reflect updates.

Scheduled events accept early enrolment. Check-ins count while the event is live and Community is enabled. Players can still use an event ID to leave or withdraw consent when the panel is off. See [Run your first event](first-event.md) for tours, scavenger hunts and check-ins.

### Event recaps

Give a published event an end time. Once it ends, open **Server Ops → Community** and choose **Publish recap**. The public Community panel must be enabled. Attendance is the number of players still enrolled, including anyone who joined without checking in. Completions count players who reached every required stop. Ended events stop accepting new joins and check-ins.

**Copy recap link** shares the event and opens its route or area on the map. Hunt links keep unreleased checkpoints hidden. Editing an event withdraws its recap. **Withdraw recap** removes the recap from that link and resets the organiser’s names option. The event itself and its existing aggregate counts remain public.

Names are off by default. To show a player’s name and completion status, the organiser must select **Include consenting names** and that player must run `/tour share <event>` in Minecraft. Use the event ID or title. Players can run `/tour unshare <event>` after the event ends. These choices are per event and survive server restarts. Public recaps omit player IDs, check-in times and personal checklists.

Run `./gradlew checkEventRecaps` to test publishing, consent, restart and withdrawal. The standard build also runs this check.

## Community storage

Open **Server Ops → Community** to check the 50 event slots, Community file usage (1 MiB), tour progress usage (2 MiB) and write status. The read-only card flags files at 90% of capacity. Each orphaned group represents one deleted or missing event with saved progress, regardless of player count. Cancelling an event keeps the event and its progress linked.

The authenticated `/api/admin/community` response includes aggregate `storageHealth` values. Sizes and write status reflect the last load or save attempt. Refreshing the card never rereads or changes world files. **Not created** is normal before the first save. A valid empty JSON object (`{}`) shows **Ready**. An empty or damaged file can block writes and leave counts **Unknown**.

### Review and clear old records

Open **Server Ops → Community → Review and clear old records** to preview expired announcements and saved progress for deleted events. Each record shows its count and estimated space. Select the records to remove and confirm. Cleanup is manual. Back up the world before clearing records.

Clearing an expired announcement removes it from the Community file. Clearing progress removes only saved progress whose event no longer exists; progress for cancelled events is kept because those events can reopen. The preview never lists progress as orphaned when the Community file could not be loaded.

The authenticated `/api/admin/community` response includes a `clearPreview` summary, and the `clearRecords` action only applies a preview that has not changed since it was shown. Run `./gradlew checkCommunityClear` to test previewing, stale-preview rejection, clearing, failed saves and recovery. The standard build also runs this check.

## Backups and recovery

Stop the server and back up the world and `config/` directory before replacing the mod JAR. Keep pins, collections, portal pairs, Community and progress files together so links and saved progress stay consistent. After restarting, run `/webview status` and check the storage card in **Server Ops → Community**.

If a file fails to load, stop the server and copy both `mcwebview-community.json` and `mcwebview-tour-progress.json` from the world folder if present. Keep those copies separate. Restore the affected file from a known-good backup within its limit, restart and check the card again. For a failed save, check free space and permissions before retrying.

To roll back, stop the server and replace the JAR with the previous build. If you also need to restore the matching world and configuration, preserve the current files first. Restoring a world backup loses changes made since that backup.

## Server Ops

Open `/admin` for Overview, Performance, Players, Rendering, Portal pairs, Community and Experiments. In **Demo Preview**, choose **Investigate a slowdown** to follow a low-TPS alert through the incident timeline and the reduced render budget. **Show recovery** advances the same scenario until TPS and rendering return to normal. The walkthrough uses simulated data.

All Server Ops experiments remain opt-in. Upgrading preserves the switches already saved by the server. A new installation leaves automation and Webhook alert delivery off. To investigate lag without changing server behaviour, first enable **Incident capture**, **Server alerts → Low TPS**, and **Adaptive rendering**. The Rendering panel will show what the throttle would do. Enable **Automatic throttling** or **Webhook notifications** individually when you want to apply them.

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

### Server tuning

In **Server Ops → Experiments → Server tuning**, adjust the TPS, heap, render stall, incident and Discord cooldown settings. **Save tuning** applies the changes immediately. Alert and capture rules still require their respective experiments. Another operator saving first will cause a revision conflict. Review the refreshed values before trying again.

The server saves overrides in `config/mcwebview-tuning.json`. Settings that match the configured defaults inherit future config changes. The last 24 edits show the time and changed values only. A damaged file leaves the panel read-only. Back it up and repair it before reloading.

**Prometheus** starts off. Once enabled, scrape `/api/admin/metrics?format=prom` with the same `X-Admin-Token` header as other admin requests. The text response includes TPS, tick duration in seconds, heap sizes in bytes, online count, loaded chunks and queued chunks. It contains no labels or player identifiers.

### Extended history

Open **/admin → Experiments** and turn on **Extended history**. Under **Performance**, choose **10 min**, **1 hour** or **24 hours**. Hover over a chart to compare TPS, MSPT, heap usage, online players, loaded chunks and queued chunks at the same time. Breaks in the lines show restarts or missing samples.

The experiment starts off. When enabled, the server saves one snapshot per minute in `config/mcwebview-history-v1.bin`, a circular file with 1,440 slots (64,800 bytes). Longer views fill as samples arrive. Disabling the experiment stops writes and hides stored history. Existing records remain on disk until overwritten, and the minute charts exclude records older than 24 hours. The standard ten-minute view stays available.

For a longer view, also enable hourly averages in **Server tuning**. The **7 days** chart shows one mean per UTC hour, including the partial current hour, using samples taken while both options are enabled. The server keeps up to 168 hours in `config/mcwebview-hourly.json`.

### Incident capture

Enable **Incident capture** in **/admin → Experiments** and open **Performance → Lag incidents**. By default, capture starts when sampled MSPT stays above 50 ms for at least 15 seconds. Set `incidentThresholdMs` (10–1000) and `incidentSustainSeconds` (5–120) in `config/mcwebview.json` and run `/webview reload` to change the trigger.

The timeline shows up to 30 seconds of context before the slowdown and ends after about 30 seconds without another high sample. It aligns MSPT and TPS with player join counts, net loaded-chunk changes, render queue depth and sampled render batch size. These measurements help identify coincidences. Incident capture defaults to off, works without Extended history and keeps up to 12 completed reports in memory. The detailed timeline clears on disable, reload or restart. The server saves the 12 most recent incident summaries (start time, last high sample and peak MSPT) in `config/mcwebview-incidents.json` every 15 seconds when changed and on clean shutdown. Re-enabling capture restores those summaries.

### Chunk activity

Enable **Chunk activity overlay** in **/admin → Experiments**, then choose **Recent activity** in the Performance heatmap. Select a dimension and click an area or use the inspection menu to see its chunk coordinates and event counts. Pink marks chunks with at least two loads and two unloads in the last five minutes. Nearby chunks are grouped when individual cells are too small to inspect.

The overlay starts off and records up to 32,768 events in memory across all dimensions. It shows up to 4,096 active chunks per dimension, prioritising chunks with the most events if the limit is reached. It counts chunk transitions and does not measure CPU time. Disabling or reloading clears the buffer. Viewing the overlay does not load or generate terrain.

### Adaptive rendering

Turn on **Adaptive rendering** under **Experiments** to see the suggested limit in **Rendering**. Enable **Automatic throttling** separately to apply it. At 55 MSPT or higher for 10 seconds, the suggested budget drops to half of `maxChunksPerTick`, rounded down. A normal budget of one chunk per tick drops to zero. At 45 MSPT or lower for 20 seconds, recovery adds one chunk per tick to the budget every five seconds until it returns to normal. The experiment adjusts the budget for existing work.

To update one tile, open **Server Ops → Rendering**, select the dimension and use **Refresh single region**. Each region spans 512 × 512 blocks. Divide each block coordinate by 512 and round down. For example, X = −1 and Z = 520 correspond to region (−1, 1). The refresh uses the normal chunk and tick budgets. The existing tile stays visible while work is queued.

**Stop Queue** and `/webview render stop` clear pending work and pause rendering for the world, including after restart. An operator can resume by starting a render. The pause takes priority over all adaptive settings. Previously rendered tiles remain available.

### Server alerts

Enable **Server alerts** in **/admin → Experiments** and choose the rules you want. **Overview** shows active alerts and the last 24 alert or recovery events for the current session.

| Rule | Default trigger | Config keys in `config/mcwebview.json` |
| --- | --- | --- |
| Low TPS | Below 18 TPS for 30 seconds | `alertTpsThreshold`, `alertTpsSeconds` |
| High heap usage | At least 90% of the JVM heap for 60 seconds | `alertHeapPercent`, `alertHeapSeconds` |
| Stalled render | An active render batch produces no output for 120 seconds | `alertRenderStallSeconds` |

Run `/webview reload` after changing thresholds. Operator pauses and a zero adaptive budget are excluded from stall detection. Alerts and webhook delivery are off by default. With a configured webhook, turn on **Webhook notifications** separately and use **Preview test alert** and **Send Test Alert** to verify delivery. The server queues one alert and at most one recovery per incident, with a per-rule cooldown that defaults to 300 seconds (`alertDiscordCooldownSeconds`). **Maintenance mute** keeps the local event log active and suppresses outbound alerts and tests. Missed messages are not sent later.

### Player session timeline

Enable **Player session timeline** in **/admin → Experiments**, then choose an online player under **Players**. The two charts show ping and server MSPT on the same time axis. Hover to compare both values at a sample. Purple guides mark dimension changes. Higher ping with stable MSPT can point to a player-specific connection issue. Both charts rising together can warrant checking server load.

The experiment is off by default. It holds up to 120 samples from the last ten minutes and 32 dimension changes per tracked connection, with a cap of 512 live sessions. A join observed during tracking shows the connection time. Players already online when tracking starts show the first observation time. Disconnecting, disabling the experiment or reloading clears the relevant records. The public map does not receive session data.

### Server checks

Open **Server Ops → Overview → Server checks** and select **Run checks**. The report shows the running Minecraft, Java and MC WebView versions, plus the latest status recorded when each data file was opened or saved. Checks run on demand. Demo Preview uses local examples.

| File | Location | Limit |
| --- | --- | --- |
| `mcwebview-pins.json` | World | 8 MiB |
| `mcwebview-collections.json` | World | 4 MiB |
| `mcwebview-portal-pairs.json` | World | 512 KiB |
| `mcwebview-community.json` | World | 1 MiB |
| `mcwebview-tour-progress.json` | World | 2 MiB |
| `mcwebview-experiments.json` | Config | 256 KiB |
| `mcwebview-lastseen.json` | World | 4 MiB |
| `mcwebview-activity.jsonl` | World | 1 MiB |

Select **Download backup** in **Server checks** to save a redacted World Atlas ZIP (`manifest.json` plus the allowlisted world and experiment data files; `config/mcwebview.json`, tokens, webhooks and host paths are excluded). **Not created** is normal before the first save. For an unreadable or oversized file, stop the server, preserve the original and restore a known-good copy. For a read-only file or failed save, check permissions on both the file and its parent folder, then check free space. Restart after repairs and run the checks again. The last-seen writer groups updates for up to half a second and flushes the 50 most recent records on clean shutdown.

#### Optional management discovery

The map and Server Ops work with discovery off. On a dedicated server already running the [Minecraft Server Management Protocol](https://feedback.minecraft.net/hc/en-us/articles/39966147272589-Minecraft-Java-Edition-1-21-9-The-Copper-Age), you can inspect the available methods and notification types. Keep management bound to loopback, enable TLS and use a certificate trusted by the server JVM for the configured host.

Set these two environment variables for the server process and restart it.

| Variable | Value |
| --- | --- |
| `MCWEBVIEW_MANAGEMENT_URL` | A `wss` URL with an explicit port, such as `wss://localhost:25585`. Use the actual management port. Only `localhost`, `127.0.0.1` and `[::1]` are accepted. |
| `MCWEBVIEW_MANAGEMENT_SECRET` | The matching 40-character alphanumeric management secret, supplied privately to the process. Keep it out of links, the browser, project files and shared logs. |

Each check opens a short-lived connection and sends only `rpc.discover`. Expand **Management connected** to inspect the returned names. No console commands or subscriptions are sent. If authentication fails, verify that the secrets match. For TLS errors, check the certificate name, expiry and JVM trust store. Leave the URL unset to disable discovery.

### Diagnostic export

Enable **Diagnostic export** under **/admin → Experiments**, then open **Overview**. Choose server metrics, incident summaries, or experiment states and select **Preview report**. **Download JSON** saves the exact preview to your device. Incident summaries are available when Incident capture is enabled. Server metrics use the existing ten-minute sample window.

Reports omit credentials, full configuration, chat, local paths, player identifiers, dimension activity, and exact coordinates. The export does not generate a file on the server or send the report to another service. Demo Preview generates a report from simulated data.

## HTTP API

Requests to `/api/admin/*` require the configured `X-Admin-Token` header. A blank `adminToken` disables live admin access.

### Map and waypoints

- `GET /api/status` — Live JSON snapshot of server info, TPS/MSPT, online players (with optional `voice` state when Simple Voice Chat is active), `voiceChatAvailable`, available terrain tile revisions (`tiles[dimension]["rx,rz"] = revisionMs`), `pins`, `pinsEnabled`, `activity`, `activityEnabled`, and `leaderboards` (`playtime`, `distance`, `deaths`).
- `GET /api/tiles?dim=<dimension>&rx=<tileX>&rz=<tileZ>[&v=<rev>][&layer=terrain|elevation|biome][&scale=1|4|16]` returns a PNG. The default terrain tile still covers one 512 × 512 block region. At scale 4 or 16, divide each region coordinate by the scale and round down to find its overview tile. Each overview tile covers a square of `512 × scale` blocks. Terrain and elevation PNGs are 512 × 512 pixels. Biome PNGs are 128 × 128 pixels.
- **Layers → Biome Map** colors saved biome cells and leaves gaps where metadata is missing. Use the map's biome readout to identify the biome at a point. Biome and overview tiles are assembled from saved data while rendering is paused. A cold build can return HTTP 503 when the tile builders are busy. The map retries automatically.
- `GET /api/coverage?dim=<dimension>&minRx=<rx>&maxRx=<rx>&minRz=<rz>&maxRz=<rz>` — Returns cached and queued tile coordinates in a window of up to 16 × 16 tiles. Also reports whether the dimension has any cached tiles and whether the queue read was truncated. The endpoint is available when terrain is enabled.
- `GET /api/avatar?uuid=<uuid>[&name=<name>][&v=<rev>]` — Returns the player's cached `64x64` PNG head (face + hat overlay) rendered server-side from their in-game `GameProfile` skin texture (or Mojang session fallback for offline leaderboard players).
- `GET /api/inspect?dim=<dimension>&x=<worldX>&z=<worldZ>` — Returns `{ x, z, y, biome }` from the cached terrain region buffer without blocking the server thread.
- `GET /api/pins[?dim=<dimension>]` — Returns all saved waypoint pins (optionally filtered by dimension).
- `POST /api/pins` — Creates a new waypoint pin (`{ name, category, dimension, x, y, z, note, color, createdBy }`), returning `201 Created` with the created pin JSON.
- `GET /api/collections` lists collections and their waypoint IDs. Use `POST` to create and `PUT ?id=<id>` to update with `{name, pinIds}`. `DELETE ?id=<id>` removes only the collection. The world supports up to 48 collections with up to 500 places each.
- `PUT /api/pins?id=<id>` — Updates an existing pin (`200 OK`), or `403 Forbidden` if locked (unless a matching `X-Admin-Token` header is provided).
- `DELETE /api/pins?id=<id>` — Deletes a pin (`200 OK` with `{"deleted":true,"id":"..."}`), or `403 Forbidden` if locked.

### Community endpoints

- `GET /api/community` returns the public Community panel, including published events when enabled.
- `GET /api/admin/community` includes drafts, storage health and the cleanup preview. Use `POST` for Community actions.
- `GET /api/admin/tour-progress?eventId=<id>` returns participant checklists for an event.

### Administration endpoints

- `GET /api/stream` sends public `status` snapshots to up to 64 clients.
- `GET /api/admin/replay?kind=tour&eventId=<id>` downloads a published, ended recap as a redacted JSON attachment. Use `kind=incident&incident=<index>` for a zero-based index into the most recent incident reports. Both require `X-Admin-Token` and return `Cache-Control: no-store`. Incident capture must be enabled to export incident reports.
- `GET /api/admin/stream` sends redacted `admin` snapshots containing `{metrics, players}` to up to 16 clients. Supply `X-Admin-Token` in a header. Query parameters cannot authenticate this request.
- Both endpoints use `text/event-stream` and send a keepalive comment after 15 seconds of silence. Every connection starts with a full snapshot. Clients that send `Accept: text/event-stream; profile=delta` may also receive `status-delta` or `admin-delta` events. Replace each supplied top-level field in full, including arrays, objects and null values. A full event replaces the entire snapshot. Discard the old snapshot on reconnect.
- The dashboard falls back to polling if a proxy blocks or stalls the stream. It retries after 30 seconds and keeps polling until a valid snapshot arrives. Disable proxy buffering for both stream paths. The server only offers gzip for JavaScript and CSS.
- `GET /api/admin/doctor` requires admin authentication. Returns runtime versions, redacted storage metadata and optional management discovery results. An overlapping check returns HTTP 429. The response excludes file contents, host paths, management URLs and credentials.
- `GET /api/admin/backup` requires admin authentication. Returns a redacted World Atlas ZIP archive (`application/zip`, `Cache-Control: no-store`) containing `manifest.json` and the allowlisted world/experiment files, strictly excluding `config/mcwebview.json`, tokens, webhooks and host paths.
- In-game tour commands also include `/tour hint [event]` (spoiler-free next stop or active hunt clue) and `/tour compass [on|actionbar|bossbar|off]` (live ActionBar or optional BossBar guidance).

- `GET /api/admin/access` lists player access settings. Use `POST` to manage the whitelist and bans.
- `GET /api/admin/portal-pairs` lists pairs and eligible portal waypoints. `POST` pairs `{overworldId, netherId}`, and `DELETE ?id=<id>` removes the pair.
- `GET /admin` — Separate Admin & Server Ops Panel UI (requires `adminToken` configured in `config/mcwebview.json`, or use offline Demo Preview).
- `GET /api/admin/metrics[?dim=<dimension>]` — Returns 10-minute TPS/MSPT/RAM/loaded-chunk history, render queue stats, and per-dimension loaded chunk coordinates (`503` if `adminToken` is blank, `401` if invalid).
- `GET /api/admin/players` — Returns detailed online player telemetry (coords, health, food, XP, gamemode, ping, mainhand/offhand, armor).
- `GET /api/admin/player-session?uuid=<player-uuid>` requires the Session timeline experiment. Returns ping and MSPT samples and dimension changes for a tracked live session. Returns `404` when the session is unavailable.
- `GET /api/admin/diagnostics?sections=metrics,incidents,experiments` requires the Diagnostic export experiment. Returns a JSON report with the selected sections. Incident summaries are omitted if Incident capture is disabled.
- `GET /api/admin/tuning` returns settings, revision, write availability and recent changes. Authenticated `POST` accepts `{"revision":0,"values":{"alertTpsThreshold":17}}` with the current revision. A stale revision returns `409`.
- `GET /api/admin/history?range=1h`, `?range=24h` or `?range=7d` returns timestamped snapshots with a `gap` flag for breaks in sampling. It returns `403` when disabled. Enable it by posting `{"id":"extendedHistory","enabled":true}` to `/api/admin/experiments`.
- `GET /api/admin/incidents` returns the trigger settings and captured timelines. It returns `403` when Incident capture is disabled. Enable it by posting `{"id":"incidentCapture","enabled":true}` to `/api/admin/experiments`.
- `GET /api/admin/chunk-activity?dim=minecraft:overworld` returns load and unload counts by chunk, the window length and a flag indicating whether the limits affected the results. It returns `403` when the overlay is disabled.
- `POST /api/admin/render` — Starts a radius scan (`{ action: "start", dimension, x, z, radiusChunks }`), scans all already-generated `region/*.mca` chunks in a dimension (`{ action: "world", dimension }`), resets & re-renders a dimension's cached tiles (`{ action: "reset", dimension }`), refreshes one region (`{ action: "region", dimension, rx, rz }`), or stops (`{ action: "stop" }`) terrain rendering. Region coordinates must be integers between −58594 and 58593. Region and reset requests return HTTP 202 with `queued: true` on acceptance. Check render progress for completion. HTTP 409 indicates a busy or unavailable renderer. A region refresh also returns 409 while paused. A full reset resumes rendering.
- `GET /api/admin/experiments` and `POST /api/admin/experiments` manage experimental features. Send `{"id":"tickBudget","enabled":true}` to enable the summary, or `{"id":"all","enabled":false}` to disable all experiments. Experiments default to off. The server saves enabled settings and the last 20 changes in `config/mcwebview-experiments.json`. Other admin tabs pick up changes on their next poll. Demo switches affect only the current page. If the file cannot be read, experiments stay unavailable until the file is repaired and the mod reloaded.
- `POST /api/admin/discord/test` — Queues a test embed to the Discord chat destination.
- `POST /api/admin/alerts/test` requires Webhook alert delivery to be enabled and maintenance mute to be off. Queues a test alert at most once every 30 seconds.
