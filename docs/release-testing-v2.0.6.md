# v2.0.6 recap release checks

## Scope

Tested on an isolated Minecraft 1.21.11 Fabric server with terrain rendering disabled. Two offline protocol clients connected over loopback. The test used server teleports to place players inside checkpoint radii and exercised the real Minecraft commands and check-in ticks. No production worlds or live Discord webhooks were used.

## Automated checks

Run `./gradlew build checkEventNotifications --no-daemon`. The build runs `checkEventRecaps` with temporary world files. The separate notification check exercises the loopback webhook. Both passed locally. Node syntax checks passed for `app.js` and `admin.js`.

## Live rehearsal

1. Enable Community and publish a two-stop route and a sequential hunt. Attempt to publish a recap while each event is a draft and while it is live. Both attempts must fail. Unauthenticated changes must return HTTP 401.
2. Have two players join both events. Check both in at the first stop. Have one player opt in to the route recap. Disconnect both clients and restart the server.
3. Reconnect and take just one player to the final stop. End both events by setting their end times in the past. Publish both recaps with names off. Each must show two enrolled and one completed. Verify that no participant names, identifiers, check-ins or unreleased hunt clues appear.
4. Enable names for both events. Only the opted-in route participant should appear. Have the other participant opt into the hunt after it ends. Reaching the last stop after the event ends must leave completion totals unchanged.
5. Restart again. Confirm that both selections persist and that `/tour unshare <event>` removes the player from the public results. Withdraw a recap and edit a recapped event. Both actions should remove the recap while preserving the event link.

The two-client rehearsal passed. Attendance reflects current enrollment. Leaving removes the player’s enrollment and progress. A recap is a view of those records, so it can change when players leave or revoke consent.

## Browser and consent checks

Headless Edge passed the public event link and Server Ops publish, names toggle and withdrawal checks at 1280, 390 and 320 CSS pixels. The live route offered map navigation. The hunt hid that action and the unreleased clue. Demo Preview made no Community API requests. Width checks used browser emulation.

When both events had the same title, sharing by title did not publish a result. Sharing by exact event ID worked. Revocation by ID while Community was disabled remained effective after re-enabling it.

Local candidate SHA-256 was `3fe07770ff857ab7c9c2550de4432023c32eb1d2fe5d23953eb3307dfbec878b`. This rehearsal did not cover the full v2.1.0 upgrade and rollback matrix.
