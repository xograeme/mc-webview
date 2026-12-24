# Run your first Community event

Try a two-stop walk with a clear finish time. Players follow a shared map link, join in Minecraft and visit both stops. When the walk ends, you can publish a recap.

## Try it offline

Open [the map](../src/main/resources/assets/mcwebview/web/index.html) from a local copy of the repository. Choose **Community → Start walkthrough**. Use **Next** and **Back** to explore a route, a sequential hunt and a completed event. Choose **Finish** to return to browsing.

Open [Server Ops](../src/main/resources/assets/mcwebview/web/admin.html) locally. Choose **Community**, turn on the public panel and use **New map event** to schedule an area event at Spawn Plaza. Save, publish and cancel it. Try **Publish recap** on the ended Lantern Walk and **Simulate test notification** on the Discord card.

Local HTML files start in Demo Preview. You can also use `/?demo=1` and `/admin?demo=1` on a running server. Each preview uses its own sample data. Publishing in the admin demo leaves the map demo unchanged. Neither runs Minecraft commands or sends Discord messages.

## Prepare the server

1. Set a private `adminToken` in `config/mcwebview.json` and run `/webview reload` as an operator. Use **Unlock Ops Panel** at `/admin`. Keep the token out of player links.
2. Save two waypoints in Minecraft. For example, stand at the start and run `/pin add poi Trailhead`, then at the finish run `/pin add poi Lookout`.
3. Open **Server Ops → Community**. The public panel starts off. Turn it on when you are ready to make published events visible. You can also publish a welcome announcement and feature a waypoint collection.

## Publish the walk

1. In **New map event**, enter a title and description. Choose **Starts at** and **Ends at** in your browser’s local time. Each visitor sees the times in their own time zone. A blank end time leaves the event open until you add one.
2. Set **Target type** to **Route**. In **Route stops**, select each waypoint and click **Add stop**. Routes accept 2–20 places. Use **Move up**, **Move down** and **Remove** to adjust the order. For a single destination, choose **Area** and a saved area with a positive radius.
3. Choose **Save draft**. Check the private draft under **Map events**, then choose **Publish** and **Copy link**. A link such as `/?event=<event-id>` opens the map at that event. **View on map** loads a read-only route or focuses an area. Published upcoming event cards also offer **Add to calendar (.ics)** for a one-time UTC download with a stable event UID. The map link always has the current schedule; imported calendar copies do not update automatically. Hunt clues, player details and admin fields are excluded from the file.
4. Use **Reschedule** and **Save changes** if plans change. The same link reflects updates. **Cancel** keeps a cancelled card at that link and suppresses pending reminders. **Reopen** restores the event with its existing times and saved progress.

## Plan and import a journey (v2.3.0)

Use the map to plan across dimensions before scheduling an event:

- Open **Find places** to search places, collections and published events together. Compare confirmed Overworld–Nether portal crossings on open route legs, ranked by straight-line combined horizontal distance with known coverage gaps called out. Save named routes locally in the browser, and share exact pins, coverage areas or routes with atlas links (`/?atlas=1&…`).
- If you are signed in to Server Ops, paste a same-server atlas route link (`/?atlas=1&route=…`) into **New map event → Import from atlas route link** to preview the ordered stops and load them into the draft. The import runs locally in the browser: it never fetches remote URLs or adds credentials. You still need to enter a title and schedule, then explicitly save or publish. Editing the draft leaves saved browser routes untouched.

## Join and check in

- `/tour list` lists active tours with `[x]`/`[ ]`, title, and `(<event-id>)`. Look for **Scheduled** or **Live now**.
- `/tour join <event>` joins by exact event ID or case-insensitive title. Prefer the event ID shown by `/tour list` or in the copied link's `event=` parameter to avoid duplicate-title ambiguity.
- `/tour status [event]` shows your checklist for one tour or all active enrolled tours.
- `/tour leave <event>` removes your enrollment and progress for that tour.

