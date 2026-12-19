# MC WebView roadmap · v1.8.1 to v1.9.0

Proposed release order following v1.8.0. Each release has a check to run before shipping. Features and thresholds are proposals, with no fixed release dates.

## v1.8.1 · Fog of war

Give the empty space around rendered terrain a distinct look. At world scale, the island of mapped terrain should appear to emerge from banks of dark, blocky mist.

- Replace the diagonal hatching with broad, overlapping pixel clouds. Use a subdued blue-grey in the Overworld, ember tones in the Nether and muted violet in the End. Fall back to the dimension background colour for custom worlds.
- Keep the mist static and anchored to world coordinates. Use a cached texture behind terrain and a narrow, lighter fringe on the unmapped side of the boundary. Preserve the optional grid, coordinates, pins and labels.
- Reveal terrain as tiles arrive. Treat absent map data as **uncharted**. It says nothing about whether a chunk is currently loaded on the server. Give failed requests a separate retry indicator.
- Add **Layers → Uncharted style → Mist / Classic**. Default to Mist and remember the choice locally. Use only map data already available to the browser.

**Ship check** — Compare the same zoomed-out view before and after. Check interior gaps, a completely unmapped dimension, slow tile arrivals, grid off and rapid pan/zoom. Look for seams, flashes, obscured terrain and extra tile requests.

## v1.8.2 · Server Ops and Experiments

Organise `/admin` into Overview, Performance, Players, Rendering and Experiments. Retain the existing graphs, loaded-chunk heatmap, player inspector, render controls, Discord test and offline demo. Show data freshness on Overview.

Introduce the experiment controls used by every subsequent release.

- Start each experiment **off**, including on upgrades. Show purpose, expected cost, data retention, dependencies, restart requirements and current running state beside each switch.
- Persist settings on the server. Require admin authentication for reads and changes. Keep the demo isolated and label simulated data.
- Provide **Disable all experiments**. Stop experimental work, cancel pending actions and restore standard behaviour while preserving manual operator choices. Keep a bounded history of setting changes without tokens or webhook URLs.
- When a dependency is off, explain what is unavailable. Never silently enable another experiment.

**Ship check** — Upgrade a v1.8.0 configuration, toggle one feature, restart, verify persistence from a second browser and disable everything. Confirm unauthenticated requests cannot inspect or change settings.

## v1.8.3 · Performance history

**Experiment — Extended history.** Add one-hour and 24-hour views for TPS, MSPT, memory, player count, loaded chunks and render queue depth. Store downsampled samples in a bounded local history. Show gaps across restarts and keep the existing ten-minute view available with the experiment off.

**Ship check** — Replay a full day of samples, verify retention limits and confirm disabling stops extra writes.

## v1.8.4 · Investigate lag spikes

**Experiment — Incident capture.** When MSPT exceeds a configurable threshold for a sustained period, save a short window before and after the event. Align player joins, loaded chunk changes and render jobs on a single timeline. Show which events coincided with the spike and leave the cause open. Use a small memory buffer so extended history is optional.

**Ship check** — Simulate a brief hiccup and a sustained slowdown. Only the sustained slowdown should create an incident. Merge overlapping triggers and cap stored incidents.

## v1.8.5 · Chunk activity

**Experiment — Chunk activity overlay.** Extend the existing heatmap with recent loads, unloads and chunks that repeatedly cycle between states. Click a cluster to see the dimension, coordinates, counts and time window. Label these as activity counts, since they do not measure per-chunk CPU time.

**Ship check** — Replay a player travelling out and back, check dimension isolation and verify that viewing a cluster never loads chunks.

## v1.8.6 · Render protection

**Experiment — Adaptive rendering.** Offer an observe-only mode that shows when MC WebView would slow background rendering. Allow operators to opt into automatic throttling separately. Reduce work during sustained high MSPT and gradually resume after a healthy interval. Display the current limit and reason in Rendering.

**Ship check** — Replay fluctuating load and verify that the rate stays stable. A manual stop must survive recovery, disabling the experiment and restart. Never initiate a new scan or reset tiles automatically.

## v1.8.7 · Alerts

**Experiment — Server alerts.** Add independently selectable rules for sustained low TPS, high memory use and stalled render jobs. Show alerts and recoveries in the panel. Make Discord delivery a separate opt-in using the configured webhook, with preview, test, cooldown and maintenance mute.

**Ship check** — Verify one notification and one recovery per incident. Confirm muted, disabled and demo modes send nothing.

## v1.8.8 · Player diagnostics

**Experiment — Session timeline.** Expand player inspection with ping trends, dimension changes and connection times for the current session. Align them with server MSPT to help distinguish one player's connection issues from a server-wide slowdown. Keep the extra data in memory, admin-only, and clear it on disconnect or disable.

**Ship check** — Simulate one high-ping player on a healthy server, then a server-wide stall. Verify session data never appears in the public map API.

## v1.8.9 · Diagnostics and release testing

**Experiment — Diagnostic export.** Preview and download a local report containing selected metrics, incident summaries and experiment states. Use an explicit field allowlist. Exclude secrets, local paths, chat, player identifiers and exact coordinates. Include only data available from enabled features.

**Ship check** — Inspect the exported file using test data containing sensitive values. Run upgrade, restart, permission and disable-all tests. Compare tick time, memory and disk use against v1.8.0 with experiments off and with all enabled.

## v1.9.0 · Server Ops release

Ship the reorganised panel, experiment controls, documentation and demo scenarios together. Demonstrate a complete investigation from a low-TPS alert through the incident timeline to a render throttle and recovery.

Promote individual experiments only after live-server testing confirms useful results, bounded resource use and reliable shutdown. Keep unproven features labelled experimental. Preserve existing choices on upgrade and leave new automation and external notifications off by default.

**Release gate** — Verify a direct upgrade from v1.8.0 and an upgrade with saved experiment settings. Publish measured overhead, known limitations, configuration examples and rollback instructions.
