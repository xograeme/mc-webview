(() => {
  "use strict";

  const AtlasDomain = globalThis.McWebViewAtlasDomain;
  const {
    COMMUNITY_EVENT_ROUTE_MIN,
    COMMUNITY_EVENT_ROUTE_MAX,
  } = AtlasDomain;

  const WebCore = globalThis.McWebViewCore;
  const {
    escapeHtml,
    makeFallbackAvatar,
    formatDimensionLabel: formatDimName,
    formatCommunityTime,
    formatEventTime,
  } = WebCore;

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

  function buildAdminAvatarUrl(player) {
    return WebCore.buildAvatarUrl({
      uuid: player?.uuid,
      name: player?.name,
      rev: player?.avatarRev,
      demo: state.demoMode,
    });
  }

  function getAdminAvatarSrc(player) {
    const name = player?.name || "Unknown";
    const url = buildAdminAvatarUrl(player);
    if (!url || state.failedAvatars.has(url)) return makeFallbackAvatar(name);
    return url;
  }

  function setConnState(mode, label) {
    connPillEl.className = "conn-pill " + mode;
    connLabelEl.textContent = label;
    demoBtn.classList.toggle("active", state.demoMode);
    demoBtn.setAttribute("aria-pressed", String(state.demoMode));
    logoutBtn.classList.toggle("hidden", state.demoMode || !state.unlocked);
  }

  function showGate(errorMsg) {
    resetServerChecks();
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
  const holidayModeToggle = el("holidayModeToggle");
  const holidayModeFeedback = el("holidayModeFeedback");
  const communityStatus = el("communityStatus");
  const communityFeedback = el("communityFeedback");
  const communityStorageBadge = el("communityStorageBadge");
  const communityStorageSummary = el("communityStorageSummary");
  const communityStorageDemo = el("communityStorageDemo");
  const communityStorageDemoScenario = el("communityStorageDemoScenario");
  const communityStorageEventSlots = el("communityStorageEventSlots");
  const communityStorageOrphaned = el("communityStorageOrphaned");
  const communityStorageCommunityState = el("communityStorageCommunityState");
  const communityStorageCommunityMeter = el("communityStorageCommunityMeter");
  const communityStorageCommunityBar = el("communityStorageCommunityBar");
  const communityStorageCommunityUsage = el("communityStorageCommunityUsage");
  const communityStorageCommunityWrite = el("communityStorageCommunityWrite");
  const communityStorageProgressState = el("communityStorageProgressState");
  const communityStorageProgressMeter = el("communityStorageProgressMeter");
  const communityStorageProgressBar = el("communityStorageProgressBar");
  const communityStorageProgressUsage = el("communityStorageProgressUsage");
  const communityStorageProgressWrite = el("communityStorageProgressWrite");
  const communityStorageGuidance = el("communityStorageGuidance");
  const communityClearStatus = el("communityClearStatus");
  const communityClearSummary = el("communityClearSummary");
  const communityClearAnnouncementsCount = el("communityClearAnnouncementsCount");
  const communityClearAnnouncementsList = el("communityClearAnnouncementsList");
  const communityClearProgressCount = el("communityClearProgressCount");
  const communityClearProgressList = el("communityClearProgressList");
  const communityClearReclaim = el("communityClearReclaim");
  const communityClearConfirm = el("communityClearConfirm");
  const communityClearFeedback = el("communityClearFeedback");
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
  const communityNotifyAnnouncements = el("communityNotifyAnnouncements");
  const communityNotifyReminders = el("communityNotifyReminders");
  const communityNotifyCancellations = el("communityNotifyCancellations");
  const communityNotifyStatus = el("communityNotifyStatus");
  const communityNotifyPreview = el("communityNotifyPreview");
  const communityNotifyTest = el("communityNotifyTest");
  const communityNotifyFeedback = el("communityNotifyFeedback");
  const communityDeliverySection = el("communityDeliverySection");
  const communityDeliveryQueue = el("communityDeliveryQueue");
  const communityDeliveryCounts = el("communityDeliveryCounts");
  const communityDeliveryList = el("communityDeliveryList");
  const eventForm = el("eventForm");
  const eventFormHeading = el("eventFormHeading");
  const eventDuplicateBanner = el("eventDuplicateBanner");
  const eventRouteImportSection = el("eventRouteImportSection");
  const eventRouteImportUrl = el("eventRouteImportUrl");
  const eventRouteImportBtn = el("eventRouteImportBtn");
  const eventRouteImportFeedback = el("eventRouteImportFeedback");
  const eventRouteImportPreview = el("eventRouteImportPreview");
  const eventRouteImportSummary = el("eventRouteImportSummary");
  const eventRouteImportList = el("eventRouteImportList");
  const eventRouteImportApplyBtn = el("eventRouteImportApplyBtn");
  const eventRouteImportClearBtn = el("eventRouteImportClearBtn");
  const eventTitle = el("eventTitle");
  const eventDescription = el("eventDescription");
  const eventStartsAt = el("eventStartsAt");
  const eventEndsAt = el("eventEndsAt");
  const eventTargetType = el("eventTargetType");
  const eventAreaFields = el("eventAreaFields");
  const eventAreaPinId = el("eventAreaPinId");
  const eventRouteFields = el("eventRouteFields");
  const eventRoutePlace = el("eventRoutePlace");
  const eventRouteAddBtn = el("eventRouteAddBtn");
  const eventRouteStops = el("eventRouteStops");
  const eventFormFeedback = el("eventFormFeedback");
  const eventSaveBtn = el("eventSaveBtn");
  const eventCancelEditBtn = el("eventCancelEditBtn");
  const eventCount = el("eventCount");
  const eventListFeedback = el("eventListFeedback");
  const eventList = el("eventList");
  const eventHuntMode = el("eventHuntMode");
  const eventSequentialClues = el("eventSequentialClues");
  const eventSequentialRow = el("eventSequentialRow");

  const recentPlayersCard = el("recentPlayersCard");
  const recentPlayersCount = el("recentPlayersCount");
  const recentPlayersFeedback = el("recentPlayersFeedback");
  const recentPlayersList = el("recentPlayersList");
  const accessControlCard = el("accessControlCard");
  const whitelistEnabledToggle = el("whitelistEnabledToggle");
  const accessFeedback = el("accessFeedback");
  const whitelistCount = el("whitelistCount");
  const whitelistAddForm = el("whitelistAddForm");
  const whitelistAddInput = el("whitelistAddInput");
  const whitelistAddBtn = el("whitelistAddBtn");
  const whitelistList = el("whitelistList");
  const blacklistCount = el("blacklistCount");
  const blacklistAddForm = el("blacklistAddForm");
  const blacklistAddInput = el("blacklistAddInput");
  const blacklistReasonInput = el("blacklistReasonInput");
  const blacklistAddBtn = el("blacklistAddBtn");
  const blacklistList = el("blacklistList");

  const COMMUNITY_TITLE_MAX = 80;
  const COMMUNITY_BODY_MAX = 2000;
  const COMMUNITY_MAX_ANNOUNCEMENTS = 50;
  const COMMUNITY_MAX_FEATURED = 8;
  const COMMUNITY_REFRESH_MS = 5000;
  const COMMUNITY_EVENT_TITLE_MAX = 80;
  const COMMUNITY_EVENT_DESCRIPTION_MAX = 1000;
  const COMMUNITY_EVENT_MAX = 50;
  const COMMUNITY_EVENT_CLUE_MAX = 300;
  const DEMO_NOTIFY_PREVIEW = "Sample event: Lantern Walk starts in 15 minutes at Spawn Plaza.\nThis is a fictitious demo event. No Discord message is sent.";
  const ACCESS_NAME_MAX = 32;
  const ACCESS_REASON_MAX = 200;
  const ACCESS_DEFAULT_BLOCK_REASON = "Blocked via MC WebView Admin";
  const ACCESS_REFRESH_MS = 5000;
  const BLOCK_SUCCESS_SETTLE_MS = 900;
  const COMMUNITY_MAX_EXPIRY_MILLIS = 253402300799999;
  const COMMUNITY_NOTIFICATION_PREVIEW_FALLBACK = "Announcement: Community Build Night starts at Spawn Plaza. (Fictitious sample event.)";
  const COMMUNITY_STATUS_LABELS = {
    draft: "Draft",
    scheduled: "Scheduled",
    live: "Live now",
    ended: "Ended",
    cancelled: "Cancelled",
  };
  const COMMUNITY_STATUS_COLORS = {
    draft: "var(--ink, #cbd5e1)",
    scheduled: "var(--info, #93c5fd)",
    live: "var(--positive, #4ade80)",
    ended: "var(--ink, #94a3b8)",
    cancelled: "var(--negative, #fca5a5)",
  };
  const STORAGE_STATES = new Set(["missing", "ready", "unreadable", "oversized", "write_failed", "unavailable"]);
  const STORAGE_STATE_LABELS = {
    missing: "Not created",
    ready: "Ready",
    unreadable: "Unreadable",
    oversized: "Over limit",
    write_failed: "Save failed",
    unavailable: "Unavailable",
  };
  const STORAGE_LIMIT_DEFAULTS = { community: 1048576, progress: 2097152 };
  const DELIVERY_STATUSES = ["queued", "accepted", "rejected", "suppressed", "unknown"];
  const DELIVERY_STATUS_SET = new Set(DELIVERY_STATUSES);
  const DELIVERY_STATUS_LABELS = {
    queued: "Queued",
    accepted: "Accepted",
    rejected: "Rejected",
    suppressed: "Suppressed",
    unknown: "Unknown (unconfirmed)",
  };
  const DELIVERY_COUNT_LABELS = {
    queued: "Queued",
    accepted: "Accepted",
    rejected: "Rejected",
    suppressed: "Suppressed",
    unknown: "Unknown",
  };
  const DELIVERY_KIND_LABELS = {
    publish: "Announcement",
    reschedule: "Reschedule",
    cancel: "Cancellation",
    remind: "Reminder",
    test: "Test",
  };
  const DELIVERY_RECENT_MAX = 24;
  const DELIVERY_QUEUE_CAPACITY_DEFAULT = 64;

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
  let communityClearAnnouncementSelection = new Set();
  let communityClearProgressSelection = new Set();
  let communityClearConfirmArmed = false;
  let communityClearConfirmTimer = null;
  let communityClearListSignature = "";
  let demoCommunity = null;
  let demoStorageScenario = "healthy";
  let demoTourProgress = null;
  let eventEditingKey = null;
  let eventEditingId = null;
  let eventDuplicatingFromId = null;
  let eventDuplicatingFromTitle = "";
  let eventRouteStopIds = [];
  let eventRouteClues = [];
  let pendingImportedRoute = null;
  let eventStagePreview = new Map();
  let eventListSignature = "";
  let eventDeleteConfirmKey = null;
  let eventDeleteConfirmTimer = null;
  let eventProgressOpen = new Set();
  let eventProgressCache = new Map();
  let eventProgressRequests = new Map();
  let eventProgressRevision = 0;

  function setCommunityFeedback(element, message, isError) {
    if (!element) return;
    element.textContent = message || "";
    element.classList.toggle("error", Boolean(isError));
  }

  function clearCommunityLoadError() {
    communityStatus.classList.remove("ops-feedback", "error");
  }

  function normalizeEventDestination(raw) {
    if (!raw || typeof raw !== "object") return null;
    const toText = value => typeof value === "string" ? value : String(value ?? "");
    const toNumber = value => {
      const number = Number(value);
      return Number.isFinite(number) ? number : 0;
    };
    const parseStops = value => Array.isArray(value) ? value
      .filter(stop => stop && typeof stop === "object")
      .map(stop => ({
        id: toText(stop.id),
        name: toText(stop.name),
        dimension: toText(stop.dimension),
        x: toNumber(stop.x),
        z: toNumber(stop.z),
        missing: Boolean(stop.missing),
      })) : [];
    const parseFirstStop = value => value && typeof value === "object" ? {
      id: toText(value.id),
      name: toText(value.name),
      dimension: toText(value.dimension),
      x: toNumber(value.x),
      z: toNumber(value.z),
    } : null;
    if (raw.type === "area") {
      return {
        type: "area",
        available: Boolean(raw.available),
        pinId: toText(raw.pinId),
        name: toText(raw.name),
        dimension: toText(raw.dimension),
        x: toNumber(raw.x),
        y: toNumber(raw.y),
        z: toNumber(raw.z),
        radius: toNumber(raw.radius),
      };
    }
    if (raw.type === "route") {
      const stops = parseStops(raw.stops);
      return {
        type: "route",
        available: Boolean(raw.available),
        stopCount: toNumber(raw.stopCount),
        missingStops: toNumber(raw.missingStops),
        firstStop: parseFirstStop(raw.firstStop),
        stops,
      };
    }
    if (raw.type === "hunt") {
      const stops = parseStops(raw.stops);
      return {
        type: "hunt",
        available: Boolean(raw.available),
        stageCount: toNumber(raw.stageCount),
        sequentialClues: raw.sequentialClues === undefined || raw.sequentialClues === null ? true : Boolean(raw.sequentialClues),
        firstClue: toText(raw.firstClue),
        stopCount: toNumber(raw.stopCount) || stops.length,
        missingStops: toNumber(raw.missingStops),
        firstStop: parseFirstStop(raw.firstStop),
        stops,
      };
    }
    return null;
  }

  const toNullableCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  function normalizeStorageFile(file, fallbackLimit = 0) {
    return {
      state: STORAGE_STATES.has(file?.state) ? file.state : "unavailable",
      bytes: toNullableCount(file?.bytes),
      limitBytes: toNullableCount(file?.limitBytes) || fallbackLimit,
      writable: typeof file?.writable === "boolean" ? file.writable : null,
    };
  }

  function normalizeStorageHealth(raw) {
    if (!raw || typeof raw !== "object") return null;
    return {
      eventCount: toNullableCount(raw.eventCount),
      eventLimit: toNullableCount(raw.eventLimit) || COMMUNITY_EVENT_MAX,
      orphanedGroups: toNullableCount(raw.orphanedGroups),
      community: normalizeStorageFile(raw.community, STORAGE_LIMIT_DEFAULTS.community),
      progress: normalizeStorageFile(raw.progress, STORAGE_LIMIT_DEFAULTS.progress),
    };
  }

  function normalizeClearPreview(raw) {
    if (!raw || typeof raw !== "object") return null;
    const toText = value => typeof value === "string" ? value : String(value ?? "");
    const toNumber = value => {
      const number = Number(value);
      return Number.isFinite(number) ? number : 0;
    };
    const toNullableCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
    const expiredAnnouncements = Array.isArray(raw.expiredAnnouncements) ? raw.expiredAnnouncements
      .filter(item => item && item.id !== null && item.id !== undefined)
      .map(item => ({
        id: toText(item.id),
        title: toText(item.title),
        publishedAt: toNumber(item.publishedAt),
        expiresAt: toNumber(item.expiresAt),
      })) : [];
    const orphanedProgress = Array.isArray(raw.orphanedProgress) ? raw.orphanedProgress
      .filter(item => item && item.eventId !== null && item.eventId !== undefined)
      .map(item => ({
        eventId: toText(item.eventId),
        playerCount: toNumber(item.playerCount),
        estimatedBytes: toNumber(item.estimatedBytes),
      })) : [];
    return {
      available: Boolean(raw.available),
      revision: raw.revision === null || raw.revision === undefined ? null : toText(raw.revision),
      reason: toText(raw.reason),
      expiredAnnouncements,
      expiredAnnouncementCount: toNullableCount(raw.expiredAnnouncementCount),
      expiredAnnouncementBytes: toNullableCount(raw.expiredAnnouncementBytes),
      orphanedProgress,
      orphanedGroupCount: toNullableCount(raw.orphanedGroupCount),
      orphanedProgressBytes: toNullableCount(raw.orphanedProgressBytes),
    };
  }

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
    return {
      queueDepth,
      queueCapacity,
      queueFull,
      counts,
      recent,
    };
  }

  function formatDeliveryTimestamp(ms) {
    if (!(ms > 0)) return "unknown";
    const deltaMs = Date.now() - ms;
    if (deltaMs >= 0 && deltaMs < 60000) {
      const sec = Math.max(1, Math.floor(deltaMs / 1000));
      return deltaMs < 5000 ? "just now" : `${sec}s ago`;
    }
    if (deltaMs >= 60000 && deltaMs < 3600000) {
      return `${Math.floor(deltaMs / 60000)}m ago`;
    }
    if (deltaMs >= 3600000 && deltaMs < 86400000) {
      return `${Math.floor(deltaMs / 3600000)}h ago`;
    }
    return formatCommunityTime(ms);
  }

  function normalizeCommunityData(raw) {
    const toTime = value => {
      const number = Number(value);
      return Number.isFinite(number) ? number : 0;
    };
    const toText = value => typeof value === "string" ? value : String(value ?? "");
    const toNumber = value => {
      const number = Number(value);
      return Number.isFinite(number) ? number : 0;
    };
    const toCount = value => {
      const number = Number(value);
      return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
    };
    const announcements = Array.isArray(raw?.announcements) ? raw.announcements
      .filter(item => item && item.id !== null && item.id !== undefined)
      .map(item => ({
        id: item.id,
        title: toText(item.title),
        body: toText(item.body),
        publishedAt: toTime(item.publishedAt),
        expiresAt: toTime(item.expiresAt),
      })) : [];
    const collections = Array.isArray(raw?.collections) ? raw.collections
      .filter(item => item && item.id !== null && item.id !== undefined)
      .map(item => ({
        id: item.id,
        name: toText(item.name),
      })) : [];
    const areas = Array.isArray(raw?.areas) ? raw.areas
      .filter(item => item && item.id !== null && item.id !== undefined)
      .map(item => ({
        id: String(item.id),
        name: toText(item.name),
        dimension: toText(item.dimension),
        x: toNumber(item.x),
        z: toNumber(item.z),
        radius: toNumber(item.radius),
      })) : [];
    const places = Array.isArray(raw?.places) ? raw.places
      .filter(item => item && item.id !== null && item.id !== undefined)
      .map(item => ({
        id: String(item.id),
        name: toText(item.name),
        dimension: toText(item.dimension),
        x: toNumber(item.x),
        z: toNumber(item.z),
        radius: toNumber(item.radius),
        category: toText(item.category),
      })) : [];
    const events = Array.isArray(raw?.events) ? raw.events
      .filter(item => item && item.id !== null && item.id !== undefined)
      .map(item => ({
        id: String(item.id),
        title: toText(item.title),
        description: toText(item.description),
        startsAt: toTime(item.startsAt),
        endsAt: toTime(item.endsAt),
        targetType: item.targetType === "route" ? "route" : "area",
        areaPinId: toText(item.areaPinId),
        routePinIds: Array.isArray(item.routePinIds)
          ? item.routePinIds.filter(id => id !== null && id !== undefined).map(id => String(id))
          : [],
        huntMode: Boolean(item.huntMode),
        sequentialClues: item.sequentialClues === undefined || item.sequentialClues === null
          ? true
          : Boolean(item.sequentialClues),
        clues: Array.isArray(item.clues)
          ? item.clues.slice(0, COMMUNITY_EVENT_ROUTE_MAX).map(clue => toText(clue).trim().slice(0, COMMUNITY_EVENT_CLUE_MAX))
          : [],
        publishedAt: toTime(item.publishedAt),
        cancelledAt: toTime(item.cancelledAt),
        updatedAt: toTime(item.updatedAt),
        recapPublished: Boolean(item.recapPublished),
        recapNamesEnabled: Boolean(item.recapNamesEnabled),
        enrolledCount: toCount(item.enrolledCount),
        completedCount: toCount(item.completedCount),
        destination: normalizeEventDestination(item.destination),
      })) : [];
    events.sort((left, right) => (right.startsAt - left.startsAt) || (right.updatedAt - left.updatedAt));
    const featuredCollectionIds = Array.isArray(raw?.featuredCollectionIds)
      ? raw.featuredCollectionIds.filter(id => id !== null && id !== undefined)
      : [];
    const notificationsRaw = raw?.notifications && typeof raw.notifications === "object"
      ? raw.notifications
      : {};
    const notifications = {
      announcements: Boolean(notificationsRaw.announcements),
      reminders: Boolean(notificationsRaw.reminders),
      cancellations: Boolean(notificationsRaw.cancellations),
      configured: Boolean(notificationsRaw.configured),
      preview: toText(notificationsRaw.preview),
      delivery: normalizeDeliveryStatus(notificationsRaw.delivery),
    };
    return {
      enabled: Boolean(raw?.enabled),
      holidayMode: Boolean(raw?.holidayMode),
      announcements,
      notifications,
      featuredCollectionIds,
      collections,
      events,
      areas,
      places,
      storageHealth: normalizeStorageHealth(raw?.storageHealth),
      clearPreview: normalizeClearPreview(raw?.clearPreview),
    };
  }

  function normalizeTourProgress(raw, eventId) {
    const toText = value => typeof value === "string" ? value : String(value ?? "");
    const toNumber = value => {
      const number = Number(value);
      return Number.isFinite(number) ? number : 0;
    };
    const toCount = value => {
      const number = Number(value);
      return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0;
    };
    const participants = Array.isArray(raw?.participants) ? raw.participants
      .filter(item => item && typeof item === "object")
      .map(item => {
        const checkIns = Array.isArray(item.checkIns) ? item.checkIns
          .filter(checkIn => checkIn && typeof checkIn === "object")
          .map(checkIn => ({
            pinId: toText(checkIn.pinId),
            pinName: toText(checkIn.pinName),
            checkedInAt: toNumber(checkIn.checkedInAt),
          })) : [];
        const hasCheckedInCount = item.checkedInCount !== undefined && item.checkedInCount !== null
          && Number.isFinite(Number(item.checkedInCount));
        return {
          playerUuid: toText(item.playerUuid),
          playerName: toText(item.playerName),
          enrolledAt: toNumber(item.enrolledAt),
          completedAt: toNumber(item.completedAt),
          checkedInCount: hasCheckedInCount ? toCount(item.checkedInCount) : checkIns.length,
          totalStops: toCount(item.totalStops),
          checkIns,
        };
      }) : [];
    return {
      eventId: toText(raw?.eventId) || String(eventId),
      enrolledCount: toCount(raw?.enrolledCount),
      completedCount: toCount(raw?.completedCount),
      totalStops: toCount(raw?.totalStops),
      participants,
    };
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
    if (raw) return normalizeTourProgress(raw, key);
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
      if (eventDestinationHasIssue(computeEventDestination(record, data))) {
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

  function clearCommunityDeleteConfirm() {
    if (communityDeleteConfirmTimer) {
      clearTimeout(communityDeleteConfirmTimer);
      communityDeleteConfirmTimer = null;
    }
    communityDeleteConfirmKey = null;
  }

  function clearCommunityClearConfirm() {
    if (communityClearConfirmTimer) {
      clearTimeout(communityClearConfirmTimer);
      communityClearConfirmTimer = null;
    }
    communityClearConfirmArmed = false;
    syncCommunityClearSelection();
  }

  function syncCommunityClearSelection(data = communityData) {
    const preview = data?.clearPreview && data.clearPreview.available ? data.clearPreview : null;
    const selectedAnnouncements = preview
      ? preview.expiredAnnouncements.filter(item => communityClearAnnouncementSelection.has(item.id))
      : [];
    const selectedProgress = preview
      ? preview.orphanedProgress.filter(item => communityClearProgressSelection.has(item.eventId))
      : [];
    const selectedCount = selectedAnnouncements.length + selectedProgress.length;
    const canClear = Boolean(preview && preview.revision) && selectedCount > 0 && !communityBusy;
    if (communityClearConfirmArmed && !canClear) {
      if (communityClearConfirmTimer) {
        clearTimeout(communityClearConfirmTimer);
        communityClearConfirmTimer = null;
      }
      communityClearConfirmArmed = false;
    }
    if (!preview || selectedCount === 0) {
      communityClearReclaim.textContent = "Estimated space reclaimed: —";
    } else {
      const orphanBytes = selectedProgress.reduce((sum, item) => sum + (Number(item.estimatedBytes) || 0), 0);
      const allAnnouncements = preview.expiredAnnouncements.length > 0
        && selectedAnnouncements.length === preview.expiredAnnouncements.length;
      const announcementBytes = allAnnouncements && preview.expiredAnnouncementBytes !== null
        ? preview.expiredAnnouncementBytes
        : 0;
      const strictSubset = selectedAnnouncements.length > 0
        && selectedAnnouncements.length < preview.expiredAnnouncements.length;
      let reclaim = `Estimated space reclaimed: ${formatStorageBytes(orphanBytes + announcementBytes)} bytes`;
      if (strictSubset) reclaim += " + some expired announcements";
      communityClearReclaim.textContent = reclaim;
    }
    communityClearConfirm.disabled = !canClear;
    if (communityClearConfirmArmed) {
      communityClearConfirm.textContent = `Confirm clearing ${selectedCount} records?`;
      communityClearConfirm.className = "action-btn danger confirming";
    } else {
      communityClearConfirm.textContent = selectedCount > 0 ? `Clear ${selectedCount} selected` : "Clear selected";
      communityClearConfirm.className = canClear ? "action-btn danger" : "action-btn";
    }
  }

  function renderCommunityClear(data) {
    const loaded = Boolean(data);
    const preview = loaded ? data.clearPreview : null;
    if (!loaded) {
      communityClearListSignature = "";
      setStorageBadge(communityClearStatus, "—", "unknown");
      communityClearSummary.textContent = "Loading…";
      communityClearAnnouncementsCount.textContent = "—";
      communityClearProgressCount.textContent = "—";
      const loadingAnnouncements = document.createElement("li");
      loadingAnnouncements.className = "meta-subtle";
      loadingAnnouncements.textContent = "Loading expired announcements…";
      communityClearAnnouncementsList.replaceChildren(loadingAnnouncements);
      const loadingProgress = document.createElement("li");
      loadingProgress.className = "meta-subtle";
      loadingProgress.textContent = "Loading progress groups…";
      communityClearProgressList.replaceChildren(loadingProgress);
      communityClearReclaim.textContent = "Estimated space reclaimed: —";
      if (communityClearConfirmTimer) {
        clearTimeout(communityClearConfirmTimer);
        communityClearConfirmTimer = null;
      }
      communityClearConfirmArmed = false;
      communityClearConfirm.disabled = true;
      communityClearConfirm.textContent = "Clear selected";
      communityClearConfirm.className = "action-btn";
      return;
    }
    if (!preview || !preview.available) {
      communityClearListSignature = "";
      setStorageBadge(communityClearStatus, "Unavailable", "bad");
      communityClearSummary.textContent = preview?.reason || "Review is unavailable from this server.";
      communityClearAnnouncementsCount.textContent = "—";
      communityClearProgressCount.textContent = "—";
      communityClearAnnouncementsList.replaceChildren();
      communityClearProgressList.replaceChildren();
      communityClearReclaim.textContent = "Estimated space reclaimed: —";
      if (communityClearConfirmTimer) {
        clearTimeout(communityClearConfirmTimer);
        communityClearConfirmTimer = null;
      }
      communityClearConfirmArmed = false;
      communityClearConfirm.disabled = true;
      communityClearConfirm.textContent = "Clear selected";
      communityClearConfirm.className = "action-btn";
      return;
    }
    const announcementIds = new Set(preview.expiredAnnouncements.map(item => item.id));
    for (const id of [...communityClearAnnouncementSelection]) {
      if (!announcementIds.has(id)) communityClearAnnouncementSelection.delete(id);
    }
    const progressIds = new Set(preview.orphanedProgress.map(item => item.eventId));
    for (const id of [...communityClearProgressSelection]) {
      if (!progressIds.has(id)) communityClearProgressSelection.delete(id);
    }
    const announcementCount = preview.expiredAnnouncementCount;
    const groupCount = preview.orphanedGroupCount;
    const totalToClear = (announcementCount ?? 0) + (groupCount ?? 0);
    const unknown = announcementCount === null || groupCount === null;
    setStorageBadge(communityClearStatus, `${totalToClear} to clear`, totalToClear > 0 ? "warn" : "ok");
    communityClearSummary.textContent = unknown
      ? "Some old records could not be counted. Review the available items below."
      : totalToClear > 0
        ? `${totalToClear} old record${totalToClear === 1 ? "" : "s"} can be cleared. Select the records you want to remove.`
        : "No old records to clear.";
    communityClearAnnouncementsCount.textContent = announcementCount === null ? "Unknown" : String(announcementCount);
    communityClearProgressCount.textContent = groupCount === null ? "Unknown" : String(groupCount);

    const signature = JSON.stringify([
      communityBusy,
      preview,
      [...communityClearAnnouncementSelection].sort(),
      [...communityClearProgressSelection].sort(),
    ]);
    if (signature !== communityClearListSignature) {
      communityClearListSignature = signature;
      const active = document.activeElement;
      const focus = active
        && (communityClearAnnouncementsList.contains(active) || communityClearProgressList.contains(active))
        && active.dataset?.kind
        ? { kind: active.dataset.kind, value: active.value }
        : null;
      const announcementRows = preview.expiredAnnouncements.map(item => {
        const row = document.createElement("li");
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.value = item.id;
        checkbox.dataset.kind = "announcement";
        checkbox.checked = communityClearAnnouncementSelection.has(item.id);
        checkbox.disabled = communityBusy;
        const displayTitle = item.title || "Untitled announcement";
        checkbox.setAttribute("aria-label", `Select expired announcement ${displayTitle}`);
        const text = document.createElement("span");
        text.className = "clear-item-text";
        const titleEl = document.createElement("strong");
        titleEl.textContent = displayTitle;
        const metaEl = document.createElement("span");
        metaEl.className = "meta-subtle";
        metaEl.textContent = `Expired ${formatEventTime(item.expiresAt)}`;
        text.append(titleEl, metaEl);
        label.append(checkbox, text);
        row.append(label);
        return row;
      });
      if (!announcementRows.length) {
        const empty = document.createElement("li");
        empty.className = "meta-subtle";
        empty.textContent = announcementCount === null
          ? "Expired announcements could not be counted."
          : "No expired announcements.";
        announcementRows.push(empty);
      }
      communityClearAnnouncementsList.replaceChildren(...announcementRows);

      const progressRows = preview.orphanedProgress.map(item => {
        const row = document.createElement("li");
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.value = item.eventId;
        checkbox.dataset.kind = "progress";
        checkbox.checked = communityClearProgressSelection.has(item.eventId);
        checkbox.disabled = communityBusy;
        checkbox.setAttribute("aria-label", `Select progress group for event ${item.eventId}`);
        const text = document.createElement("span");
        text.className = "clear-item-text";
        const summaryEl = document.createElement("span");
        const code = document.createElement("code");
        code.textContent = item.eventId;
        summaryEl.append("Event ", code, ` · ${item.playerCount} player${item.playerCount === 1 ? "" : "s"}`);
        const metaEl = document.createElement("span");
        metaEl.className = "meta-subtle";
        metaEl.textContent = `Estimated ${formatStorageBytes(item.estimatedBytes)} bytes`;
        text.append(summaryEl, metaEl);
        label.append(checkbox, text);
        row.append(label);
        return row;
      });
      if (!progressRows.length) {
        const empty = document.createElement("li");
        empty.className = "meta-subtle";
        empty.textContent = groupCount === null
          ? "Progress groups could not be checked because the progress file is unavailable."
          : "No progress groups without an event.";
        progressRows.push(empty);
      }
      communityClearProgressList.replaceChildren(...progressRows);

      if (focus) {
        const list = focus.kind === "announcement" ? communityClearAnnouncementsList : communityClearProgressList;
        const next = [...list.querySelectorAll('input[type="checkbox"]')].find(input => input.value === focus.value);
        if (next && !next.disabled) next.focus();
      }
    }
    syncCommunityClearSelection(data);
  }

  function onCommunityClearSelectionChange(event) {
    const checkbox = event.target;
    if (!checkbox || checkbox.type !== "checkbox") return;
    const kind = checkbox.dataset.kind;
    const value = checkbox.value;
    const selection = kind === "announcement"
      ? communityClearAnnouncementSelection
      : kind === "progress"
        ? communityClearProgressSelection
        : null;
    if (!selection) return;
    if (!communityData || communityBusy) {
      renderCommunityClear(communityData);
      return;
    }
    clearCommunityClearConfirm();
    if (checkbox.checked) selection.add(value);
    else selection.delete(value);
    syncCommunityClearSelection(communityData);
  }

  function communityAnnouncementStatus(item, now) {
    if (!(item.publishedAt > 0)) return "draft";
    if (item.expiresAt > 0 && item.expiresAt <= now) return "expired";
    return "published";
  }

  function toLocalDateTimeValue(ms) {
    if (!(ms > 0)) return "";
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return "";
    const pad = value => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function communityEventStatus(item, now) {
    return AtlasDomain.computeEventStatus(item, now);
  }

  function findEventPin(data, pinId) {
    const key = String(pinId ?? "");
    if (!key) return null;
    const place = (data?.places || []).find(item => String(item.id) === key);
    if (place) return place;
    return (data?.areas || []).find(item => String(item.id) === key) || null;
  }

  function buildEventPinMap(data) {
    const map = new Map();
    for (const item of (data?.areas || [])) {
      if (item && item.id != null) map.set(String(item.id), item);
    }
    for (const item of (data?.places || [])) {
      if (item && item.id != null) map.set(String(item.id), item);
    }
    return map;
  }

  function computeEventDestination(item, data) {
    return AtlasDomain.computeEventDestination(item, buildEventPinMap(data), {
      formatDimName,
      includeHunt: false,
    });
  }

  function resolveEventDestination(item, data) {
    return item.destination || computeEventDestination(item, data);
  }

  function eventDestinationHasIssue(destination) {
    if (!destination || !destination.available) return true;
    return (destination.type === "route" || destination.type === "hunt") && Number(destination.missingStops) > 0;
  }

  function describeEventDestination(destination) {
    return AtlasDomain.describeEventDestination(destination, { formatDimName });
  }

  function buildEventLink(id) {
    return WebCore.buildEventUrl(id, {
      origin: window.location.origin,
      demo: state.demoMode,
    });
  }

  function copyEventLinkText(text) {
    return WebCore.copyTextWithFallback(text, "Copy event link:");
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

  function renderHolidayModeControl(data) {
    const loaded = Boolean(data);
    const holidayMode = loaded && Boolean(data.holidayMode);
    holidayModeToggle.disabled = !loaded || communityBusy;
    holidayModeToggle.textContent = holidayMode ? "On" : "Off";
    holidayModeToggle.setAttribute("aria-checked", String(holidayMode));
  }

  function renderCommunityNotifications(data) {
    const loaded = Boolean(data);
    const notifications = data?.notifications || {};
    const busy = !loaded || communityBusy;
    if (!communityBusy) {
      communityNotifyAnnouncements.checked = loaded && Boolean(notifications.announcements);
      communityNotifyReminders.checked = loaded && Boolean(notifications.reminders);
      communityNotifyCancellations.checked = loaded && Boolean(notifications.cancellations);
    }
    for (const checkbox of [communityNotifyAnnouncements, communityNotifyReminders, communityNotifyCancellations]) {
      checkbox.disabled = busy;
    }
    const configured = loaded && Boolean(notifications.configured);
    communityNotifyStatus.textContent = state.demoMode ? "Demo only" : configured ? "Configured" : "Not configured";
    communityNotifyTest.textContent = state.demoMode ? "Simulate test notification" : "Send test notification";
    communityNotifyPreview.textContent = loaded
      ? (notifications.preview || COMMUNITY_NOTIFICATION_PREVIEW_FALLBACK)
      : "Loading preview…";
    communityNotifyTest.disabled = busy || !configured;
    communityNotifyTest.title = configured ? "" : "Discord webhook is not configured.";
    renderCommunityDelivery(loaded ? notifications.delivery : null);
  }

  function renderCommunityDelivery(rawDelivery) {
    if (!communityDeliveryQueue || !communityDeliveryCounts || !communityDeliveryList) return;
    if (!rawDelivery) {
      communityDeliveryQueue.textContent = "Queue — / —";
      communityDeliveryQueue.classList.remove("queue-full");
      communityDeliveryCounts.replaceChildren();
      const loading = document.createElement("li");
      loading.className = "meta-subtle";
      loading.textContent = "Loading delivery status…";
      communityDeliveryList.replaceChildren(loading);
      return;
    }
    const delivery = normalizeDeliveryStatus(rawDelivery);
    const isFull = delivery.queueFull || delivery.queueDepth >= delivery.queueCapacity;
    communityDeliveryQueue.textContent = isFull
      ? `Queue full · ${delivery.queueDepth} / ${delivery.queueCapacity}`
      : `Queue ${delivery.queueDepth} / ${delivery.queueCapacity}`;
    communityDeliveryQueue.classList.toggle("queue-full", isFull);

    const chips = DELIVERY_STATUSES.map(status => {
      const chip = document.createElement("span");
      chip.className = `notify-delivery-chip delivery-status-${status}`;
      chip.textContent = `${DELIVERY_COUNT_LABELS[status]} ${delivery.counts[status] ?? 0}`;
      if (status === "unknown") {
        chip.title = "Interrupted or timed out — never treated as confirmed.";
      }
      return chip;
    });
    communityDeliveryCounts.replaceChildren(...chips);

    if (delivery.recent.length === 0) {
      const empty = document.createElement("li");
      empty.className = "meta-subtle";
      empty.textContent = "No event notices recorded since server start.";
      communityDeliveryList.replaceChildren(empty);
      return;
    }

    const items = delivery.recent.slice(0, DELIVERY_RECENT_MAX).map(entry => {
      const li = document.createElement("li");
      li.className = "notify-delivery-item";
      li.dataset.deliveryStatus = entry.status;

      const row = document.createElement("div");
      row.className = "notify-delivery-row";

      const titleWrap = document.createElement("span");
      const kindEl = document.createElement("strong");
      kindEl.textContent = DELIVERY_KIND_LABELS[entry.kind] || "Notice";
      titleWrap.append(kindEl);
      if (entry.label) {
        const labelEl = document.createElement("span");
        labelEl.textContent = ` · ${entry.label}`;
        titleWrap.append(labelEl);
      }

      const badge = document.createElement("span");
      badge.className = `version-badge delivery-status-${entry.status}`;
      badge.textContent = DELIVERY_STATUS_LABELS[entry.status] || "Unknown (unconfirmed)";
      if (entry.status === "unknown") {
        badge.title = "Interrupted or timed out — outcome could not be confirmed by Discord.";
      }

      row.append(titleWrap, badge);
      li.append(row);

      const metaParts = [];
      if (entry.reason) metaParts.push(entry.reason);
      else if (entry.status === "unknown") metaParts.push("Delivery interrupted or timed out — outcome unconfirmed");
      if (entry.httpStatus !== null) metaParts.push(`HTTP ${entry.httpStatus}`);
      if (entry.retryAfterSec !== null && entry.retryAfterSec > 0) metaParts.push(`Retry after ${entry.retryAfterSec}s`);
      if (entry.attempts > 0) metaParts.push(`${entry.attempts} ${entry.attempts === 1 ? "attempt" : "attempts"}`);

      const ts = entry.updatedAt || entry.createdAt;
      if (metaParts.length > 0 || ts > 0) {
        const meta = document.createElement("div");
        meta.className = "notify-delivery-meta";
        if (metaParts.length > 0) meta.append(metaParts.join(" · "));
        if (ts > 0) {
          if (metaParts.length > 0) meta.append(" · ");
          const timeEl = document.createElement("span");
          timeEl.textContent = formatDeliveryTimestamp(ts);
          timeEl.title = formatCommunityTime(ts);
          meta.append(timeEl);
        }
        li.append(meta);
      }

      if (entry.status === "unknown") {
        const warn = document.createElement("div");
        warn.className = "notify-delivery-meta";
        warn.textContent = "Unconfirmed outcome — check Discord before assuming delivery succeeded.";
        li.append(warn);
      }

      if (!state.demoMode && entry.status === "rejected" && entry.resendEligible === true && entry.id) {
        const actions = document.createElement("div");
        actions.className = "notify-delivery-meta";
        const resend = document.createElement("button");
        resend.type = "button";
        resend.className = "action-btn";
        resend.dataset.deliveryResend = entry.id;
        resend.textContent = "Resend failed notice";
        resend.disabled = communityBusy;
        resend.setAttribute("aria-label", "Resend failed notice" + (entry.label ? `: ${entry.label}` : ""));
        actions.append(resend);
        li.append(actions);
      }

      return li;
    });
    communityDeliveryList.replaceChildren(...items);
  }

  function formatStorageBytes(value) {
    return Number(value).toLocaleString("en-US");
  }

  function formatStorageMiB(limitBytes) {
    const mib = limitBytes / 1048576;
    const text = Number.isInteger(mib) ? String(mib) : mib.toFixed(2).replace(/\.?0+$/, "");
    return `${text} MiB`;
  }

  function storageStateTone(file) {
    if (!file) return "unknown";
    if (["unreadable", "oversized", "write_failed", "unavailable"].includes(file.state)) return "bad";
    if (file.writable !== true || file.bytes === null) return "warn";
    if (file.state === "missing" || file.state === "ready") {
      return file.bytes !== null && file.limitBytes > 0 && file.bytes / file.limitBytes >= 0.9 ? "warn" : "ok";
    }
    return "warn";
  }

  function setStorageBadge(element, text, tone) {
    element.textContent = text;
    element.className = "version-badge storage-state" + (tone && tone !== "unknown" ? ` ${tone}` : "");
  }

  function setStorageSummary(text) {
    if (communityStorageSummary.textContent !== text) communityStorageSummary.textContent = text;
  }

  function storageWriteLabel(file) {
    if (!file) return "Unknown";
    if (file.state === "write_failed") return "Last save failed";
    if (file.writable === true) return "Writable";
    if (file.writable === false) return "Read-only";
    return "Unknown";
  }

  function renderStorageFile(file, refs) {
    setStorageBadge(refs.state, STORAGE_STATE_LABELS[file?.state] || "Unknown", storageStateTone(file));
    const limit = file && file.limitBytes > 0 ? file.limitBytes : 0;
    const bytes = file && file.bytes !== null && file.bytes !== undefined ? file.bytes : null;
    const pct = limit > 0 && bytes !== null ? (bytes / limit) * 100 : null;
    if (!file) {
      refs.usage.textContent = "Usage unknown";
    } else if (pct === null) {
      refs.usage.textContent = `Unknown usage · ${formatStorageMiB(limit)} limit (${formatStorageBytes(limit)} bytes)`;
    } else {
      refs.usage.textContent = `${formatStorageBytes(bytes)} bytes used · ${formatStorageMiB(limit)} limit (${formatStorageBytes(limit)} bytes) · ${pct.toFixed(1)}%`;
    }
    refs.meter.classList.remove("warn", "over", "unknown");
    if (pct === null) {
      refs.bar.style.width = "0%";
      refs.meter.removeAttribute("aria-valuenow");
      refs.meter.setAttribute("aria-valuetext", "Usage unknown");
      refs.meter.classList.add("unknown");
    } else {
      const width = Math.min(100, Math.max(0, pct));
      refs.bar.style.width = `${width}%`;
      refs.meter.setAttribute("aria-valuenow", String(Math.round(width)));
      refs.meter.setAttribute("aria-valuetext", `${formatStorageBytes(bytes)} bytes of ${formatStorageMiB(limit)} used, ${pct.toFixed(1)} percent`);
      if (file.state === "oversized" || pct >= 100) refs.meter.classList.add("over");
      else if (pct >= 90) refs.meter.classList.add("warn");
    }
    refs.write.textContent = `Write status: ${storageWriteLabel(file)}`;
  }

  function renderStorageFileLoading(refs) {
    refs.state.textContent = "—";
    refs.state.className = "version-badge storage-state";
    refs.meter.className = "storage-meter unknown";
    refs.meter.removeAttribute("aria-valuenow");
    refs.meter.setAttribute("aria-valuetext", "Loading");
    refs.bar.style.width = "0%";
    refs.usage.textContent = "—";
    refs.write.textContent = "Write status: —";
  }

  function buildStorageGuidance(health) {
    if (!health) {
      return ["Storage health is not available from this server. Reload the panel or check the server logs."];
    }
    const items = [];
    const addFileGuidance = (label, file) => {
      if (!file) {
        items.push(`${label} status is unknown. Reload the panel or check the server logs.`);
        return;
      }
      const state = file.state;
      if (state === "missing") {
        items.push(`${label} will be created on the first successful save.`);
      } else if (state === "unreadable" || state === "oversized") {
        const issue = state === "oversized" ? "exceeds its size limit" : "could not be loaded";
        items.push(`${label} ${issue}. Stop the server, back up the affected file, restore a valid backup within the limit and restart.`);
      } else if (state === "write_failed") {
        items.push(`The last save to the ${label.toLowerCase()} failed. Check free disk space and world-folder permissions, then retry.`);
      } else if (state === "unavailable") {
        items.push(`${label} is unavailable. Check the world folder and server logs, then restart the server.`);
      }
      if (state === "ready" && file.bytes !== null && file.limitBytes > 0 && file.bytes / file.limitBytes >= 0.9) {
        items.push(`${label} has little or no free space. Back up the world before making changes.`);
      }
      if (file.writable === false && (state === "missing" || state === "ready")) {
        items.push(`${label} is read-only. Check file permissions in the world folder before saving.`);
      }
    };
    if (health.eventCount >= health.eventLimit) items.push("All event slots are in use. You can still edit existing events.");
    addFileGuidance("Community file", health.community);
    addFileGuidance("Progress file", health.progress);
    if (health.orphanedGroups !== null && health.orphanedGroups > 0) {
      items.push(`${health.orphanedGroups} saved progress ${health.orphanedGroups === 1 ? "group has" : "groups have"} no matching event. Deleting an event leaves its progress intact.`);
    }
    if (items.length === 0) {
      items.push("Keep regular backups of both files.");
    }
    return items;
  }

  function renderStorageGuidance(items) {
    communityStorageGuidance.replaceChildren(...items.map(text => {
      const item = document.createElement("li");
      item.textContent = text;
      return item;
    }));
  }

  function renderCommunityStorageHealth(data) {
    const loaded = Boolean(data);
    const health = loaded ? data.storageHealth : null;
    communityStorageDemo.classList.toggle("hidden", !loaded || !state.demoMode);
    communityStorageDemoScenario.value = demoStorageScenario;
    const communityRefs = {
      state: communityStorageCommunityState,
      meter: communityStorageCommunityMeter,
      bar: communityStorageCommunityBar,
      usage: communityStorageCommunityUsage,
      write: communityStorageCommunityWrite,
    };
    const progressRefs = {
      state: communityStorageProgressState,
      meter: communityStorageProgressMeter,
      bar: communityStorageProgressBar,
      usage: communityStorageProgressUsage,
      write: communityStorageProgressWrite,
    };
    if (!loaded) {
      setStorageBadge(communityStorageBadge, "Loading", "unknown");
      setStorageSummary("Loading storage health…");
      communityStorageEventSlots.textContent = "—";
      communityStorageOrphaned.textContent = "—";
      renderStorageFileLoading(communityRefs);
      renderStorageFileLoading(progressRefs);
      renderStorageGuidance(["Storage health appears after community settings load."]);
      return;
    }
    if (!health) {
      setStorageBadge(communityStorageBadge, "Unavailable", "bad");
      setStorageSummary("Storage health is unavailable from this server.");
      communityStorageEventSlots.textContent = "Unknown";
      communityStorageOrphaned.textContent = "Unknown";
      renderStorageFile(null, communityRefs);
      renderStorageFile(null, progressRefs);
      renderStorageGuidance(buildStorageGuidance(null));
      return;
    }
    const communityTone = storageStateTone(health.community);
    const progressTone = storageStateTone(health.progress);
    const bad = communityTone === "bad" || progressTone === "bad";
    const attention = bad
      || health.eventCount === null || health.orphanedGroups === null
      || health.eventCount >= health.eventLimit
      || communityTone === "warn"
      || progressTone === "warn"
      || (health.orphanedGroups !== null && health.orphanedGroups > 0);
    setStorageBadge(communityStorageBadge, attention ? "Needs attention" : "Healthy", bad ? "bad" : attention ? "warn" : "ok");
    setStorageSummary(attention
      ? "Review the guidance below before making changes."
      : "Both stores are writable. All saved progress matches existing events.");
    const eventLimit = health.eventLimit > 0 ? health.eventLimit : COMMUNITY_EVENT_MAX;
    communityStorageEventSlots.textContent = health.eventCount === null
      ? `Unknown / ${eventLimit}`
      : `${health.eventCount.toLocaleString("en-US")} / ${eventLimit}`;
    communityStorageOrphaned.textContent = health.orphanedGroups === null
      ? "Unknown"
      : `${health.orphanedGroups} ${health.orphanedGroups === 1 ? "group" : "groups"}`;
    renderStorageFile(health.community, communityRefs);
    renderStorageFile(health.progress, progressRefs);
    renderStorageGuidance(buildStorageGuidance(health));
  }

  function renderCommunityControls(data) {
    renderCommunityStorageHealth(data);
    const loaded = Boolean(data);
    communityEnabledToggle.disabled = !loaded || communityBusy;
    const enabled = Boolean(data?.enabled);
    communityEnabledToggle.textContent = enabled ? "On" : "Off";
    communityEnabledToggle.setAttribute("aria-checked", String(enabled));
    renderHolidayModeControl(data);
    renderCommunityNotifications(data);
    clearCommunityLoadError();
    communityStatus.textContent = loaded
      ? enabled
        ? "Public panel is on · Published announcements, map events and featured collections are visible to players."
        : "Public panel is off · Saved announcements, drafts, map events and featured collections stay private."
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

  function clearEventDeleteConfirm() {
    if (eventDeleteConfirmTimer) {
      clearTimeout(eventDeleteConfirmTimer);
      eventDeleteConfirmTimer = null;
    }
    eventDeleteConfirmKey = null;
  }

  function findCommunityEvent(key) {
    if (!communityData) return null;
    return (communityData.events || []).find(item => String(item.id) === String(key)) || null;
  }

  function areaOptionLabel(area) {
    const name = (area.name || "").trim() || "Unnamed area";
    return `${name} · ${formatDimName(area.dimension)} · X ${area.x}, Z ${area.z} · radius ${area.radius}`;
  }

  function placeOptionLabel(place) {
    const name = (place.name || "").trim() || "Unnamed place";
    const category = (place.category || "").trim();
    return `${name} · ${formatDimName(place.dimension)} · X ${place.x}, Z ${place.z}${category ? ` · ${category}` : ""}`;
  }

  function syncEventPickers(data, options = {}) {
    const areaSelected = options.areaPinId !== undefined ? String(options.areaPinId || "") : eventAreaPinId.value;
    const placeSelected = options.placePinId !== undefined ? String(options.placePinId || "") : eventRoutePlace.value;

    const areas = data?.areas || [];
    const areaIds = new Set();
    const areaOptions = [new Option(areas.length ? "Choose an area" : "No map areas available", "")];
    for (const area of areas) {
      const id = String(area.id);
      if (areaIds.has(id)) continue;
      areaIds.add(id);
      areaOptions.push(new Option(areaOptionLabel(area), id));
    }
    if (areaSelected && !areaIds.has(areaSelected)) {
      areaOptions.push(new Option(`Unavailable area (${areaSelected})`, areaSelected));
    }
    eventAreaPinId.replaceChildren(...areaOptions);
    eventAreaPinId.value = areaSelected || "";

    const places = data?.places || [];
    const placeIds = new Set();
    const placeOptions = [new Option(places.length ? "Choose a place" : "No map places available", "")];
    for (const place of places) {
      const id = String(place.id);
      if (placeIds.has(id)) continue;
      placeIds.add(id);
      placeOptions.push(new Option(placeOptionLabel(place), id));
    }
    if (placeSelected && !placeIds.has(placeSelected)) {
      placeOptions.push(new Option(`Unavailable place (${placeSelected})`, placeSelected));
    }
    eventRoutePlace.replaceChildren(...placeOptions);
    eventRoutePlace.value = placeSelected || "";
  }

  function renderEventRouteStops() {
    const active = document.activeElement;
    const focus = active && eventRouteStops.contains(active) && active.dataset?.eventStopAction
      ? { action: active.dataset.eventStopAction, id: active.dataset.eventStopId || "" }
      : null;
    while (eventRouteClues.length < eventRouteStopIds.length) eventRouteClues.push("");
    if (eventRouteClues.length > eventRouteStopIds.length) eventRouteClues.length = eventRouteStopIds.length;
    const huntMode = Boolean(eventHuntMode.checked);
    const placeById = new Map((communityData?.places || []).map(item => [String(item.id), item]));
    const rows = eventRouteStopIds.map((id, index) => {
      const key = String(id);
      const place = placeById.get(key);
      const missing = !place;
      const stopName = missing ? `missing pin ${key}` : ((place.name || "").trim() || "Unnamed place");
      const row = document.createElement("li");
      row.dataset.missing = String(missing);
      const label = document.createElement("span");
      if (missing) {
        label.textContent = `${index + 1}. Missing pin (${key}) — replace or remove before saving`;
        label.style.color = "var(--caution, #fbbf24)";
      } else {
        label.textContent = `${index + 1}. ${stopName} · ${formatDimName(place.dimension)} · X ${place.x}, Z ${place.z}`;
      }
      const actions = document.createElement("div");
      actions.className = "demo-scenario-actions";
      const addStopAction = (action, text, ariaLabel, disabled) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "action-btn";
        button.textContent = text;
        button.dataset.eventStopAction = action;
        button.dataset.eventStopId = key;
        button.dataset.eventStopIndex = String(index);
        button.disabled = communityBusy || disabled;
        button.setAttribute("aria-label", ariaLabel);
        actions.append(button);
      };
      addStopAction("up", "Move up", `Move up stop ${index + 1}: ${stopName}`, index === 0);
      addStopAction("down", "Move down", `Move down stop ${index + 1}: ${stopName}`, index === eventRouteStopIds.length - 1);
      addStopAction("remove", "Remove", `Remove stop ${index + 1}: ${stopName}`, false);
      row.append(label, actions);
      if (huntMode) {
        const clueField = document.createElement("div");
        clueField.className = "ms-route-clue";
        const clueInputId = `eventRouteClue${index}`;
        const clueLabel = document.createElement("label");
        clueLabel.className = "ms-route-clue-label";
        clueLabel.setAttribute("for", clueInputId);
        clueLabel.textContent = `Stage ${index + 1} clue`;
        const clueInput = document.createElement("input");
        clueInput.type = "text";
        clueInput.id = clueInputId;
        clueInput.maxLength = COMMUNITY_EVENT_CLUE_MAX;
        clueInput.dataset.eventClueIndex = String(index);
        clueInput.placeholder = "Clue shown when players reach this stage";
        clueInput.autocomplete = "off";
        clueInput.value = eventRouteClues[index] || "";
        clueInput.disabled = communityBusy;
        clueInput.setAttribute("aria-label", `Stage ${index + 1} clue for ${stopName}`);
        clueInput.addEventListener("input", () => {
          eventRouteClues[index] = clueInput.value;
          clueInput.removeAttribute("aria-invalid");
          setCommunityFeedback(eventFormFeedback, "", false);
        });
        clueField.append(clueLabel, clueInput);
        row.append(clueField);
      }
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.className = "meta-subtle";
      empty.textContent = "No route stops yet. Add at least 2 places from the dropdown.";
      rows.push(empty);
    }
    eventRouteStops.replaceChildren(...rows);
    if (focus) {
      const candidates = [...eventRouteStops.querySelectorAll("button[data-event-stop-action]")];
      const next = candidates.find(button =>
        button.dataset.eventStopAction === focus.action && button.dataset.eventStopId === focus.id && !button.disabled)
        || candidates.find(button => button.dataset.eventStopAction === focus.action && !button.disabled);
      if (next) next.focus();
    }
  }

  function clearEventRouteImportPreview(options = {}) {
    const { clearInput = false, clearFeedback = true } = options;
    pendingImportedRoute = null;
    if (eventRouteImportPreview) eventRouteImportPreview.classList.add("hidden");
    if (eventRouteImportSummary) eventRouteImportSummary.textContent = "";
    if (eventRouteImportList) eventRouteImportList.replaceChildren();
    if (clearInput && eventRouteImportUrl) eventRouteImportUrl.value = "";
    if (eventRouteImportUrl) eventRouteImportUrl.removeAttribute("aria-invalid");
    if (clearFeedback) setCommunityFeedback(eventRouteImportFeedback, "", false);
  }

  function parseAtlasRouteImportLink(rawInput) {
    return AtlasDomain.parseAtlasRouteImportLink(rawInput, {
      pageOrigin: window.location.origin,
      pageProtocol: window.location.protocol,
      places: communityData?.places || [],
      formatDimName,
      minStops: COMMUNITY_EVENT_ROUTE_MIN,
      maxStops: COMMUNITY_EVENT_ROUTE_MAX,
    });
  }

  function previewEventRouteImport() {
    if (!state.unlocked || communityBusy || !communityData) return;
    const result = parseAtlasRouteImportLink(eventRouteImportUrl ? eventRouteImportUrl.value : "");
    if (!result.ok) {
      clearEventRouteImportPreview({ clearInput: false, clearFeedback: false });
      if (eventRouteImportUrl) eventRouteImportUrl.setAttribute("aria-invalid", "true");
      setCommunityFeedback(eventRouteImportFeedback, result.error, true);
      syncEventFormControls();
      return;
    }
    pendingImportedRoute = result.stops;
    if (eventRouteImportUrl) eventRouteImportUrl.removeAttribute("aria-invalid");
    const crossDim = result.dimensions.length > 1 ? " (cross-dimension)" : "";
    if (eventRouteImportSummary) {
      eventRouteImportSummary.textContent = `${result.stops.length} stops across ${result.dimensions.join(" → ")}${crossDim}`;
    }
    if (eventRouteImportList) {
      const items = result.stops.map((entry, idx) => {
        const place = entry.place;
        const li = document.createElement("li");
        li.className = "event-route-import-item";
        const name = (place.name || "").trim() || "Unnamed place";
        li.textContent = `${idx + 1}. ${name} · ${formatDimName(place.dimension)} · X ${place.x}, Z ${place.z}`;
        return li;
      });
      eventRouteImportList.replaceChildren(...items);
    }
    if (eventRouteImportPreview) eventRouteImportPreview.classList.remove("hidden");
    setCommunityFeedback(
      eventRouteImportFeedback,
      "Preview ready. Click Use imported route to load these stops into the draft.",
      false
    );
    syncEventFormControls();
  }

  function syncEventFormControls() {
    const loaded = Boolean(communityData);
    const editing = eventEditingKey !== null;
    const duplicating = !editing && eventDuplicatingFromId !== null;
    eventFormHeading.textContent = editing
      ? "Edit map event"
      : duplicating
        ? "Duplicate event as draft"
        : "New map event";
    eventSaveBtn.textContent = editing
      ? "Save changes"
      : duplicating
        ? "Save duplicated draft"
        : "Save draft";
    eventSaveBtn.setAttribute(
      "aria-label",
      editing
        ? "Save changes to map event"
        : duplicating
          ? "Save duplicated event as draft"
          : "Save draft map event"
    );
    eventCancelEditBtn.classList.toggle("hidden", !editing && !duplicating);
    eventCancelEditBtn.textContent = duplicating ? "Cancel duplicate" : "Cancel edit";
    eventCancelEditBtn.setAttribute(
      "aria-label",
      duplicating ? "Cancel duplicating map event" : "Cancel editing map event"
    );
    if (eventDuplicateBanner) {
      eventDuplicateBanner.hidden = !duplicating;
      eventDuplicateBanner.textContent = duplicating
        ? `Duplicating "${eventDuplicatingFromTitle}" as a new draft. Enter a new start time — the original event, link, and recap stay unchanged.`
        : "";
    }
    eventSaveBtn.disabled = !loaded || communityBusy;
    eventCancelEditBtn.disabled = communityBusy;
    const targetType = eventTargetType.value === "route" ? "route" : "area";
    eventAreaFields.classList.toggle("hidden", targetType !== "area");
    eventRouteFields.classList.toggle("hidden", targetType !== "route");
    const huntAllowed = targetType === "route";
    const huntMode = huntAllowed && eventHuntMode.checked;
    eventHuntMode.disabled = !loaded || communityBusy || !huntAllowed;
    eventSequentialRow.classList.toggle("hidden", !huntMode);
    eventSequentialClues.disabled = !loaded || communityBusy || !huntMode;
    const placeExists = (communityData?.places || []).some(item => String(item.id) === eventRoutePlace.value);
    eventRouteAddBtn.disabled = !loaded || communityBusy || !eventRoutePlace.value || !placeExists
      || eventRouteStopIds.length >= COMMUNITY_EVENT_ROUTE_MAX;
    eventRouteAddBtn.setAttribute("aria-label", "Add stop to route");
    const hasImportPreview = Boolean(pendingImportedRoute && pendingImportedRoute.length > 0);
    if (eventRouteImportUrl) eventRouteImportUrl.disabled = !loaded || communityBusy;
    if (eventRouteImportBtn) eventRouteImportBtn.disabled = !loaded || communityBusy;
    if (eventRouteImportApplyBtn) eventRouteImportApplyBtn.disabled = !loaded || communityBusy || !hasImportPreview;
    if (eventRouteImportClearBtn) eventRouteImportClearBtn.disabled = communityBusy || !hasImportPreview;
  }

  function resetEventForm(options = {}) {
    const { clearFeedback = true } = options;
    eventEditingKey = null;
    eventEditingId = null;
    eventDuplicatingFromId = null;
    eventDuplicatingFromTitle = "";
    eventRouteStopIds = [];
    eventRouteClues = [];
    clearEventRouteImportPreview({ clearInput: true, clearFeedback: true });
    eventHuntMode.checked = false;
    eventSequentialClues.checked = true;
    eventTitle.value = "";
    eventDescription.value = "";
    eventStartsAt.value = "";
    eventEndsAt.value = "";
    eventTargetType.value = "area";
    for (const input of [eventTitle, eventDescription, eventStartsAt, eventEndsAt, eventAreaPinId, eventTargetType, eventRoutePlace]) {
      input.removeAttribute("aria-invalid");
    }
    syncEventPickers(communityData, { areaPinId: "", placePinId: "" });
    renderEventRouteStops();
    if (clearFeedback) setCommunityFeedback(eventFormFeedback, "", false);
    syncEventFormControls();
  }

  function startEventEdit(record) {
    if (!record || communityBusy || !communityData) return;
    eventEditingKey = String(record.id);
    eventEditingId = record.id;
    eventDuplicatingFromId = null;
    eventDuplicatingFromTitle = "";
    clearEventRouteImportPreview({ clearInput: true, clearFeedback: true });
    eventTitle.value = record.title || "";
    eventDescription.value = record.description || "";
    eventStartsAt.value = toLocalDateTimeValue(record.startsAt);
    eventEndsAt.value = toLocalDateTimeValue(record.endsAt);
    eventTargetType.value = record.targetType === "route" ? "route" : "area";
    eventRouteStopIds = Array.isArray(record.routePinIds) ? record.routePinIds.map(id => String(id)) : [];
    const storedClues = Array.isArray(record.clues) ? record.clues : [];
    eventRouteClues = eventRouteStopIds.map((_, index) =>
      typeof storedClues[index] === "string" ? storedClues[index].slice(0, COMMUNITY_EVENT_CLUE_MAX) : "");
    eventHuntMode.checked = eventTargetType.value === "route" && Boolean(record.huntMode);
    eventSequentialClues.checked = record.sequentialClues !== false;
    for (const input of [eventTitle, eventDescription, eventStartsAt, eventEndsAt, eventAreaPinId, eventTargetType, eventRoutePlace]) {
      input.removeAttribute("aria-invalid");
    }
    syncEventPickers(communityData, { areaPinId: record.areaPinId || "", placePinId: "" });
    renderEventRouteStops();
    setCommunityFeedback(eventFormFeedback, "", false);
    syncEventFormControls();
    eventTitle.focus();
  }

  function startEventDuplicate(record) {
    if (!record || communityBusy || !communityData) return;
    eventEditingKey = null;
    eventEditingId = null;
    eventDuplicatingFromId = record.id;
    eventDuplicatingFromTitle = (record.title || "").trim() || "Untitled event";
    clearEventRouteImportPreview({ clearInput: true, clearFeedback: true });
    eventTitle.value = record.title || "";
    eventDescription.value = record.description || "";
    eventStartsAt.value = "";
    eventEndsAt.value = "";
    eventTargetType.value = record.targetType === "route" ? "route" : "area";
    eventRouteStopIds = Array.isArray(record.routePinIds) ? record.routePinIds.map(id => String(id)) : [];
    const storedClues = Array.isArray(record.clues) ? record.clues : [];
    eventRouteClues = eventRouteStopIds.map((_, index) =>
      typeof storedClues[index] === "string" ? storedClues[index].slice(0, COMMUNITY_EVENT_CLUE_MAX) : "");
    eventHuntMode.checked = eventTargetType.value === "route" && Boolean(record.huntMode);
    eventSequentialClues.checked = record.sequentialClues !== false;
    for (const input of [eventTitle, eventDescription, eventStartsAt, eventEndsAt, eventAreaPinId, eventTargetType, eventRoutePlace]) {
      input.removeAttribute("aria-invalid");
    }
    syncEventPickers(communityData, { areaPinId: record.areaPinId || "", placePinId: "" });
    renderEventRouteStops();
    let missingWarning = "";
    if (eventTargetType.value === "area") {
      const areaId = String(record.areaPinId || "");
      const hasArea = Boolean(areaId) && (communityData.areas || []).some(item => String(item.id) === areaId && Number(item.radius) > 0);
      if (!hasArea) {
        missingWarning = "Original map area is missing or has no radius. Choose a valid area before saving.";
        eventAreaPinId.setAttribute("aria-invalid", "true");
      }
    } else {
      const validPlaces = new Set((communityData.places || []).map(item => String(item.id)));
      const missingCount = eventRouteStopIds.filter(id => !validPlaces.has(String(id))).length;
      if (missingCount > 0) {
        missingWarning = `${missingCount} missing place${missingCount === 1 ? "" : "s"} flagged below. Replace or remove missing stops before saving.`;
        eventRoutePlace.setAttribute("aria-invalid", "true");
      }
    }
    setCommunityFeedback(eventFormFeedback, missingWarning, Boolean(missingWarning));
    syncEventFormControls();
    if (typeof eventForm.scrollIntoView === "function") {
      const reduceMotion = typeof window.matchMedia === "function"
        && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      eventForm.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "nearest" });
    }
    try {
      eventStartsAt.focus({ preventScroll: true });
    } catch {
      eventStartsAt.focus();
    }
  }

  function setEventProgressCache(key, entry) {
    eventProgressCache.set(key, entry);
    eventProgressRevision += 1;
  }

  function abortEventProgressRequest(key) {
    const controller = eventProgressRequests.get(key);
    if (controller) {
      controller.abort();
      eventProgressRequests.delete(key);
    }
  }

  async function loadEventProgress(key) {
    const record = (communityData?.events || []).find(item => String(item.id) === String(key));
    if (!record) return;
    if (state.demoMode) {
      setEventProgressCache(key, { status: "loaded", data: demoEventTourProgress(key), error: "" });
      if (communityData) renderCommunityEvents(communityData);
      return;
    }
    abortEventProgressRequest(key);
    const session = state.session;
    const controller = new AbortController();
    eventProgressRequests.set(key, controller);
    setEventProgressCache(key, { status: "loading", data: null, error: "" });
    if (communityData) renderCommunityEvents(communityData);
    let entry = null;
    try {
      const response = await adminFetch(`/api/admin/tour-progress?eventId=${encodeURIComponent(key)}`, {
        signal: controller.signal,
      });
      const body = await response.json().catch(() => ({}));
      if (session !== state.session || eventProgressRequests.get(key) !== controller) return;
      eventProgressRequests.delete(key);
      if (!response.ok) {
        throw new Error(body.error || `Could not load tour progress (HTTP ${response.status}).`);
      }
      entry = { status: "loaded", data: normalizeTourProgress(body, key), error: "" };
    } catch (error) {
      if (session !== state.session || eventProgressRequests.get(key) !== controller) return;
      eventProgressRequests.delete(key);
      if (error?.name === "AbortError") return;
      const message = error instanceof TypeError
        ? "Network error. Could not load tour progress."
        : (error?.message || "Could not load tour progress.");
      entry = { status: "error", data: null, error: message };
    }
    if (!entry) return;
    setEventProgressCache(key, entry);
    if (communityData && state.session === session && eventProgressOpen.has(key)) {
      renderCommunityEvents(communityData);
    }
  }

  function toggleEventProgress(key) {
    if (eventProgressOpen.has(key)) {
      eventProgressOpen.delete(key);
      eventProgressRevision += 1;
      if (communityData) renderCommunityEvents(communityData);
      return;
    }
    eventProgressOpen.add(key);
    eventProgressRevision += 1;
    loadEventProgress(key);
  }

  function buildEventProgressPanel(key, displayTitle) {
    const panel = document.createElement("div");
    panel.dataset.eventProgressPanel = key;
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", `Tour progress for ${displayTitle}`);
    panel.style.flexBasis = "100%";
    panel.style.width = "100%";
    panel.style.borderTop = "1px solid var(--border)";
    panel.style.paddingTop = "8px";
    panel.style.display = "flex";
    panel.style.flexDirection = "column";
    panel.style.gap = "6px";

    const cache = eventProgressCache.get(key);
    if (!cache || cache.status === "loading") {
      const loading = document.createElement("div");
      loading.className = "meta-subtle";
      loading.textContent = "Loading tour progress…";
      panel.append(loading);
      return panel;
    }
    if (cache.status === "error") {
      const errorEl = document.createElement("div");
      errorEl.className = "ops-feedback error";
      errorEl.textContent = cache.error || "Could not load tour progress.";
      panel.append(errorEl);
      return panel;
    }
    const data = cache.data;
    const summary = document.createElement("div");
    summary.textContent = `${data.enrolledCount} enrolled · ${data.completedCount} completed · ${data.totalStops} stop${data.totalStops === 1 ? "" : "s"}`;
    summary.style.fontWeight = "600";
    panel.append(summary);
    if (!data.participants.length) {
      const empty = document.createElement("div");
      empty.className = "meta-subtle";
      empty.textContent = "No players enrolled yet.";
      panel.append(empty);
      return panel;
    }
    const list = document.createElement("ul");
    list.style.listStyle = "none";
    list.style.margin = "0";
    list.style.padding = "0";
    list.style.display = "flex";
    list.style.flexDirection = "column";
    list.style.gap = "8px";
    for (const participant of data.participants) {
      const row = document.createElement("li");
      row.style.display = "flex";
      row.style.flexDirection = "column";
      row.style.alignItems = "flex-start";
      row.style.justifyContent = "flex-start";
      row.style.gap = "2px";
      row.style.borderTop = "none";
      row.style.padding = "0";
      const head = document.createElement("div");
      head.style.display = "flex";
      head.style.flexWrap = "wrap";
      head.style.alignItems = "center";
      head.style.gap = "6px";
      const nameEl = document.createElement("strong");
      nameEl.textContent = participant.playerName || "Unknown player";
      const completed = participant.completedAt > 0;
      const badge = document.createElement("span");
      badge.className = "version-badge";
      badge.textContent = completed ? "Completed" : "In progress";
      badge.style.color = completed ? "var(--positive, #4ade80)" : "var(--info, #93c5fd)";
      badge.style.whiteSpace = "nowrap";
      head.append(nameEl, badge);
      const countEl = document.createElement("div");
      countEl.textContent = `${participant.checkedInCount} / ${participant.totalStops} stops`;
      const stopsEl = document.createElement("div");
      const names = participant.checkIns.map(checkIn => checkIn.pinName || checkIn.pinId || "Unknown stop");
      if (names.length) {
        stopsEl.textContent = "Checked in: " + names.join(", ");
      } else {
        stopsEl.className = "meta-subtle";
        stopsEl.textContent = "No check-ins yet.";
      }
      row.append(head, countEl, stopsEl);
      list.append(row);
    }
    panel.append(list);
    return panel;
  }

  function eventClueAt(item, index) {
    const clues = Array.isArray(item.clues) ? item.clues : [];
    const clue = clues[index];
    return typeof clue === "string" ? clue.trim() : "";
  }

  function eventStopNameForStage(data, item, index) {
    const stopIds = Array.isArray(item.routePinIds) ? item.routePinIds : [];
    const pinId = stopIds[index];
    if (pinId === undefined || pinId === null) return "";
    const pin = findEventPin(data, pinId);
    if (!pin) return `Missing pin (${String(pinId)})`;
    return (pin.name || "").trim() || `Pin ${String(pin.id)}`;
  }

  function fillHuntStageOutput(output, item, data, stage) {
    output.replaceChildren();
    const stopIds = Array.isArray(item.routePinIds) ? item.routePinIds : [];
    const stageCount = stopIds.length;
    if (!stageCount) {
      const empty = document.createElement("span");
      empty.className = "meta-subtle";
      empty.textContent = "No stages to preview yet.";
      output.append(empty);
      return;
    }
    const sequential = item.sequentialClues !== false;
    const current = Math.min(Math.max(1, Number(stage) || 1), stageCount);
    const list = document.createElement("div");
    list.className = "ms-stage-list";
    list.setAttribute("role", "list");
    const addStageRow = (index, completed, isCurrent, showClue) => {
      const row = document.createElement("div");
      row.className = "ms-stage-row" + (isCurrent ? " current" : "");
      row.setAttribute("role", "listitem");
      const mark = document.createElement("span");
      mark.className = "ms-stage-mark";
      mark.textContent = completed ? "[x]" : "[ ]";
      const title = document.createElement("strong");
      title.className = "ms-stage-title";
      const stopName = eventStopNameForStage(data, item, index);
      title.textContent = `Stage ${index + 1}${stopName ? ` · ${stopName}` : ""}`;
      row.append(mark, title);
      if (showClue) {
        const clueText = eventClueAt(item, index);
        const clue = document.createElement("span");
        clue.className = "ms-stage-clue";
        clue.textContent = clueText ? `Clue: ${clueText}` : "No clue authored for this stage.";
        row.append(clue);
      }
      list.append(row);
    };
    if (sequential) {
      const activeIndex = current - 1;
      for (let index = 0; index < activeIndex; index++) {
        addStageRow(index, true, false, false);
      }
      addStageRow(activeIndex, false, true, true);
      if (current < stageCount) {
        const hidden = document.createElement("div");
        hidden.className = "ms-stage-hidden-note";
        const remaining = stageCount - current;
        hidden.textContent = `${remaining} future stage${remaining === 1 ? "" : "s"} hidden until earlier stages are completed.`;
        list.append(hidden);
      }
    } else {
      const activeIndex = current - 1;
      for (let index = 0; index < stageCount; index++) {
        addStageRow(index, index < activeIndex, index === activeIndex, true);
      }
    }
    output.append(list);
  }

  function buildHuntStagePreview(item, data, key) {
    const stopCount = Array.isArray(item.routePinIds) ? item.routePinIds.length : 0;
    const wrapper = document.createElement("div");
    wrapper.className = "ms-hunt-preview";
    wrapper.dataset.eventStagePreview = key;
    if (!stopCount) {
      const empty = document.createElement("span");
      empty.className = "meta-subtle";
      empty.textContent = "No stages to preview yet.";
      wrapper.append(empty);
      return wrapper;
    }
    const current = Math.min(Math.max(1, Number(eventStagePreview.get(key)) || 1), stopCount);
    eventStagePreview.set(key, current);
    const head = document.createElement("div");
    head.className = "ms-hunt-preview-head";
    const label = document.createElement("label");
    label.className = "ms-preview-label";
    const labelText = document.createElement("span");
    labelText.textContent = "Preview stage";
    const select = document.createElement("select");
    select.className = "ms-preview-select";
    select.dataset.eventStageSelect = key;
    select.setAttribute("aria-label", `Preview stage 1 to ${stopCount} for ${item.title || "event"}`);
    for (let stage = 1; stage <= stopCount; stage++) {
      const option = document.createElement("option");
      option.value = String(stage);
      option.textContent = `Stage ${stage}`;
      if (stage === current) option.selected = true;
      select.append(option);
    }
    select.value = String(current);
    label.append(labelText, select);
    const modeNote = document.createElement("span");
    modeNote.className = "ms-hunt-mode-note";
    modeNote.textContent = item.sequentialClues !== false
      ? "Sequential preview · completed stages and the active clue only"
      : "Open preview · all clues are public";
    head.append(label, modeNote);
    const output = document.createElement("div");
    output.dataset.huntStageOutput = key;
    fillHuntStageOutput(output, item, data, current);
    wrapper.append(head, output);
    return wrapper;
  }

  function buildEventRecapControls(item, key, displayTitle, index) {
    const published = Boolean(item.recapPublished);
    const namesEnabled = published && Boolean(item.recapNamesEnabled);
    const group = document.createElement("div");
    group.dataset.eventRecapGroup = key;
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", `Event recap for ${displayTitle}`);

    const status = document.createElement("span");
    status.className = "meta-subtle";
    status.textContent = published
      ? (namesEnabled ? "Recap published · consenting names" : "Recap published · counts only")
      : "Recap not published";
    status.dataset.eventRecapStatus = key;
    group.append(status);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = published ? "action-btn" : "action-btn primary";
    toggle.textContent = published ? "Withdraw recap" : "Publish recap";
    toggle.dataset.eventAction = published ? "recapWithdraw" : "recapPublish";
    toggle.dataset.eventId = key;
    toggle.disabled = communityBusy;
    toggle.setAttribute("aria-label", `${published ? "Withdraw" : "Publish"} recap for ended event ${displayTitle}`);
    group.append(toggle);

    const hintId = `eventRecapNamesHint-${index}`;
    const namesLabel = document.createElement("label");
    const namesInput = document.createElement("input");
    namesInput.type = "checkbox";
    namesInput.checked = namesEnabled;
    namesInput.disabled = communityBusy || !published;
    namesInput.dataset.eventRecapNames = key;
    namesInput.setAttribute("aria-label", `Include consenting names in recap for event ${displayTitle}`);
    namesInput.setAttribute("aria-describedby", hintId);
    const namesText = document.createElement("span");
    const namesTitle = document.createElement("span");
    namesTitle.textContent = "Include consenting names";
    const namesHint = document.createElement("small");
    namesHint.id = hintId;
    namesHint.className = "meta-subtle";
    namesHint.textContent = published
      ? "Players can opt in with /tour share <event> and withdraw with /tour unshare <event>."
      : "Publish the recap to enable names. Players opt in with /tour share <event>.";
    namesText.append(namesTitle, namesHint);
    namesLabel.append(namesInput, namesText);
    group.append(namesLabel);
    return group;
  }

  function renderCommunityEvents(data) {
    const now = Date.now();
    const rowsData = (data.events || []).map(item => {
      const status = communityEventStatus(item, now);
      const destination = resolveEventDestination(item, data);
      const hunt = item.targetType === "route" && Boolean(item.huntMode);
      return { item, key: String(item.id), status, destination, hunt };
    });
    const signature = JSON.stringify([
      communityBusy,
      eventDeleteConfirmKey || "",
      eventProgressRevision,
      [...eventProgressOpen].sort(),
      rowsData.map(({ item, key, status, destination, hunt }) => [
        key, item.title, item.description, item.startsAt, item.endsAt,
        item.targetType, item.areaPinId, item.routePinIds, item.huntMode,
        item.sequentialClues, item.clues, item.publishedAt,
        item.cancelledAt, item.updatedAt, item.recapPublished, item.recapNamesEnabled,
        item.enrolledCount, item.completedCount,
        status, destination, hunt,
      ]),
    ]);
    if (signature === eventListSignature) return;
    eventListSignature = signature;

    const active = document.activeElement;
    let focus = null;
    if (active && eventList.contains(active)) {
      if (active.dataset?.eventAction) {
        focus = { action: active.dataset.eventAction, id: active.dataset.eventId || "" };
      } else if (active.dataset?.eventRecapNames) {
        focus = { action: "recapNames", id: active.dataset.eventRecapNames };
      }
    }

    const rows = rowsData.map(({ item, key, status, destination, hunt }, rowIndex) => {
      const row = document.createElement("li");
      const published = item.publishedAt > 0;
      const detail = document.createElement("div");
      detail.style.flex = "1 1 280px";
      detail.style.minWidth = "0";
      detail.style.display = "flex";
      detail.style.flexDirection = "column";
      detail.style.gap = "3px";

      const heading = document.createElement("div");
      heading.style.display = "flex";
      heading.style.alignItems = "center";
      heading.style.flexWrap = "wrap";
      heading.style.gap = "4px 8px";
      const displayTitle = item.title || "Untitled event";
      const titleEl = document.createElement("strong");
      titleEl.textContent = displayTitle;
      titleEl.style.overflowWrap = "anywhere";
      const statusPill = document.createElement("span");
      statusPill.className = "version-badge";
      statusPill.textContent = COMMUNITY_STATUS_LABELS[status] || status;
      statusPill.dataset.eventStatus = status;
      statusPill.style.color = COMMUNITY_STATUS_COLORS[status] || "";
      statusPill.style.whiteSpace = "nowrap";
      heading.append(titleEl, statusPill);
      if (hunt) {
        const huntBadge = document.createElement("span");
        huntBadge.className = "version-badge ms-hunt-badge";
        huntBadge.textContent = "Scavenger Hunt";
        huntBadge.style.whiteSpace = "nowrap";
        heading.append(huntBadge);
      }

      const timeEl = document.createElement("span");
      const endsText = item.endsAt > 0 ? `Ends ${formatEventTime(item.endsAt)}` : "No end time";
      timeEl.textContent = `Starts ${formatEventTime(item.startsAt)} · ${endsText}`;

      const destinationEl = document.createElement("span");
      if (hunt) {
        const stopCount = Array.isArray(item.routePinIds) ? item.routePinIds.length : 0;
        const missingStops = Number(destination?.missingStops) || 0;
        destinationEl.textContent = `Scavenger hunt · ${stopCount} stage${stopCount === 1 ? "" : "s"}`
          + (missingStops > 0 ? ` · ${missingStops} missing pin${missingStops === 1 ? "" : "s"}` : "")
          + " · checkpoints hidden from public map";
        if (missingStops > 0 || !destination?.available) destinationEl.style.color = "var(--caution, #fbbf24)";
      } else {
        destinationEl.textContent = describeEventDestination(destination);
        if (eventDestinationHasIssue(destination)) destinationEl.style.color = "var(--caution, #fbbf24)";
      }

      detail.append(heading, timeEl, destinationEl);
      if ((status === "draft" || status === "cancelled") && eventDestinationHasIssue(destination)) {
        const warningEl = document.createElement("span");
        warningEl.className = "event-missing-warning";
        warningEl.textContent = "Fix missing places before publishing.";
        detail.append(warningEl);
      }
      if (hunt) {
        const modeEl = document.createElement("span");
        modeEl.className = "ms-hunt-mode-note";
        modeEl.textContent = item.sequentialClues !== false
          ? "Sequential clues · players must complete each stage before the next clue unlocks"
          : "Open clues · all clues are revealed publicly and stages can be visited in any order";
        detail.append(modeEl);
      }
      if (published) {
        const countsEl = document.createElement("span");
        countsEl.textContent = `${item.enrolledCount} enrolled · ${item.completedCount} completed`;
        countsEl.dataset.eventCounts = key;
        detail.append(countsEl);
      }
      if (status === "ended") {
        detail.append(buildEventRecapControls(item, key, displayTitle, rowIndex));
      }
      if (item.description) {
        const descriptionEl = document.createElement("span");
        descriptionEl.style.display = "block";
        descriptionEl.style.whiteSpace = "pre-wrap";
        descriptionEl.textContent = item.description;
        detail.append(descriptionEl);
      }
      if (hunt) {
        detail.append(buildHuntStagePreview(item, data, key));
      }

      const actions = document.createElement("div");
      actions.className = "demo-scenario-actions";
      const addAction = (action, label, className, ariaLabel) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = className;
        button.textContent = label;
        button.dataset.eventAction = action;
        button.dataset.eventId = key;
        button.disabled = communityBusy;
        button.setAttribute("aria-label", ariaLabel);
        actions.append(button);
      };
      const cancelled = item.cancelledAt > 0;
      if (published && !cancelled) {
        addAction("edit", "Reschedule", "action-btn", `Reschedule event ${displayTitle}`);
      } else {
        addAction("edit", "Edit", "action-btn", `Edit event ${displayTitle}`);
      }
      if (status === "draft") {
        addAction("publish", "Publish", "action-btn primary", `Publish event ${displayTitle}`);
      } else if (status === "cancelled") {
        addAction("reopen", "Reopen", "action-btn primary", `Reopen event ${displayTitle}`);
      }
      if (published && !cancelled) {
        addAction("cancel", "Cancel", "action-btn", `Cancel event ${displayTitle}`);
      }
      if (published) {
        const open = eventProgressOpen.has(key);
        addAction("progress", open ? "Hide progress" : "View progress", "action-btn",
          `${open ? "Hide" : "View"} tour progress for event ${displayTitle}`);
        const progressBtn = actions.lastElementChild;
        if (progressBtn) progressBtn.setAttribute("aria-expanded", String(open));
      }
      addAction("copy", item.recapPublished ? "Copy recap link" : "Copy link", "action-btn", `Copy link for event ${displayTitle}`);
      addAction("duplicate", "Duplicate as draft", "action-btn", `Duplicate event ${displayTitle} as draft`);
      const confirming = eventDeleteConfirmKey === key;
      addAction("delete", confirming ? "Confirm delete" : "Delete", confirming ? "action-btn danger confirming" : "action-btn danger",
        confirming ? `Confirm delete event ${displayTitle}` : `Delete event ${displayTitle}`);
      row.append(detail, actions);
      if (published && eventProgressOpen.has(key)) {
        row.append(buildEventProgressPanel(key, displayTitle));
      }
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.className = "meta-subtle";
      empty.textContent = "No map events yet. Save a draft to get started.";
      rows.push(empty);
    }
    eventList.replaceChildren(...rows);
    eventCount.textContent = `${(data.events || []).length} / ${COMMUNITY_EVENT_MAX}`;

    if (focus) {
      const next = focus.action === "recapNames"
        ? [...eventList.querySelectorAll("input[data-event-recap-names]")].find(input =>
          input.dataset.eventRecapNames === focus.id)
        : [...eventList.querySelectorAll("button[data-event-action]")].find(button =>
          button.dataset.eventAction === focus.action && button.dataset.eventId === focus.id);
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
    const previousRevision = communityData?.clearPreview?.revision ?? null;
    const nextRevision = data?.clearPreview?.revision ?? null;
    if (communityData && previousRevision !== nextRevision) {
      communityClearAnnouncementSelection = new Set();
      communityClearProgressSelection = new Set();
      clearCommunityClearConfirm();
    }
    communityData = data;
    for (const key of [...eventProgressOpen]) {
      const record = data.events.find(item => String(item.id) === key);
      if (!record || !(record.publishedAt > 0)) {
        eventProgressOpen.delete(key);
        eventProgressCache.delete(key);
        abortEventProgressRequest(key);
      }
    }
    for (const key of [...eventProgressCache.keys()]) {
      if (!data.events.some(item => String(item.id) === key)) {
        eventProgressCache.delete(key);
        abortEventProgressRequest(key);
      }
    }
    eventProgressRevision += 1;
    if (communityDeleteConfirmKey && !data.announcements.some(item => String(item.id) === communityDeleteConfirmKey)) {
      clearCommunityDeleteConfirm();
    }
    if (eventDeleteConfirmKey && !data.events.some(item => String(item.id) === eventDeleteConfirmKey)) {
      clearEventDeleteConfirm();
    }
    for (const key of [...eventStagePreview.keys()]) {
      const record = data.events.find(item => String(item.id) === key);
      const stopCount = record ? (Array.isArray(record.routePinIds) ? record.routePinIds.length : 0) : 0;
      if (!record || !record.huntMode || stopCount <= 0) {
        eventStagePreview.delete(key);
      } else if (eventStagePreview.get(key) > stopCount) {
        eventStagePreview.set(key, stopCount);
      }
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
    syncEventPickers(data);
    renderEventRouteStops();
    renderCommunityEvents(data);
    renderFeaturedCollections(data);
    renderCommunityClear(data);
    syncCommunityFormControls();
    syncEventFormControls();
  }

  function syncCommunityBusyState() {
    if (communityData) {
      renderCommunityControls(communityData);
      renderCommunityAnnouncements(communityData);
      renderCommunityEvents(communityData);
      renderEventRouteStops();
      renderFeaturedCollections(communityData);
      renderCommunityClear(communityData);
    } else {
      communityEnabledToggle.disabled = true;
      renderHolidayModeControl(null);
      renderCommunityNotifications(null);
      communityFeaturedSave.disabled = true;
      renderCommunityClear(null);
    }
    syncCommunityFormControls();
    syncEventFormControls();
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
    clearEventDeleteConfirm();
    clearCommunityClearConfirm();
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
    if (communityRequest || communityBusy || !state.unlocked) return;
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
      if (state.demoMode) return;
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
        eventListSignature = "";
        const eventsUnavailable = document.createElement("li");
        eventsUnavailable.className = "meta-subtle";
        eventsUnavailable.textContent = "Map events unavailable.";
        eventList.replaceChildren(eventsUnavailable);
        renderCommunityStorageHealth({ storageHealth: null });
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
    clearEventDeleteConfirm();
    clearCommunityClearConfirm();
    communityClearAnnouncementSelection = new Set();
    communityClearProgressSelection = new Set();
    communityClearListSignature = "";
    communityBusy = false;
    communityData = null;
    communityListSignature = "";
    communityCollectionsSignature = "";
    communityFeaturedDirty = false;
    communityFeaturedSelection = new Set();
    communityStaleFeaturedCount = 0;
    eventListSignature = "";
    eventEditingKey = null;
    eventEditingId = null;
    eventDuplicatingFromId = null;
    eventDuplicatingFromTitle = "";
    eventRouteStopIds = [];
    eventRouteClues = [];
    eventStagePreview = new Map();
    demoCommunity = null;
    demoStorageScenario = "healthy";
    demoTourProgress = null;
    for (const controller of eventProgressRequests.values()) controller.abort();
    eventProgressRequests.clear();
    eventProgressOpen = new Set();
    eventProgressCache = new Map();
    eventProgressRevision = 0;
    resetCommunityForm();
    resetEventForm();
    setCommunityFeedback(communityFeedback, "", false);
    setCommunityFeedback(communityNotifyFeedback, "", false);
    setCommunityFeedback(communityListFeedback, "", false);
    setCommunityFeedback(communityFeaturedFeedback, "", false);
    setCommunityFeedback(communityClearFeedback, "", false);
    setCommunityFeedback(eventFormFeedback, "", false);
    setCommunityFeedback(eventListFeedback, "", false);
    renderCommunityNotifications(null);
    communityStorageDemoScenario.value = "healthy";
    renderCommunityStorageHealth(null);
    renderCommunityClear(null);
    communityCount.textContent = `0 / ${COMMUNITY_MAX_ANNOUNCEMENTS}`;
    communityFeaturedCount.textContent = `0 / ${COMMUNITY_MAX_FEATURED}`;
    eventCount.textContent = `0 / ${COMMUNITY_EVENT_MAX}`;
    communityCollections.replaceChildren();
    communityCollectionsNote.textContent = "";
    communityCollectionsNote.classList.remove("error");
    const loading = document.createElement("li");
    loading.className = "meta-subtle";
    loading.textContent = "Loading announcements…";
    communityList.replaceChildren(loading);
    const loadingEvents = document.createElement("li");
    loadingEvents.className = "meta-subtle";
    loadingEvents.textContent = "Loading map events…";
    eventList.replaceChildren(loadingEvents);
    communityEnabledToggle.disabled = true;
    communityEnabledToggle.textContent = "Off";
    communityEnabledToggle.setAttribute("aria-checked", "false");
    renderHolidayModeControl(null);
    setCommunityFeedback(holidayModeFeedback, "", false);
    communityFeaturedSave.disabled = true;
    clearCommunityLoadError();
    communityStatus.textContent = "Loading community settings…";
  }

  communityStorageDemoScenario.addEventListener("change", () => {
    if (!state.demoMode || !state.unlocked) return;
    const value = communityStorageDemoScenario.value;
    demoStorageScenario = value === "nearLimit" || value === "recovery" ? value : "healthy";
    const demo = ensureDemoCommunity();
    demo.storageHealth = createDemoStorageHealth(demoStorageScenario, Array.isArray(demo.events) ? demo.events.length : 0);
    communityData.storageHealth = demo.storageHealth;
    renderCommunityStorageHealth(communityData);
  });

  communityClearAnnouncementsList.addEventListener("change", onCommunityClearSelectionChange);
  communityClearProgressList.addEventListener("change", onCommunityClearSelectionChange);

  communityClearConfirm.addEventListener("click", async () => {
    if (!communityData || communityBusy) return;
    const preview = communityData.clearPreview;
    if (!preview || !preview.available || !preview.revision) return;
    const announcementIds = [...communityClearAnnouncementSelection];
    const progressEventIds = [...communityClearProgressSelection];
    const count = announcementIds.length + progressEventIds.length;
    if (count === 0) return;
    if (!communityClearConfirmArmed) {
      clearCommunityClearConfirm();
      communityClearConfirmArmed = true;
      communityClearConfirmTimer = setTimeout(() => {
        communityClearConfirmTimer = null;
        clearCommunityClearConfirm();
      }, 5000);
      syncCommunityClearSelection(communityData);
      return;
    }
    if (communityClearConfirmTimer) {
      clearTimeout(communityClearConfirmTimer);
      communityClearConfirmTimer = null;
    }
    communityClearConfirmArmed = false;
    communityClearAnnouncementSelection = new Set();
    communityClearProgressSelection = new Set();
    const action = {
      action: "clearRecords",
      revision: preview.revision,
      announcementIds,
      progressEventIds,
    };
    await performCommunityAction(action, `Cleared ${count} old records.`, communityClearFeedback);
  });

  communityEnabledToggle.addEventListener("click", async () => {
    if (!communityData || communityBusy) return;
    const next = !communityData.enabled;
    await performCommunityAction(
      { action: "setEnabled", enabled: next },
      next ? "Public Community panel enabled." : "Public Community panel disabled. Saved data remains private.",
      communityFeedback
    );
  });

  holidayModeToggle.addEventListener("click", async () => {
    if (!communityData || communityBusy) return;
    const next = !communityData.holidayMode;
    await performCommunityAction(
      { action: "setHolidayMode", enabled: next },
      next ? "Holiday Mode enabled." : "Holiday Mode disabled.",
      holidayModeFeedback
    );
  });

  async function onCommunityNotificationToggle() {
    if (!communityData || communityBusy) {
      if (communityData) renderCommunityNotifications(communityData);
      return;
    }
    await performCommunityAction(
      {
        action: "setNotifications",
        announcements: communityNotifyAnnouncements.checked,
        reminders: communityNotifyReminders.checked,
        cancellations: communityNotifyCancellations.checked,
      },
      "Discord event notification settings saved.",
      communityNotifyFeedback
    );
  }

  for (const checkbox of [communityNotifyAnnouncements, communityNotifyReminders, communityNotifyCancellations]) {
    checkbox.addEventListener("change", onCommunityNotificationToggle);
  }

  communityNotifyTest.addEventListener("click", async () => {
    if (!communityData || communityBusy) return;
    if (!state.demoMode && !communityData.notifications?.configured) {
      setCommunityFeedback(communityNotifyFeedback, "Discord webhook is not configured. Cannot queue a test notification.", true);
      return;
    }
    await performCommunityAction(
      { action: "testNotifications" },
      state.demoMode ? "Test notification simulated." : "Test notification queued.",
      communityNotifyFeedback
    );
  });

  communityDeliveryList.addEventListener("click", async event => {
    const button = event.target && event.target.closest ? event.target.closest("button[data-delivery-resend]") : null;
    if (!button || button.disabled || !state.unlocked || communityBusy || state.demoMode) return;
    const deliveryId = button.dataset.deliveryResend || "";
    const entry = communityData?.notifications?.delivery?.recent?.find(item => String(item.id) === deliveryId);
    if (!entry || entry.status !== "rejected" || entry.resendEligible !== true || !entry.id) return;
    if (!window.confirm(`Resend the failed notice${entry.label ? ` for "${entry.label}"` : ""}?`)) return;
    button.disabled = true;
    await performCommunityAction(
      { action: "resendEventNotice", deliveryId: entry.id },
      "Failed notice queued for resend.",
      communityNotifyFeedback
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

  eventForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!state.unlocked || communityBusy) return;
    if (!communityData) {
      setCommunityFeedback(eventFormFeedback, "Community settings are still loading or unavailable.", true);
      return;
    }
    const title = eventTitle.value.trim();
    const description = eventDescription.value.trim();
    const startsRaw = eventStartsAt.value.trim();
    const endsRaw = eventEndsAt.value.trim();
    const targetType = eventTargetType.value === "route" ? "route" : "area";
    const editing = eventEditingKey !== null;
    const markInvalid = input => {
      input.setAttribute("aria-invalid", "true");
      input.focus();
    };
    if (!title) {
      setCommunityFeedback(eventFormFeedback, "Enter a title for the event.", true);
      markInvalid(eventTitle);
      return;
    }
    if (title.length > COMMUNITY_EVENT_TITLE_MAX) {
      setCommunityFeedback(eventFormFeedback, `Title must be ${COMMUNITY_EVENT_TITLE_MAX} characters or fewer.`, true);
      markInvalid(eventTitle);
      return;
    }
    if (description.length > COMMUNITY_EVENT_DESCRIPTION_MAX) {
      setCommunityFeedback(eventFormFeedback, `Description must be ${COMMUNITY_EVENT_DESCRIPTION_MAX.toLocaleString()} characters or fewer.`, true);
      markInvalid(eventDescription);
      return;
    }
    if (!startsRaw) {
      setCommunityFeedback(eventFormFeedback, "Enter a start date and time for the event.", true);
      markInvalid(eventStartsAt);
      return;
    }
    const startsAt = new Date(startsRaw).getTime();
    if (!Number.isFinite(startsAt) || startsAt <= 0) {
      setCommunityFeedback(eventFormFeedback, "Enter a valid start date and time.", true);
      markInvalid(eventStartsAt);
      return;
    }
    if (startsAt > COMMUNITY_MAX_EXPIRY_MILLIS) {
      setCommunityFeedback(eventFormFeedback, "Start time is too far in the future.", true);
      markInvalid(eventStartsAt);
      return;
    }
    let endsAt = 0;
    if (endsRaw) {
      endsAt = new Date(endsRaw).getTime();
      if (!Number.isFinite(endsAt) || endsAt <= 0) {
        setCommunityFeedback(eventFormFeedback, "Enter a valid end date and time, or leave it blank.", true);
        markInvalid(eventEndsAt);
        return;
      }
      if (endsAt > COMMUNITY_MAX_EXPIRY_MILLIS) {
        setCommunityFeedback(eventFormFeedback, "End time is too far in the future.", true);
        markInvalid(eventEndsAt);
        return;
      }
      if (endsAt <= startsAt) {
        setCommunityFeedback(eventFormFeedback, "End time must be after the start time.", true);
        markInvalid(eventEndsAt);
        return;
      }
    }
    let areaPinId = "";
    let routePinIds = [];
    let huntMode = false;
    let sequentialClues = true;
    let clues = [];
    if (targetType === "area") {
      areaPinId = eventAreaPinId.value || "";
      const area = (communityData.areas || []).find(item => String(item.id) === areaPinId && Number(item.radius) > 0);
      if (!areaPinId || !area) {
        setCommunityFeedback(eventFormFeedback, "Choose a map area with a positive radius.", true);
        markInvalid(eventAreaPinId);
        return;
      }
    } else {
      routePinIds = [...eventRouteStopIds];
      if (routePinIds.length < COMMUNITY_EVENT_ROUTE_MIN || routePinIds.length > COMMUNITY_EVENT_ROUTE_MAX) {
        setCommunityFeedback(eventFormFeedback, `Add between ${COMMUNITY_EVENT_ROUTE_MIN} and ${COMMUNITY_EVENT_ROUTE_MAX} route stops.`, true);
        markInvalid(eventRoutePlace);
        return;
      }
      const validPlaces = new Set((communityData.places || []).map(item => String(item.id)));
      if (routePinIds.some(id => !validPlaces.has(id))) {
        setCommunityFeedback(eventFormFeedback, "Remove missing route stops before saving.", true);
        markInvalid(eventRoutePlace);
        return;
      }
      huntMode = Boolean(eventHuntMode.checked);
      if (huntMode) {
        sequentialClues = Boolean(eventSequentialClues.checked);
        for (let index = 0; index < routePinIds.length; index++) {
          const clue = String(eventRouteClues[index] ?? "").trim();
          if (clue.length > COMMUNITY_EVENT_CLUE_MAX) {
            setCommunityFeedback(eventFormFeedback, `Stage ${index + 1} clue must be ${COMMUNITY_EVENT_CLUE_MAX} characters or fewer.`, true);
            const clueInput = eventRouteStops.querySelector(`input[data-event-clue-index="${index}"]`);
            if (clueInput) {
              clueInput.setAttribute("aria-invalid", "true");
              clueInput.focus();
            }
            return;
          }
          clues.push(clue);
        }
      }
    }
    if (!editing && (communityData.events || []).length >= COMMUNITY_EVENT_MAX) {
      setCommunityFeedback(eventFormFeedback, `You can keep up to ${COMMUNITY_EVENT_MAX} map events. Delete one before creating another.`, true);
      return;
    }
    const action = {
      action: "saveEvent",
      title,
      description,
      startsAt,
      endsAt,
      targetType,
      huntMode,
      sequentialClues,
      clues,
    };
    if (targetType === "area") action.areaPinId = areaPinId;
    else action.routePinIds = routePinIds;
    if (editing) action.id = eventEditingId;
    const duplicating = !editing && eventDuplicatingFromId !== null;
    const success = editing
      ? "Map event updated."
      : duplicating
        ? "Duplicated event saved as a new draft."
        : "Event draft saved.";
    const ok = await performCommunityAction(action, success, eventFormFeedback);
    if (ok) resetEventForm({ clearFeedback: false });
  });

  eventCancelEditBtn.addEventListener("click", () => {
    if (communityBusy) return;
    resetEventForm();
    eventTitle.focus();
  });

  eventTargetType.addEventListener("change", () => {
    if (eventTargetType.value !== "route") eventHuntMode.checked = false;
    renderEventRouteStops();
    syncEventFormControls();
  });

  eventHuntMode.addEventListener("change", () => {
    if (!eventHuntMode.checked) eventSequentialClues.checked = true;
    setCommunityFeedback(eventFormFeedback, "", false);
    renderEventRouteStops();
    syncEventFormControls();
  });

  eventSequentialClues.addEventListener("change", () => {
    setCommunityFeedback(eventFormFeedback, "", false);
    syncEventFormControls();
  });

  eventRoutePlace.addEventListener("change", () => {
    syncEventFormControls();
  });

  if (eventRouteImportUrl) {
    eventRouteImportUrl.addEventListener("input", () => {
      eventRouteImportUrl.removeAttribute("aria-invalid");
      if (pendingImportedRoute) {
        clearEventRouteImportPreview({ clearInput: false, clearFeedback: true });
        syncEventFormControls();
      }
    });
    eventRouteImportUrl.addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();
        previewEventRouteImport();
      }
    });
  }

  if (eventRouteImportBtn) {
    eventRouteImportBtn.addEventListener("click", () => {
      previewEventRouteImport();
    });
  }

  if (eventRouteImportApplyBtn) {
    eventRouteImportApplyBtn.addEventListener("click", () => {
      if (!state.unlocked || communityBusy || !communityData || !pendingImportedRoute?.length) return;
      const totalStops = pendingImportedRoute.length;
      const placeById = new Map((communityData.places || []).map(p => [String(p.id), p]));
      const missingStops = [];
      const validatedIds = [];
      for (let i = 0; i < totalStops; i++) {
        const id = String(pendingImportedRoute[i]?.id || "").trim();
        if (!id || !placeById.has(id)) missingStops.push(i + 1);
        else validatedIds.push(id);
      }
      if (missingStops.length > 0) {
        clearEventRouteImportPreview({ clearInput: false, clearFeedback: false });
        if (eventRouteImportUrl) eventRouteImportUrl.setAttribute("aria-invalid", "true");
        setCommunityFeedback(
          eventRouteImportFeedback,
          `Cannot apply route: ${missingStops.length} of ${totalStops} ${missingStops.length === 1 ? "stop is" : "stops are"} no longer available in this world (stop ${missingStops.join(", ")}). Preview again after updating the map.`,
          true
        );
        syncEventFormControls();
        return;
      }
      eventTargetType.value = "route";
      eventRouteStopIds = validatedIds;
      eventRouteClues = eventRouteStopIds.map(() => "");
      eventHuntMode.checked = false;
      eventSequentialClues.checked = true;
      eventRoutePlace.removeAttribute("aria-invalid");
      clearEventRouteImportPreview({ clearInput: true, clearFeedback: false });
      renderEventRouteStops();
      syncEventFormControls();
      const message = `Imported ${eventRouteStopIds.length} route stops into the draft. Enter a title and start time, then save as draft and publish explicitly.`;
      setCommunityFeedback(eventRouteImportFeedback, message, false);
      setCommunityFeedback(eventFormFeedback, message, false);
      if (!eventTitle.value.trim()) eventTitle.focus();
      else eventStartsAt.focus();
    });
  }

  if (eventRouteImportClearBtn) {
    eventRouteImportClearBtn.addEventListener("click", () => {
      clearEventRouteImportPreview({ clearInput: true, clearFeedback: true });
      syncEventFormControls();
      if (eventRouteImportUrl) eventRouteImportUrl.focus();
    });
  }

  eventRouteAddBtn.addEventListener("click", () => {
    if (communityBusy || !communityData) return;
    const placeId = eventRoutePlace.value || "";
    if (!placeId) return;
    const valid = (communityData.places || []).some(item => String(item.id) === placeId);
    if (!valid) {
      setCommunityFeedback(eventFormFeedback, "Choose an existing map place to add.", true);
      eventRoutePlace.focus();
      return;
    }
    if (eventRouteStopIds.length >= COMMUNITY_EVENT_ROUTE_MAX) {
      setCommunityFeedback(eventFormFeedback, `A route can have up to ${COMMUNITY_EVENT_ROUTE_MAX} stops.`, true);
      return;
    }
    eventRouteStopIds.push(String(placeId));
    eventRouteClues.push("");
    eventRoutePlace.value = "";
    setCommunityFeedback(eventFormFeedback, "", false);
    renderEventRouteStops();
    syncEventFormControls();
    eventRoutePlace.focus();
  });

  eventRouteStops.addEventListener("click", event => {
    const button = event.target && event.target.closest
      ? event.target.closest("button[data-event-stop-action]")
      : null;
    if (!button || !eventRouteStops.contains(button) || button.disabled || communityBusy) return;
    const index = Number(button.dataset.eventStopIndex);
    if (!Number.isInteger(index) || index < 0 || index >= eventRouteStopIds.length) return;
    const action = button.dataset.eventStopAction;
    if (action === "up") {
      if (index <= 0) return;
      [eventRouteStopIds[index - 1], eventRouteStopIds[index]] = [eventRouteStopIds[index], eventRouteStopIds[index - 1]];
      while (eventRouteClues.length <= index) eventRouteClues.push("");
      [eventRouteClues[index - 1], eventRouteClues[index]] = [eventRouteClues[index], eventRouteClues[index - 1]];
    } else if (action === "down") {
      if (index >= eventRouteStopIds.length - 1) return;
      [eventRouteStopIds[index + 1], eventRouteStopIds[index]] = [eventRouteStopIds[index], eventRouteStopIds[index + 1]];
      while (eventRouteClues.length <= index + 1) eventRouteClues.push("");
      [eventRouteClues[index + 1], eventRouteClues[index]] = [eventRouteClues[index], eventRouteClues[index + 1]];
    } else if (action === "remove") {
      eventRouteStopIds.splice(index, 1);
      if (index < eventRouteClues.length) eventRouteClues.splice(index, 1);
    } else {
      return;
    }
    setCommunityFeedback(eventFormFeedback, "", false);
    renderEventRouteStops();
    syncEventFormControls();
  });

  eventList.addEventListener("change", event => {
    const select = event.target && event.target.closest
      ? event.target.closest("select[data-event-stage-select]")
      : null;
    if (!select || !eventList.contains(select) || !communityData) return;
    const key = select.dataset.eventStageSelect || "";
    const record = findCommunityEvent(key);
    if (!record || !record.huntMode) return;
    const stopCount = Array.isArray(record.routePinIds) ? record.routePinIds.length : 0;
    if (!stopCount) return;
    const stage = Math.min(Math.max(1, Number(select.value) || 1), stopCount);
    eventStagePreview.set(key, stage);
    const preview = select.closest("[data-event-stage-preview]");
    const output = preview ? preview.querySelector("[data-hunt-stage-output]") : null;
    if (output) fillHuntStageOutput(output, record, communityData, stage);
  });

  eventList.addEventListener("change", async event => {
    const checkbox = event.target && event.target.closest
      ? event.target.closest("input[data-event-recap-names]")
      : null;
    if (!checkbox || !eventList.contains(checkbox)) return;
    if (!communityData || communityBusy) {
      if (communityData) renderCommunityEvents(communityData);
      return;
    }
    const key = checkbox.dataset.eventRecapNames || "";
    const record = findCommunityEvent(key);
    if (!record) {
      setCommunityFeedback(eventListFeedback, "That map event no longer exists.", true);
      return;
    }
    if (communityEventStatus(record, Date.now()) !== "ended" || !record.recapPublished) {
      setCommunityFeedback(eventListFeedback, "Only published recaps for ended events can include consenting names.", true);
      renderCommunityEvents(communityData);
      return;
    }
    const recapNamesEnabled = checkbox.checked;
    await performCommunityAction(
      { action: "setRecap", id: record.id, recapPublished: true, recapNamesEnabled },
      recapNamesEnabled ? "Consenting names included in event recap." : "Event recap now shows counts only.",
      eventListFeedback
    );
  });

  for (const input of [eventTitle, eventDescription, eventStartsAt, eventEndsAt, eventTargetType, eventAreaPinId, eventRoutePlace]) {
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
    input.addEventListener("change", () => input.removeAttribute("aria-invalid"));
  }

  eventList.addEventListener("click", async event => {
    const button = event.target && event.target.closest
      ? event.target.closest("button[data-event-action]")
      : null;
    if (!button || !eventList.contains(button) || button.disabled || communityBusy) return;
    const action = button.dataset.eventAction;
    const key = button.dataset.eventId || "";
    const record = findCommunityEvent(key);
    if (!record) {
      setCommunityFeedback(eventListFeedback, "That map event no longer exists.", true);
      return;
    }
    if (action === "progress") {
      clearEventDeleteConfirm();
      toggleEventProgress(key);
      return;
    }
    if (action === "copy") {
      const link = buildEventLink(record.id);
      const copied = await copyEventLinkText(link);
      if (copied) setCommunityFeedback(eventListFeedback, "Event link copied.", false);
      return;
    }
    if (action === "edit") {
      const hadDeleteConfirm = eventDeleteConfirmKey !== null;
      clearEventDeleteConfirm();
      if (hadDeleteConfirm && communityData) renderCommunityEvents(communityData);
      setCommunityFeedback(eventListFeedback, "", false);
      startEventEdit(record);
      return;
    }
    if (action === "duplicate") {
      const hadDeleteConfirm = eventDeleteConfirmKey !== null;
      clearEventDeleteConfirm();
      if (hadDeleteConfirm && communityData) renderCommunityEvents(communityData);
      setCommunityFeedback(eventListFeedback, "", false);
      startEventDuplicate(record);
      return;
    }
    if (action === "delete") {
      if (eventDeleteConfirmKey !== key) {
        clearEventDeleteConfirm();
        eventDeleteConfirmKey = key;
        eventDeleteConfirmTimer = setTimeout(() => {
          eventDeleteConfirmTimer = null;
          eventDeleteConfirmKey = null;
          if (communityData) renderCommunityEvents(communityData);
        }, 4000);
        setCommunityFeedback(eventListFeedback, "Click Confirm delete to remove this event.", false);
        if (communityData) renderCommunityEvents(communityData);
        return;
      }
      clearEventDeleteConfirm();
      const ok = await performCommunityAction(
        { action: "deleteEvent", id: record.id },
        "Event deleted.",
        eventListFeedback
      );
      if (ok && eventEditingKey === key) resetEventForm();
      return;
    }
    clearEventDeleteConfirm();
    if (action === "recapPublish" || action === "recapWithdraw") {
      if (communityEventStatus(record, Date.now()) !== "ended") {
        setCommunityFeedback(eventListFeedback, "Only ended events are eligible for a recap.", true);
        if (communityData) renderCommunityEvents(communityData);
        return;
      }
      const publish = action === "recapPublish";
      await performCommunityAction(
        { action: "setRecap", id: record.id, recapPublished: publish, recapNamesEnabled: false },
        publish ? "Event recap published." : "Event recap withdrawn.",
        eventListFeedback
      );
    } else if (action === "publish") {
      if (eventDestinationHasIssue(resolveEventDestination(record, communityData))) {
        setCommunityFeedback(eventListFeedback, "Fix missing places before publishing this event.", true);
        return;
      }
      await performCommunityAction(
        { action: "publishEvent", id: record.id },
        "Event published.",
        eventListFeedback
      );
    } else if (action === "reopen") {
      if (eventDestinationHasIssue(resolveEventDestination(record, communityData))) {
        setCommunityFeedback(eventListFeedback, "Fix missing places before publishing this event.", true);
        return;
      }
      await performCommunityAction(
        { action: "publishEvent", id: record.id },
        "Event reopened.",
        eventListFeedback
      );
    } else if (action === "cancel") {
      await performCommunityAction(
        { action: "cancelEvent", id: record.id },
        "Event cancelled. Reopen it to restore it to the schedule.",
        eventListFeedback
      );
    }
  });

  // Player access: recent players, multi-state block buttons, whitelist and blacklist
  let accessData = null;
  let accessRequest = null;
  let accessLastRefresh = 0;
  let accessBusy = false;
  let accessLoadError = false;
  let recentPlayersSignature = "";
  let demoAccessData = null;
  const blockVisuals = new Map();
  const blockSettleTimers = new Set();

  function normalizeAccessData(raw) {
    const toText = value => typeof value === "string" ? value : String(value ?? "");
    const toNumber = value => {
      const number = Number(value);
      return Number.isFinite(number) ? number : 0;
    };
    const whitelist = Array.isArray(raw?.whitelist) ? raw.whitelist
      .filter(item => item && typeof item === "object")
      .map(item => ({
        name: toText(item.name),
        uuid: toText(item.uuid),
      })) : [];
    const blacklist = Array.isArray(raw?.blacklist) ? raw.blacklist
      .filter(item => item && typeof item === "object")
      .map(item => ({
        name: toText(item.name),
        uuid: toText(item.uuid),
        reason: toText(item.reason),
      })) : [];
    const recentPlayers = Array.isArray(raw?.recentPlayers) ? raw.recentPlayers
      .filter(item => item && typeof item === "object")
      .map(item => ({
        name: toText(item.name),
        uuid: toText(item.uuid),
        online: Boolean(item.online),
        lastSeen: toNumber(item.lastSeen),
        dimension: toText(item.dimension) || "minecraft:overworld",
        whitelisted: Boolean(item.whitelisted),
        blacklisted: Boolean(item.blacklisted),
      })) : [];
    return {
      whitelistEnabled: Boolean(raw?.whitelistEnabled),
      whitelist,
      blacklist,
      recentPlayers,
    };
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

  async function sendAccessAction(action) {
    if (state.demoMode) {
      return normalizeAccessData(demoAccessAction(action));
    }
    const response = await adminFetch("/api/admin/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(body.error || `Player access update failed (HTTP ${response.status}).`);
    }
    return normalizeAccessData(body);
  }

  function blockKeyFor(entry) {
    const uuid = String(entry?.uuid || "").trim().toLowerCase();
    if (uuid) return `uuid:${uuid}`;
    return `name:${String(entry?.name || "").trim().toLowerCase()}`;
  }

  function isPlayerBlacklisted(player, data = accessData) {
    if (!player) return false;
    if (player.blacklisted) return true;
    if (!data || !Array.isArray(data.blacklist)) return false;
    return data.blacklist.some(item => accessEntryMatches(item, player.name, player.uuid));
  }

  function setAccessFeedback(element, message, isError) {
    if (!element) return;
    element.textContent = message || "";
    element.classList.toggle("error", Boolean(isError));
  }

  function setAccessListMessage(list, message) {
    if (!list) return;
    const item = document.createElement("li");
    item.className = "meta-subtle";
    item.textContent = message;
    list.replaceChildren(item);
  }

  function createShieldIcon(kind) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const addPath = d => {
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", d);
      svg.append(path);
    };
    addPath("M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z");
    if (kind === "check") addPath("m9 12 2 2 4-4");
    else {
      addPath("M12 8v4");
      addPath("M12 16h.01");
    }
    const icon = document.createElement("span");
    icon.className = "ms-icon";
    icon.append(svg);
    return icon;
  }

  function createBlockSpinner() {
    const spinner = document.createElement("span");
    spinner.className = "ms-spinner";
    spinner.setAttribute("aria-hidden", "true");
    for (let index = 0; index < 12; index++) {
      const bar = document.createElement("i");
      bar.style.transform = `rotate(${index * 30}deg)`;
      bar.style.animationDelay = `${-0.075 * index}s`;
      spinner.append(bar);
    }
    return spinner;
  }

  function applyBlockButton(button, visual, playerName, animate = false) {
    const phase = visual && (visual.phase === "loading" || visual.phase === "done") ? visual.phase : "idle";
    const blocked = Boolean(visual?.blocked);
    const pendingBlocked = Boolean(visual?.pendingBlocked);
    const visualKey = phase + "|" + blocked + "|" + (pendingBlocked ? 1 : 0);
    if (button.dataset.visualKey === visualKey) return;
    const previousKey = button.dataset.visualKey;
    button.dataset.visualKey = visualKey;
    let label;
    let icon;
    if (phase === "loading") {
      label = pendingBlocked ? "Blocking…" : "Unblocking…";
      icon = createBlockSpinner();
    } else if (phase === "done") {
      label = blocked ? "Blocked" : "Unblocked";
      icon = createShieldIcon("check");
    } else {
      label = blocked ? "Unblock" : "Block";
      icon = createShieldIcon("alert");
    }
    const content = document.createElement("span");
    content.className = "ms-block-content";
    if (animate && previousKey) content.classList.add("ms-enter");
    const labelEl = document.createElement("span");
    labelEl.className = "ms-block-label";
    labelEl.textContent = label;
    content.append(icon, labelEl);
    button.dataset.state = phase;
    button.dataset.blocked = String(blocked);
    button.disabled = phase !== "idle";
    button.setAttribute("aria-busy", String(phase === "loading"));
    const safeName = playerName || "player";
    const ariaLabel = phase === "loading"
      ? `${pendingBlocked ? "Blocking" : "Unblocking"} ${safeName}`
      : phase === "done"
        ? `${blocked ? "Blocked" : "Unblocked"} ${safeName}`
        : blocked ? `Unblock ${safeName}` : `Block ${safeName}`;
    button.setAttribute("aria-label", ariaLabel);
    button.replaceChildren(content);
  }

  function formatAccessTime(ms) {
    return formatCommunityTime(ms);
  }

  function renderAccessControls(data) {
    const loaded = Boolean(data);
    whitelistEnabledToggle.disabled = !loaded || accessBusy;
    const enabled = loaded && Boolean(data.whitelistEnabled);
    whitelistEnabledToggle.textContent = enabled ? "On" : "Off";
    whitelistEnabledToggle.setAttribute("aria-checked", String(enabled));
    whitelistAddBtn.disabled = !loaded || accessBusy;
    blacklistAddBtn.disabled = !loaded || accessBusy;
  }

  function createRecentPlayerRow(player, data, key) {
    const item = document.createElement("li");
    item.className = "ms-player-item";
    item.dataset.playerKey = key;
    const avatar = document.createElement("span");
    avatar.className = "ms-avatar";
    avatar.setAttribute("aria-hidden", "true");
    const info = document.createElement("div");
    info.className = "ms-player-info";
    const nameRow = document.createElement("div");
    nameRow.className = "ms-player-name-row";
    const nameEl = document.createElement("strong");
    nameEl.className = "ms-player-name";
    nameRow.append(nameEl);
    const meta = document.createElement("span");
    meta.className = "ms-player-meta";
    info.append(nameRow, meta);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ms-block-btn";
    item.append(avatar, info, button);
    updateRecentPlayerRow(item, player, data, key, false);
    return item;
  }

  function updateRecentPlayerRow(item, player, data, key, animate) {
    const nameText = String(player.name || "").trim();
    const initial = (nameText[0] || "?").toUpperCase();
    const avatar = item.querySelector(".ms-avatar");
    if (avatar && avatar.textContent !== initial) avatar.textContent = initial;
    const nameRow = item.querySelector(".ms-player-name-row");
    const nameEl = item.querySelector(".ms-player-name");
    const displayName = player.name || "Unknown player";
    if (nameEl && nameEl.textContent !== displayName) nameEl.textContent = displayName;
    const blocked = isPlayerBlacklisted(player, data);
    const desiredBadges = [
      {
        className: "ms-status-badge" + (player.online ? " online" : ""),
        text: player.online ? "Online" : `Last seen ${formatAccessTime(player.lastSeen)}`,
      },
    ];
    if (player.whitelisted) desiredBadges.push({ className: "ms-status-badge", text: "Whitelisted" });
    if (blocked) desiredBadges.push({ className: "ms-status-badge ban", text: "Blocked" });
    if (nameRow) {
      const currentBadges = [...nameRow.querySelectorAll(".ms-status-badge")];
      const unchanged = currentBadges.length === desiredBadges.length
        && desiredBadges.every((desired, index) =>
          currentBadges[index].className === desired.className
          && currentBadges[index].textContent === desired.text);
      if (!unchanged) {
        for (const badge of currentBadges) badge.remove();
        for (const desired of desiredBadges) {
          const badge = document.createElement("span");
          badge.className = desired.className;
          badge.textContent = desired.text;
          nameRow.append(badge);
        }
      }
    }
    const meta = item.querySelector(".ms-player-meta");
    const dimensionLabel = formatDimName(player.dimension || "minecraft:overworld");
    if (meta && meta.textContent !== dimensionLabel) meta.textContent = dimensionLabel;
    const button = item.querySelector("button.ms-block-btn");
    if (button) {
      const playerName = player.name || "";
      const playerUuid = player.uuid || "";
      if (button.dataset.blockKey !== key) button.dataset.blockKey = key;
      if (button.dataset.playerName !== playerName) button.dataset.playerName = playerName;
      if (button.dataset.playerUuid !== playerUuid) button.dataset.playerUuid = playerUuid;
      const visual = blockVisuals.get(key) || { phase: "idle", blocked };
      applyBlockButton(button, visual, playerName || "player", animate);
    }
  }

  function renderRecentPlayersList(data) {
    const players = Array.isArray(data?.recentPlayers) ? data.recentPlayers : [];
    recentPlayersCount.textContent = `${players.length} recent`;
    const signature = JSON.stringify([
      accessBusy,
      players.map(player => [
        blockKeyFor(player), player.name, player.uuid, player.online, player.lastSeen,
        player.dimension, player.whitelisted, isPlayerBlacklisted(player, data),
      ]),
      [...blockVisuals.entries()].map(([key, visual]) => [key, visual.phase, visual.blocked, visual.pendingBlocked]),
    ]);
    if (signature === recentPlayersSignature) return;
    recentPlayersSignature = signature;
    const existingByKey = new Map();
    for (const child of [...recentPlayersList.children]) {
      if (child.dataset && child.dataset.playerKey) existingByKey.set(child.dataset.playerKey, child);
    }
    const rows = [];
    for (const player of players) {
      const key = blockKeyFor(player);
      let item = existingByKey.get(key);
      if (item) {
        existingByKey.delete(key);
        updateRecentPlayerRow(item, player, data, key, true);
      } else {
        item = createRecentPlayerRow(player, data, key);
      }
      rows.push(item);
    }
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.className = "meta-subtle";
      empty.textContent = "No recent players yet.";
      const current = recentPlayersList.children.length === 1 ? recentPlayersList.firstElementChild : null;
      if (!current || current.dataset?.playerKey || current.className !== empty.className || current.textContent !== empty.textContent) {
        recentPlayersList.replaceChildren(empty);
      }
      return;
    }
    const desired = new Set(rows);
    for (const child of [...recentPlayersList.children]) {
      if (!desired.has(child)) child.remove();
    }
    let cursor = recentPlayersList.firstElementChild;
    for (const row of rows) {
      if (cursor === row) {
        cursor = cursor.nextElementSibling;
      } else {
        recentPlayersList.insertBefore(row, cursor);
      }
    }
  }

  function renderWhitelistList(data) {
    const entries = Array.isArray(data?.whitelist) ? data.whitelist : [];
    whitelistCount.textContent = `${entries.length} whitelisted`;
    const rows = entries.map(entry => {
      const item = document.createElement("li");
      const info = document.createElement("div");
      info.className = "ms-list-info";
      const nameEl = document.createElement("strong");
      nameEl.textContent = entry.name || "Unknown player";
      info.append(nameEl);
      if (entry.uuid) {
        const uuidEl = document.createElement("span");
        uuidEl.textContent = entry.uuid;
        info.append(uuidEl);
      }
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "action-btn";
      remove.textContent = "Remove";
      remove.disabled = accessBusy;
      remove.dataset.accessAction = "whitelistRemove";
      remove.dataset.name = entry.name || "";
      remove.dataset.uuid = entry.uuid || "";
      remove.setAttribute("aria-label", `Remove ${entry.name || "player"} from whitelist`);
      item.append(info, remove);
      return item;
    });
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.className = "meta-subtle";
      empty.textContent = "No whitelisted players.";
      rows.push(empty);
    }
    whitelistList.replaceChildren(...rows);
  }

  function renderBlacklistList(data) {
    const entries = Array.isArray(data?.blacklist) ? data.blacklist : [];
    blacklistCount.textContent = `${entries.length} blocked`;
    const rows = entries.map(entry => {
      const item = document.createElement("li");
      const info = document.createElement("div");
      info.className = "ms-list-info";
      const nameEl = document.createElement("strong");
      nameEl.textContent = entry.name || "Unknown player";
      const reasonEl = document.createElement("span");
      reasonEl.textContent = `Reason: ${entry.reason || ACCESS_DEFAULT_BLOCK_REASON}`;
      info.append(nameEl, reasonEl);
      if (entry.uuid) {
        const uuidEl = document.createElement("span");
        uuidEl.textContent = entry.uuid;
        info.append(uuidEl);
      }
      const unblock = document.createElement("button");
      unblock.type = "button";
      unblock.className = "action-btn";
      unblock.textContent = "Unblock";
      unblock.disabled = accessBusy;
      unblock.dataset.accessAction = "blacklistRemove";
      unblock.dataset.name = entry.name || "";
      unblock.dataset.uuid = entry.uuid || "";
      unblock.setAttribute("aria-label", `Unblock ${entry.name || "player"}`);
      item.append(info, unblock);
      return item;
    });
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.className = "meta-subtle";
      empty.textContent = "No blacklisted players.";
      rows.push(empty);
    }
    blacklistList.replaceChildren(...rows);
  }

  function renderAccessData(data) {
    renderAccessControls(data);
    renderRecentPlayersList(data);
    renderWhitelistList(data);
    renderBlacklistList(data);
  }

  function applyAccessData(data) {
    accessData = data;
    renderAccessData(data);
  }

  async function refreshAccessAdmin(force = false) {
    if (!state.unlocked) return;
    if (state.view !== "players" && !force) return;
    if (accessBusy) return;
    if (state.demoMode) {
      applyAccessData(normalizeAccessData(ensureDemoAccessData()));
      return;
    }
    if (!state.token) return;
    if (!force && Date.now() - accessLastRefresh < ACCESS_REFRESH_MS) return;
    if (accessRequest) return;
    const session = state.session;
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 8000);
    accessRequest = request;
    accessLastRefresh = Date.now();
    try {
      const response = await adminFetch("/api/admin/access", { signal: request.signal });
      const body = await response.json().catch(() => ({}));
      if (request.signal.aborted || session !== state.session) return;
      if (!response.ok) {
        throw new Error(body.error || `Could not load player access settings (HTTP ${response.status}).`);
      }
      if (accessLoadError) {
        accessLoadError = false;
        setAccessFeedback(accessFeedback, "", false);
        setAccessFeedback(recentPlayersFeedback, "", false);
      }
      applyAccessData(normalizeAccessData(body));
    } catch (error) {
      if (accessRequest !== request || session !== state.session) return;
      const message = error instanceof TypeError
        ? "Network error while loading player access settings. Retrying…"
        : request.signal.aborted
          ? "Player access request timed out. Retrying…"
          : (error?.message || "Could not load player access settings.");
      accessLoadError = true;
      setAccessFeedback(accessData ? accessFeedback : recentPlayersFeedback, message, true);
      if (!accessData) {
        recentPlayersCount.textContent = "0 recent";
        whitelistCount.textContent = "0 whitelisted";
        blacklistCount.textContent = "0 blocked";
        setAccessListMessage(recentPlayersList, "Recent players unavailable.");
        setAccessListMessage(whitelistList, "Whitelist unavailable.");
        setAccessListMessage(blacklistList, "Blacklist unavailable.");
      }
    } finally {
      clearTimeout(timeout);
      if (accessRequest === request) accessRequest = null;
    }
  }

  async function performAccessMutation(action, successMessage, feedbackElement) {
    if (!state.unlocked || accessBusy || !accessData) return false;
    const session = state.session;
    accessBusy = true;
    setAccessFeedback(feedbackElement, state.demoMode ? "Updating demo…" : "Saving…", false);
    renderAccessData(accessData);
    try {
      const data = await sendAccessAction(action);
      if (session !== state.session) return false;
      accessData = data;
      renderAccessData(data);
      const message = state.demoMode ? `${successMessage} Demo only · Server unchanged.` : successMessage;
      setAccessFeedback(feedbackElement, message, false);
      return true;
    } catch (error) {
      if (session !== state.session) return false;
      const message = error instanceof TypeError
        ? "Network error. Could not reach the server."
        : (error?.message || "Could not update player access.");
      setAccessFeedback(feedbackElement, message, true);
      if (accessData) renderAccessData(accessData);
      return false;
    } finally {
      if (session === state.session) {
        accessBusy = false;
        if (accessData) renderAccessData(accessData);
      }
    }
  }

  async function handleBlockButtonClick(button) {
    if (!state.unlocked || !accessData) return;
    const key = button.dataset.blockKey || "";
    const player = (accessData.recentPlayers || []).find(item => blockKeyFor(item) === key);
    if (!player) return;
    const existing = blockVisuals.get(key);
    if (existing && existing.phase !== "idle") return;
    const currentBlocked = isPlayerBlacklisted(player);
    const targetBlocked = !currentBlocked;
    const loadingVisual = { phase: "loading", blocked: currentBlocked, pendingBlocked: targetBlocked };
    blockVisuals.set(key, loadingVisual);
    applyBlockButton(button, loadingVisual, player.name || "player", true);
    const session = state.session;
    setAccessFeedback(recentPlayersFeedback, targetBlocked ? `Blocking ${player.name || "player"}…` : `Unblocking ${player.name || "player"}…`, false);
    try {
      const action = targetBlocked
        ? { action: "blacklistAdd", name: player.name || "", reason: ACCESS_DEFAULT_BLOCK_REASON }
        : { action: "blacklistRemove", name: player.name || "" };
      if (player.uuid) action.uuid = player.uuid;
      const data = await sendAccessAction(action);
      if (session !== state.session) return;
      accessData = data;
      blockVisuals.set(key, { phase: "done", blocked: targetBlocked });
      renderAccessData(data);
      const verb = targetBlocked ? "Blocked" : "Unblocked";
      const shownName = player.name || "player";
      const message = state.demoMode
        ? `${verb} ${shownName}. Demo only · Server unchanged.`
        : `${verb} ${shownName}.`;
      setAccessFeedback(recentPlayersFeedback, message, false);
      const timer = setTimeout(() => {
        blockSettleTimers.delete(timer);
        if (session !== state.session) return;
        const visual = blockVisuals.get(key);
        if (!visual || visual.phase !== "done") return;
        blockVisuals.delete(key);
        if (accessData) renderAccessData(accessData);
      }, BLOCK_SUCCESS_SETTLE_MS);
      blockSettleTimers.add(timer);
    } catch (error) {
      if (session !== state.session) return;
      blockVisuals.delete(key);
      if (accessData) renderAccessData(accessData);
      const message = error instanceof TypeError
        ? "Network error. Could not reach the server."
        : (error?.message || "Could not update player block state.");
      setAccessFeedback(recentPlayersFeedback, message, true);
    }
  }

  function resetAccessSession() {
    accessRequest?.abort();
    accessRequest = null;
    accessLastRefresh = 0;
    accessBusy = false;
    accessLoadError = false;
    accessData = null;
    recentPlayersSignature = "";
    demoAccessData = null;
    for (const timer of blockSettleTimers) clearTimeout(timer);
    blockSettleTimers.clear();
    blockVisuals.clear();
    whitelistAddInput.value = "";
    blacklistAddInput.value = "";
    blacklistReasonInput.value = "";
    for (const input of [whitelistAddInput, blacklistAddInput, blacklistReasonInput]) {
      input.removeAttribute("aria-invalid");
    }
    recentPlayersCount.textContent = "0 recent";
    whitelistCount.textContent = "0 whitelisted";
    blacklistCount.textContent = "0 blocked";
    setAccessListMessage(recentPlayersList, "Loading recent players…");
    setAccessListMessage(whitelistList, "Loading whitelist…");
    setAccessListMessage(blacklistList, "Loading blacklist…");
    whitelistEnabledToggle.disabled = true;
    whitelistEnabledToggle.textContent = "Off";
    whitelistEnabledToggle.setAttribute("aria-checked", "false");
    whitelistAddBtn.disabled = true;
    blacklistAddBtn.disabled = true;
    setAccessFeedback(recentPlayersFeedback, "", false);
    setAccessFeedback(accessFeedback, "", false);
  }

  whitelistEnabledToggle.addEventListener("click", async () => {
    if (!accessData || accessBusy) return;
    const next = !accessData.whitelistEnabled;
    await performAccessMutation(
      { action: "setWhitelistEnabled", enabled: next },
      next ? "Whitelist enabled." : "Whitelist disabled.",
      accessFeedback
    );
  });

  whitelistAddForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!state.unlocked || accessBusy || !accessData) return;
    const name = whitelistAddInput.value.trim();
    if (!name) {
      setAccessFeedback(accessFeedback, "Enter a player name to whitelist.", true);
      whitelistAddInput.setAttribute("aria-invalid", "true");
      whitelistAddInput.focus();
      return;
    }
    if (name.length > ACCESS_NAME_MAX) {
      setAccessFeedback(accessFeedback, `Player names must be ${ACCESS_NAME_MAX} characters or fewer.`, true);
      whitelistAddInput.setAttribute("aria-invalid", "true");
      whitelistAddInput.focus();
      return;
    }
    const ok = await performAccessMutation(
      { action: "whitelistAdd", name },
      `Added ${name} to the whitelist.`,
      accessFeedback
    );
    if (ok) {
      whitelistAddInput.value = "";
      whitelistAddInput.removeAttribute("aria-invalid");
    }
  });

  blacklistAddForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!state.unlocked || accessBusy || !accessData) return;
    const name = blacklistAddInput.value.trim();
    const reason = blacklistReasonInput.value.trim();
    if (!name) {
      setAccessFeedback(accessFeedback, "Enter a player name to block.", true);
      blacklistAddInput.setAttribute("aria-invalid", "true");
      blacklistAddInput.focus();
      return;
    }
    if (name.length > ACCESS_NAME_MAX) {
      setAccessFeedback(accessFeedback, `Player names must be ${ACCESS_NAME_MAX} characters or fewer.`, true);
      blacklistAddInput.setAttribute("aria-invalid", "true");
      blacklistAddInput.focus();
      return;
    }
    if (reason.length > ACCESS_REASON_MAX) {
      setAccessFeedback(accessFeedback, `Block reasons must be ${ACCESS_REASON_MAX} characters or fewer.`, true);
      blacklistReasonInput.setAttribute("aria-invalid", "true");
      blacklistReasonInput.focus();
      return;
    }
    const action = { action: "blacklistAdd", name };
    if (reason) action.reason = reason;
    const ok = await performAccessMutation(action, `Blocked ${name}.`, accessFeedback);
    if (ok) {
      blacklistAddInput.value = "";
      blacklistReasonInput.value = "";
      blacklistAddInput.removeAttribute("aria-invalid");
      blacklistReasonInput.removeAttribute("aria-invalid");
    }
  });

  whitelistList.addEventListener("click", async event => {
    const button = event.target && event.target.closest
      ? event.target.closest("button[data-access-action]")
      : null;
    if (!button || !whitelistList.contains(button) || button.disabled || accessBusy) return;
    const name = button.dataset.name || "";
    const uuid = button.dataset.uuid || "";
    const action = { action: "whitelistRemove", name };
    if (uuid) action.uuid = uuid;
    await performAccessMutation(action, `Removed ${name || "player"} from the whitelist.`, accessFeedback);
  });

  blacklistList.addEventListener("click", async event => {
    const button = event.target && event.target.closest
      ? event.target.closest("button[data-access-action]")
      : null;
    if (!button || !blacklistList.contains(button) || button.disabled || accessBusy) return;
    const name = button.dataset.name || "";
    const uuid = button.dataset.uuid || "";
    const action = { action: "blacklistRemove", name };
    if (uuid) action.uuid = uuid;
    await performAccessMutation(action, `Unblocked ${name || "player"}.`, accessFeedback);
  });

  recentPlayersList.addEventListener("click", event => {
    const button = event.target && event.target.closest
      ? event.target.closest("button.ms-block-btn")
      : null;
    if (!button || !recentPlayersList.contains(button) || button.disabled) return;
    handleBlockButtonClick(button);
  });

  for (const input of [whitelistAddInput, blacklistAddInput, blacklistReasonInput]) {
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
  }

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
    alertRenderStalled: "Stalled render alerts", serverAlertDiscord: "Webhook alert delivery", serverAlertMute: "Maintenance mute",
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
    const configured = state.demoMode || (state.metrics?.alertConfigured ?? state.metrics?.discordConfigured);
    const data = state.demoMode ? demoAlerts(flags) : state.metrics?.alerts;
    if (data?.settings) {
      const cfg = data.settings;
      el("alertTpsDetails").textContent = `Below ${cfg.tps} TPS for ${cfg.tpsSeconds}s`;
      el("alertHeapDetails").textContent = `At least ${cfg.heapPercent}% of JVM heap for ${cfg.heapSeconds}s`;
      el("alertStallDetails").textContent = `Pending render work with no output for ${cfg.stallSeconds}s`;
    } else {
      for (const id of ["alertTpsDetails", "alertHeapDetails", "alertStallDetails"]) el(id).textContent = "";
    }
    el("alertDeliveryStatus").textContent = !enabled ? "Turn on Server alerts to configure rules and webhook delivery."
      : muted ? "Maintenance mute is on." : !discord ? "Webhook delivery is off."
      : !configured ? "Configure an alert webhook to deliver alerts."
      : `Webhook delivery is on · ${data?.settings?.cooldownSeconds ?? "Configured"}s cooldown per rule`;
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
      detail.textContent = `${new Date(event.ts).toLocaleTimeString()} · ${event.detail}${event.discordQueued ? " · Webhook queued" : ""}`;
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
    el("incidentTimeline").classList.toggle("hidden", !report?.rows.length);
    const trigger = `Current trigger above ${threshold} ms for ${seconds}s` + (state.metrics?.incidentWriteFailed ? " · Summary storage unavailable" : "");
    el("incidentSummary").textContent = report
      ? `${report.active ? "Capturing" : report.rows.length ? "Complete" : "Saved summary"} · Peak ${report.peak.toFixed(1)} ms · ${trigger}`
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
    if (view === "players" && state.unlocked) refreshAccessAdmin(true);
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
    renderChangeHistory(settings);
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

  // Server tuning
  const TUNING_REFRESH_MS = 5000;
  const TUNING_FIELDS = [
    {name: "alertTpsThreshold", label: "Low TPS threshold", min: 1, max: 20},
    {name: "alertTpsSeconds", label: "Low TPS duration", min: 5, max: 3600},
    {name: "alertHeapPercent", label: "High heap threshold", min: 10, max: 100},
    {name: "alertHeapSeconds", label: "High heap duration", min: 5, max: 3600},
    {name: "alertRenderStallSeconds", label: "Stalled render duration", min: 15, max: 3600},
    {name: "alertDiscordCooldownSeconds", label: "Webhook alert cooldown", min: 30, max: 3600},
    {name: "incidentThresholdMs", label: "Incident MSPT threshold", min: 10, max: 1000},
    {name: "incidentSustainSeconds", label: "Incident sustain duration", min: 5, max: 120},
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
  const TUNING_LABELS = {
    ...Object.fromEntries(TUNING_FIELDS.map(field => [field.name, field.label])),
    prometheusEnabled: "Prometheus metrics",
    hourlyRollupsEnabled: "Seven-day hourly rollups",
  };
  const tuningForm = el("tuningForm");
  let tuningData = null;
  let demoTuning = null;
  let tuningRequest = null;
  let tuningBusy = false;
  let tuningDirty = false;
  let tuningStale = false;
  let tuningLoadFailed = false;
  let tuningLastRefresh = 0;

  function tuningInput(name) {
    if (!tuningForm) return null;
    const item = tuningForm.elements.namedItem(name);
    return item && typeof item === "object" && "value" in item ? item : null;
  }

  function ensureDemoTuning() {
    if (!demoTuning) {
      const now = Date.now();
      demoTuning = {
        values: {...TUNING_DEFAULTS},
        audit: [{at: now - 48 * 60 * 1000, changes: {alertTpsThreshold: 18, incidentThresholdMs: 50}}],
        revision: 2,
        writable: true,
      };
    }
    return demoTuning;
  }

  function normalizeTuning(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const rawValues = source.values && typeof source.values === "object" ? source.values : {};
    const values = {};
    for (const field of TUNING_FIELDS) {
      const value = Number(rawValues[field.name]);
      values[field.name] = Number.isFinite(value) ? Math.trunc(value) : TUNING_DEFAULTS[field.name];
    }
    for (const name of TUNING_BOOLEANS) values[name] = rawValues[name] === true;
    const audit = Array.isArray(source.audit) ? source.audit
      .filter(entry => entry && typeof entry === "object")
      .map(entry => ({
        at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : 0,
        changes: entry.changes && typeof entry.changes === "object" ? {...entry.changes} : {},
      })) : [];
    const revision = Number(source.revision);
    return {
      values,
      audit,
      revision: Number.isFinite(revision) ? revision : 0,
      writable: source.writable !== false,
    };
  }

  function clearTuningFieldError(name) {
    const input = tuningInput(name);
    if (input) input.removeAttribute("aria-invalid");
    const error = tuningForm?.querySelector(`[data-tuning-error="${name}"]`);
    if (error) {
      error.textContent = "";
      error.classList.add("hidden");
    }
  }

  function clearTuningErrors() {
    for (const field of TUNING_FIELDS) clearTuningFieldError(field.name);
  }

  function showTuningErrors(errors) {
    clearTuningErrors();
    for (const error of errors) {
      if (error.input) error.input.setAttribute("aria-invalid", "true");
      const node = tuningForm?.querySelector(`[data-tuning-error="${error.name}"]`);
      if (node) {
        node.textContent = error.message;
        node.classList.remove("hidden");
      }
    }
  }

  function setTuningFeedback(message, isError) {
    const feedback = el("tuningFeedback");
    if (!feedback) return;
    feedback.textContent = message || "";
    feedback.classList.toggle("error", Boolean(isError));
  }

  function readTuningFormValues() {
    const values = {};
    const errors = [];
    for (const field of TUNING_FIELDS) {
      const input = tuningInput(field.name);
      const raw = input ? String(input.value).trim() : "";
      const parsed = /^-?\d+$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isInteger(parsed) || parsed < field.min || parsed > field.max) {
        errors.push({
          name: field.name,
          input,
          message: `Enter a whole number from ${field.min} to ${field.max}.`,
        });
      }
      values[field.name] = parsed;
    }
    for (const name of TUNING_BOOLEANS) {
      const input = tuningInput(name);
      values[name] = Boolean(input?.checked);
    }
    return {values, errors};
  }

  function applyTuningToForm(values) {
    for (const field of TUNING_FIELDS) {
      const input = tuningInput(field.name);
      if (!input) continue;
      const value = values?.[field.name];
      input.value = value === undefined || value === null ? "" : String(value);
    }
    for (const name of TUNING_BOOLEANS) {
      const input = tuningInput(name);
      if (input) input.checked = Boolean(values?.[name]);
    }
    clearTuningErrors();
  }

  function applyTuningData(incoming, forceApply) {
    if (!incoming) return;
    if (!tuningData || (!tuningDirty && !tuningBusy) || forceApply) {
      tuningData = incoming;
      tuningDirty = false;
      tuningStale = false;
      applyTuningToForm(incoming.values);
      return;
    }
    const stale = incoming.revision !== tuningData.revision;
    tuningData = {...tuningData, audit: incoming.audit, writable: incoming.writable};
    if (stale) tuningStale = true;
  }

  function formatTuningAuditValue(name, value) {
    if (typeof value === "boolean" || TUNING_BOOLEANS.includes(name)) return value ? "on" : "off";
    return String(value);
  }

  function renderChangeHistory(settings) {
    const history = el("experimentHistory");
    if (!history) return;
    const entries = [];
    for (const change of Array.isArray(settings?.changes) ? settings.changes : []) {
      const id = change?.id;
      if (!id) continue;
      entries.push({
        ts: Number(change.ts) || 0,
        text: (experimentNames[id] || id) + (change.enabled ? " enabled" : " disabled"),
      });
    }
    for (const entry of tuningData?.audit || []) {
      const changes = entry?.changes && typeof entry.changes === "object" ? entry.changes : {};
      const names = Object.keys(changes);
      if (!names.length) continue;
      const details = names.map(name =>
        `${TUNING_LABELS[name] || name} set to ${formatTuningAuditValue(name, changes[name])}`);
      entries.push({
        ts: Number(entry.at) || 0,
        text: "Tuning: " + details.join(", "),
      });
    }
    entries.sort((a, b) => b.ts - a.ts);
    history.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement("li");
      empty.className = "meta-subtle";
      empty.textContent = settings || tuningData ? "No changes yet." : "Settings unavailable. Check the server log.";
      history.append(empty);
      return;
    }
    for (const entry of entries.slice(0, 20)) {
      const row = document.createElement("li");
      row.textContent = entry.text;
      const time = document.createElement("time");
      if (entry.ts) {
        time.dateTime = new Date(entry.ts).toISOString();
        time.textContent = new Date(entry.ts).toLocaleString();
      }
      row.append(time);
      history.append(row);
    }
  }

  function renderTuning() {
    if (!tuningForm) return;
    const writable = Boolean(tuningData?.writable);
    const disabled = !tuningData || !writable || tuningBusy;
    for (const field of TUNING_FIELDS) {
      const input = tuningInput(field.name);
      if (input) input.disabled = disabled;
    }
    for (const name of TUNING_BOOLEANS) {
      const input = tuningInput(name);
      if (input) input.disabled = disabled;
    }
    const save = el("tuningSave");
    if (save) {
      save.disabled = !tuningData || !writable || tuningBusy;
      save.setAttribute("aria-busy", tuningBusy ? "true" : "false");
      save.textContent = tuningBusy ? "Saving..." : "Save tuning";
    }
    const badge = el("tuningBadge");
    if (badge) {
      badge.textContent = !tuningData
        ? (tuningLoadFailed ? "Unavailable" : "Loading")
        : !tuningData.writable
          ? "Read-only"
          : state.demoMode ? "Demo" : "Editable";
    }
    el("tuningReadonly")?.classList.toggle("hidden", !(tuningData && !tuningData.writable));
    const status = el("tuningState");
    if (status) {
      status.textContent = !tuningData
        ? (tuningLoadFailed ? "Could not load tuning settings." : "Loading tuning settings...")
        : tuningStale
          ? "Server settings changed elsewhere. Saving will reload the latest values."
          : tuningDirty
            ? "Unsaved changes"
            : !tuningData.writable
              ? "Read-only on this server."
              : "";
    }
  }

  async function refreshTuning(force = false, forceApply = false) {
    if (!state.unlocked) return false;
    if (!force && state.view !== "experiments") return false;
    if (tuningBusy) return false;
    if (state.demoMode) {
      const incoming = normalizeTuning(ensureDemoTuning());
      applyTuningData(incoming, forceApply);
      renderTuning();
      if (state.view === "experiments") renderExperiments();
      return true;
    }
    if (!state.token) return false;
    if (tuningRequest) {
      if (!force) return false;
      tuningRequest.abort();
      tuningRequest = null;
    }
    if (!force && tuningLastRefresh && Date.now() - tuningLastRefresh < TUNING_REFRESH_MS) return false;
    const session = state.session;
    const request = new AbortController();
    tuningRequest = request;
    tuningLastRefresh = Date.now();
    const hadLoadError = tuningLoadFailed;
    try {
      const response = await adminFetch("/api/admin/tuning", {signal: request.signal});
      const body = await response.json().catch(() => ({}));
      if (request.signal.aborted || session !== state.session) return false;
      if (response.status === 401 || response.status === 503) {
        showGate(body.error || (response.status === 401
          ? "Invalid or missing X-Admin-Token."
          : "Set adminToken in config/mcwebview.json to enable /admin."));
        return false;
      }
      if (!response.ok) throw new Error(body.error || `Could not load tuning settings (HTTP ${response.status}).`);
      tuningLoadFailed = false;
      applyTuningData(normalizeTuning(body), forceApply);
      if (hadLoadError) setTuningFeedback("", false);
      if (state.view === "experiments") renderExperiments();
      return true;
    } catch (error) {
      if (request.signal.aborted || session !== state.session) return false;
      tuningLoadFailed = true;
      const message = error instanceof TypeError
        ? "Network error while loading tuning settings. Retrying..."
        : (error?.message || "Could not load tuning settings.");
      setTuningFeedback(message, true);
      return false;
    } finally {
      if (tuningRequest === request) tuningRequest = null;
      if (session === state.session) renderTuning();
    }
  }

  function resetTuningSession() {
    tuningRequest?.abort();
    tuningRequest = null;
    tuningData = null;
    demoTuning = null;
    tuningBusy = false;
    tuningDirty = false;
    tuningStale = false;
    tuningLoadFailed = false;
    tuningLastRefresh = 0;
    if (tuningForm) tuningForm.reset();
    clearTuningErrors();
    setTuningFeedback("", false);
    renderTuning();
  }

  if (tuningForm) {
    const markTuningEdited = event => {
      const target = event.target;
      if (!target || !target.name || !tuningForm.contains(target)) return;
      tuningDirty = true;
      clearTuningFieldError(target.name);
      renderTuning();
    };
    tuningForm.addEventListener("input", markTuningEdited);
    tuningForm.addEventListener("change", markTuningEdited);
    tuningForm.addEventListener("submit", async event => {
      event.preventDefault();
      if (!state.unlocked || tuningBusy || !tuningData) return;
      if (!tuningData.writable) {
        setTuningFeedback("Tuning is read-only on this server.", true);
        return;
      }
      const {values, errors} = readTuningFormValues();
      if (errors.length) {
        showTuningErrors(errors);
        setTuningFeedback("Check the highlighted fields and try again.", true);
        errors[0].input?.focus();
        return;
      }
      clearTuningErrors();
      const session = state.session;
      tuningBusy = true;
      renderTuning();
      setTuningFeedback(state.demoMode ? "Saving demo changes..." : "Saving tuning settings...", false);
      try {
        if (state.demoMode) {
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
            demo.audit.unshift({at: Date.now(), changes});
            demo.audit.length = Math.min(demo.audit.length, 24);
            demo.revision = Number(demo.revision || 0) + 1;
          }
          if (session !== state.session) return;
          tuningData = normalizeTuning(demo);
          tuningDirty = false;
          tuningStale = false;
          tuningLastRefresh = Date.now();
          applyTuningToForm(tuningData.values);
          setTuningFeedback("Saved in Demo Preview. Server unchanged.", false);
          renderTuning();
          if (state.view === "experiments") renderExperiments();
          return;
        }
        const response = await adminFetch("/api/admin/tuning", {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify({values, revision: tuningData.revision}),
        });
        const body = await response.json().catch(() => ({}));
        if (session !== state.session) return;
        if (response.status === 401 || response.status === 503) {
          showGate(body.error || (response.status === 401
            ? "Invalid or missing X-Admin-Token."
            : "Set adminToken in config/mcwebview.json to enable /admin."));
          return;
        }
        if (response.status === 409) {
          tuningBusy = false;
          const refreshed = await refreshTuning(true, true);
          if (session !== state.session) return;
          setTuningFeedback(refreshed
            ? "Settings changed on the server. Latest values loaded; review and save again."
            : "Settings changed on the server. Could not reload latest values; your edits are still here.", true);
          renderTuning();
          return;
        }
        if (!response.ok) {
          throw new Error(body.error || `Could not save tuning settings (HTTP ${response.status}).`);
        }
        tuningData = normalizeTuning(body);
        tuningDirty = false;
        tuningStale = false;
        tuningLoadFailed = false;
        tuningLastRefresh = Date.now();
        applyTuningToForm(tuningData.values);
        setTuningFeedback("Tuning settings saved for all admins.", false);
        renderTuning();
        if (state.view === "experiments") renderExperiments();
      } catch (error) {
        if (session !== state.session) return;
        const message = error instanceof TypeError
          ? "Network error while saving tuning settings. Your edits are still here."
          : (error?.message || "Could not save tuning settings.");
        setTuningFeedback(message, true);
        renderTuning();
      } finally {
        if (session === state.session) {
          tuningBusy = false;
          renderTuning();
        }
      }
    });
  }

  const serverChecksBadge = el("serverChecksBadge");
  const serverChecksRunBtn = el("serverChecksRunBtn");
  const serverChecksBackupBtn = el("serverChecksBackupBtn");
  const serverChecksStatus = el("serverChecksStatus");
  const serverChecksBody = el("serverChecksBody");
  const checksIntro = serverChecksStatus.textContent;
  const checkFiles = {
    pins: "Pins", collections: "Collections", portals: "Portal pairs", community: "Community",
    progress: "Tour progress", experiments: "Experiments", lastSeen: "Last seen", activity: "Activity feed",
  };
  const managementHints = new Map([
    ["disabled", "Optional management discovery is off."],
    ["invalid_configuration", "Check the server’s management environment variables. Use a local wss URL with an explicit port."],
    ["unreachable", "Check that the management server is enabled and listening on the configured port."],
    ["unauthorized", "Authentication failed. Check that the management secrets match."],
    ["tls_error", "TLS verification failed. Check the certificate name, expiry and Java trust store."],
    ["unsupported", "No compatible management schema was returned. Check the server version and port."],
    ["timeout", "Management discovery timed out. Check server load and try again."],
  ]);
  let serverChecksRequest = null;
  let backupInFlight = false;

  function resetServerChecks() {
    serverChecksRequest?.abort();
    serverChecksRequest = null;
    backupInFlight = false;
    serverChecksBackupBtn.disabled = false;
    serverChecksBody.replaceChildren();
    serverChecksBody.classList.add("hidden");
    setStorageBadge(serverChecksBadge, "Not run");
    serverChecksRunBtn.disabled = false;
    serverChecksRunBtn.textContent = "Run checks";
    serverChecksStatus.textContent = checksIntro;
  }

  function demoServerChecks() {
    const limits = [8192, 4096, 512, 1024, 2048, 256, 4096, 1024];
    const storage = {};
    Object.keys(checkFiles).forEach((key, index) => {
      storage[key] = { state: "ready", bytes: 1800 * (index + 1), limitBytes: limits[index] * 1024, writable: true };
    });
    storage.portals = { state: "missing", bytes: 0, limitBytes: 524288, writable: true };
    return {
      javaVersion: 25, minecraftVersion: "1.21.11", modVersion: "Demo", storage,
      management: { state: "ready", methods: ["minecraft:players", "minecraft:server/status"],
        notifications: ["minecraft:notification/players/joined"] },
    };
  }

  function makeDoctorElement(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function renderServerChecks(report) {
    const { management, storage, javaVersion, minecraftVersion, modVersion } = report;
    if (!management || !storage || !javaVersion || !minecraftVersion || !modVersion) throw new Error();
    const body = document.createDocumentFragment();
    let issues = 0;
    if (management.state === "ready") {
      const details = makeDoctorElement("details", "server-checks-schema");
      const { methods, notifications } = management;
      details.append(makeDoctorElement("summary", "",
        `Management connected · ${methods.length} methods · ${notifications.length} notifications`));
      for (const [label, names] of [["Methods", methods], ["Notifications", notifications]]) {
        if (!names.length) continue;
        const list = makeDoctorElement("ul", "");
        list.setAttribute("aria-label", label);
        list.tabIndex = 0;
        for (const name of names) list.append(makeDoctorElement("li", "", name));
        details.append(makeDoctorElement("h3", "storage-file-title", label), list);
      }
      body.append(details);
    } else {
      if (management.state !== "disabled") issues++;
      body.append(makeDoctorElement("p", "storage-note", managementHints.get(management.state) || "Management status unavailable."));
    }
    const rows = makeDoctorElement("div", "server-checks-files");
    for (const [key, label] of Object.entries(checkFiles)) {
      if (key === "activity" && !storage.activity) continue;
      const file = normalizeStorageFile(storage[key]);
      const tone = storageStateTone(file);
      const row = makeDoctorElement("div", "server-checks-row");
      row.dataset.store = key;
      const badge = makeDoctorElement("span", "");
      const readOnly = !file.writable && ["ready", "missing"].includes(file.state);
      setStorageBadge(badge, readOnly ? "Read-only" : STORAGE_STATE_LABELS[file.state], tone);
      const usage = file.bytes === null || !file.limitBytes ? "Usage unknown"
        : `${formatStorageBytes(file.bytes)} bytes of ${formatStorageMiB(file.limitBytes)}`;
      row.append(makeDoctorElement("strong", "", label), makeDoctorElement("span", "storage-usage", usage), badge);
      if (tone !== "ok") {
        issues++;
        const hint = {
          unreadable: "Back up the file and check its JSON and read permissions before restarting.",
          oversized: "Back up the file and restore a smaller valid copy before restarting.",
          write_failed: "Check disk space and write permissions before retrying.",
          unavailable: "Check the server log for a storage startup error.",
        }[file.state] || (readOnly ? "Check write permissions on the file and its folder."
          : "Close to the file limit. Back up the file and review its contents.");
        row.append(makeDoctorElement("small", "", hint));
      }
      rows.append(row);
    }
    body.append(rows);
    serverChecksBody.replaceChildren(body);
    serverChecksBody.classList.remove("hidden");
    setStorageBadge(serverChecksBadge, issues ? "Needs attention" : "All clear", issues ? "warn" : "ok");
    serverChecksStatus.textContent = `${state.demoMode ? "Simulated · " : ""}Minecraft ${minecraftVersion} · Java ${javaVersion} · MC WebView ${modVersion}`;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  serverChecksBackupBtn.addEventListener("click", async () => {
    if (!state.unlocked || backupInFlight) return;
    const session = state.session;
    backupInFlight = true;
    serverChecksBackupBtn.disabled = true;
    try {
      if (state.demoMode) {
        const manifest = {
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
        downloadBlob(new Blob([JSON.stringify(manifest, null, 2) + "\n"], { type: "application/json" }),
          "mc-webview-atlas-backup-demo.json");
        if (session !== state.session) return;
        serverChecksStatus.textContent = "Simulated backup downloaded — Demo Preview makes no server requests.";
        return;
      }
      const response = await adminFetch("/api/admin/backup");
      if (session !== state.session) return;
      if (response.status === 401 || response.status === 503) {
        const body = await response.json().catch(() => ({}));
        if (session !== state.session) return;
        showGate(body.error || (response.status === 401
          ? "Invalid or missing X-Admin-Token."
          : "Set adminToken in config/mcwebview.json to enable /admin."));
        return;
      }
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || `Could not download backup (HTTP ${response.status}).`);
      }
      const disposition = response.headers.get("Content-Disposition") || "";
      const match = disposition.match(/filename="([^"]+)"/i);
      const filename = match && /^[A-Za-z0-9._-]+$/.test(match[1]) ? match[1] : "mc-webview-atlas-backup.zip";
      const blob = await response.blob();
      if (session !== state.session) return;
      downloadBlob(blob, filename);
      serverChecksStatus.textContent = "Redacted backup archive downloaded (config tokens and webhooks excluded).";
    } catch (error) {
      if (session !== state.session) return;
      serverChecksStatus.textContent = error?.message || "Could not download the backup. Try again.";
    } finally {
      if (session === state.session) {
        backupInFlight = false;
        serverChecksBackupBtn.disabled = false;
      }
    }
  });

  serverChecksRunBtn.addEventListener("click", async () => {
    if (!state.unlocked || serverChecksRequest) return;
    resetServerChecks();
    const session = state.session;
    const controller = new AbortController();
    serverChecksRequest = controller;
    const timer = setTimeout(() => controller.abort(), 8000);
    serverChecksRunBtn.disabled = true;
    serverChecksStatus.textContent = "Checking server…";
    setStorageBadge(serverChecksBadge, "Running");
    try {
      let report;
      if (state.demoMode) report = demoServerChecks();
      else {
        const response = await adminFetch("/api/admin/doctor", { signal: controller.signal });
        if (session !== state.session || serverChecksRequest !== controller) return;
        if (response.status === 401 || response.status === 503) return showGate("Unlock Server Ops to run checks.");
        if (!response.ok) throw new Error();
        report = await response.json();
      }
      if (session !== state.session || serverChecksRequest !== controller) return;
      renderServerChecks(report);
      serverChecksRunBtn.textContent = "Run again";
    } catch {
      if (session !== state.session || serverChecksRequest !== controller) return;
      setStorageBadge(serverChecksBadge, "Failed", "bad");
      serverChecksStatus.textContent = controller.signal.aborted ? "Checks timed out. Try again." : "Could not read server checks. Try again.";
      serverChecksRunBtn.textContent = "Retry";
    } finally {
      clearTimeout(timer);
      if (serverChecksRequest === controller) {
        serverChecksRequest = null;
        serverChecksRunBtn.disabled = false;
      }
    }
  });

  function resetSession() {
    resetServerChecks();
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
    resetAccessSession();
    resetTuningSession();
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
    renderTuning();
    if (state.view === "experiments") refreshTuning();
    const showHistory = state.view === "performance" && state.experiments?.enabled.includes("extendedHistory");
    const weekly = state.demoMode ? demoTuning?.values?.hourlyRollupsEnabled : state.metrics.hourlyRollupsEnabled;
    el("weeklyHistory").hidden = !weekly;
    if (!weekly && minutes === 10080) resetHistory();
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
      refreshAccessAdmin();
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
    const step = minutes === 10080 ? 60 : 1;
    for (let i = minutes - step; i >= 0; i -= step) {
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
      const response = await adminFetch("/api/admin/history?range=" + (minutes === 60 ? "1h" : minutes === 10080 ? "7d" : "24h"),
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
    const maxGap = minutes === 10 ? 20000 : minutes === 10080 ? 3600000 : 90000;
    const time = ts => new Date(ts).toLocaleString([], {weekday: minutes === 10080 ? "short" : undefined, hour: "2-digit", minute: "2-digit"});
    const charts = el("historyCharts");
    charts.replaceChildren();
    el("historyStart").textContent = (minutes === 1440 ? "Yesterday " : "") + time(start);
    el("historyEnd").textContent = time(end);
    const warning = state.metrics.historyWriteFailed ? "Write failed · " : "";
    el("historyInfo").textContent = warning + (rows.length
      ? rows.length.toLocaleString() + " samples · " + (minutes === 10 ? "Live" : minutes === 10080 ? "Hourly averages" : "One per minute") + " · Gaps indicate missing data"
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
    metricTpsValEl.style.color = tps < 15 ? "var(--negative, #f87171)" : tps < 18 ? "var(--caution, #fbbf24)" : "var(--positive, #4ade80)";
    metricTpsSubEl.textContent = `${history.length} samples · target 20.0`;

    metricMsptValEl.textContent = `${mspt.toFixed(1)} ms`;
    metricMsptValEl.style.color = mspt > 50 ? "var(--negative, #f87171)" : mspt > 35 ? "var(--caution, #fbbf24)" : "";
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

  WebCore.installCommands({
    commands: () => state.unlocked ? Array.from(nav, button => [
      button.textContent.trim(),
      () => {
        if (!state.unlocked) return;
        selectView(button.dataset.view);
        button.focus();
        WebCore.toast(button.textContent.trim() + " opened");
      },
    ]) : [],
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
