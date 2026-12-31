# v2.5.0 release validation

Local candidate built on Windows from the v2.4.4 checkout at `1bfba77`. The local JAR is `build/libs/mc-webview-2.5.0.jar` (719,517 bytes, SHA-256 `1e3370433c394820a4b838076a4daed0e14c84d9226896ace7982c47823152bb`). For hosted builds and artifacts, see [GitHub Actions](https://github.com/xograeme/mc-webview/actions) and [the v2.5.0 release](https://github.com/xograeme/mc-webview/releases/tag/v2.5.0).

## Build and browser checks

- Temurin 25 and Node 22.24.0 passed `gradlew.bat build --offline --no-daemon --rerun-tasks` in 1m 46s. The build ran 113 JUnit tests, 12 integration suites and 37 web tests.
- Temurin 21 and Node 22 passed the offline Gradle check in 1m 49s with the same 113 JUnit tests, 12 integration suites and 37 web tests.
- `node --test test/web/*.test.mjs` passed 37/37. Node syntax checks covered the changed scripts. Hygiene and whitespace checks passed.
- `node scripts/smoke-demo-preview.mjs --require-browser` passed 9/9 twice and 9/9 with a 900 ms delay on demo adapter downloads. Chrome exercised keyboard navigation, offline file loading and 1280, 390 and 320 px widths with zero live API calls.
- The [previous Java 25 job](https://github.com/xograeme/mc-webview/actions/runs/52994510485/job/164085145233) failed during browser smoke testing after Gradle passed. With the same injected delay the old suite failed to find Performance. Both suites passed at 5× CPU throttling. The smoke suite now waits for the rendered demo state and reports the failing scenario. The hosted logs were unavailable, so this reproduces a timing fault without establishing the exact cause of that run.

## Live Fabric 1.21.11 rehearsal

An isolated loopback world first ran v2.4.0 at `700d01b`. Terrain rendering was paused during map checks. Chrome measured all map JavaScript resources with caching disabled, then counted new requests for 60 seconds after a 3.5 second settling period.

| Measurement | v2.4.0 | v2.5.0 |
| --- | ---: | ---: |
| Encoded JS body bytes | 417,903 | 94,966 |
| Decoded JS bytes | 417,903 | 423,543 |
| Idle status requests | 60 | 0 |
| Idle community requests | 11 | 12 |
| Stream recovery | Polling only | 31 fallback polls, one reconnect |

Gzip reduced transferred JS by 77.3%. Decoded JS grew by 5,640 bytes. Live pages requested no demo adapters. A simulated 503 on the first stream request triggered polling. The next connection delivered a full snapshot after about 30 seconds and polling stopped. An unmodified client received three full status frames. Authenticated admin streaming delivered a full frame then two deltas. A live pin appeared in Chrome in 15 ms. The saved atlas link and both live layouts passed at all three widths.

Two offline protocol clients completed a sequential Overworld and Nether hunt. ActionBar and BossBar packets showed both stages. The player behind did not receive the locked clue when requesting a hint. Public SSE reflected both moves. Across 28 events the JSON data occupied 9,274 bytes including 27 deltas, versus 104,069 bytes for reserialized full states. This comparison excludes SSE framing and depends on world contents.

The live admin UI set the incident threshold to 11 ms with a five-second sustain period. A disposable test mod delayed ticks by 24 ms for up to 300 ticks. The candidate recorded a 28.7 ms peak. After removing the fixture and restarting, both completions, the Activity Feed entry and the incident summary survived. Detailed incident samples were absent as expected. Unauthenticated admin requests returned 401. The one-click backup succeeded. Inspection of the seven ZIP entries confirmed a redacted manifest and no configuration, credential values, webhook URLs or host paths.

The event delivery integration suite routed synthetic chat, event and alert traffic to three distinct loopback receivers. A separate failed-delivery case verified a successful manual resend and rejection of duplicate or cancelled resends. No external Discord destination was used. Storage integration tests covered failed writes and rollback.

## Rollback

Stop Fabric before replacing files. Preserve a copy of the current world and configuration. Restore the previous mod JAR and its matching pre-upgrade world and configuration together. A redacted atlas export omits configuration and cannot replace a full world backup. Restart, reload browser assets and verify pins, tour progress, public status and authenticated Server Ops. For a proxy issue, disable buffering on both stream paths and verify polling recovery before re-enabling streaming.
