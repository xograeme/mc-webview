# v2.1.0 Community & Events release gate

**Result — passed on the local candidate.** The JAR tested was `mc-webview-2.1.0.jar` with SHA-256 `44ecc70097186dc1ba68b60a5752e7f8a21bd339d27bb4f848ee2265d6e0b62a`. This identifies the local build. A future release workflow produces its own artifact and checksum.

## Reproduce the automated checks

Run `./gradlew build checkEventNotifications --no-daemon` from the repository root. On Windows use `gradlew.bat`. The build includes `checkCommunityRelease` and `checkEventRecaps`. The additional notification task uses an ephemeral loopback webhook. All three passed with cached dependencies in offline mode. Node syntax checks passed for the public and admin scripts.

## Rehearsal results

The tests used isolated Minecraft 1.21.11 worlds, Fabric Loader 0.19.5, Fabric API 0.141.4 and Java 25. The build targets Java 21. Terrain rendering was disabled. Two offline protocol clients joined a loopback server. Server teleports placed them inside actual checkpoint radii. No production data or Discord service was used.

| Check | Observed result |
| --- | --- |
| Access | Without an admin token, admin Community reads, writes and progress reads returned 503. Missing or incorrect credentials on a configured server returned 401. Ordinary players used their own tour commands. |
| Initial state | Public Community and all three Discord event options started off. A test send without a configured webhook was rejected. |
| Announcements and collections | A draft stayed private. Publishing exposed it. Both manual and timed expiry hid announcements while keeping operator records. A featured collection appeared on the map API. |
| Schedule and cancel | The same link displayed different local times in New York and Tokyo for the same instant. A player joined early and received no early check-in. Rescheduling into the live window allowed the visit. Cancellation updated the open link and blocked new enrollment and recap publication. |
| Disable and resume | With Community off, the public event list was empty, joining failed and an enrolled player in an area did not check in. Re-enabling Community allowed the check-in. |
| Play and reconnect | Both clients visited the Overworld stop of a route and a sequential hunt. After disconnect and restart, one reached the Nether stop while the other remained at stage one. A late visit after the end did not change completion totals. The public hunt omitted the later clue and checkpoint IDs. |
| Recaps | Each event showed two enrolled and one completed. Names required both permissions. Opt-ins were per event and survived a second restart. Withdrawal, ambiguous titles, ID-based revocation with Community off and recap removal on edit passed. |
| Notifications | Loopback checks covered publish, reschedule, one reminder per scheduled start, restart deduplication, cancellation during retry, HTTP 429 and 503 retries, and disabled mentions. |
| Browsers | Headless Edge passed public links and admin recap controls in live and demo modes at 1280, 390 and 320 CSS pixels. With networking disabled, local HTML passed the three-step walkthrough and the admin draft, publish, cancel and simulated notification flow with zero API calls. Mobile widths were emulated. |

## Upgrade and rollback rehearsal

Each baseline came from the corresponding GitHub release. Both downloaded JARs matched their published SHA-256 digests. Each server created its own world and saved two portal pins. A stopped-server backup supplied the input for a direct upgrade and a separate restore.

| Starting version | Upgrade to v2.1.0 | Restore on the original JAR |
| --- | --- | --- |
| v1.9.0 | Both pins and their file contents matched. The previously absent collection and portal pair lists were empty. | The saved world reopened and both pins matched. |
| v2.0.0 | Both pins, one collection and one confirmed portal pair matched by API and file bytes. | The original world reopened with the same pins, collection and pair. |

Both upgrades preserved the test server title and disabled terrain setting. Community and notification switches remained off until explicitly changed. Each upgraded world accepted a new announcement. Neither restored world contained the later Community data.

## Retention and privacy

- The world file `mcwebview-community.json` stores announcements, featured collection references, event definitions, recap choices and reminder history. Expired announcements remain available to operators. Cancellation preserves the event and its progress. Removing a recap keeps the enrollment totals.
- `mcwebview-tour-progress.json` stores enrollment, player IDs, names, check-ins, completion times and per-event consent. These records have no automatic age limit. Deleting an event does **not** erase its progress. Keep the event ID so players can use `/tour leave <id>` to remove their own record. This worked after cancellation and deletion. Removing the last enrollment removed the event from progress storage.
- `/tour unshare <id>` revokes name sharing without deleting progress. It remains available while Community is off. Withdrawing consent cannot retract earlier screenshots or messages. Restrict access to server files and backups and apply the server’s retention policy to backup copies.
- The Community file has a 1 MiB limit. Tour progress has a 2 MiB limit. Watch the server log for storage warnings. A failed load can disable writes. Preserve the failed file before recovering a known-good backup.

## Operator upgrade and rollback

1. Stop the server before copying data. Save the current mod JAR, full world, server configuration and mod configuration together. Preserve the atlas pin, collection and portal pair files, Community and progress files, and the terrain cache and pause state when present. Keep secrets in protected configuration backups.
2. Replace the old MC WebView JAR with the candidate. Keep only one version in the mods directory. Start with a copy of the world and check the log, map links, saved places, operator access, Community visibility and Discord settings. Follow the [first-event guide](first-event.md) to rehearse a private draft before publishing.
3. To roll back, stop the server, preserve a separate copy of the upgraded state and restore the original JAR, matching world and configuration from the same backup. Start the old version and check the saved pins, collections, portal pairs and server settings it supports.
4. A full restore returns all world progress to the backup point. New builds, check-ins and consent changes made after that point are absent. Reconcile later consent withdrawals before republishing any named results. Keep webhook delivery off during recovery to avoid replaying notifications from older reminder history.
