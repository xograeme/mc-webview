# v2.1.1 Community storage health validation

Local candidate built from v2.1.0 plus the Community storage changes. The isolated server used Minecraft 1.21.11, Fabric Loader 0.19.5 and Java 25 with terrain disabled. All world data and player sessions were synthetic.

## Build and integration

- `./gradlew build checkEventNotifications --offline --no-daemon` passed, including Community release, storage, recap and loopback notification checks. Gradle reported deprecations for Gradle 10.
- `node --check src/main/resources/assets/mcwebview/web/admin.js` passed.
- [CommunityStorageCheck](../src/integration/java/com/mcwebview/CommunityStorageCheck.java) runs under `check`. Files of exactly 1 MiB and 2 MiB loaded. Zero bytes, malformed JSON and one byte above each limit blocked the affected store. Simulated replacement failures reported a failed save and preserved the previous counts. Both stores recovered after restoring backups and restarting.

## Dashboard checks

| Exercise | Observed result |
| --- | --- |
| New world and valid empty objects | Missing files reported zero bytes and stayed absent. Each `{}` reported two bytes and ready. |
| Two players join one event | Cancelling retained the match. Deleting the event left one unmatched group. |
| Fill event slots | The dashboard reported 49 and 50. Integration checks rejected event 51. |
| Failed load | Untrusted counts were null. A failed progress load retained the valid Community event count. A blocked Community write returned HTTP 503. |
| Repeated reads | Byte counts agreed with disk. File hashes and modification times stayed unchanged. |
| Access | Missing and incorrect admin tokens returned HTTP 401. Public Community JSON omitted health metadata. |
| Offline Demo Preview | Keyboard selection cycled through healthy, near-limit and recovery examples with no API calls. |

Headless Edge checked the live card at full capacity, after malformed Community data, with both files oversized and after backup restoration. Restoring the files recovered 50 events and one unmatched group. Signing out cleared the readings. Live and offline layouts fit emulated widths of 1280, 390 and 320 pixels.

The tested JAR matched the local build byte for byte. Its SHA-256 was `6719947009077421aaeb054446904bdde4f6fd020d94dc81b7f6d5d46f8d1f33`.

## Recovery and rollback

Stop the server before replacing files. Preserve the current world and configuration separately. Restore the affected file from a verified backup, then restart and check both stores. For a version rollback, replace the mod with v2.1.0 while stopped. This change introduces no storage migration. Restore a matched pre-upgrade world and configuration only if needed, accounting for intervening player activity.

These checks cover a local candidate. Publication and verification of a downloaded release remain separate.
