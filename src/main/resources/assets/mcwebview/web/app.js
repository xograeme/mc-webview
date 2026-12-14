(() => {
  "use strict";

  const POLL_INTERVAL_MS = 1000;
  const TRAIL_MAX_POINTS = 45;

  const DIMENSION_META = {
    "minecraft:overworld": {
      label: "Overworld",
      short: "Overworld",
      color: "#22c55e",
      gridMajor: "rgba(34, 197, 94, 0.16)",
      gridMinor: "rgba(148, 163, 184, 0.07)",
      bg: "#090d11",
    },
    "minecraft:the_nether": {
      label: "The Nether",
      short: "Nether",
      color: "#f97316",
      gridMajor: "rgba(249, 115, 22, 0.18)",
      gridMinor: "rgba(249, 115, 22, 0.06)",
      bg: "#120a09",
    },
    "minecraft:the_end": {
      label: "The End",
      short: "The End",
      color: "#a855f7",
      gridMajor: "rgba(168, 85, 247, 0.18)",
      gridMinor: "rgba(168, 85, 247, 0.06)",
      bg: "#0d0914",
    },
  };

  function getDimMeta(dimId) {
    if (DIMENSION_META[dimId]) return DIMENSION_META[dimId];
    const clean = (dimId || "unknown").replace(/^[^:]+:/, "").replace(/_/g, " ");
    const label = clean.replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      label,
      short: label,
      color: "#06b6d4",
      gridMajor: "rgba(6, 182, 212, 0.17)",
      gridMinor: "rgba(148, 163, 184, 0.07)",
      bg: "#091014",
    };
  }

  // DOM Elements
  const canvas = document.getElementById("mapCanvas");
  const ctx = canvas.getContext("2d");
  const serverNameEl = document.getElementById("serverName");
  const serverVersionEl = document.getElementById("serverVersion");
  const connectionPillEl = document.getElementById("connectionPill");
  const connectionLabelEl = document.getElementById("connectionLabel");
  const worldClockEl = document.getElementById("worldClock");
  const dimensionTabsEl = document.getElementById("dimensionTabs");
  const onlineCountEl = document.getElementById("onlineCount");
  const maxPlayersEl = document.getElementById("maxPlayers");
  const tpsPillEl = document.getElementById("tpsPill");
  const tpsValueEl = document.getElementById("tpsValue");
  const sidebarEl = document.getElementById("sidebar");
  const sidebarCountEl = document.getElementById("sidebarCount");
  const playerSearchEl = document.getElementById("playerSearch");
  const playerListEl = document.getElementById("playerList");
  const lastUpdatedEl = document.getElementById("lastUpdated");
  const demoToggleBtn = document.getElementById("demoToggleBtn");
  const bannerNoticeEl = document.getElementById("bannerNotice");
  const bannerTextEl = document.getElementById("bannerText");
  const bannerActionEl = document.getElementById("bannerAction");

  const cursorXEl = document.getElementById("cursorX");
  const cursorZEl = document.getElementById("cursorZ");
  const cursorChunkEl = document.getElementById("cursorChunk");
  const portalHintEl = document.getElementById("portalHint");
  const scaleBarEl = document.getElementById("scaleBar");
  const scaleLabelEl = document.getElementById("scaleLabel");

  // Player Card Elements
  const playerCardEl = document.getElementById("playerCard");
  const cardAvatarEl = document.getElementById("cardAvatar");
  const cardNameEl = document.getElementById("cardName");
  const cardGamemodeEl = document.getElementById("cardGamemode");
  const cardDimensionEl = document.getElementById("cardDimension");
  const cardXEl = document.getElementById("cardX");
  const cardYEl = document.getElementById("cardY");
  const cardZEl = document.getElementById("cardZ");
  const cardAltCoordsEl = document.getElementById("cardAltCoords");
  const cardHealthWrapEl = document.getElementById("cardHealthWrap");
  const cardHealthBarEl = document.getElementById("cardHealthBar");
  const cardHealthTextEl = document.getElementById("cardHealthText");
  const cardDistanceEl = document.getElementById("cardDistance");
  const cardPingEl = document.getElementById("cardPing");
  const cardFollowBtn = document.getElementById("cardFollowBtn");
  const cardCopyTpBtn = document.getElementById("cardCopyTpBtn");
  const cardCloseBtn = document.getElementById("cardCloseBtn");

  // App State
  const state = {
    data: null,
    activeDimension: "minecraft:overworld",
    selectedUuid: null,
    following: false,
    showTerrain: true,
    showGrid: true,
    showTrails: true,
    tileSize: 512,
    tileCache: new Map(),
    demoTileCache: new Map(),
    demoMode: new URLSearchParams(window.location.search).get("demo") === "1" || window.location.protocol === "file:",
    connectionState: "connecting", // live | demo | offline | connecting
    consecutiveFailures: 0,
    searchQuery: "",
    camera: {
      x: 0,
      z: 0,
      zoom: 1.0, // pixels per block
      targetX: 0,
      targetZ: 0,
      targetZoom: 1.0,
      initialized: false,
    },
    cursor: { x: 0, z: 0 },
    hoveredUuid: null,
    // Interpolated player states keyed by uuid
    trackedPlayers: new Map(),
    avatarCache: new Map(),
    lastFrameTime: performance.now(),
  };

  // Fallback pixel-styled avatar SVG data URL
  function makeFallbackAvatar(name) {
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
      hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
    }
    const hue = Math.abs(hash) % 360;
    const bg = `hsl(${hue}, 52%, 34%)`;
    const shade = `hsl(${hue}, 52%, 24%)`;
    const initial = (name[0] || "?").toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
      <rect width="48" height="48" fill="${bg}"/>
      <rect x="0" y="34" width="48" height="14" fill="${shade}"/>
      <text x="24" y="31" text-anchor="middle" fill="#ffffff" font-family="monospace" font-size="24" font-weight="700">${initial}</text>
    </svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  function getAvatarEntry(uuid, name) {
    const key = uuid || name;
    let entry = state.avatarCache.get(key);
    if (entry) return entry;

    const fallbackSrc = makeFallbackAvatar(name);
    const img = new Image();
    img.crossOrigin = "anonymous";
    entry = { img, loaded: false, failed: false, src: fallbackSrc };
    state.avatarCache.set(key, entry);

    const cleanUuid = (uuid || "").replace(/-/g, "");
    if (!state.demoMode && /^[0-9a-f]{32}$/i.test(cleanUuid)) {
      const remoteUrl = `https://mc-heads.net/avatar/${cleanUuid}/48`;
      img.onload = () => {
        entry.loaded = true;
        entry.src = remoteUrl;
      };
      img.onerror = () => {
        entry.failed = true;
        img.src = fallbackSrc;
      };
      img.src = remoteUrl;
    } else {
      img.onload = () => {
        entry.loaded = true;
      };
      img.src = fallbackSrc;
    }
    return entry;
  }

  // Demo Data Generator (for previewing without a live server)
  const demoActors = [
    { name: "Alex", uuid: "00000000-0000-0000-0000-000000000001", dim: "minecraft:overworld", cx: 40, cz: -30, rx: 140, rz: 110, speed: 0.22, phase: 0.2, y: 71, health: 20, ping: 24, gamemode: "survival" },
    { name: "Steve", uuid: "00000000-0000-0000-0000-000000000002", dim: "minecraft:overworld", cx: -180, cz: 120, rx: 95, rz: 160, speed: -0.18, phase: 1.7, y: 64, health: 17.5, ping: 41, gamemode: "survival" },
    { name: "KaiBuilder", uuid: "00000000-0000-0000-0000-000000000003", dim: "minecraft:overworld", cx: 210, cz: 185, rx: 65, rz: 50, speed: 0.31, phase: 3.1, y: 92, health: 20, ping: 18, gamemode: "creative" },
    { name: "NetherRunner", uuid: "00000000-0000-0000-0000-000000000004", dim: "minecraft:the_nether", cx: -35, cz: 60, rx: 85, rz: 70, speed: 0.28, phase: 0.9, y: 118, health: 14, ping: 63, gamemode: "survival" },
    { name: "EnderScout", uuid: "00000000-0000-0000-0000-000000000005", dim: "minecraft:the_end", cx: 0, cz: 0, rx: 120, rz: 120, speed: 0.25, phase: 2.4, y: 62, health: 19, ping: 32, gamemode: "survival" },
  ];

  function generateDemoSnapshot() {
    const t = performance.now() / 1000;
    const players = demoActors.map((a) => {
      const ang = t * a.speed + a.phase;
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
      };
    });

    return {
      serverName: "Survival SMP (Demo Preview)",
      version: "1.21.11",
      onlineCount: players.length,
      totalOnlineCount: players.length,
      maxPlayers: 20,
      tps: 20.0,
      mspt: 14.2,
      worldTime: Math.floor((t * 20) % 24000) + 24000 * 14,
      weather: "clear",
      spawn: { x: 0, y: 64, z: 0 },
      dimensions: ["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"],
      players,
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

  // Polling / Data Ingestion
  async function pollStatus() {
    if (state.demoMode) {
      ingestSnapshot(generateDemoSnapshot(), "demo");
      return;
    }

    try {
      const res = await fetch("/api/status", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      state.consecutiveFailures = 0;
      ingestSnapshot(json, "live");
    } catch (_err) {
      state.consecutiveFailures++;
      if (!state.data && state.consecutiveFailures >= 2) {
        setConnectionState("offline");
        showBanner("Cannot reach /api/status on this host.", "Try Demo Mode", () => setDemoMode(true));
      } else if (state.consecutiveFailures >= 3) {
        setConnectionState("offline");
        showBanner("Connection lost — retrying automatically…");
      }
    }
  }

  function ingestSnapshot(snapshot, mode) {
    state.data = snapshot;
    if (snapshot.tileStats?.tileSize) {
      state.tileSize = snapshot.tileStats.tileSize;
    }
    setConnectionState(mode);

    if (mode === "demo") {
      showBanner("Demo Preview — simulated players shown.", "Connect to Live", () => setDemoMode(false));
    } else {
      hideBanner();
    }

    // Initialize camera on world spawn on first load
    if (!state.camera.initialized && snapshot.spawn) {
      state.camera.x = state.camera.targetX = snapshot.spawn.x || 0;
      state.camera.z = state.camera.targetZ = snapshot.spawn.z || 0;
      state.camera.initialized = true;
    }

    // Sync tracked players & trails
    const seen = new Set();
    const players = snapshot.players || [];
    for (const p of players) {
      seen.add(p.uuid);
      let tracked = state.trackedPlayers.get(p.uuid);
      if (!tracked) {
        tracked = {
          ...p,
          renderX: p.x,
          renderZ: p.z,
          renderYaw: p.yaw,
          trail: [{ x: p.x, z: p.z }],
        };
        state.trackedPlayers.set(p.uuid, tracked);
      } else {
        const jumped =
          tracked.dimension !== p.dimension ||
          Math.hypot(p.x - tracked.x, p.z - tracked.z) > 120;
        if (jumped) {
          tracked.renderX = p.x;
          tracked.renderZ = p.z;
          tracked.renderYaw = p.yaw;
          tracked.trail = [{ x: p.x, z: p.z }];
        } else {
          const lastPt = tracked.trail[tracked.trail.length - 1];
          if (!lastPt || Math.hypot(p.x - lastPt.x, p.z - lastPt.z) >= 2.5) {
            tracked.trail.push({ x: p.x, z: p.z });
            if (tracked.trail.length > TRAIL_MAX_POINTS) {
              tracked.trail.shift();
            }
          }
        }
        Object.assign(tracked, p);
      }
    }
    for (const uuid of Array.from(state.trackedPlayers.keys())) {
      if (!seen.has(uuid)) {
        state.trackedPlayers.delete(uuid);
        if (state.selectedUuid === uuid) {
          clearSelection();
        }
      }
    }

    // Ensure active dimension exists
    const dims = getAvailableDimensions(snapshot);
    if (!dims.includes(state.activeDimension) && dims.length > 0) {
      setActiveDimension(dims[0]);
    }

    renderHeader(snapshot);
    renderDimensionTabs(snapshot, dims);
    renderSidebar(snapshot);
    updateSelectedPlayerCard();
  }

  function getAvailableDimensions(snapshot) {
    const dims = Array.isArray(snapshot.dimensions) ? [...snapshot.dimensions] : [];
    for (const p of snapshot.players || []) {
      if (p.dimension && !dims.includes(p.dimension)) {
        dims.push(p.dimension);
      }
    }
    if (dims.length === 0) {
      return ["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"];
    }
    return dims;
  }

  function setConnectionState(mode) {
    state.connectionState = mode;
    connectionPillEl.className = "conn-pill " + mode;
    if (mode === "live") {
      connectionLabelEl.textContent = "LIVE";
    } else if (mode === "demo") {
      connectionLabelEl.textContent = "DEMO";
    } else if (mode === "offline") {
      connectionLabelEl.textContent = "OFFLINE";
    } else {
      connectionLabelEl.textContent = "Connecting…";
    }
    demoToggleBtn.classList.toggle("active", state.demoMode);
  }

  function setDemoMode(enabled) {
    state.demoMode = enabled;
    state.trackedPlayers.clear();
    state.avatarCache.clear();
    clearSelection();
    state.consecutiveFailures = 0;
    pollStatus();
  }

  function showBanner(text, actionLabel, actionCb) {
    bannerTextEl.textContent = text;
    bannerNoticeEl.classList.remove("hidden");
    if (actionLabel && actionCb) {
      bannerActionEl.textContent = actionLabel;
      bannerActionEl.onclick = actionCb;
      bannerActionEl.classList.remove("hidden");
    } else {
      bannerActionEl.classList.add("hidden");
    }
  }

  function hideBanner() {
    bannerNoticeEl.classList.add("hidden");
  }

  // Header & Tabs Rendering
  function formatMcClock(worldTime, weather) {
    const day = Math.floor(worldTime / 24000) + 1;
    const ticksInDay = ((worldTime % 24000) + 24000) % 24000;
    const totalMinutes = Math.floor(((ticksInDay + 6000) % 24000) * (1440 / 24000));
    const hours = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
    const mins = String(totalMinutes % 60).padStart(2, "0");
    const isNight = ticksInDay >= 13000 && ticksInDay <= 23000;
    const weatherIcon = weather === "thunder" ? "⚡" : weather === "rain" ? "🌧" : isNight ? "🌙" : "☀";
    return `Day ${day} · ${hours}:${mins} ${weatherIcon}`;
  }

  function renderHeader(snapshot) {
    serverNameEl.textContent = snapshot.serverName || "Minecraft Server";
    document.title = `${snapshot.serverName || "MC WebView"} (${snapshot.onlineCount || 0} online)`;
    serverVersionEl.textContent = snapshot.version || "1.21.1";
    onlineCountEl.textContent = String(snapshot.onlineCount ?? 0);
    maxPlayersEl.textContent = String(snapshot.maxPlayers ?? 0);
    worldClockEl.textContent = formatMcClock(snapshot.worldTime || 0, snapshot.weather || "clear");

    const tps = Number(snapshot.tps ?? 20).toFixed(1);
    const mspt = Number(snapshot.mspt ?? 0).toFixed(1);
    tpsValueEl.textContent = tps;
    tpsPillEl.title = `Server TPS: ${tps} · MSPT: ${mspt} ms`;
    tpsPillEl.classList.toggle("warn", Number(tps) < 18 && Number(tps) >= 15);
    tpsPillEl.classList.toggle("bad", Number(tps) < 15);

    const updated = snapshot.updatedAt ? new Date(snapshot.updatedAt).toLocaleTimeString() : "—";
    const tileRegions = snapshot.tileStats?.regions ?? 0;
    const queued = snapshot.tileStats?.queuedChunks ?? 0;
    const tileNote = tileRegions > 0
      ? ` · ${tileRegions} tile${tileRegions === 1 ? "" : "s"}${queued > 0 ? ` (+${queued})` : ""}`
      : queued > 0
        ? ` · rendering ${queued} chunks`
        : "";
    lastUpdatedEl.textContent = `Updated ${updated}${tileNote}`;
  }

  function renderDimensionTabs(snapshot, dims) {
    const counts = new Map();
    for (const p of snapshot.players || []) {
      counts.set(p.dimension, (counts.get(p.dimension) || 0) + 1);
    }

    dimensionTabsEl.innerHTML = "";
    for (const dimId of dims) {
      const meta = getDimMeta(dimId);
      const count = counts.get(dimId) || 0;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dim-tab" + (dimId === state.activeDimension ? " active" : "");
      btn.innerHTML = `<span class="dim-dot" style="background:${meta.color}"></span><span>${escapeHtml(meta.label)}</span><span class="dim-count">${count}</span>`;
      btn.addEventListener("click", () => {
        setActiveDimension(dimId);
        state.following = false;
        updateSelectedPlayerCard();
      });
      dimensionTabsEl.appendChild(btn);
    }
  }

  function setActiveDimension(dimId) {
    state.activeDimension = dimId;
    const known = dimId in DIMENSION_META ? dimId : "custom";
    document.body.setAttribute("data-dimension", known);
    if (state.data) {
      renderDimensionTabs(state.data, getAvailableDimensions(state.data));
      renderSidebar(state.data);
    }
    updatePortalHint();
  }

  // Sidebar Rendering
  function renderSidebar(snapshot) {
    const players = snapshot.players || [];
    sidebarCountEl.textContent = String(players.length);

    const query = state.searchQuery.trim().toLowerCase();
    const filtered = players.filter((p) => !query || p.name.toLowerCase().includes(query));

    if (players.length === 0) {
      playerListEl.innerHTML = `
        <div class="empty-state">
          <p><strong>No players online right now.</strong></p>
          <p>When players join your Fabric server, they'll appear here and on the live map automatically.</p>
          ${!state.demoMode ? '<button id="emptyDemoBtn" class="empty-demo-btn" type="button">Preview with Demo Players</button>' : ""}
        </div>
      `;
      const btn = document.getElementById("emptyDemoBtn");
      if (btn) btn.addEventListener("click", () => setDemoMode(true));
      return;
    }

    if (filtered.length === 0) {
      playerListEl.innerHTML = `<div class="empty-state"><p>No players match "${escapeHtml(state.searchQuery)}".</p></div>`;
      return;
    }

    // Sort active-dimension players first, then alphabetically
    filtered.sort((a, b) => {
      const aActive = a.dimension === state.activeDimension ? 0 : 1;
      const bActive = b.dimension === state.activeDimension ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return a.name.localeCompare(b.name);
    });

    playerListEl.innerHTML = "";
    for (const p of filtered) {
      const meta = getDimMeta(p.dimension);
      const avatar = getAvatarEntry(p.uuid, p.name);
      const row = document.createElement("button");
      row.type = "button";
      row.className = "player-row" + (p.uuid === state.selectedUuid ? " selected" : "");
      row.innerHTML = `
        <img class="row-avatar" src="${avatar.src}" alt="">
        <div class="row-info">
          <div class="row-top">
            <span class="row-name">${escapeHtml(p.name)}</span>
            <span class="row-dim-pill" style="color:${meta.color}">${escapeHtml(meta.short)}</span>
          </div>
          <div class="row-bottom">
            <span>${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}</span>
            <span class="row-ping">${p.ping ?? 0}ms</span>
          </div>
        </div>
      `;
      row.addEventListener("click", () => {
        focusPlayer(p.uuid, true);
        sidebarEl.classList.remove("open");
      });
      playerListEl.appendChild(row);
    }
  }

  // Player Selection & Focus
  function focusPlayer(uuid, follow = true) {
    const tracked = state.trackedPlayers.get(uuid);
    if (!tracked) return;
    state.selectedUuid = uuid;
    state.following = follow;
    if (tracked.dimension !== state.activeDimension) {
      setActiveDimension(tracked.dimension);
    }
    state.camera.targetX = tracked.renderX;
    state.camera.targetZ = tracked.renderZ;
    if (state.camera.targetZoom < 0.8) {
      state.camera.targetZoom = 1.25;
    }
    updateSelectedPlayerCard();
    if (state.data) renderSidebar(state.data);
  }

  function clearSelection() {
    state.selectedUuid = null;
    state.following = false;
    playerCardEl.classList.add("hidden");
    if (state.data) renderSidebar(state.data);
  }

  function updateSelectedPlayerCard() {
    if (!state.selectedUuid) {
      playerCardEl.classList.add("hidden");
      return;
    }
    const p = state.trackedPlayers.get(state.selectedUuid);
    if (!p) {
      clearSelection();
      return;
    }

    const meta = getDimMeta(p.dimension);
    const avatar = getAvatarEntry(p.uuid, p.name);
    playerCardEl.classList.remove("hidden");
    cardAvatarEl.src = avatar.src;
    cardNameEl.textContent = p.name;
    cardGamemodeEl.textContent = p.gamemode || "survival";
    cardGamemodeEl.classList.toggle("hidden", !p.gamemode);
    cardDimensionEl.textContent = meta.label;
    cardDimensionEl.style.color = meta.color;

    cardXEl.textContent = Math.round(p.x).toString();
    cardYEl.textContent = Math.round(p.y).toString();
    cardZEl.textContent = Math.round(p.z).toString();

    if (p.dimension === "minecraft:overworld") {
      cardAltCoordsEl.textContent = `Nether portal equiv: X ${Math.round(p.x / 8)}, Z ${Math.round(p.z / 8)}`;
      cardAltCoordsEl.classList.remove("hidden");
    } else if (p.dimension === "minecraft:the_nether") {
      cardAltCoordsEl.textContent = `Overworld equiv: X ${Math.round(p.x * 8)}, Z ${Math.round(p.z * 8)}`;
      cardAltCoordsEl.classList.remove("hidden");
    } else {
      cardAltCoordsEl.classList.add("hidden");
    }

    if (typeof p.health === "number" && typeof p.maxHealth === "number") {
      cardHealthWrapEl.classList.remove("hidden");
      const pct = Math.max(0, Math.min(100, (p.health / Math.max(1, p.maxHealth)) * 100));
      cardHealthBarEl.style.width = pct + "%";
      cardHealthTextEl.textContent = `${p.health.toFixed(1)} / ${p.maxHealth.toFixed(0)}`;
    } else {
      cardHealthWrapEl.classList.add("hidden");
    }

    const spawn = p.dimension === "minecraft:overworld" && state.data?.spawn ? state.data.spawn : { x: 0, z: 0 };
    const dist = Math.round(Math.hypot(p.x - spawn.x, p.z - spawn.z));
    cardDistanceEl.textContent = `${dist.toLocaleString()} blocks`;
    cardPingEl.textContent = `${p.ping ?? 0} ms`;

    cardFollowBtn.textContent = state.following ? "Following" : "Follow";
    cardFollowBtn.classList.toggle("primary", state.following);
  }

  // Coordinate Conversion
  function worldToScreen(wx, wz) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.width / 2 + (wx - state.camera.x) * state.camera.zoom,
      y: rect.height / 2 + (wz - state.camera.z) * state.camera.zoom,
    };
  }

  function screenToWorld(sx, sy) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: state.camera.x + (sx - rect.width / 2) / state.camera.zoom,
      z: state.camera.z + (sy - rect.height / 2) / state.camera.zoom,
    };
  }

  function pickGridStep(zoom) {
    const steps = [16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384];
    const minPx = 72;
    for (const s of steps) {
      if (s * zoom >= minPx) return s;
    }
    return 32768;
  }

  function updateScaleBar() {
    const niceSteps = [8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384];
    let chosen = niceSteps[0];
    for (const step of niceSteps) {
      const px = step * state.camera.zoom;
      if (px >= 56 && px <= 160) {
        chosen = step;
        break;
      }
      if (px < 56) chosen = step;
    }
    const widthPx = Math.max(44, Math.min(180, Math.round(chosen * state.camera.zoom)));
    scaleBarEl.style.width = `${widthPx}px`;
    scaleLabelEl.textContent = `${chosen.toLocaleString()} blocks`;
  }

  function updatePortalHint() {
    const cx = Math.round(state.cursor.x);
    const cz = Math.round(state.cursor.z);
    if (state.activeDimension === "minecraft:overworld") {
      portalHintEl.textContent = `Nether 1:8 → X ${Math.round(cx / 8)}, Z ${Math.round(cz / 8)}`;
    } else if (state.activeDimension === "minecraft:the_nether") {
      portalHintEl.textContent = `Overworld 8:1 → X ${cx * 8}, Z ${cz * 8}`;
    } else {
      portalHintEl.textContent = "";
    }
  }

  // Canvas Rendering Loop
  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  function lerpAngleDeg(a, b, t) {
    let diff = ((b - a + 540) % 360) - 180;
    return a + diff * t;
  }

  function renderFrame(now) {
    const dt = Math.min(0.1, (now - state.lastFrameTime) / 1000);
    state.lastFrameTime = now;

    resizeCanvas();
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;

    // Smoothly interpolate players
    const playerSmooth = 1 - Math.exp(-dt * 7.5);
    for (const p of state.trackedPlayers.values()) {
      p.renderX += (p.x - p.renderX) * playerSmooth;
      p.renderZ += (p.z - p.renderZ) * playerSmooth;
      p.renderYaw = lerpAngleDeg(p.renderYaw, p.yaw, playerSmooth);
    }

    // Follow locked player
    if (state.following && state.selectedUuid) {
      const target = state.trackedPlayers.get(state.selectedUuid);
      if (target) {
        if (target.dimension !== state.activeDimension) {
          setActiveDimension(target.dimension);
        }
        state.camera.targetX = target.renderX;
        state.camera.targetZ = target.renderZ;
      }
    }

    // Smooth camera
    const camSmooth = 1 - Math.exp(-dt * 12);
    state.camera.x += (state.camera.targetX - state.camera.x) * camSmooth;
    state.camera.z += (state.camera.targetZ - state.camera.z) * camSmooth;
    state.camera.zoom += (state.camera.targetZoom - state.camera.zoom) * camSmooth;

    updateScaleBar();

    ctx.save();
    ctx.scale(dpr, dpr);

    const dimMeta = getDimMeta(state.activeDimension);
    ctx.fillStyle = dimMeta.bg;
    ctx.fillRect(0, 0, width, height);

    // Subtle radial ambient glow at center
    const glow = ctx.createRadialGradient(width / 2, height / 2, 20, width / 2, height / 2, Math.max(width, height) * 0.65);
    glow.addColorStop(0, "rgba(255,255,255,0.025)");
    glow.addColorStop(1, "rgba(0,0,0,0.35)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    if (state.showTerrain) {
      drawTerrain(width, height);
    }
    if (state.showGrid) {
      drawGrid(width, height, dimMeta);
    }
    drawOriginAndSpawn(width, height, dimMeta);
    drawPlayers(width, height, dimMeta);
    drawCompass(width);

    ctx.restore();
    requestAnimationFrame(renderFrame);
  }

  function getOrFetchTile(dimId, rx, rz, rev) {
    const cacheKey = `${dimId}|${rx},${rz}`;
    if (state.demoMode) {
      let demoCanvas = state.demoTileCache.get(cacheKey);
      if (!demoCanvas) {
        demoCanvas = buildDemoTerrainTile(dimId, rx, rz);
        state.demoTileCache.set(cacheKey, demoCanvas);
      }
      return demoCanvas;
    }

    let entry = state.tileCache.get(cacheKey);
    if (!entry) {
      entry = { img: null, pendingImg: null, revision: -1, loadingRev: -1 };
      state.tileCache.set(cacheKey, entry);
    }

    if (entry.revision !== rev && entry.loadingRev !== rev) {
      entry.loadingRev = rev;
      const img = new Image();
      img.onload = () => {
        entry.img = img;
        entry.revision = rev;
      };
      img.onerror = () => {
        entry.loadingRev = -1;
      };
      img.src = `/api/tiles?dim=${encodeURIComponent(dimId)}&rx=${rx}&rz=${rz}&v=${rev}`;
    }

    return entry.img;
  }

  function buildDemoTerrainTile(dimId, rx, rz) {
    const size = 128;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const tctx = c.getContext("2d");
    const imgData = tctx.createImageData(size, size);
    const data = imgData.data;

    const scale = state.tileSize / size;
    for (let py = 0; py < size; py++) {
      const wz = rz * state.tileSize + py * scale;
      for (let px = 0; px < size; px++) {
        const wx = rx * state.tileSize + px * scale;
        const idx = (py * size + px) * 4;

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

  function drawTerrain(width, height) {
    const dimTiles = state.data?.tiles?.[state.activeDimension];
    if (!dimTiles) return;

    const tileSize = state.tileSize || 512;
    const topLeft = screenToWorld(0, 0);
    const bottomRight = screenToWorld(width, height);

    const minRx = Math.floor(topLeft.x / tileSize);
    const maxRx = Math.floor(bottomRight.x / tileSize);
    const minRz = Math.floor(topLeft.z / tileSize);
    const maxRz = Math.floor(bottomRight.z / tileSize);

    ctx.save();
    ctx.imageSmoothingEnabled = state.camera.zoom < 1.5;

    for (let rz = minRz; rz <= maxRz; rz++) {
      for (let rx = minRx; rx <= maxRx; rx++) {
        const key = `${rx},${rz}`;
        const rev = dimTiles[key];
        if (rev === undefined) continue;

        const tileDrawable = getOrFetchTile(state.activeDimension, rx, rz, rev);
        if (!tileDrawable) continue;

        const screenPos = worldToScreen(rx * tileSize, rz * tileSize);
        const drawSize = tileSize * state.camera.zoom;
        // Slight +0.5px overlap prevents hairline seams at fractional zoom levels
        ctx.drawImage(tileDrawable, screenPos.x, screenPos.y, drawSize + 0.5, drawSize + 0.5);
      }
    }

    ctx.restore();
  }

  function drawGrid(width, height, dimMeta) {
    const zoom = state.camera.zoom;
    const major = pickGridStep(zoom);
    const minor = major / 4;

    const topLeft = screenToWorld(0, 0);
    const bottomRight = screenToWorld(width, height);

    // Minor lines (chunks / subdivisions)
    if (minor * zoom >= 16) {
      ctx.beginPath();
      ctx.strokeStyle = dimMeta.gridMinor;
      ctx.lineWidth = 1;
      const startX = Math.floor(topLeft.x / minor) * minor;
      for (let wx = startX; wx <= bottomRight.x; wx += minor) {
        const sx = Math.round(worldToScreen(wx, 0).x) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, height);
      }
      const startZ = Math.floor(topLeft.z / minor) * minor;
      for (let wz = startZ; wz <= bottomRight.z; wz += minor) {
        const sy = Math.round(worldToScreen(0, wz).y) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(width, sy);
      }
      ctx.stroke();
    }

    // Major lines
    ctx.beginPath();
    ctx.strokeStyle = dimMeta.gridMajor;
    ctx.lineWidth = 1;
    const startMajorX = Math.floor(topLeft.x / major) * major;
    for (let wx = startMajorX; wx <= bottomRight.x; wx += major) {
      const sx = Math.round(worldToScreen(wx, 0).x) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
    }
    const startMajorZ = Math.floor(topLeft.z / major) * major;
    for (let wz = startMajorZ; wz <= bottomRight.z; wz += major) {
      const sy = Math.round(worldToScreen(0, wz).y) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
    }
    ctx.stroke();

    // Axis lines at X=0 and Z=0
    const origin = worldToScreen(0, 0);
    ctx.beginPath();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1.25;
    if (origin.x >= 0 && origin.x <= width) {
      ctx.moveTo(Math.round(origin.x) + 0.5, 0);
      ctx.lineTo(Math.round(origin.x) + 0.5, height);
    }
    if (origin.y >= 0 && origin.y <= height) {
      ctx.moveTo(0, Math.round(origin.y) + 0.5);
      ctx.lineTo(width, Math.round(origin.y) + 0.5);
    }
    ctx.stroke();

    // Grid coordinate labels along top and left edges
    ctx.font = '10.5px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = "rgba(148, 163, 184, 0.55)";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    for (let wx = startMajorX; wx <= bottomRight.x; wx += major) {
      const sx = worldToScreen(wx, 0).x;
      if (sx > 40 && sx < width - 40) {
        ctx.fillText(String(wx), sx + 4, 6);
      }
    }
    for (let wz = startMajorZ; wz <= bottomRight.z; wz += major) {
      const sy = worldToScreen(0, wz).y;
      if (sy > 26 && sy < height - 56) {
        ctx.fillText(String(wz), 6, sy + 4);
      }
    }
  }

  function drawOriginAndSpawn(width, height, dimMeta) {
    const origin = worldToScreen(0, 0);
    if (origin.x > -40 && origin.x < width + 40 && origin.y > -40 && origin.y < height + 40) {
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(origin.x - 6, origin.y);
      ctx.lineTo(origin.x + 6, origin.y);
      ctx.moveTo(origin.x, origin.y - 6);
      ctx.lineTo(origin.x, origin.y + 6);
      ctx.stroke();
      ctx.font = '600 10.5px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.fillText("0, 0", origin.x + 8, origin.y - 4);
      ctx.restore();
    }

    if (state.activeDimension === "minecraft:overworld" && state.data?.spawn) {
      const sp = state.data.spawn;
      const pos = worldToScreen(sp.x, sp.z);
      if (pos.x > -40 && pos.x < width + 40 && pos.y > -40 && pos.y < height + 40) {
        ctx.save();
        ctx.translate(pos.x, pos.y);
        ctx.fillStyle = "rgba(34, 197, 94, 0.22)";
        ctx.strokeStyle = dimMeta.color;
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.moveTo(0, -8);
        ctx.lineTo(8, 0);
        ctx.lineTo(0, 8);
        ctx.lineTo(-8, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.fillStyle = "rgba(226, 232, 240, 0.85)";
        ctx.textAlign = "center";
        ctx.fillText("SPAWN", 0, 20);
        ctx.restore();
      }
    }
  }

  function drawPlayers(width, height, dimMeta) {
    const dimPlayers = Array.from(state.trackedPlayers.values()).filter(
      (p) => p.dimension === state.activeDimension
    );

    // Draw movement trails first
    if (state.showTrails) {
      for (const p of dimPlayers) {
        if (!p.trail || p.trail.length < 2) continue;
        const isSelected = p.uuid === state.selectedUuid;
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < p.trail.length; i++) {
          const pt = worldToScreen(p.trail[i].x, p.trail[i].z);
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        const curr = worldToScreen(p.renderX, p.renderZ);
        ctx.lineTo(curr.x, curr.y);
        ctx.strokeStyle = isSelected ? dimMeta.color : "rgba(255, 255, 255, 0.22)";
        ctx.lineWidth = isSelected ? 2.2 : 1.5;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Draw markers (selected player last so they sit on top)
    dimPlayers.sort((a, b) => (a.uuid === state.selectedUuid ? 1 : b.uuid === state.selectedUuid ? -1 : 0));

    for (const p of dimPlayers) {
      const pos = worldToScreen(p.renderX, p.renderZ);
      if (pos.x < -80 || pos.x > width + 80 || pos.y < -80 || pos.y > height + 80) {
        continue;
      }

      const isSelected = p.uuid === state.selectedUuid;
      const isHovered = p.uuid === state.hoveredUuid;
      const radius = isSelected ? 15 : isHovered ? 14 : 12.5;

      // Facing FOV cone (Minecraft yaw: 0=South/+Z, 90=West/-X, 180=North/-Z, -90=East/+X)
      const angleRad = ((p.renderYaw + 90) * Math.PI) / 180;
      const coneLen = radius + 24;
      const halfSpread = 0.44;
      ctx.save();
      ctx.translate(pos.x, pos.y);
      const grad = ctx.createRadialGradient(0, 0, radius * 0.4, 0, 0, coneLen);
      grad.addColorStop(0, isSelected ? hexToRgba(dimMeta.color, 0.55) : "rgba(255, 255, 255, 0.36)");
      grad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, coneLen, angleRad - halfSpread, angleRad + halfSpread);
      ctx.closePath();
      ctx.fill();

      // Selection ring
      if (isSelected) {
        ctx.strokeStyle = dimMeta.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, radius + 5, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Avatar head clipped to rounded square
      const size = radius * 2;
      const avatar = getAvatarEntry(p.uuid, p.name);
      ctx.save();
      roundRectPath(ctx, -radius, -radius, size, size, 6);
      ctx.clip();
      ctx.imageSmoothingEnabled = false;
      if (avatar.img && avatar.img.complete && avatar.img.naturalWidth > 0) {
        ctx.drawImage(avatar.img, -radius, -radius, size, size);
      } else {
        ctx.fillStyle = dimMeta.color;
        ctx.fillRect(-radius, -radius, size, size);
      }
      ctx.restore();

      // Avatar border
      ctx.strokeStyle = isSelected ? "#ffffff" : dimMeta.color;
      ctx.lineWidth = isSelected ? 2.2 : 1.75;
      roundRectPath(ctx, -radius, -radius, size, size, 6);
      ctx.stroke();

      // Name & Y-level pill below marker
      const label = p.name;
      ctx.font = '600 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      const nameW = ctx.measureText(label).width;
      const yText = `Y${Math.round(p.y)}`;
      ctx.font = '500 10px ui-monospace, Menlo, Consolas, monospace';
      const yW = ctx.measureText(yText).width;
      const padX = 7;
      const gap = 5;
      const pillW = nameW + gap + yW + padX * 2;
      const pillH = 20;
      const pillY = radius + 7;

      ctx.fillStyle = isSelected ? "rgba(15, 23, 35, 0.94)" : "rgba(10, 13, 18, 0.84)";
      ctx.strokeStyle = isSelected ? dimMeta.color : "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = 1;
      roundRectPath(ctx, -pillW / 2, pillY, pillW, pillH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.font = '600 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(label, -pillW / 2 + padX, pillY + pillH / 2 + 0.5);

      ctx.font = '500 10px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillStyle = "rgba(148, 163, 184, 0.9)";
      ctx.fillText(yText, -pillW / 2 + padX + nameW + gap, pillY + pillH / 2 + 0.5);

      ctx.restore();
    }
  }

  function drawCompass(width) {
    const cx = width - 36;
    const cy = 36;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = "rgba(17, 22, 31, 0.75)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // North arrow
    ctx.fillStyle = "#ef4444";
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(3.5, -2);
    ctx.lineTo(-3.5, -2);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "rgba(255, 255, 255, 0.25)";
    ctx.beginPath();
    ctx.moveTo(0, 11);
    ctx.lineTo(3.5, 2);
    ctx.lineTo(-3.5, 2);
    ctx.closePath();
    ctx.fill();

    ctx.font = '700 9px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("N", 0, -25);
    ctx.restore();
  }

  function roundRectPath(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.lineTo(x + w - r, y);
    c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r);
    c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r);
    c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }

  function hexToRgba(hex, alpha) {
    const clean = hex.replace("#", "");
    const n = parseInt(clean, 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Hit-testing player markers
  function hitTestPlayer(sx, sy) {
    let closest = null;
    let bestDist = 22;
    for (const p of state.trackedPlayers.values()) {
      if (p.dimension !== state.activeDimension) continue;
      const pos = worldToScreen(p.renderX, p.renderZ);
      const d = Math.hypot(pos.x - sx, pos.y - sy);
      if (d < bestDist) {
        bestDist = d;
        closest = p;
      }
    }
    return closest;
  }

  // Camera Actions
  function clampZoom(z) {
    return Math.max(0.015, Math.min(8, z));
  }

  function zoomAt(factor, screenX, screenY) {
    const before = screenToWorld(screenX, screenY);
    const nextZoom = clampZoom(state.camera.targetZoom * factor);
    const rect = canvas.getBoundingClientRect();
    state.camera.targetZoom = nextZoom;
    if (!state.following) {
      state.camera.targetX = before.x - (screenX - rect.width / 2) / nextZoom;
      state.camera.targetZ = before.z - (screenY - rect.height / 2) / nextZoom;
    }
  }

  function fitAllPlayersInDimension() {
    const players = Array.from(state.trackedPlayers.values()).filter(
      (p) => p.dimension === state.activeDimension
    );
    state.following = false;
    updateSelectedPlayerCard();
    if (players.length === 0) {
      centerOnSpawn();
      return;
    }
    if (players.length === 1) {
      state.camera.targetX = players[0].renderX;
      state.camera.targetZ = players[0].renderZ;
      state.camera.targetZoom = 1.25;
      return;
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of players) {
      minX = Math.min(minX, p.renderX);
      maxX = Math.max(maxX, p.renderX);
      minZ = Math.min(minZ, p.renderZ);
      maxZ = Math.max(maxZ, p.renderZ);
    }
    const rect = canvas.getBoundingClientRect();
    const spanX = Math.max(80, maxX - minX);
    const spanZ = Math.max(80, maxZ - minZ);
    state.camera.targetX = (minX + maxX) / 2;
    state.camera.targetZ = (minZ + maxZ) / 2;
    state.camera.targetZoom = clampZoom(Math.min((rect.width * 0.65) / spanX, (rect.height * 0.65) / spanZ));
  }

  function centerOnSpawn() {
    state.following = false;
    updateSelectedPlayerCard();
    const sp = state.activeDimension === "minecraft:overworld" && state.data?.spawn
      ? state.data.spawn
      : { x: 0, z: 0 };
    state.camera.targetX = sp.x;
    state.camera.targetZ = sp.z;
    state.camera.targetZoom = 1.0;
  }

  // Pointer & Wheel Interactions
  let isDragging = false;
  let dragMoved = false;
  let lastPtrX = 0;
  let lastPtrY = 0;
  let activePointers = new Map();
  let lastPinchDist = null;

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 1) {
      isDragging = true;
      dragMoved = false;
      lastPtrX = e.clientX;
      lastPtrY = e.clientY;
      canvas.classList.add("dragging");
    } else if (activePointers.size === 2) {
      isDragging = false;
      const pts = Array.from(activePointers.values());
      lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    const world = screenToWorld(sx, sy);
    state.cursor.x = world.x;
    state.cursor.z = world.z;
    const rx = Math.round(world.x);
    const rz = Math.round(world.z);
    cursorXEl.textContent = String(rx);
    cursorZEl.textContent = String(rz);
    cursorChunkEl.textContent = `Chunk ${Math.floor(rx / 16)}, ${Math.floor(rz / 16)}`;
    updatePortalHint();

    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (lastPinchDist && dist > 0) {
        const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
        const midY = (pts[0].y + pts[1].y) / 2 - rect.top;
        zoomAt(dist / lastPinchDist, midX, midY);
      }
      lastPinchDist = dist;
      return;
    }

    if (isDragging) {
      const dx = e.clientX - lastPtrX;
      const dy = e.clientY - lastPtrY;
      if (Math.hypot(dx, dy) > 2) {
        dragMoved = true;
        if (state.following) {
          state.following = false;
          updateSelectedPlayerCard();
        }
      }
      state.camera.targetX -= dx / state.camera.zoom;
      state.camera.targetZ -= dy / state.camera.zoom;
      state.camera.x = state.camera.targetX;
      state.camera.z = state.camera.targetZ;
      lastPtrX = e.clientX;
      lastPtrY = e.clientY;
    } else {
      const hit = hitTestPlayer(sx, sy);
      state.hoveredUuid = hit ? hit.uuid : null;
      canvas.classList.toggle("pointer", Boolean(hit));
    }
  });

  function endPointer(e) {
    const rect = canvas.getBoundingClientRect();
    if (isDragging && !dragMoved && activePointers.size === 1) {
      const hit = hitTestPlayer(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) {
        focusPlayer(hit.uuid, true);
      } else {
        clearSelection();
      }
    }
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) lastPinchDist = null;
    if (activePointers.size === 0) {
      isDragging = false;
      canvas.classList.remove("dragging");
    }
  }

  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
      zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
    },
    { passive: false }
  );

  // UI Event Listeners
  document.getElementById("zoomInBtn").addEventListener("click", () => {
    const rect = canvas.getBoundingClientRect();
    zoomAt(1.4, rect.width / 2, rect.height / 2);
  });

  document.getElementById("zoomOutBtn").addEventListener("click", () => {
    const rect = canvas.getBoundingClientRect();
    zoomAt(1 / 1.4, rect.width / 2, rect.height / 2);
  });

  document.getElementById("fitAllBtn").addEventListener("click", fitAllPlayersInDimension);
  document.getElementById("centerSpawnBtn").addEventListener("click", centerOnSpawn);

  const toggleTerrainBtn = document.getElementById("toggleTerrainBtn");
  toggleTerrainBtn.addEventListener("click", () => {
    state.showTerrain = !state.showTerrain;
    toggleTerrainBtn.classList.toggle("active", state.showTerrain);
  });

  const toggleTrailsBtn = document.getElementById("toggleTrailsBtn");
  toggleTrailsBtn.addEventListener("click", () => {
    state.showTrails = !state.showTrails;
    toggleTrailsBtn.classList.toggle("active", state.showTrails);
  });

  const toggleGridBtn = document.getElementById("toggleGridBtn");
  toggleGridBtn.addEventListener("click", () => {
    state.showGrid = !state.showGrid;
    toggleGridBtn.classList.toggle("active", state.showGrid);
  });

  document.getElementById("toggleSidebarBtn").addEventListener("click", () => {
    sidebarEl.classList.toggle("open");
  });

  playerSearchEl.addEventListener("input", () => {
    state.searchQuery = playerSearchEl.value;
    if (state.data) renderSidebar(state.data);
  });

  demoToggleBtn.addEventListener("click", () => {
    setDemoMode(!state.demoMode);
  });

  cardCloseBtn.addEventListener("click", clearSelection);

  cardFollowBtn.addEventListener("click", () => {
    if (!state.selectedUuid) return;
    state.following = !state.following;
    updateSelectedPlayerCard();
  });

  cardCopyTpBtn.addEventListener("click", async () => {
    const p = state.trackedPlayers.get(state.selectedUuid);
    if (!p) return;
    const cmd = `/tp @s ${Math.round(p.x)} ${Math.round(p.y)} ${Math.round(p.z)}`;
    try {
      await navigator.clipboard.writeText(cmd);
      cardCopyTpBtn.textContent = "Copied!";
      setTimeout(() => {
        cardCopyTpBtn.textContent = "Copy /tp";
      }, 1400);
    } catch {
      window.prompt("Copy teleport command:", cmd);
    }
  });

  window.addEventListener("keydown", (e) => {
    if (document.activeElement === playerSearchEl) return;
    if (e.key === "+" || e.key === "=") {
      const rect = canvas.getBoundingClientRect();
      zoomAt(1.3, rect.width / 2, rect.height / 2);
    } else if (e.key === "-") {
      const rect = canvas.getBoundingClientRect();
      zoomAt(1 / 1.3, rect.width / 2, rect.height / 2);
    } else if (e.key === "Escape") {
      clearSelection();
    }
  });

  // Boot
  pollStatus();
  setInterval(pollStatus, POLL_INTERVAL_MS);
  requestAnimationFrame(renderFrame);
})();
