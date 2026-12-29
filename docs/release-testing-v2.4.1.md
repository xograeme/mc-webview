# v2.4.1 · Server Ops validation

The local candidate passed an offline Gradle build in 1m 33s. The final JAR had SHA-256 `2402d809d7e437e211e7a85cfa6516df1d3270f22b9cb938a5360d34208b0181`.

| Check | Observed result |
| --- | --- |
| Gradle | 35 JUnit tests, all 12 integration checks and 21 Node tests passed. The Ops tests exercised a fixed clock, simulated load, alert recovery, adaptive throttling, session and chunk tracking, diagnostics and disable-all. |
| History | Tests covered duplicate minute suppression, hourly averages, retention, partial incident recovery, malformed storage and shutdown. |
| Browser | Eight Chrome Demo Preview scenarios passed with zero live API calls, including invalid input and a valid tuning edit with local audit. Repository hygiene, syntax and whitespace checks passed. |
| Fabric 1.21.11 | On a disposable loopback world, Chrome saved thresholds, a cooldown and both opt-ins. Invalid values and stale revisions were rejected. The panel fit at 1280, 390 and 320 pixels. |
| Restart | The server retained the edited values, one redacted audit entry and a seeded incident summary. A separate JUnit test captured an incident from simulated samples and restored its summary. |
| Metrics | The endpoint returned 401 without authentication, 403 when disabled for an authenticated user and seven numeric gauges without labels when enabled. The seven-day history request succeeded. |

The rehearsal used simulated players and load, emulated mobile widths and local notification receivers. No production world, external Discord delivery or hosted candidate build was involved. Gradle still reports deprecations.

Before upgrading, stop the server and back up the world, configuration and current mod. To revert, stop again and replace the mod with the prior JAR. Preserve the tuning, hourly and incident files separately. The older version uses its configuration defaults and ignores these files. Verify the render pause and alert settings after restart.
