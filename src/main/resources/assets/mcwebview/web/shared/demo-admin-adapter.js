(() => {
  "use strict";

  const AtlasDomain = globalThis.McWebViewAtlasDomain;
  const COMMUNITY_EVENT_ROUTE_MIN = AtlasDomain?.COMMUNITY_EVENT_ROUTE_MIN ?? 2;
  const COMMUNITY_EVENT_ROUTE_MAX = AtlasDomain?.COMMUNITY_EVENT_ROUTE_MAX ?? 20;

  const COMMUNITY_TITLE_MAX = 80;
  const COMMUNITY_BODY_MAX = 2000;
  const COMMUNITY_MAX_ANNOUNCEMENTS = 50;
  const COMMUNITY_MAX_FEATURED = 8;
  const COMMUNITY_EVENT_TITLE_MAX = 80;
  const COMMUNITY_EVENT_DESCRIPTION_MAX = 1000;
  const COMMUNITY_EVENT_MAX = 50;
  const COMMUNITY_EVENT_CLUE_MAX = 300;
  const DEMO_NOTIFY_PREVIEW = "Sample event: Lantern Walk starts in 15 minutes at Spawn Plaza.\nThis is a fictitious demo event. No Discord message is sent.";
  const ACCESS_NAME_MAX = 32;
  const ACCESS_REASON_MAX = 200;
  const ACCESS_DEFAULT_BLOCK_REASON = "Blocked via MC WebView Admin";
  const COMMUNITY_MAX_EXPIRY_MILLIS = 253402300799999;
  const STORAGE_LIMIT_DEFAULTS = { community: 1048576, progress: 2097152 };
  const DELIVERY_STATUSES = ["queued", "accepted", "rejected", "suppressed", "unknown"];
  const DELIVERY_STATUS_SET = new Set(DELIVERY_STATUSES);
  const DELIVERY_RECENT_MAX = 24;
  const DELIVERY_QUEUE_CAPACITY_DEFAULT = 64;

  const ALERT_RULES = ["alertLowTps", "alertHighHeap", "alertRenderStalled"];
  const ALERT_OPTIONS = [...ALERT_RULES, "serverAlertDiscord", "serverAlertMute"];
  const SCENARIO_READINGS = [21, 24, 29, 58, 65, 72, 61, 60, 43, 31, 27, 23, 21, 22];
  const EXPERIMENT_NAMES = {
    diagnosticExport: "Diagnostic export",
    tickBudget: "Tick budget",
    extendedHistory: "Extended history",
    incidentCapture: "Incident capture",
    chunkActivity: "Chunk activity overlay",
    adaptiveRendering: "Adaptive rendering",
    adaptiveRenderingAutomatic: "Automatic throttling",
    sessionTimeline: "Player session timeline",
    serverAlerts: "Server alerts",
    alertLowTps: "Low TPS alerts",
    alertHighHeap: "High heap alerts",
    alertRenderStalled: "Stalled render alerts",
    serverAlertDiscord: "Webhook alert delivery",
    serverAlertMute: "Maintenance mute",
  };
  const CHECK_FILES = {
    pins: "Pins",
    collections: "Collections",
    portals: "Portal pairs",
    community: "Community",
    progress: "Tour progress",
    experiments: "Experiments",
    lastSeen: "Last seen",
    activity: "Activity feed",
  };
  const TUNING_FIELDS = [
    { name: "alertTpsThreshold", label: "Low TPS threshold", min: 1, max: 20 },
    { name: "alertTpsSeconds", label: "Low TPS duration", min: 5, max: 3600 },
    { name: "alertHeapPercent", label: "High heap threshold", min: 10, max: 100 },
    { name: "alertHeapSeconds", label: "High heap duration", min: 5, max: 3600 },
    { name: "alertRenderStallSeconds", label: "Stalled render duration", min: 15, max: 3600 },
    { name: "alertDiscordCooldownSeconds", label: "Webhook alert cooldown", min: 30, max: 3600 },
    { name: "incidentThresholdMs", label: "Incident MSPT threshold", min: 10, max: 1000 },
    { name: "incidentSustainSeconds", label: "Incident sustain duration", min: 5, max: 120 },
  ];
  const TUNING_BOOLEANS = ["prometheusEnabled", "hourlyRollupsEnabled"];
  const TUNING_DEFAULTS = {
    alertTpsThreshold: 18,
    alertTpsSeconds: 30,
    alertHeapPercent: 90,
    alertHeapSeconds: 60,
    alertRenderStallSeconds: 120,
    alertDiscordCooldownSeconds: 300,
    incidentThresholdMs: 50,
    incidentSustainSeconds: 15,
    prometheusEnabled: false,
    hourlyRollupsEnabled: false,
  };

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function makeResponse(body, status = 200) {
    const text = JSON.stringify(body ?? null);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get(name) {
          const lower = String(name || "").toLowerCase();
          if (lower === "content-type") return "application/json; charset=utf-8";
          return null;
        },
      },
      async json() {
        return JSON.parse(text);
      },
      async text() {
        return text;
      },
      async blob() {
        return new Blob([text], { type: "application/json" });
      },
    };
  }

  function createAdminDemoAdapter() {
    let demoScenario = null;
    const demoExperiments = { enabled: [], changes: [], revision: 0 };
    let demoQueued = 0;
    let demoPaused = false;
    let demoRendered = 384;
    let demoCommunity = null;
    let demoStorageScenario = "healthy";
    let demoTourProgress = null;
    let demoAccessData = null;
    const demoPortalData = {
      portals: [
        { id: "demo-ow-portal", name: "Overworld Hub Portal", dimension: "minecraft:overworld", x: 96, y: 66, z: -64 },
        { id: "demo-nether-portal", name: "Nether Roof Hub", dimension: "minecraft:the_nether", x: 12, y: 128, z: -8 },
        { id: "demo-ow-cliff", name: "Cliffside portal", dimension: "minecraft:overworld", x: 460, y: 115, z: 112 },
        { id: "demo-nether-cliff", name: "Cliffside portal", dimension: "minecraft:the_nether", x: 91, y: 72, z: 33 },
      ],
      pairs: [
        { id: "demo-hub-link", overworldId: "demo-ow-portal", netherId: "demo-nether-portal" },
      ],
    };
    let demoTuning = null;
    let latestMetrics = null;
    let latestPlayers = null;

    function normalizeDeliveryStatus(raw) {
      const toText = value => typeof value === "string" ? value : String(value ?? "");
      const toCount = value => {
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
      };
      const toTime = value => {
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? number : 0;
      };
      const toOptionalInt = value => {
        if (value === null || value === undefined || value === "") return null;
        const number = Number(value);
        return Number.isFinite(number) ? Math.trunc(number) : null;
      };
      const source = raw && typeof raw === "object" ? raw : {};
      const queueCapacity = toCount(source.queueCapacity) || DELIVERY_QUEUE_CAPACITY_DEFAULT;
      const queueDepth = toCount(source.queueDepth);
      const queueFull = Boolean(source.queueFull) || queueDepth >= queueCapacity;
      const rawCounts = source.counts && typeof source.counts === "object" ? source.counts : {};
      const counts = {
        queued: toCount(rawCounts.queued),
        accepted: toCount(rawCounts.accepted),
        rejected: toCount(rawCounts.rejected),
        suppressed: toCount(rawCounts.suppressed),
        unknown: toCount(rawCounts.unknown),
      };
      const recent = Array.isArray(source.recent) ? source.recent
        .filter(item => item && typeof item === "object")
        .slice(0, DELIVERY_RECENT_MAX)
        .map(item => {
          const rawStatus = typeof item.status === "string" ? item.status.trim().toLowerCase() : "";
          const status = DELIVERY_STATUS_SET.has(rawStatus) ? rawStatus : "unknown";
          const httpStatus = toOptionalInt(item.httpStatus);
          const retryAfterSec = toOptionalInt(item.retryAfterSec);
          return {
            id: toText(item.id),
            kind: toText(item.kind).trim().toLowerCase(),
            label: toText(item.label).trim(),
            status,
            reason: toText(item.reason).trim(),
            httpStatus: httpStatus !== null && httpStatus >= 100 && httpStatus <= 599 ? httpStatus : null,
            retryAfterSec: retryAfterSec !== null && retryAfterSec >= 0 ? retryAfterSec : null,
            resendEligible: item.resendEligible === true,
            attempts: toCount(item.attempts),
            createdAt: toTime(item.createdAt),
            updatedAt: toTime(item.updatedAt),
          };
        }) : [];
      return { queueDepth, queueCapacity, queueFull, counts, recent };
    }

    function communityAnnouncementStatus(item, now) {
      if (!(item?.publishedAt > 0)) return "draft";
      if (item.expiresAt > 0 && item.expiresAt <= now) return "expired";
      return "published";
    }

    function communityEventStatus(item, now) {
      if (AtlasDomain && typeof AtlasDomain.computeEventStatus === "function") {
        return AtlasDomain.computeEventStatus(item, now);
      }
      if (!(item?.publishedAt > 0)) return "draft";
      if (item.cancelledAt > 0) return "cancelled";
      if (item.startsAt > now) return "scheduled";
      if (item.endsAt > 0 && item.endsAt <= now) return "ended";
      return "live";
    }

    function computeDemoEventDestination(item, data) {
      if (AtlasDomain && typeof AtlasDomain.computeEventDestination === "function") {
        const pinMap = new Map();
        for (const area of data?.areas || []) {
          if (area && area.id !== null && area.id !== undefined) pinMap.set(String(area.id), area);
        }
        for (const place of data?.places || []) {
          if (place && place.id !== null && place.id !== undefined) pinMap.set(String(place.id), place);
        }
        return AtlasDomain.computeEventDestination(item, pinMap, {
          formatDimName: value => String(value ?? ""),
          includeHunt: false,
        });
      }
      if (item.targetType === "area") {
        const area = (data?.areas || []).find(entry =>
          String(entry.id) === String(item.areaPinId) && Number(entry.radius) > 0);
        return { type: "area", available: Boolean(area) };
      }
      const valid = new Set((data?.places || []).map(entry => String(entry.id)));
      const stops = Array.isArray(item.routePinIds) ? item.routePinIds : [];
      const missingStops = stops.filter(id => !valid.has(String(id))).length;
      return {
        type: item.huntMode ? "hunt" : "route",
        available: stops.length >= COMMUNITY_EVENT_ROUTE_MIN && stops.length <= COMMUNITY_EVENT_ROUTE_MAX && missingStops === 0,
        missingStops,
      };
    }

    function eventDestinationHasIssue(destination) {
      if (!destination || !destination.available) return true;
      return (destination.type === "route" || destination.type === "hunt")
        && Number(destination.missingStops) > 0;
    }

    function createDemoStorageHealth(scenario, eventCount) {
      const count = Number.isFinite(Number(eventCount)) ? Math.max(0, Math.trunc(Number(eventCount))) : 0;
      if (scenario === "nearLimit") {
        return {
          eventCount: count,
          eventLimit: COMMUNITY_EVENT_MAX,
          orphanedGroups: 2,
          community: { state: "ready", bytes: 1007616, limitBytes: STORAGE_LIMIT_DEFAULTS.community, writable: true },
          progress: { state: "ready", bytes: 2031616, limitBytes: STORAGE_LIMIT_DEFAULTS.progress, writable: true },
        };
      }
      if (scenario === "recovery") {
        return {
          eventCount: null,
          eventLimit: COMMUNITY_EVENT_MAX,
          orphanedGroups: null,
          community: { state: "unreadable", bytes: null, limitBytes: STORAGE_LIMIT_DEFAULTS.community, writable: false },
          progress: { state: "write_failed", bytes: 1572864, limitBytes: STORAGE_LIMIT_DEFAULTS.progress, writable: false },
        };
      }
      return {
        eventCount: count,
        eventLimit: COMMUNITY_EVENT_MAX,
        orphanedGroups: 0,
        community: { state: "ready", bytes: 28672, limitBytes: STORAGE_LIMIT_DEFAULTS.community, writable: true },
        progress: { state: "ready", bytes: 18432, limitBytes: STORAGE_LIMIT_DEFAULTS.progress, writable: true },
      };
    }

    function createDemoCommunity() {
      const now = Date.now();
      return {
        enabled: false,
        holidayMode: false,
        notifications: {
          announcements: false,
          reminders: false,
          cancellations: false,
          configured: true,
          preview: DEMO_NOTIFY_PREVIEW,
          delivery: {
            queueDepth: 1,
            queueCapacity: DELIVERY_QUEUE_CAPACITY_DEFAULT,
            queueFull: false,
            counts: {
              queued: 1,
              accepted: 1,
              rejected: 1,
              suppressed: 1,
              unknown: 1,
            },
            recent: [
              {
                id: "demo-del-1",
                kind: "remind",
                label: "Lantern Walk",
                status: "queued",
                reason: "Waiting for webhook worker",
                httpStatus: null,
                retryAfterSec: null,
                attempts: 0,
                createdAt: now - 15000,
                updatedAt: now - 15000,
              },
              {
                id: "demo-del-2",
                kind: "publish",
                label: "Weekend Build Jam",
                status: "accepted",
                reason: "Accepted by Discord",
                httpStatus: 204,
                retryAfterSec: null,
                attempts: 1,
                createdAt: now - 420000,
                updatedAt: now - 418000,
              },
              {
                id: "demo-del-3",
                kind: "reschedule",
                label: "Scavenger Hunt: Hidden Stash",
                status: "rejected",
                reason: "Rate limited by Discord (retry delay exceeds wait cap)",
                httpStatus: 429,
                retryAfterSec: 45,
                attempts: 2,
                createdAt: now - 1200000,
                updatedAt: now - 1190000,
              },
              {
                id: "demo-del-4",
                kind: "remind",
                label: "Nether Roof Cleanup",
                status: "suppressed",
                reason: "Skipped because the event was cancelled",
                httpStatus: null,
                retryAfterSec: null,
                attempts: 0,
                createdAt: now - 2400000,
                updatedAt: now - 2400000,
              },
              {
                id: "demo-del-5",
                kind: "cancel",
                label: "Bridge Contest",
                status: "unknown",
                reason: "Request timed out after send started — outcome unconfirmed",
                httpStatus: null,
                retryAfterSec: null,
                attempts: 1,
                createdAt: now - 5400000,
                updatedAt: now - 5385000,
              },
            ],
          },
        },
        announcements: [
          {
            id: "demo-announcement-welcome",
            title: "Welcome to the demo server",
            body: "This sample published announcement shows how operator updates appear in the public Community panel.\n\nUse Demo Preview to try creating a draft, publishing, expiring and selecting featured atlas collections.",
            publishedAt: now - 3600000,
            expiresAt: 0,
          },
          {
            id: "demo-announcement-draft",
            title: "Draft: Weekend build event",
            body: "This draft is private and stays hidden from the public panel until it is published.",
            publishedAt: 0,
            expiresAt: 0,
          },
          {
            id: "demo-announcement-expired",
            title: "Expired: Spring reset",
            body: "This sample expired announcement stays in the community file until an operator clears old records.",
            publishedAt: now - 172800000,
            expiresAt: now - 86400000,
          },
        ],
        events: [
          {
            id: "demo-event-build-jam",
            title: "Weekend Build Jam",
            description: "Meet at the Spawn Plaza for a community build session. Bring blocks and ideas!",
            startsAt: now - 1800000,
            endsAt: now + 5400000,
            targetType: "area",
            areaPinId: "demo-pin-spawn",
            routePinIds: [],
            publishedAt: now - 86400000,
            cancelledAt: 0,
            updatedAt: now - 1800000,
            recapPublished: false,
            recapNamesEnabled: false,
            enrolledCount: 2,
            completedCount: 1,
          },
          {
            id: "demo-event-nether-tour",
            title: "Draft: Nether Hub Tour",
            description: "A guided route through the Nether hubs and nearby farms.",
            startsAt: now + 172800000,
            endsAt: 0,
            targetType: "route",
            areaPinId: "",
            routePinIds: ["demo-pin-nether-hub", "demo-pin-farm", "demo-pin-market"],
            huntMode: false,
            sequentialClues: true,
            clues: [],
            publishedAt: 0,
            cancelledAt: 0,
            updatedAt: now - 3600000,
            recapPublished: false,
            recapNamesEnabled: false,
            enrolledCount: 0,
            completedCount: 0,
          },
          {
            id: "demo-event-scavenger-hunt",
            title: "Scavenger Hunt: Hidden Stash",
            description: "Follow the clues across Spawn Plaza, the Wheat Farm and Market Street to find the hidden stash.",
            startsAt: now - 900000,
            endsAt: now + 7200000,
            targetType: "route",
            areaPinId: "",
            routePinIds: ["demo-pin-spawn", "demo-pin-farm", "demo-pin-market"],
            huntMode: true,
            sequentialClues: true,
            clues: [
              "Start at Spawn Plaza and look for the lectern beside the well.",
              "Follow the path north to the Wheat Farm and check the hay bales.",
              "Reach Market Street and open the chest under the blue awning.",
            ],
            publishedAt: now - 3600000,
            cancelledAt: 0,
            updatedAt: now - 900000,
            recapPublished: false,
            recapNamesEnabled: false,
            enrolledCount: 3,
            completedCount: 1,
          },
          {
            id: "demo-event-lantern-walk",
            title: "Lantern Walk",
            description: "An evening lantern walk around Spawn Plaza. Ended events can publish a recap for players.",
            startsAt: now - 10800000,
            endsAt: now - 1800000,
            targetType: "area",
            areaPinId: "demo-pin-spawn",
            routePinIds: [],
            huntMode: false,
            sequentialClues: true,
            clues: [],
            publishedAt: now - 86400000,
            cancelledAt: 0,
            updatedAt: now - 1800000,
            recapPublished: false,
            recapNamesEnabled: false,
            enrolledCount: 3,
            completedCount: 2,
          },
          {
            id: "demo-event-autumn-hunt",
            title: "Autumn Clue Hunt",
            description: "A completed scavenger hunt with a published recap and consenting player names.",
            startsAt: now - 172800000,
            endsAt: now - 165600000,
            targetType: "route",
            areaPinId: "",
            routePinIds: ["demo-pin-spawn", "demo-pin-farm", "demo-pin-market"],
            huntMode: true,
            sequentialClues: true,
            clues: [
              "Begin at the Spawn Plaza fountain where the autumn banners hang.",
              "Head to the Wheat Farm windmill and inspect the grain barrel.",
              "Finish at Market Street beneath the lantern arch.",
            ],
            publishedAt: now - 259200000,
            cancelledAt: 0,
            updatedAt: now - 165600000,
            recapPublished: true,
            recapNamesEnabled: true,
            enrolledCount: 3,
            completedCount: 2,
          },
        ],
        areas: [
          { id: "demo-pin-spawn", name: "Spawn Plaza", dimension: "minecraft:overworld", x: 16, z: -24, radius: 64 },
          { id: "demo-pin-nether-hub", name: "Nether Hub", dimension: "minecraft:the_nether", x: 12, z: -8, radius: 48 },
        ],
        places: [
          { id: "demo-pin-spawn", name: "Spawn Plaza", dimension: "minecraft:overworld", x: 16, z: -24, radius: 64, category: "area" },
          { id: "demo-pin-nether-hub", name: "Nether Hub", dimension: "minecraft:the_nether", x: 12, z: -8, radius: 48, category: "portal" },
          { id: "demo-pin-farm", name: "Wheat Farm", dimension: "minecraft:overworld", x: 180, z: 210, radius: 0, category: "farm" },
          { id: "demo-pin-market", name: "Market Street", dimension: "minecraft:overworld", x: -96, z: 64, radius: 0, category: "town" },
        ],
        featuredCollectionIds: [],
        collections: [
          { id: "demo-collection-spawn", name: "Spawn highlights" },
          { id: "demo-collection-nether", name: "Nether hubs" },
          { id: "demo-collection-builds", name: "Community builds" },
        ],
        clearPreview: {
          available: true,
          revision: "demo-revision",
          expiredAnnouncements: [{
            id: "demo-announcement-expired",
            title: "Expired: Spring reset",
            publishedAt: now - 172800000,
            expiresAt: now - 86400000,
          }],
          expiredAnnouncementCount: 1,
          expiredAnnouncementBytes: 128,
          orphanedProgress: [{ eventId: "demo-event-deleted", playerCount: 2, estimatedBytes: 256 }],
          orphanedGroupCount: 1,
          orphanedProgressBytes: 256,
        },
      };
    }

    function demoOrphanedProgress(data) {
      const existing = data?.clearPreview?.orphanedProgress;
      if (Array.isArray(existing)) {
        return existing.map(item => ({
          eventId: String(item.eventId ?? ""),
          playerCount: Number(item.playerCount) || 0,
          estimatedBytes: Number(item.estimatedBytes) || 0,
        }));
      }
      return [{ eventId: "demo-event-deleted", playerCount: 2, estimatedBytes: 256 }];
    }

    function buildDemoClearPreview(data, orphanedProgress) {
      const now = Date.now();
      const announcements = Array.isArray(data?.announcements) ? data.announcements : [];
      const expired = announcements
        .filter(item => communityAnnouncementStatus(item, now) === "expired")
        .map(item => ({
          id: String(item.id),
          title: item.title || "",
          publishedAt: item.publishedAt || 0,
          expiresAt: item.expiresAt || 0,
        }))
        .sort((left, right) => (left.expiresAt - right.expiresAt) || left.id.localeCompare(right.id));
      const orphans = Array.isArray(orphanedProgress) ? orphanedProgress : demoOrphanedProgress(data);
      const orphanBytes = orphans.reduce((sum, item) => sum + (Number(item.estimatedBytes) || 0), 0);
      return {
        available: true,
        revision: `demo-revision-${now}-${Math.random().toString(36).slice(2, 8)}`,
        expiredAnnouncements: expired,
        expiredAnnouncementCount: expired.length,
        expiredAnnouncementBytes: expired.length * 128,
        orphanedProgress: orphans,
        orphanedGroupCount: orphans.length,
        orphanedProgressBytes: orphanBytes,
      };
    }

    function ensureDemoCommunity() {
      if (!demoCommunity) {
        demoCommunity = createDemoCommunity();
        demoCommunity.storageHealth = createDemoStorageHealth(demoStorageScenario, demoCommunity.events.length);
      }
      if (!demoCommunity.clearPreview) {
        demoCommunity.clearPreview = buildDemoClearPreview(demoCommunity, demoOrphanedProgress(demoCommunity));
      }
      return demoCommunity;
    }

    function createDemoTourProgress(now) {
      return {
        "demo-event-scavenger-hunt": {
          eventId: "demo-event-scavenger-hunt",
          enrolledCount: 3,
          completedCount: 1,
          totalStops: 3,
          participants: [
            {
              playerUuid: "00000000-0000-0000-0000-000000000001",
              playerName: "Alex",
              enrolledAt: now - 800000,
              completedAt: now - 120000,
              checkedInCount: 3,
              totalStops: 3,
              checkIns: [
                { pinId: "demo-pin-spawn", pinName: "Spawn Plaza", checkedInAt: now - 600000 },
                { pinId: "demo-pin-farm", pinName: "Wheat Farm", checkedInAt: now - 360000 },
                { pinId: "demo-pin-market", pinName: "Market Street", checkedInAt: now - 120000 },
              ],
            },
            {
              playerUuid: "00000000-0000-0000-0000-000000000002",
              playerName: "Steve",
              enrolledAt: now - 700000,
              completedAt: 0,
              checkedInCount: 1,
              totalStops: 3,
              checkIns: [
                { pinId: "demo-pin-spawn", pinName: "Spawn Plaza", checkedInAt: now - 500000 },
              ],
            },
          ],
        },
        "demo-event-build-jam": {
          eventId: "demo-event-build-jam",
          enrolledCount: 2,
          completedCount: 1,
          totalStops: 1,
          participants: [
            {
              playerUuid: "00000000-0000-0000-0000-000000000001",
              playerName: "Alex",
              enrolledAt: now - 1500000,
              completedAt: now - 900000,
              checkedInCount: 1,
              totalStops: 1,
              checkIns: [
                { pinId: "demo-pin-spawn", pinName: "Spawn Plaza", checkedInAt: now - 900000 },
              ],
            },
            {
              playerUuid: "00000000-0000-0000-0000-000000000002",
              playerName: "Steve",
              enrolledAt: now - 1200000,
              completedAt: 0,
              checkedInCount: 0,
              totalStops: 1,
              checkIns: [],
            },
          ],
        },
        "demo-event-lantern-walk": {
          eventId: "demo-event-lantern-walk",
          enrolledCount: 3,
          completedCount: 2,
          totalStops: 1,
          participants: [
            {
              playerUuid: "00000000-0000-0000-0000-000000000001",
              playerName: "Alex",
              enrolledAt: now - 10000000,
              completedAt: now - 9000000,
              checkedInCount: 1,
              totalStops: 1,
              checkIns: [
                { pinId: "demo-pin-spawn", pinName: "Spawn Plaza", checkedInAt: now - 9000000 },
              ],
            },
            {
              playerUuid: "00000000-0000-0000-0000-000000000002",
              playerName: "Steve",
              enrolledAt: now - 9600000,
              completedAt: now - 8400000,
              checkedInCount: 1,
              totalStops: 1,
              checkIns: [
                { pinId: "demo-pin-spawn", pinName: "Spawn Plaza", checkedInAt: now - 8400000 },
              ],
            },
            {
              playerUuid: "00000000-0000-0000-0000-000000000003",
              playerName: "Casey",
              enrolledAt: now - 8000000,
              completedAt: 0,
              checkedInCount: 0,
              totalStops: 1,
              checkIns: [],
            },
          ],
        },
        "demo-event-autumn-hunt": {
          eventId: "demo-event-autumn-hunt",
          enrolledCount: 3,
          completedCount: 2,
          totalStops: 3,
          participants: [
            {
              playerUuid: "00000000-0000-0000-0000-000000000001",
              playerName: "Alex",
              enrolledAt: now - 172000000,
              completedAt: now - 168000000,
              checkedInCount: 3,
              totalStops: 3,
              checkIns: [
                { pinId: "demo-pin-spawn", pinName: "Spawn Plaza", checkedInAt: now - 171000000 },
                { pinId: "demo-pin-farm", pinName: "Wheat Farm", checkedInAt: now - 169500000 },
                { pinId: "demo-pin-market", pinName: "Market Street", checkedInAt: now - 168000000 },
              ],
            },
            {
              playerUuid: "00000000-0000-0000-0000-000000000002",
              playerName: "Steve",
              enrolledAt: now - 171500000,
              completedAt: now - 167000000,
              checkedInCount: 3,
              totalStops: 3,
              checkIns: [
                { pinId: "demo-pin-spawn", pinName: "Spawn Plaza", checkedInAt: now - 170500000 },
                { pinId: "demo-pin-farm", pinName: "Wheat Farm", checkedInAt: now - 168500000 },
                { pinId: "demo-pin-market", pinName: "Market Street", checkedInAt: now - 167000000 },
              ],
            },
            {
              playerUuid: "00000000-0000-0000-0000-000000000003",
              playerName: "Casey",
              enrolledAt: now - 170000000,
              completedAt: 0,
              checkedInCount: 1,
              totalStops: 3,
              checkIns: [
                { pinId: "demo-pin-spawn", pinName: "Spawn Plaza", checkedInAt: now - 169000000 },
              ],
            },
          ],
        },
      };
    }

    function ensureDemoTourProgress() {
      if (!demoTourProgress) demoTourProgress = createDemoTourProgress(Date.now());
      return demoTourProgress;
    }

    function demoEventTourProgress(eventId) {
      const key = String(eventId);
      const raw = ensureDemoTourProgress()[key];
      if (raw) return clone(raw);
      const event = (ensureDemoCommunity().events || []).find(item => String(item.id) === key);
      let totalStops = 0;
      if (event) {
        if (event.targetType === "route") totalStops = Array.isArray(event.routePinIds) ? event.routePinIds.length : 0;
        else if (event.areaPinId) totalStops = 1;
      }
      return { eventId: key, enrolledCount: 0, completedCount: 0, totalStops, participants: [] };
    }

    function demoCommunityAction(action) {
      const data = ensureDemoCommunity();
      const now = Date.now();
      const announcements = data.announcements;
      const events = data.events || (data.events = []);
      if (action.action === "setEnabled") {
        data.enabled = Boolean(action.enabled);
      } else if (action.action === "setHolidayMode") {
        data.holidayMode = Boolean(action.enabled);
      } else if (action.action === "setNotifications") {
        for (const key of ["announcements", "reminders", "cancellations"]) {
          if (typeof action[key] !== "boolean") {
            throw new Error(`Field '${key}' must be a boolean.`);
          }
        }
        const notifications = data.notifications || (data.notifications = {
          announcements: false,
          reminders: false,
          cancellations: false,
          configured: true,
          preview: DEMO_NOTIFY_PREVIEW,
          delivery: normalizeDeliveryStatus(null),
        });
        notifications.announcements = action.announcements;
        notifications.reminders = action.reminders;
        notifications.cancellations = action.cancellations;
        if (!notifications.preview) notifications.preview = DEMO_NOTIFY_PREVIEW;
      } else if (action.action === "testNotifications") {
        if (!data.notifications?.configured) {
          throw new Error("Discord webhook is not configured. Cannot queue a test notification.");
        }
        const notifications = data.notifications;
        const delivery = notifications.delivery || (notifications.delivery = normalizeDeliveryStatus(null));
        if (!delivery.counts || typeof delivery.counts !== "object") {
          delivery.counts = { queued: 0, accepted: 0, rejected: 0, suppressed: 0, unknown: 0 };
        }
        if (!Array.isArray(delivery.recent)) delivery.recent = [];
        delivery.recent.unshift({
          id: "demo-del-test-" + now,
          kind: "test",
          label: "Demo test notice",
          status: "accepted",
          reason: "Simulated offline (no Discord message sent)",
          httpStatus: 204,
          retryAfterSec: null,
          attempts: 1,
          createdAt: now,
          updatedAt: now,
        });
        if (delivery.recent.length > DELIVERY_RECENT_MAX) {
          delivery.recent.length = DELIVERY_RECENT_MAX;
        }
        delivery.counts.accepted = (Number(delivery.counts.accepted) || 0) + 1;
      } else if (action.action === "setFeatured") {
        if (!Array.isArray(action.collectionIds) || action.collectionIds.length > COMMUNITY_MAX_FEATURED) {
          throw new Error(`Choose up to ${COMMUNITY_MAX_FEATURED} featured collections.`);
        }
        const validIds = new Set(data.collections.map(item => String(item.id)));
        const selectedIds = action.collectionIds.map(id => String(id));
        if (selectedIds.some(id => !validIds.has(id))) {
          throw new Error("One or more selected collections no longer exist.");
        }
        const nextIds = [...new Set(selectedIds)];
        data.featuredCollectionIds = nextIds.map(id => data.collections.find(item => String(item.id) === id).id);
      } else if (action.action === "save") {
        const title = String(action.title ?? "").trim();
        const body = String(action.body ?? "").trim();
        const expiresAt = Number(action.expiresAt ?? 0);
        if (!title || title.length > COMMUNITY_TITLE_MAX) {
          throw new Error(`Title is required and must be ${COMMUNITY_TITLE_MAX} characters or fewer.`);
        }
        if (!body || body.length > COMMUNITY_BODY_MAX) {
          throw new Error(`Body is required and must be ${COMMUNITY_BODY_MAX.toLocaleString()} characters or fewer.`);
        }
        if (!Number.isFinite(expiresAt) || expiresAt < 0) throw new Error("Enter a valid expiry time or leave it blank.");
        if (action.id !== undefined && action.id !== null) {
          const record = announcements.find(item => String(item.id) === String(action.id));
          if (!record) throw new Error("That announcement no longer exists.");
          if (record.expiresAt > 0 && record.expiresAt <= now && (expiresAt === 0 || expiresAt > now)) {
            record.publishedAt = 0;
          }
          record.title = title;
          record.body = body;
          record.expiresAt = Math.trunc(expiresAt);
        } else {
          if (announcements.length >= COMMUNITY_MAX_ANNOUNCEMENTS) {
            throw new Error(`You can keep up to ${COMMUNITY_MAX_ANNOUNCEMENTS} announcements.`);
          }
          announcements.push({
            id: "demo-announcement-" + now + "-" + Math.random().toString(36).slice(2, 7),
            title,
            body,
            publishedAt: 0,
            expiresAt: Math.trunc(expiresAt),
          });
        }
      } else if (action.action === "publish") {
        const record = announcements.find(item => String(item.id) === String(action.id));
        if (!record) throw new Error("That announcement no longer exists.");
        if (record.expiresAt > 0 && record.expiresAt <= now) {
          throw new Error("Set an expiry in the future before publishing.");
        }
        record.publishedAt = now;
      } else if (action.action === "expire") {
        const record = announcements.find(item => String(item.id) === String(action.id));
        if (!record) throw new Error("That announcement no longer exists.");
        if (!(record.publishedAt > 0)) throw new Error("Only published announcements can be expired.");
        record.expiresAt = now;
      } else if (action.action === "delete") {
        const index = announcements.findIndex(item => String(item.id) === String(action.id));
        if (index < 0) throw new Error("That announcement no longer exists.");
        announcements.splice(index, 1);
      } else if (action.action === "clearRecords") {
        const announcementIds = new Set((Array.isArray(action.announcementIds) ? action.announcementIds : []).map(id => String(id)));
        const progressEventIds = new Set((Array.isArray(action.progressEventIds) ? action.progressEventIds : []).map(id => String(id)));
        for (let index = announcements.length - 1; index >= 0; index -= 1) {
          const item = announcements[index];
          if (announcementIds.has(String(item.id)) && communityAnnouncementStatus(item, now) === "expired") {
            announcements.splice(index, 1);
          }
        }
        const remainingProgress = demoOrphanedProgress(data)
          .filter(item => !progressEventIds.has(String(item.eventId)));
        data.clearPreview = buildDemoClearPreview(data, remainingProgress);
      } else if (action.action === "saveEvent") {
        const title = String(action.title ?? "").trim();
        const description = String(action.description ?? "").trim();
        const startsAt = Number(action.startsAt);
        const endsAt = Number(action.endsAt ?? 0);
        const targetType = action.targetType === "route" || action.targetType === "area" ? action.targetType : "";
        if (!title || title.length > COMMUNITY_EVENT_TITLE_MAX) {
          throw new Error(`Title is required and must be ${COMMUNITY_EVENT_TITLE_MAX} characters or fewer.`);
        }
        if (description.length > COMMUNITY_EVENT_DESCRIPTION_MAX) {
          throw new Error(`Description must be ${COMMUNITY_EVENT_DESCRIPTION_MAX.toLocaleString()} characters or fewer.`);
        }
        if (!Number.isFinite(startsAt) || startsAt <= 0 || startsAt > COMMUNITY_MAX_EXPIRY_MILLIS) {
          throw new Error("Enter a valid start date and time.");
        }
        if (!Number.isFinite(endsAt) || endsAt < 0 || endsAt > COMMUNITY_MAX_EXPIRY_MILLIS) {
          throw new Error("Enter a valid end date and time, or leave it blank.");
        }
        if (endsAt !== 0 && endsAt <= startsAt) {
          throw new Error("End time must be after the start time.");
        }
        if (!targetType) throw new Error("Choose an area or route target.");
        if (action.huntMode && targetType !== "route") {
          throw new Error("Scavenger hunt mode is only available for routes.");
        }
        let areaPinId = "";
        let routePinIds = [];
        if (targetType === "area") {
          areaPinId = String(action.areaPinId ?? "").trim();
          const area = data.areas.find(item => String(item.id) === areaPinId && Number(item.radius) > 0);
          if (!area) throw new Error("Choose a map area with a positive radius.");
        } else {
          const requestedStops = Array.isArray(action.routePinIds) ? action.routePinIds : [];
          routePinIds = requestedStops.map(id => String(id ?? ""));
          if (routePinIds.length < COMMUNITY_EVENT_ROUTE_MIN || routePinIds.length > COMMUNITY_EVENT_ROUTE_MAX) {
            throw new Error(`Add between ${COMMUNITY_EVENT_ROUTE_MIN} and ${COMMUNITY_EVENT_ROUTE_MAX} route stops.`);
          }
          const validPlaces = new Set(data.places.map(item => String(item.id)));
          if (routePinIds.some(id => !id || !validPlaces.has(id))) {
            throw new Error("One or more route stops no longer exist.");
          }
        }
        const huntMode = targetType === "route" && Boolean(action.huntMode);
        const sequentialClues = huntMode ? action.sequentialClues !== false : true;
        let clues = [];
        if (huntMode) {
          const requestedClues = Array.isArray(action.clues) ? action.clues : [];
          if (requestedClues.length > routePinIds.length) {
            throw new Error("Each clue must correspond to a route stop.");
          }
          clues = routePinIds.map((_, index) => {
            const clue = String(requestedClues[index] ?? "").trim();
            if (clue.length > COMMUNITY_EVENT_CLUE_MAX) {
              throw new Error(`Stage ${index + 1} clue must be ${COMMUNITY_EVENT_CLUE_MAX} characters or fewer.`);
            }
            return clue;
          });
        }
        const existingId = action.id === undefined || action.id === null ? "" : String(action.id).trim();
        if (existingId) {
          const record = events.find(item => String(item.id) === existingId);
          if (!record) throw new Error("That map event no longer exists.");
          record.title = title;
          record.description = description;
          record.startsAt = Math.trunc(startsAt);
          record.endsAt = Math.trunc(endsAt);
          record.targetType = targetType;
          record.areaPinId = areaPinId;
          record.routePinIds = routePinIds;
          record.huntMode = huntMode;
          record.sequentialClues = sequentialClues;
          record.clues = clues;
          record.recapPublished = false;
          record.recapNamesEnabled = false;
          record.updatedAt = now;
        } else {
          if (events.length >= COMMUNITY_EVENT_MAX) {
            throw new Error(`You can keep up to ${COMMUNITY_EVENT_MAX} map events.`);
          }
          events.push({
            id: "demo-event-" + now + "-" + Math.random().toString(36).slice(2, 7),
            title,
            description,
            startsAt: Math.trunc(startsAt),
            endsAt: Math.trunc(endsAt),
            targetType,
            areaPinId,
            routePinIds,
            huntMode,
            sequentialClues,
            clues,
            publishedAt: 0,
            cancelledAt: 0,
            updatedAt: now,
            recapPublished: false,
            recapNamesEnabled: false,
          });
        }
      } else if (action.action === "duplicateEvent") {
        const source = events.find(item => String(item.id) === String(action.id));
        if (!source) throw new Error("That map event no longer exists.");
        if (events.length >= COMMUNITY_EVENT_MAX) {
          throw new Error(`You can keep up to ${COMMUNITY_EVENT_MAX} map events.`);
        }
        const startsAt = Number(action.startsAt);
        const endsAt = Number(action.endsAt ?? 0);
        if (!Number.isFinite(startsAt) || startsAt <= 0 || startsAt > COMMUNITY_MAX_EXPIRY_MILLIS) {
          throw new Error("Enter a valid start date and time.");
        }
        if (!Number.isFinite(endsAt) || endsAt < 0 || endsAt > COMMUNITY_MAX_EXPIRY_MILLIS) {
          throw new Error("Enter a valid end date and time, or leave it blank.");
        }
        if (endsAt !== 0 && endsAt <= startsAt) {
          throw new Error("End time must be after the start time.");
        }
        const targetType = source.targetType === "route" ? "route" : "area";
        const huntMode = targetType === "route" && Boolean(source.huntMode);
        events.push({
          id: "demo-event-" + now + "-" + Math.random().toString(36).slice(2, 7),
          title: source.title || "",
          description: source.description || "",
          startsAt: Math.trunc(startsAt),
          endsAt: Math.trunc(endsAt),
          targetType,
          areaPinId: targetType === "area" ? String(source.areaPinId || "") : "",
          routePinIds: targetType === "route" && Array.isArray(source.routePinIds)
            ? source.routePinIds.map(id => String(id))
            : [],
          huntMode,
          sequentialClues: huntMode ? source.sequentialClues !== false : true,
          clues: huntMode && Array.isArray(source.clues) ? source.clues.map(clue => String(clue ?? "")) : [],
          publishedAt: 0,
          cancelledAt: 0,
          updatedAt: now,
          recapPublished: false,
          recapNamesEnabled: false,
          enrolledCount: 0,
          completedCount: 0,
        });
      } else if (action.action === "setRecap") {
        const record = events.find(item => String(item.id) === String(action.id));
        if (!record) throw new Error("That map event no longer exists.");
        if (communityEventStatus(record, now) !== "ended") {
          throw new Error("Only ended events are eligible for a recap.");
        }
        if (typeof action.recapPublished !== "boolean") {
          throw new Error("Field 'recapPublished' must be a boolean.");
        }
        if (typeof action.recapNamesEnabled !== "boolean") {
          throw new Error("Field 'recapNamesEnabled' must be a boolean.");
        }
        record.recapPublished = action.recapPublished;
        record.recapNamesEnabled = action.recapPublished ? action.recapNamesEnabled : false;
        record.updatedAt = now;
      } else if (action.action === "publishEvent") {
        const record = events.find(item => String(item.id) === String(action.id));
        if (!record) throw new Error("That map event no longer exists.");
        if (eventDestinationHasIssue(computeDemoEventDestination(record, data))) {
          throw new Error("Fix missing places before publishing this event.");
        }
        record.publishedAt = record.publishedAt > 0 ? record.publishedAt : now;
        record.cancelledAt = 0;
        record.updatedAt = now;
      } else if (action.action === "cancelEvent") {
        const record = events.find(item => String(item.id) === String(action.id));
        if (!record) throw new Error("That map event no longer exists.");
        if (!(record.publishedAt > 0)) throw new Error("Only published events can be cancelled.");
        record.cancelledAt = now;
        record.updatedAt = now;
      } else if (action.action === "deleteEvent") {
        const index = events.findIndex(item => String(item.id) === String(action.id));
        if (index < 0) throw new Error("That map event no longer exists.");
        events.splice(index, 1);
      } else {
        throw new Error("Unknown community action.");
      }
      data.storageHealth = createDemoStorageHealth(demoStorageScenario, events.length);
      if (action.action !== "clearRecords") {
        data.clearPreview = buildDemoClearPreview(data, demoOrphanedProgress(data));
      }
      return data;
    }

    function createDemoAccessData() {
      const now = Date.now();
      return {
        whitelistEnabled: false,
        whitelist: [
          { name: "Alex", uuid: "00000000-0000-0000-0000-000000000001" },
          { name: "KaiBuilder", uuid: "00000000-0000-0000-0000-000000000003" },
        ],
        blacklist: [
          { name: "Griefer", uuid: "00000000-0000-0000-0000-000000000005", reason: ACCESS_DEFAULT_BLOCK_REASON },
        ],
        recentPlayers: [
          {
            name: "Alex",
            uuid: "00000000-0000-0000-0000-000000000001",
            online: true,
            lastSeen: now,
            dimension: "minecraft:overworld",
            whitelisted: true,
            blacklisted: false,
          },
          {
            name: "Steve",
            uuid: "00000000-0000-0000-0000-000000000002",
            online: true,
            lastSeen: now,
            dimension: "minecraft:overworld",
            whitelisted: false,
            blacklisted: false,
          },
          {
            name: "KaiBuilder",
            uuid: "00000000-0000-0000-0000-000000000003",
            online: false,
            lastSeen: now - 720000,
            dimension: "minecraft:overworld",
            whitelisted: true,
            blacklisted: false,
          },
          {
            name: "NetherRunner",
            uuid: "00000000-0000-0000-0000-000000000004",
            online: false,
            lastSeen: now - 7200000,
            dimension: "minecraft:the_nether",
            whitelisted: false,
            blacklisted: false,
          },
          {
            name: "Griefer",
            uuid: "00000000-0000-0000-0000-000000000005",
            online: false,
            lastSeen: now - 86400000,
            dimension: "minecraft:overworld",
            whitelisted: false,
            blacklisted: true,
          },
        ],
      };
    }

    function ensureDemoAccessData() {
      if (!demoAccessData) demoAccessData = createDemoAccessData();
      return demoAccessData;
    }

    function accessEntryMatches(entry, name, uuid) {
      if (!entry) return false;
      const wantedUuid = String(uuid || "").trim().toLowerCase();
      const entryUuid = String(entry.uuid || "").trim().toLowerCase();
      if (wantedUuid && entryUuid && wantedUuid === entryUuid) return true;
      const wantedName = String(name || "").trim().toLowerCase();
      const entryName = String(entry.name || "").trim().toLowerCase();
      return Boolean(wantedName) && wantedName === entryName;
    }

    function demoAccessAction(action) {
      const data = ensureDemoAccessData();
      const now = Date.now();
      const name = String(action.name ?? "").trim();
      const uuid = action.uuid === undefined || action.uuid === null ? "" : String(action.uuid).trim();
      if (action.action === "setWhitelistEnabled") {
        data.whitelistEnabled = Boolean(action.enabled);
      } else if (action.action === "whitelistAdd") {
        if (!name && !uuid) throw new Error("Enter a player name to whitelist.");
        if (name.length > ACCESS_NAME_MAX) {
          throw new Error(`Player names must be ${ACCESS_NAME_MAX} characters or fewer.`);
        }
        const existing = data.whitelist.find(item => accessEntryMatches(item, name, uuid));
        if (existing) {
          if (name) existing.name = name;
          if (uuid) existing.uuid = uuid;
        } else {
          data.whitelist.push({ name, uuid });
        }
        for (const player of data.recentPlayers) {
          if (!accessEntryMatches(player, name, uuid)) continue;
          player.whitelisted = true;
          if (uuid && !player.uuid) player.uuid = uuid;
        }
      } else if (action.action === "whitelistRemove") {
        if (!name && !uuid) throw new Error("Choose a player to remove from the whitelist.");
        data.whitelist = data.whitelist.filter(item => !accessEntryMatches(item, name, uuid));
        for (const player of data.recentPlayers) {
          if (accessEntryMatches(player, name, uuid)) player.whitelisted = false;
        }
      } else if (action.action === "blacklistAdd") {
        if (!name && !uuid) throw new Error("Enter a player name to block.");
        if (name.length > ACCESS_NAME_MAX) {
          throw new Error(`Player names must be ${ACCESS_NAME_MAX} characters or fewer.`);
        }
        const requestedReason = String(action.reason ?? "").trim();
        if (requestedReason.length > ACCESS_REASON_MAX) {
          throw new Error(`Block reasons must be ${ACCESS_REASON_MAX} characters or fewer.`);
        }
        const reason = requestedReason || ACCESS_DEFAULT_BLOCK_REASON;
        const existing = data.blacklist.find(item => accessEntryMatches(item, name, uuid));
        if (existing) {
          if (name) existing.name = name;
          if (uuid) existing.uuid = uuid;
          existing.reason = reason;
        } else {
          data.blacklist.push({ name, uuid, reason });
        }
        for (const player of data.recentPlayers) {
          if (!accessEntryMatches(player, name, uuid)) continue;
          player.blacklisted = true;
          if (uuid && !player.uuid) player.uuid = uuid;
          if (player.online) {
            player.online = false;
            player.lastSeen = now;
          }
        }
      } else if (action.action === "blacklistRemove") {
        if (!name && !uuid) throw new Error("Choose a player to unblock.");
        data.blacklist = data.blacklist.filter(item => !accessEntryMatches(item, name, uuid));
        for (const player of data.recentPlayers) {
          if (accessEntryMatches(player, name, uuid)) player.blacklisted = false;
        }
      } else {
        throw new Error("Unknown player access action.");
      }
      return data;
    }

    function ensureDemoTuning() {
      if (!demoTuning) {
        const now = Date.now();
        demoTuning = {
          values: { ...TUNING_DEFAULTS },
          audit: [{ at: now - 48 * 60 * 1000, changes: { alertTpsThreshold: 18, incidentThresholdMs: 50 } }],
          revision: 2,
          writable: true,
        };
      }
      return demoTuning;
    }

    function validateTuningValues(values) {
      if (!values || typeof values !== "object") return "Enter tuning values to save.";
      for (const field of TUNING_FIELDS) {
        const value = Number(values[field.name]);
        if (!Number.isInteger(value) || value < field.min || value > field.max) {
          return `${field.label} must be a whole number from ${field.min} to ${field.max}.`;
        }
      }
      for (const name of TUNING_BOOLEANS) {
        if (typeof values[name] !== "boolean") {
          return `${name} must be true or false.`;
        }
      }
      return "";
    }

    function cloneExperiments() {
      return {
        enabled: [...demoExperiments.enabled],
        changes: demoExperiments.changes.map(change => ({ ...change })),
        revision: demoExperiments.revision,
      };
    }

    function alertDemoRules() {
      return ALERT_RULES;
    }

    function demoAlerts(flags) {
      const titles = ["Low TPS", "High heap usage", "Stalled render"];
      const rules = alertDemoRules().flatMap((id, i) => flags.includes(id) ? [{ title: titles[i], firing: i === 1 }] : []);
      const now = Date.now();
      const events = [];
      if (demoScenario && flags.includes("alertLowTps")) {
        const { started, recovered } = demoScenario;
        rules.find(rule => rule.title === titles[0]).firing = !recovered;
        events.push({ ts: started + 15000, title: titles[0], state: "Alert", detail: "16.4 TPS during a render batch" });
        if (recovered) events.unshift({ ts: started + 45000, title: titles[0], state: "Recovered", detail: "19.8 TPS after throttle and recovery" });
        return {
          settings: { tps: 18, tpsSeconds: 15, heapPercent: 90, heapSeconds: 60, stallSeconds: 120, cooldownSeconds: 300 },
          rules,
          events,
        };
      }
      if (flags.includes("alertHighHeap")) events.push({ ts: now - 90000, title: titles[1], state: "Alert", detail: "92.4% of the configured JVM heap" });
      if (flags.includes("alertLowTps")) events.push(
        { ts: now - 240000, title: titles[0], state: "Recovered", detail: "19.7 TPS" },
        { ts: now - 360000, title: titles[0], state: "Alert", detail: "16.4 TPS" });
      return {
        settings: { tps: 18, tpsSeconds: 30, heapPercent: 90, heapSeconds: 60, stallSeconds: 120, cooldownSeconds: 300 },
        rules,
        events,
      };
    }

    function demoIncidents() {
      const scenario = demoScenario;
      const started = scenario?.started ?? Date.now() - 240000;
      const active = scenario ? !scenario.recovered : false;
      const readings = scenario ? SCENARIO_READINGS : [21, 24, 29, 58, 65, 72, 61, 43, 31, 27, 23, 21, 22];
      const rows = (active ? readings.slice(0, 8) : readings).map((mspt, i) => ({
        ts: started + (i - 3) * 5000,
        mspt,
        tps: Math.min(20, 1000 / mspt),
        joins: i === 2 ? 3 : 0,
        chunks: 410 + Math.min(i, 8) * 26,
        queue: i > 1 && i < 9 ? (9 - i) * 32 : 0,
        renderBatch: i > 1 && i < 9 ? 256 : 0,
      }));
      return {
        threshold: 50,
        seconds: 15,
        reports: [
          { started, lastHigh: started + (scenario ? 20000 : 15000), peak: 72, active, omitted: 0, rows },
        ],
      };
    }

    function demoActivity(dimension) {
      const shift = dimension === "minecraft:overworld" ? 0 : 7;
      const cells = Array.from({ length: 34 }, (_, i) => ({
        x: i - 16 + shift,
        z: Math.round(Math.sin(i / 4) * 7) + shift,
        loads: i < 17 ? 1 + (i % 5 === 0 ? 2 : 0) : 0,
        unloads: i > 15 || i % 5 === 0 ? 2 : 0,
      }));
      return { windowSeconds: 300, limited: false, cells };
    }

    function demoTimeline(uuid, players) {
      const now = Date.now();
      const playerIndex = players.findIndex(player => player.uuid === uuid);
      const start = now - 205000;
      const points = Array.from({ length: 42 }, (_, i) => {
        const localSpike = playerIndex === 0 && i >= 11 && i <= 16;
        const crowded = i >= 28 && i <= 32;
        return {
          ts: start + i * 5000,
          ping: Math.round(28 + playerIndex * 8 + Math.sin(i) * 6 + (localSpike ? 132 : 0) + (crowded ? 46 : 0)),
          mspt: Math.round(18 + Math.sin(i / 2) * 3 + (crowded ? 42 : 0)),
        };
      });
      return {
        observedAt: start,
        connectedAt: start,
        initialDimension: "minecraft:overworld",
        dimension: players[playerIndex]?.dimension || "minecraft:overworld",
        serverTime: now,
        points,
        changes: [
          { ts: start + 85000, from: "minecraft:overworld", to: "minecraft:the_nether" },
          { ts: start + 165000, from: "minecraft:the_nether", to: players[playerIndex]?.dimension || "minecraft:overworld" },
        ],
      };
    }

    function demoDiagnostic(sections, metrics) {
      const report = { schemaVersion: 1, generatedAt: new Date().toISOString(), demo: true };
      const samples = metrics?.history || [];
      const current = metrics?.current;
      if (sections.includes("metrics")) {
        report.metrics = { windowSeconds: 600, sampleCount: samples.length };
        if (current) {
          Object.assign(report.metrics, {
            sampledAt: new Date(current.ts).toISOString(),
            tps: current.tps,
            mspt: current.mspt,
            heapUsedMiB: current.ramUsedMb,
            heapMaxMiB: current.ramMaxMb,
            onlinePlayers: current.onlineCount,
            loadedChunks: current.loadedChunks,
            queuedChunks: current.queuedChunks,
            lowestTps: Math.min(current.tps, ...samples.map(sample => sample.tps)),
            peakMspt: Math.max(current.mspt, ...samples.map(sample => sample.mspt)),
          });
        }
      }
      if (sections.includes("incidents")) {
        report.incidents = demoIncidents().reports.map(entry => ({
          startedAt: new Date(entry.started).toISOString(),
          observedHighMs: entry.lastHigh - entry.started,
          peakMspt: entry.peak,
          active: entry.active,
        }));
      }
      if (sections.includes("experiments")) {
        report.experiments = Object.fromEntries(
          Object.keys(EXPERIMENT_NAMES).sort().map(id => [id, demoExperiments.enabled.includes(id)]),
        );
      }
      return report;
    }

    function demoHistory(now, minutes) {
      const rows = [];
      const step = minutes === 10080 ? 60 : 1;
      for (let i = minutes - step; i >= 0; i -= step) {
        if (i > minutes * 0.57 && i < minutes * 0.61) continue;
        const t = i / minutes;
        const busy = Math.pow(Math.sin(t * 9 + 0.4), 4);
        const load = Math.exp(-Math.pow((t - 0.31) * 21, 2));
        const wave = Math.sin(i * 0.77) + Math.cos(i * 0.19);
        const mspt = 14 + 19 * busy + 42 * load + 2 * wave;
        rows.push({
          ts: now - i * 60000,
          tps: Math.min(20, 1000 / mspt),
          mspt,
          ramUsedMb: Math.round(1650 + 580 * busy + 560 * ((t * 12) % 1)),
          onlineCount: Math.round(3 + 9 * busy + Math.sin(i * 0.12)),
          loadedChunks: Math.round(390 + 440 * busy + wave * 23),
          queuedChunks: Math.max(0, Math.round(900 * load + 130 * Math.sin(t * 29) - 48)),
        });
      }
      return rows;
    }

    function demoServerChecks() {
      const limits = [8192, 4096, 512, 1024, 2048, 256, 4096, 1024];
      const storage = {};
      Object.keys(CHECK_FILES).forEach((key, index) => {
        storage[key] = { state: "ready", bytes: 1800 * (index + 1), limitBytes: limits[index] * 1024, writable: true };
      });
      storage.portals = { state: "missing", bytes: 0, limitBytes: 524288, writable: true };
      return {
        javaVersion: 25,
        minecraftVersion: "1.21.11",
        modVersion: "Demo",
        storage,
        management: {
          state: "ready",
          methods: ["minecraft:players", "minecraft:server/status"],
          notifications: ["minecraft:notification/players/joined"],
        },
      };
    }

    function buildDemoBackupManifest() {
      return {
        formatVersion: 1,
        simulated: true,
        redacted: true,
        excluded: ["config/mcwebview.json", "adminToken", "webhooks", "botTokens", "hostPaths"],
        files: [
          { name: "manifest.json", status: "included" },
          { name: "mcwebview-pins.json", status: "included" },
          { name: "mcwebview-collections.json", status: "included" },
          { name: "mcwebview-portal-pairs.json", status: "missing" },
          { name: "mcwebview-community.json", status: "included" },
          { name: "mcwebview-tour-progress.json", status: "included" },
          { name: "mcwebview-experiments.json", status: "included" },
          { name: "mcwebview-lastseen.json", status: "included" },
          { name: "mcwebview-activity.jsonl", status: "included" },
        ],
      };
    }

    function buildDemoAdaptive(flags) {
      if (!Array.isArray(flags) || !flags.includes("adaptiveRendering")) return undefined;
      const automatic = flags.includes("adaptiveRenderingAutomatic");
      const recovered = Boolean(demoScenario?.recovered);
      const suggested = recovered ? 4 : 2;
      return {
        mode: automatic ? "AUTOMATIC" : "OBSERVE",
        normalLimit: 4,
        suggestedLimit: suggested,
        effectiveLimit: automatic ? suggested : 4,
        reason: recovered ? "Normal budget restored" : "Simulated sustained server load",
      };
    }

    function generateDemoData() {
      const scenario = demoScenario;
      const now = scenario ? scenario.started + (scenario.recovered ? 75000 : 20000) : Date.now();
      const queued = scenario ? (scenario.recovered ? 32 : 288) : demoQueued;
      const history = [];
      for (let i = 119; i >= 0; i--) {
        const ts = now - i * 5000;
        const wave = Math.sin(ts * 0.00025);
        const scenarioReading = scenario ? SCENARIO_READINGS[(ts - scenario.started) / 5000 + 3] : undefined;
        const mspt = scenarioReading ?? Math.max(8.5, 16.4 - wave * 5.2 + Math.cos(ts * 0.0007) * 2.1);
        const tps = scenarioReading !== undefined ? Math.min(20, 1000 / mspt) : Math.max(17.2, Math.min(20.0, 19.8 + wave * 0.45));
        const ramUsedMb = Math.round(1820 + Math.sin(ts * 0.00018) * 290);
        const loadedChunks = Math.round(468 + Math.cos(ts * 0.0003) * 34);
        history.push({
          ts,
          tps: Math.round(tps * 10) / 10,
          mspt: Math.round(mspt * 10) / 10,
          ramUsedMb,
          ramMaxMb: 4096,
          onlineCount: 4,
          loadedChunks,
          queuedChunks: queued,
        });
      }
      if (demoQueued > 0) {
        const step = Math.min(demoQueued, 16);
        demoQueued -= step;
        demoRendered += step;
      }

      const owChunks = [];
      for (let cx = -10; cx <= 10; cx++) {
        for (let cz = -9; cz <= 9; cz++) {
          if (Math.hypot(cx, cz) <= 9.5 || Math.hypot(cx - 12, cz + 6) <= 4.5) {
            owChunks.push([cx, cz]);
          }
        }
      }
      const netherChunks = [];
      for (let cx = -5; cx <= 5; cx++) {
        for (let cz = -5; cz <= 5; cz++) {
          if (Math.hypot(cx, cz) <= 5.2) netherChunks.push([cx, cz]);
        }
      }
      const endChunks = [];
      for (let cx = -4; cx <= 4; cx++) {
        for (let cz = -4; cz <= 4; cz++) {
          if (Math.hypot(cx, cz) <= 4.2) endChunks.push([cx, cz]);
        }
      }

      const current = history[history.length - 1];
      const flags = demoExperiments.enabled;
      const metrics = {
        history,
        current,
        serverTime: now,
        discordConfigured: true,
        alertConfigured: true,
        hourlyRollupsEnabled: Boolean(ensureDemoTuning().values.hourlyRollupsEnabled),
        experiments: cloneExperiments(),
        alerts: demoAlerts(flags),
        render: {
          enabled: true,
          paused: Boolean(demoPaused),
          regions: 14,
          queuedChunks: scenario ? queued : demoQueued,
          renderedTotal: scenario ? (scenario.recovered ? 640 : 384) : demoRendered,
          adaptive: buildDemoAdaptive(flags),
        },
        loadedChunks: {
          "minecraft:overworld": owChunks,
          "minecraft:the_nether": netherChunks,
          "minecraft:the_end": endChunks,
        },
      };

      const players = [
        {
          name: "Alex",
          uuid: "00000000-0000-0000-0000-000000000001",
          dimension: "minecraft:overworld",
          x: 142.4,
          y: 84.0,
          z: -108.2,
          health: 20.0,
          maxHealth: 20.0,
          food: 20,
          xpLevel: 42,
          gamemode: "survival",
          ping: 24,
          mainHand: "Netherite Pickaxe",
          offHand: "Torch",
          armor: ["Netherite Helmet", "Elytra", "Netherite Leggings", "Netherite Boots"],
        },
        {
          name: "Steve",
          uuid: "00000000-0000-0000-0000-000000000002",
          dimension: "minecraft:overworld",
          x: -184.0,
          y: 72.0,
          z: 128.5,
          health: 17.5,
          maxHealth: 20.0,
          food: 18,
          xpLevel: 19,
          gamemode: "survival",
          ping: 41,
          mainHand: "Diamond Sword",
          offHand: "Shield",
          armor: ["Diamond Helmet", "Diamond Chestplate", "Diamond Leggings", "Diamond Boots"],
        },
        {
          name: "KaiBuilder",
          uuid: "00000000-0000-0000-0000-000000000003",
          dimension: "minecraft:overworld",
          x: 210.0,
          y: 96.0,
          z: 185.0,
          health: 20.0,
          maxHealth: 20.0,
          food: 20,
          xpLevel: 5,
          gamemode: "creative",
          ping: 18,
          mainHand: "Deepslate Bricks",
          offHand: "",
          armor: ["", "", "", ""],
        },
        {
          name: "NetherRunner",
          uuid: "00000000-0000-0000-0000-000000000004",
          dimension: "minecraft:the_nether",
          x: -35.2,
          y: 118.0,
          z: 60.8,
          health: 14.0,
          maxHealth: 20.0,
          food: 16,
          xpLevel: 27,
          gamemode: "survival",
          ping: 63,
          mainHand: "Bow",
          offHand: "Golden Carrot",
          armor: ["Golden Helmet", "Netherite Chestplate", "Diamond Leggings", "Netherite Boots"],
        },
      ];

      return { metrics, players };
    }

    function nextDemoSnapshot() {
      const data = generateDemoData();
      latestMetrics = data.metrics;
      latestPlayers = data.players;
      return data;
    }

    function currentDemoSnapshot() {
      if (!latestMetrics) return nextDemoSnapshot();
      return { metrics: latestMetrics, players: latestPlayers || [] };
    }

    function adminFetch(url) {
      return Promise.resolve(makeResponse({
        error: `Demo Preview makes no server requests (${String(url || "admin")}).`,
      }, 400));
    }

    function subscribeAdmin({ onData, pollIntervalMs } = {}) {
      let timer = null;
      let stopped = true;
      const interval = Number.isFinite(Number(pollIntervalMs)) && Number(pollIntervalMs) > 0
        ? Number(pollIntervalMs)
        : 3000;
      function emit() {
        if (stopped) return;
        const data = nextDemoSnapshot();
        if (typeof onData === "function") onData(data, "demo");
      }
      function start() {
        if (!stopped) return;
        stopped = false;
        emit();
        if (interval > 0) {
          timer = globalThis.setInterval(emit, interval);
        }
      }
      function stop() {
        stopped = true;
        if (timer !== null) {
          globalThis.clearInterval(timer);
          timer = null;
        }
      }
      function triggerPoll() {
        if (stopped) return Promise.resolve();
        emit();
        return Promise.resolve();
      }
      return {
        start,
        stop,
        triggerPoll,
        getTransport: () => "demo",
      };
    }

    function fetchMetricsAndPlayers() {
      const data = nextDemoSnapshot();
      return Promise.resolve([makeResponse(data.metrics), makeResponse(data.players)]);
    }

    function fetchPortalPairs() {
      return Promise.resolve(makeResponse(clone(demoPortalData)));
    }

    function mutatePortalPair({ removeId, payload } = {}) {
      if (removeId) {
        demoPortalData.pairs = demoPortalData.pairs.filter(item => item.id !== removeId);
      } else {
        demoPortalData.pairs.push({
          overworldId: payload?.overworldId || "",
          netherId: payload?.netherId || "",
          id: "demo-pair-" + Date.now(),
        });
      }
      return Promise.resolve(makeResponse({ ok: true }));
    }

    function fetchCommunity() {
      return Promise.resolve(makeResponse(ensureDemoCommunity()));
    }

    function mutateCommunity(action) {
      try {
        return Promise.resolve(makeResponse(demoCommunityAction(action)));
      } catch (error) {
        return Promise.resolve(makeResponse({ error: error?.message || "Community update failed." }, 400));
      }
    }

    function fetchTourProgress(eventId) {
      return Promise.resolve(makeResponse(demoEventTourProgress(eventId)));
    }

    function fetchAccess() {
      return Promise.resolve(makeResponse(ensureDemoAccessData()));
    }

    function mutateAccess(action) {
      try {
        return Promise.resolve(makeResponse(demoAccessAction(action)));
      } catch (error) {
        return Promise.resolve(makeResponse({ error: error?.message || "Player access update failed." }, 400));
      }
    }

    function fetchDiagnostics(sections) {
      const { metrics } = currentDemoSnapshot();
      const selected = Array.isArray(sections) ? sections : String(sections ?? "").split(",").filter(Boolean);
      return Promise.resolve(makeResponse(demoDiagnostic(selected, metrics)));
    }

    function fetchPlayerSession(uuid) {
      const { players } = currentDemoSnapshot();
      return Promise.resolve(makeResponse(demoTimeline(uuid, players)));
    }

    function sendAlertTest() {
      return Promise.resolve(makeResponse({ ok: true }));
    }

    function fetchChunkActivity(dimension) {
      return Promise.resolve(makeResponse(demoActivity(dimension)));
    }

    function fetchIncidents() {
      return Promise.resolve(makeResponse(demoIncidents()));
    }

    function mutateExperiment(payload = {}) {
      const id = payload.id === undefined || payload.id === null ? "" : String(payload.id);
      const enabled = Boolean(payload.enabled);
      const active = new Set(demoExperiments.enabled);
      const affected = id === "all"
        ? [...active]
        : id === "adaptiveRendering" && !enabled
          ? [id, "adaptiveRenderingAutomatic"]
          : id === "serverAlerts" && !enabled
            ? [id, ...ALERT_OPTIONS]
            : [id];
      for (const key of affected) {
        if (active.has(key) === enabled) continue;
        if (enabled) active.add(key);
        else active.delete(key);
        demoExperiments.changes.unshift({ ts: Date.now(), id: key, enabled });
      }
      demoExperiments.enabled = [...active];
      demoExperiments.changes.splice(20);
      demoExperiments.revision = Number(demoExperiments.revision || 0) + 1;
      return Promise.resolve(makeResponse(cloneExperiments()));
    }

    function fetchTuning() {
      return Promise.resolve(makeResponse(clone(ensureDemoTuning())));
    }

    function saveTuning(payload = {}) {
      const values = payload.values;
      const validationError = validateTuningValues(values);
      if (validationError) {
        return Promise.resolve(makeResponse({ error: validationError }, 400));
      }
      const demo = ensureDemoTuning();
      const changes = {};
      for (const field of TUNING_FIELDS) {
        if (values[field.name] !== demo.values[field.name]) {
          changes[field.name] = values[field.name];
          demo.values[field.name] = values[field.name];
        }
      }
      for (const name of TUNING_BOOLEANS) {
        if (values[name] !== demo.values[name]) {
          changes[name] = values[name];
          demo.values[name] = values[name];
        }
      }
      if (Object.keys(changes).length) {
        demo.audit.unshift({ at: Date.now(), changes });
        demo.audit.length = Math.min(demo.audit.length, 24);
        demo.revision = Number(demo.revision || 0) + 1;
      }
      return Promise.resolve(makeResponse(clone(demo)));
    }

    function fetchDoctor() {
      return Promise.resolve(makeResponse(demoServerChecks()));
    }

    function downloadBackup() {
      const manifest = buildDemoBackupManifest();
      const text = JSON.stringify(manifest, null, 2) + "\n";
      const blob = new Blob([text], { type: "application/json" });
      return Promise.resolve({
        response: makeResponse(manifest),
        filename: "mc-webview-atlas-backup-demo.json",
        blob,
      });
    }

    function demoReplayTour(eventId) {
      const event = (ensureDemoCommunity().events || []).find(item => String(item.id) === String(eventId));
      if (!event || communityEventStatus(event, Date.now()) !== "ended" || !event.recapPublished) {
        return makeResponse({ error: "Choose an ended event with a published recap." }, 409);
      }
      const progress = demoEventTourProgress(eventId);
      return makeResponse({
        schemaVersion: 1, kind: "tour", pins: [], route: [], tiles: [],
        frames: [{ atMs: 0, phase: "start" }, {
          atMs: Math.max(1, event.endsAt - event.startsAt), phase: "end",
          attendance: progress?.enrolledCount ?? 0, completed: progress?.completedCount ?? 0,
        }],
      });
    }

    function demoReplayIncident(incident) {
      const index = Number(incident);
      const report = Number.isInteger(index) && index >= 0 ? demoIncidents().reports[index] : null;
      if (!report) return makeResponse({ error: "Choose an available incident report." }, 404);
      const rows = Array.isArray(report.rows) ? report.rows.slice(0, 120) : [];
      const first = rows[0]?.ts ?? report.started;
      const frames = rows.map(row => ({
        atMs: Math.max(0, row.ts - first), mspt: row.mspt, tps: row.tps,
        loadedChunks: row.chunks, queuedChunks: row.queue,
      }));
      return makeResponse({
        schemaVersion: 1, kind: "incident", pins: [], route: [], tiles: [],
        frames: frames.length ? frames : [{ atMs: 0, mspt: report.peak }],
      });
    }

    function downloadReplay(params = {}) {
      if (params.kind === "tour") return Promise.resolve(demoReplayTour(params.eventId));
      if (params.kind === "incident") return Promise.resolve(demoReplayIncident(params.incident));
      return Promise.resolve(makeResponse({ error: "Unsupported replay export kind." }, 400));
    }

    function fetchHistory(range) {
      const minutes = range === "1h" ? 60 : range === "7d" ? 10080 : 1440;
      const now = Date.now();
      return Promise.resolve(makeResponse({ serverTime: now, history: demoHistory(now, minutes) }));
    }

    function mutateRender(payload = {}) {
      const action = String(payload.action || "");
      if (action === "start") {
        const radiusChunks = Math.max(1, Math.min(128, Math.round(Number(payload.radiusChunks) || 16)));
        const queued = Math.min(2048, (radiusChunks * 2 + 1) * (radiusChunks * 2 + 1));
        demoPaused = false;
        demoQueued += queued;
        return Promise.resolve(makeResponse({ ok: true, queued }));
      }
      if (action === "world") {
        const queued = 4096;
        demoPaused = false;
        demoQueued += queued;
        return Promise.resolve(makeResponse({ ok: true, queued }));
      }
      if (action === "stop") {
        demoQueued = 0;
        demoPaused = true;
        return Promise.resolve(makeResponse({ ok: true }));
      }
      if (action === "region") {
        const rx = payload.rx;
        const rz = payload.rz;
        const validInteger = value => Number.isInteger(value) && value >= -58594 && value <= 58593;
        if (!validInteger(rx) || !validInteger(rz)) {
          return Promise.resolve(makeResponse({
            error: "Region coordinates must be integers from -58594 to 58593.",
          }, 400));
        }
        if (demoPaused) {
          return Promise.resolve(makeResponse({
            error: "Rendering is paused. Start a render to resume.",
          }, 409));
        }
        demoQueued += 1024;
        return Promise.resolve(makeResponse({ queued: true }, 202));
      }
      if (action === "reset") {
        demoPaused = false;
        demoQueued = 2048;
        return Promise.resolve(makeResponse({ queued: true }, 202));
      }
      return Promise.resolve(makeResponse({ error: "Unknown render action." }, 400));
    }

    function sendDiscordTest() {
      return Promise.resolve(makeResponse({ ok: true }));
    }

    function setStorageScenario(value) {
      demoStorageScenario = value === "nearLimit" || value === "recovery" ? value : "healthy";
      const data = ensureDemoCommunity();
      data.storageHealth = createDemoStorageHealth(demoStorageScenario, Array.isArray(data.events) ? data.events.length : 0);
      return demoStorageScenario;
    }

    function getStorageScenario() {
      return demoStorageScenario;
    }

    function getScenarioState() {
      if (!demoScenario) return null;
      return { started: demoScenario.started, recovered: Boolean(demoScenario.recovered) };
    }

    function startScenario() {
      endScenario();
      demoScenario = {
        started: Date.now() - 75000,
        recovered: false,
        previous: [...demoExperiments.enabled],
      };
      demoExperiments.enabled = [...new Set([
        ...demoExperiments.enabled,
        "serverAlerts",
        "alertLowTps",
        "incidentCapture",
        "adaptiveRendering",
        "adaptiveRenderingAutomatic",
      ])];
      return getScenarioState();
    }

    function toggleRecovery() {
      if (!demoScenario) return null;
      demoScenario.recovered = !demoScenario.recovered;
      return getScenarioState();
    }

    function endScenario() {
      if (!demoScenario) return;
      demoExperiments.enabled = demoScenario.previous;
      demoScenario = null;
    }

    function getAlerts(flags) {
      return demoAlerts(Array.isArray(flags) ? flags : demoExperiments.enabled);
    }

    function getWeeklyEnabled() {
      return Boolean(ensureDemoTuning().values.hourlyRollupsEnabled);
    }

    function getRenderState() {
      return { paused: demoPaused, queued: demoQueued, rendered: demoRendered };
    }

    return Object.freeze({
      mode: "demo",
      isDemo: true,
      adminFetch,
      subscribeAdmin,
      fetchMetricsAndPlayers,
      fetchPortalPairs,
      mutatePortalPair,
      fetchCommunity,
      mutateCommunity,
      fetchTourProgress,
      fetchAccess,
      mutateAccess,
      fetchDiagnostics,
      fetchPlayerSession,
      sendAlertTest,
      fetchChunkActivity,
      fetchIncidents,
      mutateExperiment,
      fetchTuning,
      saveTuning,
      fetchDoctor,
      downloadBackup,
      downloadReplay,
      fetchHistory,
      mutateRender,
      sendDiscordTest,
      setStorageScenario,
      getStorageScenario,
      getScenarioState,
      startScenario,
      toggleRecovery,
      endScenario,
      getAlerts,
      getWeeklyEnabled,
      getRenderState,
    });
  }

  const api = Object.freeze({ createAdminDemoAdapter });
  if (typeof globalThis !== "undefined") {
    globalThis.McWebViewAdminDemoAdapter = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
