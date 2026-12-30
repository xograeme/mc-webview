# Release Testing — v2.4.3 (Unified storage health, atomic persistence, tour compass & redacted backups)

Validated release-testing record for **v2.4.3 · Unified storage health, atomic persistence & in-game tour compass**. Adds debounced off-Netty persistence for `LastSeenStore` (`mcwebview-lastseen.json`) and `ActivityTracker` (`mcwebview-activity.jsonl`, 500-event ring), atomic `WebViewConfig` loading, unified storage health & on-demand server checks (`GET /api/admin/doctor` + `ManagementDiscovery`), one-click redacted World Atlas ZIP backups (`GET /api/admin/backup` + `WorldAtlasBackup` strictly excluding config, tokens, webhooks, and host paths), single spoiler-free clue-reveal projection (`CommunityHub.playerChecklist` + `TourChecklist`), extracted `ModCommands` adapter, and live in-game Tour/Hunt ActionBar & optional BossBar compass (`TourCompassManager` + `/tour hint` + `/tour compass`).

Local candidate built on Java 21 with candidate JAR `build/libs/mc-webview-2.4.3.jar` (SHA-256 `6f851d89f0024ae4900a29b945fb1a2eea0e0091e8b4f2cee65ef7df1178c2a8`). No production world or external Discord webhook was used.

## Build and integration

- **Passed** — `./gradlew build --offline --no-daemon --console=plain` producing `build/libs/mc-webview-2.4.3.jar` (SHA-256 `6f851d89f0024ae4900a29b945fb1a2eea0e0091e8b4f2cee65ef7df1178c2a8`), running `90` JUnit 5 tests (`ActivityTrackerTest`, `TourChecklistTest`, `WorldAtlasBackupTest`, `ServerChecksTest`, `StorageHealthTest`, `LastSeenStoreTest`, `ManagementDiscoveryTest`, `WebViewConfigTest`, plus existing suites), all 12 Java integration checks, and `:checkWebUnitTests` (`21/21` Node unit tests in `107.9 ms`).
- **Passed** — `node scripts/verify-hygiene.mjs` (`4 JS files, 4 CSS files, 120 tracked files scanned`, exit `0`) and `git diff --check` clean.
- **Passed** — `node scripts/smoke-demo-preview.mjs --require-browser` (`9/9` scenarios in `7,818 ms`, including Server checks + simulated backup download at `1280px`, `390px`, and `320px`, `0` `/api/` requests, zero overflow, zero JS errors).

## Ship-check table

| # | Requirement | Observed result |
| --- | --- | --- |
| 1 | Single clue-reveal authority (`CommunityHub.playerChecklist`) across public event JSON, check-ins, `/tour status`, `/tour hint`, and ActionBar/BossBar compass for two players at different stages of a sequential cross-dimension hunt | **Passed** — `TourChecklistTest` verified two players at different stages of an Overworld + Nether sequential hunt never see locked clues or hidden pin coordinates/bearings in checklist, hint, or compass; live isolated Fabric `1.21.11` `/api/community` confirmed spoiler-free `firstClue` + empty `routePinIds`/`clues`. |
| 2 | Unified storage health across all 8 data files (`pins`, `collections`, `portals`, `community`, `progress`, `experiments`, `lastSeen`, `activity`), corrupt `mcwebview-pins.json` and read-only handling without leaking host paths | **Passed** — `StorageHealthTest`, `ServerChecksTest`, `LastSeenStoreTest`, `WebViewConfigTest`, and isolated Fabric `1.21.11` confirmed `/api/admin/doctor` enforces `401`/`405`, reports all 8 stores, detects corrupted `mcwebview-pins.json` as `unreadable` / `writable: false`, and redacts all tokens, webhooks, and host paths. |
| 3 | One-click redacted World Atlas backup archive (`GET /api/admin/backup` + `/admin` UI) strictly excluding `config/mcwebview.json`, tokens, webhook URLs, symlinks, and host paths | **Passed** — `WorldAtlasBackupTest`, `ServerChecksTest`, Demo Preview smoke (`0` `/api/` calls), and isolated Fabric `1.21.11` + headless Chrome verified `401`/`405`, `application/zip` + `Cache-Control: no-store`, valid `manifest.json` + allowlisted world files, zero secrets/webhooks/host paths in ZIP entries, and zero overflow at `1280/390/320`. |
| 4 | Cross-restart Activity Feed persistence (`mcwebview-activity.jsonl`, 500-event ring) via debounced off-Netty writes | **Passed** — `ActivityTrackerTest` (5 tests: reload ordering, monotonic IDs, 500-event cap, malformed line resilience, 1 MiB byte trimming, health states) and two-boot isolated Fabric `1.21.11` test confirmed Activity Feed events survived clean server restart. |

## Recovery and rollback

`v2.4.3` adds one optional world-root ring file (`mcwebview-activity.jsonl`) and keeps all existing world JSON files and `config/mcwebview.json` backward-compatible with `v2.4.2`.

1. **Backup (stopped server or one-click):** Use **Server Ops → Server checks → Download backup** for a redacted World Atlas ZIP, or stop the server (`/stop`) and back up the full world directory, `server.properties`, and `config/mcwebview.json` together (keeping `adminToken` and webhook URLs in protected backup storage).
2. **Restore (stopped server):** Stop the server, preserve the current files in a separate folder for inspection, copy the verified backup files into place, and restart. Run **Server checks** in `/admin` to verify all storage files report `Ready` and `Writable`.
3. **Rollback to v2.4.2:** Stop the server, replace `mc-webview-2.4.3.jar` with `mc-webview-2.4.2.jar` (keeping only one JAR in `mods/`), and restart. `mcwebview-activity.jsonl` is safely ignored by `v2.4.2`.