Replace `<event>` with the ID, without angle brackets or quotes. The map card shows the command. Players can enroll early. Check-ins begin at the scheduled start and stop at the end, on cancellation or while Community is disabled. Use **View progress** in Server Ops to check individual visits.

- A stop is checked off when the player is in the stop's dimension and horizontally within its X/Z radius. Height (Y) is not checked.
- Route stops use the pin's radius if positive, otherwise 16 blocks. Area events use the larger of 16 blocks or the area radius.
- Players can visit ordinary route stops in any order. Stay in range for a server update. Check `/tour status` if a stop appears missing.

## Turn a route into a hunt

Enable **Scavenger hunt mode** and enter a clue for each stage. Use **Preview stage** to check the hints. With **Require each stage before revealing the next clue** selected, the map shows the first clue. Reaching each checkpoint unlocks the next clue in Minecraft. Clearing that option makes all clues visible and permits any order.

Hunt cards omit route coordinates. Check public waypoint names, collections and the text of your clues and description separately so they do not give away the answer.

## Optional Discord notices

Set `discordWebhookUrl` in the server configuration and reload. A public HTTPS `publicUrl` enables event links. The three per-world options under **Discord event notifications** start off. Choose announcements for publication and rescheduling, reminders for a single notice within 15 minutes of the start, and cancellations for cancelled events. Automatic sends require Community to be on. **Send test notification** sends a sample even when all three switches are off.

The **Recent delivery status** panel shows queue usage out of 64 slots and the counts for **Queued**, **Accepted**, **Rejected**, **Suppressed** and **Unknown (unconfirmed)**. The bridge respects Discord’s Retry-After delay before retrying. If the event is cancelled, rescheduled or opted out before a retry runs, the pending notice is suppressed automatically. A timeout, stop or interruption can leave an outcome **Unknown (unconfirmed)**; never assume it was delivered. Status entries are redacted and kept in memory only.

## Close the event and share a recap

Wait for the end time. Only an **Ended** event offers **Publish recap**. A cancelled event has no public recap. Attendance counts current enrollments, including players who never checked in. Completions count finished checklists.

**Copy recap link** shares the event. Names start off. **Include consenting names** shows only players who ran `/tour share <event>` for this event. Each shared result contains a name and completion status. Players can withdraw with `/tour unshare <event>`. Use the event ID if titles repeat. **Withdraw recap** hides the recap and resets the organiser’s names option. Editing the event also withdraws it.

## Repeat an event as a draft

Use **Duplicate as draft** on an existing event to copy its description, target, ordered stops, hunt rules and clues into a fresh draft with a new event ID. Set a new start time before saving. If a copied place is missing, the draft flags it and blocks publication until you fix or remove it.

The duplicate starts with no enrollments, check-ins, consent, recap flags or reminder history. The original link, progress, consent choices and recap stay untouched.

## Monitor storage and clear old records

The **Community storage** card shows event slots used out of 50, Community file bytes out of 1 MiB, progress file bytes out of 2 MiB, and orphaned progress groups whose event no longer exists. It also shows whether each file is writable. If a file fails to load, stop making changes, preserve the file and check the server log before restoring a known-good backup.

**Review & clear old records** previews expired announcements and orphaned progress from deleted events separately. Select only what you want to remove and confirm twice. Cleanup never runs automatically, progress for cancelled events is kept because those events can reopen, and clearing affects only this world; backups still retain prior data.

Before maintenance or upgrades, stop the server and copy the whole world, server configuration and mod configuration together, including the Community and progress files. To recover, stop the server, preserve the current files, restore the backup and restart. Recheck storage health, links and consent afterwards. See [v2.2.0 release validation](release-testing-v2.2.0.md) and [v2.3.0 release validation](release-testing-v2.3.0.md) for the full backup, recovery and rollback rehearsal.

Keep the event ID if players may need to leave after cancellation or deletion. See [retention and rollback](release-testing-v2.1.0.md) before removing records.
