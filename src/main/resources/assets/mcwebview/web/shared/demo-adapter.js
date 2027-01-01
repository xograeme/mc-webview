(() => {
  "use strict";

  function cloneJson(value) {
    if (value === undefined || value === null) return value;
    return JSON.parse(JSON.stringify(value));
  }

  function responseLike(status, body) {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => cloneJson(body),
    };
  }

  // Demo Data Generator (for previewing without a live server)
  const demoActors = [
    { name: "Alex", uuid: "00000000-0000-0000-0000-000000000001", dim: "minecraft:overworld", cx: 40, cz: -30, rx: 140, rz: 110, speed: 0.22, phase: 0.2, y: 71, health: 20, ping: 24, gamemode: "survival", voice: { connected: true, speaking: true, muted: false, group: "Spawn Squad" } },
    { name: "Steve", uuid: "00000000-0000-0000-0000-000000000002", dim: "minecraft:overworld", cx: -180, cz: 120, rx: 95, rz: 160, speed: -0.18, phase: 1.7, y: 64, health: 17.5, ping: 41, gamemode: "survival", voice: { connected: true, speaking: false, muted: false, group: "Spawn Squad" } },
    { name: "KaiBuilder", uuid: "00000000-0000-0000-0000-000000000003", dim: "minecraft:overworld", cx: 210, cz: 185, rx: 65, rz: 50, speed: 0.31, phase: 3.1, y: 92, health: 20, ping: 18, gamemode: "creative", voice: { connected: true, speaking: false, muted: true, group: "Builders" } },
    { name: "NetherRunner", uuid: "00000000-0000-0000-0000-000000000004", dim: "minecraft:the_nether", cx: -35, cz: 60, rx: 85, rz: 70, speed: 0.28, phase: 0.9, y: 118, health: 14, ping: 63, gamemode: "survival", voice: { connected: true, speaking: true, muted: false, group: "" } },
    { name: "EnderScout", uuid: "00000000-0000-0000-0000-000000000005", dim: "minecraft:the_end", cx: 0, cz: 0, rx: 120, rz: 120, speed: 0.25, phase: 2.4, y: 62, health: 19, ping: 32, gamemode: "survival", voice: null },
  ];

  function createDemoPins() {
    return [
      {
        id: "demo-spawn-town",
        name: "Spawn Plaza",
        category: "town",
        dimension: "minecraft:overworld",
        x: 0,
        y: 65,
        z: 0,
        note: "Community trading hall, anvil station, and starter supplies.",
        radius: 192,
        color: "#38bdf8",
        createdBy: "Admin",
        createdAt: Date.now() - 86400000 * 5,
        updatedAt: Date.now() - 86400000 * 2,
        locked: true,
      },
      {
        id: "demo-ow-portal",
        name: "Overworld Hub Portal",
        category: "portal",
        dimension: "minecraft:overworld",
        x: 96,
        y: 66,
        z: -64,
        note: "Main portal linked 1:8 directly to the Nether Roof Hub.",
        color: "#c084fc",
        createdBy: "Alex",
        createdAt: Date.now() - 86400000 * 4,
        updatedAt: Date.now() - 86400000 * 4,
        locked: false,
      },
      {
        id: "demo-nether-portal",
        name: "Nether Roof Hub",
        category: "portal",
        dimension: "minecraft:the_nether",
        x: 12,
        y: 118,
        z: -8,
        note: "Ice boat highways N/S/E/W. Paired with Overworld Hub Portal.",
        color: "#c084fc",
        createdBy: "NetherRunner",
        createdAt: Date.now() - 86400000 * 4,
        updatedAt: Date.now() - 86400000 * 3,
        locked: false,
      },
      {
        id: "demo-ow-east-portal",
        name: "East Ridge Portal",
        category: "portal",
        dimension: "minecraft:overworld",
        x: 240,
        y: 68,
        z: -180,
        note: "Offset ridge portal linked to Crimson Outpost Portal in the Nether.",
        color: "#c084fc",
        createdBy: "KaiBuilder",
        createdAt: Date.now() - 86400000 * 3,
        updatedAt: Date.now() - 86400000 * 3,
        locked: false,
      },
      {
        id: "demo-nether-east-portal",
        name: "Crimson Outpost Portal",
        category: "portal",
        dimension: "minecraft:the_nether",
        x: 95,
        y: 64,
        z: -120,
        note: "Crimson outpost crossing, intentionally offset from 1:8.",
        color: "#c084fc",
        createdBy: "NetherRunner",
        createdAt: Date.now() - 86400000 * 3,
        updatedAt: Date.now() - 86400000 * 2,
        locked: false,
      },
      {
        id: "demo-nether-bastion",
        name: "Basalt Bridge Outpost",
        category: "poi",
        dimension: "minecraft:the_nether",
        x: 92,
        y: 118,
        z: -74,
        note: "Packed-ice highway terminus beyond the Nether Roof Hub.",
        color: "#f97316",
        createdBy: "NetherRunner",
        createdAt: Date.now() - 86400000 * 3,
        updatedAt: Date.now() - 86400000 * 2,
        locked: false,
      },
      {
        id: "demo-iron-farm",
        name: "Iron & Villager Farm",
        category: "farm",
        dimension: "minecraft:overworld",
        x: -184,
        y: 72,
        z: 128,
        note: "400+ ingots/hr. Please close the trapdoor behind you!",
        color: "#eab308",
        createdBy: "Steve",
        createdAt: Date.now() - 86400000 * 2,
        updatedAt: Date.now() - 86400000 * 2,
        locked: false,
      },
      {
        id: "demo-alex-base",
        name: "Cliffside Base",
        category: "base",
        dimension: "minecraft:overworld",
        x: 145,
        y: 84,
        z: -110,
        note: "Auto-sorter storage room and level-30 enchanting library.",
        color: "#22c55e",
        createdBy: "Alex",
        createdAt: Date.now() - 86400000,
        updatedAt: Date.now() - 86400000,
        locked: false,
      },
      {
        id: "demo-end-xp",
        name: "Enderman XP Platform",
        category: "poi",
        dimension: "minecraft:the_end",
        x: 0,
        y: 62,
        z: 120,
        note: "Level 0 to 30 in 45 seconds. Bring a Sweeping Edge sword.",
        color: "#f97316",
        createdBy: "EnderScout",
        createdAt: Date.now() - 43200000,
        updatedAt: Date.now() - 43200000,
        locked: false,
      },
    ];
  }

  function generateDemoSnapshot(pins) {
    const now = (typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now()) / 1000;
    const players = demoActors.map((a) => {
      const ang = now * a.speed + a.phase;
      const x = a.cx + Math.cos(ang) * a.rx;
      const z = a.cz + Math.sin(ang * 1.3) * a.rz;
      const dx = -Math.sin(ang) * a.rx * a.speed;
      const dz = Math.cos(ang * 1.3) * a.rz * a.speed * 1.3;
      // Convert velocity vector (dx, dz) to Minecraft yaw
      const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
      return {
        name: a.name,
        uuid: a.uuid,
        x: Math.round(x * 10) / 10,
        y: a.y,
        z: Math.round(z * 10) / 10,
        yaw: Math.round(yaw * 10) / 10,
        dimension: a.dim,
        health: a.health,
        maxHealth: 20,
        gamemode: a.gamemode,
        ping: a.ping,
        ...(a.voice ? { voice: { ...a.voice } } : {}),
      };
    });

    return {
      serverName: "Survival SMP (Demo Preview)",
      version: "1.21.11",
      voiceChatAvailable: true,
      onlineCount: players.length,
      totalOnlineCount: players.length,
      maxPlayers: 20,
      tps: 20.0,
      mspt: 14.2,
      worldTime: Math.floor((11200 + now * 80) % 24000) + 24000 * 14,
      weather: "clear",
      spawn: { x: 0, y: 64, z: 0 },
      dimensions: ["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"],
      players,
      pins: pins.map((p) => ({ ...p })),
      portalPairs: [
        { id: "demo-hub-link", overworldId: "demo-ow-portal", netherId: "demo-nether-portal" },
        { id: "demo-east-link", overworldId: "demo-ow-east-portal", netherId: "demo-nether-east-portal" },
      ],
      pinsEnabled: true,
      activityEnabled: true,
      activity: [
        { id: 6, type: "death", player: "Steve", uuid: "00000000-0000-0000-0000-000000000002", message: "Steve fell from a high place", dimension: "minecraft:overworld", x: -48, y: 74, z: 96, timestamp: Date.now() - 240000 },
        { id: 5, type: "chat", player: "Alex", uuid: "00000000-0000-0000-0000-000000000001", message: "Just finished the ice highway to the End portal!", timestamp: Date.now() - 18000 },
        { id: 4, type: "advancement", player: "EnderScout", uuid: "00000000-0000-0000-0000-000000000005", message: "EnderScout has made the advancement [Free the End]", timestamp: Date.now() - 95000 },
        { id: 3, type: "death", player: "NetherRunner", uuid: "00000000-0000-0000-0000-000000000004", message: "NetherRunner tried to swim in lava", dimension: "minecraft:the_nether", x: -35, y: 31, z: 60, timestamp: Date.now() - 210000 },
        { id: 2, type: "join", player: "KaiBuilder", uuid: "00000000-0000-0000-0000-000000000003", message: "joined the server", timestamp: Date.now() - 420000 },
        { id: 1, type: "chat", player: "Steve", uuid: "00000000-0000-0000-0000-000000000002", message: "Iron farm is stocked if anyone needs blocks", timestamp: Date.now() - 780000 },
      ],
      leaderboards: {
        playtime: [
          { name: "Alex", uuid: "00000000-0000-0000-0000-000000000001", value: 152100, online: true },
          { name: "KaiBuilder", uuid: "00000000-0000-0000-0000-000000000003", value: 118800, online: true },
          { name: "Steve", uuid: "00000000-0000-0000-0000-000000000002", value: 84600, online: true },
          { name: "NetherRunner", uuid: "00000000-0000-0000-0000-000000000004", value: 49200, online: true },
          { name: "EnderScout", uuid: "00000000-0000-0000-0000-000000000005", value: 27400, online: true },
        ],
        distance: [
          { name: "EnderScout", uuid: "00000000-0000-0000-0000-000000000005", value: 184200, online: true },
          { name: "Alex", uuid: "00000000-0000-0000-0000-000000000001", value: 142900, online: true },
          { name: "NetherRunner", uuid: "00000000-0000-0000-0000-000000000004", value: 96400, online: true },
          { name: "KaiBuilder", uuid: "00000000-0000-0000-0000-000000000003", value: 64100, online: true },
          { name: "Steve", uuid: "00000000-0000-0000-0000-000000000002", value: 38500, online: true },
        ],
        deaths: [
          { name: "NetherRunner", uuid: "00000000-0000-0000-0000-000000000004", value: 19, online: true },
          { name: "Steve", uuid: "00000000-0000-0000-0000-000000000002", value: 11, online: true },
          { name: "EnderScout", uuid: "00000000-0000-0000-0000-000000000005", value: 7, online: true },
          { name: "Alex", uuid: "00000000-0000-0000-0000-000000000001", value: 3, online: true },
          { name: "KaiBuilder", uuid: "00000000-0000-0000-0000-000000000003", value: 1, online: true },
        ],
      },
      terrainEnabled: true,
      tiles: {
        "minecraft:overworld": { "-1,-1": 1, "0,-1": 1, "-1,0": 1, "0,0": 1 },
        "minecraft:the_nether": { "-1,-1": 1, "0,-1": 1, "-1,0": 1, "0,0": 1 },
        "minecraft:the_end": { "-1,-1": 1, "0,-1": 1, "-1,0": 1, "0,0": 1 },
      },
      tileStats: { regions: 12, queuedChunks: 0, tileSize: 512 },
      updatedAt: Date.now(),
    };
  }

  const DEFAULT_DEMO_COLLECTIONS = [
    { id: "demo-hub-tour", name: "Hub tour", pinIds: ["demo-spawn-town", "demo-ow-portal"] },
    { id: "demo-portal-tour", name: "Cross-Portal Landmark Tour", pinIds: ["demo-spawn-town", "demo-ow-portal", "demo-nether-portal", "demo-nether-bastion"] },
  ];

  function createDemoCollections() {
    return DEFAULT_DEMO_COLLECTIONS.map((group) => ({ ...group, pinIds: [...group.pinIds] }));
  }

  const DEMO_TOUR_STOPS = ["demo-spawn-town", "demo-ow-portal", "demo-nether-portal", "demo-nether-bastion"];

  const DEMO_COMMUNITY_DATA = {
    enabled: true,
    announcements: [
      {
        id: "demo-community-welcome",
        title: "Welcome to the community hub",
        body: "Check the featured collections below for highlighted places on the map.",
        publishedAt: Date.now() - 2 * 60 * 60 * 1000,
        expiresAt: 0,
      },
      {
        id: "demo-community-event",
        title: "Weekend build meetup",
        body: "Meet at Spawn Plaza on Saturday. Bring blocks and a spare pickaxe!",
        publishedAt: Date.now() - 26 * 60 * 60 * 1000,
        expiresAt: 0,
      },
    ],
    events: [
      {
        id: "demo-event-spawn-plaza",
        title: "Spawn Plaza Community Build",
        description: "Join a relaxed build session around the Spawn Plaza. Supplies and an anvil station are available in the trading hall.",
        startsAt: Date.now() + 2 * 60 * 60 * 1000,
        endsAt: Date.now() + 4 * 60 * 60 * 1000,
        targetType: "area",
        areaPinId: "demo-spawn-town",
        routePinIds: [],
        publishedAt: Date.now() - 60 * 60 * 1000,
        cancelledAt: 0,
        updatedAt: Date.now() - 60 * 60 * 1000,
        enrolledCount: 4,
        completedCount: 1,
      },
      {
        id: "demo-event-portal-tour",
        title: "Cross-Portal Landmark Tour",
        description: "A guided route from Spawn Plaza through the Overworld and Nether hubs. Meet at the first stop.",
        startsAt: Date.now() + 24 * 60 * 60 * 1000,
        endsAt: 0,
        targetType: "route",
        areaPinId: "",
        routePinIds: [...DEMO_TOUR_STOPS],
        publishedAt: Date.now() - 2 * 60 * 60 * 1000,
        cancelledAt: 0,
        updatedAt: Date.now() - 2 * 60 * 60 * 1000,
        enrolledCount: 2,
        completedCount: 0,
      },
      {
        id: "demo-event-archived-landmark-tour",
        title: "Cross-Portal Landmark Tour Recap",
        description: "A completed guided route from Spawn Plaza through the Overworld and Nether hubs.",
        startsAt: Date.now() - 3 * 24 * 60 * 60 * 1000,
        endsAt: Date.now() - 2 * 24 * 60 * 60 * 1000,
        targetType: "route",
        areaPinId: "",
        routePinIds: [...DEMO_TOUR_STOPS],
        publishedAt: Date.now() - 4 * 24 * 60 * 60 * 1000,
        cancelledAt: 0,
        updatedAt: Date.now() - 2 * 24 * 60 * 60 * 1000,
        enrolledCount: 3,
        completedCount: 2,
        recap: {
          attendance: 3,
          completed: 2,
          results: [
            { name: "Alex", completed: true },
            { name: "Sam", completed: true },
            { name: "Pat", completed: false },
          ],
        },
      },
      {
        id: "demo-event-winter-hunt",
        title: "Winter Lantern Scavenger Hunt",
        description: "Follow the clues one stage at a time through spawn. Join in-game and check in at each hidden lantern to reveal the next clue.",
        startsAt: Date.now() + 12 * 60 * 60 * 1000,
        endsAt: 0,
        targetType: "route",
        areaPinId: "",
        routePinIds: [],
        huntMode: true,
        sequentialClues: true,
        stageCount: 3,
        firstClue: "Begin where traders gather beneath the spawn lanterns.",
        clues: [],
        destination: {
          type: "hunt",
          available: true,
          stageCount: 3,
          sequentialClues: true,
          firstClue: "Begin where traders gather beneath the spawn lanterns.",
        },
        publishedAt: Date.now() - 3 * 60 * 60 * 1000,
        cancelledAt: 0,
        updatedAt: Date.now() - 3 * 60 * 60 * 1000,
        enrolledCount: 1,
        completedCount: 0,
      },
    ],
    featuredCollections: [
      { id: "demo-portal-tour", name: "Cross-Portal Landmark Tour" },
      { id: "demo-hub-tour", name: "Hub tour" },
    ],
  };

  const DEMO_COMMUNITY_WALKTHROUGH = [
    {
      eventId: "demo-event-portal-tour",
      title: "Route",
      text: "View on map opens a read-only route. On a server, use the join command on the card and visit each stop during the event.",
    },
    {
      eventId: "demo-event-winter-hunt",
      title: "Scavenger hunt",
      text: "The map shows the first clue. In Minecraft, reach each checkpoint to unlock the next clue. Check your progress with /tour status.",
    },
    {
      eventId: "demo-event-archived-landmark-tour",
      title: "Recap",
      text: "Three players joined and two finished. Copy recap link shares this result. Names appear only when both the organiser and each named player agree.",
    },
  ];

  // Client-side RFC 5545 .ics serializer (Demo Preview only)
  let icsTextEncoder = null;

  function getIcsTextEncoder() {
    if (!icsTextEncoder) icsTextEncoder = new globalThis.TextEncoder();
    return icsTextEncoder;
  }

  function slugifyEventFilename(title) {
    const raw = typeof title === "string" ? title : "";
    const normalized = typeof raw.normalize === "function"
      ? raw.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      : raw;
    const slug = normalized
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64)
      .replace(/-+$/g, "");
    return slug ? `${slug}.ics` : "mcwebview-event.ics";
  }

  function formatIcsUtc(ms) {
    const date = new Date(Number(ms));
    if (!Number.isFinite(date.getTime())) return "";
    const pad = (value, len = 2) => String(value).padStart(len, "0");
    return (
      pad(date.getUTCFullYear(), 4)
      + pad(date.getUTCMonth() + 1)
      + pad(date.getUTCDate())
      + "T"
      + pad(date.getUTCHours())
      + pad(date.getUTCMinutes())
      + pad(date.getUTCSeconds())
      + "Z"
    );
  }

  function escapeIcsText(value) {
    return String(value ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "")
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\n/g, "\\n");
  }

  function foldIcsLine(line) {
    const input = String(line ?? "");
    const encoder = getIcsTextEncoder();
    if (encoder.encode(input).length <= 75) return input;
    const parts = [];
    let current = "";
    let currentBytes = 0;
    for (const ch of input) {
      const chBytes = encoder.encode(ch).length;
      const limit = parts.length === 0 ? 75 : 74;
      if (currentBytes + chBytes > limit && current) {
        parts.push(current);
        current = ch;
        currentBytes = chBytes;
      } else {
        current += ch;
        currentBytes += chBytes;
      }
    }
    if (current) parts.push(current);
    return parts.join("\r\n ");
  }

  function buildDemoEventIcs(event, eventUrl) {
    if (!event || typeof event !== "object") return "";
    const startUtc = formatIcsUtc(event.startsAt);
    if (!startUtc) return "";
    const sanitizedId = String(event.id ?? "")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "unknown";
    const nowUtc = formatIcsUtc(Date.now());
    const modifiedSource = event.updatedAt > 0
      ? event.updatedAt
      : (event.publishedAt > 0 ? event.publishedAt : event.startsAt);
    const modifiedUtc = formatIcsUtc(modifiedSource) || startUtc;
    const safeUrl = String(eventUrl ?? "").replace(/[\x00-\x1f\x7f]/g, "");
    const publicDescription = typeof event.description === "string" ? event.description.trim() : "";
    const descriptionParts = [];
    if (publicDescription) descriptionParts.push(publicDescription);
    descriptionParts.push(
      "The map link always has the current schedule. An imported calendar copy may go stale if this event is rescheduled or cancelled."
    );
    if (safeUrl) descriptionParts.push(`Map link: ${safeUrl}`);

    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//MC WebView//Community Events//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      `UID:event-${sanitizedId}@mcwebview`,
      `DTSTAMP:${nowUtc}`,
      `LAST-MODIFIED:${modifiedUtc}`,
      "SEQUENCE:0",
      `DTSTART:${startUtc}`,
    ];
    if (event.endsAt > event.startsAt) {
      const endUtc = formatIcsUtc(event.endsAt);
      if (endUtc) lines.push(`DTEND:${endUtc}`);
    }
    lines.push(`SUMMARY:${escapeIcsText(event.title || "Community Event")}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descriptionParts.join("\n\n"))}`);
    if (safeUrl) lines.push(`URL:${safeUrl}`);
    lines.push("STATUS:CONFIRMED");
    lines.push("END:VEVENT");
    lines.push("END:VCALENDAR");
    return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
  }

  function downloadDemoEventIcs(doc, event, eventUrl) {
    if (!event || !event.id) return "";
    const ics = buildDemoEventIcs(event, eventUrl);
    if (!ics) return "";
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const link = doc.createElement("a");
    link.href = objectUrl;
    link.download = slugifyEventFilename(event.title);
    link.rel = "noopener";
    link.style.display = "none";
    doc.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    }
    return ics;
  }

  // Synthetic terrain / elevation tile builders
  function isDemoChunkExplored(dimId, wx, wz) {
    const cx = Math.floor(wx / 16);
    const cz = Math.floor(wz / 16);
    const chunkNoise = Math.sin(cx * 0.55 + cz * 0.31) * 2.4 + Math.cos(cx * 0.27 - cz * 0.63) * 1.9;
    const dist = Math.hypot(cx, cz);

    if (dimId === "minecraft:the_end") {
      if (dist < 10.5 + chunkNoise * 0.5) return true;
      // Bridge & platform south toward Enderman XP farm (0, 120 -> chunk 0, 7.5)
      if (Math.abs(cx) <= 1 && cz >= 0 && cz <= 12) return true;
      if (Math.hypot(cx - 14, cz + 10) < 4.5 + chunkNoise * 0.4) return true;
      if (Math.hypot(cx + 15, cz - 9) < 4.2 + chunkNoise * 0.35) return true;
      return false;
    }

    if (dimId === "minecraft:the_nether") {
      if (dist < 8.5 + chunkNoise * 0.65) return true;
      // Cardinal ice-boat highway corridors
      if (Math.abs(cx) <= 1 && Math.abs(cz) <= 22) return true;
      if (Math.abs(cz) <= 1 && Math.abs(cx) <= 22) return true;
      // Explored pocket around NetherRunner (-35, 60 -> chunk -2, 3) & outpost
      if (Math.hypot(cx + 10, cz - 11) < 4.4 + chunkNoise * 0.4) return true;
      return false;
    }

    // Overworld: organic explored continent around spawn + arms to demo bases/farms + outposts
    if (dist < 13.5 + chunkNoise * 1.1) return true;
    // Corridor & pocket around Alex's Cliffside Base (145, -110 -> chunk 9, -7)
    if (Math.hypot(cx - 11, cz + 8) < 5.2 + chunkNoise * 0.5) return true;
    // Corridor & pocket around Iron Farm (-184, 128 -> chunk -12, 8)
    if (Math.hypot(cx + 12, cz - 9) < 5.5 + chunkNoise * 0.5) return true;
    // Pocket around KaiBuilder (210, 185 -> chunk 13, 11)
    if (Math.hypot(cx - 14, cz - 12) < 5.8 + chunkNoise * 0.5) return true;
    // Winding river/trail exploration arm to the northwest
    const armDist = Math.abs(cz + cx * 0.65 + Math.sin(cx * 0.35) * 2.2);
    if (cx < -6 && cx > -26 && armDist < 2.1) return true;
    return false;
  }

  function sampleDemoSurface(dimId, wx, wz) {
    if (!isDemoChunkExplored(dimId, wx, wz)) {
      return { y: null, biome: null };
    }
    const n1 = Math.sin(wx * 0.008) * Math.cos(wz * 0.008);
    const n2 = Math.sin((wx + wz) * 0.019) * 0.45;
    const n3 = Math.cos((wx - wz * 1.3) * 0.041) * 0.2;
    const h = n1 + n2 + n3;

    if (dimId === "minecraft:the_end") {
      const dist = Math.hypot(wx, wz);
      const island = dist < 150 + n2 * 45 || (h > 0.72 && dist > 230);
      if (!island) return { y: null, biome: null };
      return { y: Math.round(58 + h * 18), biome: dist < 170 ? "minecraft:the_end" : "minecraft:end_highlands" };
    }
    if (dimId === "minecraft:the_nether") {
      const y = h < -0.35 ? 31 : Math.round(52 + (h + 0.35) * 65);
      const biome = h < -0.35 ? "minecraft:nether_wastes" : h > 0.55 ? "minecraft:crimson_forest" : "minecraft:soul_sand_valley";
      return { y, biome };
    }
    // Overworld with tall 2032-style peaks in demo
    let y;
    if (h < -0.32) {
      y = Math.round(62 + (h + 0.32) * 85);
    } else if (h < 0.6) {
      y = Math.round(64 + (h + 0.32) * 105);
    } else {
      const peak = h - 0.6;
      y = Math.round(160 + peak * 340 + peak * peak * 520);
    }
    let biome;
    if (h < -0.32) biome = "minecraft:deep_ocean";
    else if (h < -0.22) biome = "minecraft:beach";
    else if (h < 0.25) biome = "minecraft:plains";
    else if (h < 0.6) biome = "terralith:shield";
    else if (h < 0.92) biome = "terralith:alpine_highlands";
    else biome = "terralith:glacial_chasm";
    return { y, biome };
  }

  function elevationColorRgb(y) {
    const stops = [
      [-64, 16, 42, 104],
      [0, 18, 92, 152],
      [64, 24, 156, 156],
      [112, 56, 184, 84],
      [160, 232, 212, 72],
      [260, 232, 114, 36],
      [360, 212, 56, 120],
      [900, 216, 128, 224],
      [2032, 244, 247, 251],
    ];
    if (y <= stops[0][0]) return [stops[0][1], stops[0][2], stops[0][3]];
    for (let i = 1; i < stops.length; i++) {
      if (y <= stops[i][0]) {
        const a = stops[i - 1];
        const b = stops[i];
        const t = (y - a[0]) / (b[0] - a[0]);
        return [
          Math.round(a[1] + (b[1] - a[1]) * t),
          Math.round(a[2] + (b[2] - a[2]) * t),
          Math.round(a[3] + (b[3] - a[3]) * t),
        ];
      }
    }
    const last = stops[stops.length - 1];
    return [last[1], last[2], last[3]];
  }

  function normalizeDemoTileScale(scale) {
    const n = Number(scale);
    return n === 4 || n === 16 ? n : 1;
  }

  function buildDemoElevationTile(doc, dimId, rx, rz, tileSize, scale = 1) {
    const size = scale > 1 ? 256 : 128;
    const tileSpan = tileSize * scale;
    const originX = rx * tileSpan;
    const originZ = rz * tileSpan;
    const c = doc.createElement("canvas");
    c.width = size;
    c.height = size;
    const tctx = c.getContext("2d");
    const imgData = tctx.createImageData(size, size);
    const data = imgData.data;
    const heights = new Array(size * size);
    const step = tileSpan / size;

    for (let py = 0; py < size; py++) {
      const wz = originZ + py * step;
      for (let px = 0; px < size; px++) {
        const wx = originX + px * step;
        heights[py * size + px] = sampleDemoSurface(dimId, wx, wz).y;
      }
    }

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const i = py * size + px;
        const y = heights[i];
        const idx = i * 4;
        if (y === null || y === undefined) {
          data[idx + 3] = 0;
          continue;
        }
        const [r, g, b] = elevationColorRgb(y);
        const band = Math.floor(y / 32);
        const northY = py > 0 ? heights[i - size] : y;
        const westY = px > 0 ? heights[i - 1] : y;
        const contour =
          (northY !== null && Math.floor(northY / 32) !== band) ||
          (westY !== null && Math.floor(westY / 32) !== band);
        const mult = contour ? 0.55 : 1.0;
        data[idx] = Math.round(r * mult);
        data[idx + 1] = Math.round(g * mult);
        data[idx + 2] = Math.round(b * mult);
        data[idx + 3] = 255;
      }
    }

    tctx.putImageData(imgData, 0, 0);
    return c;
  }

  function buildDemoTerrainTile(doc, dimId, rx, rz, tileSize, scale = 1) {
    const size = scale > 1 ? 256 : 128;
    const tileSpan = tileSize * scale;
    const originX = rx * tileSpan;
    const originZ = rz * tileSpan;
    const c = doc.createElement("canvas");
    c.width = size;
    c.height = size;
    const tctx = c.getContext("2d");
    const imgData = tctx.createImageData(size, size);
    const data = imgData.data;

    const step = tileSpan / size;
    for (let py = 0; py < size; py++) {
      const wz = originZ + py * step;
      for (let px = 0; px < size; px++) {
        const wx = originX + px * step;
        const idx = (py * size + px) * 4;

        if (!isDemoChunkExplored(dimId, wx, wz)) {
          data[idx + 3] = 0;
          continue;
        }

        const n1 = Math.sin(wx * 0.008) * Math.cos(wz * 0.008);
        const n2 = Math.sin((wx + wz) * 0.019) * 0.45;
        const n3 = Math.cos((wx - wz * 1.3) * 0.041) * 0.2;
        const h = n1 + n2 + n3;

        if (dimId === "minecraft:the_end") {
          const dist = Math.hypot(wx, wz);
          const island = dist < 150 + n2 * 45 || (h > 0.72 && dist > 230);
          if (!island) {
            data[idx + 3] = 0;
            continue;
          }
          const shade = 0.85 + Math.max(-0.2, Math.min(0.2, n3));
          data[idx] = Math.round(218 * shade);
          data[idx + 1] = Math.round(212 * shade);
          data[idx + 2] = Math.round(158 * shade);
          data[idx + 3] = 255;
        } else if (dimId === "minecraft:the_nether") {
          if (h < -0.35) {
            data[idx] = 226;
            data[idx + 1] = 94;
            data[idx + 2] = 26;
            data[idx + 3] = 255;
          } else if (h > 0.65) {
            data[idx] = 54;
            data[idx + 1] = 24;
            data[idx + 2] = 26;
            data[idx + 3] = 255;
          } else {
            const shade = 0.85 + n3 * 0.5;
            data[idx] = Math.round(112 * shade);
            data[idx + 1] = Math.round(44 * shade);
            data[idx + 2] = Math.round(44 * shade);
            data[idx + 3] = 255;
          }
        } else {
          // Overworld procedural demo (water, sand, grass, forest, mountain, snow)
          let r, g, b;
          if (h < -0.32) {
            const depth = Math.min(1, (-0.32 - h) * 1.4);
            r = 56 * (1 - depth) + 22 * depth;
            g = 138 * (1 - depth) + 54 * depth;
            b = 194 * (1 - depth) + 114 * depth;
          } else if (h < -0.22) {
            r = 216; g = 205; b = 152;
          } else if (h < 0.25) {
            r = 104; g = 158; b = 74;
          } else if (h < 0.6) {
            r = 62; g = 112; b = 52;
          } else if (h < 0.92) {
            r = 124; g = 128; b = 134;
          } else {
            r = 236; g = 242; b = 248;
          }
          const shade = h < -0.32 ? 1.0 : 1.0 + n3 * 0.45;
          data[idx] = Math.max(0, Math.min(255, Math.round(r * shade)));
          data[idx + 1] = Math.max(0, Math.min(255, Math.round(g * shade)));
          data[idx + 2] = Math.max(0, Math.min(255, Math.round(b * shade)));
          data[idx + 3] = 255;
        }
      }
    }
    tctx.putImageData(imgData, 0, 0);
    return c;
  }

  const DEMO_BIOME_COLORS = Object.freeze({
    "minecraft:deep_ocean": [30, 72, 142],
    "minecraft:ocean": [46, 104, 180],
    "minecraft:beach": [224, 208, 152],
    "minecraft:plains": [130, 178, 92],
    "minecraft:desert": [224, 194, 112],
    "minecraft:forest": [58, 112, 70],
    "terralith:shield": [72, 128, 82],
    "terralith:alpine_highlands": [150, 152, 140],
    "terralith:glacial_chasm": [232, 244, 252],
    "minecraft:the_end": [214, 208, 156],
    "minecraft:end_highlands": [166, 138, 186],
    "minecraft:nether_wastes": [128, 62, 56],
    "minecraft:crimson_forest": [154, 40, 58],
    "minecraft:soul_sand_valley": [92, 74, 62],
  });

  const DEMO_BIOME_FALLBACK_COLORS = [
    [84, 148, 111],
    [177, 154, 86],
    [122, 112, 168],
    [178, 104, 84],
    [92, 142, 170],
    [142, 160, 92],
  ];

  function demoBiomeColorRgb(biomeId) {
    const key = String(biomeId || "");
    if (DEMO_BIOME_COLORS[key]) return DEMO_BIOME_COLORS[key];
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
    }
    return DEMO_BIOME_FALLBACK_COLORS[(hash >>> 0) % DEMO_BIOME_FALLBACK_COLORS.length];
  }

  function buildDemoBiomeTile(doc, dimId, rx, rz, tileSize, scale = 1) {
    const size = scale > 1 ? 256 : 128;
    const tileSpan = tileSize * scale;
    const originX = rx * tileSpan;
    const originZ = rz * tileSpan;
    const c = doc.createElement("canvas");
    c.width = size;
    c.height = size;
    const tctx = c.getContext("2d");
    const imgData = tctx.createImageData(size, size);
    const data = imgData.data;
    const step = tileSpan / size;

    for (let py = 0; py < size; py++) {
      const wz = originZ + py * step;
      for (let px = 0; px < size; px++) {
        const wx = originX + px * step;
        const idx = (py * size + px) * 4;
        const sample = sampleDemoSurface(dimId, wx, wz);
        if (!sample || sample.y === null || !sample.biome) {
          data[idx + 3] = 0;
          continue;
        }
        const [r, g, b] = demoBiomeColorRgb(sample.biome);
        const shade = 0.9 + 0.1 * Math.sin(wx * 0.013 + wz * 0.017);
        data[idx] = Math.max(0, Math.min(255, Math.round(r * shade)));
        data[idx + 1] = Math.max(0, Math.min(255, Math.round(g * shade)));
        data[idx + 2] = Math.max(0, Math.min(255, Math.round(b * shade)));
        data[idx + 3] = 255;
      }
    }
    tctx.putImageData(imgData, 0, 0);
    return c;
  }

  function createMapDemoAdapter(options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const doc = opts.document || globalThis.document;
    const pins = createDemoPins();
    let collections = createDemoCollections();
    let latestSnapshot = null;

    function buildSnapshot() {
      latestSnapshot = generateDemoSnapshot(pins);
      return latestSnapshot;
    }

    function getCollections() {
      return collections.map((group) => ({ ...group, pinIds: [...group.pinIds] }));
    }

    function getCommunityData() {
      return cloneJson(DEMO_COMMUNITY_DATA);
    }

    function fetchStatus() {
      return Promise.resolve(responseLike(200, buildSnapshot()));
    }

    function fetchCommunity() {
      return Promise.resolve(responseLike(200, DEMO_COMMUNITY_DATA));
    }

    function fetchCollections() {
      return Promise.resolve(responseLike(200, getCollections()));
    }

    function saveCollection({ id, payload, deleting } = {}) {
      if (deleting) {
        if (id) collections = collections.filter((group) => group.id !== id);
        return Promise.resolve(responseLike(200, {}));
      }
      const name = payload && typeof payload.name === "string" ? payload.name : "";
      const pinIds = payload && Array.isArray(payload.pinIds) ? [...payload.pinIds] : [];
      if (!id && collections.length >= 48) {
        return Promise.resolve(responseLike(400, { error: "Collection limit reached." }));
      }
      let saved;
      if (id) {
        const index = collections.findIndex((group) => group.id === id);
        saved = { id, name, pinIds };
        if (index >= 0) collections[index] = saved;
        else collections.push(saved);
      } else {
        saved = { id: `demo-${Date.now().toString(36)}`, name, pinIds };
        collections.push(saved);
      }
      return Promise.resolve(responseLike(200, saved));
    }

    function fetchCoverage(params = {}) {
      const snapshot = latestSnapshot || buildSnapshot();
      const dim = String(params.dim ?? "");
      const minRx = Number(params.minRx);
      const maxRx = Number(params.maxRx);
      const minRz = Number(params.minRz);
      const maxRz = Number(params.maxRz);
      const index = snapshot.tiles?.[dim];
      const rendered = [];
      if (Number.isFinite(minRx) && Number.isFinite(maxRx) && Number.isFinite(minRz) && Number.isFinite(maxRz)) {
        for (let rz = minRz; rz <= maxRz; rz++) {
          for (let rx = minRx; rx <= maxRx; rx++) {
            const key = rx + "," + rz;
            if (index?.[key] !== undefined) rendered.push(key);
          }
        }
      }
      return Promise.resolve(responseLike(200, {
        rendered,
        queued: [],
        hasRenderedTiles: Boolean(index && Object.keys(index).length),
      }));
    }

    function fetchInspect(dim, rx, rz) {
      return Promise.resolve(responseLike(200, sampleDemoSurface(dim, rx, rz)));
    }

    function renderTile(dim, rx, rz, kind, scale) {
      const tileSize = latestSnapshot?.tileStats?.tileSize || 512;
      const layer = kind === "elevation" || kind === "elev" || kind === true
        ? "elevation"
        : kind === "biome" ? "biome" : "terrain";
      const tileScale = normalizeDemoTileScale(scale);
      if (layer === "biome") {
        return buildDemoBiomeTile(doc, dim, rx, rz, tileSize, tileScale);
      }
      return layer === "elevation"
        ? buildDemoElevationTile(doc, dim, rx, rz, tileSize, tileScale)
        : buildDemoTerrainTile(doc, dim, rx, rz, tileSize, tileScale);
    }

    function savePin({ id, payload } = {}) {
      const now = Date.now();
      if (id) {
        const index = pins.findIndex((pin) => pin.id === id);
        if (index === -1) {
          return Promise.resolve(responseLike(404, { error: "Pin no longer exists." }));
        }
        if (pins[index].locked) {
          return Promise.resolve(responseLike(403, { error: "This pin is locked by an admin." }));
        }
        const saved = { ...pins[index], ...payload, updatedAt: now };
        pins[index] = saved;
        return Promise.resolve(responseLike(200, saved));
      }
      const saved = {
        id: "demo-" + now.toString(36) + "-" + Math.random().toString(36).slice(2, 6),
        ...payload,
        createdAt: now,
        updatedAt: now,
        locked: false,
      };
      pins.push(saved);
      return Promise.resolve(responseLike(200, saved));
    }

    function deletePin(pinId) {
      const index = pins.findIndex((pin) => pin.id === pinId);
      if (index === -1) {
        return Promise.resolve(responseLike(404, { error: "Pin no longer exists." }));
      }
      if (pins[index].locked) {
        return Promise.resolve(responseLike(403, { error: "This pin is locked by an admin." }));
      }
      pins.splice(index, 1);
      return Promise.resolve(responseLike(200, {}));
    }

    function downloadEventIcs(event, eventUrl) {
      return downloadDemoEventIcs(doc, event, eventUrl);
    }

    function getWalkthroughSteps() {
      return DEMO_COMMUNITY_WALKTHROUGH.map((step) => ({ ...step }));
    }

    function getTourStops() {
      return [...DEMO_TOUR_STOPS];
    }

    function buildAvatarUrl() {
      return "";
    }

    function abortAll() {
      // Demo Preview performs no network requests.
    }

    function subscribeStatus({ onData, pollIntervalMs } = {}) {
      const intervalMs = Number.isFinite(Number(pollIntervalMs)) && Number(pollIntervalMs) >= 0
        ? Number(pollIntervalMs)
        : 1000;
      let active = true;
      let timer = null;

      function emit() {
        if (!active || typeof onData !== "function") return;
        onData(buildSnapshot(), "demo");
      }

      function startTimer() {
        if (timer !== null || !(intervalMs > 0)) return;
        timer = globalThis.setInterval(emit, intervalMs);
      }

      emit();
      startTimer();

      return {
        start() {
          if (active) return;
          active = true;
          emit();
          startTimer();
        },
        stop() {
          active = false;
          if (timer !== null) {
            globalThis.clearInterval(timer);
            timer = null;
          }
        },
        triggerPoll() {
          if (active) emit();
          return Promise.resolve();
        },
        getTransport() {
          return "demo";
        },
      };
    }

    const capabilities = Object.freeze({
      canToggleLive: true,
      showDemoBanner: true,
      showWalkthrough: true,
      showTourBar: true,
      allowEmptyDemoButton: false,
      pinsAlwaysEnabled: true,
      activityAlwaysEnabled: true,
    });

    return Object.freeze({
      mode: "demo",
      isDemo: true,
      scopeKey: "demo",
      capabilities,
      subscribeStatus,
      fetchStatus,
      fetchCommunity,
      fetchCollections,
      saveCollection,
      fetchCoverage,
      fetchInspect,
      renderTile,
      savePin,
      deletePin,
      downloadEventIcs,
      getWalkthroughSteps,
      getTourStops,
      getCommunityData,
      getCollections,
      buildAvatarUrl,
      abortAll,
    });
  }

  const McWebViewMapDemoAdapter = Object.freeze({ createMapDemoAdapter });

  if (typeof globalThis !== "undefined") {
    globalThis.McWebViewMapDemoAdapter = McWebViewMapDemoAdapter;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = McWebViewMapDemoAdapter;
  }
})();
