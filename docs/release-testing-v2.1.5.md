# v2.1.5 Discord delivery status validation

Local candidate built from v2.1.4 plus the **Discord delivery status** changes. The build targets Java 21; world data, loopback webhooks, and player sessions were synthetic. Tested via Gradle integration checks and a live isolated Minecraft 1.21.11 Fabric server + Chrome dashboard run (candidate JAR SHA-256 `20d2917bb86f2359134fb9bf4d120b2ef0f9c1dad188977c7e3cf9f21e77ac14`). No production world was used.

## Build and integration

- `./gradlew clean build checkEventNotifications --offline --no-daemon` passed (`BUILD SUCCESSFUL in 1m 20s`), including all 10 integration suites (`checkCommunityClear`, `checkCommunityRelease`, `checkCommunityStorage`, `checkEventCalendar`, `checkEventDeliveryStatus`, `checkEventDuplicate`, `checkEventRecaps`, `checkHttpRouter`, `checkJsonFileStore`, `checkEventNotifications`). Gradle reported deprecations for Gradle 10.
- `node --check src/main/resources/assets/mcwebview/web/admin.js` and `app.js` passed. CSS checks report zero `transition: all` and zero `outline: none`.
- [EventDeliveryStatusCheck](../src/integration/java/com/mcwebview/EventDeliveryStatusCheck.java) exercises the v2.1.5 ship check against a loopback HTTP receiver:

| Ship check | Observed result |
| --- | --- |
| Queue full (64 capacity) and eviction visibility | Filling the 64-slot queue rejected the 65th event notice immediately with `status: "rejected"`, `"Discord delivery queue is full (64/64)"`, `queueFull: true`, and `queueFullDrops` incremented; evicted event notices are marked `rejected` rather than stuck in `queued`. |
| 429 Retry-After > 10s (no premature retry) | Both `Retry-After: 15` header and JSON `retry_after: 12.5` body caused immediate `rejected` (`httpStatus: 429`, `retryAfterSec: 15` / `13`, `attempts: 1`) with strictly `1` request received by loopback (zero premature retries). |
| 429 <= 10s and 503 retry behavior | `503 -> 204` succeeded on attempt 2 (`accepted`, `httpStatus: 204`); `503 -> 503` recorded `rejected` (`httpStatus: 503`, `attempts: 2`); `429 <= 10s` sleeps the full delay before retrying once. |
| Timeout to unknown (never confirmed) | Stalled loopback response exceeding timeout transitioned delivery to `status: "unknown"` (`"Request timed out; delivery outcome unknown"`), never `accepted`. |
| Server stop/restart to unknown (never confirmed) | Calling `stop()` while notices were queued or in-flight marked them `status: "unknown"` (`"Server stopped before delivery completed"`), never `accepted`. |
| Cancellation, reschedule and opt-out during wait to suppressed | Cancelling, rescheduling, or disabling reminders during a `503` retry wait suppressed the retry (`status: "suppressed"`), with strictly `1` request on loopback and zero stale reminders sent. |
| Redacted diagnostics (no message bodies or webhook URLs) | `adminJson().notifications.delivery` stripped URLs/formatting from labels and contained zero message bodies, webhook URLs, or tokens; `publicJson()` exposed zero `notifications` or `delivery` fields. |
| Live isolated Fabric 1.21.11 + Demo Preview at 1280/390/320 | Authenticated `/admin` (unauthenticated rejected `401`) rendered queue usage (`Queue 0 / 64`) and all 5 outcome counters cleanly; Demo Preview rendered all 5 states (with `Unknown (unconfirmed)` + unconfirmed warning) and simulated test delivery offline with `0` `/api/admin/community` requests and zero overflow or JS errors at `1280px`, `390px`, and `320px`. |

## Recovery and rollback

Stop the server before replacing files. Delivery status records are bounded in-memory only (24 recent entries) and add no world or storage migration. For a version rollback, replace the mod with v2.1.4 while stopped, then restart and recheck Discord notifications and admin status.

These checks cover the local candidate on an isolated loopback receiver and emulated mobile viewports. Verification of the downloaded GitHub Actions release JAR remains separate.
