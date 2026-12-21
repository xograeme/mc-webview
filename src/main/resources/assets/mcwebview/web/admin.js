(() => {
  "use strict";

  const TOKEN_KEY = "mcwebview_admin_token";
  const POLL_MS = 3000;

  // DOM Elements
  const connPillEl = document.getElementById("adminConnPill");
  const connLabelEl = document.getElementById("adminConnLabel");
  const updatedEl = document.getElementById("adminUpdated");
  const demoBtn = document.getElementById("adminDemoBtn");
  const logoutBtn = document.getElementById("adminLogoutBtn");

  const gateEl = document.getElementById("adminGate");
  const gateFormEl = document.getElementById("adminGateForm");
  const tokenInputEl = document.getElementById("adminTokenInput");
  const gateErrorEl = document.getElementById("adminGateError");
  const unlockBtn = document.getElementById("adminUnlockBtn");
  const gateDemoBtn = document.getElementById("adminGateDemoBtn");

  const dashboardEl = document.getElementById("adminDashboard");
  const metricTpsValEl = document.getElementById("metricTpsVal");
  const metricTpsSubEl = document.getElementById("metricTpsSub");
  const metricMsptValEl = document.getElementById("metricMsptVal");
  const metricMsptSubEl = document.getElementById("metricMsptSub");
  const metricRamValEl = document.getElementById("metricRamVal");
  const metricRamSubEl = document.getElementById("metricRamSub");
  const metricChunksValEl = document.getElementById("metricChunksVal");
  const metricChunksSubEl = document.getElementById("metricChunksSub");

  const sparkTpsCanvas = document.getElementById("sparkTps");
  const sparkMsptCanvas = document.getElementById("sparkMspt");
  const sparkRamCanvas = document.getElementById("sparkRam");
  const sparkChunksCanvas = document.getElementById("sparkChunks");

  const chunkDimSelectEl = document.getElementById("chunkDimSelect");
  const chunkCanvas = document.getElementById("chunkCanvas");
  const chunkHoverInfoEl = document.getElementById("chunkHoverInfo");
  const chunkDimCountEl = document.getElementById("chunkDimCount");

  const renderEnabledBadgeEl = document.getElementById("renderEnabledBadge");
  const renderFormEl = document.getElementById("renderForm");
  const renderDimSelectEl = document.getElementById("renderDimSelect");
  const renderXInputEl = document.getElementById("renderXInput");
  const renderZInputEl = document.getElementById("renderZInput");
  const renderRadiusInputEl = document.getElementById("renderRadiusInput");
  const startRenderBtn = document.getElementById("startRenderBtn");
  const renderWorldBtn = document.getElementById("renderWorldBtn");
  const stopRenderBtn = document.getElementById("stopRenderBtn");
  const resetRenderBtn = document.getElementById("resetRenderBtn");
  const renderFeedbackEl = document.getElementById("renderFeedback");
  const statRegionsEl = document.getElementById("statRegions");
  const statQueuedEl = document.getElementById("statQueued");
  const statRenderedEl = document.getElementById("statRendered");
  const discordStatusBadgeEl = document.getElementById("discordStatusBadge");
  const testDiscordBtn = document.getElementById("testDiscordBtn");

  const adminPlayerCountEl = document.getElementById("adminPlayerCount");
  const adminPlayersBodyEl = document.getElementById("adminPlayersBody");

  const state = {
    token: loadToken(),
    demoMode: new URLSearchParams(window.location.search).get("demo") === "1" || window.location.protocol === "file:",
    unlocked: false,
    pollTimer: null,
    pollInFlight: false,
    session: 0,
    view: "overview",
    experiments: null,
    saving: false,
    metrics: null,
    players: [],
    selectedChunkDim: "minecraft:overworld",
    chunkBounds: null,
    hoveredChunk: null,
    demoQueued: 0,
    demoPaused: false,
    demoRendered: 384,
    failedAvatars: new Set(),
    lastPlayersSig: "",
    resetConfirmTimer: null,
    resetConfirming: false,
  };

  function loadToken() {
    try {
      return sessionStorage.getItem(TOKEN_KEY) || "";
    } catch {
      return "";
    }
  }

  function saveToken(tok) {
    try {
      if (tok) sessionStorage.setItem(TOKEN_KEY, tok);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      // Ignore storage errors
    }
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function makeFallbackAvatar(name) {
    const clean = String(name || "?");
    let hash = 0;
    for (let i = 0; i < clean.length; i++) {
      hash = ((hash << 5) - hash + clean.charCodeAt(i)) | 0;
    }
    const hue = Math.abs(hash) % 360;
    const bg = `hsl(${hue}, 52%, 34%)`;
    const shade = `hsl(${hue}, 52%, 24%)`;
    const initial = (clean[0] || "?").toUpperCase();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
      <rect width="48" height="48" fill="${bg}"/>
      <rect x="0" y="34" width="48" height="14" fill="${shade}"/>
      <text x="24" y="31" text-anchor="middle" fill="#ffffff" font-family="monospace" font-size="24" font-weight="700">${initial}</text>
    </svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  function buildAdminAvatarUrl(player) {
    if (state.demoMode) return "";
    const params = [];
    if (player?.uuid) params.push("uuid=" + encodeURIComponent(player.uuid));
    if (player?.name) params.push("name=" + encodeURIComponent(player.name));
    if (player?.avatarRev) params.push("v=" + encodeURIComponent(player.avatarRev));
    return params.length > 0 ? "/api/avatar?" + params.join("&") : "";
  }

  function getAdminAvatarSrc(player) {
    const name = player?.name || "Unknown";
    const url = buildAdminAvatarUrl(player);
    if (!url || state.failedAvatars.has(url)) return makeFallbackAvatar(name);
    return url;
  }

  function formatDimName(dimId) {
    if (dimId === "minecraft:overworld") return "Overworld";
    if (dimId === "minecraft:the_nether") return "The Nether";
    if (dimId === "minecraft:the_end") return "The End";
    return String(dimId || "unknown")
      .replace(/^[^:]+:/, "")
      .replace(/_/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function setConnState(mode, label) {
    connPillEl.className = "conn-pill " + mode;
    connLabelEl.textContent = label;
    demoBtn.classList.toggle("active", state.demoMode);
    demoBtn.setAttribute("aria-pressed", String(state.demoMode));
    logoutBtn.classList.toggle("hidden", state.demoMode || !state.unlocked);
  }

  function showGate(errorMsg) {
    state.unlocked = false;
    gateEl.classList.remove("hidden");
    dashboardEl.classList.add("hidden");
    setConnState("offline", "Locked");
    if (errorMsg) {
      gateErrorEl.textContent = errorMsg;
      gateErrorEl.classList.remove("hidden");
      tokenInputEl.setAttribute("aria-invalid", "true");
      tokenInputEl.focus();
    } else {
      gateErrorEl.classList.add("hidden");
      tokenInputEl.removeAttribute("aria-invalid");
    }
  }

  function showDashboard() {
    state.unlocked = true;
    gateEl.classList.add("hidden");
    dashboardEl.classList.remove("hidden");
    gateErrorEl.classList.add("hidden");
    tokenInputEl.removeAttribute("aria-invalid");
    setConnState(state.demoMode ? "demo" : "live", state.demoMode ? "DEMO" : "LIVE");
  }

  function setRenderFeedback(msg, isError) {
    if (!msg) {
      renderFeedbackEl.classList.add("hidden");
      return;
    }
    renderFeedbackEl.textContent = msg;
    renderFeedbackEl.classList.toggle("error", Boolean(isError));
    renderFeedbackEl.classList.remove("hidden");
  }

  // Demo Data Generator
  function generateDemoData() {
    const scenario = demoScenario;
    const now = scenario ? scenario.started + (scenario.recovered ? 75000 : 20000) : Date.now();
    const queued = scenario ? (scenario.recovered ? 32 : 288) : state.demoQueued;
    const history = [];
    for (let i = 119; i >= 0; i--) {
      const ts = now - i * 5000;
      const wave = Math.sin(ts * 0.00025);
      const scenarioReading = scenario ? scenarioReadings[(ts - scenario.started) / 5000 + 3] : undefined;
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
    if (state.demoQueued > 0) {
      const step = Math.min(state.demoQueued, 16);
      state.demoQueued -= step;
      state.demoRendered += step;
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
    const metrics = {
      history,
      current,
      serverTime: now,
      discordConfigured: true,
      render: {
        enabled: true,
        regions: 14,
        queuedChunks: scenario ? queued : state.demoQueued,
        renderedTotal: scenario ? scenario.recovered ? 640 : 384 : state.demoRendered,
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

  const el = id => document.getElementById(id);
  const portalOverworld = el("portalOverworld");
  const portalNether = el("portalNether");
  const portalPairSave = el("portalPairSave");
  const portalPairList = el("portalPairList");
  const portalPairFeedback = el("portalPairFeedback");
  const portalLoadError = "Could not load portal pairs.";
  const demoPortalData = {
    portals: [
      {id: "demo-ow-portal", name: "Overworld Hub Portal", dimension: "minecraft:overworld", x: 96, y: 66, z: -64},
      {id: "demo-nether-portal", name: "Nether Roof Hub", dimension: "minecraft:the_nether", x: 12, y: 128, z: -8},
      {id: "demo-ow-cliff", name: "Cliffside portal", dimension: "minecraft:overworld", x: 460, y: 115, z: 112},
      {id: "demo-nether-cliff", name: "Cliffside portal", dimension: "minecraft:the_nether", x: 91, y: 72, z: 33},
    ],
    pairs: [{id: "demo-hub-link", overworldId: "demo-ow-portal", netherId: "demo-nether-portal"}],
  };
  let portalAdminRequest = null;
  let portalAdminSignature = "";
  let portalAdminBusy = false;

  function labelPortal(pin) {
    return pin ? `${pin.name} · X ${pin.x}, Z ${pin.z} · Y ${pin.y}` : "Missing or invalid waypoint";
  }

  function syncPortalPairSave() {
    portalPairSave.disabled = portalAdminBusy || !portalOverworld.value || !portalNether.value;
  }

  function renderPortalAdmin(data) {
    const signature = JSON.stringify(data);
    if (signature === portalAdminSignature) return;
    portalAdminSignature = signature;
    const byId = new Map(data.portals.map(pin => [pin.id, pin]));
    const paired = new Set(data.pairs.flatMap(pair => [pair.overworldId, pair.netherId]));
    for (const [select, dim] of [[portalOverworld, "minecraft:overworld"], [portalNether, "minecraft:the_nether"]]) {
      const prior = select.value;
      const available = data.portals.filter(pin => pin.dimension === dim && !paired.has(pin.id));
      const labels = available.map(pin => [pin.id, labelPortal(pin)]);
      const counts = new Map();
      for (const [, label] of labels) counts.set(label, (counts.get(label) || 0) + 1);
      select.replaceChildren(new Option(available.length ? "Choose a portal" : "No unpaired portals", ""),
        ...labels.map(([id, label]) => new Option(counts.get(label) > 1 ? `${label} · ${id}` : label, id)));
      if (available.some(pin => pin.id === prior)) select.value = prior;
    }
    const rows = data.pairs.map(pair => {
      const ow = byId.get(pair.overworldId);
      const nether = byId.get(pair.netherId);
      const broken = ow?.dimension !== "minecraft:overworld" || nether?.dimension !== "minecraft:the_nether";
      const row = document.createElement("li");
      row.dataset.broken = String(broken);
      const detail = document.createElement("div");
      const status = document.createElement("strong");
      status.textContent = broken ? "Broken pair" : "Confirmed pair";
      const endpoints = document.createElement("span");
      endpoints.textContent = ` · Overworld: ${labelPortal(ow)} ↔ Nether: ${labelPortal(nether)}`;
      detail.append(status, endpoints);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "action-btn danger";
      remove.textContent = "Remove pair";
      const owLabel = labelPortal(ow);
      const netherLabel = labelPortal(nether);
      remove.setAttribute("aria-label", `Remove pair ${owLabel} and ${netherLabel}`);
      remove.addEventListener("click", () => {
        if (remove.textContent === "Confirm removal") changePortalPair(pair.id);
        else {
          remove.textContent = "Confirm removal";
          remove.setAttribute("aria-label", `Confirm removal of portal pair ${owLabel} and ${netherLabel}`);
        }
      });
      row.append(detail, remove);
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.textContent = "No portal pairs yet.";
      rows.push(empty);
    }
    portalPairList.replaceChildren(...rows);
    syncPortalPairSave();
  }

  async function refreshPortalAdmin() {
    if (state.view !== "portals" || portalAdminRequest || portalAdminBusy) return;
    if (state.demoMode) {
      renderPortalAdmin(demoPortalData);
      return;
    }
    const request = new AbortController();
    portalAdminRequest = request;
    try {
      const response = await adminFetch("/api/admin/portal-pairs", {signal: request.signal});
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!request.signal.aborted && state.view === "portals") {
        if (portalPairFeedback.textContent === portalLoadError) portalPairFeedback.textContent = "";
        renderPortalAdmin(data);
      }
    } catch {
      if (!request.signal.aborted) portalPairFeedback.textContent = portalLoadError;
    } finally {
      if (portalAdminRequest === request) portalAdminRequest = null;
    }
  }

  async function changePortalPair(removeId) {
    if (!state.unlocked || portalAdminBusy) return;
    const session = state.session;
    const pair = {overworldId: portalOverworld.value, netherId: portalNether.value};
    if (!removeId && (!pair.overworldId || !pair.netherId)) return;
    portalAdminRequest?.abort();
    portalAdminRequest = null;
    portalAdminBusy = true;
    syncPortalPairSave();
    try {
      if (state.demoMode) {
        if (removeId) demoPortalData.pairs = demoPortalData.pairs.filter(item => item.id !== removeId);
        else demoPortalData.pairs.push({...pair, id: "demo-pair-" + Date.now()});
      } else {
        const response = await adminFetch("/api/admin/portal-pairs" + (removeId ? "?id=" + encodeURIComponent(removeId) : ""), {
          method: removeId ? "DELETE" : "POST",
          headers: {"Content-Type": "application/json"},
          body: removeId ? undefined : JSON.stringify(pair),
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || "Could not save portal pair.");
        }
      }
      if (session === state.session) portalPairFeedback.textContent = removeId ? "Pair removed. Its waypoints are unchanged." : "Portal pair saved.";
    } catch (error) {
      if (session === state.session) portalPairFeedback.textContent = error.message;
    } finally {
      if (session === state.session) {
        portalAdminBusy = false;
        syncPortalPairSave();
        refreshPortalAdmin();
      }
    }
  }
  portalOverworld.addEventListener("change", syncPortalPairSave);
  portalNether.addEventListener("change", syncPortalPairSave);
  el("portalPairForm").addEventListener("submit", event => {
    event.preventDefault();
    changePortalPair(null);
  });

  // Community panel (operator announcements and featured atlas collections)
  const communityEnabledToggle = el("communityEnabledToggle");
  const communityStatus = el("communityStatus");
  const communityFeedback = el("communityFeedback");
  const communityForm = el("communityForm");
  const communityFormHeading = el("communityFormHeading");
  const communityTitle = el("communityTitle");
  const communityBody = el("communityBody");
  const communityExpiry = el("communityExpiry");
  const communityFormFeedback = el("communityFormFeedback");
  const communitySaveBtn = el("communitySaveBtn");
  const communityCancelEditBtn = el("communityCancelEditBtn");
  const communityCount = el("communityCount");
  const communityListFeedback = el("communityListFeedback");
  const communityList = el("communityList");
  const communityCollections = el("communityCollections");
  const communityCollectionsNote = el("communityCollectionsNote");
  const communityFeaturedCount = el("communityFeaturedCount");
  const communityFeaturedSave = el("communityFeaturedSave");
  const communityFeaturedFeedback = el("communityFeaturedFeedback");

  const COMMUNITY_TITLE_MAX = 80;
  const COMMUNITY_BODY_MAX = 2000;
  const COMMUNITY_MAX_ANNOUNCEMENTS = 50;
  const COMMUNITY_MAX_FEATURED = 8;
  const COMMUNITY_REFRESH_MS = 5000;

  let communityRequest = null;
  let communityLastRefresh = 0;
  let communityData = null;
  let communityBusy = false;
  let communityEditingKey = null;
  let communityEditingId = null;
  let communityListSignature = "";
  let communityCollectionsSignature = "";
  let communityFeaturedDirty = false;
  let communityFeaturedSelection = new Set();
  let communityStaleFeaturedCount = 0;
  let communityDeleteConfirmKey = null;
  let communityDeleteConfirmTimer = null;
  let demoCommunity = null;

  function setCommunityFeedback(element, message, isError) {
    if (!element) return;
    element.textContent = message || "";
    element.classList.toggle("error", Boolean(isError));
  }

  function clearCommunityLoadError() {
    communityStatus.classList.remove("ops-feedback", "error");
  }

  function normalizeCommunityData(raw) {
    const toTime = value => {
      const number = Number(value);
      return Number.isFinite(number) ? number : 0;
    };
    const announcements = Array.isArray(raw?.announcements) ? raw.announcements
      .filter(item => item && item.id !== null && item.id !== undefined)
      .map(item => ({
        id: item.id,
        title: typeof item.title === "string" ? item.title : String(item.title ?? ""),
        body: typeof item.body === "string" ? item.body : String(item.body ?? ""),
        publishedAt: toTime(item.publishedAt),
        expiresAt: toTime(item.expiresAt),
      })) : [];
    const collections = Array.isArray(raw?.collections) ? raw.collections
      .filter(item => item && item.id !== null && item.id !== undefined)
      .map(item => ({
        id: item.id,
        name: typeof item.name === "string" ? item.name : String(item.name ?? ""),
      })) : [];
    const featuredCollectionIds = Array.isArray(raw?.featuredCollectionIds)
      ? raw.featuredCollectionIds.filter(id => id !== null && id !== undefined)
      : [];
    return { enabled: Boolean(raw?.enabled), announcements, featuredCollectionIds, collections };
  }

  function createDemoCommunity() {
    const now = Date.now();
    return {
      enabled: false,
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
      ],
      featuredCollectionIds: [],
      collections: [
        { id: "demo-collection-spawn", name: "Spawn highlights" },
        { id: "demo-collection-nether", name: "Nether hubs" },
        { id: "demo-collection-builds", name: "Community builds" },
      ],
    };
  }

  function ensureDemoCommunity() {
    if (!demoCommunity) demoCommunity = createDemoCommunity();
    return demoCommunity;
  }

  function demoCommunityAction(action) {
    const data = ensureDemoCommunity();
    const now = Date.now();
    const announcements = data.announcements;
    if (action.action === "setEnabled") {
      data.enabled = Boolean(action.enabled);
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
    } else {
      throw new Error("Unknown community action.");
    }
    return data;
  }

  function clearCommunityDeleteConfirm() {
    if (communityDeleteConfirmTimer) {
      clearTimeout(communityDeleteConfirmTimer);
      communityDeleteConfirmTimer = null;
    }
    communityDeleteConfirmKey = null;
  }

  function communityAnnouncementStatus(item, now) {
    if (!(item.publishedAt > 0)) return "draft";
    if (item.expiresAt > 0 && item.expiresAt <= now) return "expired";
    return "published";
  }

  function formatCommunityTime(ms) {
    if (!(ms > 0)) return "unknown";
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? "unknown" : date.toLocaleString();
  }

  function toLocalDateTimeValue(ms) {
    if (!(ms > 0)) return "";
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return "";
    const pad = value => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function describeCommunityMeta(item, status) {
    if (status === "draft") {
      const expiry = item.expiresAt > 0 ? `expiry ${formatCommunityTime(item.expiresAt)}` : "no expiry";
      return `Draft · private · ${expiry}`;
    }
    if (status === "expired") {
      return `Published ${formatCommunityTime(item.publishedAt)} · expired ${formatCommunityTime(item.expiresAt)}`;
    }
    const expiry = item.expiresAt > 0 ? `expires ${formatCommunityTime(item.expiresAt)}` : "no expiry";
    return `Published ${formatCommunityTime(item.publishedAt)} · ${expiry}`;
  }

  function findCommunityAnnouncement(key) {
    if (!communityData) return null;
    return communityData.announcements.find(item => String(item.id) === String(key)) || null;
  }

  function renderCommunityControls(data) {
    const loaded = Boolean(data);
    communityEnabledToggle.disabled = !loaded || communityBusy;
    const enabled = Boolean(data?.enabled);
    communityEnabledToggle.textContent = enabled ? "On" : "Off";
    communityEnabledToggle.setAttribute("aria-checked", String(enabled));
    clearCommunityLoadError();
    communityStatus.textContent = loaded
      ? enabled
        ? "Public panel is on · Published announcements and featured collections are visible to players."
        : "Public panel is off · Saved announcements, drafts and featured collections stay private."
      : "Loading community settings…";
    communityFeaturedSave.disabled = !loaded || communityBusy;
  }

  function syncCommunityFormControls() {
    const loaded = Boolean(communityData);
    const editing = communityEditingKey !== null;
    communityFormHeading.textContent = editing ? "Edit announcement" : "New announcement";
    communitySaveBtn.textContent = editing ? "Save changes" : "Save draft";
    communityCancelEditBtn.classList.toggle("hidden", !editing);
    communitySaveBtn.disabled = !loaded || communityBusy;
    communityCancelEditBtn.disabled = communityBusy;
  }

  function renderCommunityAnnouncements(data) {
    const now = Date.now();
    const rowsData = data.announcements.map(item => ({
      item,
      key: String(item.id),
      status: communityAnnouncementStatus(item, now),
    }));
    const signature = JSON.stringify([
      communityBusy,
      communityDeleteConfirmKey || "",
      rowsData.map(({ item, key, status }) => [key, item.title, item.body, item.publishedAt, item.expiresAt, status]),
    ]);
    if (signature === communityListSignature) return;
    communityListSignature = signature;

    const active = document.activeElement;
    const focus = active && communityList.contains(active) && active.dataset?.communityAction
      ? { action: active.dataset.communityAction, id: active.dataset.communityId || "" }
      : null;

    const rows = rowsData.map(({ item, key, status }) => {
      const row = document.createElement("li");
      const detail = document.createElement("div");
      const titleEl = document.createElement("strong");
      const displayTitle = item.title || "Untitled announcement";
      titleEl.textContent = displayTitle;
      titleEl.style.overflowWrap = "anywhere";
      const metaEl = document.createElement("span");
      metaEl.textContent = " · " + describeCommunityMeta(item, status);
      const bodyEl = document.createElement("span");
      bodyEl.style.display = "block";
      bodyEl.style.whiteSpace = "pre-wrap";
      bodyEl.textContent = item.body || "";
      detail.append(titleEl, metaEl, bodyEl);

      const actions = document.createElement("div");
      actions.className = "demo-scenario-actions";
      const addAction = (action, label, className, ariaLabel) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = className;
        button.textContent = label;
        button.dataset.communityAction = action;
        button.dataset.communityId = key;
        button.disabled = communityBusy;
        button.setAttribute("aria-label", ariaLabel);
        actions.append(button);
      };
      addAction("edit", "Edit", "action-btn", `Edit announcement ${displayTitle}`);
      if (status === "draft") {
        addAction("publish", "Publish", "action-btn primary", `Publish announcement ${displayTitle}`);
      } else if (status === "expired") {
        addAction("publish", "Republish", "action-btn primary", `Republish announcement ${displayTitle}`);
      } else {
        addAction("expire", "Expire", "action-btn", `Expire announcement ${displayTitle}`);
      }
      const confirming = communityDeleteConfirmKey === key;
      addAction("delete", confirming ? "Confirm delete" : "Delete", confirming ? "action-btn danger confirming" : "action-btn danger",
        confirming ? `Confirm deleting announcement ${displayTitle}` : `Delete announcement ${displayTitle}`);
      row.append(detail, actions);
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.className = "meta-subtle";
      empty.textContent = "No announcements yet. Save a draft to get started.";
      rows.push(empty);
    }
    communityList.replaceChildren(...rows);
    communityCount.textContent = `${data.announcements.length} / ${COMMUNITY_MAX_ANNOUNCEMENTS}`;

    if (focus) {
      const next = [...communityList.querySelectorAll("button[data-community-action]")].find(button =>
        button.dataset.communityAction === focus.action && button.dataset.communityId === focus.id);
      if (next && !next.disabled) next.focus();
    }
  }

  function onCommunityCollectionToggle(event) {
    const checkbox = event.currentTarget;
    const key = checkbox.dataset.collectionId || "";
    if (!communityData || communityBusy) {
      if (communityData) renderFeaturedCollections(communityData);
      return;
    }
    if (checkbox.checked) {
      if (communityFeaturedSelection.size >= COMMUNITY_MAX_FEATURED) {
        checkbox.checked = false;
        setCommunityFeedback(communityFeaturedFeedback, `Choose up to ${COMMUNITY_MAX_FEATURED} featured collections.`, true);
        renderFeaturedCollections(communityData);
        return;
      }
      communityFeaturedSelection.add(key);
    } else {
      communityFeaturedSelection.delete(key);
    }
    communityFeaturedDirty = true;
    setCommunityFeedback(communityFeaturedFeedback, "", false);
    renderFeaturedCollections(communityData);
  }

  function renderFeaturedCollections(data) {
    const collections = data.collections;
    const validIds = new Set(collections.map(item => String(item.id)));
    for (const id of [...communityFeaturedSelection]) {
      if (!validIds.has(id)) communityFeaturedSelection.delete(id);
    }
    const selectedCount = communityFeaturedSelection.size;
    const atLimit = selectedCount >= COMMUNITY_MAX_FEATURED;
    const active = document.activeElement;
    const focusId = active && communityCollections.contains(active) && active.dataset?.collectionId
      ? active.dataset.collectionId
      : null;
    const signature = JSON.stringify([
      communityBusy,
      atLimit,
      [...communityFeaturedSelection].sort(),
      collections.map(item => [String(item.id), item.name]),
    ]);
    if (signature !== communityCollectionsSignature) {
      communityCollectionsSignature = signature;
      if (!collections.length) {
        const empty = document.createElement("span");
        empty.className = "meta-subtle";
        empty.textContent = "No atlas collections available yet.";
        communityCollections.replaceChildren(empty);
      } else {
        const names = collections.map(item => (item.name || "").trim() || "Unnamed collection");
        const nameCounts = new Map();
        for (const name of names) nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
        const rows = collections.map((item, index) => {
          const key = String(item.id);
          const name = names[index];
          const displayName = (nameCounts.get(name) || 0) > 1 ? `${name} (${key})` : name;
          const label = document.createElement("label");
          const text = document.createElement("span");
          text.textContent = displayName;
          const checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          checkbox.value = key;
          checkbox.dataset.collectionId = key;
          checkbox.checked = communityFeaturedSelection.has(key);
          checkbox.disabled = communityBusy || (atLimit && !checkbox.checked);
          checkbox.setAttribute("aria-label", `Feature atlas collection ${displayName}`);
          checkbox.addEventListener("change", onCommunityCollectionToggle);
          label.append(text, checkbox);
          return label;
        });
        communityCollections.replaceChildren(...rows);
      }
      if (focusId) {
        const next = [...communityCollections.querySelectorAll("input[data-collection-id]")]
          .find(input => input.dataset.collectionId === focusId);
        if (next && !next.disabled) next.focus();
      }
    }
    communityFeaturedCount.textContent = `${selectedCount} / ${COMMUNITY_MAX_FEATURED}`;
    const note = communityStaleFeaturedCount > 0
      ? `${communityStaleFeaturedCount} featured collection link${communityStaleFeaturedCount === 1 ? "" : "s"} no longer exist in the atlas and will be removed when you save.`
      : collections.length === 0 && selectedCount === 0
        ? "Create an atlas collection before featuring collections."
        : "";
    communityCollectionsNote.textContent = note;
    communityCollectionsNote.classList.toggle("error", communityStaleFeaturedCount > 0);
  }

  function applyCommunityAdminData(data) {
    communityData = data;
    if (communityDeleteConfirmKey && !data.announcements.some(item => String(item.id) === communityDeleteConfirmKey)) {
      clearCommunityDeleteConfirm();
    }
    const existingIds = new Set(data.collections.map(item => String(item.id)));
    if (!communityFeaturedDirty) {
      communityFeaturedSelection = new Set(data.featuredCollectionIds
        .filter(id => existingIds.has(String(id)))
        .map(id => String(id)));
    } else {
      for (const id of [...communityFeaturedSelection]) {
        if (!existingIds.has(id)) communityFeaturedSelection.delete(id);
      }
    }
    communityStaleFeaturedCount = data.featuredCollectionIds
      .filter(id => !existingIds.has(String(id))).length;
    renderCommunityControls(data);
    renderCommunityAnnouncements(data);
    renderFeaturedCollections(data);
    syncCommunityFormControls();
  }

  function syncCommunityBusyState() {
    if (communityData) {
      renderCommunityControls(communityData);
      renderCommunityAnnouncements(communityData);
      renderFeaturedCollections(communityData);
    } else {
      communityEnabledToggle.disabled = true;
      communityFeaturedSave.disabled = true;
    }
    syncCommunityFormControls();
  }

  function resetCommunityForm(options = {}) {
    const { clearFeedback = true } = options;
    communityEditingKey = null;
    communityEditingId = null;
    communityTitle.value = "";
    communityBody.value = "";
    communityExpiry.value = "";
    for (const input of [communityTitle, communityBody, communityExpiry]) input.removeAttribute("aria-invalid");
    if (clearFeedback) setCommunityFeedback(communityFormFeedback, "", false);
    syncCommunityFormControls();
  }

  function startCommunityEdit(record) {
    if (!record || communityBusy) return;
    communityEditingKey = String(record.id);
    communityEditingId = record.id;
    communityTitle.value = record.title;
    communityBody.value = record.body;
    communityExpiry.value = toLocalDateTimeValue(record.expiresAt);
    for (const input of [communityTitle, communityBody, communityExpiry]) input.removeAttribute("aria-invalid");
    setCommunityFeedback(communityFormFeedback, "", false);
    syncCommunityFormControls();
    communityTitle.focus();
  }

  async function performCommunityAction(action, successMessage, feedbackElement) {
    if (!state.unlocked || communityBusy || !communityData) return false;
    const session = state.session;
    communityRequest?.abort();
    communityRequest = null;
    communityBusy = true;
    clearCommunityDeleteConfirm();
    setCommunityFeedback(feedbackElement, state.demoMode ? "Updating demo…" : "Saving…", false);
    syncCommunityBusyState();
    let data = null;
    try {
      if (state.demoMode) {
        data = normalizeCommunityData(demoCommunityAction(action));
        demoCommunity = data;
      } else {
        const response = await adminFetch("/api/admin/community", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(action),
        });
        const body = await response.json().catch(() => ({}));
        if (session !== state.session) return false;
        if (!response.ok) {
          throw new Error(body.error || `Community update failed (HTTP ${response.status}).`);
        }
        data = normalizeCommunityData(body);
      }
      if (session !== state.session) return false;
      if (action.action === "setFeatured") communityFeaturedDirty = false;
      applyCommunityAdminData(data);
      const message = state.demoMode ? `${successMessage} Demo only · Server unchanged.` : successMessage;
      setCommunityFeedback(feedbackElement, message, false);
      return true;
    } catch (error) {
      if (session !== state.session || error?.name === "AbortError") return false;
      const message = error instanceof TypeError
        ? "Network error. Could not reach the server."
        : (error?.message || "Could not save community changes.");
      setCommunityFeedback(feedbackElement, message, true);
      return false;
    } finally {
      if (session === state.session) {
        communityBusy = false;
        syncCommunityBusyState();
      }
    }
  }

  async function refreshCommunityAdmin() {
    if (state.view !== "community" || communityRequest || communityBusy || !state.unlocked) return;
    if (state.demoMode) {
      applyCommunityAdminData(normalizeCommunityData(ensureDemoCommunity()));
      return;
    }
    if (!state.token || Date.now() - communityLastRefresh < COMMUNITY_REFRESH_MS) return;
    const session = state.session;
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 8000);
    communityRequest = request;
    communityLastRefresh = Date.now();
    if (!communityData) {
      clearCommunityLoadError();
      communityStatus.textContent = "Loading community settings…";
    }
    try {
      const response = await adminFetch("/api/admin/community", { signal: request.signal });
      const body = await response.json().catch(() => ({}));
      if (request.signal.aborted || session !== state.session) return;
      if (!response.ok) {
        throw new Error(body.error || `Could not load community settings (HTTP ${response.status}).`);
      }
      if (state.view !== "community" || state.demoMode) return;
      applyCommunityAdminData(normalizeCommunityData(body));
    } catch (error) {
      if (communityRequest !== request || session !== state.session) return;
      const message = error instanceof TypeError
        ? "Network error while loading community settings. Retrying…"
        : request.signal.aborted ? "Community settings request timed out. Retrying…"
          : (error?.message || "Could not load community settings.");
      communityStatus.textContent = message;
      communityStatus.classList.add("ops-feedback", "error");
      if (!communityData) {
        communityListSignature = "";
        const unavailable = document.createElement("li");
        unavailable.className = "meta-subtle";
        unavailable.textContent = "Community settings unavailable.";
        communityList.replaceChildren(unavailable);
      }
    } finally {
      clearTimeout(timeout);
      if (communityRequest === request) communityRequest = null;
    }
  }

  function resetCommunitySession() {
    communityRequest?.abort();
    communityRequest = null;
    communityLastRefresh = 0;
    clearCommunityDeleteConfirm();
    communityBusy = false;
    communityData = null;
    communityListSignature = "";
    communityCollectionsSignature = "";
    communityFeaturedDirty = false;
    communityFeaturedSelection = new Set();
    communityStaleFeaturedCount = 0;
    demoCommunity = null;
    resetCommunityForm();
    setCommunityFeedback(communityFeedback, "", false);
    setCommunityFeedback(communityListFeedback, "", false);
    setCommunityFeedback(communityFeaturedFeedback, "", false);
    communityCount.textContent = `0 / ${COMMUNITY_MAX_ANNOUNCEMENTS}`;
    communityFeaturedCount.textContent = `0 / ${COMMUNITY_MAX_FEATURED}`;
    communityCollections.replaceChildren();
    communityCollectionsNote.textContent = "";
    communityCollectionsNote.classList.remove("error");
    const loading = document.createElement("li");
    loading.className = "meta-subtle";
    loading.textContent = "Loading announcements…";
    communityList.replaceChildren(loading);
    communityEnabledToggle.disabled = true;
    communityEnabledToggle.textContent = "Off";
    communityEnabledToggle.setAttribute("aria-checked", "false");
    communityFeaturedSave.disabled = true;
    clearCommunityLoadError();
    communityStatus.textContent = "Loading community settings…";
  }

  communityEnabledToggle.addEventListener("click", async () => {
    if (!communityData || communityBusy) return;
    const next = !communityData.enabled;
    await performCommunityAction(
      { action: "setEnabled", enabled: next },
      next ? "Public Community panel enabled." : "Public Community panel disabled. Saved data remains private.",
      communityFeedback
    );
  });

  communityForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!state.unlocked || communityBusy) return;
    if (!communityData) {
      setCommunityFeedback(communityFormFeedback, "Community settings are still loading or unavailable.", true);
      return;
    }
    const title = communityTitle.value.trim();
    const body = communityBody.value.trim();
    const expiryRaw = communityExpiry.value.trim();
    const editing = communityEditingKey !== null;
    const markInvalid = input => {
      input.setAttribute("aria-invalid", "true");
      input.focus();
    };
    if (!title) {
      setCommunityFeedback(communityFormFeedback, "Enter a title for the announcement.", true);
      markInvalid(communityTitle);
      return;
    }
    if (title.length > COMMUNITY_TITLE_MAX) {
      setCommunityFeedback(communityFormFeedback, `Title must be ${COMMUNITY_TITLE_MAX} characters or fewer.`, true);
      markInvalid(communityTitle);
      return;
    }
    if (!body) {
      setCommunityFeedback(communityFormFeedback, "Enter text for the announcement body.", true);
      markInvalid(communityBody);
      return;
    }
    if (body.length > COMMUNITY_BODY_MAX) {
      setCommunityFeedback(communityFormFeedback, `Body must be ${COMMUNITY_BODY_MAX.toLocaleString()} characters or fewer.`, true);
      markInvalid(communityBody);
      return;
    }
    let expiresAt = 0;
    if (expiryRaw) {
      const parsed = new Date(expiryRaw).getTime();
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setCommunityFeedback(communityFormFeedback, "Enter a valid expiry date and time, or leave it blank.", true);
        markInvalid(communityExpiry);
        return;
      }
      expiresAt = parsed;
    }
    if (!editing && communityData.announcements.length >= COMMUNITY_MAX_ANNOUNCEMENTS) {
      setCommunityFeedback(communityFormFeedback, `You can keep up to ${COMMUNITY_MAX_ANNOUNCEMENTS} announcements. Delete one before creating another.`, true);
      return;
    }
    const action = { action: "save", title, body, expiresAt };
    if (editing) action.id = communityEditingId;
    const success = editing ? "Announcement updated." : "Draft saved.";
    const ok = await performCommunityAction(action, success, communityFormFeedback);
    if (ok) resetCommunityForm({ clearFeedback: false });
  });

  communityCancelEditBtn.addEventListener("click", () => {
    if (communityBusy) return;
    resetCommunityForm();
    communityTitle.focus();
  });

  for (const input of [communityTitle, communityBody, communityExpiry]) {
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
  }

  communityFeaturedSave.addEventListener("click", async () => {
    if (!communityData || communityBusy) return;
    const selected = communityData.collections
      .filter(collection => communityFeaturedSelection.has(String(collection.id)))
      .map(collection => collection.id);
    if (selected.length > COMMUNITY_MAX_FEATURED) {
      setCommunityFeedback(communityFeaturedFeedback, `Choose up to ${COMMUNITY_MAX_FEATURED} featured collections.`, true);
      return;
    }
    await performCommunityAction(
      { action: "setFeatured", collectionIds: selected },
      "Featured collections saved.",
      communityFeaturedFeedback
    );
  });

  communityList.addEventListener("click", async event => {
    const button = event.target && event.target.closest
      ? event.target.closest("button[data-community-action]")
      : null;
    if (!button || !communityList.contains(button) || button.disabled || communityBusy) return;
    const action = button.dataset.communityAction;
    const key = button.dataset.communityId || "";
    const record = findCommunityAnnouncement(key);
    if (!record) {
      setCommunityFeedback(communityListFeedback, "That announcement no longer exists.", true);
      return;
    }
    if (action === "edit") {
      const hadDeleteConfirm = communityDeleteConfirmKey !== null;
      clearCommunityDeleteConfirm();
      if (hadDeleteConfirm && communityData) renderCommunityAnnouncements(communityData);
      setCommunityFeedback(communityListFeedback, "", false);
      startCommunityEdit(record);
      return;
    }
    if (action === "delete") {
      if (communityDeleteConfirmKey !== key) {
        clearCommunityDeleteConfirm();
        communityDeleteConfirmKey = key;
        communityDeleteConfirmTimer = setTimeout(() => {
          communityDeleteConfirmTimer = null;
          communityDeleteConfirmKey = null;
          if (communityData) renderCommunityAnnouncements(communityData);
        }, 4000);
        setCommunityFeedback(communityListFeedback, "Click Confirm delete to remove this announcement.", false);
        if (communityData) renderCommunityAnnouncements(communityData);
        return;
      }
      clearCommunityDeleteConfirm();
      const ok = await performCommunityAction(
        { action: "delete", id: record.id },
        "Announcement deleted.",
        communityListFeedback
      );
      if (ok && communityEditingKey === key) resetCommunityForm();
      return;
    }
    clearCommunityDeleteConfirm();
    if (action === "publish") {
      await performCommunityAction(
        { action: "publish", id: record.id },
        "Announcement published.",
        communityListFeedback
      );
    } else if (action === "expire") {
      await performCommunityAction(
        { action: "expire", id: record.id },
        "Announcement expired and hidden from the public panel.",
        communityListFeedback
      );
    }
  });

  const nav = dashboardEl.querySelectorAll(".ops-nav button");
  const demoExperiments = { enabled: [], changes: [], revision: 0 };
  let demoScenario = null;
  const scenarioReadings = [21, 24, 29, 58, 65, 72, 61, 60, 43, 31, 27, 23, 21, 22];

  function endDemoScenario() {
    if (!demoScenario) return;
    demoExperiments.enabled = demoScenario.previous;
    demoScenario = null;
    resetIncidents();
  }

  el("demoWalkthrough").addEventListener("click", () => {
    if (!state.demoMode) return;
    endDemoScenario();
    demoScenario = {started: Date.now() - 75000, recovered: false, previous: [...demoExperiments.enabled]};
    demoExperiments.enabled = [...new Set([...demoExperiments.enabled, "serverAlerts", "alertLowTps",
      "incidentCapture", "adaptiveRendering", "adaptiveRenderingAutomatic"])];
    pollAdmin();
    selectView("overview");
  });
  el("demoRecovery").addEventListener("click", () => {
    if (!demoScenario) return;
    demoScenario.recovered = !demoScenario.recovered;
    resetIncidents();
    pollAdmin();
  });
  el("demoEndScenario").addEventListener("click", () => {
    endDemoScenario();
    pollAdmin();
  });
  const experimentNames = {
    diagnosticExport: "Diagnostic export",
    tickBudget: "Tick budget", extendedHistory: "Extended history",
    incidentCapture: "Incident capture", chunkActivity: "Chunk activity overlay",
    adaptiveRendering: "Adaptive rendering", adaptiveRenderingAutomatic: "Automatic throttling",
    sessionTimeline: "Player session timeline", serverAlerts: "Server alerts", alertLowTps: "Low TPS alerts", alertHighHeap: "High heap alerts",
    alertRenderStalled: "Stalled render alerts", serverAlertDiscord: "Discord alert delivery", serverAlertMute: "Maintenance mute",
  };
  const diagnosticSections = el("diagnosticSections");
  const diagnosticInputs = [...diagnosticSections.querySelectorAll("input")];
  let diagnosticRequest = null;
  let diagnosticText = "";

  function clearDiagnostic() {
    diagnosticRequest?.abort();
    diagnosticRequest = null;
    diagnosticText = "";
    el("diagnosticJson").textContent = "";
    el("diagnosticJson").classList.add("hidden");
    el("diagnosticFeedback").textContent = "";
    el("diagnosticFeedback").classList.remove("error");
    el("diagnosticDownload").disabled = true;
  }

  function selectedDiagnosticSections() {
    return diagnosticInputs.filter(input => input.checked && !input.disabled).map(input => input.value);
  }

  function syncDiagnostic() {
    const flags = state.experiments?.enabled || [];
    const enabled = flags.includes("diagnosticExport");
    const incidents = flags.includes("incidentCapture");
    const toggle = el("diagnosticExportToggle");
    toggle.disabled = !state.experiments || state.saving;
    toggle.textContent = enabled ? "On" : "Off";
    toggle.setAttribute("aria-checked", String(enabled));
    el("diagnosticPanel").classList.toggle("hidden", !enabled);
    const option = el("diagnosticIncidentOption");
    const incidentInput = option.querySelector("input");
    if (!enabled || (incidentInput.disabled === incidents && incidentInput.checked)) clearDiagnostic();
    incidentInput.disabled = !incidents;
    option.classList.toggle("hidden", !incidents);
    el("diagnosticPreview").disabled = !enabled || Boolean(diagnosticRequest) || selectedDiagnosticSections().length === 0;
  }

  function demoDiagnostic(sections) {
    const report = {schemaVersion: 1, generatedAt: new Date().toISOString(), demo: true};
    const samples = state.metrics.history || [];
    const current = state.metrics.current;
    if (sections.includes("metrics")) {
      report.metrics = {windowSeconds: 600, sampleCount: samples.length};
      if (current) {
        Object.assign(report.metrics, {
          sampledAt: new Date(current.ts).toISOString(),
          tps: current.tps, mspt: current.mspt,
          heapUsedMiB: current.ramUsedMb, heapMaxMiB: current.ramMaxMb,
          onlinePlayers: current.onlineCount, loadedChunks: current.loadedChunks, queuedChunks: current.queuedChunks,
          lowestTps: Math.min(current.tps, ...samples.map(sample => sample.tps)),
          peakMspt: Math.max(current.mspt, ...samples.map(sample => sample.mspt)),
        });
      }
    }
    if (sections.includes("incidents")) {
      report.incidents = demoIncidents().reports.map(report => ({
        startedAt: new Date(report.started).toISOString(), observedHighMs: report.lastHigh - report.started,
        peakMspt: report.peak, active: report.active,
      }));
    }
    if (sections.includes("experiments")) {
      report.experiments = Object.fromEntries(Object.keys(experimentNames).sort().map(id => [id, state.experiments.enabled.includes(id)]));
    }
    return report;
  }

  diagnosticSections.addEventListener("change", () => {
    clearDiagnostic();
    syncDiagnostic();
  });
  el("diagnosticExportToggle").addEventListener("click", () =>
    changeExperiment("diagnosticExport", !state.experiments.enabled.includes("diagnosticExport")));
  el("diagnosticPreview").addEventListener("click", async () => {
    const selected = selectedDiagnosticSections();
    if (!selected.length || !state.experiments?.enabled.includes("diagnosticExport")) return;
    clearDiagnostic();
    const request = new AbortController();
    diagnosticRequest = request;
    syncDiagnostic();
    const feedback = el("diagnosticFeedback");
    feedback.textContent = "Preparing report…";
    try {
      let report;
      if (state.demoMode) {
        report = demoDiagnostic(selected);
      } else {
        const response = await adminFetch("/api/admin/diagnostics?sections=" + encodeURIComponent(selected.join(",")),
          {signal: request.signal});
        if (!response.ok) throw new Error("Could not prepare the report.");
        report = await response.json();
      }
      if (request.signal.aborted) return;
      diagnosticText = JSON.stringify(report, null, 2) + "\n";
      const preview = el("diagnosticJson");
      preview.textContent = diagnosticText;
      preview.classList.remove("hidden");
      el("diagnosticDownload").disabled = false;
      feedback.textContent = state.demoMode ? "Preview contains simulated data." : "Download saves this exact preview.";
    } catch (error) {
      if (!request.signal.aborted) {
        feedback.textContent = error.message;
        feedback.classList.add("error");
      }
    } finally {
      if (diagnosticRequest === request) {
        diagnosticRequest = null;
        syncDiagnostic();
      }
    }
  });
  el("diagnosticDownload").addEventListener("click", () => {
    if (!diagnosticText || !state.experiments?.enabled.includes("diagnosticExport")) return;
    const url = URL.createObjectURL(new Blob([diagnosticText], {type: "application/json"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = state.demoMode ? "mcwebview-diagnostics-demo.json" : "mcwebview-diagnostics.json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const sessionPlayer = el("sessionPlayer");
  let timelineRequest = null;
  let timelinePlayers = "";

  function clearTimeline(message = "") {
    timelineRequest?.abort();
    timelineRequest = null;
    el("sessionSummary").textContent = message;
    el("sessionContent").classList.add("hidden");
    el("sessionPlots").replaceChildren();
    el("sessionChanges").replaceChildren();
    el("sessionCursor").textContent = "";
  }

  function syncSessionPlayers(players) {
    const choices = players.filter(player => player.uuid);
    const signature = JSON.stringify(choices.map(p => [p.uuid, p.name]));
    if (timelinePlayers === signature) return;
    timelinePlayers = signature;
    const selected = sessionPlayer.value;
    sessionPlayer.replaceChildren(new Option(choices.length ? "Choose an online player" : "No players online", ""),
      ...choices.map(p => new Option(p.name || "Unknown player", p.uuid)));
    sessionPlayer.disabled = !choices.length;
    if (choices.some(p => p.uuid === selected)) {
      sessionPlayer.value = selected;
    } else {
      clearTimeline(selected ? "The selected session ended." : choices.length ? "Choose a player to inspect their session." : "No players online.");
    }
  }

  function demoTimeline(uuid) {
    const now = Date.now();
    const playerIndex = state.players.findIndex(player => player.uuid === uuid);
    const start = now - 205000;
    const points = Array.from({length: 42}, (_, i) => {
      const localSpike = playerIndex === 0 && i >= 11 && i <= 16;
      const crowded = i >= 28 && i <= 32;
      return {ts: start + i * 5000, ping: Math.round(28 + playerIndex * 8 + Math.sin(i) * 6 + (localSpike ? 132 : 0) + (crowded ? 46 : 0)),
        mspt: Math.round(18 + Math.sin(i / 2) * 3 + (crowded ? 42 : 0))};
    });
    return {observedAt: start, connectedAt: start, initialDimension: "minecraft:overworld",
      dimension: state.players[playerIndex]?.dimension || "minecraft:overworld", serverTime: now, points, changes: [
        {ts: start + 85000, from: "minecraft:overworld", to: "minecraft:the_nether"},
        {ts: start + 165000, from: "minecraft:the_nether", to: state.players[playerIndex]?.dimension || "minecraft:overworld"},
      ]};
  }

  async function refreshTimeline() {
    const uuid = sessionPlayer.value;
    if (!uuid || timelineRequest || !state.experiments?.enabled.includes("sessionTimeline")) return;
    const player = state.players.find(p => p.uuid === uuid);
    if (!player) return;
    if (state.demoMode) {
      drawTimeline(player.name, demoTimeline(uuid));
      return;
    }
    const request = new AbortController();
    timelineRequest = request;
    try {
      const response = await adminFetch("/api/admin/player-session?uuid=" + encodeURIComponent(uuid), {signal: request.signal});
      if (request.signal.aborted) return;
      if (response.status === 404) {
        clearTimeline("No tracked session for this player. Waiting for a live sample.");
        return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!request.signal.aborted && state.view === "players") drawTimeline(player.name, data);
    } catch {
      if (!request.signal.aborted) clearTimeline("Could not refresh the session. Retrying…");
    } finally {
      if (timelineRequest === request) timelineRequest = null;
    }
  }

  function drawTimeline(name, timeline) {
    const {points, changes, observedAt, connectedAt, serverTime} = timeline;
    const time = ts => new Date(ts).toLocaleTimeString();
    el("sessionSummary").textContent = `${name} · ${connectedAt ? "Connected at " + time(connectedAt) : "Tracking since " + time(observedAt)} · ${formatDimName(timeline.dimension)}`;
    el("sessionContent").classList.remove("hidden");
    const start = Math.min(serverTime - 5000, Math.max(observedAt, serverTime - 600000));
    const span = serverTime - start;
    const charts = el("sessionPlots");
    charts.replaceChildren();
    const cursors = [];
    const xAt = ts => Math.max(0, Math.min(720, (ts - start) / span * 720));
    for (const [key, label, color, floor] of [["ping", "Player ping", "#38bdf8", 100], ["mspt", "Server MSPT", "#fbbf24", 50]]) {
      const high = Math.max(floor, ...points.map(p => p[key]));
      const yAt = value => 70 - 64 * value / high;
      const path = points.map((p, i) =>
        `${!i || p.ts - points[i - 1].ts > 20000 ? "M" : "L"}${xAt(p.ts).toFixed(2)},${yAt(p[key]).toFixed(2)}`).join(" ");
      const guides = changes.filter(change => change.ts >= start && change.ts <= serverTime)
        .map(change => `<path d="M${xAt(change.ts).toFixed(2)} 2V74" stroke="#a78bfa" stroke-dasharray="3 3"/>`).join("");
      const chart = document.createElement("div");
      chart.className = "session-plot";
      chart.innerHTML = `<div><strong>${label}</strong><span>${points.length ? Math.round(points.at(-1)[key]) + " ms latest" : "Waiting for samples"}</span></div>
        <svg viewBox="0 0 720 76" preserveAspectRatio="none" role="img" aria-label="${label}, scale 0 to ${Math.ceil(high)} milliseconds">
          <path d="M0 6H720 M0 38H720 M0 70H720" stroke="#ffffff18"/>${guides}
          <path d="${path ? path + " l0.01,0" : ""}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
          <line y1="0" y2="76" stroke="#ffffff88" visibility="hidden"/>
        </svg>`;
      const svg = chart.querySelector("svg");
      cursors.push(chart.querySelector("line"));
      svg.onpointermove = event => {
        const box = svg.getBoundingClientRect();
        const x = (event.clientX - box.left) / box.width * 720;
        const ts = start + x / 720 * span;
        const closest = points.reduce((best, p) => !best || Math.abs(p.ts - ts) < Math.abs(best.ts - ts) ? p : best, null);
        el("sessionCursor").textContent = closest && Math.abs(closest.ts - ts) <= 10000
          ? `${time(closest.ts)} · ${closest.ping} ms ping · ${closest.mspt.toFixed(1)} MSPT` : `${time(ts)} · No nearby sample`;
        for (const line of cursors) {
          line.setAttribute("x1", x);
          line.setAttribute("x2", x);
          line.setAttribute("visibility", "visible");
        }
      };
      svg.onpointerleave = () => {
        for (const line of cursors) line.setAttribute("visibility", "hidden");
        el("sessionCursor").textContent = "Hover a chart to compare samples";
      };
      charts.append(chart);
    }
    el("sessionStart").textContent = time(start);
    el("sessionEnd").textContent = time(serverTime);
    el("sessionCursor").textContent = "Hover a chart to compare samples";
    const list = el("sessionChanges");
    list.replaceChildren();
    const items = changes.length ? [...changes].reverse().map(change =>
      `${time(change.ts)} · ${formatDimName(change.from)} → ${formatDimName(change.to)}`) : ["No dimension changes recorded."];
    for (const detail of items) {
      const item = document.createElement("li");
      item.textContent = detail;
      list.append(item);
    }
  }

  sessionPlayer.addEventListener("change", () => {
    clearTimeline(sessionPlayer.value ? "Loading session…" : "Choose a player to inspect their session.");
    refreshTimeline();
  });
  const alertRules = ["alertLowTps", "alertHighHeap", "alertRenderStalled"];
  const alertOptions = [...alertRules, "serverAlertDiscord", "serverAlertMute"];
  let alertTesting = false;

  function renderAlerts() {
    const flags = state.experiments?.enabled || [];
    const enabled = flags.includes("serverAlerts");
    const master = el("serverAlerts");
    master.disabled = !state.experiments || state.saving;
    master.textContent = enabled ? "On" : "Off";
    master.setAttribute("aria-checked", String(enabled));
    for (const option of alertOptions) {
      el(option).disabled = !enabled || state.saving;
      el(option).checked = enabled && flags.includes(option);
    }
    const muted = flags.includes("serverAlertMute");
    const discord = flags.includes("serverAlertDiscord");
    const configured = state.demoMode || state.metrics?.discordConfigured;
    const data = state.demoMode ? demoAlerts(flags) : state.metrics?.alerts;
    if (data?.settings) {
      const cfg = data.settings;
      el("alertTpsDetails").textContent = `Below ${cfg.tps} TPS for ${cfg.tpsSeconds}s`;
      el("alertHeapDetails").textContent = `At least ${cfg.heapPercent}% of JVM heap for ${cfg.heapSeconds}s`;
      el("alertStallDetails").textContent = `Pending render work with no output for ${cfg.stallSeconds}s`;
    } else {
      for (const id of ["alertTpsDetails", "alertHeapDetails", "alertStallDetails"]) el(id).textContent = "";
    }
    el("alertDeliveryStatus").textContent = !enabled ? "Turn on Server alerts to configure rules and Discord delivery."
      : muted ? "Maintenance mute is on." : !discord ? "Discord delivery is off."
      : !configured ? "Configure a Discord webhook to deliver alerts."
      : `Discord delivery is on · ${data?.settings?.cooldownSeconds ?? "Configured"}s cooldown per rule`;
    el("alertTestBtn").disabled = !(enabled && discord && configured && !muted) || alertTesting || state.saving;
    el("serverAlertsPanel").classList.toggle("hidden", !enabled);
    if (!enabled || state.view !== "overview") return;
    const rules = data?.rules || [];
    const active = rules.filter(rule => rule.firing);
    el("serverAlertSummary").textContent = active.length ? "Active · " + active.map(rule => rule.title).join(", ")
      : rules.length ? `No active alerts · ${rules.length} rules monitored`
      : "No alert rules selected.";
    const events = el("serverAlertEvents");
    events.replaceChildren();
    for (const event of data?.events || []) {
      const row = document.createElement("li");
      const label = document.createElement("strong");
      label.className = event.state === "Alert" ? "alert-firing" : "alert-recovered";
      label.textContent = event.state + " · " + event.title;
      const detail = document.createElement("span");
      detail.textContent = `${new Date(event.ts).toLocaleTimeString()} · ${event.detail}${event.discordQueued ? " · Discord queued" : ""}`;
      row.append(label, detail);
      events.append(row);
    }
  }

  function demoAlerts(flags) {
    const titles = ["Low TPS", "High heap usage", "Stalled render"];
    const rules = alertRules.flatMap((id, i) => flags.includes(id) ? [{title: titles[i], firing: i === 1}] : []);
    const now = Date.now();
    const events = [];
    if (demoScenario && flags.includes("alertLowTps")) {
      const {started, recovered} = demoScenario;
      rules.find(rule => rule.title === titles[0]).firing = !recovered;
      events.push({ts: started + 15000, title: titles[0], state: "Alert", detail: "16.4 TPS during a render batch"});
      if (recovered) events.unshift({ts: started + 45000, title: titles[0], state: "Recovered", detail: "19.8 TPS after throttle and recovery"});
      return {settings: {tps: 18, tpsSeconds: 15, heapPercent: 90, heapSeconds: 60, stallSeconds: 120, cooldownSeconds: 300},
        rules, events};
    }
    if (flags.includes("alertHighHeap")) events.push({ ts: now - 90000, title: titles[1], state: "Alert", detail: "92.4% of the configured JVM heap" });
    if (flags.includes("alertLowTps")) events.push(
      { ts: now - 240000, title: titles[0], state: "Recovered", detail: "19.7 TPS" },
      { ts: now - 360000, title: titles[0], state: "Alert", detail: "16.4 TPS" });
    return { settings: { tps: 18, tpsSeconds: 30, heapPercent: 90, heapSeconds: 60, stallSeconds: 120, cooldownSeconds: 300 }, rules, events };
  }

  el("serverAlerts").addEventListener("click", () => changeExperiment("serverAlerts", !state.experiments.enabled.includes("serverAlerts")));
  for (const option of alertOptions) {
    el(option).addEventListener("change", () => changeExperiment(option, el(option).checked));
  }
  el("alertTestBtn").addEventListener("click", async () => {
    const feedback = el("alertTestFeedback");
    feedback.classList.remove("error");
    if (state.demoMode) {
      feedback.textContent = "Test simulated in Demo Preview.";
      return;
    }
    const session = state.session;
    alertTesting = true;
    renderAlerts();
    try {
      const response = await adminFetch("/api/admin/alerts/test", {method: "POST"});
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Could not queue the test alert.");
      }
      if (session === state.session) feedback.textContent = "Test alert queued.";
    } catch (error) {
      if (session === state.session) {
        feedback.textContent = error.message;
        feedback.classList.add("error");
      }
    } finally {
      if (session === state.session) {
        alertTesting = false;
        renderAlerts();
      }
    }
  });
  const chunkView = el("chunkView");
  const activitySelect = el("activitySelect");
  let activityRequest, activityData, activityKey, activitySelection;
  let activityGroups = new Map();
  let activitySize = 1;

  function clearActivity() {
    activityRequest?.abort();
    activityRequest = activityData = activityKey = activitySelection = null;
    activityGroups.clear();
    activitySelect.replaceChildren();
    el("activityStatus").textContent = "";
    el("activitySelection").textContent = "";
  }

  function demoActivity(dimension) {
    const shift = dimension === "minecraft:overworld" ? 0 : 7;
    const cells = Array.from({length: 34}, (_, i) => ({
      x: i - 16 + shift, z: Math.round(Math.sin(i / 4) * 7) + shift,
      loads: i < 17 ? 1 + (i % 5 === 0 ? 2 : 0) : 0, unloads: i > 15 || i % 5 === 0 ? 2 : 0,
    }));
    return { windowSeconds: 300, limited: false, cells };
  }

  async function refreshActivity() {
    if (chunkView.value !== "activity" || activityRequest) return;
    const dimension = state.selectedChunkDim;
    if (state.demoMode) {
      activityData = demoActivity(dimension);
      return;
    }
    const request = new AbortController();
    activityRequest = request;
    if (!activityData) el("activityStatus").textContent = "Loading recent activity…";
    try {
      const response = await adminFetch("/api/admin/chunk-activity?dim=" + encodeURIComponent(dimension), {signal: request.signal});
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (request.signal.aborted) return;
      activityData = data;
      if (state.view === "performance") renderChunkHeatmap();
    } catch {
      if (!request.signal.aborted) el("activityStatus").textContent = "Could not refresh chunk activity. Retrying…";
    } finally {
      if (activityRequest === request) activityRequest = null;
    }
  }

  function drawActivity(ctx, bounds) {
    const { minX, minZ, cell, offsetX, offsetY } = bounds;
    const size = 2 ** Math.max(0, Math.ceil(Math.log2(4 / cell)));
    if (activityKey?.data !== activityData || activitySize !== size) {
      activityKey = {data: activityData};
      activitySize = size;
      activityGroups = new Map();
      for (const point of activityData.cells) {
        const x = Math.floor(point.x / size) * size;
        const z = Math.floor(point.z / size) * size;
        const key = `${x},${z}`;
        const group = activityGroups.get(key) || {x, z, loads: 0, unloads: 0, repeated: 0, count: 0};
        group.loads += point.loads;
        group.unloads += point.unloads;
        group.repeated += Number(point.loads >= 2 && point.unloads >= 2);
        group.count++;
        activityGroups.set(key, group);
      }
      renderActivitySummary();
    }
    for (const [key, group] of activityGroups) {
      const x = offsetX + (group.x - minX) * cell;
      const z = offsetY + (group.z - minZ) * cell;
      const width = size * cell;
      ctx.fillStyle = group.repeated ? "#f9a8d4" : group.loads && group.unloads ? "#a78bfa" : group.loads ? "#38bdf8" : "#fb923c";
      ctx.fillRect(x, z, width - 1, width - 1);
      if (activitySelection === key) {
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 2;
        ctx.strokeRect(x - 1, z - 1, width + 1, width + 1);
      }
    }
  }

  function renderActivitySummary() {
    const groups = [...activityGroups.entries()];
    const count = activityData.cells.length;
    el("activityStatus").textContent =
      `${count.toLocaleString()} active chunks · Last ${activityData.windowSeconds / 60} minutes · Activity counts${activityData.limited ? " · Capture limit reached, counts may be incomplete" : ""}`;
    const options = groups.slice(0, 50);
    const selected = activityGroups.get(activitySelection);
    if (selected && !options.some(([key]) => key === activitySelection)) options.push([activitySelection, selected]);
    activitySelect.replaceChildren(new Option(count ? "Select an area" : "No activity yet", ""), ...options.map(([key, g]) =>
      new Option(`Chunk ${g.x}, ${g.z} · ${g.loads + g.unloads} events`, key)));
    activitySelect.disabled = !count;
    activitySelect.value = selected ? activitySelection : "";
    const dimension = formatDimName(state.selectedChunkDim);
    const end = activitySize - 1;
    el("activitySelection").textContent = selected
      ? `${dimension} · Chunk ${selected.x}, ${selected.z}${end ? ` to ${selected.x + end}, ${selected.z + end}` : ""} · ${selected.loads} loads · ${selected.unloads} unloads · ${selected.repeated} repeatedly cycling · Last ${activityData.windowSeconds / 60} minutes`
      : count ? "Click the heatmap or choose an area to see its counts." : "";
  }

  chunkView.addEventListener("change", () => {
    clearActivity();
    el("activityDetails").classList.toggle("hidden", chunkView.value !== "activity");
    refreshActivity();
    renderChunkHeatmap();
  });
  activitySelect.addEventListener("change", () => {
    activitySelection = activitySelect.value;
    renderActivitySummary();
    renderChunkHeatmap();
  });
  let incidentRequest = null;
  let incidentData = null;
  const incidentSelect = el("incidentSelect");
  incidentSelect.addEventListener("change", renderIncidentTimeline);

  function resetIncidents() {
    incidentRequest?.abort();
    incidentRequest = incidentData = null;
    incidentSelect.replaceChildren();
    el("incidentRows").replaceChildren();
    el("incidentTimeline").classList.add("hidden");
    incidentSelect.classList.add("hidden");
    el("incidentSummary").textContent = "";
  }

  function demoIncidents() {
    const scenario = demoScenario;
    const started = scenario?.started ?? Date.now() - 240000;
    const active = scenario ? !scenario.recovered : false;
    const readings = scenario ? scenarioReadings : [21, 24, 29, 58, 65, 72, 61, 43, 31, 27, 23, 21, 22];
    const rows = (active ? readings.slice(0, 8) : readings).map((mspt, i) => ({
      ts: started + (i - 3) * 5000, mspt, tps: Math.min(20, 1000 / mspt),
      joins: i === 2 ? 3 : 0, chunks: 410 + Math.min(i, 8) * 26,
      queue: i > 1 && i < 9 ? (9 - i) * 32 : 0, renderBatch: i > 1 && i < 9 ? 256 : 0,
    }));
    return { threshold: 50, seconds: 15, reports: [
      { started, lastHigh: started + (scenario ? 20000 : 15000), peak: 72, active, omitted: 0, rows },
    ] };
  }

  async function refreshIncidents() {
    if (incidentRequest) return;
    if (state.demoMode) {
      incidentData ??= demoIncidents();
      renderIncidentTimeline();
      return;
    }
    const request = new AbortController();
    incidentRequest = request;
    try {
      const response = await adminFetch("/api/admin/incidents", { signal: request.signal });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (request.signal.aborted) return;
      incidentData = data;
      if (state.view === "performance") renderIncidentTimeline();
    } catch {
      if (!request.signal.aborted) el("incidentSummary").textContent = "Could not refresh incidents. Retrying…";
    } finally {
      if (incidentRequest === request) incidentRequest = null;
    }
  }

  function renderIncidentTimeline() {
    const { reports, threshold, seconds } = incidentData;
    const selected = incidentSelect.value;
    const time = ts => new Date(ts).toLocaleTimeString();
    incidentSelect.replaceChildren(...reports.map(report =>
      new Option(new Date(report.started).toLocaleString() + (report.active ? " · Capturing" : ""), report.started)));
    if (reports.some(report => String(report.started) === selected)) incidentSelect.value = selected;
    const report = reports[incidentSelect.selectedIndex];
    incidentSelect.classList.toggle("hidden", !report);
    el("incidentTimeline").classList.toggle("hidden", !report);
    const trigger = `Trigger: above ${threshold} ms for ${seconds}s`;
    el("incidentSummary").textContent = report
      ? `${report.active ? "Capturing" : "Complete"} · Peak ${report.peak.toFixed(1)} ms · ${trigger}`
      : `No incidents captured · ${trigger}`;
    const body = el("incidentRows");
    body.replaceChildren();
    if (!report) return;
    report.rows.forEach((point, index) => {
      if (report.omitted && index === 60) {
        const cell = body.insertRow().insertCell();
        cell.colSpan = 8;
        cell.textContent = `${report.omitted} samples omitted from this long incident`;
      }
      const prior = report.rows[index - 1];
      const delta = prior && !(report.omitted && index === 60) ? point.chunks - prior.chunks : 0;
      const row = body.insertRow();
      const phase = point.ts < report.started ? "Before" : point.ts > report.lastHigh ? "Recovery" : "Incident";
      const chunks = point.chunks.toLocaleString() + (delta ? ` (${delta > 0 ? "+" : ""}${delta})` : "");
      for (const value of [time(point.ts), phase, point.mspt.toFixed(1), point.tps.toFixed(1),
        point.joins, chunks, point.queue, point.renderBatch || "—"]) {
        row.insertCell().textContent = value;
      }
      if (point.mspt > threshold) row.cells[2].classList.add("above-threshold");
    });
  }

  function selectView(view) {
    state.view = view;
    for (const button of nav) {
      if (button.dataset.view === view) {
        button.setAttribute("aria-current", "page");
        el("opsTitle").textContent = button.textContent;
      } else button.removeAttribute("aria-current");
    }
    for (const panel of dashboardEl.querySelectorAll("[data-views]")) {
      panel.classList.toggle("hidden", !panel.dataset.views.split(" ").includes(view));
    }
    clearResetConfirm();
    if (state.metrics) renderAll();
  }

  dashboardEl.querySelectorAll("[data-view]").forEach(button => {
    button.addEventListener("click", () => selectView(button.dataset.view));
  });

  function renderExperiments() {
    syncDiagnostic();
    renderAlerts();
    const settings = state.experiments;
    const timelineEnabled = settings?.enabled.includes("sessionTimeline") ?? false;
    const timelineToggle = el("sessionTimelineToggle");
    timelineToggle.disabled = !settings || state.saving;
    timelineToggle.textContent = timelineEnabled ? "On" : "Off";
    timelineToggle.setAttribute("aria-checked", String(timelineEnabled));
    el("sessionPanel").classList.toggle("hidden", !timelineEnabled);
    if (!timelineEnabled && timelinePlayers) {
      clearTimeline();
      timelinePlayers = "";
      sessionPlayer.replaceChildren();
    }
    const adaptive = settings?.enabled.includes("adaptiveRendering") ?? false;
    const automatic = adaptive && settings.enabled.includes("adaptiveRenderingAutomatic");
    for (const [id, on, disabled] of [["adaptiveToggle", adaptive, !settings], ["adaptiveAutoToggle", automatic, !adaptive]]) {
      const button = el(id);
      button.disabled = disabled || state.saving;
      button.setAttribute("aria-checked", String(on));
      button.textContent = on ? "On" : "Off";
    }
    el("adaptiveDependency").classList.toggle("hidden", adaptive);
    const chunkActivity = settings?.enabled.includes("chunkActivity") ?? false;
    const chunkToggle = el("chunkActivityToggle");
    chunkToggle.disabled = !settings || state.saving;
    chunkToggle.setAttribute("aria-checked", String(chunkActivity));
    chunkToggle.textContent = !settings ? "Unavailable" : chunkActivity ? "On" : "Off";
    chunkView.classList.toggle("hidden", !chunkActivity);
    if (!chunkActivity && chunkView.value === "activity") {
      chunkView.value = "loaded";
      clearActivity();
    }
    el("activityDetails").classList.toggle("hidden", !chunkActivity || chunkView.value !== "activity");
    const capture = settings?.enabled.includes("incidentCapture") ?? false;
    const incidentToggle = el("incidentToggle");
    incidentToggle.disabled = !settings || state.saving;
    incidentToggle.setAttribute("aria-checked", String(capture));
    incidentToggle.textContent = !settings ? "Unavailable" : capture ? "On" : "Off";
    el("incidentPanel").classList.toggle("hidden", !capture || state.view !== "performance");
    if (!capture) resetIncidents();
    const active = settings?.enabled.includes("tickBudget") ?? false;
    const extended = settings?.enabled.includes("extendedHistory") ?? false;
    const historyToggle = el("historyToggle");
    historyToggle.disabled = !settings || state.saving;
    historyToggle.setAttribute("aria-checked", String(extended));
    historyToggle.textContent = !settings ? "Unavailable" : extended ? "On" : "Off";
    el("historyWarning").classList.toggle("hidden", !extended || !state.metrics.historyWriteFailed);
    if (!extended) resetHistory();
    const toggle = el("budgetToggle");
    toggle.disabled = !settings || state.saving;
    toggle.setAttribute("aria-checked", String(active));
    toggle.textContent = !settings ? "Unavailable" : active ? "On" : "Off";
    el("disableExperiments").disabled = state.saving || !settings?.enabled.length;
    el("experimentSummary").textContent = settings ? settings.enabled.length + " enabled" : "Unavailable";
    el("budgetCard").classList.toggle("hidden", !active);
    if (active && state.view === "performance") {
      const values = state.metrics.history.map(s => s.mspt).filter(Number.isFinite).sort((a,b) => a-b);
      const count = values.length;
      el("budgetSummary").textContent = count
        ? `${values.filter(v => v > 50).length} of ${count} samples over 50 ms · 95th percentile ${values[Math.ceil(count * 0.95) - 1].toFixed(1)} ms · Peak ${values[count - 1].toFixed(1)} ms`
        : "Waiting for samples…";
    }
    if (state.view !== "experiments") return;
    const history = el("experimentHistory");
    history.replaceChildren();
    if (!settings?.changes.length) {
      const empty = document.createElement("li");
      empty.className = "meta-subtle";
      empty.textContent = settings ? "No changes yet." : "Settings unavailable. Check the server log.";
      history.append(empty);
    } else for (const change of settings.changes) {
      const row = document.createElement("li");
      const name = experimentNames[change.id] || change.id;
      row.textContent = name + (change.enabled ? " enabled" : " disabled");
      const time = document.createElement("time");
      time.textContent = new Date(change.ts).toLocaleString();
      row.append(time);
      history.append(row);
    }
  }

  async function changeExperiment(id, enabled) {
    if (!state.unlocked || !state.experiments || state.saving) return;
    const session = state.session;
    const feedback = el("experimentFeedback");
    if (state.demoMode) endDemoScenario();
    state.saving = true;
    feedback.textContent = "Saving…";
    feedback.classList.remove("error");
    renderExperiments();
    try {
      if (state.demoMode) {
        const active = new Set(demoExperiments.enabled);
        const affected = id === "all" ? active
          : id === "adaptiveRendering" && !enabled ? [id, "adaptiveRenderingAutomatic"]
          : id === "serverAlerts" && !enabled ? [id, ...alertOptions] : [id];
        for (const key of affected) {
          if (active.has(key) === enabled) continue;
          if (enabled) active.add(key);
          else active.delete(key);
          demoExperiments.changes.unshift({ ts: Date.now(), id: key, enabled });
        }
        demoExperiments.enabled = [...active];
        demoExperiments.changes.splice(20);
      } else {
        const res = await adminFetch("/api/admin/experiments", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, enabled }),
        });
        const data = await res.json();
        if (session !== state.session) return;
        if (!res.ok) throw new Error(data.error || "Could not save settings.");
        if (data.revision >= state.experiments.revision) state.experiments = data;
      }
      feedback.textContent = state.demoMode ? "Demo only · Server unchanged." : "Saved for all admins.";
    } catch (error) {
      if (session !== state.session) return;
      feedback.textContent = error.message;
      feedback.classList.add("error");
    } finally {
      if (session === state.session) {
        state.saving = false;
        renderAll();
      }
    }
  }
  el("budgetToggle").addEventListener("click", () => changeExperiment("tickBudget", !state.experiments.enabled.includes("tickBudget")));
  el("historyToggle").addEventListener("click", () => changeExperiment("extendedHistory", !state.experiments.enabled.includes("extendedHistory")));
  el("incidentToggle").addEventListener("click", () => changeExperiment("incidentCapture", !state.experiments.enabled.includes("incidentCapture")));
  el("chunkActivityToggle").addEventListener("click", () => changeExperiment("chunkActivity", !state.experiments.enabled.includes("chunkActivity")));
  el("adaptiveToggle").addEventListener("click", () => changeExperiment("adaptiveRendering", !state.experiments.enabled.includes("adaptiveRendering")));
  el("adaptiveAutoToggle").addEventListener("click", () => changeExperiment("adaptiveRenderingAutomatic", !state.experiments.enabled.includes("adaptiveRenderingAutomatic")));
  el("sessionTimelineToggle").addEventListener("click", () => changeExperiment("sessionTimeline", !state.experiments.enabled.includes("sessionTimeline")));
  el("disableExperiments").addEventListener("click", () => changeExperiment("all", false));

  function resetSession() {
    portalAdminRequest?.abort();
    portalAdminRequest = null;
    portalAdminSignature = "";
    portalAdminBusy = false;
    portalPairList.replaceChildren();
    portalOverworld.replaceChildren();
    portalNether.replaceChildren();
    portalPairFeedback.textContent = "";
    syncPortalPairSave();
    endDemoScenario();
    clearDiagnostic();
    clearTimeline();
    timelinePlayers = "";
    sessionPlayer.replaceChildren();
    alertTesting = false;
    el("alertTestFeedback").textContent = "";
    clearActivity();
    chunkView.value = "loaded";
    resetIncidents();
    resetHistory();
    resetCommunitySession();
    state.session++;
    state.experiments = null;
    state.metrics = null;
    state.pollInFlight = state.saving = false;
    el("experimentFeedback").textContent = "";
    el("discordFeedback").textContent = "";
    setRenderFeedback("");
    selectView("overview");
  }

  // API Fetching
  async function adminFetch(url, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (state.token) {
      headers["X-Admin-Token"] = state.token;
    }
    return fetch(url, Object.assign({}, options, { headers, cache: "no-store" }));
  }

  async function pollAdmin() {
    if (state.demoMode) {
      const demo = generateDemoData();
      state.experiments = demoExperiments;
      state.receivedAt = Date.now();
      state.metrics = demo.metrics;
      state.players = demo.players;
      showDashboard();
      renderAll();
      return;
    }
    if (!state.token || state.pollInFlight) return;

    const session = state.session;
    const priorSettings = state.experiments;
    state.pollInFlight = true;
    try {
      const [mRes, pRes] = await Promise.all([
        adminFetch("/api/admin/metrics"),
        adminFetch("/api/admin/players"),
      ]);
      if (session !== state.session) return;

      if (mRes.status === 503 || pRes.status === 503) {
        const body = await (mRes.status === 503 ? mRes : pRes).json().catch(() => ({}));
        if (session === state.session) showGate(body.error || "Set adminToken in config/mcwebview.json to enable /admin.");
        return;
      }
      if (mRes.status === 401 || pRes.status === 401) {
        const body = await (mRes.status === 401 ? mRes : pRes).json().catch(() => ({}));
        if (session === state.session) showGate(body.error || "Invalid or missing X-Admin-Token.");
        return;
      }
      if (!mRes.ok || !pRes.ok) {
        setConnState("offline", `HTTP ${!mRes.ok ? mRes.status : pRes.status}`);
        return;
      }

      const metrics = await mRes.json();
      const playersRaw = await pRes.json();
      if (session !== state.session) return;
      state.receivedAt = Date.now();
      if (priorSettings === state.experiments) state.experiments = metrics.experiments;
      state.metrics = metrics;
      state.players = Array.isArray(playersRaw) ? playersRaw : (playersRaw.players || []);
      showDashboard();
      renderAll();
    } catch {
      if (session !== state.session) return;
      if (!state.unlocked) {
        showGate("Cannot reach server. Check connection or try Demo Preview.");
      } else {
        setConnState("offline", "OFFLINE");
      }
    } finally {
      if (session === state.session) state.pollInFlight = false;
    }
  }

  // Rendering
  function renderAll() {
    if (!state.metrics) return;
    updatedEl.textContent = `Updated ${new Date(state.receivedAt).toLocaleTimeString()}`;
    el("demoNotice").classList.toggle("hidden", !state.demoMode);
    el("demoScenario").classList.toggle("hidden", !state.demoMode || !demoScenario);
    if (state.demoMode && demoScenario) {
      el("demoScenarioStatus").textContent = demoScenario.recovered
        ? "TPS recovered and the render budget returned to 4 chunks per tick."
        : "Low TPS triggered an alert. Incident capture is running and the render budget fell to 2 chunks per tick.";
      el("demoRecovery").textContent = demoScenario.recovered ? "Replay slowdown" : "Show recovery";
    }
    el("onlineSummary").textContent = state.players.length;
    el("queueSummary").textContent = state.metrics.render?.enabled === false ? "Disabled" : (state.metrics.render?.queuedChunks || 0).toLocaleString() + " chunks";
    updateFreshness();
    refreshPortalAdmin();
    refreshCommunityAdmin();
    renderExperiments();
    const showHistory = state.view === "performance" && state.experiments?.enabled.includes("extendedHistory");
    el("historyPanel").classList.toggle("hidden", !showHistory);
    el("liveCards").classList.toggle("hidden", state.view !== "overview" && (state.view !== "performance" || showHistory));
    if (showHistory) renderHistory();
    else if (["overview", "performance"].includes(state.view)) renderMetricCards(state.metrics);
    syncDimensionSelects(state.metrics);
    if (state.view === "performance") {
      refreshActivity();
      renderChunkHeatmap();
      if (state.experiments?.enabled.includes("incidentCapture")) refreshIncidents();
    }
    renderTerrainStats(state.metrics.render || {});
    discordStatusBadgeEl.textContent = state.metrics.discordConfigured ? "Configured" : "Not configured";
    testDiscordBtn.disabled = !state.demoMode && !state.metrics.discordConfigured;
    if (state.view === "players") {
      renderPlayersTable(state.players || []);
      if (state.experiments?.enabled.includes("sessionTimeline")) {
        syncSessionPlayers(state.players);
        refreshTimeline();
      }
    }
  }

  function updateFreshness() {
    if (!state.metrics || !state.unlocked) return;
    const sample = state.metrics.current?.ts;
    const lag = Math.max(0, (state.metrics.serverTime || state.receivedAt) - sample);
    const seconds = Math.floor((Date.now() - state.receivedAt + lag) / 1000);
    el("sampleAge").textContent = sample ? `Last sample ${seconds}s ago` : "Waiting for samples";
    el("sampleAge").classList.toggle("stale", seconds > 15);
  }
  setInterval(updateFreshness, 1000);

  const series = [
    ["tps", "TPS", "#4ade80", "", 20],
    ["mspt", "MSPT", "#fbbf24", " ms", 50],
    ["ramUsedMb", "JVM RAM", "#38bdf8", " MB", 0],
    ["onlineCount", "Online players", "#2dd4bf", "", 0],
    ["loadedChunks", "Loaded chunks", "#c084fc", "", 0],
    ["queuedChunks", "Render queue", "#fb923c", " chunks", 0],
  ];
  let minutes = 10;
  let historyRequest = null;
  let refreshAt = 0;

  function resetHistory() {
    historyRequest?.abort();
    historyRequest = null;
    refreshAt = 0;
    minutes = 10;
  }

  for (const button of el("historyRanges").children) {
    button.addEventListener("click", () => {
      resetHistory();
      minutes = Number(button.dataset.minutes);
      renderHistory();
    });
  }

  function demoHistory(now) {
    const rows = [];
    for (let i = minutes - 1; i >= 0; i--) {
      if (i > minutes * 0.57 && i < minutes * 0.61) continue;
      const t = i / minutes;
      const busy = Math.pow(Math.sin(t * 9 + 0.4), 4);
      const load = Math.exp(-Math.pow((t - 0.31) * 21, 2));
      const wave = Math.sin(i * 0.77) + Math.cos(i * 0.19);
      const mspt = 14 + 19 * busy + 42 * load + 2 * wave;
      rows.push({ ts: now - i * 60000, tps: Math.min(20, 1000 / mspt), mspt,
        ramUsedMb: Math.round(1650 + 580 * busy + 560 * ((t * 12) % 1)),
        onlineCount: Math.round(3 + 9 * busy + Math.sin(i * 0.12)),
        loadedChunks: Math.round(390 + 440 * busy + wave * 23),
        queuedChunks: Math.max(0, Math.round(900 * load + 130 * Math.sin(t * 29) - 48)) });
    }
    return rows;
  }

  async function renderHistory() {
    for (const button of el("historyRanges").children) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.minutes) === minutes));
    }
    const now = state.metrics.serverTime || Date.now();
    if (minutes === 10) {
      plotHistory(state.metrics.history.filter(s => s.ts > now - 600000), now);
      return;
    }
    if (historyRequest || Date.now() < refreshAt) return;
    if (state.demoMode) {
      plotHistory(demoHistory(now), now);
      refreshAt = Date.now() + 60000;
      return;
    }
    const request = new AbortController();
    historyRequest = request;
    if (!refreshAt) {
      el("historyCharts").replaceChildren();
      el("historyInfo").textContent = "Loading history…";
      for (const key of ["historyStart", "historyEnd", "historyCursor"]) el(key).textContent = "";
    }
    try {
      const response = await adminFetch("/api/admin/history?range=" + (minutes === 60 ? "1h" : "24h"),
        { signal: request.signal });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (request.signal.aborted) return;
      plotHistory(data.history, data.serverTime);
      refreshAt = Date.now() + 60000;
    } catch {
      if (!request.signal.aborted) {
        el("historyInfo").textContent = "History unavailable · Retrying in 15 seconds";
        refreshAt = Date.now() + 15000;
      }
    } finally {
      if (historyRequest === request) historyRequest = null;
    }
  }

  function plotHistory(rows, end) {
    const span = minutes * 60000;
    const start = end - span;
    const maxGap = minutes === 10 ? 20000 : 90000;
    const time = ts => new Date(ts).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"});
    const charts = el("historyCharts");
    charts.replaceChildren();
    el("historyStart").textContent = (minutes === 1440 ? "Yesterday " : "") + time(start);
    el("historyEnd").textContent = time(end);
    const warning = state.metrics.historyWriteFailed ? "Write failed · " : "";
    el("historyInfo").textContent = warning + (rows.length
      ? rows.length.toLocaleString() + " samples · " + (minutes === 10 ? "Live" : "One per minute") + " · Gaps indicate missing data"
      : "Waiting for the first sample…");
    const displays = [];
    function inspect(fraction) {
      const ts = start + fraction * span;
      const nearest = rows.reduce((best, row) => !best || Math.abs(row.ts - ts) < Math.abs(best.ts - ts) ? row : best, null);
      const row = nearest && Math.abs(nearest.ts - ts) <= maxGap ? nearest : null;
      el("historyCursor").textContent = fraction === 1 ? "Hover a chart to inspect all six metrics" : time(ts) + (row ? "" : " · No sample");
      displays.forEach(update => update(row, fraction));
    }
    for (const [key, title, color, unit, floor] of series) {
      const format = value => value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + unit;
      const values = rows.map(s => s[key]);
      const high = Math.max(1, floor, ...values);
      const low = key === "tps" && values.length ? Math.max(0, Math.floor(Math.min(...values)) - 1) : 0;
      const card = document.createElement("article");
      card.className = "metric-card";
      card.style.setProperty("--series", color);
      const segments = [];
      rows.forEach((s, i) => {
        if (!i || s.gap || s.ts - rows[i - 1].ts > maxGap) segments.push([]);
        const x = 360 * (s.ts - start) / span;
        const y = 86 - 80 * (s[key] - low) / (high - low);
        segments[segments.length - 1].push(x.toFixed(2) + "," + y.toFixed(2));
      });
      const paths = segments.map(points => {
        const line = "M" + points.join(" L");
        const first = points[0].split(",")[0];
        const last = points[points.length - 1].split(",")[0];
        return `<path fill="${color}" opacity=".10" d="${line} L${last},92 L${first},92 Z"/>
          <path d="${line} l0.01,0" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
      }).join("");
      card.innerHTML = `<div class="metric-card-head"><span class="metric-card-title">${title}</span><strong class="metric-card-val"></strong></div>
        <div class="metric-card-sub">${values.length ? "Min " + format(Math.min(...values)) + " · Max " + format(Math.max(...values)) : "No data"}</div>
        <svg viewBox="0 0 360 92" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 6H360 M0 46H360 M0 86H360" stroke="#ffffff14"/>${paths}
          <line y1="0" y2="92" stroke="#ffffff88"/></svg>`;
      const svg = card.querySelector("svg");
      const cursor = card.querySelector("line");
      const value = card.querySelector("strong");
      displays.push((row, fraction) => {
        value.textContent = row ? format(row[key]) : "—";
        cursor.setAttribute("x1", fraction * 360);
        cursor.setAttribute("x2", fraction * 360);
        cursor.style.display = fraction === 1 ? "none" : "";
      });
      svg.onpointermove = event => {
        const box = svg.getBoundingClientRect();
        inspect((event.clientX - box.left) / box.width);
      };
      svg.onpointerleave = () => inspect(1);
      charts.append(card);
    }
    inspect(1);
  }

  function renderMetricCards(metrics) {
    const history = Array.isArray(metrics.history) ? metrics.history : [];
    const cur = metrics.current || history[history.length - 1] || {
      tps: 20, mspt: 0, ramUsedMb: 0, ramMaxMb: 1, onlineCount: 0, loadedChunks: 0,
    };

    const tps = Number(cur.tps ?? 20);
    const mspt = Number(cur.mspt ?? 0);
    const ramUsed = Number(cur.ramUsedMb ?? 0);
    const ramMax = Math.max(1, Number(cur.ramMaxMb ?? 1));
    const ramPct = Math.round((ramUsed / ramMax) * 100);
    const chunks = Number(cur.loadedChunks ?? 0);

    metricTpsValEl.textContent = tps.toFixed(1);
    metricTpsValEl.style.color = tps < 15 ? "#f87171" : tps < 18 ? "#fbbf24" : "#4ade80";
    metricTpsSubEl.textContent = `${history.length} samples · target 20.0`;

    metricMsptValEl.textContent = `${mspt.toFixed(1)} ms`;
    metricMsptValEl.style.color = mspt > 50 ? "#f87171" : mspt > 35 ? "#fbbf24" : "";
    metricMsptSubEl.textContent = "50.0 ms tick budget";

    metricRamValEl.textContent = `${ramUsed.toLocaleString()} MB`;
    metricRamSubEl.textContent = `${ramPct}% of ${ramMax.toLocaleString()} MB max`;

    metricChunksValEl.textContent = chunks.toLocaleString();
    metricChunksSubEl.textContent = `${cur.onlineCount ?? state.players.length} online`;

    drawSparkline(sparkTpsCanvas, history.map((s) => Number(s.tps ?? 20)), 0, 20.5, "#22c55e");
    drawSparkline(sparkMsptCanvas, history.map((s) => Number(s.mspt ?? 0)), 0, Math.max(50, ...history.map((s) => Number(s.mspt ?? 0))), "#f59e0b");
    drawSparkline(sparkRamCanvas, history.map((s) => Number(s.ramUsedMb ?? 0)), 0, ramMax, "#38bdf8");
    drawSparkline(sparkChunksCanvas, history.map((s) => Number(s.loadedChunks ?? 0)), 0, null, "#a855f7");
  }

  function drawSparkline(canvas, values, minY, maxY, color) {
    const c = canvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.floor(rect.width || 260));
    const h = Math.max(40, Math.floor(rect.height || 54));
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    c.save();
    c.scale(dpr, dpr);
    c.clearRect(0, 0, w, h);

    if (!values || values.length === 0) {
      c.restore();
      return;
    }

    const lo = minY !== null && minY !== undefined ? minY : Math.min(...values);
    let hi = maxY !== null && maxY !== undefined ? maxY : Math.max(...values);
    if (hi <= lo) hi = lo + 1;

    const padY = 4;
    const plotH = h - padY * 2;
    const stepX = values.length > 1 ? w / (values.length - 1) : 0;

    c.beginPath();
    values.forEach((v, idx) => {
      const x = values.length > 1 ? idx * stepX : w / 2;
      const norm = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
      const y = padY + plotH * (1 - norm);
      if (idx === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    });

    c.strokeStyle = color;
    c.lineWidth = 2;
    c.lineJoin = "round";
    c.stroke();

    if (values.length > 1) {
      c.lineTo(w, h);
      c.lineTo(0, h);
      c.closePath();
      const grad = c.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, color + "44");
      grad.addColorStop(1, color + "05");
      c.fillStyle = grad;
      c.fill();
    }

    c.restore();
  }

  function syncDimensionSelects(metrics) {
    const dimKeys = Object.keys(metrics.loadedChunks || {});
    if (dimKeys.length === 0) {
      dimKeys.push("minecraft:overworld", "minecraft:the_nether", "minecraft:the_end");
    }
    if (!dimKeys.includes(state.selectedChunkDim)) {
      state.selectedChunkDim = dimKeys[0];
      clearActivity();
    }

    const rebuildSelect = (sel, currentVal) => {
      const existing = Array.from(sel.options).map((o) => o.value);
      if (existing.length === dimKeys.length && existing.every((v, i) => v === dimKeys[i])) {
        return;
      }
      sel.innerHTML = "";
      for (const d of dimKeys) {
        const opt = document.createElement("option");
        opt.value = d;
        opt.textContent = formatDimName(d);
        if (d === currentVal) opt.selected = true;
        sel.appendChild(opt);
      }
    };

    rebuildSelect(chunkDimSelectEl, state.selectedChunkDim);
    rebuildSelect(renderDimSelectEl, renderDimSelectEl.value || state.selectedChunkDim);
  }

  function renderChunkHeatmap() {
    const chunks = state.metrics?.loadedChunks?.[state.selectedChunkDim] || [];
    const activity = chunkView.value === "activity" ? activityData : null;
    chunkDimCountEl.textContent = `${chunks.length.toLocaleString()} loaded`;

    const c = chunkCanvas.getContext("2d");
    const dpr = window.devicePixelRatio || 1;
    const rect = chunkCanvas.getBoundingClientRect();
    const w = Math.max(100, Math.floor(rect.width || 500));
    const h = Math.max(100, Math.floor(rect.height || 270));
    if (chunkCanvas.width !== Math.floor(w * dpr) || chunkCanvas.height !== Math.floor(h * dpr)) {
      chunkCanvas.width = Math.floor(w * dpr);
      chunkCanvas.height = Math.floor(h * dpr);
    }

    c.save();
    c.scale(dpr, dpr);
    c.clearRect(0, 0, w, h);

    if (chunks.length === 0 && !activity?.cells.length) {
      state.chunkBounds = null;
      c.fillStyle = "#94a3b8";
      c.font = '12.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText("No loaded chunks tracked in this dimension", w / 2, h / 2);
      c.restore();
      if (activity) {
        activityKey = null;
        activityGroups.clear();
        renderActivitySummary();
      }
      return;
    }

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const pair of chunks) {
      const cx = pair[0];
      const cz = pair[1];
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cz < minZ) minZ = cz;
      if (cz > maxZ) maxZ = cz;
    }
    for (const point of activity?.cells || []) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z);
      maxZ = Math.max(maxZ, point.z);
    }

    const pad = 2;
    minX -= pad;
    maxX += pad;
    minZ -= pad;
    maxZ += pad;
    const spanX = Math.max(1, maxX - minX + 1);
    const spanZ = Math.max(1, maxZ - minZ + 1);
    const fit = Math.min((w - 20) / spanX, (h - 20) / spanZ);
    const cell = activity ? fit : Math.max(2, fit);
    const offsetX = (w - spanX * cell) / 2;
    const offsetY = (h - spanZ * cell) / 2;
    state.chunkBounds = { minX, minZ, cell, offsetX, offsetY };

    // Origin crosshairs (chunk 0, 0)
    const ox = offsetX + (0 - minX + 0.5) * cell;
    const oy = offsetY + (0 - minZ + 0.5) * cell;
    c.strokeStyle = "rgba(255, 255, 255, 0.12)";
    c.lineWidth = 1;
    if (ox >= 0 && ox <= w) {
      c.beginPath();
      c.moveTo(ox, 0);
      c.lineTo(ox, h);
      c.stroke();
    }
    if (oy >= 0 && oy <= h) {
      c.beginPath();
      c.moveTo(0, oy);
      c.lineTo(w, oy);
      c.stroke();
    }

    const accent = state.selectedChunkDim === "minecraft:the_nether"
      ? "#f97316"
      : state.selectedChunkDim === "minecraft:the_end"
        ? "#a855f7"
        : "#22c55e";

    const gap = cell >= 5 ? 1 : 0;
    c.fillStyle = activity ? "#223244" : accent;
    for (const pair of chunks) {
      const px = offsetX + (pair[0] - minX) * cell;
      const py = offsetY + (pair[1] - minZ) * cell;
      const width = activity ? Math.max(0.65, cell - gap) : Math.max(1.5, cell - gap);
      c.fillRect(px, py, width, width);
    }
    if (activity) drawActivity(c, state.chunkBounds);

    if (state.hoveredChunk) {
      const hx = offsetX + (state.hoveredChunk.cx - minX) * cell;
      const hy = offsetY + (state.hoveredChunk.cz - minZ) * cell;
      c.strokeStyle = "#ffffff";
      c.lineWidth = 1.5;
      c.strokeRect(hx - 0.5, hy - 0.5, Math.max(2, cell), Math.max(2, cell));
    }

    c.restore();
  }

  function renderTerrainStats(render) {
    const enabled = render.enabled !== false;
    const queued = Number(render.queuedChunks ?? 0);
    const renderTotal = Number(render.renderTotal ?? 0);
    const renderDone = Math.min(renderTotal, Math.max(0, Number(render.renderDone ?? 0)));
    const paused = state.demoMode ? state.demoPaused : render.paused;
    let adaptive = render.adaptive;
    if (state.demoMode && state.experiments.enabled.includes("adaptiveRendering")) {
      const automatic = state.experiments.enabled.includes("adaptiveRenderingAutomatic");
      const suggested = demoScenario?.recovered ? 4 : 2;
      adaptive = { mode: automatic ? "AUTOMATIC" : "OBSERVE", normalLimit: 4, suggestedLimit: suggested,
        effectiveLimit: automatic ? suggested : 4, reason: demoScenario?.recovered ? "Normal budget restored" : "Simulated sustained server load" };
    }
    renderEnabledBadgeEl.textContent = !enabled ? "Disabled" : paused ? "Paused" : "Enabled";
    el("manualRenderPause").classList.toggle("hidden", !paused);
    const visible = enabled && adaptive && adaptive.mode !== "OFF";
    el("adaptiveStatus").classList.toggle("hidden", !visible);
    if (visible) {
      el("adaptiveMode").textContent = adaptive.mode === "OBSERVE" ? "Observe only" : "Automatic throttling";
      el("adaptiveReason").textContent = paused ? "Operator pause takes priority" : adaptive.reason;
      el("adaptiveLimit").textContent = `${paused ? 0 : adaptive.effectiveLimit} chunks per tick`;
      el("adaptiveSuggested").textContent = `Suggested ${adaptive.suggestedLimit} · Normal ${adaptive.normalLimit}`;
    }
    statRegionsEl.textContent = Number(render.regions ?? 0).toLocaleString();
    if (queued > 0 && renderTotal > 0) {
      const pct = Math.min(100, Math.round((renderDone / renderTotal) * 100));
      statQueuedEl.textContent = `${queued.toLocaleString()} (${pct}%)`;
      statQueuedEl.title = `${renderDone.toLocaleString()} / ${renderTotal.toLocaleString()} chunks rendered`;
    } else {
      statQueuedEl.textContent = queued.toLocaleString();
      statQueuedEl.title = "";
    }
    statRenderedEl.textContent = Number(render.renderedTotal ?? 0).toLocaleString();
  }

  function renderPlayersTable(players) {
    adminPlayerCountEl.textContent = `${players.length} online`;
    if (players.length === 0) {
      if (state.lastPlayersSig === "empty") return;
      state.lastPlayersSig = "empty";
      adminPlayersBodyEl.innerHTML = '<tr><td colspan="8" class="meta-subtle">No players online.</td></tr>';
      return;
    }

    const sig = players.map((p) => {
      const hands = [p.mainHand, p.offHand].filter(Boolean).join(",");
      const armor = Array.isArray(p.armor) ? p.armor.filter(Boolean).join(",") : "";
      const avatarSrc = getAdminAvatarSrc(p);
      return `${p.uuid || ""}|${p.name || ""}|${avatarSrc}|${p.dimension || ""}|${Math.round(p.x ?? 0)},${Math.round(p.y ?? 0)},${Math.round(p.z ?? 0)}|${Number(p.health ?? 0).toFixed(1)}/${Number(p.maxHealth ?? 20).toFixed(0)}|${p.food ?? 0}|${p.xpLevel ?? 0}|${p.gamemode || ""}|${p.ping ?? 0}|${hands}|${armor}`;
    }).join(";");
    if (sig === state.lastPlayersSig) return;
    state.lastPlayersSig = sig;

    adminPlayersBodyEl.innerHTML = players.map((p, idx) => {
      const hands = [p.mainHand, p.offHand].filter(Boolean);
      const armorList = Array.isArray(p.armor) ? p.armor.filter(Boolean) : [];
      const handsHtml = hands.length
        ? hands.map((item) => `<span class="gear-pill">${escapeHtml(item)}</span>`).join("")
        : '<span class="meta-subtle">—</span>';
      const armorHtml = armorList.length
        ? armorList.map((item) => `<span class="gear-pill">${escapeHtml(item)}</span>`).join("")
        : '<span class="meta-subtle">None</span>';
      const avatarUrl = buildAdminAvatarUrl(p);
      const avatarSrc = getAdminAvatarSrc(p);

      return `
        <tr>
          <td>
            <div class="admin-player-cell">
              <img class="admin-player-avatar" data-player-idx="${idx}" data-avatar-url="${escapeHtml(avatarUrl)}" src="${avatarSrc}" alt="" width="24" height="24">
              <strong>${escapeHtml(p.name || "Unknown")}</strong>
            </div>
          </td>
          <td class="mono-cell">${escapeHtml(formatDimName(p.dimension))} · ${Math.round(p.x ?? 0)}, ${Math.round(p.y ?? 0)}, ${Math.round(p.z ?? 0)}</td>
          <td class="mono-cell">${Number(p.health ?? 0).toFixed(1)}/${Number(p.maxHealth ?? 20).toFixed(0)} · ${p.food ?? 0}/20</td>
          <td class="mono-cell">Lv ${p.xpLevel ?? 0}</td>
          <td><span class="gamemode-badge">${escapeHtml(p.gamemode || "survival")}</span></td>
          <td class="mono-cell">${p.ping ?? 0} ms</td>
          <td><div class="gear-list">${handsHtml}</div></td>
          <td><div class="gear-list">${armorHtml}</div></td>
        </tr>
      `;
    }).join("");

    adminPlayersBodyEl.querySelectorAll(".admin-player-avatar").forEach((imgEl) => {
      const idx = Number(imgEl.getAttribute("data-player-idx"));
      const failedUrl = imgEl.getAttribute("data-avatar-url");
      const fallback = makeFallbackAvatar(players[idx]?.name || "?");
      imgEl.onerror = () => {
        imgEl.onerror = null;
        if (failedUrl) state.failedAvatars.add(failedUrl);
        imgEl.src = fallback;
      };
    });
  }

  // Events
  tokenInputEl.addEventListener("input", () => {
    tokenInputEl.removeAttribute("aria-invalid");
  });

  gateFormEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    const tok = tokenInputEl.value.trim();
    if (!tok) {
      gateErrorEl.textContent = "Please enter your adminToken.";
      gateErrorEl.classList.remove("hidden");
      tokenInputEl.setAttribute("aria-invalid", "true");
      tokenInputEl.focus();
      return;
    }
    state.demoMode = false;
    state.token = tok;
    saveToken(tok);
    unlockBtn.disabled = true;
    unlockBtn.textContent = "Verifying…";
    await pollAdmin();
    unlockBtn.disabled = false;
    unlockBtn.textContent = "Unlock Ops Panel";
  });

  function toggleDemo(force) {
    resetSession();
    state.demoMode = typeof force === "boolean" ? force : !state.demoMode;
    state.failedAvatars.clear();
    state.lastPlayersSig = "";
    if (state.demoMode) {
      pollAdmin();
    } else if (state.token) {
      showGate("");
      pollAdmin();
    } else {
      showGate("");
    }
  }

  demoBtn.addEventListener("click", () => toggleDemo());
  gateDemoBtn.addEventListener("click", () => toggleDemo(true));

  logoutBtn.addEventListener("click", () => {
    resetSession();
    state.token = "";
    state.failedAvatars.clear();
    state.lastPlayersSig = "";
    saveToken("");
    tokenInputEl.value = "";
    showGate("");
  });

  chunkDimSelectEl.addEventListener("change", () => {
    state.selectedChunkDim = chunkDimSelectEl.value;
    clearActivity();
    refreshActivity();
    state.hoveredChunk = null;
    chunkHoverInfoEl.textContent = "Hover a chunk to inspect coordinates";
    renderChunkHeatmap();
  });

  function chunkUnderPointer(e) {
    if (!state.chunkBounds) return null;
    const rect = chunkCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const { minX, minZ, cell, offsetX, offsetY } = state.chunkBounds;
    const cx = Math.floor((sx - offsetX) / cell + minX);
    const cz = Math.floor((sy - offsetY) / cell + minZ);
    return { cx, cz };
  }

  chunkCanvas.addEventListener("click", e => {
    const point = chunkUnderPointer(e);
    if (!point || !activityData || chunkView.value !== "activity") return;
    const key = `${Math.floor(point.cx / activitySize) * activitySize},${Math.floor(point.cz / activitySize) * activitySize}`;
    activitySelection = activityGroups.has(key) ? key : null;
    renderActivitySummary();
    renderChunkHeatmap();
  });

  chunkCanvas.addEventListener("pointermove", (e) => {
    const point = chunkUnderPointer(e);
    if (!point) return;
    const { cx, cz } = point;
    if (state.hoveredChunk?.cx === cx && state.hoveredChunk?.cz === cz) return;
    state.hoveredChunk = point;
    chunkHoverInfoEl.textContent = `Chunk ${cx}, ${cz} · Block ${cx * 16}, ${cz * 16}`;
    renderChunkHeatmap();
  });

  chunkCanvas.addEventListener("pointerleave", () => {
    state.hoveredChunk = null;
    chunkHoverInfoEl.textContent = "Hover a chunk to inspect coordinates";
    renderChunkHeatmap();
  });

  renderFormEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    const dimension = renderDimSelectEl.value || "minecraft:overworld";
    const x = Math.round(Number(renderXInputEl.value) || 0);
    const z = Math.round(Number(renderZInputEl.value) || 0);
    const radiusChunks = Math.max(1, Math.min(128, Math.round(Number(renderRadiusInputEl.value) || 16)));
    renderRadiusInputEl.value = String(radiusChunks);

    if (state.demoMode) {
      state.demoPaused = false;
      state.demoQueued += Math.min(2048, (radiusChunks * 2 + 1) * (radiusChunks * 2 + 1));
      setRenderFeedback(`Demo: queued radius ${radiusChunks} chunks around (${x}, ${z}) in ${formatDimName(dimension)}.`, false);
      pollAdmin();
      return;
    }

    startRenderBtn.disabled = true;
    try {
      const res = await adminFetch("/api/admin/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", dimension, x, z, radiusChunks }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRenderFeedback(body.error || `Render request failed (HTTP ${res.status}).`, true);
        return;
      }
      setRenderFeedback(`Queued render around (${x}, ${z}), radius ${radiusChunks} chunks.`, false);
      pollAdmin();
    } catch {
      setRenderFeedback("Network error while starting render.", true);
    } finally {
      startRenderBtn.disabled = false;
    }
  });

  renderWorldBtn.addEventListener("click", async () => {
    const dimension = renderDimSelectEl.value || "minecraft:overworld";

    if (state.demoMode) {
      const demoCount = 4096;
      state.demoPaused = false;
      state.demoQueued += demoCount;
      setRenderFeedback(`Demo: discovered and queued ${demoCount.toLocaleString()} explored chunks in ${formatDimName(dimension)}.`, false);
      pollAdmin();
      return;
    }

    renderWorldBtn.disabled = true;
    try {
      const res = await adminFetch("/api/admin/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "world", dimension }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRenderFeedback(body.error || `World scan failed (HTTP ${res.status}).`, true);
        return;
      }
      const queued = Number(body.queued ?? 0);
      setRenderFeedback(`Discovered and queued ${queued.toLocaleString()} explored chunks in ${formatDimName(dimension)}.`, false);
      pollAdmin();
    } catch {
      setRenderFeedback("Network error while scanning world regions.", true);
    } finally {
      renderWorldBtn.disabled = false;
    }
  });

  stopRenderBtn.addEventListener("click", async () => {
    if (state.demoMode) {
      state.demoQueued = 0;
      state.demoPaused = true;
      setRenderFeedback("Demo: rendering paused and the queue cleared.", false);
      pollAdmin();
      return;
    }

    stopRenderBtn.disabled = true;
    try {
      const res = await adminFetch("/api/admin/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop" }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRenderFeedback(body.error || `Stop failed (HTTP ${res.status}).`, true);
        return;
      }
      setRenderFeedback("Rendering paused and the queue cleared. Start a render to resume.", false);
      pollAdmin();
    } catch {
      setRenderFeedback("Network error while stopping queue.", true);
    } finally {
      stopRenderBtn.disabled = false;
    }
  });

  function clearResetConfirm() {
    if (state.resetConfirmTimer) {
      clearTimeout(state.resetConfirmTimer);
      state.resetConfirmTimer = null;
    }
    state.resetConfirming = false;
    if (resetRenderBtn) {
      resetRenderBtn.textContent = "Reset Tiles";
    }
  }

  if (resetRenderBtn) {
    resetRenderBtn.addEventListener("click", async () => {
      if (!state.resetConfirming) {
        state.resetConfirming = true;
        resetRenderBtn.textContent = "Confirm Reset?";
        state.resetConfirmTimer = setTimeout(clearResetConfirm, 3000);
        return;
      }
      clearResetConfirm();
      const dimension = renderDimSelectEl.value || "minecraft:overworld";

      if (state.demoMode) {
        state.demoPaused = false;
        state.demoQueued = 2048;
        setRenderFeedback(`Demo: cleared cached tiles and queued fresh world scan in ${formatDimName(dimension)}.`, false);
        pollAdmin();
        return;
      }

      resetRenderBtn.disabled = true;
      try {
        const res = await adminFetch("/api/admin/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "reset", dimension }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          setRenderFeedback(body.error || `Tile reset failed (HTTP ${res.status}).`, true);
          return;
        }
        const deleted = Number(body.deletedFiles ?? 0);
        setRenderFeedback(`Cleared ${deleted.toLocaleString()} cached files in ${formatDimName(dimension)} and queued fresh world scan.`, false);
        pollAdmin();
      } catch {
        setRenderFeedback("Network error while resetting tiles.", true);
      } finally {
        resetRenderBtn.disabled = false;
      }
    });
  }

  function setDiscordFeedback(message, error) {
    el("discordFeedback").textContent = message;
    el("discordFeedback").classList.toggle("error", error);
  }

  testDiscordBtn.addEventListener("click", async () => {
    if (state.demoMode) {
      setDiscordFeedback("Demo test simulated. No message sent.", false);
      return;
    }
    testDiscordBtn.disabled = true;
    try {
      const res = await adminFetch("/api/admin/discord/test", { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDiscordFeedback(body.error || `Discord test failed (HTTP ${res.status}).`, true);
        return;
      }
      setDiscordFeedback("Queued test embed to Discord webhook.", false);
    } catch {
      setDiscordFeedback("Network error while sending Discord test.", true);
    } finally {
      testDiscordBtn.disabled = !state.demoMode && !state.metrics?.discordConfigured;
    }
  });

  window.addEventListener("resize", () => {
    if (state.unlocked && state.metrics) {
      renderMetricCards(state.metrics);
      renderChunkHeatmap();
    }
  });

  // Boot
  if (state.demoMode) {
    pollAdmin();
  } else if (state.token) {
    tokenInputEl.value = state.token;
    pollAdmin();
  } else {
    showGate("");
  }
  state.pollTimer = setInterval(() => {
    if (!document.hidden && (state.demoMode || state.unlocked)) {
      pollAdmin();
    }
  }, POLL_MS);
})();
