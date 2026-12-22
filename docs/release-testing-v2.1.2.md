# v2.1.2 Review and clear old records validation

Local candidate built from v2.1.1 plus the review-and-clear changes. The build targets Java 21; world data and player sessions were synthetic. Tested via Gradle integration checks and a live isolated Minecraft 1.21.11 Fabric server + Chrome/Edge dashboard run (candidate JAR SHA-256 `27bb8622fff3157f970c92f278b3bf8e57c18526c418d52fa244312b5f317ec3`). No production world was used.

## Build and integration

- `./gradlew build checkEventNotifications --offline --no-daemon` passed, including Community release, storage, recap, notification and the new Community clear checks. Gradle reported deprecations for Gradle 10.
- `node --check src/main/resources/assets/mcwebview/web/admin.js` and `app.js` passed. CSS checks report zero `transition: all` and zero `outline: none`.
- [CommunityClearCheck](../src/integration/java/com/mcwebview/CommunityClearCheck.java) runs under `check` and exercises the v2.1.2 ship check:

| Ship check | Observed result |
| --- | --- |
| Mixed active, cancelled, ended and deleted events | Preview listed exactly the one deleted event's progress as orphaned; live, cancelled and ended progress stayed linked to their events. |
| Expired, published and draft announcements | Only the published-and-expired announcement appeared for clearing; published and draft stayed. |
| Stale preview rejection | Adding a second deleted event changed the revision; confirming the old revision was rejected and nothing was cleared. |
| Clear success | Selected expired announcement and orphaned groups were removed; live/cancelled/ended progress and published/draft announcements were untouched. |
| Failed save | A blocked Community write returned `CommunityStorageException` and left announcements intact; a blocked progress write returned `TourStorageException` and left progress intact. Restoring backups and restarting recovered the records. |
| Consent withdrawal and leave-by-ID | `setRecapConsent` and `leave` still worked after clearing. |
| Unloaded event store | A malformed Community file reported `available: false` and null counts; nothing was classified as orphaned; clearing was refused. |

| Live dashboard & isolated Fabric 1.21.11 | Authenticated `/admin` Community card previewed 1 expired announcement and 1 orphaned progress group, cleared both after two-step confirmation, left active announcement and live event progress untouched, rendered cleanly at `1280px`, `390px`, and `320px` with zero overflow or JS errors, and Demo Preview rendered with `0` `/api/admin/community` requests. |

## Recovery and rollback

Stop the server before replacing files. Clearing removes only the records the operator selected; a backup keeps the prior data. Restore the affected file from a verified backup, then restart and recheck. For a version rollback, replace the mod with v2.1.1 while stopped. This change adds no storage migration and never runs automatic cleanup.

These checks cover the local candidate on an isolated loopback server and emulated mobile viewports. Verification of the downloaded GitHub Actions release JAR remains separate.
