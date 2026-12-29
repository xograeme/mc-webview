# v2.4.2 webhook delivery validation

The local candidate passed the offline Gradle build in 1 minute 35 seconds. Its SHA-256 was `16ac9180ad8ef1b387c3804a81c2fbb598ca5c203967780699727919b2141cb0`.

| Check | Observed result |
| --- | --- |
| Automated tests | `./gradlew build --offline --no-daemon --rerun-tasks` passed 55 JUnit tests, 12 integration checks and 21 Node tests. No unit tests were skipped. Gradle reported deprecations for Gradle 10. |
| Queue pressure | After 100 chat messages, the 64-slot queue delivered the alert first, the event notice second and the newest 62 chat messages in order. Neither priority message was evicted. |
| Channel routing | Three separate loopback HTTP receivers each got one request with the expected chat, event or alert content. Tests covered blank fallback, invalid overrides and isolated redacted histories. |
| Failure handling | The fake transport and loopback receiver exercised HTTP 429 with delays over 10 seconds, HTTP 503 and timeouts. Long delays stopped the retry, a server error allowed one event retry and a timeout left the outcome unknown. |
| Manual resend | A rejected event notice reached the receiver on a new attempt. Repeating the original request or cancelling the event before retry prevented another send. Cancellation, schedule changes and opt-outs also stopped pending reminder retries. |
| JSON alerts | An in-memory transport verified the HTTPS override, recovery title, message and optional topic. Muted alerts stayed local. Invalid overrides blocked delivery and event notices kept their Discord destination. |
| Browser | All eight Chrome Demo Preview scenarios passed with zero API requests. On the live admin page, a synthetic delivery response exposed the resend button only for the eligible rejection. Cancelling sent nothing. Confirming produced one intercepted request with the correct delivery ID and removed the button. |
| Fabric 1.21.11 | A disposable loopback server passed the tuning edit, stale revision, seven-day history and Prometheus access checks. Tuning, audit history and a seeded incident summary survived restart. Synthetic endpoint and topic markers stayed out of Community, metrics and diagnostics responses and the checked server log. |
| Repository | JavaScript syntax, tracked-file hygiene and Git whitespace checks passed. |

The tests used synthetic fixtures, a temporary world and local receivers. No production data or external Discord, ntfy or Gotify service was used. Delivery history and resend eligibility are in memory and clear on restart.
