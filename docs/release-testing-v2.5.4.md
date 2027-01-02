# v2.5.4 local validation

Release based on v2.5.3 at `0a047fa`. The local Java 21 JAR SHA-256 is `b984e83530c08645ead386d7f2333ed112f259ab7f4af71791b057e8942ded68`. The Java 25 JAR used for the Fabric rehearsal has SHA-256 `db7b1df65c74ba8f7e74e6c790a21d6327952bf436b3823ab8e3cf6df116b107`.

## Checks

- Temurin 21.0.13.1 and Node 22.24.0 passed `gradlew.bat build --offline --no-daemon --rerun-tasks` in 2m 13s with 127 JUnit tests, 12 integration suites, and 90 web tests. All 21 Gradle tasks ran.
- Java 25 and Node 22 passed `gradlew.bat build --offline --no-daemon` in 1m 49s with 127 JUnit tests, 12 integration suites, and 90 web tests. The JAR was reassembled after removing an unused Admin download helper.
- `node scripts/verify-hygiene.mjs` passed. `node scripts/smoke-demo-preview.mjs --require-browser` passed all 15 Chrome scenarios, including timeline scrubbing over static HTTP and from `file://`. The static server received zero live API requests.
- Focused tests cover authentication, drafts, published recaps, hunt redaction, aggregate fields, PNG bounds, seek and cancellation, duplicate or malformed fields, and numeric frame limits.

## Isolated Fabric 1.21.11

The disposable world contained synthetic private pin metadata, an unpublished draft, a non-consenting participant, chat, a webhook canary and an ephemeral admin token. Unauthenticated requests returned 401 and the draft returned 404. Both Admin download buttons produced valid version-1 JSON attachments with no private canaries. The tour retained its two anonymous waypoints, one overview tile, and an attendance count of one.

The exported tour played over local HTTP with browser networking disabled. Scrubbing to the end showed 60 seconds, one attendee and zero completions. The exported archived incident played from `file://` with networking disabled and showed the recorded 104.5 MSPT peak. Neither replay issued an `/api/` request or a browser exception. The synthetic multi-frame incident test also sought forward and back through samples.

## Scope and rollback

Tour exports contain only public route or area coordinates with generic markers. Hunts omit spatial data. Incident exports contain numeric samples and have no spatial timeline. Archived incidents retain the summary peak after restart. The offline viewer is the matching release's map page in replay mode.

Restore the previous v2.5.3 JAR while Fabric is stopped and reload browser assets after restarting. No replay migration is required. The exports are read-only.
