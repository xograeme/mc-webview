(() => {
  "use strict";

  const POLL_INTERVAL_MS = 1000;
  const COMMUNITY_REFRESH_MS = 5000;
  const TRAIL_MAX_POINTS = 45;
  const DEATH_MARKER_TTL_MS = 60 * 60 * 1000;
  const AUTHOR_STORAGE_KEY = "mcwebview_author";

  const PIN_CATEGORIES = [
    { id: "base", label: "Base", color: "#22c55e" },
    { id: "portal", label: "Portal", color: "#c084fc" },
    { id: "town", label: "Town", color: "#38bdf8" },
    { id: "farm", label: "Farm", color: "#eab308" },
    { id: "poi", label: "POI", color: "#f97316" },
    { id: "other", label: "Other", color: "#94a3b8" },
  ];

  const PIN_CATEGORY_MAP = Object.fromEntries(PIN_CATEGORIES.map((c) => [c.id, c]));

  function getPinCategory(catId) {
    return PIN_CATEGORY_MAP[catId] || PIN_CATEGORY_MAP.other;
  }

  function getCategoryIconSvg(catId, size = 14) {
    const s = `viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"`;
    switch (catId) {
      case "base":
        return `<svg ${s}><path d="M3 10.5L12 3l9 7.5"></path><path d="M5 9.5V20h14V9.5"></path><path d="M9.5 20v-6h5v6"></path></svg>`;
      case "portal":
        return `<svg ${s}><ellipse cx="12" cy="12" rx="6.5" ry="9"></ellipse><ellipse cx="12" cy="12" rx="3" ry="5"></ellipse></svg>`;
      case "town":
        return `<svg ${s}><path d="M5 21V4"></path><path d="M5 4h11l-2.5 4.5L16 13H5"></path></svg>`;
      case "farm":
        return `<svg ${s}><path d="M12 21V9"></path><path d="M12 13c-4 0-6-3-6-7 4 0 6 3 6 7z"></path><path d="M12 11c4 0 6-3 6-7-4 0-6 3-6 7z"></path></svg>`;
      case "poi":
        return `<svg ${s}><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>`;
      default:
        return `<svg ${s}><circle cx="12" cy="12" r="7"></circle><circle cx="12" cy="12" r="2.5" fill="currentColor"></circle></svg>`;
    }
  }

  const LOCK_ICON_SVG = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>`;

  const DIMENSION_META = {
    "minecraft:overworld": {
      label: "Overworld",
      short: "Overworld",
      color: "#22c55e",
      gridMajor: "rgba(148, 179, 214, 0.14)",
      gridMinor: "rgba(148, 179, 214, 0.055)",
      bg: "#121821",
      mist: "#8fb9e2",
      patternInk: "rgba(216, 232, 255, 0.038)",
    },
    "minecraft:the_nether": {
      label: "The Nether",
      short: "Nether",
      color: "#f97316",
      gridMajor: "rgba(249, 140, 88, 0.15)",
      gridMinor: "rgba(249, 140, 88, 0.055)",
      bg: "#1c1012",
      mist: "#f47049",
      patternInk: "rgba(255, 200, 176, 0.04)",
    },
    "minecraft:the_end": {
      label: "The End",
      short: "The End",
      color: "#c084fc",
      gridMajor: "rgba(186, 148, 255, 0.16)",
      gridMinor: "rgba(186, 148, 255, 0.055)",
      bg: "#141020",
      mist: "#be93ff",
      patternInk: "rgba(224, 204, 255, 0.042)",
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
      gridMajor: "rgba(56, 189, 248, 0.15)",
      gridMinor: "rgba(148, 184, 214, 0.055)",
      bg: "#101920",
      mist: "#84cbdc",
      patternInk: "rgba(200, 238, 255, 0.038)",
    };
  }

  // Reusable offscreen compositing buffers (allocated once to avoid per-frame GC)
  const terrainCanvas = document.createElement("canvas");
  const terrainCtx = terrainCanvas.getContext("2d");
  const haloCanvas = document.createElement("canvas");
  const haloCtx = haloCanvas.getContext("2d");
  const bedPatternCache = new Map();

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
  const sidebarPinsCountEl = document.getElementById("sidebarPinsCount");
  const tabPlayersBtn = document.getElementById("tabPlayersBtn");
  const tabPinsBtn = document.getElementById("tabPinsBtn");
  const tabFeedBtn = document.getElementById("tabFeedBtn");
  const feedUnreadDotEl = document.getElementById("feedUnreadDot");
  const playersPanelEl = document.getElementById("playersPanel");
  const pinsPanelEl = document.getElementById("pinsPanel");
  const feedPanelEl = document.getElementById("feedPanel");
  const feedSubLiveBtn = document.getElementById("feedSubLiveBtn");
  const feedSubBoardBtn = document.getElementById("feedSubBoardBtn");
  const feedFilterChipsEl = document.getElementById("feedFilterChips");
  const leaderboardMetricChipsEl = document.getElementById("leaderboardMetricChips");
  const activityListEl = document.getElementById("activityList");
  const leaderboardListEl = document.getElementById("leaderboardList");
  const playerSearchEl = document.getElementById("playerSearch");
  const playerListEl = document.getElementById("playerList");
  const pinSearchEl = document.getElementById("pinSearch");
  const addPinBtn = document.getElementById("addPinBtn");
  const pinCategoryChipsEl = document.getElementById("pinCategoryChips");
  const atlasSearchBtn = document.getElementById("atlasSearchBtn");
  const atlasSearchPanel = document.getElementById("atlasSearchPanel");
  const atlasSearchInput = document.getElementById("atlasSearchInput");
  const atlasSearchResults = document.getElementById("atlasSearchResults");
  const atlasSearchStatus = document.getElementById("atlasSearchStatus");
  const atlasSearchCloseBtn = document.getElementById("atlasSearchCloseBtn");
  const communityBtn = document.getElementById("communityBtn");
  const communityPanelEl = document.getElementById("communityPanel");
  const communityCloseBtn = document.getElementById("communityCloseBtn");
  const communityBodyEl = document.getElementById("communityBody");
  const ATLAS_RESULT_LIMIT = 30;
  let atlasResultsSignature = null;
  const pinListEl = document.getElementById("pinList");
  const lastUpdatedEl = document.getElementById("lastUpdated");
  const demoToggleBtn = document.getElementById("demoToggleBtn");
  const mapLoadingOverlayEl = document.getElementById("mapLoadingOverlay");
  const hudTopNoticesEl = document.getElementById("hudTopNotices");
  const atlasViewNoticeEl = document.getElementById("atlasViewNotice");
  const bannerNoticeEl = document.getElementById("bannerNotice");
  const bannerTextEl = document.getElementById("bannerText");
  const bannerActionEl = document.getElementById("bannerAction");
  const renderProgressPillEl = document.getElementById("renderProgressPill");
  const renderProgressTextEl = document.getElementById("renderProgressText");
  const toggleSidebarBtn = document.getElementById("toggleSidebarBtn");

  const copyCoordsBtn = document.getElementById("copyCoordsBtn");
  const copyLinkBtn = document.getElementById("copyLinkBtn");
  const coordsCopiedBadgeEl = document.getElementById("coordsCopiedBadge");
  const cursorXEl = document.getElementById("cursorX");
  const cursorZEl = document.getElementById("cursorZ");
  const cursorChunkEl = document.getElementById("cursorChunk");
  const cursorInspectEl = document.getElementById("cursorInspect");
  const tileRetryEl = document.getElementById("tileRetry");
  const unchartedValue = document.getElementById("unchartedValue");
  const STYLE_KEY = "mcwebview_uncharted_style";
  function prefersMist() {
    try {
      return localStorage.getItem(STYLE_KEY) !== "Classic";
    } catch {
      return true;
    }
  }
  const elevationLegendEl = document.getElementById("elevationLegend");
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
  const cardVoiceRowEl = document.getElementById("cardVoiceRow");
  const cardVoiceBadgeEl = document.getElementById("cardVoiceBadge");
  const cardFollowBtn = document.getElementById("cardFollowBtn");
  const cardCopyTpBtn = document.getElementById("cardCopyTpBtn");
  const cardCopyLinkBtn = document.getElementById("cardCopyLinkBtn");
  const cardCloseBtn = document.getElementById("cardCloseBtn");

  // Pin Card Elements
  const pinCardEl = document.getElementById("pinCard");
  const pinCardIconEl = document.getElementById("pinCardIcon");
  const pinCardNameEl = document.getElementById("pinCardName");
  const pinCardLockBadgeEl = document.getElementById("pinCardLockBadge");
  const pinCardCategoryEl = document.getElementById("pinCardCategory");
  const pinCardDimensionEl = document.getElementById("pinCardDimension");
  const pinCardXEl = document.getElementById("pinCardX");
  const pinCardYEl = document.getElementById("pinCardY");
  const pinCardZEl = document.getElementById("pinCardZ");
  const pinCardPortalBoxEl = document.getElementById("pinCardPortalBox");
  const pinCardPortalCoordsEl = document.getElementById("pinCardPortalCoords");
  const pinCardPortalJumpBtn = document.getElementById("pinCardPortalJumpBtn");
  const pinCardNoteEl = document.getElementById("pinCardNote");
  const pinCardAuthorEl = document.getElementById("pinCardAuthor");
  const pinCardDistanceEl = document.getElementById("pinCardDistance");
  const pinCardCopyTpBtn = document.getElementById("pinCardCopyTpBtn");
  const pinCardCopyLinkBtn = document.getElementById("pinCardCopyLinkBtn");
  const pinCardEditBtn = document.getElementById("pinCardEditBtn");
  const pinCardDeleteBtn = document.getElementById("pinCardDeleteBtn");
  const pinCardCloseBtn = document.getElementById("pinCardCloseBtn");
  const pinCardErrorEl = document.getElementById("pinCardError");

  // Death Card Elements
  const deathCardEl = document.getElementById("deathCard");
  const deathCardAvatarEl = document.getElementById("deathCardAvatar");
  const deathCardPlayerEl = document.getElementById("deathCardPlayer");
  const deathCardDimensionEl = document.getElementById("deathCardDimension");
  const deathCardXEl = document.getElementById("deathCardX");
  const deathCardYEl = document.getElementById("deathCardY");
  const deathCardZEl = document.getElementById("deathCardZ");
  const deathCardMessageEl = document.getElementById("deathCardMessage");
  const deathCardTimeEl = document.getElementById("deathCardTime");
  const deathCardDistanceEl = document.getElementById("deathCardDistance");
  const deathCardCopyTpBtn = document.getElementById("deathCardCopyTpBtn");
  const deathCardCopyLinkBtn = document.getElementById("deathCardCopyLinkBtn");
  const deathCardCloseBtn = document.getElementById("deathCardCloseBtn");

  // Pin Modal Elements
  const pinModalBackdropEl = document.getElementById("pinModalBackdrop");
  const pinModalTitleEl = document.getElementById("pinModalTitle");
  const pinModalCloseBtn = document.getElementById("pinModalCloseBtn");
  const pinModalFormEl = document.getElementById("pinModalForm");
  const pinNameInputEl = document.getElementById("pinNameInput");
  const pinModalCategoriesEl = document.getElementById("pinModalCategories");
  const pinDimSelectEl = document.getElementById("pinDimSelect");
  const pinXInputEl = document.getElementById("pinXInput");
  const pinYInputEl = document.getElementById("pinYInput");
  const pinZInputEl = document.getElementById("pinZInput");
  const pinRadiusInputEl = document.getElementById("pinRadiusInput");
  const pinNoteInputEl = document.getElementById("pinNoteInput");
  const pinAuthorInputEl = document.getElementById("pinAuthorInput");
  const pinModalErrorEl = document.getElementById("pinModalError");
  const pinModalCancelBtn = document.getElementById("pinModalCancelBtn");
  const pinModalSaveBtn = document.getElementById("pinModalSaveBtn");

  // Map Controls
  const layersBtn = document.getElementById("layersBtn");
  const layersPopoverEl = document.getElementById("layersPopover");
  const toggleTerrainBtn = document.getElementById("toggleTerrainBtn");
  const toggleElevationBtn = document.getElementById("toggleElevationBtn");
  const toggleGridBtn = document.getElementById("toggleGridBtn");
  const toggleTrailsBtn = document.getElementById("toggleTrailsBtn");
  const togglePinsBtn = document.getElementById("togglePinsBtn");
  const toggleDeathsBtn = document.getElementById("toggleDeathsBtn");
  const toggleDayNightBtn = document.getElementById("toggleDayNightBtn");
  const toggleAreasBtn = document.getElementById("toggleAreasBtn");
  const toggleOfflineBtn = document.getElementById("toggleOfflineBtn");
  const toggleSnowBtn = document.getElementById("toggleSnowBtn");
  const holidayOverlayEl = document.getElementById("holidayOverlay");
  const measureModeBtn = document.getElementById("measureModeBtn");
  const addPinModeBtn = document.getElementById("addPinModeBtn");
  const fitSpawnBtn = document.getElementById("fitSpawnBtn");

  // App State
  const state = {
    data: null,
    activeDimension: "minecraft:overworld",
    sidebarTab: "players", // players | pins | feed
    sidebarOpen: window.innerWidth > 1080,
    layersOpen: false,
    coordsCopiedTimer: null,
    linkCopiedTimer: null,
    noticesOffset: 0,
    pendingDeepLink: null,
    hashSyncTimer: null,
    lastHashKey: "",
    lastSyncedHash: "",
    lastHashFlushAt: 0,
    selectedUuid: null,
    selectedPinId: null,
    selectedDeathId: null,
    hoveredDeathId: null,
    following: false,
    showTerrain: true,
    showElevation: false,
    showGrid: true,
    showMist: prefersMist(),
    showTrails: true,
    showPins: true,
    showDeaths: true,
    showAreas: true,
    showOffline: false,
    offlinePlayers: [],
    showDayNight: false,
    showSnow: (() => {
      try {
        return localStorage.getItem("mcwebview_snow_v1") === "1";
      } catch {
        return false;
      }
    })(),
    addPinMode: false,
    measureMode: false,
    measureStart: null,
    measureEnd: null,
    hasHoverCursor: false,
    inspectTimer: null,
    inspectSeq: 0,
    lastInspectKey: "",
    pins: [],
    pinsEnabled: true,
    pinSearchQuery: "",
    pinCategoryFilter: "all",
    activity: [],
    leaderboards: { playtime: [], distance: [], deaths: [] },
    activityEnabled: true,
    feedSubTab: "live",
    feedFilter: "all",
    leaderboardMetric: "playtime",
    lastSeenActivityId: 0,
    tileSize: 512,
    tileCache: new Map(),
    demoTileCache: new Map(),
    coverage: { key: "", areaSignature: "", timer: null, request: null, overlay: null },
    community: {
      open: false,
      data: null,
      request: null,
      seq: 0,
      lastAttemptAt: 0,
      expiryTimer: null,
      expiryAt: 0,
      signature: "",
      focusedEventId: null,
      pendingEventId: null,
      walkthroughStep: -1,
    },
    demoMode: new URLSearchParams(window.location.search).get("demo") === "1" || window.location.protocol === "file:",
    holidayPreview: new URLSearchParams(window.location.search).get("holiday") === "1",
    holidayMode: false,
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
    viewW: 1,
    viewH: 1,
    lastScaleWidth: -1,
    lastScaleLabel: "",
    pollInFlight: false,
    cursor: { x: 0, z: 0 },
    hoveredUuid: null,
    hoveredPinId: null,
    // Interpolated player states keyed by uuid
    trackedPlayers: new Map(),
    avatarCache: new Map(),
    renderCache: {
      dimTabs: "",
      sidebar: "",
      pins: "",
      activity: "",
      leaderboards: "",
    },
    lastFrameTime: performance.now(),
    modal: {
      open: false,
      mode: "add", // add | edit
      pinId: null,
      category: "base",
      submitting: false,
    },
    deleteConfirmPinId: null,
    deleteConfirmTimer: null,
  };

  let snowUserOverride = false;

  function canEditPins() {
    return state.demoMode || Boolean(state.pinsEnabled);
  }

  function loadSavedAuthor() {
    try {
      return localStorage.getItem(AUTHOR_STORAGE_KEY) || "";
    } catch {
      return "";
    }
  }

  function saveAuthor(name) {
    try {
      localStorage.setItem(AUTHOR_STORAGE_KEY, name);
    } catch {
      // Ignore storage failures
    }
  }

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

  function buildAvatarUrl(uuid, name, rev) {
    const params = [];
    if (uuid) params.push("uuid=" + encodeURIComponent(uuid));
    if (name) params.push("name=" + encodeURIComponent(name));
    if (rev) params.push("v=" + encodeURIComponent(rev));
    return "/api/avatar?" + params.join("&");
  }

  function refreshAvatarSurfaces() {
    state.renderCache.sidebar = "";
    state.renderCache.activity = "";
    state.renderCache.leaderboards = "";
    if (state.data) {
      renderSidebar(state.data);
      updateSelectedPlayerCard();
      if (state.sidebarTab === "feed") {
        renderFeedPanel();
      }
    }
  }

  function loadAvatarIntoEntry(entry, url, rev) {
    entry.loadingRev = rev || "";
    const realImg = new Image();
    realImg.onload = () => {
      if (realImg.naturalWidth > 0) {
        entry.img = realImg;
        entry.loaded = true;
        entry.failed = false;
        entry.src = url;
        entry.rev = rev || entry.rev;
        refreshAvatarSurfaces();
      }
    };
    realImg.onerror = () => {
      entry.failed = true;
    };
    realImg.src = url;
  }

  function getAvatarEntry(uuid, name, rev) {
    const cleanUuid = (uuid || "").trim().toLowerCase();
    const hasUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanUuid)
      || /^[0-9a-f]{32}$/i.test(cleanUuid);
    const cleanName = (name || "").trim();
    const effectiveRev = rev || (hasUuid ? (state.trackedPlayers.get(uuid)?.avatarRev || "") : "");
    const key = hasUuid ? cleanUuid : ("name:" + cleanName.toLowerCase());

    let entry = state.avatarCache.get(key);
    if (entry) {
      if (!state.demoMode && effectiveRev && effectiveRev !== entry.rev && effectiveRev !== entry.loadingRev && (hasUuid || cleanName)) {
        loadAvatarIntoEntry(entry, buildAvatarUrl(hasUuid ? cleanUuid : "", cleanName, effectiveRev), effectiveRev);
      }
      return entry;
    }

    const fallbackSrc = makeFallbackAvatar(cleanName || "?");
    const fallbackImg = new Image();
    fallbackImg.src = fallbackSrc;
    entry = {
      img: fallbackImg,
      loaded: false,
      failed: false,
      src: fallbackSrc,
      fallbackSrc,
      rev: "",
      loadingRev: "",
    };
    state.avatarCache.set(key, entry);

    if (!state.demoMode && (hasUuid || cleanName)) {
      loadAvatarIntoEntry(entry, buildAvatarUrl(hasUuid ? cleanUuid : "", cleanName, effectiveRev), effectiveRev);
    } else {
      entry.loaded = true;
    }
    return entry;
  }

  // Demo Data Generator (for previewing without a live server)
  const demoActors = [
    { name: "Alex", uuid: "00000000-0000-0000-0000-000000000001", dim: "minecraft:overworld", cx: 40, cz: -30, rx: 140, rz: 110, speed: 0.22, phase: 0.2, y: 71, health: 20, ping: 24, gamemode: "survival", voice: { connected: true, speaking: true, muted: false, group: "Spawn Squad" } },
    { name: "Steve", uuid: "00000000-0000-0000-0000-000000000002", dim: "minecraft:overworld", cx: -180, cz: 120, rx: 95, rz: 160, speed: -0.18, phase: 1.7, y: 64, health: 17.5, ping: 41, gamemode: "survival", voice: { connected: true, speaking: false, muted: false, group: "Spawn Squad" } },
    { name: "KaiBuilder", uuid: "00000000-0000-0000-0000-000000000003", dim: "minecraft:overworld", cx: 210, cz: 185, rx: 65, rz: 50, speed: 0.31, phase: 3.1, y: 92, health: 20, ping: 18, gamemode: "creative", voice: { connected: true, speaking: false, muted: true, group: "Builders" } },
    { name: "NetherRunner", uuid: "00000000-0000-0000-0000-000000000004", dim: "minecraft:the_nether", cx: -35, cz: 60, rx: 85, rz: 70, speed: 0.28, phase: 0.9, y: 118, health: 14, ping: 63, gamemode: "survival", voice: { connected: true, speaking: true, muted: false, group: "" } },
    { name: "EnderScout", uuid: "00000000-0000-0000-0000-000000000005", dim: "minecraft:the_end", cx: 0, cz: 0, rx: 120, rz: 120, speed: 0.25, phase: 2.4, y: 62, health: 19, ping: 32, gamemode: "survival", voice: null },
  ];

  const demoPins = [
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
      worldTime: Math.floor((11200 + t * 80) % 24000) + 24000 * 14,
      weather: "clear",
      spawn: { x: 0, y: 64, z: 0 },
      dimensions: ["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"],
      players,
      pins: demoPins.map((p) => ({ ...p })),
      portalPairs: [
        {id: "demo-hub-link", overworldId: "demo-ow-portal", netherId: "demo-nether-portal"},
        {id: "demo-east-link", overworldId: "demo-ow-east-portal", netherId: "demo-nether-east-portal"},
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

  // Polling / Data Ingestion
  async function pollStatus() {
    if (document.hidden && state.data) {
      return;
    }
    if (state.demoMode) {
      ingestSnapshot(generateDemoSnapshot(), "demo");
      return;
    }
    if (state.pollInFlight) {
      return;
    }

    state.pollInFlight = true;
    try {
      const res = await fetch("/api/status", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (state.demoMode) return;
      state.consecutiveFailures = 0;
      ingestSnapshot(json, "live");
      maybeRefreshCommunity();
    } catch (_err) {
      if (state.demoMode) return;
      state.consecutiveFailures++;
      invalidateCommunityData({ resetThrottle: true });
      if ((!state.data && state.consecutiveFailures >= 2) || state.consecutiveFailures >= 3) {
        setConnectionState("offline");
        syncModeBanner();
      }
    } finally {
      state.pollInFlight = false;
    }
  }

  function ingestSnapshot(snapshot, mode) {
    state.data = snapshot;
    state.pins = Array.isArray(snapshot.pins) ? snapshot.pins : [];
    state.portalPairs = Array.isArray(snapshot.portalPairs) ? snapshot.portalPairs : [];
    state.offlinePlayers = Array.isArray(snapshot.offlinePlayers) ? snapshot.offlinePlayers : [];
    state.pinsEnabled = state.demoMode ? true : Boolean(snapshot.pinsEnabled);
    state.activityEnabled = state.demoMode ? true : snapshot.activityEnabled !== false;
    state.activity = Array.isArray(snapshot.activity) ? snapshot.activity : [];
    state.leaderboards = snapshot.leaderboards || { playtime: [], distance: [], deaths: [] };
    tabFeedBtn.classList.toggle("hidden", !state.activityEnabled && !state.demoMode);
    if (!state.activityEnabled && !state.demoMode && state.sidebarTab === "feed") {
      setSidebarTab("players");
    }
    const latestEventId = state.activity.length > 0 ? (state.activity[0].id || 0) : 0;
    if (state.sidebarTab === "feed") {
      state.lastSeenActivityId = Math.max(state.lastSeenActivityId, latestEventId);
      feedUnreadDotEl.classList.add("hidden");
    } else if (latestEventId > state.lastSeenActivityId) {
      feedUnreadDotEl.classList.remove("hidden");
    }
    if (snapshot.tileStats?.tileSize) {
      state.tileSize = snapshot.tileStats.tileSize;
    }
    setConnectionState(mode);
    if (mode === "demo" && state.demoMode) {
      applyDemoCommunity();
    } else {
      renderCommunity();
    }

    syncModeBanner();

    if (!canEditPins() && state.addPinMode) {
      setAddPinMode(false);
    }
    updatePinEditControls();
    syncDemoTourBar();
    if (pendingDemoTour && state.demoMode) {
      pendingDemoTour = false;
      startDemoPortalTour();
    }

    // Apply initial deep-link (wins over default spawn-center) or initialize on world spawn
    const dims = getAvailableDimensions(snapshot);
    if (state.pendingDeepLink) {
      const dl = state.pendingDeepLink;
      state.pendingDeepLink = null;
      applyDeepLink(dl, true);
      if (!dims.includes(state.activeDimension) && dims.length > 0) {
        setActiveDimension(dims[0], true);
      }
    } else if (!state.camera.initialized && snapshot.spawn) {
      state.camera.x = state.camera.targetX = snapshot.spawn.x || 0;
      state.camera.z = state.camera.targetZ = snapshot.spawn.z || 0;
      state.camera.initialized = true;
      state.lastHashKey = formatMapHash(
        state.activeDimension,
        state.camera.targetX,
        state.camera.targetZ,
        state.camera.targetZoom
      );
    }

    // Sync tracked players & trails
    const parseServerTrail = (rawTrail, fallbackX, fallbackZ) => {
      if (!Array.isArray(rawTrail) || rawTrail.length === 0) {
        return [{ x: fallbackX, z: fallbackZ }];
      }
      const pts = [];
      for (const pair of rawTrail) {
        if (Array.isArray(pair) && Number.isFinite(pair[0]) && Number.isFinite(pair[1])) {
          pts.push({ x: pair[0], z: pair[1] });
        } else if (pair && Number.isFinite(pair.x) && Number.isFinite(pair.z)) {
          pts.push({ x: pair.x, z: pair.z });
        }
      }
      if (pts.length === 0) return [{ x: fallbackX, z: fallbackZ }];
      return pts.length > TRAIL_MAX_POINTS ? pts.slice(pts.length - TRAIL_MAX_POINTS) : pts;
    };

    const seen = new Set();
    const players = snapshot.players || [];
    for (const p of players) {
      seen.add(p.uuid);
      let tracked = state.trackedPlayers.get(p.uuid);
      const hasServerTrail = Array.isArray(p.trail) && p.trail.length > 0;
      if (!tracked) {
        tracked = {
          ...p,
          renderX: p.x,
          renderZ: p.z,
          renderYaw: p.yaw,
          trail: parseServerTrail(p.trail, p.x, p.z),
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
          tracked.trail = hasServerTrail
            ? parseServerTrail(p.trail, p.x, p.z)
            : [{ x: p.x, z: p.z }];
        } else if (hasServerTrail) {
          tracked.trail = parseServerTrail(p.trail, p.x, p.z);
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
        if (!p.voice) {
          tracked.voice = null;
        }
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
    if (!dims.includes(state.activeDimension) && dims.length > 0) {
      setActiveDimension(dims[0], true);
    }

    renderHeader(snapshot);
    renderDimensionTabs(snapshot, dims);
    renderSidebar(snapshot);
    renderPinsSidebar();
    refreshCollections();
    if (!pendingCollections.length) applyPendingAtlasTarget();
    if (state.sidebarTab === "feed") {
      renderFeedPanel();
    }
    updateSelectedPlayerCard();
    updateSelectedPinCard();
    updateSelectedDeathCard();
  }

  function getAvailableDimensions(snapshot) {
    const dims = Array.isArray(snapshot.dimensions) ? [...snapshot.dimensions] : [];
    for (const p of snapshot.players || []) {
      if (p.dimension && !dims.includes(p.dimension)) {
        dims.push(p.dimension);
      }
    }
    for (const pin of snapshot.pins || []) {
      if (pin.dimension && !dims.includes(pin.dimension)) {
        dims.push(pin.dimension);
      }
    }
    if (dims.length === 0) {
      return ["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"];
    }
    return dims;
  }

  function setSidebarOpen(open) {
    state.sidebarOpen = Boolean(open);
    sidebarEl.classList.toggle("open", state.sidebarOpen);
    sidebarEl.inert = !state.sidebarOpen;
    sidebarEl.setAttribute("aria-hidden", String(!state.sidebarOpen));
    document.body.classList.toggle("sidebar-open", state.sidebarOpen);
    toggleSidebarBtn.classList.toggle("active", state.sidebarOpen);
    toggleSidebarBtn.setAttribute("aria-expanded", String(state.sidebarOpen));
    if (!state.sidebarOpen && sidebarEl.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }

  function closeSidebarOnMobile() {
    if (window.innerWidth <= 960) {
      setSidebarOpen(false);
    }
  }

  function setLayersOpen(open) {
    if (open && coverageOpen()) setCoverageOpen(false, false);
    state.layersOpen = Boolean(open);
    layersPopoverEl.classList.toggle("hidden", !state.layersOpen);
    layersBtn.classList.toggle("active", state.layersOpen);
    layersBtn.setAttribute("aria-expanded", String(state.layersOpen));
  }

  function syncLayerButton(btn, active) {
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", String(active));
  }

  function syncHolidayMode() {
    const data = state.community.data;
    const liveHoliday = Boolean(
      !state.demoMode &&
      data &&
      data.mode === "live" &&
      data.holidayMode === true
    );
    const active = state.holidayPreview || liveHoliday;
    const wasActive = state.holidayMode === true;
    state.holidayMode = active;
    document.body.classList.toggle("holiday-mode", active);
    if (holidayOverlayEl) {
      holidayOverlayEl.classList.toggle("hidden", !active);
      holidayOverlayEl.setAttribute("aria-hidden", String(!active));
    }
    if (active) {
      let savedSnow = null;
      try {
        savedSnow = localStorage.getItem("mcwebview_snow_v1");
      } catch {
        savedSnow = null;
      }
      if (!snowUserOverride && savedSnow === null) {
        state.showSnow = true;
        syncLayerButton(toggleSnowBtn, true);
      }
    } else if (wasActive && !snowUserOverride) {
      let savedSnow = false;
      try {
        savedSnow = localStorage.getItem("mcwebview_snow_v1") === "1";
      } catch {
        savedSnow = false;
      }
      state.showSnow = savedSnow;
      syncLayerButton(toggleSnowBtn, savedSnow);
    }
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
    const showLoading = !state.data && mode === "connecting";
    mapLoadingOverlayEl.classList.toggle("hidden", !showLoading);
    const hideDemoBtn = mode === "live" && !state.demoMode;
    demoToggleBtn.classList.toggle("hidden", hideDemoBtn);
    demoToggleBtn.classList.toggle("active", state.demoMode);
  }

  function setDemoMode(enabled) {
    state.demoMode = enabled;
    invalidateCommunityData({ resetThrottle: true });
    if (!enabled) {
      pendingDemoTour = false;
      exitDemoPortalTour();
      demoCollections = createDemoCollections();
    }
    coverageAreaSelect.value = "";
    pendingAtlasTarget = null;
    resetCoverageData();
    clearSharedRoute();
    loadRouteDraft();
    resetCollections();
    state.trackedPlayers.clear();
    state.avatarCache.clear();
    state.renderCache = { dimTabs: "", sidebar: "", pins: "", activity: "", leaderboards: "" };
    clearSelection();
    state.consecutiveFailures = 0;
    syncDemoTourBar();
    pollStatus();
  }

  function updateNoticesOffset() {
    const hasNotice =
      !bannerNoticeEl.classList.contains("hidden") ||
      !atlasViewNoticeEl.classList.contains("hidden") ||
      !renderProgressPillEl.classList.contains("hidden");
    const h = hasNotice ? Math.ceil(hudTopNoticesEl.getBoundingClientRect().height) + 8 : 0;
    if (h !== state.noticesOffset) {
      state.noticesOffset = h;
      document.documentElement.style.setProperty("--hud-notices-h", `${h}px`);
    }
  }

  function showBanner(text, actionLabel, actionCb) {
    bannerTextEl.textContent = text;
    bannerNoticeEl.classList.remove("measure-banner");
    bannerNoticeEl.classList.remove("hidden");
    if (actionLabel && actionCb) {
      bannerActionEl.textContent = actionLabel;
      bannerActionEl.onclick = actionCb;
      bannerActionEl.classList.remove("hidden");
    } else {
      bannerActionEl.classList.add("hidden");
    }
    updateNoticesOffset();
  }

  function hideBanner() {
    bannerNoticeEl.classList.remove("measure-banner");
    bannerNoticeEl.classList.add("hidden");
    updateNoticesOffset();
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
    serverVersionEl.textContent = snapshot.version || "1.21.11";
    onlineCountEl.textContent = String(snapshot.onlineCount ?? 0);
    maxPlayersEl.textContent = String(snapshot.maxPlayers ?? 0);
    worldClockEl.textContent = formatMcClock(snapshot.worldTime || 0, snapshot.weather || "clear");

    const tpsNum = Number(snapshot.tps ?? 20);
    const tps = tpsNum.toFixed(1);
    const mspt = Number(snapshot.mspt ?? 0).toFixed(1);
    tpsValueEl.textContent = tps;
    tpsPillEl.title = `Server TPS: ${tps} · MSPT: ${mspt} ms`;
    // Only show TPS warning pill when server performance dips below 18 TPS
    tpsPillEl.classList.toggle("hidden", tpsNum >= 18);
    tpsPillEl.classList.toggle("warn", tpsNum < 18 && tpsNum >= 15);
    tpsPillEl.classList.toggle("bad", tpsNum < 15);

    const queued = Number(snapshot.tileStats?.queuedChunks ?? 0);
    const renderTotal = Number(snapshot.tileStats?.renderTotal ?? 0);
    const renderDone = Math.min(renderTotal, Math.max(0, Number(snapshot.tileStats?.renderDone ?? 0)));
    if (queued > 0) {
      if (renderTotal > 0) {
        const pct = Math.min(100, Math.round((renderDone / renderTotal) * 100));
        renderProgressTextEl.textContent = `Rendering ${renderDone.toLocaleString()} / ${renderTotal.toLocaleString()} (${pct}%)…`;
      } else {
        renderProgressTextEl.textContent = `Rendering ${queued.toLocaleString()} chunk${queued === 1 ? "" : "s"}…`;
      }
      renderProgressPillEl.classList.remove("hidden");
    } else {
      renderProgressPillEl.classList.add("hidden");
    }
    updateNoticesOffset();

    const updated = snapshot.updatedAt ? new Date(snapshot.updatedAt).toLocaleTimeString() : "—";
    const tileRegions = snapshot.tileStats?.regions ?? 0;
    const tileNote = tileRegions > 0 ? ` · ${tileRegions} tile${tileRegions === 1 ? "" : "s"}` : "";
    lastUpdatedEl.textContent = `Updated ${updated}${tileNote}`;
  }

  function renderDimensionTabs(snapshot, dims) {
    const counts = new Map();
    for (const p of snapshot.players || []) {
      counts.set(p.dimension, (counts.get(p.dimension) || 0) + 1);
    }

    const sig = `${state.activeDimension}|${dims.map((d) => `${d}:${counts.get(d) || 0}`).join(",")}`;
    if (sig === state.renderCache.dimTabs) return;
    state.renderCache.dimTabs = sig;

    dimensionTabsEl.innerHTML = "";
    for (const dimId of dims) {
      const meta = getDimMeta(dimId);
      const count = counts.get(dimId) || 0;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dim-tab" + (dimId === state.activeDimension ? " active" : "");
      btn.dataset.dimension = dimId;
      btn.innerHTML = `<span class="dim-dot" style="background:${meta.color}"></span><span>${escapeHtml(meta.label)}</span><span class="dim-count">${count}</span>`;
      btn.addEventListener("click", () => {
        setActiveDimension(dimId);
        state.following = false;
        updateSelectedPlayerCard();
      });
      dimensionTabsEl.appendChild(btn);
    }
  }

  function setActiveDimension(dimId, skipHashSync = false) {
    const prevDim = state.activeDimension;
    state.activeDimension = dimId;
    const coverageArea = getCoverageAreaPin();
    if (coverageArea && coverageArea.dimension !== dimId) coverageAreaSelect.value = "";
    if (prevDim !== dimId && (state.measureStart || state.measureEnd)) {
      state.measureStart = null;
      state.measureEnd = null;
      if (state.measureMode) {
        syncModeBanner();
      }
    }
    const known = dimId in DIMENSION_META ? dimId : "custom";
    document.body.setAttribute("data-dimension", known);
    if (state.data) {
      renderDimensionTabs(state.data, getAvailableDimensions(state.data));
      renderSidebar(state.data);
      renderPinsSidebar();
    }
    updatePortalHint();
    setCursorInspectDisplay(null, null);
    if (!skipHashSync) {
      scheduleHashSync();
    }
  }

  function setSidebarTab(tab) {
    state.sidebarTab = tab;
    const isPlayers = tab === "players";
    const isPins = tab === "pins";
    const isFeed = tab === "feed";
    tabPlayersBtn.classList.toggle("active", isPlayers);
    tabPlayersBtn.setAttribute("aria-selected", String(isPlayers));
    tabPinsBtn.classList.toggle("active", isPins);
    tabPinsBtn.setAttribute("aria-selected", String(isPins));
    tabFeedBtn.classList.toggle("active", isFeed);
    tabFeedBtn.setAttribute("aria-selected", String(isFeed));
    playersPanelEl.classList.toggle("hidden", !isPlayers);
    pinsPanelEl.classList.toggle("hidden", !isPins);
    feedPanelEl.classList.toggle("hidden", !isFeed);
    if (isPins) {
      renderPinsSidebar();
      refreshCollections();
    } else if (isFeed) {
      const latestEventId = state.activity.length > 0 ? (state.activity[0].id || 0) : 0;
      state.lastSeenActivityId = Math.max(state.lastSeenActivityId, latestEventId);
      feedUnreadDotEl.classList.add("hidden");
      renderFeedPanel();
    }
  }

  function setFeedSubTab(subTab) {
    state.feedSubTab = subTab;
    const isLive = subTab === "live";
    feedSubLiveBtn.classList.toggle("active", isLive);
    feedSubLiveBtn.setAttribute("aria-selected", String(isLive));
    feedSubBoardBtn.classList.toggle("active", !isLive);
    feedSubBoardBtn.setAttribute("aria-selected", String(!isLive));
    feedFilterChipsEl.classList.toggle("hidden", !isLive);
    leaderboardMetricChipsEl.classList.toggle("hidden", isLive);
    activityListEl.classList.toggle("hidden", !isLive);
    leaderboardListEl.classList.toggle("hidden", isLive);
    renderFeedPanel();
  }

  function formatRelativeTime(ts) {
    if (!ts) return "";
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 10) return "just now";
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  function formatPlaytime(seconds) {
    const totalMin = Math.floor((seconds || 0) / 60);
    const hrs = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    return hrs > 0 ? `${hrs.toLocaleString()}h ${mins}m` : `${mins}m`;
  }

  function formatDistance(blocks) {
    const b = blocks || 0;
    return b >= 1000 ? `${(b / 1000).toFixed(1)} km` : `${b.toLocaleString()} m`;
  }

  function renderFeedPanel() {
    if (state.feedSubTab === "live") {
      renderActivityFeed();
      return;
    }
    renderLeaderboards();
  }

  function renderActivityFeed() {
    const items = (state.activity || []).filter((ev) => {
      if (state.feedFilter === "chat") return ev.type === "chat";
      if (state.feedFilter === "events") return ev.type !== "chat";
      return true;
    });

    const sig = items.length === 0
      ? `empty|${state.feedFilter}`
      : `${state.feedFilter}|` + items.map((ev) => {
          const av = (ev.player || ev.uuid) ? getAvatarEntry(ev.uuid, ev.player || "Player").src : "";
          return `${ev.id}|${ev.type}|${ev.player}|${ev.uuid || ""}|${av}|${ev.message}|${ev.dimension}|${ev.x}|${ev.y}|${ev.z}|${formatRelativeTime(ev.timestamp)}`;
        }).join(";");
    if (sig === state.renderCache.activity) return;
    state.renderCache.activity = sig;

    const prevScroll = activityListEl.scrollTop;
    if (items.length === 0) {
      activityListEl.innerHTML = `<div class="empty-state"><p><strong>No activity yet.</strong></p><p>Chat messages, joins, leaves, deaths, and advancements will stream here live.</p></div>`;
      return;
    }
    activityListEl.innerHTML = "";
    for (const ev of items) {
      const card = document.createElement("div");
      card.className = "feed-item";
      const typeLabel = ev.type === "advancement" ? "Advancement" : (ev.type || "event");
      const hasActor = Boolean(ev.player || ev.uuid);
      const avatar = hasActor ? getAvatarEntry(ev.uuid, ev.player || "Player") : null;
      const bodyHtml = ev.type === "chat"
        ? `<span class="feed-player">${escapeHtml(ev.player || "Player")}:</span> ${escapeHtml(ev.message || "")}`
        : (ev.type === "join" || ev.type === "leave")
          ? `<span class="feed-player">${escapeHtml(ev.player || "Player")}</span> ${escapeHtml(ev.message || "")}`
          : escapeHtml(ev.message || "");
      const hasCoords = ev.dimension && Number.isFinite(ev.x) && Number.isFinite(ev.z);
      card.innerHTML = `
        <div class="feed-item-top">
          <span class="feed-badge"><span class="feed-dot ${escapeHtml(ev.type || "event")}"></span>${escapeHtml(typeLabel)}</span>
          <span class="feed-time">${formatRelativeTime(ev.timestamp)}</span>
        </div>
        <div class="feed-body">
          ${avatar ? `<img class="feed-avatar" src="${avatar.src}" alt="" width="18" height="18">` : ""}
          <span class="feed-body-text">${bodyHtml}</span>
        </div>
        ${hasCoords ? `<button class="feed-coords-btn" type="button" title="Jump map to death location">${escapeHtml(getDimMeta(ev.dimension).short)} · ${Math.round(ev.x)}, ${Math.round(ev.y ?? 64)}, ${Math.round(ev.z)}</button>` : ""}
      `;
      if (avatar) {
        const avEl = card.querySelector(".feed-avatar");
        if (avEl) {
          avEl.onerror = () => {
            avEl.onerror = null;
            avEl.src = avatar.fallbackSrc;
          };
        }
      }
      if (hasCoords) {
        card.querySelector(".feed-coords-btn").addEventListener("click", () => {
          const isRecentDeath =
            ev.type === "death" &&
            state.showDeaths &&
            typeof ev.timestamp === "number" &&
            Date.now() - ev.timestamp <= DEATH_MARKER_TTL_MS;
          if (isRecentDeath) {
            focusDeath(ev.id, true);
          } else {
            state.following = false;
            setActiveDimension(ev.dimension, true);
            state.camera.targetX = ev.x;
            state.camera.targetZ = ev.z;
            if (state.camera.targetZoom < 1.0) state.camera.targetZoom = 1.25;
            scheduleHashSync();
          }
          closeSidebarOnMobile();
        });
      }
      activityListEl.appendChild(card);
    }
    activityListEl.scrollTop = prevScroll;
  }

  function renderLeaderboards() {
    const metric = state.leaderboardMetric || "playtime";
    const entries = state.leaderboards?.[metric] || [];

    const sig = entries.length === 0
      ? `empty|${metric}`
      : `${metric}|` + entries.map((e) => {
          const av = getAvatarEntry(e.uuid, e.name || "Unknown").src;
          return `${e.uuid || ""}|${e.name}|${av}|${e.value}|${e.online ? 1 : 0}`;
        }).join(";");
    if (sig === state.renderCache.leaderboards) return;
    state.renderCache.leaderboards = sig;

    const prevScroll = leaderboardListEl.scrollTop;
    if (entries.length === 0) {
      leaderboardListEl.innerHTML = `<div class="empty-state"><p><strong>No stats recorded yet.</strong></p><p>Player playtime, distance traveled, and death totals appear here automatically.</p></div>`;
      return;
    }
    const maxVal = Math.max(1, ...entries.map((e) => Number(e.value || 0)));
    leaderboardListEl.innerHTML = "";
    entries.forEach((entry, idx) => {
      const rank = idx + 1;
      const val = Number(entry.value || 0);
      const pct = Math.max(6, Math.round((val / maxVal) * 100));
      const formatted = metric === "playtime"
        ? formatPlaytime(val)
        : metric === "distance"
          ? formatDistance(val)
          : `${val.toLocaleString()} ${val === 1 ? "death" : "deaths"}`;
      const avatar = getAvatarEntry(entry.uuid, entry.name || "Unknown");
      const row = document.createElement("div");
      row.className = "lb-row";
      row.innerHTML = `
        <div class="lb-fill" style="width:${pct}%"></div>
        <span class="lb-rank ${rank <= 3 ? `top-${rank}` : ""}">#${rank}</span>
        <span class="lb-name-wrap">
          <img class="lb-avatar" src="${avatar.src}" alt="" width="20" height="20">
          <span class="lb-name">${escapeHtml(entry.name || "Unknown")}</span>
          ${entry.online ? '<span class="lb-online-dot" title="Online now"></span>' : ""}
        </span>
        <span class="lb-val">${escapeHtml(formatted)}</span>
      `;
      const avEl = row.querySelector(".lb-avatar");
      if (avEl) {
        avEl.onerror = () => {
          avEl.onerror = null;
          avEl.src = avatar.fallbackSrc;
        };
      }
      leaderboardListEl.appendChild(row);
    });
    leaderboardListEl.scrollTop = prevScroll;
  }

  function updatePinEditControls() {
    const editable = canEditPins();
    addPinBtn.classList.toggle("hidden", !editable);
    addPinBtn.disabled = !editable;
    addPinModeBtn.classList.toggle("hidden", !editable);
    addPinModeBtn.disabled = !editable;
  }

  function computeMeasureStats(p1, p2, dimId) {
    const dx = Math.abs(Math.round(p2.x) - Math.round(p1.x));
    const dz = Math.abs(Math.round(p2.z) - Math.round(p1.z));
    const exactDist = Math.hypot(dx, dz);
    const blocks = Math.round(exactDist);
    let linkedLabel = "";
    if (dimId === "minecraft:overworld") {
      const nDist = Math.round(exactDist / 8);
      linkedLabel = `Nether 1:8: ${nDist.toLocaleString()} blocks`;
    } else if (dimId === "minecraft:the_nether") {
      const oDist = Math.round(exactDist * 8);
      linkedLabel = `Overworld 8:1: ${oDist.toLocaleString()} blocks`;
    }
    return { blocks, dx, dz, linkedLabel };
  }

  function computeDayNightOverlay(worldTime, weather, dimId) {
    if (dimId !== "minecraft:overworld") return null;
    const raw = Number.isFinite(worldTime) ? worldTime : 0;
    const ticks = ((raw % 24000) + 24000) % 24000;
    const isStorm = weather === "thunder";
    const isOvercast = weather === "rain" || isStorm;
    const lerp = (a, b, t) => a + (b - a) * t;
    const stormBoost = isStorm ? 0.06 : 0;

    let r, g, b, alpha, phase;
    if (ticks < 11500) {
      if (!isOvercast) return null;
      return { color: "rgba(30, 44, 66, 0.12)", phase: "day", alpha: 0.12 };
    } else if (ticks < 13500) {
      phase = "dusk";
      if (ticks < 12500) {
        const u = (ticks - 11500) / 1000;
        const startA = isOvercast ? 0.12 : 0;
        r = lerp(isOvercast ? 30 : 235, 235, u);
        g = lerp(isOvercast ? 44 : 115, 115, u);
        b = lerp(isOvercast ? 66 : 45, 45, u);
        alpha = lerp(startA, 0.26 + stormBoost * 0.5, u);
      } else if (ticks < 13000) {
        const u = (ticks - 12500) / 500;
        r = lerp(235, 48, u);
        g = lerp(115, 38, u);
        b = lerp(45, 92, u);
        alpha = lerp(0.26 + stormBoost * 0.5, 0.34 + stormBoost * 0.75, u);
      } else {
        const u = (ticks - 13000) / 500;
        r = lerp(48, 10, u);
        g = lerp(38, 20, u);
        b = lerp(92, 48, u);
        alpha = lerp(0.34 + stormBoost * 0.75, 0.42 + stormBoost, u);
      }
    } else if (ticks < 22500) {
      phase = "night";
      r = 10;
      g = 20;
      b = 48;
      alpha = 0.42 + stormBoost;
    } else {
      phase = "dawn";
      if (ticks < 23250) {
        const u = (ticks - 22500) / 750;
        r = lerp(10, 226, u);
        g = lerp(20, 138, u);
        b = lerp(48, 120, u);
        alpha = lerp(0.42 + stormBoost, 0.20 + stormBoost * 0.4, u);
      } else {
        const u = (ticks - 23250) / 750;
        const endA = isOvercast ? 0.12 : 0;
        r = lerp(226, isOvercast ? 30 : 226, u);
        g = lerp(138, isOvercast ? 44 : 138, u);
        b = lerp(120, isOvercast ? 66 : 120, u);
        alpha = lerp(0.20 + stormBoost * 0.4, endA, u);
      }
    }

    const a = Number(alpha.toFixed(3));
    if (a <= 0) return null;
    return {
      color: `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${a})`,
      phase,
      alpha: a,
    };
  }

  function syncModeBanner() {
    if (state.addPinMode) {
      showBanner("Add Pin Mode — click anywhere on the map to place a waypoint.", "Cancel", () => setAddPinMode(false));
    } else if (state.measureMode) {
      if (!state.measureStart) {
        showBanner("Measure Mode — click two points on the map to measure distance.", "Done", () => setMeasureMode(false));
      } else if (!state.measureEnd) {
        showBanner(
          `Measure Mode — click second point (start: ${state.measureStart.x}, ${state.measureStart.z})`,
          "Clear",
          clearMeasurePoints
        );
      } else {
        const stats = computeMeasureStats(state.measureStart, state.measureEnd, state.activeDimension);
        const suffix = stats.linkedLabel ? ` · ${stats.linkedLabel}` : "";
        showBanner(
          `${stats.blocks.toLocaleString()} blocks (ΔX ${stats.dx.toLocaleString()}, ΔZ ${stats.dz.toLocaleString()})${suffix}`,
          "Clear",
          clearMeasurePoints
        );
      }
      bannerNoticeEl.classList.add("measure-banner");
    } else if (state.demoMode) {
      showBanner("Demo Preview — simulated players & waypoints shown.", "Connect to Live", () => setDemoMode(false));
    } else if (state.connectionState === "offline") {
      if (!state.data) {
        showBanner("Cannot reach /api/status on this host.", "Try Demo Mode", () => setDemoMode(true));
      } else {
        showBanner("Connection lost — retrying automatically…");
      }
    } else {
      hideBanner();
    }
  }

  function clearMeasurePoints() {
    state.measureStart = null;
    state.measureEnd = null;
    syncModeBanner();
  }

  function setMeasureMode(enabled) {
    if (enabled) {
      if (state.addPinMode) {
        state.addPinMode = false;
        addPinModeBtn.classList.remove("active");
        addPinModeBtn.setAttribute("aria-pressed", "false");
      }
      setLayersOpen(false);
      state.hoveredUuid = null;
      state.hoveredPinId = null;
      state.hoveredDeathId = null;
      canvas.classList.remove("pointer");
    } else {
      state.measureStart = null;
      state.measureEnd = null;
    }
    state.measureMode = enabled;
    measureModeBtn.classList.toggle("active", enabled);
    measureModeBtn.setAttribute("aria-pressed", String(enabled));
    canvas.classList.toggle("crosshair", state.addPinMode || state.measureMode);
    syncModeBanner();
  }

  function setAddPinMode(enabled) {
    if (enabled && !canEditPins()) return;
    if (enabled && state.measureMode) {
      state.measureMode = false;
      state.measureStart = null;
      state.measureEnd = null;
      measureModeBtn.classList.remove("active");
      measureModeBtn.setAttribute("aria-pressed", "false");
    }
    state.addPinMode = enabled;
    addPinModeBtn.classList.toggle("active", enabled);
    addPinModeBtn.setAttribute("aria-pressed", String(enabled));
    canvas.classList.toggle("crosshair", state.addPinMode || state.measureMode);
    syncModeBanner();
  }

  function renderPinCategoryChips() {
    const items = [{ id: "all", label: "All", color: null }, ...PIN_CATEGORIES];
    pinCategoryChipsEl.innerHTML = "";
    for (const item of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = state.pinCategoryFilter === item.id;
      btn.className = "cat-chip" + (isActive ? " active" : "");
      if (isActive && item.color) {
        btn.style.borderColor = hexToRgba(item.color, 0.65);
        btn.style.background = hexToRgba(item.color, 0.16);
      }
      btn.innerHTML = (item.color ? `<span class="cat-dot" style="background:${item.color}"></span>` : "") + `<span>${escapeHtml(item.label)}</span>`;
      btn.addEventListener("click", () => {
        state.pinCategoryFilter = item.id;
        renderPinCategoryChips();
        renderPinsSidebar();
      });
      pinCategoryChipsEl.appendChild(btn);
    }
  }

  function normalizeAtlasQuery(value) {
    return String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "")
      .toLowerCase().replace(/[:_/-]/g, " ").replace(/\s+/g, " ").trim();
  }

  function getAtlasResults(query) {
    const terms = query.split(" ");
    const matches = [];
    for (const pin of state.pins) {
      const name = normalizeAtlasQuery(pin.name);
      const category = getPinCategory(pin.category).label;
      const dimension = getDimMeta(pin.dimension).label;
      const kind = pin.radius > 0 ? "Area" : "Waypoint";
      const searchText = normalizeAtlasQuery(`${pin.name} ${category} ${dimension} ${pin.dimension} ${kind}`);
      if (!terms.every((term) => searchText.includes(term))) continue;
      const rank = name === query ? 0 : name.startsWith(query) ? 1 : name.includes(query) ? 2 : 3;
      matches.push({ pin, category, dimension, kind, rank });
    }
    matches.sort((a, b) =>
      a.rank - b.rank ||
      a.pin.name.localeCompare(b.pin.name) ||
      a.dimension.localeCompare(b.dimension) ||
      String(a.pin.id).localeCompare(String(b.pin.id))
    );
    return matches;
  }

  const ATLAS_KIND_ORDER = ["place", "collection", "event"];
  const ATLAS_KIND_LABELS = {
    place: "Places",
    collection: "Collections",
    event: "Events",
  };
  const ATLAS_DIM_RANK = {
    Overworld: 0,
    "The Nether": 1,
    "The End": 2,
    "Multi-dimension": 100,
    "Scavenger hunts": 101,
    Other: 102,
  };

  function getAtlasDimensionGroup(dimLabels) {
    if (!dimLabels.length) return "Other";
    return dimLabels.length === 1 ? dimLabels[0] : "Multi-dimension";
  }

  function compareAtlasDimensionGroups(a, b) {
    const rankA = Object.prototype.hasOwnProperty.call(ATLAS_DIM_RANK, a) ? ATLAS_DIM_RANK[a] : 50;
    const rankB = Object.prototype.hasOwnProperty.call(ATLAS_DIM_RANK, b) ? ATLAS_DIM_RANK[b] : 50;
    return rankA - rankB || a.localeCompare(b);
  }

  function compareAtlasItems(a, b) {
    return a.rank - b.rank ||
      a.title.localeCompare(b.title) ||
      a.dimensionGroup.localeCompare(b.dimensionGroup) ||
      a.id.localeCompare(b.id);
  }

  function getAtlasSearchRank(query, rawTitle) {
    const name = normalizeAtlasQuery(rawTitle);
    if (name === query) return 0;
    if (name.startsWith(query)) return 1;
    if (name.includes(query)) return 2;
    return 3;
  }

  function getPublicEventClueTexts(event) {
    if (!event || event.huntMode !== true) return [];
    const sequential = event.sequentialClues !== false;
    if (sequential) {
      const firstClue = typeof event.firstClue === "string" ? event.firstClue.trim() : "";
      return firstClue ? [firstClue] : [];
    }
    const source = Array.isArray(event.clues) && event.clues.length
      ? event.clues
      : [typeof event.firstClue === "string" ? event.firstClue : ""];
    return source.slice(0, 20)
      .map((clue) => (typeof clue === "string" ? clue.trim() : ""))
      .filter(Boolean);
  }

  function getPublicEventDimensions(event) {
    if (!event || event.huntMode === true) return [];
    const destination = getEventDestination(event);
    if (!destination) return [];
    if (destination.type === "area") {
      return destination.available && destination.dimension
        ? [getDimMeta(destination.dimension).label]
        : [];
    }
    if (destination.type === "route" && Array.isArray(destination.stops)) {
      return [...new Set(
        destination.stops
          .filter((stop) => stop && !stop.missing && stop.dimension)
          .map((stop) => getDimMeta(stop.dimension).label)
      )];
    }
    return [];
  }

  function getUnifiedAtlasResults(query) {
    const terms = query.split(" ");
    const places = [];
    const collectionMatches = [];
    const events = [];

    for (const { pin, category, dimension, kind, rank } of getAtlasResults(query)) {
      const id = String(pin.id);
      const metadata = `${kind} · ${category} · ${dimension} · X ${Math.round(pin.x)}, Z ${Math.round(pin.z)}`;
      places.push({
        key: `place:${id}`,
        kindKey: "place",
        kindGroup: ATLAS_KIND_LABELS.place,
        dimensionGroup: dimension,
        id,
        title: pin.name,
        metadata,
        rank,
        pin,
      });
    }

    const pinById = new Map((state.pins || []).map((pin) => [pin.id, pin]));
    const visibleCollections = Array.isArray(collections) ? collections : [];
    for (const group of visibleCollections) {
      if (!group || typeof group.id !== "string") continue;
      const memberIds = Array.isArray(group.pinIds) ? group.pinIds : [];
      const seen = new Set();
      const validMembers = [];
      for (const pinId of memberIds) {
        if (seen.has(pinId)) continue;
        seen.add(pinId);
        const pin = pinById.get(pinId);
        if (pin) validMembers.push(pin);
      }
      const dimLabels = [...new Set(validMembers.map((pin) => getDimMeta(pin.dimension).label))];
      const dimensionGroup = getAtlasDimensionGroup(dimLabels);
      const groupTitle = group.name || "Collection";
      const searchText = normalizeAtlasQuery(`${groupTitle} Collection ${dimLabels.join(" ")}`);
      if (!terms.every((term) => searchText.includes(term))) continue;
      const count = validMembers.length;
      const countLabel = `${count} ${count === 1 ? "place" : "places"}`;
      const metadata = dimensionGroup === "Other"
        ? `Collection · ${countLabel}`
        : `Collection · ${countLabel} · ${dimensionGroup}`;
      collectionMatches.push({
        key: `collection:${group.id}`,
        kindKey: "collection",
        kindGroup: ATLAS_KIND_LABELS.collection,
        dimensionGroup,
        id: group.id,
        title: groupTitle,
        metadata,
        badgeText: "Collection",
        badgeClassName: "atlas-search-kind-badge",
        rank: getAtlasSearchRank(query, groupTitle),
        group,
      });
    }

    const communityData = state.community.data;
    if (isCommunityAvailable() && communityData?.enabled && communityData.mode === communityMode()
      && Array.isArray(communityData.events)) {
      for (const event of communityData.events) {
        if (!event || !(event.publishedAt > 0)) continue;
        const eventTitle = event.title || "Event";
        const status = computeEventStatus(event);
        const statusMeta = EVENT_STATUS_META[status] || EVENT_STATUS_META.scheduled;
        const statusLabel = statusMeta.label;
        const isHunt = event.huntMode === true;
        const description = typeof event.description === "string" ? event.description : "";
        const destinationText = describeEventDestination(event);
        const dimLabels = getPublicEventDimensions(event);
        const dimensionGroup = isHunt ? "Scavenger hunts" : getAtlasDimensionGroup(dimLabels);
        const publicExtras = isHunt
          ? ["Scavenger Hunt", ...getPublicEventClueTexts(event)]
          : [destinationText, ...dimLabels];
        const searchText = normalizeAtlasQuery([
          eventTitle,
          description,
          statusLabel,
          "Event",
          ...publicExtras,
        ].join(" "));
        if (!terms.every((term) => searchText.includes(term))) continue;
        const recap = status === "ended" && event.recap ? event.recap : null;
        const metadata = isHunt
          ? `${statusLabel} · ${destinationText}`
          : `Event · ${statusLabel} · ${destinationText}`;
        events.push({
          key: `event:${event.id}`,
          kindKey: "event",
          kindGroup: ATLAS_KIND_LABELS.event,
          dimensionGroup,
          id: event.id,
          title: eventTitle,
          metadata,
          status,
          statusLabel,
          badgeText: statusLabel,
          badgeClassName: `event-status-badge ${statusMeta.className} atlas-search-kind-badge`,
          hasRecap: Boolean(recap),
          rank: getAtlasSearchRank(query, eventTitle),
          event,
        });
      }
    }

    places.sort(compareAtlasItems);
    collectionMatches.sort(compareAtlasItems);
    events.sort(compareAtlasItems);

    const buckets = [places, collectionMatches, events].filter((bucket) => bucket.length > 0);
    const total = places.length + collectionMatches.length + events.length;
    let visible;
    if (total <= ATLAS_RESULT_LIMIT) {
      visible = [...places, ...collectionMatches, ...events];
    } else {
      visible = [];
      let round = 0;
      while (visible.length < ATLAS_RESULT_LIMIT) {
        let added = false;
        for (const bucket of buckets) {
          if (round < bucket.length && visible.length < ATLAS_RESULT_LIMIT) {
            visible.push(bucket[round]);
            added = true;
          }
        }
        if (!added) break;
        round++;
      }
    }

    return {
      total,
      visible,
      counts: {
        place: places.length,
        collection: collectionMatches.length,
        event: events.length,
      },
    };
  }

  function buildCollectionShareUrl(group) {
    const anchor = state.pins.find((pin) => Array.isArray(group.pinIds) && group.pinIds.includes(pin.id));
    const url = new URL(buildMapUrl(anchor?.dimension ?? state.activeDimension, anchor?.x ?? state.camera.x,
      anchor?.z ?? state.camera.z, state.camera.zoom));
    url.searchParams.set("collection", group.id);
    if (state.demoMode) url.searchParams.set("demo", "1");
    return url.href;
  }

  function openCollectionView(collectionId) {
    if (state.demoMode && !collections.length) collections = demoCollections;
    const group = collections.find((item) => item.id === collectionId);
    if (!group) {
      pendingCollections = [];
      setAtlasViewNotice("Collection unavailable. Showing all places.");
      return false;
    }
    pendingCollections = [collectionId];
    setAtlasViewNotice("");
    acceptCollections(collections);
    setSidebarOpen(true);
    collectionPanel.open = true;
    const check = [...collectionList.querySelectorAll("[data-collection-action]")]
      .find((item) => item.dataset.collectionAction === `${collectionId}-view`);
    const summary = collectionPanel.querySelector("summary");
    (check || summary || collectionPanel).focus?.({ preventScroll: false });
    return true;
  }

  function renderAtlasSearch() {
    if (atlasSearchPanel.classList.contains("hidden")) return;
    const query = normalizeAtlasQuery(atlasSearchInput.value);
    const result = query
      ? getUnifiedAtlasResults(query)
      : { total: 0, visible: [], counts: { place: 0, collection: 0, event: 0 } };
    const { total, visible, counts } = result;
    const signature = JSON.stringify([
      query,
      communityMode(),
      isCommunityAvailable(),
      total,
      counts,
      visible.map((item) => [
        item.kindKey,
        item.id,
        item.title,
        item.dimensionGroup,
        item.metadata,
        item.badgeText || "",
        item.status || "",
        item.hasRecap ? 1 : 0,
        item.pin ? [item.pin.x, item.pin.z, item.pin.dimension] : null,
      ]),
    ]);
    if (signature === atlasResultsSignature) return;
    atlasResultsSignature = signature;
    const active = document.activeElement;
    const focusedKey = atlasSearchResults.contains(active) ? active.dataset.atlasKey || null : null;
    const focusedAction = atlasSearchResults.contains(active) ? active.dataset.atlasAction || null : null;
    const buttons = [];
    const byKind = new Map();
    for (const item of visible) {
      if (!byKind.has(item.kindKey)) byKind.set(item.kindKey, []);
      byKind.get(item.kindKey).push(item);
    }

    const groupNodes = [];
    for (const kindKey of ATLAS_KIND_ORDER) {
      const items = byKind.get(kindKey);
      if (!items || !items.length) continue;
      const groupEl = document.createElement("section");
      groupEl.className = "atlas-search-group";
      groupEl.dataset.atlasGroup = kindKey;
      const kindHeadingId = `atlasSearchGroup-${kindKey}`;
      groupEl.setAttribute("role", "group");
      groupEl.setAttribute("aria-labelledby", kindHeadingId);

      const kindTitle = document.createElement("h3");
      kindTitle.id = kindHeadingId;
      kindTitle.className = "atlas-search-group-title";
      kindTitle.textContent = ATLAS_KIND_LABELS[kindKey];
      groupEl.appendChild(kindTitle);

      const byDim = new Map();
      for (const item of items) {
        if (!byDim.has(item.dimensionGroup)) byDim.set(item.dimensionGroup, []);
        byDim.get(item.dimensionGroup).push(item);
      }
      const sortedDims = [...byDim.keys()].sort(compareAtlasDimensionGroups);
      sortedDims.forEach((dimLabel, dimIndex) => {
        const dimItems = byDim.get(dimLabel).slice().sort(compareAtlasItems);
        const dimGroupEl = document.createElement("div");
        dimGroupEl.className = "atlas-search-dim-group";
        const dimHeadingId = `atlasSearchDim-${kindKey}-${dimIndex}`;
        dimGroupEl.setAttribute("role", "group");
        dimGroupEl.setAttribute("aria-labelledby", dimHeadingId);

        const dimTitle = document.createElement("h4");
        dimTitle.id = dimHeadingId;
        dimTitle.className = "atlas-search-dim-title";
        dimTitle.textContent = dimLabel;
        dimGroupEl.appendChild(dimTitle);

        for (const item of dimItems) {
          const row = document.createElement("div");
          row.className = "atlas-search-result";

          const open = document.createElement("button");
          open.type = "button";
          open.className = "atlas-search-result-open";
          open.dataset.atlasKey = item.key;
          open.dataset.atlasKind = item.kindKey;
          open.dataset.atlasId = item.id;
          open.dataset.atlasAction = "open";
          if (item.kindKey === "event") {
            open.setAttribute("aria-label", `${item.title}, ${item.statusLabel}, ${item.metadata}`);
          } else {
            open.setAttribute("aria-label", `${item.title}, ${item.metadata}`);
          }

          const head = document.createElement("span");
          head.className = "atlas-search-result-head";
          const name = document.createElement("span");
          name.className = "atlas-search-result-name";
          name.textContent = item.title;
          head.appendChild(name);
          if (item.badgeText) {
            const badge = document.createElement("span");
            badge.className = item.badgeClassName;
            badge.textContent = item.badgeText;
            head.appendChild(badge);
          }

          const meta = document.createElement("span");
          meta.className = "atlas-search-result-meta";
          meta.textContent = item.metadata;
          open.append(head, meta);

          open.addEventListener("click", () => {
            if (item.kindKey === "place") {
              setAtlasSearchOpen(false, false);
              if (state.sidebarOpen && window.innerWidth <= 960) setSidebarOpen(false);
              if (!inCollectionView(item.pin)) showAllCollections();
              focusPin(item.pin.id, true);
              if (!pinCardEl.classList.contains("hidden")) pinCardCloseBtn.focus({ preventScroll: true });
              return;
            }
            if (item.kindKey === "collection") {
              setAtlasSearchOpen(false, false);
              openCollectionView(item.id);
              return;
            }
            setAtlasSearchOpen(false, false);
            if (!getPublishedCommunityEvent(item.id)) {
              setAtlasViewNotice("Event unavailable.");
              return;
            }
            state.community.focusedEventId = item.id;
            setCommunityOpen(true, true);
            const card = [...communityBodyEl.querySelectorAll(".community-event-card")]
              .find((el) => el.dataset.eventId === item.id);
            if (card) {
              card.scrollIntoView({
                block: "nearest",
                behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
              });
              const heading = card.querySelector(".community-event-title");
              const fallbackBtn = card.querySelector(".community-event-btn");
              if (heading) {
                if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
                heading.focus({ preventScroll: true });
              } else if (fallbackBtn) {
                fallbackBtn.focus({ preventScroll: true });
              } else {
                communityPanelEl.focus({ preventScroll: true });
              }
            }
          });

          const copy = document.createElement("button");
          copy.type = "button";
          copy.className = "atlas-search-result-copy";
          copy.dataset.atlasKey = item.key;
          copy.dataset.atlasKind = item.kindKey;
          copy.dataset.atlasId = item.id;
          copy.dataset.atlasAction = "copy";
          const copyLabel = item.kindKey === "event" && item.hasRecap ? "Copy recap link" : "Copy link";
          copy.textContent = copyLabel;
          copy.setAttribute("aria-label", `${copyLabel} to ${item.title}, ${item.metadata}`);
          copy.addEventListener("click", () => {
            const url = item.kindKey === "place"
              ? buildMapUrl(item.pin.dimension, item.pin.x, item.pin.z, 1.5)
              : item.kindKey === "collection"
                ? buildCollectionShareUrl(item.group)
                : buildEventShareUrl(item.id);
            const promptTitle = item.kindKey === "place"
              ? "Copy place map link:"
              : item.kindKey === "collection"
                ? "Copy collection link:"
                : "Copy event link:";
            const statusText = item.kindKey === "event" && item.hasRecap
              ? `Recap link copied for ${item.title}.`
              : `Link copied for ${item.title}.`;
            copyTextWithFeedback(url, promptTitle, () => {
              if (!copy.isConnected || atlasSearchPanel.classList.contains("hidden")) return;
              copy.textContent = "Copied";
              atlasSearchStatus.textContent = statusText;
              setTimeout(() => {
                if (copy.isConnected) copy.textContent = copyLabel;
              }, 1400);
            });
          });

          buttons.push(open, copy);
          row.append(open, copy);
          dimGroupEl.appendChild(row);
        }
        groupEl.appendChild(dimGroupEl);
      });
      groupNodes.push(groupEl);
    }

    atlasSearchResults.replaceChildren(...groupNodes);
    atlasSearchStatus.textContent = !query
      ? "Search places, collections, or events."
      : total === 0
        ? "No places, collections, or events match your search."
        : total > ATLAS_RESULT_LIMIT
          ? `Showing ${visible.length} of ${total} results. Refine your search to see more.`
          : `${total} ${total === 1 ? "result" : "results"} found.`;
    if (focusedKey) {
      const replacement = buttons.find((button) =>
        button.dataset.atlasKey === focusedKey && button.dataset.atlasAction === focusedAction);
      (replacement || atlasSearchInput).focus({ preventScroll: true });
    }
  }

  function setAtlasSearchOpen(open, restoreFocus = true) {
    if (open && state.community.open) setCommunityOpen(false, false);
    atlasSearchPanel.classList.toggle("hidden", !open);
    atlasSearchBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      atlasResultsSignature = null;
      refreshCollections();
      maybeRefreshCommunity();
      renderAtlasSearch();
      atlasSearchInput.focus();
    } else if (restoreFocus) {
      atlasSearchBtn.focus({ preventScroll: true });
    }
  }

  atlasSearchBtn.addEventListener("click", () => setAtlasSearchOpen(atlasSearchPanel.classList.contains("hidden")));
  atlasSearchCloseBtn.addEventListener("click", () => setAtlasSearchOpen(false));
  atlasSearchInput.addEventListener("input", renderAtlasSearch);
  atlasSearchPanel.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const buttons = Array.from(atlasSearchResults.querySelectorAll(".atlas-search-result-open"));
    if (!buttons.length) return;
    if (event.key === "Enter" && event.target === atlasSearchInput) {
      event.preventDefault();
      buttons[0].click();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const index = buttons.indexOf(event.target);
    if (index < 0 && event.target !== atlasSearchInput) return;
    event.preventDefault();
    const next = event.key === "ArrowDown" ? Math.min(index + 1, buttons.length - 1)
      : index < 0 ? buttons.length - 1 : index - 1;
    (buttons[next] || atlasSearchInput).focus();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!atlasSearchPanel.classList.contains("hidden")
      && !atlasSearchPanel.contains(event.target) && !atlasSearchBtn.contains(event.target)) {
      setAtlasSearchOpen(false, false);
    }
  });

  const collectionPanel = document.getElementById("collectionPanel");
  const collectionList = document.getElementById("collectionList");
  const collectionStatus = document.getElementById("collectionStatus");
  const collectionDialog = document.getElementById("collectionDialog");
  const collectionForm = document.getElementById("collectionForm");
  const collectionName = document.getElementById("collectionName");
  const collectionMemberSearch = document.getElementById("collectionMemberSearch");
  const collectionMembers = document.getElementById("collectionMembers");
  const collectionDelete = document.getElementById("collectionDelete");
  const collectionSave = document.getElementById("collectionSave");
  const collectionError = document.getElementById("collectionError");
  const collectionNew = document.getElementById("collectionNew");
  const collectionBadge = document.getElementById("collectionFilterBadge");
  const DEFAULT_DEMO_COLLECTIONS = [
    { id: "demo-hub-tour", name: "Hub tour", pinIds: ["demo-spawn-town", "demo-ow-portal"] },
    { id: "demo-portal-tour", name: "Cross-Portal Landmark Tour", pinIds: ["demo-spawn-town", "demo-ow-portal", "demo-nether-portal", "demo-nether-bastion"] },
  ];
  function createDemoCollections() {
    return DEFAULT_DEMO_COLLECTIONS.map((group) => ({ ...group, pinIds: [...group.pinIds] }));
  }
  let demoCollections = createDemoCollections();
  let collections = [];
  let selectedCollections = new Set();
  let visibleCollectionPins = null;
  let pendingCollections = [];
  let collectionRequest = null;
  let collectionRefreshAt = 0;
  let collectionSignature = "";
  let collectionEditor = null;

  function resetCollections() {
    collectionRequest?.abort();
    collectionRequest = null;
    collections = [];
    if (collectionDialog.open) collectionDialog.close();
    selectedCollections = new Set();
    visibleCollectionPins = null;
    pendingCollections = [];
    setAtlasViewNotice("");
    collectionRefreshAt = 0;
    collectionSignature = "";
    collectionStatus.textContent = "";
  }

  function inCollectionView(pin) {
    return visibleCollectionPins === null || visibleCollectionPins.has(pin.id);
  }

  function syncCollectionFilter() {
    const active = collections.filter(group => selectedCollections.has(group.id));
    selectedCollections = new Set(active.map(group => group.id));
    visibleCollectionPins = active.length ? new Set(active.flatMap(group => group.pinIds)) : null;
    collectionBadge.classList.toggle("hidden", !active.length);
    const badgeLabel = active.length === 1 ? "1 collection" : `${active.length} collections`;
    const badgeSpan = collectionBadge.querySelector(".ctrl-label");
    if (badgeSpan) badgeSpan.textContent = badgeLabel;
    else collectionBadge.textContent = badgeLabel;
    document.getElementById("collectionClear").disabled = !active.length;
    if (state.selectedPinId && visibleCollectionPins && !visibleCollectionPins.has(state.selectedPinId)) clearSelection();
    renderPinsSidebar();
  }

  function acceptCollections(groups) {
    collections = groups;
    if (pendingCollections.length) {
      const requested = new Set(pendingCollections);
      pendingCollections = [];
      const shared = collections.filter(group => requested.has(group.id));
      selectedCollections = new Set(shared.map(group => group.id));
      let message = "";
      if (!shared.length) message = "Collection unavailable. Showing all places.";
      else if (shared.length < requested.size) message = "Some shared collections are unavailable. Showing the remaining collections.";
      setAtlasViewNotice(message);
      collectionStatus.textContent = message || (shared.length === 1 ? "Showing " + shared[0].name + "." : "Showing shared collections.");
      setSidebarTab("pins");
      collectionPanel.open = true;
    }
    syncCollectionFilter();
    applyPendingAtlasTarget();
  }

  async function refreshCollections() {
    if (state.demoMode) {
      if (!collectionRefreshAt || pendingCollections.length) {
        collectionRefreshAt = Date.now();
        acceptCollections(demoCollections);
      }
      return;
    }
    if (collectionRequest || Date.now() < collectionRefreshAt) return;
    if (!pendingCollections.length && state.sidebarTab !== "pins" && !selectedCollections.size
      && atlasSearchPanel.classList.contains("hidden")) return;
    const request = new AbortController();
    collectionRequest = request;
    collectionRefreshAt = Date.now() + 5000;
    try {
      const response = await fetch("/api/collections", {cache: "no-store", signal: request.signal});
      if (!response.ok) throw new Error();
      const groups = await response.json();
      if (!request.signal.aborted) acceptCollections(groups);
    } catch {
      if (!request.signal.aborted) {
        collectionStatus.textContent = "Could not load collections. Try again shortly.";
        if (pendingCollections.length) {
          pendingCollections = [];
          setAtlasViewNotice("Could not load the shared collections. Showing all places for now.");
          applyPendingAtlasTarget();
        }
      }
    } finally {
      if (collectionRequest === request) collectionRequest = null;
    }
  }

  function showAllCollections(message = "Showing all places.") {
    pendingCollections = [];
    setAtlasViewNotice("");
    selectedCollections.clear();
    collectionStatus.textContent = message;
    const url = new URL(location.href);
    if (url.searchParams.has("collection")) {
      url.searchParams.delete("collection");
      try {
        history.replaceState(null, "", url);
      } catch {
        // Ignore restricted history environments
      }
    }
    syncCollectionFilter();
  }

  function renderCollectionPanel() {
    const editable = canEditPins();
    collectionNew.classList.toggle("hidden", !editable);
    const signature = JSON.stringify([collections, [...selectedCollections], editable, state.pins.length]);
    if (signature === collectionSignature) return;
    collectionSignature = signature;
    const focus = collectionList.contains(document.activeElement) ? document.activeElement.dataset.collectionAction : null;
    const validPins = new Set(state.pins.map(pin => pin.id));
    document.getElementById("collectionCount").textContent = collections.length ? String(collections.length) : "";
    const rows = collections.map(group => {
      const row = document.createElement("div");
      row.className = "collection-row";
      const label = document.createElement("label");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = selectedCollections.has(group.id);
      check.dataset.collectionAction = group.id + "-view";
      check.addEventListener("change", () => {
        if (check.checked) selectedCollections.add(group.id);
        else selectedCollections.delete(group.id);
        setAtlasViewNotice("");
        collectionStatus.textContent = selectedCollections.size ? "Showing places in the selected collections." : "Showing all places.";
        syncCollectionFilter();
      });
      const name = document.createElement("span");
      const count = group.pinIds.filter(id => validPins.has(id)).length;
      name.textContent = `${group.name} · ${count}`;
      label.append(check, name);
      row.append(label);
      const share = document.createElement("button");
      share.type = "button";
      share.className = "action-btn";
      share.textContent = "Copy link";
      share.dataset.collectionAction = group.id + "-link";
      share.setAttribute("aria-label", `Copy link to ${group.name}`);
      share.addEventListener("click", () => {
        const anchor = state.pins.find(pin => group.pinIds.includes(pin.id));
        const url = new URL(buildMapUrl(anchor?.dimension ?? state.activeDimension, anchor?.x ?? state.camera.x,
          anchor?.z ?? state.camera.z, state.camera.zoom));
        url.searchParams.set("collection", group.id);
        if (state.demoMode) url.searchParams.set("demo", "1");
        copyTextWithFeedback(url.href, "Copy collection link:", () => {
          collectionStatus.textContent = `Link copied for ${group.name}.`;
        });
      });
      row.append(share);
      if (editable) {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "action-btn";
        edit.textContent = "Edit";
        edit.dataset.collectionAction = group.id + "-edit";
        edit.setAttribute("aria-label", `Edit ${group.name}`);
        edit.addEventListener("click", () => openCollectionEditor(group));
        row.append(edit);
      }
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.textContent = "No collections available.";
      rows.push(empty);
    }
    collectionList.replaceChildren(...rows);
    if (focus) [...collectionList.querySelectorAll("[data-collection-action]")]
      .find(item => item.dataset.collectionAction === focus)?.focus({preventScroll: true});
  }

  function renderCollectionMembers() {
    if (!collectionEditor) return;
    const query = normalizeAtlasQuery(collectionMemberSearch.value);
    const places = query ? getAtlasResults(query).map(result => result.pin) : state.pins;
    const labels = places.slice(0, 100).map(pin => {
      const row = document.createElement("label");
      row.className = "collection-member";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = collectionEditor.members.has(pin.id);
      input.addEventListener("change", () => {
        if (input.checked && collectionEditor.members.size >= 500) {
          input.checked = false;
          showCollectionError("A collection can contain up to 500 places.");
          return;
        }
        if (input.checked) collectionEditor.members.add(pin.id);
        else collectionEditor.members.delete(pin.id);
        showCollectionError("");
        updateCollectionMemberCount(places.length);
      });
      const item = document.createElement("span");
      item.append(document.createTextNode(pin.name));
      const details = document.createElement("small");
      details.textContent = `${pin.radius > 0 ? "Area" : "Waypoint"} · ${getDimMeta(pin.dimension).label} · X ${pin.x}, Z ${pin.z}`;
      item.append(details);
      row.append(input, item);
      return row;
    });
    collectionMembers.replaceChildren(...labels);
    updateCollectionMemberCount(places.length);
  }

  function updateCollectionMemberCount(matches) {
    document.getElementById("collectionMemberCount").textContent =
      `${collectionEditor.members.size} selected · ${matches > 100 ? `Showing 100 of ${matches} matches` : `${matches} matches`}`;
  }

  function showCollectionError(message) {
    collectionError.textContent = message;
    collectionError.classList.toggle("hidden", !message);
  }

  function openCollectionEditor(group) {
    if (!canEditPins()) return;
    collectionEditor = { id: group?.id, members: new Set(group?.pinIds || []), confirm: false };
    document.getElementById("collectionTitle").textContent = group ? "Edit collection" : "New collection";
    collectionName.value = group?.name || "";
    collectionMemberSearch.value = "";
    collectionDelete.classList.toggle("hidden", !group);
    collectionDelete.textContent = "Delete collection";
    collectionSave.disabled = collectionDelete.disabled = false;
    showCollectionError("");
    renderCollectionMembers();
    collectionDialog.showModal();
  }

  async function saveCollectionEditor(deleting) {
    const editor = collectionEditor;
    if (!editor || collectionSave.disabled) return;
    const name = collectionName.value.trim();
    if (!deleting && !name) {
      showCollectionError("Enter a collection name.");
      return;
    }
    const pins = new Set(state.pins.map(pin => pin.id));
    const record = { name, pinIds: [...editor.members].filter(id => pins.has(id)) };
    const demo = state.demoMode;
    collectionSave.disabled = collectionDelete.disabled = true;
    showCollectionError("");
    try {
      let saved;
      if (demo) {
        if (!editor.id && demoCollections.length >= 48) throw new Error("Collection limit reached.");
        if (!deleting) saved = {...record, id: editor.id || `demo-${Date.now().toString(36)}`};
      } else {
        const response = await fetch(editor.id ? "/api/collections?id=" + encodeURIComponent(editor.id) : "/api/collections", {
          method: deleting ? "DELETE" : editor.id ? "PUT" : "POST",
          headers: {"Content-Type": "application/json"},
          body: deleting ? undefined : JSON.stringify(record),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Could not save collection.");
        if (!deleting) saved = data;
      }
      if (demo !== state.demoMode) return;
      const next = collections.filter(group => group.id !== editor.id);
      if (saved) next.push(saved);
      if (demo) demoCollections.splice(0, demoCollections.length, ...next);
      collectionRequest?.abort();
      collectionRequest = null;
      collectionRefreshAt = Date.now() + 1000;
      if (collectionEditor === editor) collectionDialog.close();
      collectionStatus.textContent = deleting ? "Collection removed. Its places remain on the map." : "Collection saved.";
      acceptCollections(next);
    } catch (error) {
      if (collectionEditor === editor) showCollectionError(error.message);
    } finally {
      if (collectionEditor === editor) collectionSave.disabled = collectionDelete.disabled = false;
    }
  }

  collectionPanel.addEventListener("toggle", () => { if (collectionPanel.open) refreshCollections(); });
  collectionNew.addEventListener("click", () => openCollectionEditor(null));
  collectionBadge.addEventListener("click", () => {
    setSidebarTab("pins");
    setSidebarOpen(true);
    collectionPanel.open = true;
  });
  document.getElementById("collectionClear").addEventListener("click", () => showAllCollections());
  document.getElementById("collectionClose").addEventListener("click", () => collectionDialog.close());
  collectionDialog.addEventListener("close", () => { if (!collectionDialog.open) collectionEditor = null; });
  collectionMemberSearch.addEventListener("input", renderCollectionMembers);
  collectionForm.addEventListener("submit", event => {
    event.preventDefault();
    saveCollectionEditor(false);
  });
  collectionDelete.addEventListener("click", () => {
    if (!collectionEditor) return;
    if (collectionEditor.confirm) saveCollectionEditor(true);
    else {
      collectionEditor.confirm = true;
      collectionDelete.textContent = "Confirm delete";
      showCollectionError("Deleting this collection leaves all waypoints and areas intact.");
    }
  });

  // Optional public Community panel (announcements, events and featured collections)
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

  const walkthrough = document.getElementById("communityWalkthrough");
  const walkthroughStart = document.getElementById("walkthroughStart");
  const walkthroughBack = document.getElementById("walkthroughBack");
  const walkthroughNext = document.getElementById("walkthroughNext");

  function resetCommunityWalkthrough() {
    state.community.walkthroughStep = -1;
    walkthrough.classList.add("hidden");
    walkthrough.querySelector(".community-walkthrough-start").classList.remove("hidden");
    walkthrough.querySelector(".community-walkthrough-active").classList.add("hidden");
    syncCommunityWalkthroughHighlight();
  }

  function syncCommunityWalkthroughHighlight(scroll = false) {
    const step = DEMO_COMMUNITY_WALKTHROUGH[state.community.walkthroughStep];
    for (const card of communityBodyEl.querySelectorAll(".community-event-card")) {
      const selected = state.demoMode && step?.eventId === card.dataset.eventId;
      card.classList.toggle("community-walkthrough-target", selected);
      if (selected && scroll) {
        const top = communityBodyEl.scrollTop + card.getBoundingClientRect().top
          - communityBodyEl.getBoundingClientRect().top - 4;
        communityBodyEl.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
      }
    }
  }

  function showWalkthroughStep(index) {
    if (!state.demoMode || !state.community.open) return;
    const step = DEMO_COMMUNITY_WALKTHROUGH[index];
    if (!step) {
      resetCommunityWalkthrough();
      walkthrough.classList.remove("hidden");
      walkthroughStart.focus({ preventScroll: true });
      return;
    }
    state.community.walkthroughStep = index;
    walkthrough.querySelector(".community-walkthrough-start").classList.add("hidden");
    walkthrough.querySelector(".community-walkthrough-active").classList.remove("hidden");
    const total = DEMO_COMMUNITY_WALKTHROUGH.length;
    walkthrough.querySelector(".community-walkthrough-progress").textContent = `Step ${index + 1} of ${total} · ${step.title}`;
    walkthrough.querySelector(".community-walkthrough-text").textContent = step.text;
    walkthroughBack.disabled = index === 0;
    walkthroughNext.textContent = index === total - 1 ? "Finish" : "Next";
    syncCommunityWalkthroughHighlight(true);
    if (index === 0) walkthroughNext.focus({ preventScroll: true });
  }

  walkthroughStart.addEventListener("click", () => showWalkthroughStep(0));
  walkthroughBack.addEventListener("click", () => showWalkthroughStep(state.community.walkthroughStep - 1));
  walkthroughNext.addEventListener("click", () => showWalkthroughStep(state.community.walkthroughStep + 1));

  function normalizeEventRecap(rawRecap) {
    if (!rawRecap || typeof rawRecap !== "object") return null;
    const rawAttendance = Math.floor(Number(rawRecap.attendance));
    const rawCompleted = Math.floor(Number(rawRecap.completed));
    const attendance = Number.isFinite(rawAttendance) && rawAttendance > 0 ? rawAttendance : 0;
    const completed = Number.isFinite(rawCompleted) && rawCompleted > 0 ? rawCompleted : 0;
    const results = [];
    if (Array.isArray(rawRecap.results)) {
      for (const entry of rawRecap.results) {
        if (!entry || typeof entry !== "object") continue;
        const name = typeof entry.name === "string" ? entry.name.trim().slice(0, 100) : "";
        if (!name) continue;
        results.push({ name, completed: entry.completed === true });
      }
    }
    return { attendance, completed, results };
  }

  function normalizeCommunityData(payload, mode) {
    const raw = payload && typeof payload === "object" ? payload : {};
    const enabled = raw.enabled === true;
    const holidayMode = raw.holidayMode === true;
    const data = { mode, enabled, holidayMode, announcements: [], events: [], featuredCollections: [] };
    if (!enabled) return data;
    if (Array.isArray(raw.announcements)) {
      for (const item of raw.announcements) {
        if (!item || typeof item !== "object") continue;
        const publishedAt = Number(item.publishedAt);
        if (!Number.isFinite(publishedAt) || publishedAt <= 0) continue;
        let expiresAt = Number(item.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt < 0) expiresAt = 0;
        const title = typeof item.title === "string" ? item.title : "";
        const body = typeof item.body === "string" ? item.body : "";
        if (!title.trim() && !body.trim()) continue;
        data.announcements.push({
          id: item.id ?? "",
          title,
          body,
          publishedAt,
          expiresAt,
        });
      }
      data.announcements.sort((a, b) =>
        b.publishedAt - a.publishedAt || String(a.id).localeCompare(String(b.id)));
      if (data.announcements.length > 50) data.announcements.length = 50;
    }
    if (Array.isArray(raw.events)) {
      for (const item of raw.events) {
        if (!item || typeof item !== "object") continue;
        const id = typeof item.id === "string" ? item.id : "";
        if (!id || id.length > 120) continue;
        const publishedAt = Number(item.publishedAt);
        if (!Number.isFinite(publishedAt) || publishedAt <= 0) continue;
        const startsAt = Number(item.startsAt);
        if (!Number.isFinite(startsAt) || startsAt <= 0) continue;
        let endsAt = Number(item.endsAt);
        if (!Number.isFinite(endsAt) || endsAt < 0) endsAt = 0;
        let cancelledAt = Number(item.cancelledAt);
        if (!Number.isFinite(cancelledAt) || cancelledAt < 0) cancelledAt = 0;
        const updatedAt = Number(item.updatedAt);
        const targetType = item.targetType === "route" ? "route" : "area";
        const areaPinId = targetType === "area" && typeof item.areaPinId === "string" ? item.areaPinId : "";
        const rawDestination = item.destination && typeof item.destination === "object" ? item.destination : null;
        const huntMode = targetType === "route"
          && (item.huntMode === true || (rawDestination && rawDestination.type === "hunt"));
        const sequentialClues = item.sequentialClues !== false;
        const rawRoutePinIds = targetType === "route" && Array.isArray(item.routePinIds)
          ? item.routePinIds.filter((pinId) => typeof pinId === "string" && pinId && pinId.length <= 120).slice(0, 20)
          : [];
        const routePinIds = huntMode ? [] : rawRoutePinIds;
        const clues = Array.isArray(item.clues)
          ? item.clues.slice(0, 20).map((clue) => (typeof clue === "string" ? clue.trim().slice(0, 300) : ""))
          : [];
        const rawStageCount = Math.floor(Number(item.stageCount));
        let stageCount = Number.isFinite(rawStageCount) && rawStageCount > 0 ? rawStageCount : 0;
        if (!stageCount && rawDestination) {
          const destinationStageCount = Math.floor(Number(rawDestination.stageCount));
          if (Number.isFinite(destinationStageCount) && destinationStageCount > 0) stageCount = destinationStageCount;
        }
        if (!stageCount && huntMode) stageCount = rawRoutePinIds.length;
        stageCount = Math.min(Math.max(stageCount, 0), 20);
        let firstClue = typeof item.firstClue === "string" ? item.firstClue.trim().slice(0, 300) : "";
        if (!firstClue && rawDestination && typeof rawDestination.firstClue === "string") {
          firstClue = rawDestination.firstClue.trim().slice(0, 300);
        }
        if (!firstClue && clues.length) firstClue = clues[0];
        let destination = rawDestination;
        if (huntMode) {
          const available = rawDestination && typeof rawDestination.available === "boolean"
            ? rawDestination.available
            : stageCount > 0;
          destination = {
            type: "hunt",
            available,
            stageCount,
            sequentialClues,
            firstClue,
          };
        } else if (destination) {
          destination = { ...destination };
        }
        const rawEnrolled = Math.floor(Number(item.enrolledCount));
        const rawCompleted = Math.floor(Number(item.completedCount));
        const recap = normalizeEventRecap(item.recap);
        data.events.push({
          id,
          title: typeof item.title === "string" ? item.title : "",
          description: typeof item.description === "string" ? item.description : "",
          startsAt,
          endsAt,
          targetType,
          areaPinId,
          routePinIds,
          huntMode,
          sequentialClues,
          stageCount,
          firstClue,
          clues,
          publishedAt,
          cancelledAt,
          updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
          enrolledCount: Number.isFinite(rawEnrolled) && rawEnrolled > 0 ? rawEnrolled : 0,
          completedCount: Number.isFinite(rawCompleted) && rawCompleted > 0 ? rawCompleted : 0,
          destination,
          recap,
        });
        if (data.events.length >= 50) break;
      }
    }
    if (Array.isArray(raw.featuredCollections)) {
      const seen = new Set();
      for (const item of raw.featuredCollections) {
        if (!item || typeof item !== "object") continue;
        const id = typeof item.id === "string" ? item.id : "";
        if (!id || id.length > 200 || seen.has(id)) continue;
        const name = typeof item.name === "string" && item.name.trim() ? item.name : id;
        seen.add(id);
        data.featuredCollections.push({ id, name });
        if (data.featuredCollections.length >= 8) break;
      }
    }
    return data;
  }

  function formatCommunityDate(timestamp) {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return "";
    try {
      return date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
    } catch {
      return date.toLocaleString();
    }
  }

  function communityMode() {
    return state.demoMode ? "demo" : "live";
  }

  function isCommunityAvailable() {
    const data = state.community.data;
    if (!data || !data.enabled || data.mode !== communityMode()) return false;
    return state.demoMode || state.connectionState === "live";
  }

  function getVisibleCommunityAnnouncements() {
    const data = state.community.data;
    if (!data || !data.enabled || data.mode !== communityMode()) return [];
    const now = Date.now();
    return data.announcements.filter((item) => item.expiresAt === 0 || item.expiresAt > now);
  }

  function cancelCommunityExpiry() {
    if (state.community.expiryTimer) {
      clearTimeout(state.community.expiryTimer);
      state.community.expiryTimer = null;
    }
    state.community.expiryAt = 0;
  }

  function scheduleCommunityExpiry(announcements, events = []) {
    let next = Infinity;
    for (const item of announcements) {
      if (item.expiresAt > 0 && item.expiresAt < next) next = item.expiresAt;
    }
    const now = Date.now();
    for (const event of events) {
      for (const timestamp of [event.startsAt, event.endsAt]) {
        if (Number.isFinite(timestamp) && timestamp > now && timestamp < next) next = timestamp;
      }
    }
    if (next === Infinity) {
      cancelCommunityExpiry();
      return;
    }
    if (state.community.expiryTimer && state.community.expiryAt === next) return;
    cancelCommunityExpiry();
    state.community.expiryAt = next;
    const delay = Math.min(Math.max(next - Date.now(), 15), 2147483647);
    state.community.expiryTimer = setTimeout(() => {
      state.community.expiryTimer = null;
      state.community.expiryAt = 0;
      renderCommunity();
    }, delay);
  }

  const EVENT_STATUS_META = {
    scheduled: { label: "Scheduled", className: "status-scheduled" },
    live: { label: "Live now", className: "status-live" },
    ended: { label: "Ended", className: "status-ended" },
    cancelled: { label: "Cancelled", className: "status-cancelled" },
    draft: { label: "Draft", className: "status-cancelled" },
  };

  let eventDateFormatter = null;

  function formatEventDateTime(timestamp) {
    const date = new Date(Number(timestamp));
    if (!Number.isFinite(date.getTime())) return "";
    try {
      if (!eventDateFormatter) {
        eventDateFormatter = new Intl.DateTimeFormat(undefined, {
          month: "short",
          day: "numeric",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        });
      }
      return eventDateFormatter.format(date);
    } catch {
      return date.toLocaleString();
    }
  }

  function computeEventStatus(event, now = Date.now()) {
    if (!event || !(event.publishedAt > 0)) return "draft";
    if (event.cancelledAt > 0) return "cancelled";
    if (now < event.startsAt) return "scheduled";
    if (event.endsAt > 0 && now >= event.endsAt) return "ended";
    return "live";
  }

  function getEventDestination(event) {
    const pins = Array.isArray(state.pins) ? state.pins : [];
    const stored = event?.destination && typeof event.destination === "object" ? event.destination : null;
    if (event?.huntMode === true || (stored && stored.type === "hunt")) {
      const rawStageCount = Math.floor(Number(event?.stageCount));
      const storedStageCount = Math.floor(Number(stored?.stageCount));
      const stageCount = Number.isFinite(rawStageCount) && rawStageCount > 0
        ? rawStageCount
        : (Number.isFinite(storedStageCount) && storedStageCount > 0 ? storedStageCount : 0);
      const sequentialClues = event?.sequentialClues !== false;
      const firstClue = typeof event?.firstClue === "string" && event.firstClue
        ? event.firstClue
        : (typeof stored?.firstClue === "string" ? stored.firstClue : "");
      return {
        type: "hunt",
        available: stored && typeof stored.available === "boolean" ? stored.available : stageCount > 0,
        stageCount,
        sequentialClues,
        firstClue,
      };
    }
    if (event?.targetType === "route") {
      const ids = Array.isArray(event.routePinIds) ? event.routePinIds : [];
      if (!pins.length && stored && stored.type === "route") return stored;
      const pinById = new Map(pins.map((pin) => [pin.id, pin]));
      const stops = ids.map((id) => {
        const pin = pinById.get(id);
        if (!pin) return { id, name: "", dimension: "", x: 0, z: 0, missing: true };
        return {
          id,
          name: pin.name || "",
          dimension: pin.dimension || "",
          x: Number(pin.x) || 0,
          z: Number(pin.z) || 0,
          missing: false,
        };
      });
      const resolved = stops.filter((stop) => !stop.missing);
      const first = resolved[0] || null;
      return {
        type: "route",
        available: resolved.length > 0,
        stopCount: stops.length,
        missingStops: stops.length - resolved.length,
        firstStop: first
          ? { id: first.id, name: first.name, dimension: first.dimension, x: first.x, z: first.z }
          : null,
        stops,
      };
    }
    const pin = pins.find((item) => item.id === event?.areaPinId);
    if (pin && pin.radius > 0) {
      return {
        type: "area",
        available: true,
        pinId: pin.id,
        name: pin.name || "",
        dimension: pin.dimension || "",
        x: Number(pin.x) || 0,
        y: Number(pin.y) || 0,
        z: Number(pin.z) || 0,
        radius: Number(pin.radius) || 0,
      };
    }
    if (!pins.length && stored && stored.type === "area") return stored;
    return {
      type: "area",
      available: false,
      pinId: event?.areaPinId || "",
      name: "",
      dimension: "",
      x: 0,
      y: 0,
      z: 0,
      radius: 0,
    };
  }

  function describeEventDestination(event) {
    const destination = getEventDestination(event);
    if (!destination) return "Destination unavailable.";
    if (destination.type === "hunt") {
      const stageCount = Number.isFinite(Number(destination.stageCount)) ? Number(destination.stageCount) : 0;
      const mode = destination.sequentialClues === false ? "Open clues" : "Progressive clues";
      return stageCount > 0
        ? `Scavenger Hunt · ${stageCount} stage${stageCount === 1 ? "" : "s"} · ${mode}`
        : `Scavenger Hunt · ${mode}`;
    }
    if (destination.type === "area") {
      if (!destination.available) return "Area unavailable.";
      const name = destination.name || "Area";
      const dimension = destination.dimension ? `${getDimMeta(destination.dimension).label} · ` : "";
      const x = Math.round(Number(destination.x) || 0);
      const z = Math.round(Number(destination.z) || 0);
      return `${name} · ${dimension}X ${x}, Z ${z}`;
    }
    const stopCount = Number.isFinite(Number(destination.stopCount))
      ? Number(destination.stopCount)
      : (Array.isArray(destination.stops) ? destination.stops.length : 0);
    const missing = Number(destination.missingStops) || 0;
    let text = destination.available ? `${stopCount} stop${stopCount === 1 ? "" : "s"}` : "Route unavailable.";
    if (!destination.available && stopCount > 0) {
      text += ` · ${stopCount} stop${stopCount === 1 ? "" : "s"}`;
    }
    if (missing > 0) text += ` · ${missing} missing stop${missing === 1 ? "" : "s"}`;
    return text;
  }

  function getPublishedCommunityEvent(eventId) {
    const data = state.community.data;
    if (!data || !data.enabled || data.mode !== communityMode()) return null;
    if (!Array.isArray(data.events)) return null;
    return data.events.find((event) => event.id === eventId && event.publishedAt > 0) || null;
  }

  function buildEventShareUrl(eventId) {
    const mapHash = formatMapHash(
      state.activeDimension,
      state.camera.targetX,
      state.camera.targetZ,
      state.camera.targetZoom
    );
    try {
      const url = new URL(window.location.href);
      for (const key of ATLAS_QUERY_KEYS) url.searchParams.delete(key);
      url.searchParams.set("event", eventId);
      if (state.demoMode) url.searchParams.set("demo", "1");
      url.hash = mapHash;
      return url.toString();
    } catch {
      const params = new URLSearchParams();
      params.set("event", eventId);
      if (state.demoMode) params.set("demo", "1");
      return `${window.location.pathname}?${params.toString()}${mapHash}`;
    }
  }

  function loadReadOnlyEventRoute(event) {
    if (!event || event.huntMode === true) return false;
    const ids = (Array.isArray(event.routePinIds) ? event.routePinIds : [])
      .filter((id) => typeof id === "string" && id && id.length <= 120)
      .slice(0, ROUTE_STOP_LIMIT);
    if (!ids.length) return false;
    const destination = getEventDestination(event);
    const first = destination && destination.type === "route" && Array.isArray(destination.stops)
      ? destination.stops.find((stop) => !stop.missing)
      : (destination && destination.firstStop) || null;
    sharedRoute = true;
    routeIds = ids;
    routeVisible.checked = true;
    sharedRouteControls.classList.remove("hidden");
    routeGeometryKey = routeChoicesKey = "";
    renderRouteLibrary();
    if (first && first.dimension && first.dimension !== state.activeDimension) {
      setActiveDimension(first.dimension, true);
    }
    syncRoute();
    return routeIds.length > 0;
  }

  function focusCommunityEventArea(event) {
    if (!event || event.huntMode === true) return false;
    const destination = getEventDestination(event);
    if (!destination || destination.type !== "area" || !destination.available) return false;
    const pin = state.pins.find((item) => item.id === event.areaPinId && item.radius > 0);
    if (!pin) return false;
    focusPin(pin.id, true);
    return true;
  }

  function applyCommunityEventDestination(event) {
    if (!event || event.huntMode === true) return false;
    if (event.targetType === "route") return loadReadOnlyEventRoute(event);
    return focusCommunityEventArea(event);
  }

  function processPendingEventDeepLink() {
    const eventId = state.community.pendingEventId;
    if (!eventId) return;
    const data = state.community.data;
    if (!state.data || !data || data.mode !== communityMode()) return;
    if (data.enabled && !isCommunityAvailable()) return;
    state.community.pendingEventId = null;
    const event = data.enabled ? getPublishedCommunityEvent(eventId) : null;
    if (!event) {
      setAtlasViewNotice("Event unavailable.");
      return;
    }
    state.community.focusedEventId = event.id;
    setAtlasViewNotice("");
    setCommunityOpen(true, false);
    if (!event.huntMode) applyCommunityEventDestination(event);
  }

  function viewCommunityEvent(eventId) {
    const event = getPublishedCommunityEvent(eventId);
    if (!event) {
      setAtlasViewNotice("Event unavailable.");
      return;
    }
    if (event.huntMode === true) {
      setAtlasViewNotice("Scavenger hunt clues are revealed in the Community panel.");
      return;
    }
    if (!applyCommunityEventDestination(event)) {
      setAtlasViewNotice("Event destination unavailable.");
      return;
    }
    setCommunityOpen(false, true);
  }

  const icsTextEncoder = new TextEncoder();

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
    if (icsTextEncoder.encode(input).length <= 75) return input;
    const parts = [];
    let current = "";
    let currentBytes = 0;
    for (const ch of input) {
      const chBytes = icsTextEncoder.encode(ch).length;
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

  function downloadDemoEventIcs(event) {
    if (!event || !event.id) return;
    const eventUrl = buildEventShareUrl(event.id);
    const ics = buildDemoEventIcs(event, eventUrl);
    if (!ics) return;
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = slugifyEventFilename(event.title);
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    }
  }

  function copyCommunityEventLink(eventId, button) {
    const url = buildEventShareUrl(eventId);
    copyTextWithFeedback(url, "Copy event link:", () => {
      const original = button.textContent;
      button.textContent = "Copied!";
      setTimeout(() => {
        if (button.isConnected) button.textContent = original;
      }, 1400);
    });
  }

  function renderCommunity() {
    if (state.community.pendingEventId && state.data && state.community.data
      && state.community.data.mode === communityMode()) {
      processPendingEventDeepLink();
    }
    const available = isCommunityAvailable();
    communityBtn.classList.toggle("hidden", !available);
    communityBtn.disabled = !available;
    if (!available) {
      if (state.community.open) setCommunityOpen(false, false);
      cancelCommunityExpiry();
      resetCommunityWalkthrough();
      if (state.community.signature !== "" || communityBodyEl.childElementCount) {
        state.community.signature = "";
        communityBodyEl.replaceChildren();
      }
      communityBtn.setAttribute("aria-expanded", "false");
      renderAtlasSearch();
      return;
    }
    if (!state.community.open) {
      cancelCommunityExpiry();
      renderAtlasSearch();
      return;
    }
    walkthrough.classList.toggle("hidden", !state.demoMode);
    const announcements = getVisibleCommunityAnnouncements();
    const data = state.community.data;
    const events = data && data.mode === communityMode() && Array.isArray(data.events) ? data.events : [];
    const featured = data && data.mode === communityMode() ? data.featuredCollections : [];
    const signature = JSON.stringify([
      communityMode(),
      announcements.map((item) => [item.id, item.title, item.body, item.publishedAt, item.expiresAt]),
      events.map((event) => [
        event.id,
        event.title,
        event.description,
        event.startsAt,
        event.endsAt,
        event.targetType,
        event.areaPinId,
        event.routePinIds,
        event.huntMode,
        event.sequentialClues,
        event.stageCount,
        event.firstClue,
        event.clues,
        event.publishedAt,
        event.cancelledAt,
        event.updatedAt,
        event.enrolledCount,
        event.completedCount,
        event.recap
          ? [event.recap.attendance, event.recap.completed,
              event.recap.results.map((result) => [result.name, result.completed])]
          : null,
        computeEventStatus(event),
        describeEventDestination(event),
      ]),
      featured.map((item) => [item.id, item.name]),
      state.community.focusedEventId || "",
    ]);
    scheduleCommunityExpiry(announcements, events);
    if (signature === state.community.signature) return;
    state.community.signature = signature;
    const focusedCollection = communityBodyEl.contains(document.activeElement)
      ? document.activeElement.dataset.communityCollection || null
      : null;
    const body = document.createDocumentFragment();
    if (!announcements.length && !events.length && !featured.length) {
      const empty = document.createElement("p");
      empty.className = "community-empty";
      empty.textContent = "No announcements, events, or featured collections right now.";
      body.appendChild(empty);
    }
    if (announcements.length) {
      const section = document.createElement("section");
      section.className = "community-section";
      section.setAttribute("aria-labelledby", "communityAnnouncementsHeading");
      const heading = document.createElement("h3");
      heading.id = "communityAnnouncementsHeading";
      heading.textContent = "Announcements";
      const list = document.createElement("div");
      list.className = "community-announcements";
      for (const item of announcements) {
        const article = document.createElement("article");
        article.className = "community-announcement";
        const title = document.createElement("h4");
        title.className = "community-announcement-title";
        title.textContent = item.title || "Announcement";
        article.appendChild(title);
        if (item.body) {
          const bodyEl = document.createElement("p");
          bodyEl.className = "community-announcement-body";
          bodyEl.textContent = item.body;
          article.appendChild(bodyEl);
        }
        const dateText = formatCommunityDate(item.publishedAt);
        if (dateText) {
          const meta = document.createElement("p");
          meta.className = "community-announcement-meta";
          meta.appendChild(document.createTextNode("Published "));
          const time = document.createElement("time");
          try {
            time.dateTime = new Date(item.publishedAt).toISOString();
          } catch {
            // Keep the rendered date text even if the timestamp is out of range.
          }
          time.textContent = dateText;
          meta.appendChild(time);
          article.appendChild(meta);
        }
        list.appendChild(article);
      }
      section.append(heading, list);
      body.appendChild(section);
    }
    if (events.length) {
      const section = document.createElement("section");
      section.className = "community-section";
      section.setAttribute("aria-labelledby", "communityEventsHeading");
      const heading = document.createElement("h3");
      heading.id = "communityEventsHeading";
      heading.textContent = "Events";
      const list = document.createElement("div");
      list.className = "community-events";
      for (const event of events) {
        const status = computeEventStatus(event);
        const statusMeta = EVENT_STATUS_META[status] || EVENT_STATUS_META.scheduled;
        const card = document.createElement("article");
        card.className = "community-event-card";
        card.dataset.eventId = event.id;
        card.dataset.eventStatus = status;
        const highlighted = Boolean(state.community.focusedEventId && state.community.focusedEventId === event.id);
        if (highlighted) {
          card.classList.add("community-event-highlight");
          card.setAttribute("aria-current", "true");
        }
        const header = document.createElement("div");
        header.className = "community-event-header";
        const title = document.createElement("h4");
        title.className = "community-event-title";
        title.textContent = event.title || "Event";
        const badge = document.createElement("span");
        badge.className = `event-status-badge ${statusMeta.className}`;
        badge.textContent = statusMeta.label;
        header.append(title, badge);
        if (event.huntMode === true) {
          const huntPill = document.createElement("span");
          huntPill.className = "community-hunt-pill";
          huntPill.textContent = "Scavenger Hunt";
          header.appendChild(huntPill);
        }
        card.appendChild(header);

        const startText = formatEventDateTime(event.startsAt);
        const endText = event.endsAt > 0 ? formatEventDateTime(event.endsAt) : "";
        if (startText || endText) {
          const timeRow = document.createElement("p");
          timeRow.className = "community-event-time";
          if (startText) {
            timeRow.appendChild(document.createTextNode("Starts "));
            const startTime = document.createElement("time");
            try {
              startTime.dateTime = new Date(event.startsAt).toISOString();
            } catch {
              // Keep rendered text if timestamp is outside the Date range.
            }
            startTime.textContent = startText;
            timeRow.appendChild(startTime);
          }
          if (endText) {
            if (startText) timeRow.appendChild(document.createTextNode(" · Ends "));
            else timeRow.appendChild(document.createTextNode("Ends "));
            const endTime = document.createElement("time");
            try {
              endTime.dateTime = new Date(event.endsAt).toISOString();
            } catch {
              // Keep rendered text if timestamp is outside the Date range.
            }
            endTime.textContent = endText;
            timeRow.appendChild(endTime);
          }
          card.appendChild(timeRow);
        }

        if (event.huntMode === true) {
          const rawStageCount = Math.floor(Number(event.stageCount));
          const stageCount = Number.isFinite(rawStageCount) && rawStageCount > 0 ? rawStageCount : 0;
          const sequential = event.sequentialClues !== false;
          const huntMeta = document.createElement("p");
          huntMeta.className = "community-event-hunt-meta";
          const modeLabel = sequential ? "Progressive clues" : "Open clues";
          huntMeta.textContent = stageCount > 0
            ? `${stageCount} stage${stageCount === 1 ? "" : "s"} · ${modeLabel}`
            : modeLabel;
          card.appendChild(huntMeta);

          const clueList = document.createElement("div");
          clueList.className = "community-hunt-clues";
          const clueEntries = [];
          if (sequential) {
            const firstClue = typeof event.firstClue === "string" ? event.firstClue.trim() : "";
            clueEntries.push({ stage: 1, text: firstClue || "Clue revealed after joining." });
          } else {
            const source = Array.isArray(event.clues) && event.clues.length
              ? event.clues
              : [typeof event.firstClue === "string" ? event.firstClue : ""];
            source.slice(0, 20).forEach((clue, index) => {
              const text = typeof clue === "string" ? clue.trim() : "";
              if (text) clueEntries.push({ stage: index + 1, text });
            });
            if (!clueEntries.length) {
              clueEntries.push({ stage: 1, text: "Clue revealed after joining." });
            }
          }
          for (const entry of clueEntries) {
            const clueEl = document.createElement("p");
            clueEl.className = "community-hunt-clue";
            const clueLabel = document.createElement("span");
            clueLabel.className = "community-hunt-clue-label";
            clueLabel.textContent = `Stage ${entry.stage} clue`;
            const clueText = document.createElement("span");
            clueText.className = "community-hunt-clue-text";
            clueText.textContent = entry.text;
            clueEl.append(clueLabel, clueText);
            clueList.appendChild(clueEl);
          }
          card.appendChild(clueList);
        } else {
          const destination = document.createElement("p");
          destination.className = "community-event-destination";
          destination.textContent = describeEventDestination(event);
          card.appendChild(destination);
        }

        if (!event.cancelledAt && status !== "ended") {
          const tourMeta = document.createElement("p");
          tourMeta.className = "community-event-tour-meta";
          tourMeta.textContent = `${event.enrolledCount} enrolled · ${event.completedCount} completed`;
          card.appendChild(tourMeta);
          const tourHint = document.createElement("p");
          tourHint.className = "community-event-hint";
          tourHint.textContent = state.demoMode ? "On a live server, join with /tour join <event ID>." : `Join in-game: /tour join ${event.id}`;
          card.appendChild(tourHint);
        }

        const recap = status === "ended" ? event.recap : null;
        if (recap) {
          const recapGroup = document.createElement("div");
          recapGroup.className = "community-event-recap";
          recapGroup.setAttribute("role", "group");
          recapGroup.setAttribute("aria-label", "Event recap");
          const recapCounts = document.createElement("p");
          recapCounts.className = "community-event-tour-meta";
          recapCounts.textContent = `Recap · Attendance ${recap.attendance} · Completed ${recap.completed}`;
          recapGroup.appendChild(recapCounts);
          if (recap.results.length) {
            const recapResults = document.createElement("p");
            recapResults.className = "community-event-hint";
            recapResults.textContent = "Shared results · " + recap.results
              .map((result) => `${result.name}: ${result.completed ? "Completed" : "Not completed"}`)
              .join(" · ");
            recapGroup.appendChild(recapResults);
          }
          card.appendChild(recapGroup);
        }

        if (event.description) {
          const description = document.createElement("p");
          description.className = "community-event-description";
          description.textContent = event.description;
          card.appendChild(description);
        }

        const actions = document.createElement("div");
        actions.className = "community-event-actions";
        if (event.huntMode !== true) {
          const viewBtn = document.createElement("button");
          viewBtn.type = "button";
          viewBtn.className = "action-btn community-event-btn";
          viewBtn.textContent = "View on map";
          viewBtn.addEventListener("click", () => viewCommunityEvent(event.id));
          actions.appendChild(viewBtn);
        }
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "action-btn community-event-btn";
        copyBtn.textContent = recap ? "Copy recap link" : "Copy link";
        copyBtn.addEventListener("click", () => copyCommunityEventLink(event.id, copyBtn));
        actions.appendChild(copyBtn);
        if (status === "scheduled") {
          const calendarLabel = `Add ${event.title || "event"} to calendar (.ics)`;
          if (state.demoMode) {
            const calendarBtn = document.createElement("button");
            calendarBtn.type = "button";
            calendarBtn.className = "action-btn community-event-btn";
            calendarBtn.dataset.eventCalendar = event.id;
            calendarBtn.setAttribute("aria-label", calendarLabel);
            calendarBtn.textContent = "Add to calendar (.ics)";
            calendarBtn.addEventListener("click", () => downloadDemoEventIcs(event));
            actions.appendChild(calendarBtn);
          } else {
            const calendarLink = document.createElement("a");
            calendarLink.className = "action-btn community-event-btn";
            calendarLink.href = `/api/community/event.ics?id=${encodeURIComponent(event.id)}`;
            calendarLink.download = slugifyEventFilename(event.title);
            calendarLink.dataset.eventCalendar = event.id;
            calendarLink.setAttribute("aria-label", calendarLabel);
            calendarLink.textContent = "Add to calendar (.ics)";
            actions.appendChild(calendarLink);
          }
        }
        card.appendChild(actions);
        if (status === "scheduled") {
          const calendarNote = document.createElement("p");
          calendarNote.className = "community-event-calendar-note";
          calendarNote.textContent = "One-time .ics download · check the map link for the current schedule, as imported copies do not auto-update.";
          card.appendChild(calendarNote);
        }
        list.appendChild(card);
      }
      section.append(heading, list);
      body.appendChild(section);
    }
    if (featured.length) {
      const section = document.createElement("section");
      section.className = "community-section";
      section.setAttribute("aria-labelledby", "communityFeaturedHeading");
      const heading = document.createElement("h3");
      heading.id = "communityFeaturedHeading";
      heading.textContent = "Featured collections";
      const list = document.createElement("ul");
      list.className = "community-featured-list";
      for (const item of featured) {
        const row = document.createElement("li");
        row.className = "community-featured-item";
        const link = document.createElement("a");
        link.className = "community-collection-link";
        link.href = "/?collection=" + encodeURIComponent(item.id);
        link.dataset.communityCollection = item.id;
        link.setAttribute("aria-label", `Featured collection: ${item.name}`);
        const name = document.createElement("span");
        name.className = "community-collection-name";
        name.textContent = item.name;
        link.append(name);
        row.appendChild(link);
        list.appendChild(row);
      }
      section.append(heading, list);
      body.appendChild(section);
    }
    communityBodyEl.replaceChildren(body);
    syncCommunityWalkthroughHighlight();
    if (focusedCollection) {
      const replacement = [...communityBodyEl.querySelectorAll(".community-collection-link")]
        .find((link) => link.dataset.communityCollection === focusedCollection);
      if (replacement) replacement.focus({ preventScroll: true });
      else communityCloseBtn.focus({ preventScroll: true });
    }
    renderAtlasSearch();
  }

  function setCommunityOpen(open, restoreFocus = true) {
    if (open && !isCommunityAvailable()) return;
    if (open) {
      if (!atlasSearchPanel.classList.contains("hidden")) setAtlasSearchOpen(false, false);
      setLayersOpen(false);
      if (coverageOpen()) setCoverageOpen(false, false);
      if (!routePanel.classList.contains("hidden")) setRouteOpen(false, false);
    }
    const focusWasInside = communityPanelEl.contains(document.activeElement);
    state.community.open = Boolean(open);
    communityPanelEl.classList.toggle("hidden", !state.community.open);
    communityBtn.setAttribute("aria-expanded", String(state.community.open));
    if (state.community.open) {
      renderCommunity();
      communityCloseBtn.focus({ preventScroll: true });
      maybeRefreshCommunity();
    } else {
      cancelCommunityExpiry();
      resetCommunityWalkthrough();
      if (restoreFocus && isCommunityAvailable()) {
        communityBtn.focus({ preventScroll: true });
      } else if (focusWasInside) {
        document.activeElement.blur();
      }
    }
  }

  function applyCommunityPayload(payload, mode) {
    if (mode === "live" && (state.demoMode || (state.connectionState !== "live" && state.connectionState !== "connecting"))) return;
    if (mode === "demo" && !state.demoMode) return;
    state.community.data = normalizeCommunityData(payload, mode);
    syncHolidayMode();
    renderCommunity();
  }

  function applyDemoCommunity() {
    if (!state.demoMode) return;
    if (!state.community.data || state.community.data.mode !== "demo") {
      applyCommunityPayload(DEMO_COMMUNITY_DATA, "demo");
      return;
    }
    renderCommunity();
  }

  function invalidateCommunityData({ resetThrottle = false } = {}) {
    state.community.seq++;
    if (state.community.request) {
      state.community.request.abort();
      state.community.request = null;
    }
    state.community.data = null;
    if (resetThrottle) state.community.lastAttemptAt = 0;
    cancelCommunityExpiry();
    syncHolidayMode();
    renderCommunity();
  }

  async function maybeRefreshCommunity({ allowConnecting = false } = {}) {
    if (state.demoMode || document.hidden) return;
    if (state.community.request) return;
    const connecting = allowConnecting && state.connectionState === "connecting";
    if (state.connectionState !== "live" && !connecting) return;
    if (!state.data && !connecting) return;
    const now = Date.now();
    if (now - state.community.lastAttemptAt < COMMUNITY_REFRESH_MS) return;
    const request = new AbortController();
    const seq = ++state.community.seq;
    state.community.request = request;
    state.community.lastAttemptAt = now;
    const timeout = setTimeout(() => request.abort(), 8000);
    try {
      const response = await fetch("/api/community", { cache: "no-store", signal: request.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (request.signal.aborted || seq !== state.community.seq || state.demoMode
        || (state.connectionState !== "live" && state.connectionState !== "connecting")) return;
      if (state.community.request === request) state.community.request = null;
      applyCommunityPayload(json, "live");
    } catch (_err) {
      if (seq === state.community.seq) invalidateCommunityData();
    } finally {
      clearTimeout(timeout);
      if (state.community.request === request) state.community.request = null;
    }
  }

  communityBtn.addEventListener("click", () => {
    setCommunityOpen(!state.community.open);
  });
  communityCloseBtn.addEventListener("click", () => setCommunityOpen(false));
  communityBodyEl.addEventListener("click", (event) => {
    if (!state.demoMode) return;
    const link = event.target instanceof Element ? event.target.closest(".community-collection-link") : null;
    if (!link || !communityBodyEl.contains(link)) return;
    event.preventDefault();
    const id = link.dataset.communityCollection || "";
    if (!collections.length) collections = demoCollections;
    const group = collections.find((item) => item.id === id);
    if (!group) {
      pendingCollections = [];
      setAtlasViewNotice("Collection unavailable. Showing all places.");
      return;
    }
    pendingCollections = [id];
    acceptCollections(collections);
    setCommunityOpen(false, true);
  });
  document.addEventListener("pointerdown", (event) => {
    if (state.community.open
      && !communityPanelEl.contains(event.target) && !communityBtn.contains(event.target)) {
      setCommunityOpen(false, false);
    }
  });

  // Route drafts are local to the browser. The planner never requests terrain.
  const ROUTE_STOP_LIMIT = 20;
  const ROUTE_LIBRARY_LIMIT = 24;
  const ROUTE_NAME_MAX = 64;
  const ROUTE_GRID = 16;
  const ROUTE_GRID_LIMIT = 1024;
  const coverageBtn = document.getElementById("coverageBtn");
  const coveragePanel = document.getElementById("coveragePanel");
  const coverageCloseBtn = document.getElementById("coverageClose");
  const coverageRefreshBtn = document.getElementById("coverageRefresh");
  const coverageCopyLinkBtn = document.getElementById("coverageCopyLink");
  const coverageAreaSelect = document.getElementById("coverageArea");
  const coverageSummaryEl = document.getElementById("coverageSummary");
  const coverageDetailEl = document.getElementById("coverageDetail");
  const routeBtn = document.getElementById("routePlannerBtn");
  const routePanel = document.getElementById("routePlanner");
  const routeSearch = document.getElementById("routeSearch");
  const routeChoices = document.getElementById("routeChoices");
  const routeStopList = document.getElementById("routeStops");
  const routeVisible = document.getElementById("routeVisible");
  const routeStatus = document.getElementById("routeStatus");
  const routeClear = document.getElementById("routeClear");
  const sharedRouteControls = document.getElementById("sharedRouteControls");
  const saveSharedRouteCopyBtn = document.getElementById("saveSharedRouteCopy");
  const routeStorageWarning = document.getElementById("routeStorageWarning");
  const routeMissingWarning = document.getElementById("routeMissingWarning");
  const routeLibraryCount = document.getElementById("routeLibraryCount");
  const routeNewDraftBtn = document.getElementById("routeNewDraftBtn");
  const routeLibraryScopeNote = document.getElementById("routeLibraryScopeNote");
  const routeSaveForm = document.getElementById("routeSaveForm");
  const routeSaveName = document.getElementById("routeSaveName");
  const routeSaveBtn = document.getElementById("routeSaveBtn");
  const routeLibraryStatus = document.getElementById("routeLibraryStatus");
  const routeLibraryList = document.getElementById("routeLibraryList");
  const routeMaskCache = new WeakMap();
  const routeMemory = {
    demo: { draft: { ids: [], visible: true }, library: { activeId: null, routes: [] } },
    live: { draft: { ids: [], visible: true }, library: { activeId: null, routes: [] } },
  };
  let routeMaskCanvas;
  let routeIds = [];
  let savedRoutes = [];
  let activeSavedRouteId = null;
  let renamingRouteId = null;
  let routeStorageUnavailable = false;
  let sharedRoute = false;
  let routeStops = [];
  let routeLegs = [];
  let openCrossingLeg = null;
  let routeGeometryKey = "";
  let routeChoicesKey = "";

  function portalEndpoint(pin, dimension) {
    return pin?.category === "portal" && !(pin.radius > 0) && pin.dimension === dimension;
  }

  function portalRecord(id) {
    if (!Array.isArray(state.portalPairs)) return undefined;
    let first = undefined;
    for (const pair of state.portalPairs) {
      if (pair.overworldId !== id && pair.netherId !== id) continue;
      if (!first) first = pair;
      if (validPortalPair(pair)) return pair;
    }
    return first;
  }

  function validPortalPair(pair) {
    if (!pair) return null;
    const ow = state.pins.find(place => place.id === pair.overworldId);
    const nether = state.pins.find(place => place.id === pair.netherId);
    if (!portalEndpoint(ow, "minecraft:overworld") || !portalEndpoint(nether, "minecraft:the_nether")) return null;
    return { pair, ow, nether };
  }

  function confirmedPortal(pin) {
    if (!pin || !Array.isArray(state.portalPairs)) return null;
    for (const pair of state.portalPairs) {
      if (pair.overworldId !== pin.id && pair.netherId !== pin.id) continue;
      const valid = validPortalPair(pair);
      if (valid) return pin.id === pair.overworldId ? valid.nether : valid.ow;
    }
    return null;
  }

  function matchingPortalPair(a, b) {
    if (!Array.isArray(state.portalPairs)) return false;
    return state.portalPairs.some(pair =>
      (pair.overworldId === a && pair.netherId === b) || (pair.overworldId === b && pair.netherId === a)
    );
  }

  function isOpenOverworldNetherLeg(leg, from, to) {
    if (leg?.kind !== "open" || !from || !to) return false;
    return (from.dimension === "minecraft:overworld" && to.dimension === "minecraft:the_nether")
      || (from.dimension === "minecraft:the_nether" && to.dimension === "minecraft:overworld");
  }

  function crossingStopsToInsert(from, to, entrance, exit) {
    const stops = [];
    if (from.id !== entrance.id) stops.push(entrance.id);
    if (to.id !== exit.id) stops.push(exit.id);
    return stops;
  }

  function evaluateLegCoverage(from, to, checkedTiles) {
    const size = state.tileSize / ROUTE_GRID;
    if (!Number.isInteger(size) || size < 1 || size > 128) return "unverified";
    const spans = traceRouteLeg(from, to);
    if (!spans.length) return "charted";
    const dim = from.dimension;
    const cache = state.demoMode ? state.demoTileCache : state.tileCache;
    const layers = state.showElevation ? ["|elev|", "|"] : ["|", "|elev|"];
    const dimTiles = state.data?.tiles?.[dim];
    let hasGap = false;
    let hasUnverified = false;
    for (const span of spans) {
      const cell = span.cell;
      if (!cell) {
        hasUnverified = true;
        continue;
      }
      const rx = Math.floor(cell.x / size);
      const rz = Math.floor(cell.z / size);
      const region = `${rx},${rz}`;
      const cacheRegionKey = `${dim}|${region}`;
      if (!checkedTiles.has(cacheRegionKey)) {
        const rev = dimTiles?.[region];
        if (rev === undefined) {
          checkedTiles.set(cacheRegionKey, { status: "missing" });
        } else {
          const entry = layers.map(layer => cache.get(dim + layer + region))
            .find(tile => tile?.img && (state.demoMode || tile.revision === rev));
          if (!entry) {
            checkedTiles.set(cacheRegionKey, { status: "unloaded" });
          } else {
            const mask = routeMask(entry.img, size);
            checkedTiles.set(cacheRegionKey, mask ? { status: "loaded", mask } : { status: "unloaded" });
          }
        }
      }
      const tileInfo = checkedTiles.get(cacheRegionKey);
      if (tileInfo.status === "missing") {
        hasGap = true;
      } else if (tileInfo.status === "unloaded") {
        hasUnverified = true;
      } else {
        const x = cell.x - rx * size;
        const z = cell.z - rz * size;
        if (!tileInfo.mask[(z * size + x) * 4 + 3]) {
          hasGap = true;
        }
      }
    }
    if (hasGap) return "gap";
    if (hasUnverified) return "unverified";
    return "charted";
  }

  function formatCrossingCoverage(leg1Coverage, leg2Coverage, entranceName, exitName) {
    const gapLegs = [];
    const unverifiedLegs = [];
    if (leg1Coverage === "gap") gapLegs.push(`to ${entranceName}`);
    else if (leg1Coverage === "unverified") unverifiedLegs.push(`to ${entranceName}`);
    if (leg2Coverage === "gap") gapLegs.push(`from ${exitName}`);
    else if (leg2Coverage === "unverified") unverifiedLegs.push(`from ${exitName}`);
    if (gapLegs.length) {
      const extra = unverifiedLegs.length
        ? ` (unverified ${unverifiedLegs.join(" and ")})`
        : "";
      return {
        text: `Coverage: Known gap ${gapLegs.join(" and ")}${extra}`,
        hasGap: true,
      };
    }
    if (unverifiedLegs.length) {
      return {
        text: `Coverage: Unverified (tile not loaded in current view) ${unverifiedLegs.join(" and ")}`,
        hasGap: false,
      };
    }
    return {
      text: "Coverage: Charted on loaded tiles",
      hasGap: false,
    };
  }

  function getPortalCrossingCandidates(from, to) {
    if (!Array.isArray(state.portalPairs) || !from || !to) return [];
    const checkedTiles = new Map();
    const seenPairIds = new Set();
    const candidates = [];
    for (const rawPair of state.portalPairs) {
      const valid = validPortalPair(rawPair);
      if (!valid) continue;
      const { pair, ow, nether } = valid;
      const pairId = String(pair.id ?? `${ow.id}:${nether.id}`);
      if (seenPairIds.has(pairId)) continue;
      seenPairIds.add(pairId);
      const entrance = from.dimension === "minecraft:overworld" ? ow : nether;
      const exit = from.dimension === "minecraft:overworld" ? nether : ow;
      const leg1Dist = Math.hypot(entrance.x - from.x, entrance.z - from.z);
      const leg2Dist = Math.hypot(to.x - exit.x, to.z - exit.z);
      const combinedDist = leg1Dist + leg2Dist;
      const leg1Coverage = evaluateLegCoverage(from, entrance, checkedTiles);
      const leg2Coverage = evaluateLegCoverage(exit, to, checkedTiles);
      const stopsToInsert = crossingStopsToInsert(from, to, entrance, exit);
      candidates.push({
        pairId,
        pair,
        entrance,
        exit,
        leg1Dist,
        leg2Dist,
        combinedDist,
        leg1Coverage,
        leg2Coverage,
        stopsToInsert,
      });
    }
    candidates.sort((a, b) =>
      a.combinedDist - b.combinedDist ||
      a.entrance.name.localeCompare(b.entrance.name) ||
      a.pairId.localeCompare(b.pairId)
    );
    return candidates;
  }

  function choosePortalCrossing(legIndex, expectedFromId, expectedToId, pairId) {
    const fromId = routeIds[legIndex - 1];
    const toId = routeIds[legIndex];
    const pins = new Map(state.pins.map(p => [p.id, p]));
    const from = pins.get(fromId) || null;
    const to = pins.get(toId) || null;
    const leg = routeLegs[legIndex - 1];
    if (fromId !== expectedFromId || toId !== expectedToId || !isOpenOverworldNetherLeg(leg, from, to)) {
      openCrossingLeg = null;
      syncRoute();
      routeStatus.textContent = "Route leg changed. Reopen portal crossing suggestions to try again.";
      return;
    }
    const rawPair = Array.isArray(state.portalPairs)
      ? state.portalPairs.find(p => String(p?.id ?? `${p?.overworldId ?? ""}:${p?.netherId ?? ""}`) === String(pairId))
      : null;
    const valid = validPortalPair(rawPair);
    if (!valid) {
      syncRoute();
      routeStatus.textContent = "Selected portal pair is no longer available.";
      return;
    }
    const { ow, nether } = valid;
    const entrance = from.dimension === "minecraft:overworld" ? ow : nether;
    const exit = from.dimension === "minecraft:overworld" ? nether : ow;
    const stopsToInsert = crossingStopsToInsert(from, to, entrance, exit);
    if (routeIds.length + stopsToInsert.length > ROUTE_STOP_LIMIT) {
      syncRoute();
      routeStatus.textContent = `Cannot insert crossing: would exceed the ${ROUTE_STOP_LIMIT}-stop limit (${routeIds.length}/${ROUTE_STOP_LIMIT} stops). Remove stops first.`;
      return;
    }
    routeIds.splice(legIndex, 0, ...stopsToInsert);
    openCrossingLeg = null;
    saveRouteDraft();
    syncRoute();
    routeStatus.textContent = `Inserted portal crossing: ${entrance.name} → ${exit.name}.`;
    const focusIndex = legIndex + stopsToInsert.length;
    const target = routeStopList.children[focusIndex]?.querySelector(".route-stop-name:not(:disabled)")
      || routeStopList.children[legIndex]?.querySelector(".route-stop-name:not(:disabled)")
      || routeSearch;
    target?.focus({ preventScroll: true });
  }

  function renderCrossingChooser(legIndex, from, to) {
    const panel = document.createElement("div");
    panel.className = "route-crossing-chooser";
    panel.dataset.crossingPanel = String(legIndex);

    const head = document.createElement("div");
    head.className = "route-crossing-head";
    const title = document.createElement("strong");
    title.textContent = "Portal crossing options";
    const closeBtn = routeAction("Close", () => {
      openCrossingLeg = null;
      syncRoute();
      const toggle = routeStopList.children[legIndex]?.querySelector(".route-crossing-toggle");
      (toggle || routeStopList.children[legIndex]?.querySelector(".route-stop-name:not(:disabled)") || routeSearch)?.focus({ preventScroll: true });
    });
    closeBtn.dataset.routeFocus = legIndex + ":crossing-close";
    closeBtn.setAttribute("aria-label", "Close portal crossing options");
    head.append(title, closeBtn);
    panel.appendChild(head);

    const disclaimer = document.createElement("p");
    disclaimer.className = "route-crossing-disclaimer";
    disclaimer.textContent = "Straight-line estimates only — cannot establish passable terrain.";
    panel.appendChild(disclaimer);

    const candidates = getPortalCrossingCandidates(from, to);
    if (!candidates.length) {
      const empty = document.createElement("p");
      empty.className = "route-crossing-empty";
      empty.textContent = "No confirmed portal pairs available.";
      panel.appendChild(empty);
      return panel;
    }

    const anyExceedsLimit = candidates.some(c => routeIds.length + c.stopsToInsert.length > ROUTE_STOP_LIMIT);
    if (anyExceedsLimit) {
      const warning = document.createElement("p");
      warning.className = "route-crossing-limit-warning";
      warning.textContent = `Cannot insert crossing: would exceed the ${ROUTE_STOP_LIMIT}-stop limit (${routeIds.length}/${ROUTE_STOP_LIMIT} stops). Remove stops first.`;
      panel.appendChild(warning);
    }

    const list = document.createElement("ul");
    list.className = "route-crossing-list";
    const fromDimLabel = getDimMeta(from.dimension).label;
    const toDimLabel = getDimMeta(to.dimension).label;

    for (const candidate of candidates) {
      const { pairId, entrance, exit, leg1Dist, leg2Dist, combinedDist, leg1Coverage, leg2Coverage, stopsToInsert } = candidate;
      const item = document.createElement("li");
      item.className = "route-crossing-option";
      item.dataset.pairId = pairId;

      const titleEl = document.createElement("div");
      titleEl.className = "route-crossing-title";
      titleEl.textContent = `${entrance.name} → ${exit.name} · ${Math.round(combinedDist).toLocaleString()} blocks total`;

      const dimEl = document.createElement("div");
      dimEl.className = "route-crossing-dim";
      dimEl.textContent = `${fromDimLabel} → ${toDimLabel}`;

      const legsEl = document.createElement("div");
      legsEl.className = "route-crossing-legs";
      legsEl.textContent = `To ${entrance.name}: ${Math.round(leg1Dist).toLocaleString()} blocks (${fromDimLabel}) · From ${exit.name}: ${Math.round(leg2Dist).toLocaleString()} blocks (${toDimLabel})`;

      const coverage = formatCrossingCoverage(leg1Coverage, leg2Coverage, entrance.name, exit.name);
      const gapEl = document.createElement("div");
      gapEl.className = "route-crossing-gap" + (coverage.hasGap ? " has-gap" : "");
      gapEl.textContent = coverage.text;

      const exceedsLimit = routeIds.length + stopsToInsert.length > ROUTE_STOP_LIMIT;
      const chooseBtn = routeAction("Choose pair", () => {
        choosePortalCrossing(legIndex, from.id, to.id, pairId);
      }, exceedsLimit);
      chooseBtn.classList.add("route-crossing-choose");
      chooseBtn.dataset.choosePair = pairId;
      chooseBtn.dataset.routeFocus = `${legIndex}:choose:${pairId}`;

      item.append(titleEl, dimEl, legsEl, gapEl, chooseBtn);
      list.appendChild(item);
    }

    panel.appendChild(list);
    return panel;
  }

  function routeModeKey() {
    return state.demoMode ? "demo" : "live";
  }

  function routeStorageKey() {
    return "mcwebview_route_v1_" + routeModeKey();
  }

  function routeLibraryStorageKey() {
    return "mcwebview_route_library_v1_" + routeModeKey();
  }

  function cleanRouteName(raw) {
    return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, ROUTE_NAME_MAX);
  }

  function sanitizeRouteIds(raw) {
    return Array.isArray(raw)
      ? raw.filter(id => typeof id === "string" && id.length <= 120).slice(0, ROUTE_STOP_LIMIT)
      : [];
  }

  function sanitizeRouteLibrary(raw) {
    const list = Array.isArray(raw?.routes) ? raw.routes : [];
    const seen = new Set();
    const routes = [];
    for (const item of list) {
      if (routes.length >= ROUTE_LIBRARY_LIMIT) break;
      if (!item || typeof item.id !== "string") continue;
      const id = item.id.trim().slice(0, 80);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name = cleanRouteName(item.name) || `Route ${routes.length + 1}`;
      const ids = sanitizeRouteIds(item.ids);
      const updatedAt = Number.isFinite(item.updatedAt) && item.updatedAt > 0 ? Math.floor(item.updatedAt) : Date.now();
      routes.push({ id, name, ids, updatedAt });
    }
    const activeId = typeof raw?.activeId === "string" && seen.has(raw.activeId) ? raw.activeId : null;
    return { activeId, routes };
  }

  function makeRouteEntryId() {
    return "rt-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
  }

  function makeUniqueRouteName(base = "Route") {
    const existing = new Set(savedRoutes.map(route => route.name.toLowerCase()));
    const cleanBase = cleanRouteName(base) || "Route";
    if (base !== "Route" && !existing.has(cleanBase.toLowerCase())) {
      return cleanBase;
    }
    let n = 1;
    while (n < 1000) {
      const suffix = ` ${n}`;
      const candidate = cleanBase.slice(0, ROUTE_NAME_MAX - suffix.length).trimEnd() + suffix;
      if (!existing.has(candidate.toLowerCase())) return candidate;
      n++;
    }
    return cleanBase.slice(0, ROUTE_NAME_MAX);
  }

  function makeUniqueCopyName(name) {
    const existing = new Set(savedRoutes.map(route => route.name.toLowerCase()));
    const clean = cleanRouteName(name) || "Route";
    const base = clean.endsWith(" copy") ? clean : `${clean.slice(0, ROUTE_NAME_MAX - 5).trimEnd()} copy`;
    if (!existing.has(base.toLowerCase())) return base;
    let n = 2;
    while (n < 1000) {
      const suffix = ` ${n}`;
      const candidate = base.slice(0, ROUTE_NAME_MAX - suffix.length).trimEnd() + suffix;
      if (!existing.has(candidate.toLowerCase())) return candidate;
      n++;
    }
    return base.slice(0, ROUTE_NAME_MAX);
  }

  function updateRouteStorageWarning() {
    if (!routeStorageWarning) return;
    if (routeStorageUnavailable) {
      routeStorageWarning.textContent = "Browser storage is unavailable. Your route stays usable in this tab until you close it.";
      routeStorageWarning.classList.remove("hidden");
    } else {
      routeStorageWarning.textContent = "";
      routeStorageWarning.classList.add("hidden");
    }
  }

  function updateRouteLibraryScopeNote() {
    if (!routeLibraryScopeNote) return;
    routeLibraryScopeNote.textContent = state.demoMode
      ? "Demo Preview routes stay in this browser and are kept separate from live routes."
      : "Saved routes stay in this browser only and are kept separate from Demo Preview.";
  }

  function stripSharedRouteParams() {
    try {
      const url = new URL(location.href);
      if (!url.searchParams.has("route") && !url.searchParams.has("routeVisible")) return;
      url.searchParams.delete("route");
      url.searchParams.delete("routeVisible");
      history.replaceState(null, "", url);
    } catch {
      // Ignore restricted history environments
    }
  }

  function readRouteStorageJson(key) {
    try {
      const raw = localStorage.getItem(key);
      return { ok: true, value: raw ? JSON.parse(raw) : null };
    } catch {
      routeStorageUnavailable = true;
      return { ok: false, value: null };
    }
  }

  function writeRouteStorageJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      routeStorageUnavailable = true;
      return false;
    }
  }

  function syncRouteLibraryMemory() {
    routeMemory[routeModeKey()].library = {
      activeId: activeSavedRouteId,
      routes: savedRoutes.map(route => ({ ...route, ids: [...route.ids] })),
    };
  }

  function syncRouteDraftMemory() {
    routeMemory[routeModeKey()].draft = {
      ids: [...routeIds],
      visible: routeVisible.checked,
    };
  }

  function saveRouteLibrary() {
    syncRouteLibraryMemory();
    const ok = writeRouteStorageJson(routeLibraryStorageKey(), {
      activeId: activeSavedRouteId,
      routes: savedRoutes,
    });
    if (ok) routeStorageUnavailable = false;
    updateRouteStorageWarning();
  }

  function loadRouteDraft() {
    sharedRoute = false;
    renamingRouteId = null;
    openCrossingLeg = null;
    sharedRouteControls.classList.add("hidden");
    const mode = routeModeKey();
    const libRead = readRouteStorageJson(routeLibraryStorageKey());
    const draftRead = readRouteStorageJson(routeStorageKey());
    if (libRead.ok && draftRead.ok) routeStorageUnavailable = false;

    const library = libRead.ok
      ? sanitizeRouteLibrary(libRead.value)
      : sanitizeRouteLibrary(routeMemory[mode].library);
    savedRoutes = library.routes;
    activeSavedRouteId = library.activeId;
    syncRouteLibraryMemory();

    const draft = draftRead.ok && draftRead.value && typeof draftRead.value === "object"
      ? { ids: sanitizeRouteIds(draftRead.value.ids), visible: draftRead.value.visible !== false }
      : { ids: sanitizeRouteIds(routeMemory[mode].draft?.ids), visible: routeMemory[mode].draft?.visible !== false };

    const activeEntry = activeSavedRouteId ? savedRoutes.find(route => route.id === activeSavedRouteId) : null;
    if (activeEntry && Array.isArray(activeEntry.ids)) {
      routeIds = [...activeEntry.ids];
    } else {
      activeSavedRouteId = null;
      routeIds = [...draft.ids];
    }
    routeVisible.checked = draft.visible !== false;
    syncRouteDraftMemory();
    routeGeometryKey = routeChoicesKey = "";
    updateRouteStorageWarning();
    updateRouteLibraryScopeNote();
    renderRouteLibrary();
  }

  function saveRouteDraft() {
    if (sharedRoute) return;
    let ok = true;
    const activeEntry = activeSavedRouteId ? savedRoutes.find(route => route.id === activeSavedRouteId) : null;
    if (activeEntry) {
      activeEntry.ids = [...routeIds];
      activeEntry.updatedAt = Date.now();
      syncRouteLibraryMemory();
      ok = writeRouteStorageJson(routeLibraryStorageKey(), {
        activeId: activeSavedRouteId,
        routes: savedRoutes,
      }) && ok;
    }
    syncRouteDraftMemory();
    const draftOk = writeRouteStorageJson(routeStorageKey(), { ids: routeIds, visible: routeVisible.checked });
    if (activeEntry && ok && draftOk) routeStorageUnavailable = false;
    updateRouteStorageWarning();
    renderRouteLibrary();
  }

  function setRouteLibraryStatus(message) {
    if (routeLibraryStatus) routeLibraryStatus.textContent = message;
  }

  function openSavedRoute(entry) {
    if (!entry) return;
    if (demoTourStep >= 0) {
      demoTourStep = -1;
      syncDemoTourBar();
    }
    stripSharedRouteParams();
    sharedRoute = false;
    renamingRouteId = null;
    openCrossingLeg = null;
    sharedRouteControls.classList.add("hidden");
    routeIds = [...entry.ids];
    activeSavedRouteId = entry.id;
    routeGeometryKey = routeChoicesKey = "";
    saveRouteLibrary();
    saveRouteDraft();
    syncRoute();
    renderRouteLibrary();
    setRouteLibraryStatus(`Opened saved route "${entry.name}".`);
  }

  function commitRouteRename(entry, rawName) {
    const nextName = cleanRouteName(rawName);
    if (!nextName) {
      setRouteLibraryStatus("Enter a route name.");
      routeLibraryList?.querySelector(".route-rename-input")?.focus();
      return false;
    }
    entry.name = nextName;
    entry.updatedAt = Date.now();
    renamingRouteId = null;
    saveRouteLibrary();
    renderRouteLibrary();
    setRouteLibraryStatus(`Renamed route to "${nextName}".`);
    const row = [...(routeLibraryList?.children || [])].find(el => el.dataset.routeId === entry.id);
    row?.querySelector(".route-library-open")?.focus({ preventScroll: true });
    return true;
  }

  function duplicateSavedRoute(entry) {
    if (!entry) return;
    if (savedRoutes.length >= ROUTE_LIBRARY_LIMIT) {
      setRouteLibraryStatus(`You can save up to ${ROUTE_LIBRARY_LIMIT} routes in this browser. Delete one to save another.`);
      return;
    }
    const copy = {
      id: makeRouteEntryId(),
      name: makeUniqueCopyName(entry.name),
      ids: [...entry.ids],
      updatedAt: Date.now(),
    };
    const index = savedRoutes.findIndex(item => item.id === entry.id);
    if (index >= 0) savedRoutes.splice(index + 1, 0, copy);
    else savedRoutes.unshift(copy);
    saveRouteLibrary();
    renderRouteLibrary();
    setRouteLibraryStatus(`Duplicated "${entry.name}".`);
    const row = [...(routeLibraryList?.children || [])].find(el => el.dataset.routeId === copy.id);
    row?.querySelector(".route-library-open")?.focus({ preventScroll: true });
  }

  function deleteSavedRoute(entry) {
    if (!entry) return;
    const index = savedRoutes.findIndex(item => item.id === entry.id);
    if (index < 0) return;
    savedRoutes.splice(index, 1);
    if (activeSavedRouteId === entry.id) activeSavedRouteId = null;
    if (renamingRouteId === entry.id) renamingRouteId = null;
    saveRouteLibrary();
    if (!sharedRoute) saveRouteDraft();
    renderRouteLibrary();
    setRouteLibraryStatus(`Deleted saved route "${entry.name}".`);
    const nextRow = routeLibraryList?.children[Math.min(index, savedRoutes.length - 1)];
    const target = nextRow?.querySelector(".route-library-open") || routeSaveName;
    target?.focus({ preventScroll: true });
  }

  function saveCurrentRouteAs(rawName, options = {}) {
    if (!routeIds.length) {
      setRouteLibraryStatus("Add at least one stop before saving a route.");
      routeSearch?.focus();
      return null;
    }
    if (savedRoutes.length >= ROUTE_LIBRARY_LIMIT) {
      setRouteLibraryStatus(`You can save up to ${ROUTE_LIBRARY_LIMIT} routes in this browser. Delete one to save another.`);
      return null;
    }
    const cleaned = cleanRouteName(rawName);
    const name = cleaned || makeUniqueRouteName(options.defaultBase || "Route");
    const entry = {
      id: makeRouteEntryId(),
      name,
      ids: [...routeIds],
      updatedAt: Date.now(),
    };
    if (demoTourStep >= 0) {
      demoTourStep = -1;
      syncDemoTourBar();
    }
    savedRoutes.unshift(entry);
    activeSavedRouteId = entry.id;
    renamingRouteId = null;
    if (sharedRoute) {
      sharedRoute = false;
      sharedRouteControls.classList.add("hidden");
      stripSharedRouteParams();
    }
    saveRouteLibrary();
    saveRouteDraft();
    syncRoute();
    renderRouteLibrary();
    setRouteLibraryStatus(options.message ? options.message(name) : `Saved "${name}" in this browser.`);
    return entry;
  }

  function renderRouteLibrary() {
    if (!routeLibraryList || !routeLibraryCount) return;
    routeLibraryCount.textContent = String(savedRoutes.length);
    updateRouteLibraryScopeNote();
    if (routeSaveBtn) routeSaveBtn.disabled = savedRoutes.length >= ROUTE_LIBRARY_LIMIT;
    if (!savedRoutes.length) {
      const empty = document.createElement("li");
      empty.className = "route-library-empty";
      empty.textContent = "No saved routes yet.";
      routeLibraryList.replaceChildren(empty);
      return;
    }
    const atLimit = savedRoutes.length >= ROUTE_LIBRARY_LIMIT;
    const rows = savedRoutes.map(entry => {
      const row = document.createElement("li");
      row.className = "route-library-item";
      row.dataset.routeId = entry.id;
      const isActive = !sharedRoute && entry.id === activeSavedRouteId;
      if (isActive) row.classList.add("active");

      if (renamingRouteId === entry.id) {
        const form = document.createElement("form");
        form.className = "route-rename-row";
        form.noValidate = true;
        const input = document.createElement("input");
        input.type = "text";
        input.className = "route-rename-input";
        input.maxLength = ROUTE_NAME_MAX;
        input.value = entry.name;
        input.autocomplete = "off";
        input.setAttribute("aria-label", `New name for ${entry.name}`);
        input.addEventListener("keydown", event => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          renamingRouteId = null;
          renderRouteLibrary();
          setRouteLibraryStatus("Rename canceled.");
          const orig = [...routeLibraryList.children].find(el => el.dataset.routeId === entry.id);
          orig?.querySelector(".route-rename-btn")?.focus({ preventScroll: true });
        });
        const saveBtn = document.createElement("button");
        saveBtn.type = "submit";
        saveBtn.className = "action-btn primary";
        saveBtn.textContent = "Save";
        const cancelBtn = routeAction("Cancel", () => {
          renamingRouteId = null;
          renderRouteLibrary();
          setRouteLibraryStatus("Rename canceled.");
          const orig = [...routeLibraryList.children].find(el => el.dataset.routeId === entry.id);
          orig?.querySelector(".route-rename-btn")?.focus({ preventScroll: true });
        });
        form.addEventListener("submit", event => {
          event.preventDefault();
          commitRouteRename(entry, input.value);
        });
        form.append(input, saveBtn, cancelBtn);
        row.append(form);
        return row;
      }

      const openBtn = routeAction(entry.name, () => openSavedRoute(entry));
      openBtn.classList.add("route-library-open");
      openBtn.setAttribute("aria-pressed", String(isActive));

      const meta = document.createElement("span");
      meta.className = "route-library-meta";
      const count = entry.ids.length;
      meta.textContent = `${count} ${count === 1 ? "stop" : "stops"}${isActive ? " · Active" : ""}`;

      const actions = document.createElement("div");
      actions.className = "route-library-actions";
      const renameBtn = routeAction("Rename", () => {
        renamingRouteId = entry.id;
        renderRouteLibrary();
        const target = [...routeLibraryList.children].find(el => el.dataset.routeId === entry.id);
        const input = target?.querySelector(".route-rename-input");
        if (input) {
          input.focus();
          input.select();
        }
      });
      renameBtn.classList.add("route-rename-btn");
      renameBtn.setAttribute("aria-label", `Rename ${entry.name}`);

      const duplicateBtn = routeAction("Duplicate", () => duplicateSavedRoute(entry), atLimit);
      duplicateBtn.setAttribute("aria-label", `Duplicate ${entry.name}`);

      const deleteBtn = routeAction("Delete", () => deleteSavedRoute(entry));
      deleteBtn.setAttribute("aria-label", `Delete ${entry.name}`);

      actions.append(renameBtn, duplicateBtn, deleteBtn);
      row.append(openBtn, meta, actions);
      return row;
    });
    routeLibraryList.replaceChildren(...rows);
  }

  function traceRouteLeg(from, to) {
    const crossesX = Math.abs(Math.floor(to.x / ROUTE_GRID) - Math.floor(from.x / ROUTE_GRID));
    const crossesZ = Math.abs(Math.floor(to.z / ROUTE_GRID) - Math.floor(from.z / ROUTE_GRID));
    if (crossesX + crossesZ > ROUTE_GRID_LIMIT) return [{start: 0, end: 1, cell: null}];
    const cuts = [0, 1];
    for (const axis of ["x", "z"]) {
      const a = from[axis];
      const b = to[axis];
      const min = Math.min(a, b);
      const max = Math.max(a, b);
      for (let crossing = (Math.floor(min / ROUTE_GRID) + 1) * ROUTE_GRID; crossing < max; crossing += ROUTE_GRID) {
        cuts.push((crossing - a) / (b - a));
      }
    }
    cuts.sort((a, b) => a - b);
    const spans = [];
    for (let i = 1; i < cuts.length; i++) {
      const start = cuts[i - 1];
      const end = cuts[i];
      if (end - start < 1e-12) continue;
      const t = (start + end) / 2;
      spans.push({start, end, cell: {
        x: Math.floor((from.x + (to.x - from.x) * t) / ROUTE_GRID),
        z: Math.floor((from.z + (to.z - from.z) * t) / ROUTE_GRID),
      }});
    }
    return spans;
  }

  function routeMask(image, chunksPerTile) {
    const cached = routeMaskCache.get(image);
    if (cached?.size === chunksPerTile) return cached.data;
    let data = null;
    try {
      routeMaskCanvas ||= document.createElement("canvas");
      if (routeMaskCanvas.width !== chunksPerTile || routeMaskCanvas.height !== chunksPerTile) {
        routeMaskCanvas.width = routeMaskCanvas.height = chunksPerTile;
      }
      const mask = routeMaskCanvas.getContext("2d", {willReadFrequently: true});
      mask.imageSmoothingEnabled = false;
      mask.clearRect(0, 0, chunksPerTile, chunksPerTile);
      mask.drawImage(image, 0, 0, chunksPerTile, chunksPerTile);
      data = mask.getImageData(0, 0, chunksPerTile, chunksPerTile).data;
    } catch {
      // Unknown coverage stays dashed if a tile cannot be sampled.
    }
    routeMaskCache.set(image, {size: chunksPerTile, data});
    return data;
  }

  function routeCellCharted(dim, cell, checkedTiles) {
    const size = state.tileSize / ROUTE_GRID;
    if (!cell || !Number.isInteger(size) || size < 1 || size > 128) return false;
    const rx = Math.floor(cell.x / size);
    const rz = Math.floor(cell.z / size);
    const region = `${rx},${rz}`;
    if (!checkedTiles.has(region)) {
      const rev = state.data?.tiles?.[dim]?.[region];
      const cache = state.demoMode ? state.demoTileCache : state.tileCache;
      const layers = state.showElevation ? ["|elev|", "|"] : ["|", "|elev|"];
      const entry = rev === undefined ? null : layers.map(layer => cache.get(dim + layer + region))
        .find(tile => tile?.img && (state.demoMode || tile.revision === rev));
      checkedTiles.set(region, entry ? routeMask(entry.img, size) : null);
    }
    const mask = checkedTiles.get(region);
    const x = cell.x - rx * size;
    const z = cell.z - rz * size;
    return Boolean(mask?.[(z * size + x) * 4 + 3]);
  }

  function drawRoute(width, height) {
    if (!routeVisible.checked || !routeStops.length) return;
    const dim = state.activeDimension;
    const checkedTiles = new Map();
    const charted = new Path2D();
    const uncharted = new Path2D();
    for (const leg of routeLegs) {
      if (leg.kind !== "walk" || leg.from.dimension !== dim) continue;
      const a = worldToScreen(leg.from.x, leg.from.z);
      const b = worldToScreen(leg.to.x, leg.to.z);
      if (Math.max(a.x, b.x) < 0 || Math.min(a.x, b.x) > width
        || Math.max(a.y, b.y) < 0 || Math.min(a.y, b.y) > height) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      let currentPath = null;
      for (const span of leg.spans) {
        const path = routeCellCharted(dim, span.cell, checkedTiles) ? charted : uncharted;
        if (path !== currentPath) path.moveTo(a.x + span.start * dx, a.y + span.start * dy);
        path.lineTo(a.x + span.end * dx, a.y + span.end * dy);
        currentPath = path;
      }
    }
    ctx.save();
    ctx.lineCap = "round";
    for (const [path, color, dash] of [[charted, "#67e8f9", []], [uncharted, "#fbbf24", [8, 6]]]) {
      ctx.setLineDash(dash);
      ctx.lineWidth = 6;
      ctx.strokeStyle = "#0b1322";
      ctx.stroke(path);
      ctx.lineWidth = 3;
      ctx.strokeStyle = color;
      ctx.stroke(path);
    }
    ctx.setLineDash([]);
    ctx.font = "bold 10px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    routeStops.forEach((pin, index) => {
      if (pin?.dimension !== dim) return;
      const pos = worldToScreen(pin.x, pin.z);
      if (pos.x < -24 || pos.x > width + 24 || pos.y < -24 || pos.y > height + 24) return;
      ctx.beginPath();
      ctx.arc(pos.x + 13, pos.y + 12, 9, 0, Math.PI * 2);
      ctx.fillStyle = "#0b1322";
      ctx.fill();
      ctx.strokeStyle = "#67e8f9";
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = "#e3fcff";
      ctx.fillText(String(index + 1), pos.x + 13, pos.y + 12);
    });
    ctx.restore();
  }

  function routeAction(label, action, disabled = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "action-btn";
    button.textContent = label;
    button.disabled = disabled;
    button.addEventListener("click", action);
    return button;
  }

  function moveRouteStop(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= routeIds.length) return;
    openCrossingLeg = null;
    [routeIds[index], routeIds[target]] = [routeIds[target], routeIds[index]];
    saveRouteDraft();
    syncRoute();
    const row = routeStopList.children[target];
    const sameAction = row?.querySelector(delta < 0 ? ".route-up" : ".route-down");
    (sameAction && !sameAction.disabled ? sameAction : row?.querySelector(".route-stop-name"))?.focus();
  }

  function syncRoute() {
    const pins = new Map(state.pins.map(pin => [pin.id, pin]));
    const stops = routeIds.map(id => pins.get(id) || null);
    if (openCrossingLeg) {
      const idx = openCrossingLeg.index;
      const from = idx > 0 ? stops[idx - 1] : null;
      const to = idx < stops.length ? stops[idx] : null;
      const matchesIds = idx > 0 && idx < routeIds.length
        && routeIds[idx - 1] === openCrossingLeg.fromId
        && routeIds[idx] === openCrossingLeg.toId;
      const isValidCrossing = matchesIds && from && to
        && !matchingPortalPair(routeIds[idx - 1], routeIds[idx])
        && ((from.dimension === "minecraft:overworld" && to.dimension === "minecraft:the_nether")
          || (from.dimension === "minecraft:the_nether" && to.dimension === "minecraft:overworld"));
      if (!isValidCrossing) {
        openCrossingLeg = null;
      }
    }
    let crossingKey = null;
    if (openCrossingLeg) {
      const from = stops[openCrossingLeg.index - 1];
      const to = stops[openCrossingLeg.index];
      const validPairs = (Array.isArray(state.portalPairs) ? state.portalPairs : [])
        .map(validPortalPair)
        .filter(Boolean);
      const coverageSnap = getPortalCrossingCandidates(from, to)
        .map(c => [c.pairId, c.leg1Coverage, c.leg2Coverage]);
      crossingKey = [
        openCrossingLeg.index,
        openCrossingLeg.fromId,
        openCrossingLeg.toId,
        state.showElevation,
        validPairs.map(({ pair, ow, nether }) => [
          pair.id,
          ow.id, ow.name, ow.x, ow.z, ow.dimension,
          nether.id, nether.name, nether.x, nether.z, nether.dimension,
        ]),
        coverageSnap,
      ];
    }
    const key = JSON.stringify([stops.map((pin, index) => pin
      ? [pin.id, pin.name, pin.dimension, pin.category, pin.radius, pin.x, pin.z] : [routeIds[index]]),
    routeIds.map(id => portalRecord(id)),
    crossingKey]);
    if (key !== routeGeometryKey) {
      routeGeometryKey = key;
      routeStops = stops;
      routeLegs = stops.slice(1).map((to, i) => {
        const from = stops[i];
        if (matchingPortalPair(routeIds[i], routeIds[i + 1])) {
          return {kind: from && to && confirmedPortal(from)?.id === to.id ? "portal" : "broken"};
        }
        if (!from || !to || from.dimension !== to.dimension) return {kind: "open"};
        return {kind: "walk", from, to, distance: Math.hypot(to.x - from.x, to.z - from.z), spans: traceRouteLeg(from, to)};
      });
      const focus = routeStopList.contains(document.activeElement) ? document.activeElement.dataset.routeFocus : null;
      routeStopList.replaceChildren(...stops.map((pin, i) => renderRouteStop(pin, i)));
      if (focus) [...routeStopList.querySelectorAll("[data-route-focus]")]
        .find(button => button.dataset.routeFocus === focus && !button.disabled)?.focus({preventScroll: true});
      const total = routeLegs.reduce((sum, leg) => sum + (leg?.distance || 0), 0);
      const gaps = routeLegs.filter(leg => leg.kind === "open" || leg.kind === "broken").length;
      const portals = routeLegs.filter(leg => leg.kind === "portal").length;
      const missingCount = stops.filter(stop => !stop).length;
      if (routeMissingWarning) {
        if (missingCount > 0) {
          routeMissingWarning.textContent = `${missingCount} ${missingCount === 1 ? "stop" : "stops"} in this route ${missingCount === 1 ? "was" : "were"} deleted. Remove or replace missing stops; remaining legs stay usable.`;
          routeMissingWarning.classList.remove("hidden");
        } else {
          routeMissingWarning.textContent = "";
          routeMissingWarning.classList.add("hidden");
        }
      }
      document.getElementById("routeTotal").textContent = `${Math.round(total).toLocaleString()} blocks${portals ? ` · ${portals} portal ${portals === 1 ? "hop" : "hops"}` : ""}${gaps ? ` · ${gaps} open ${gaps === 1 ? "leg" : "legs"}` : ""}`;
      routeClear.disabled = !routeIds.length;
    }
    if (!routePanel.classList.contains("hidden")) renderRouteChoices();
  }

  function renderRouteStop(pin, index) {
    const row = document.createElement("li");
    const name = routeAction(pin?.name || "Missing waypoint", () => {
      if (!pin) return;
      if (!inCollectionView(pin)) showAllCollections();
      focusPin(pin.id, true);
      setRouteOpen(false);
      if (!pinCardEl.classList.contains("hidden")) pinCardCloseBtn.focus({preventScroll: true});
    }, !pin);
    name.classList.add("route-stop-name");
    name.dataset.routeFocus = index + ":jump";
    const meta = document.createElement("span");
    meta.className = "route-stop-meta";
    const fromPin = index ? routeStops[index - 1] : null;
    const leg = routeLegs[index - 1];
    let detail = index ? "Leg unavailable" : "Start";
    if (leg?.kind === "walk") detail = `${Math.round(leg.distance).toLocaleString()} blocks from previous stop`;
    else if (leg?.kind === "portal") detail = "Confirmed portal hop";
    else if (leg?.kind === "broken") detail = "Broken portal pair";
    else if (index && pin && fromPin) detail = "Portal connection needed";
    meta.textContent = pin ? `${getDimMeta(pin.dimension).label} · ${detail}`
      : (leg?.kind === "broken" ? "Broken portal pair · " : "") + "This place is no longer available.";
    const actions = document.createElement("div");
    actions.className = "route-stop-actions";
    const canSuggestCrossing = isOpenOverworldNetherLeg(leg, fromPin, pin);
    const isCrossingOpen = Boolean(
      canSuggestCrossing
      && openCrossingLeg
      && openCrossingLeg.index === index
      && openCrossingLeg.fromId === fromPin.id
      && openCrossingLeg.toId === pin.id
    );
    if (canSuggestCrossing) {
      const suggestBtn = routeAction(
        isCrossingOpen ? "Hide portal suggestions" : "Suggest portal crossing",
        () => {
          if (isCrossingOpen) {
            openCrossingLeg = null;
          } else {
            openCrossingLeg = { index, fromId: fromPin.id, toId: pin.id };
          }
          syncRoute();
          if (!isCrossingOpen) {
            const panel = routeStopList.children[index]?.querySelector(".route-crossing-chooser");
            (panel?.querySelector(".route-crossing-choose:not(:disabled)") || panel?.querySelector(".action-btn"))?.focus({ preventScroll: true });
          } else {
            routeStopList.children[index]?.querySelector(".route-crossing-toggle")?.focus({ preventScroll: true });
          }
        }
      );
      suggestBtn.classList.add("route-crossing-toggle");
      suggestBtn.dataset.crossingLeg = String(index);
      suggestBtn.dataset.routeFocus = index + ":crossing";
      suggestBtn.setAttribute("aria-expanded", String(isCrossingOpen));
      actions.appendChild(suggestBtn);
    }
    const up = routeAction("Move up", () => moveRouteStop(index, -1), index === 0);
    const down = routeAction("Move down", () => moveRouteStop(index, 1), index === routeIds.length - 1);
    const remove = routeAction("Remove", () => {
      openCrossingLeg = null;
      routeIds.splice(index, 1);
      saveRouteDraft();
      syncRoute();
      (routeStopList.children[index]?.querySelector(".route-stop-name:not(:disabled)") || routeSearch).focus();
    });
    up.classList.add("route-up");
    down.classList.add("route-down");
    for (const [button, action] of [[up, "up"], [down, "down"], [remove, "remove"]]) {
      button.dataset.routeFocus = index + ":" + action;
      button.setAttribute("aria-label", `${button.textContent} stop ${index + 1}`);
    }
    actions.append(up, down, remove);
    row.append(name, meta, actions);
    if (isCrossingOpen) {
      row.appendChild(renderCrossingChooser(index, fromPin, pin));
    }
    return row;
  }

  function renderRouteChoices() {
    const query = normalizeAtlasQuery(routeSearch.value);
    const matches = query ? getAtlasResults(query) : [];
    const shown = matches.slice(0, 16);
    const limited = routeIds.length >= ROUTE_STOP_LIMIT;
    const signature = JSON.stringify([query, matches.length, limited, shown.map(({pin}) => [pin.id, pin.name, pin.dimension, pin.x, pin.z])]);
    if (signature === routeChoicesKey) return;
    routeChoicesKey = signature;
    routeChoices.replaceChildren(...shown.map(({pin, dimension}) => routeAction(
      `Add ${pin.name} · ${dimension} · ${pin.x}, ${pin.z}`,
      () => {
        if (routeIds.length >= ROUTE_STOP_LIMIT) return;
        routeIds.push(pin.id);
        saveRouteDraft();
        routeSearch.value = "";
        syncRoute();
        routeStatus.textContent = `Added ${pin.name} as stop ${routeIds.length}.`;
        routeSearch.focus();
      }, limited)));
    routeStatus.textContent = limited ? "Route limit reached. Remove a stop to add another."
      : !query ? "Search by name, category, or dimension."
        : matches.length ? `Showing ${shown.length} of ${matches.length} matches.` : "No matching places.";
  }

  function setRouteOpen(open, focusButton = true) {
    if (open && state.community.open) setCommunityOpen(false, false);
    if (open && coverageOpen()) setCoverageOpen(false, false);
    routePanel.classList.toggle("hidden", !open);
    routeBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      syncRoute();
      if (focusButton) routeSearch.focus();
    } else if (focusButton) routeBtn.focus({preventScroll: true});
  }
  loadRouteDraft();
  routeBtn.addEventListener("click", () => setRouteOpen(routePanel.classList.contains("hidden")));
  document.getElementById("routeSidebarBtn").addEventListener("click", () => {
    if (window.innerWidth <= 960) setSidebarOpen(false);
    setRouteOpen(true);
  });
  document.getElementById("routeClose").addEventListener("click", () => setRouteOpen(false));
  const demoTourBar = document.getElementById("demoTourBar");
  const demoTourStartWrap = document.getElementById("demoTourStartWrap");
  const demoTourActiveWrap = document.getElementById("demoTourActiveWrap");
  const demoTourStepLabel = document.getElementById("demoTourStepLabel");
  const demoTourPrevBtn = document.getElementById("demoTourPrevBtn");
  const demoTourNextBtn = document.getElementById("demoTourNextBtn");
  let demoTourStep = -1;
  let pendingDemoTour = state.demoMode && new URLSearchParams(window.location.search).get("tour") === "1";

  function syncDemoTourBar() {
    demoTourBar.classList.toggle("hidden", !state.demoMode);
    const active = state.demoMode && demoTourStep >= 0;
    demoTourStartWrap.classList.toggle("hidden", active);
    demoTourActiveWrap.classList.toggle("hidden", !active);
    if (!active) return;
    const stop = state.pins.find(pin => pin.id === DEMO_TOUR_STOPS[demoTourStep]);
    demoTourStepLabel.textContent = `Stop ${demoTourStep + 1} of ${DEMO_TOUR_STOPS.length} · ${stop ? stop.name : "Landmark"}`;
    demoTourPrevBtn.disabled = demoTourStep === 0;
    demoTourNextBtn.disabled = demoTourStep >= DEMO_TOUR_STOPS.length - 1;
  }

  function startDemoPortalTour() {
    if (!state.demoMode) return;
    if (!collections.length) collections = demoCollections;
    selectedCollections = new Set(["demo-portal-tour"]);
    syncCollectionFilter();
    sharedRoute = true;
    openCrossingLeg = null;
    routeIds = [...DEMO_TOUR_STOPS];
    routeVisible.checked = true;
    sharedRouteControls.classList.add("hidden");
    demoTourStep = 0;
    renderRouteLibrary();
    syncRoute();
    setRouteOpen(true, false);
    focusPin(DEMO_TOUR_STOPS[0], true);
    syncDemoTourBar();
  }

  function stepDemoPortalTour(delta) {
    if (demoTourStep < 0) return;
    demoTourStep = Math.max(0, Math.min(DEMO_TOUR_STOPS.length - 1, demoTourStep + delta));
    focusPin(DEMO_TOUR_STOPS[demoTourStep], true);
    syncDemoTourBar();
  }

  function exitDemoPortalTour() {
    if (demoTourStep < 0) {
      syncDemoTourBar();
      return;
    }
    demoTourStep = -1;
    loadRouteDraft();
    syncRoute();
    if (selectedCollections.size === 1 && selectedCollections.has("demo-portal-tour")) {
      showAllCollections("Showing all places.");
    }
    syncDemoTourBar();
  }

  document.getElementById("demoTourStartBtn").addEventListener("click", startDemoPortalTour);
  demoTourPrevBtn.addEventListener("click", () => stepDemoPortalTour(-1));
  demoTourNextBtn.addEventListener("click", () => stepDemoPortalTour(1));
  document.getElementById("demoTourExitBtn").addEventListener("click", exitDemoPortalTour);

  document.getElementById("returnToRouteDraft").addEventListener("click", () => {
    clearSharedRoute();
    routeSearch.focus();
  });
  saveSharedRouteCopyBtn?.addEventListener("click", () => {
    const saved = saveCurrentRouteAs(makeUniqueRouteName("Shared route"), {
      defaultBase: "Shared route",
      message: name => `Saved a copy as "${name}" in this browser.`,
    });
    if (saved) routeSaveName?.focus({ preventScroll: true });
  });
  routeSaveForm?.addEventListener("submit", event => {
    event.preventDefault();
    const saved = saveCurrentRouteAs(routeSaveName?.value || "");
    if (saved && routeSaveName) {
      routeSaveName.value = "";
      routeSaveName.focus({ preventScroll: true });
    }
  });
  routeNewDraftBtn?.addEventListener("click", () => {
    if (demoTourStep >= 0) {
      demoTourStep = -1;
      syncDemoTourBar();
    }
    stripSharedRouteParams();
    activeSavedRouteId = null;
    sharedRoute = false;
    renamingRouteId = null;
    openCrossingLeg = null;
    sharedRouteControls.classList.add("hidden");
    routeIds = [];
    routeGeometryKey = routeChoicesKey = "";
    saveRouteLibrary();
    saveRouteDraft();
    syncRoute();
    renderRouteLibrary();
    setRouteLibraryStatus("Started a new route draft.");
    routeSearch.focus();
  });
  routeSearch.addEventListener("input", renderRouteChoices);
  routeSearch.addEventListener("keydown", event => {
    if (event.isComposing) return;
    const first = routeChoices.querySelector("button:not(:disabled)");
    if (!first) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      first.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      first.click();
    }
  });
  routeVisible.addEventListener("change", saveRouteDraft);
  routeClear.addEventListener("click", () => {
    if (demoTourStep >= 0) {
      demoTourStep = -1;
      syncDemoTourBar();
    }
    if (!sharedRoute && activeSavedRouteId !== null) {
      activeSavedRouteId = null;
      saveRouteLibrary();
    }
    routeIds = [];
    openCrossingLeg = null;
    saveRouteDraft();
    syncRoute();
    renderRouteLibrary();
    routeStatus.textContent = "Route cleared.";
    routeSearch.focus();
  });


  // Exploration coverage uses tile index entries and queued jobs without requesting terrain images.
  const COVERAGE_MAX_WINDOW_SPAN = 16;
  const COVERAGE_TILE_PIXELS = 32;

  function coverageOpen() {
    return !coveragePanel.classList.contains("hidden");
  }

  function getCoverageAreaPin() {
    return state.pins.find(pin => pin.id === coverageAreaSelect.value && pin.radius > 0);
  }

  function renderCoverageAreaOptions() {
    const areas = state.pins.filter(pin => pin.radius > 0);
    areas.sort((a, b) => a.name.localeCompare(b.name));
    const signature = JSON.stringify(areas.map(pin => [pin.id, pin.name, pin.dimension, pin.x, pin.z]));
    if (signature === state.coverage.areaSignature) return;
    state.coverage.areaSignature = signature;
    const selected = coverageAreaSelect.value;
    coverageAreaSelect.replaceChildren(new Option("Visible map window", ""));
    for (const pin of areas) {
      const label = pin.name + " · " + getDimMeta(pin.dimension).label + " · " + pin.x + ", " + pin.z;
      coverageAreaSelect.add(new Option(label, pin.id));
    }
    coverageAreaSelect.value = areas.some(pin => pin.id === selected) ? selected : "";
  }

  function resetCoverageData() {
    const coverage = state.coverage;
    clearTimeout(coverage.timer);
    coverage.request?.abort();
    coverage.request = null;
    coverage.key = "";
    coverage.overlay = null;
  }

  function coverageBounds(area, tileSize) {
    const topLeft = area
      ? { x: area.x - area.radius, z: area.z - area.radius }
      : screenToWorld(0, 0);
    const bottomRight = area
      ? { x: area.x + area.radius, z: area.z + area.radius }
      : screenToWorld(state.viewW, state.viewH);
    const minTile = Math.floor(-2147483648 / tileSize);
    const maxTile = Math.floor(2147483647 / tileSize);
    const tileAt = block => Math.max(minTile, Math.min(maxTile, Math.floor(block / tileSize)));
    let minRx = tileAt(topLeft.x);
    let maxRx = tileAt(bottomRight.x);
    let minRz = tileAt(topLeft.z);
    let maxRz = tileAt(bottomRight.z);
    const clipped = maxRx - minRx >= COVERAGE_MAX_WINDOW_SPAN || maxRz - minRz >= COVERAGE_MAX_WINDOW_SPAN;
    if (maxRx - minRx >= COVERAGE_MAX_WINDOW_SPAN) {
      minRx = Math.floor((minRx + maxRx - COVERAGE_MAX_WINDOW_SPAN + 1) / 2);
      maxRx = minRx + COVERAGE_MAX_WINDOW_SPAN - 1;
    }
    if (maxRz - minRz >= COVERAGE_MAX_WINDOW_SPAN) {
      minRz = Math.floor((minRz + maxRz - COVERAGE_MAX_WINDOW_SPAN + 1) / 2);
      maxRz = minRz + COVERAGE_MAX_WINDOW_SPAN - 1;
    }
    return { minRx, maxRx, minRz, maxRz, clipped };
  }

  function tileIntersectsArea(rx, rz, tileSize, area) {
    const x = rx * tileSize;
    const z = rz * tileSize;
    const dx = Math.max(x - area.x, area.x - (x + tileSize), 0);
    const dz = Math.max(z - area.z, area.z - (z + tileSize), 0);
    return dx * dx + dz * dz < area.radius * area.radius;
  }

  function updateCoverageWindow() {
    if (!coverageOpen() || !state.data) return;
    const tileSize = state.tileSize || 512;
    const dim = state.activeDimension;
    const area = getCoverageAreaPin();
    const bounds = coverageBounds(area, tileSize);
    const { minRx, maxRx, minRz, maxRz } = bounds;
    const key = [state.demoMode, dim, area?.id, area?.name, area?.x, area?.z, area?.radius,
      minRx, maxRx, minRz, maxRz, bounds.clipped].join("|");
    if (state.coverage.key === key) return;

    resetCoverageData();
    state.coverage.key = key;
    coverageSummaryEl.textContent = "Reading existing map coverage…";
    coverageDetailEl.textContent = "";
    state.coverage.timer = setTimeout(() => fetchCoverage(dim, tileSize, area, bounds), 150);
  }

  async function fetchCoverage(dim, tileSize, area, bounds) {
    const request = new AbortController();
    state.coverage.request = request;
    const { minRx, maxRx, minRz, maxRz } = bounds;
    try {
      let payload;
      if (state.demoMode) {
        const index = state.data.tiles?.[dim];
        const rendered = [];
        for (let rz = minRz; rz <= maxRz; rz++) {
          for (let rx = minRx; rx <= maxRx; rx++) {
            const key = rx + "," + rz;
            if (index?.[key] !== undefined) rendered.push(key);
          }
        }
        payload = { rendered, queued: [], hasRenderedTiles: Boolean(index && Object.keys(index).length) };
      } else {
        const params = new URLSearchParams({ dim, minRx, maxRx, minRz, maxRz });
        const response = await fetch("/api/coverage?" + params, { cache: "no-store", signal: request.signal });
        if (response.status === 404) throw new Error("Terrain rendering is disabled.");
        if (!response.ok) throw new Error("Could not load coverage (HTTP " + response.status + ").");
        payload = await response.json();
      }
      if (!request.signal.aborted) applyCoveragePayload(payload, dim, tileSize, area, bounds);
    } catch (error) {
      if (!request.signal.aborted) {
        coverageSummaryEl.textContent = error instanceof TypeError
          ? "Could not reach the coverage endpoint." : error.message;
      }
    }
  }

  function applyCoveragePayload(payload, dim, tileSize, area, bounds) {
    const { minRx, maxRx, minRz, maxRz, clipped } = bounds;
    const pixels = COVERAGE_TILE_PIXELS;
    const overlay = document.createElement("canvas");
    overlay.width = (maxRx - minRx + 1) * pixels;
    overlay.height = (maxRz - minRz + 1) * pixels;
    const overlayCtx = overlay.getContext("2d");
    const rendered = new Set(payload.rendered);
    const queued = new Set(payload.queued);
    let total = 0;
    let renderedCount = 0;
    let queuedCount = 0;
    let gapCount = 0;
    for (let rz = minRz; rz <= maxRz; rz++) {
      for (let rx = minRx; rx <= maxRx; rx++) {
        if (area && !tileIntersectsArea(rx, rz, tileSize, area)) continue;
        const key = rx + "," + rz;
        const x = (rx - minRx) * pixels;
        const y = (rz - minRz) * pixels;
        const hasTile = rendered.has(key);
        const hasQueue = queued.has(key);
        total++;
        if (hasTile) renderedCount++;
        if (hasQueue) queuedCount++;
        if (!hasTile && !hasQueue) gapCount++;
        overlayCtx.fillStyle = hasTile ? "#22c55e65" : hasQueue ? "#fbbf2475" : "#fb718535";
        overlayCtx.fillRect(x, y, pixels, pixels);
        overlayCtx.strokeStyle = hasQueue ? "#fde047e0" : hasTile ? "#4ade8090" : "#fb718570";
        overlayCtx.strokeRect(x + 0.5, y + 0.5, pixels - 1, pixels - 1);
      }
    }
    state.coverage.overlay = { canvas: overlay, tileSize, bounds, area };
    const label = getDimMeta(dim).label + (area ? " · " + area.name : "");
    const queueCount = payload.queueTruncated ? "at least " + queuedCount : queuedCount;
    coverageSummaryEl.textContent = label + " · " + renderedCount + " of " + total + " tiles rendered"
      + (state.demoMode ? "" : " · " + queueCount + " with known queued chunks")
      + " · " + gapCount + " with no map data or known queue.";
    const notes = [];
    if (!payload.hasRenderedTiles) notes.push("No rendered tiles in this dimension.");
    if (clipped) notes.push("Showing the centre 16 × 16 tiles. Zoom in for a closer view.");
    if (payload.queueTruncated) notes.push("Queue coverage is incomplete.");
    if (state.demoMode) notes.push("Queue positions are unavailable in Demo Preview.");
    coverageDetailEl.textContent = notes.join(" ");
  }

  function drawCoverageOverlay() {
    updateCoverageWindow();
    const overlay = state.coverage.overlay;
    if (!overlay) return;
    const { canvas, tileSize, bounds, area } = overlay;
    const origin = worldToScreen(bounds.minRx * tileSize, bounds.minRz * tileSize);
    const scale = tileSize * state.camera.zoom / COVERAGE_TILE_PIXELS;
    ctx.save();
    if (area) {
      const center = worldToScreen(area.x, area.z);
      ctx.beginPath();
      ctx.arc(center.x, center.y, area.radius * state.camera.zoom, 0, 2 * Math.PI);
      ctx.clip();
    }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, origin.x, origin.y, canvas.width * scale, canvas.height * scale);
    ctx.restore();
  }

  function setCoverageOpen(open, focusButton = true) {
    if (open) {
      if (state.community.open) setCommunityOpen(false, false);
      setRouteOpen(false, false);
      setLayersOpen(false);
      clearTimeout(state.inspectTimer);
      state.inspectSeq++;
      setCursorInspectDisplay(null, null);
      renderCoverageAreaOptions();
    }
    coveragePanel.classList.toggle("hidden", !open);
    coverageBtn.classList.toggle("active", open);
    coverageBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      updateCoverageWindow();
      if (focusButton) coverageAreaSelect.focus({ preventScroll: true });
    } else {
      resetCoverageData();
      if (focusButton) coverageBtn.focus({ preventScroll: true });
    }
  }

  coverageBtn.addEventListener("click", () => setCoverageOpen(!coverageOpen()));
  coverageCloseBtn.addEventListener("click", () => setCoverageOpen(false));
  let coverageLinkCopiedTimer = null;
  coverageRefreshBtn.addEventListener("click", () => {
    resetCoverageData();
    updateCoverageWindow();
  });
  coverageCopyLinkBtn.addEventListener("click", () => {
    const area = getCoverageAreaPin();
    const url = buildAtlasViewUrl({
      area,
      includeCoverage: true,
      ...(area ? {
        dim: area.dimension,
        x: area.x,
        z: area.z,
        zoom: clampZoom(Math.min(state.viewW, state.viewH) * 0.38 / area.radius),
      } : {}),
    });
    copyTextWithFeedback(url, "Copy coverage view link:", () => {
      coverageCopyLinkBtn.textContent = "Copied!";
      if (coverageLinkCopiedTimer) clearTimeout(coverageLinkCopiedTimer);
      coverageLinkCopiedTimer = setTimeout(() => {
        coverageCopyLinkBtn.textContent = "Copy link";
        coverageLinkCopiedTimer = null;
      }, 1400);
    });
  });
  coverageAreaSelect.addEventListener("change", () => {
    const area = getCoverageAreaPin();
    if (area) {
      setActiveDimension(area.dimension);
      state.following = false;
      state.camera.targetX = area.x;
      state.camera.targetZ = area.z;
      state.camera.targetZoom = clampZoom(Math.min(state.viewW, state.viewH) * 0.38 / area.radius);
    }
    updateCoverageWindow();
  });

  function renderPinsSidebar() {
    if (coverageOpen()) renderCoverageAreaOptions();
    renderAtlasSearch();
    renderCollectionPanel();
    syncRoute();
    const pins = state.pins || [];
    sidebarPinsCountEl.textContent = String(pins.length);

    const query = state.pinSearchQuery.trim().toLowerCase();
    const catFilter = state.pinCategoryFilter;
    const filtered = pins.filter((pin) => {
      if (!inCollectionView(pin)) return false;
      if (catFilter !== "all" && pin.category !== catFilter) return false;
      if (!query) return true;
      const catLabel = getPinCategory(pin.category).label.toLowerCase();
      return (
        (pin.name || "").toLowerCase().includes(query) ||
        (pin.note || "").toLowerCase().includes(query) ||
        (pin.createdBy || "").toLowerCase().includes(query) ||
        catLabel.includes(query)
      );
    });

    // Current dimension first, then alphabetically by name
    filtered.sort((a, b) => {
      const aActive = a.dimension === state.activeDimension ? 0 : 1;
      const bActive = b.dimension === state.activeDimension ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return (a.name || "").localeCompare(b.name || "");
    });

    const editable = canEditPins();
    const sig = pins.length === 0
      ? `empty|${editable}`
      : filtered.length === 0
        ? `nomatch|${query}|${catFilter}`
        : `${state.activeDimension}|${state.selectedPinId || ""}|` + filtered.map((pin) =>
            `${pin.id}|${pin.name}|${pin.category}|${pin.dimension}|${Math.round(pin.x)},${Math.round(pin.y)},${Math.round(pin.z)}|${pin.note || ""}|${pin.color || ""}|${pin.locked ? 1 : 0}`
          ).join(";");
    if (sig === state.renderCache.pins) return;
    state.renderCache.pins = sig;

    const prevScroll = pinListEl.scrollTop;
    if (pins.length === 0) {
      pinListEl.innerHTML = `
        <div class="empty-state">
          <p><strong>No waypoint pins yet.</strong></p>
          <p>${editable ? "Right-click anywhere on the map or click <strong>+ Add Pin</strong> to mark a base, portal, or farm." : "Pins added in-game with <code>/pin add</code> will appear here."}</p>
        </div>
      `;
      return;
    }

    if (filtered.length === 0) {
      pinListEl.innerHTML = `<div class="empty-state"><p>No pins match the current filter.</p></div>`;
      return;
    }

    pinListEl.innerHTML = "";
    for (const pin of filtered) {
      const cat = getPinCategory(pin.category);
      const color = pin.color || cat.color;
      const dimMeta = getDimMeta(pin.dimension);
      const row = document.createElement("button");
      row.type = "button";
      row.className = "player-row pin-row" + (pin.id === state.selectedPinId ? " selected" : "");
      const noteHtml = pin.note
        ? `<div class="pin-row-note">${escapeHtml(pin.note)}</div>`
        : "";
      const lockHtml = pin.locked
        ? `<span class="pin-lock-icon" title="Locked by admin">${LOCK_ICON_SVG}</span>`
        : "";
      row.innerHTML = `
        <span class="pin-row-icon" style="color:${escapeHtml(color)};background:${hexToRgba(color, 0.14)};border-color:${hexToRgba(color, 0.35)}">${getCategoryIconSvg(pin.category, 15)}</span>
        <div class="row-info">
          <div class="row-top">
            <span class="pin-row-name-wrap">
              <span class="row-name">${escapeHtml(pin.name)}</span>
              ${lockHtml}
            </span>
            <span class="row-dim-pill" style="color:${dimMeta.color}">${escapeHtml(dimMeta.short)}</span>
          </div>
          <div class="row-bottom">
            <span>${Math.round(pin.x)}, ${Math.round(pin.y)}, ${Math.round(pin.z)}</span>
            <span class="row-ping">${escapeHtml(cat.label)}</span>
          </div>
          ${noteHtml}
        </div>
      `;
      row.addEventListener("click", () => {
        focusPin(pin.id, true);
        closeSidebarOnMobile();
      });
      pinListEl.appendChild(row);
    }
    pinListEl.scrollTop = prevScroll;
  }

  // Sidebar Rendering
  function renderSidebar(snapshot) {
    const players = snapshot.players || [];
    sidebarCountEl.textContent = String(players.length);

    const query = state.searchQuery.trim().toLowerCase();
    const filtered = players.filter((p) => !query || p.name.toLowerCase().includes(query));

    // Sort active-dimension players first, then alphabetically
    filtered.sort((a, b) => {
      const aActive = a.dimension === state.activeDimension ? 0 : 1;
      const bActive = b.dimension === state.activeDimension ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return a.name.localeCompare(b.name);
    });

    const sig = players.length === 0
      ? `empty|${state.demoMode}`
      : filtered.length === 0
        ? `nomatch|${query}`
        : `${state.activeDimension}|${state.selectedUuid || ""}|` + filtered.map((p) => {
            const avatar = getAvatarEntry(p.uuid, p.name, p.avatarRev);
            const vb = formatVoiceBadge(p.voice);
            return `${p.uuid}|${p.name}|${p.dimension}|${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}|${p.ping ?? 0}|${avatar.src}|${vb ? vb.cls + ":" + vb.text : ""}`;
          }).join(";");
    if (sig === state.renderCache.sidebar) return;
    state.renderCache.sidebar = sig;

    const prevScroll = playerListEl.scrollTop;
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

    playerListEl.innerHTML = "";
    for (const p of filtered) {
      const meta = getDimMeta(p.dimension);
      const avatar = getAvatarEntry(p.uuid, p.name, p.avatarRev);
      const vb = formatVoiceBadge(p.voice);
      const row = document.createElement("button");
      row.type = "button";
      row.className = "player-row" + (p.uuid === state.selectedUuid ? " selected" : "");
      row.innerHTML = `
        <span class="player-avatar-wrap"><img class="row-avatar" src="${avatar.src}" alt=""></span>
        <div class="row-info">
          <div class="row-top">
            <span class="row-name">${escapeHtml(p.name)}</span>
            <span class="row-dim-pill" style="color:${meta.color}">${escapeHtml(meta.short)}</span>
          </div>
          <div class="row-bottom">
            <span>${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}</span>
            <span class="row-ping">${p.ping ?? 0}ms</span>
          </div>
          ${vb ? `<div class="row-voice-wrap"><span class="${vb.cls}">${escapeHtml(vb.text)}</span></div>` : ""}
        </div>
      `;
      const avEl = row.querySelector(".row-avatar");
      if (avEl) {
        avEl.onerror = () => {
          avEl.onerror = null;
          avEl.src = avatar.fallbackSrc;
        };
      }
      row.addEventListener("click", () => {
        focusPlayer(p.uuid, true);
        closeSidebarOnMobile();
      });
      playerListEl.appendChild(row);
    }
    playerListEl.scrollTop = prevScroll;
  }

  // Player & Pin Selection & Focus
  function focusPlayer(uuid, follow = true) {
    const tracked = state.trackedPlayers.get(uuid);
    if (!tracked) return;
    state.selectedPinId = null;
    state.selectedDeathId = null;
    resetDeleteConfirm();
    pinCardEl.classList.add("hidden");
    deathCardEl.classList.add("hidden");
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
    if (state.data) {
      renderSidebar(state.data);
      renderPinsSidebar();
    }
  }

  function focusPin(pinId, centerCamera = true) {
    const pin = state.pins.find((p) => p.id === pinId);
    if (!pin) return;
    state.selectedUuid = null;
    state.selectedDeathId = null;
    state.following = false;
    playerCardEl.classList.add("hidden");
    deathCardEl.classList.add("hidden");
    state.selectedPinId = pin.id;
    resetDeleteConfirm();
    pinCardErrorEl.classList.add("hidden");

    if (pin.dimension !== state.activeDimension) {
      setActiveDimension(pin.dimension);
    }
    if (centerCamera) {
      state.camera.targetX = pin.x;
      state.camera.targetZ = pin.z;
      if (state.camera.targetZoom < 0.8) {
        state.camera.targetZoom = 1.25;
      }
    }
    updateSelectedPinCard();
    if (state.data) {
      renderSidebar(state.data);
      renderPinsSidebar();
    }
  }

  function clearSelection() {
    state.selectedUuid = null;
    state.selectedPinId = null;
    state.selectedDeathId = null;
    state.following = false;
    resetDeleteConfirm();
    playerCardEl.classList.add("hidden");
    pinCardEl.classList.add("hidden");
    deathCardEl.classList.add("hidden");
    if (state.data) {
      renderSidebar(state.data);
      renderPinsSidebar();
    }
  }

  function getVisibleDimensionDeaths(dimId = state.activeDimension) {
    const now = Date.now();
    const out = [];
    for (const ev of state.activity || []) {
      if (
        ev &&
        ev.type === "death" &&
        ev.dimension === dimId &&
        typeof ev.x === "number" &&
        Number.isFinite(ev.x) &&
        typeof ev.z === "number" &&
        Number.isFinite(ev.z) &&
        typeof ev.timestamp === "number" &&
        now - ev.timestamp <= DEATH_MARKER_TTL_MS
      ) {
        out.push(ev);
        if (out.length >= 20) break;
      }
    }
    return out;
  }

  function focusDeath(deathId, centerCamera = true) {
    const now = Date.now();
    const death = (state.activity || []).find(
      (ev) =>
        ev &&
        ev.id === deathId &&
        ev.type === "death" &&
        typeof ev.x === "number" &&
        Number.isFinite(ev.x) &&
        typeof ev.z === "number" &&
        Number.isFinite(ev.z) &&
        typeof ev.timestamp === "number" &&
        now - ev.timestamp <= DEATH_MARKER_TTL_MS
    );
    if (!death) return;
    state.selectedUuid = null;
    state.selectedPinId = null;
    state.following = false;
    resetDeleteConfirm();
    playerCardEl.classList.add("hidden");
    pinCardEl.classList.add("hidden");
    state.selectedDeathId = death.id;
    if (death.dimension && death.dimension !== state.activeDimension) {
      setActiveDimension(death.dimension);
    }
    if (centerCamera) {
      state.camera.targetX = death.x;
      state.camera.targetZ = death.z;
      if (state.camera.targetZoom < 0.8) {
        state.camera.targetZoom = 1.25;
      }
    }
    updateSelectedDeathCard();
    if (state.data) {
      renderSidebar(state.data);
      renderPinsSidebar();
    }
  }

  function updateSelectedDeathCard() {
    if (!state.selectedDeathId) {
      deathCardEl.classList.add("hidden");
      return;
    }
    const now = Date.now();
    const death = (state.activity || []).find(
      (ev) =>
        ev &&
        ev.id === state.selectedDeathId &&
        ev.type === "death" &&
        typeof ev.timestamp === "number" &&
        now - ev.timestamp <= DEATH_MARKER_TTL_MS
    );
    if (!death) {
      state.selectedDeathId = null;
      deathCardEl.classList.add("hidden");
      return;
    }

    const dimMeta = getDimMeta(death.dimension || "minecraft:overworld");
    const playerName = death.player || "Player";
    const avatar = getAvatarEntry(death.uuid, playerName);

    deathCardEl.classList.remove("hidden");
    deathCardAvatarEl.onerror = () => {
      deathCardAvatarEl.onerror = null;
      deathCardAvatarEl.src = avatar.fallbackSrc;
    };
    deathCardAvatarEl.src = avatar.src;
    deathCardPlayerEl.textContent = playerName;
    deathCardDimensionEl.textContent = dimMeta.label;
    deathCardDimensionEl.style.color = dimMeta.color;

    deathCardXEl.textContent = String(Math.round(death.x ?? 0));
    deathCardYEl.textContent = String(Math.round(death.y ?? 64));
    deathCardZEl.textContent = String(Math.round(death.z ?? 0));

    if (death.message && death.message.trim()) {
      deathCardMessageEl.textContent = death.message;
      deathCardMessageEl.classList.remove("hidden");
    } else {
      deathCardMessageEl.classList.add("hidden");
    }

    deathCardTimeEl.textContent = formatRelativeTime(death.timestamp);
    const spawn = death.dimension === "minecraft:overworld" && state.data?.spawn ? state.data.spawn : { x: 0, z: 0 };
    const dist = Math.round(Math.hypot((death.x || 0) - spawn.x, (death.z || 0) - spawn.z));
    deathCardDistanceEl.textContent = `${dist.toLocaleString()} blocks`;
  }

  function resetDeleteConfirm() {
    if (state.deleteConfirmTimer) {
      clearTimeout(state.deleteConfirmTimer);
      state.deleteConfirmTimer = null;
    }
    state.deleteConfirmPinId = null;
    pinCardDeleteBtn.textContent = "Delete";
    pinCardDeleteBtn.classList.remove("confirming");
  }

  function updateSelectedPinCard() {
    if (!state.selectedPinId) {
      pinCardEl.classList.add("hidden");
      return;
    }
    const pin = state.pins.find((p) => p.id === state.selectedPinId);
    if (!pin) {
      state.selectedPinId = null;
      resetDeleteConfirm();
      pinCardEl.classList.add("hidden");
      return;
    }

    const cat = getPinCategory(pin.category);
    const color = pin.color || cat.color;
    const dimMeta = getDimMeta(pin.dimension);

    pinCardEl.classList.remove("hidden");
    pinCardIconEl.innerHTML = getCategoryIconSvg(pin.category, 19);
    pinCardIconEl.style.color = color;
    pinCardIconEl.style.background = hexToRgba(color, 0.16);
    pinCardIconEl.style.borderColor = hexToRgba(color, 0.42);

    pinCardNameEl.textContent = pin.name || "Waypoint";
    pinCardLockBadgeEl.classList.toggle("hidden", !pin.locked);

    pinCardCategoryEl.textContent = cat.label;
    pinCardCategoryEl.style.color = color;
    pinCardCategoryEl.style.background = hexToRgba(color, 0.14);
    pinCardCategoryEl.style.borderColor = hexToRgba(color, 0.35);

    pinCardDimensionEl.textContent = dimMeta.label;
    pinCardDimensionEl.style.color = dimMeta.color;

    pinCardXEl.textContent = String(Math.round(pin.x));
    pinCardYEl.textContent = String(Math.round(pin.y));
    pinCardZEl.textContent = String(Math.round(pin.z));

    // An estimate is displayed for a portal without a valid explicit partner.
    if (
      pin.category === "portal" && !(pin.radius > 0) &&
      (pin.dimension === "minecraft:overworld" || pin.dimension === "minecraft:the_nether")
    ) {
      const toNether = pin.dimension === "minecraft:overworld";
      const targetX = toNether ? Math.round(pin.x / 8) : Math.round(pin.x * 8);
      const targetZ = toNether ? Math.round(pin.z / 8) : Math.round(pin.z * 8);
      const paired = confirmedPortal(pin);
      const estimate = `Estimated ${toNether ? "Nether 1:8" : "Overworld 8:1"} → X ${targetX}, Z ${targetZ}`;
      pinCardPortalCoordsEl.textContent = paired
        ? `Confirmed · ${paired.name} · X ${paired.x}, Z ${paired.z}`
        : (portalRecord(pin.id) ? "Broken pair · " : "") + estimate;
      pinCardPortalJumpBtn.textContent = paired ? "Jump to paired portal" : "View estimated location";
      pinCardPortalBoxEl.classList.remove("hidden");
    } else {
      pinCardPortalBoxEl.classList.add("hidden");
    }

    if (pin.note && pin.note.trim()) {
      pinCardNoteEl.textContent = pin.note;
      pinCardNoteEl.classList.remove("hidden");
    } else {
      pinCardNoteEl.classList.add("hidden");
    }

    pinCardAuthorEl.textContent = pin.createdBy || "Unknown";

    const spawn = pin.dimension === "minecraft:overworld" && state.data?.spawn ? state.data.spawn : { x: 0, z: 0 };
    const dist = Math.round(Math.hypot(pin.x - spawn.x, pin.z - spawn.z));
    pinCardDistanceEl.textContent = `${dist.toLocaleString()} blocks`;

    // Edit & Delete permissions
    const editable = canEditPins();
    const disabled = Boolean(pin.locked) || !editable;
    const tooltip = pin.locked
      ? "Locked by admin"
      : !editable
        ? "Web pin editing is disabled"
        : "";
    pinCardEditBtn.disabled = disabled;
    pinCardEditBtn.title = tooltip || "Edit this pin";
    pinCardDeleteBtn.disabled = disabled;
    pinCardDeleteBtn.title = tooltip || "Delete this pin";
  }

  // Pin Modal & CRUD
  function renderModalCategories() {
    pinModalCategoriesEl.innerHTML = "";
    for (const cat of PIN_CATEGORIES) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = state.modal.category === cat.id;
      btn.className = "modal-cat-chip" + (isActive ? " active" : "");
      if (isActive) {
        btn.style.background = hexToRgba(cat.color, 0.18);
        btn.style.borderColor = hexToRgba(cat.color, 0.7);
        btn.style.color = "#ffffff";
      }
      btn.innerHTML = `<span style="color:${cat.color};display:inline-flex">${getCategoryIconSvg(cat.id, 13)}</span><span>${escapeHtml(cat.label)}</span>`;
      btn.addEventListener("click", () => {
        state.modal.category = cat.id;
        renderModalCategories();
      });
      pinModalCategoriesEl.appendChild(btn);
    }
  }

  function populateModalDimensions(selectedDim) {
    const dims = state.data
      ? getAvailableDimensions(state.data)
      : ["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"];
    if (selectedDim && !dims.includes(selectedDim)) {
      dims.push(selectedDim);
    }
    pinDimSelectEl.innerHTML = "";
    for (const dimId of dims) {
      const opt = document.createElement("option");
      opt.value = dimId;
      opt.textContent = getDimMeta(dimId).label;
      if (dimId === selectedDim) opt.selected = true;
      pinDimSelectEl.appendChild(opt);
    }
  }

  const workspaceEl = document.querySelector(".workspace");
  let modalPrevFocus = null;

  function openPinModal(options = {}) {
    if (!canEditPins()) return;
    modalPrevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const isEdit = options.mode === "edit" && options.pin;
    state.modal.open = true;
    state.modal.mode = isEdit ? "edit" : "add";
    state.modal.pinId = isEdit ? options.pin.id : null;
    state.modal.category = isEdit ? (options.pin.category || "other") : (options.category || "base");
    state.modal.submitting = false;

    pinModalTitleEl.textContent = isEdit ? "Edit Waypoint Pin" : "Add Waypoint Pin";
    pinModalSaveBtn.textContent = isEdit ? "Save Changes" : "Save Pin";
    pinModalSaveBtn.disabled = false;
    pinModalErrorEl.classList.add("hidden");

    if (isEdit) {
      const pin = options.pin;
      pinNameInputEl.value = pin.name || "";
      populateModalDimensions(pin.dimension || state.activeDimension);
      pinXInputEl.value = String(Math.round(pin.x));
      pinYInputEl.value = String(Math.round(pin.y));
      pinZInputEl.value = String(Math.round(pin.z));
      pinRadiusInputEl.value = String(Math.max(0, Math.round(pin.radius || 0)));
      pinNoteInputEl.value = pin.note || "";
      pinAuthorInputEl.value = pin.createdBy || loadSavedAuthor();
    } else {
      pinNameInputEl.value = "";
      populateModalDimensions(options.dimension || state.activeDimension);
      pinXInputEl.value = String(Math.round(options.x ?? state.camera.x ?? 0));
      pinYInputEl.value = String(Math.round(options.y ?? 64));
      pinZInputEl.value = String(Math.round(options.z ?? state.camera.z ?? 0));
      pinRadiusInputEl.value = String(Math.max(0, Math.round(options.radius || 0)));
      pinNoteInputEl.value = "";
      pinAuthorInputEl.value = loadSavedAuthor();
    }

    renderModalCategories();
    if (workspaceEl) workspaceEl.inert = true;
    pinModalBackdropEl.classList.remove("hidden");
    setTimeout(() => pinNameInputEl.focus(), 0);
  }

  function closePinModal() {
    state.modal.open = false;
    state.modal.submitting = false;
    pinModalBackdropEl.classList.add("hidden");
    pinModalErrorEl.classList.add("hidden");
    if (workspaceEl) workspaceEl.inert = false;
    if (modalPrevFocus && modalPrevFocus.isConnected) {
      modalPrevFocus.focus({ preventScroll: true });
    }
    modalPrevFocus = null;
  }

  function showModalError(msg) {
    pinModalErrorEl.textContent = msg;
    pinModalErrorEl.classList.remove("hidden");
  }

  async function savePinFromModal(e) {
    e.preventDefault();
    if (state.modal.submitting) return;

    const name = pinNameInputEl.value.trim();
    if (!name) {
      showModalError("Please enter a name for this pin.");
      pinNameInputEl.focus();
      return;
    }
    if (name.length > 48) {
      showModalError("Pin name must be 48 characters or fewer.");
      return;
    }

    const x = Number(pinXInputEl.value);
    const y = Number(pinYInputEl.value);
    const z = Number(pinZInputEl.value);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      showModalError("Please enter valid numeric X, Y, and Z coordinates.");
      return;
    }

    const note = pinNoteInputEl.value.trim().slice(0, 160);
    const rawRadius = Math.round(Number(pinRadiusInputEl.value) || 0);
    const radius = rawRadius <= 0 ? 0 : Math.max(16, Math.min(2048, rawRadius));
    const createdBy = pinAuthorInputEl.value.trim().slice(0, 32) || "Web User";
    saveAuthor(createdBy);

    const cat = getPinCategory(state.modal.category);
    const payload = {
      name,
      category: cat.id,
      dimension: pinDimSelectEl.value || state.activeDimension,
      x: Math.round(x),
      y: Math.round(y),
      z: Math.round(z),
      radius,
      note,
      color: cat.color,
      createdBy,
    };

    if (state.demoMode) {
      const now = Date.now();
      let saved;
      if (state.modal.mode === "edit" && state.modal.pinId) {
        const idx = demoPins.findIndex((p) => p.id === state.modal.pinId);
        if (idx === -1) {
          showModalError("Pin no longer exists.");
          return;
        }
        if (demoPins[idx].locked) {
          showModalError("This pin is locked by an admin.");
          return;
        }
        saved = { ...demoPins[idx], ...payload, updatedAt: now };
        demoPins[idx] = saved;
      } else {
        saved = {
          id: "demo-" + now.toString(36) + "-" + Math.random().toString(36).slice(2, 6),
          ...payload,
          createdAt: now,
          updatedAt: now,
          locked: false,
        };
        demoPins.push(saved);
      }
      state.pins = demoPins.map((p) => ({ ...p }));
      closePinModal();
      if (!inCollectionView(saved)) showAllCollections("Showing all places so your new pin is visible.");
      focusPin(saved.id, true);
      return;
    }

    // Live Mode REST call
    state.modal.submitting = true;
    pinModalSaveBtn.disabled = true;
    pinModalSaveBtn.textContent = "Saving…";
    pinModalErrorEl.classList.add("hidden");

    try {
      const isEdit = state.modal.mode === "edit" && state.modal.pinId;
      const url = isEdit ? `/api/pins?id=${encodeURIComponent(state.modal.pinId)}` : "/api/pins";
      const res = await fetch(url, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = body.error || (res.status === 403 ? "Locked by admin or editing disabled." : `Failed to save pin (HTTP ${res.status}).`);
        showModalError(errMsg);
        return;
      }
      if (body && body.id) {
        const idx = state.pins.findIndex((p) => p.id === body.id);
        if (idx >= 0) state.pins[idx] = body;
        else state.pins.push(body);
        closePinModal();
        if (!inCollectionView(body)) showAllCollections("Showing all places so your new pin is visible.");
        focusPin(body.id, true);
      } else {
        closePinModal();
      }
      pollStatus();
    } catch {
      showModalError("Network error while saving pin. Please try again.");
    } finally {
      state.modal.submitting = false;
      pinModalSaveBtn.disabled = false;
      pinModalSaveBtn.textContent = state.modal.mode === "edit" ? "Save Changes" : "Save Pin";
    }
  }

  async function deletePin(pinId) {
    const pin = state.pins.find((p) => p.id === pinId);
    if (!pin || pin.locked || !canEditPins()) return;

    pinCardErrorEl.classList.add("hidden");

    if (state.demoMode) {
      const idx = demoPins.findIndex((p) => p.id === pinId);
      if (idx >= 0) demoPins.splice(idx, 1);
      state.pins = demoPins.map((p) => ({ ...p }));
      clearSelection();
      return;
    }

    pinCardDeleteBtn.disabled = true;
    pinCardDeleteBtn.textContent = "Deleting…";
    try {
      const res = await fetch(`/api/pins?id=${encodeURIComponent(pinId)}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = body.error || (res.status === 403 ? "Locked by admin or editing disabled." : `Delete failed (HTTP ${res.status}).`);
        pinCardErrorEl.textContent = errMsg;
        pinCardErrorEl.classList.remove("hidden");
        resetDeleteConfirm();
        updateSelectedPinCard();
        return;
      }
      state.pins = state.pins.filter((p) => p.id !== pinId);
      clearSelection();
      pollStatus();
    } catch {
      pinCardErrorEl.textContent = "Network error while deleting pin.";
      pinCardErrorEl.classList.remove("hidden");
      resetDeleteConfirm();
      updateSelectedPinCard();
    }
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
    const avatar = getAvatarEntry(p.uuid, p.name, p.avatarRev);
    playerCardEl.classList.remove("hidden");
    cardAvatarEl.onerror = () => {
      cardAvatarEl.onerror = null;
      cardAvatarEl.src = avatar.fallbackSrc;
    };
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

    const vb = formatVoiceBadge(p.voice);
    if (vb) {
      cardVoiceBadgeEl.textContent = vb.text;
      cardVoiceBadgeEl.className = vb.cls;
      cardVoiceRowEl.classList.remove("hidden");
    } else {
      cardVoiceRowEl.classList.add("hidden");
    }

    cardFollowBtn.textContent = state.following ? "Following" : "Follow";
    cardFollowBtn.classList.toggle("primary", state.following);
  }

  // Coordinate Conversion
  function worldToScreen(wx, wz) {
    return {
      x: state.viewW / 2 + (wx - state.camera.x) * state.camera.zoom,
      y: state.viewH / 2 + (wz - state.camera.z) * state.camera.zoom,
    };
  }

  function screenToWorld(sx, sy) {
    return {
      x: state.camera.x + (sx - state.viewW / 2) / state.camera.zoom,
      z: state.camera.z + (sy - state.viewH / 2) / state.camera.zoom,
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
    const maxBarPx = state.viewW <= 640 ? 64 : 132;
    const minBarPx = state.viewW <= 640 ? 34 : 48;
    let chosen = niceSteps[0];
    for (const step of niceSteps) {
      const px = step * state.camera.zoom;
      if (px >= minBarPx && px <= maxBarPx) {
        chosen = step;
        break;
      }
      if (px < minBarPx) chosen = step;
    }
    const widthPx = Math.max(minBarPx, Math.min(maxBarPx, Math.round(chosen * state.camera.zoom)));
    const label = `${chosen.toLocaleString()} blocks`;
    if (widthPx !== state.lastScaleWidth) {
      state.lastScaleWidth = widthPx;
      scaleBarEl.style.width = `${widthPx}px`;
    }
    if (label !== state.lastScaleLabel) {
      state.lastScaleLabel = label;
      scaleLabelEl.textContent = label;
    }
  }

  function updatePortalHint() {
    const cx = Math.round(state.cursor.x);
    const cz = Math.round(state.cursor.z);
    if (state.activeDimension === "minecraft:overworld") {
      portalHintEl.textContent = `Est. Nether 1:8 → X ${Math.round(cx / 8)}, Z ${Math.round(cz / 8)}`;
    } else if (state.activeDimension === "minecraft:the_nether") {
      portalHintEl.textContent = `Est. Overworld 8:1 → X ${cx * 8}, Z ${cz * 8}`;
    } else {
      portalHintEl.textContent = "";
    }
  }

  // Canvas Rendering Loop
  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    state.viewW = Math.max(1, rect.width);
    state.viewH = Math.max(1, rect.height);
    const w = Math.max(1, Math.floor(state.viewW * dpr));
    const h = Math.max(1, Math.floor(state.viewH * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    updateNoticesOffset();
  }

  function lerpAngleDeg(a, b, t) {
    let diff = ((b - a + 540) % 360) - 180;
    return a + diff * t;
  }

  function getDraftingBedPattern(ink) {
    let pat = bedPatternCache.get(ink);
    if (pat) return pat;
    const tile = document.createElement("canvas");
    tile.width = 32;
    tile.height = 32;
    const tctx = tile.getContext("2d");
    tctx.strokeStyle = ink;
    tctx.lineWidth = 1;
    // Subtle 45-degree cartographic drafting hatch
    tctx.beginPath();
    tctx.moveTo(0, 32);
    tctx.lineTo(32, 0);
    tctx.moveTo(-16, 16);
    tctx.lineTo(16, -16);
    tctx.moveTo(16, 48);
    tctx.lineTo(48, 16);
    tctx.stroke();
    // Faint registration dot at tile intersections
    tctx.fillStyle = ink;
    tctx.fillRect(15, 15, 2, 2);
    pat = ctx.createPattern(tile, "repeat");
    if (pat) bedPatternCache.set(ink, pat);
    return pat;
  }

  const MIST_SIZE = 256;

  // Wrap each noise grid at its boundaries so cloud banks tile seamlessly.
  function getMistPattern(ink) {
    if (bedPatternCache.has(ink)) return bedPatternCache.get(ink);
    const size = MIST_SIZE;
    const tile = document.createElement("canvas");
    tile.width = tile.height = size;
    const paint = tile.getContext("2d");
    const density = new Float32Array(size * size);
    let seed = 181;
    const smooth = t => t * t * (3 - 2 * t);
    const mix = (a, b, t) => a + (b - a) * t;
    for (const [cells, weight] of [[6, 0.48], [12, 0.28], [24, 0.16], [48, 0.08]]) {
      const values = Float32Array.from({ length: cells * cells }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      });
      for (let y = 0; y < size; y++) {
        const v = y * cells / size;
        const row = Math.floor(v) * cells;
        const next = (row + cells) % values.length;
        const fy = smooth(v % 1);
        for (let x = 0; x < size; x++) {
          const u = x * cells / size;
          const left = Math.floor(u);
          const right = (left + 1) % cells;
          const fx = smooth(u % 1);
          const top = mix(values[row + left], values[row + right], fx);
          const bottom = mix(values[next + left], values[next + right], fx);
          density[y * size + x] += weight * mix(top, bottom, fy);
        }
      }
    }
    paint.fillStyle = ink;
    for (let i = 0; i < density.length; i++) {
      // Stepped opacity gives the clouds a blocky, terraced silhouette.
      paint.globalAlpha = Math.max(0, Math.floor((density[i] - 0.28) * 12)) * 0.035;
      paint.fillRect(i % size, Math.floor(i / size), 1, 1);
    }
    const pattern = ctx.createPattern(tile, "repeat");
    bedPatternCache.set(ink, pattern);
    return pattern;
  }

  function drawMist(width, height, ink) {
    const pattern = getMistPattern(ink);
    if (!pattern) return;
    const origin = worldToScreen(0, 0);
    // Crossfade adjacent world scales as we zoom to keep individual pixels legible.
    const level = Math.log2(state.camera.zoom);
    const blend = level - Math.floor(level);
    const pixel = 6 * 2 ** blend;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    for (const [scale, opacity] of [[pixel, 1 - blend], [pixel / 2, blend]]) {
      if (!opacity) continue;
      const period = scale * MIST_SIZE;
      pattern.setTransform(new DOMMatrix([scale, 0, 0, scale, origin.x % period, origin.y % period]));
      ctx.globalAlpha = opacity;
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.restore();
  }

  function drawDraftingBed(width, height, dimMeta) {
    ctx.fillStyle = dimMeta.bg;
    ctx.fillRect(0, 0, width, height);

    if (state.showMist) drawMist(width, height, dimMeta.mist);
    const pat = state.showMist ? null : getDraftingBedPattern(dimMeta.patternInk);
    if (pat) {
      // Lock pattern phase to world coordinates so it glides naturally on pan
      const origin = worldToScreen(0, 0);
      const ox = ((origin.x % 32) + 32) % 32;
      const oy = ((origin.y % 32) + 32) % 32;
      ctx.save();
      ctx.translate(ox - 32, oy - 32);
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, width + 64, height + 64);
      ctx.restore();
    }

    // Gentle cartographic vignette framing the drafting table
    const glow = ctx.createRadialGradient(
      width / 2,
      height / 2,
      Math.min(width, height) * 0.15,
      width / 2,
      height / 2,
      Math.max(width, height) * 0.72
    );
    glow.addColorStop(0, "rgba(255,255,255,0.015)");
    glow.addColorStop(1, "rgba(4,7,12,0.28)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
  }

  const SNOW_FLAKES_PER_TILE = 12;
  let snowTime = 0;

  function snowHash(tx, tz, i) {
    let h = Math.imul(tx | 0, 374761393) ^ Math.imul(tz | 0, 668265263) ^ Math.imul(i | 0, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function drawSnow(width, height, dt) {
    if (!(width > 0) || !(height > 0)) return;
    const zoom = state.camera.zoom;
    const reduced = prefersReducedMotion();
    if (!reduced) snowTime += dt;
    const elapsed = reduced ? 0 : snowTime;

    const tile = 256 * Math.pow(2, Math.max(0, Math.floor(Math.log2(1 / Math.max(zoom, 0.015)))));
    const topLeft = screenToWorld(0, 0);
    const bottomRight = screenToWorld(width, height);
    const minTx = Math.floor(topLeft.x / tile);
    const maxTx = Math.floor(bottomRight.x / tile);
    const minTz = Math.floor(topLeft.z / tile);
    const maxTz = Math.floor(bottomRight.z / tile);
    const zoomSoft = Math.max(0.6, Math.min(1.5, Math.pow(Math.max(zoom, 0.015), 0.22)));

    ctx.save();
    ctx.fillStyle = "#f8fbff";
    for (let tz = minTz; tz <= maxTz; tz++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        for (let i = 0; i < SNOW_FLAKES_PER_TILE; i++) {
          const r0 = snowHash(tx, tz, i * 8 + 1);
          const r1 = snowHash(tx, tz, i * 8 + 2);
          const r2 = snowHash(tx, tz, i * 8 + 3);
          const r3 = snowHash(tx, tz, i * 8 + 4);
          const r4 = snowHash(tx, tz, i * 8 + 5);
          const r5 = snowHash(tx, tz, i * 8 + 6);
          const r6 = snowHash(tx, tz, i * 8 + 7);
          const r7 = snowHash(tx, tz, i * 8 + 8);

          const baseX = r0 * tile;
          const baseZ = r1 * tile;
          const fallSpeed = tile * (0.018 + r2 * 0.026);
          const swayAmp = tile * (0.015 + r3 * 0.035);
          const swayFreq = 0.5 + r4 * 1.1;
          const phase = r5 * Math.PI * 2;

          const worldZ = (((baseZ + elapsed * fallSpeed) % tile) + tile) % tile;
          const worldX = (((baseX + Math.sin(elapsed * swayFreq + phase) * swayAmp) % tile) + tile) % tile;
          const pos = worldToScreen(tx * tile + worldX, tz * tile + worldZ);
          const radius = Math.max(1.2, Math.min(4.0, (1.1 + r6 * 1.9) * zoomSoft));
          if (pos.x < -radius || pos.x > width + radius || pos.y < -radius || pos.y > height + radius) continue;
          ctx.globalAlpha = 0.35 + r7 * 0.5;
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  let renderFrameSeq = 0;

  function renderFrame(now) {
    renderFrameSeq++;
    const dt = Math.max(0, Math.min(0.1, (now - state.lastFrameTime) / 1000));
    state.lastFrameTime = now;

    const dpr = window.devicePixelRatio || 1;
    const width = state.viewW;
    const height = state.viewH;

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

    scheduleHashSync();
    updateScaleBar();

    ctx.save();
    ctx.scale(dpr, dpr);

    const dimMeta = getDimMeta(state.activeDimension);
    drawDraftingBed(width, height, dimMeta);

    // Draw coordinate grid UNDER terrain so uncharted bed feels structured without cutting over land
    if (state.showGrid) {
      drawGrid(width, height, dimMeta);
    }
    const showingCoverage = coverageOpen();
    const retrying = !showingCoverage && state.showTerrain && drawTerrain(width, height, dpr);
    if (showingCoverage) drawCoverageOverlay();
    tileRetryEl.classList.toggle("hidden", !retrying);
    if (state.showDayNight) {
      drawDayNightTint(width, height);
    }
    if (state.showAreas) {
      drawAreas(width, height);
    }
    drawRoute(width, height);
    if (state.showGrid) {
      drawGridLabels(width, height);
    }
    drawOriginAndSpawn(width, height, dimMeta);
    if (state.showPins) {
      drawPins(width, height);
    }
    if (state.showDeaths) {
      drawDeaths(width, height);
    }
    if (state.showOffline) {
      drawOfflinePlayers(width, height);
    }
    drawPlayers(width, height, dimMeta);
    drawMeasureRuler(width, height);
    drawCompass(width);
    if (state.showSnow) {
      drawSnow(width, height, dt);
    }

    ctx.restore();
    requestAnimationFrame(renderFrame);
  }

  function formatVoiceBadge(voice) {
    if (!voice || !voice.connected) return null;
    const grp = voice.group ? ` · ${voice.group}` : "";
    if (voice.muted) return { text: `Muted${grp}`, cls: "voice-badge muted" };
    if (voice.speaking) return { text: `Speaking${grp}`, cls: "voice-badge speaking" };
    return { text: `Voice${grp}`, cls: "voice-badge" };
  }

  function formatBiomeId(raw) {
    if (!raw || raw === "unknown") return "";
    const parts = String(raw).split(":");
    const title = (s) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    if (parts.length === 2 && parts[0] !== "minecraft") {
      return `${title(parts[0])}: ${title(parts[1])}`;
    }
    return title(parts[parts.length - 1]);
  }

  function setCursorInspectDisplay(y, biomeRaw) {
    const biome = formatBiomeId(biomeRaw);
    const hasY = typeof y === "number" && Number.isFinite(y);
    if (!hasY && !biome) {
      cursorInspectEl.textContent = "Uncharted";
      cursorInspectEl.title = "";
      cursorInspectEl.classList.add("muted");
      return;
    }
    const parts = [];
    if (hasY) parts.push(`Y ${Math.round(y)}`);
    if (biome) parts.push(biome);
    const label = parts.join(" · ");
    cursorInspectEl.textContent = label;
    cursorInspectEl.title = label;
    cursorInspectEl.classList.remove("muted");
  }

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

  function scheduleCursorInspect(rx, rz) {
    if (coverageOpen()) return;
    const dim = state.activeDimension;
    if (state.demoMode) {
      const sample = sampleDemoSurface(dim, rx, rz);
      setCursorInspectDisplay(sample.y, sample.biome);
      return;
    }
    const key = `${dim}|${rx},${rz}`;
    if (key === state.lastInspectKey) return;
    state.lastInspectKey = key;
    if (state.inspectTimer) clearTimeout(state.inspectTimer);
    state.inspectTimer = setTimeout(async () => {
      const seq = ++state.inspectSeq;
      try {
        const res = await fetch(`/api/inspect?dim=${encodeURIComponent(dim)}&x=${rx}&z=${rz}`, { cache: "no-store" });
        if (!res.ok || seq !== state.inspectSeq || dim !== state.activeDimension) return;
        const json = await res.json();
        if (seq !== state.inspectSeq) return;
        setCursorInspectDisplay(json.y, json.biome);
      } catch {
        // Ignore transient inspect errors
      }
    }, 180);
  }

  const MAX_TILE_CACHE = 160;

  function pruneTileCache() {
    if (state.tileCache.size <= MAX_TILE_CACHE) return;
    for (const [key, entry] of state.tileCache) {
      if (state.tileCache.size <= MAX_TILE_CACHE) break;
      if (!entry.pending && entry.lastUsedFrame < renderFrameSeq - 1) {
        state.tileCache.delete(key);
      }
    }
  }

  function getOrFetchTile(dimId, rx, rz, rev) {
    const elev = state.showElevation;
    const cacheKey = elev ? `${dimId}|elev|${rx},${rz}` : `${dimId}|${rx},${rz}`;
    if (state.demoMode) {
      let tile = state.demoTileCache.get(cacheKey);
      if (!tile) {
        const img = elev ? buildDemoElevationTile(dimId, rx, rz) : buildDemoTerrainTile(dimId, rx, rz);
        tile = { img, retryAt: 0 };
        state.demoTileCache.set(cacheKey, tile);
      }
      return tile;
    }

    let entry = state.tileCache.get(cacheKey);
    if (!entry) {
      entry = { img: null, revision: -1, requestedRev: -1, pending: false, retryAt: 0, lastUsedFrame: renderFrameSeq };
      state.tileCache.set(cacheKey, entry);
      pruneTileCache();
    } else {
      entry.lastUsedFrame = renderFrameSeq;
      state.tileCache.delete(cacheKey);
      state.tileCache.set(cacheKey, entry);
    }

    if (entry.requestedRev !== rev) {
      entry.requestedRev = rev;
      entry.retryAt = 0;
      entry.pending = false;
    }
    if (entry.revision !== rev && !entry.pending && performance.now() >= entry.retryAt) {
      entry.pending = true;
      const img = new Image();
      img.onload = () => {
        if (entry.requestedRev !== rev) return;
        entry.pending = false;
        entry.img = img;
        entry.revision = rev;
        entry.retryAt = 0;
      };
      img.onerror = () => {
        if (entry.requestedRev !== rev) return;
        entry.pending = false;
        entry.retryAt = performance.now() + 5000;
      };
      const layerParam = elev ? "&layer=elevation" : "";
      img.src = `/api/tiles?dim=${encodeURIComponent(dimId)}&rx=${rx}&rz=${rz}&v=${rev}${layerParam}`;
    }

    return entry;
  }

  function buildDemoElevationTile(dimId, rx, rz) {
    const size = 128;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const tctx = c.getContext("2d");
    const imgData = tctx.createImageData(size, size);
    const data = imgData.data;
    const heights = new Array(size * size);
    const scale = state.tileSize / size;

    for (let py = 0; py < size; py++) {
      const wz = rz * state.tileSize + py * scale;
      for (let px = 0; px < size; px++) {
        const wx = rx * state.tileSize + px * scale;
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

  function drawTerrain(width, height, dpr) {
    const dimTiles = state.data?.tiles?.[state.activeDimension];
    if (!dimTiles) return;

    const tileSize = state.tileSize || 512;
    const topLeft = screenToWorld(0, 0);
    const bottomRight = screenToWorld(width, height);

    const minRx = Math.floor(topLeft.x / tileSize);
    const maxRx = Math.floor(bottomRight.x / tileSize);
    const minRz = Math.floor(topLeft.z / tileSize);
    const maxRz = Math.floor(bottomRight.z / tileSize);

    // Collect drawable tiles first so we avoid unnecessary offscreen clears
    const drawList = [];
    let retrying = false;
    const tileKeys = Object.keys(dimTiles);
    const gridArea = (maxRx - minRx + 1) * (maxRz - minRz + 1);
    if (gridArea > tileKeys.length) {
      for (let i = 0; i < tileKeys.length; i++) {
        const key = tileKeys[i];
        const comma = key.indexOf(",");
        if (comma === -1) continue;
        const rx = Number(key.slice(0, comma));
        const rz = Number(key.slice(comma + 1));
        if (rx < minRx || rx > maxRx || rz < minRz || rz > maxRz) continue;
        const tile = getOrFetchTile(state.activeDimension, rx, rz, dimTiles[key]);
        if (tile.retryAt) retrying = true;
        if (tile.img) drawList.push({ rx, rz, tileDrawable: tile.img });
      }
    } else {
      for (let rz = minRz; rz <= maxRz; rz++) {
        for (let rx = minRx; rx <= maxRx; rx++) {
          const rev = dimTiles[`${rx},${rz}`];
          if (rev === undefined) continue;
          const tile = getOrFetchTile(state.activeDimension, rx, rz, rev);
          if (tile.retryAt) retrying = true;
          if (tile.img) drawList.push({ rx, rz, tileDrawable: tile.img });
        }
      }
    }
    if (drawList.length === 0) return retrying;

    // Resize reusable offscreen buffers only when viewport changes
    const cw = Math.max(1, Math.floor(width * dpr));
    const ch = Math.max(1, Math.floor(height * dpr));
    if (terrainCanvas.width !== cw || terrainCanvas.height !== ch) {
      terrainCanvas.width = cw;
      terrainCanvas.height = ch;
    }
    const hw = Math.max(1, Math.round(width / 8));
    const hh = Math.max(1, Math.round(height / 8));
    if (haloCanvas.width !== hw || haloCanvas.height !== hh) {
      haloCanvas.width = hw;
      haloCanvas.height = hh;
    }

    // 1. Composite all visible tiles onto single terrainCanvas (eliminates tile seam artifacts)
    terrainCtx.save();
    terrainCtx.setTransform(1, 0, 0, 1, 0, 0);
    terrainCtx.clearRect(0, 0, cw, ch);
    terrainCtx.scale(dpr, dpr);
    terrainCtx.imageSmoothingEnabled = state.camera.zoom < 1.5;

    const drawSize = tileSize * state.camera.zoom;
    for (const item of drawList) {
      const screenPos = worldToScreen(item.rx * tileSize, item.rz * tileSize);
      terrainCtx.drawImage(item.tileDrawable, screenPos.x, screenPos.y, drawSize + 0.5, drawSize + 0.5);
    }
    terrainCtx.restore();

    // 2. Downscale composite onto ~1/8-res haloCanvas for soft biome-tinted fog-of-war mist
    haloCtx.clearRect(0, 0, hw, hh);
    haloCtx.imageSmoothingEnabled = true;
    haloCtx.drawImage(terrainCanvas, 0, 0, cw, ch, 0, 0, hw, hh);
    if (state.showMist) {
      haloCtx.save();
      haloCtx.globalCompositeOperation = "source-atop";
      haloCtx.globalAlpha = 0.7;
      haloCtx.fillStyle = getDimMeta(state.activeDimension).mist;
      haloCtx.fillRect(0, 0, hw, hh);
      haloCtx.restore();
    }

    // 3. Paint soft darkened halo BEHIND crisp terrain with uniform multi-directional bleed
    const spread = Math.max(4, Math.min(13, 5 + state.camera.zoom * 3.2));
    const haloAlpha = Math.max(0.22, Math.min(0.35, 0.36 - state.camera.zoom * 0.02));
    const passAlpha = haloAlpha * 0.34;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = passAlpha;
    ctx.drawImage(haloCanvas, 0, 0, hw, hh, -spread, -spread, width, height);
    ctx.drawImage(haloCanvas, 0, 0, hw, hh, spread, -spread, width, height);
    ctx.drawImage(haloCanvas, 0, 0, hw, hh, -spread, spread, width, height);
    ctx.drawImage(haloCanvas, 0, 0, hw, hh, spread, spread, width, height);
    ctx.globalAlpha = haloAlpha * 0.45;
    ctx.drawImage(haloCanvas, 0, 0, hw, hh, 0, 0, width, height);

    // 4. Composite crisp full-resolution terrain directly on top
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(terrainCanvas, 0, 0, cw, ch, 0, 0, width, height);
    ctx.restore();
    return retrying;
  }

  function drawDayNightTint(width, height) {
    if (!state.data) return;
    const overlay = computeDayNightOverlay(
      state.data.worldTime,
      state.data.weather,
      state.activeDimension
    );
    if (!overlay) return;
    ctx.save();
    ctx.fillStyle = overlay.color;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  function drawAreas(width, height) {
    const zoom = state.camera.zoom;
    for (const pin of state.pins || []) {
      if (!pin || pin.dimension !== state.activeDimension || !inCollectionView(pin)) continue;
      const radiusBlocks = Number(pin.radius || 0);
      if (!Number.isFinite(radiusBlocks) || radiusBlocks <= 0) continue;
      const pos = worldToScreen(pin.x, pin.z);
      const rPx = radiusBlocks * zoom;
      if (rPx < 4) continue;
      if (pos.x + rPx < -40 || pos.x - rPx > width + 40 || pos.y + rPx < -40 || pos.y - rPx > height + 40) {
        continue;
      }
      const color = pin.color || getPinCategory(pin.category).color;
      ctx.save();
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, rPx, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(color, 0.12);
      ctx.fill();
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = hexToRgba(color, 0.68);
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);

      if (rPx >= 28 && pin.name) {
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        const label = pin.name;
        const tw = ctx.measureText(label).width;
        const pillW = tw + 14;
        const pillH = 20;
        const labelY = rPx >= 52 ? pos.y - rPx + 14 : pos.y;
        ctx.fillStyle = "rgba(10, 14, 20, 0.82)";
        ctx.strokeStyle = hexToRgba(color, 0.55);
        ctx.lineWidth = 1;
        roundRectPath(ctx, pos.x - pillW / 2, labelY - pillH / 2, pillW, pillH, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#f1f5f9";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, pos.x, labelY + 0.5);
      }
      ctx.restore();
    }
  }

  function drawOfflinePlayers(width, height) {
    const dimMeta = getDimMeta(state.activeDimension);
    for (const p of state.offlinePlayers || []) {
      if (!p || p.dimension !== state.activeDimension) continue;
      if (state.trackedPlayers.has(p.uuid)) continue;
      const pos = worldToScreen(p.x, p.z);
      if (pos.x < -60 || pos.x > width + 60 || pos.y < -60 || pos.y > height + 60) continue;

      const r = 10.5;
      const size = r * 2;
      const avatar = getAvatarEntry(p.uuid, p.name, p.avatarRev);
      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.globalAlpha = 0.68;

      ctx.save();
      roundRectPath(ctx, -r, -r, size, size, 5);
      ctx.clip();
      ctx.imageSmoothingEnabled = false;
      if (avatar.img && avatar.img.complete && avatar.img.naturalWidth > 0) {
        ctx.drawImage(avatar.img, -r, -r, size, size);
      } else {
        ctx.fillStyle = dimMeta.color;
        ctx.fillRect(-r, -r, size, size);
      }
      ctx.restore();

      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.78)";
      ctx.lineWidth = 1.4;
      roundRectPath(ctx, -r, -r, size, size, 5);
      ctx.stroke();
      ctx.setLineDash([]);

      if (state.camera.zoom >= 0.45) {
        const ago = p.lastSeen ? formatRelativeTime(p.lastSeen) : "offline";
        const label = `${p.name || "Player"} · ${ago}`;
        ctx.font = '500 10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        const tw = ctx.measureText(label).width;
        const pillW = tw + 11;
        const pillH = 16;
        const pillY = r + 5;
        ctx.fillStyle = "rgba(10, 13, 18, 0.8)";
        ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
        ctx.lineWidth = 1;
        roundRectPath(ctx, -pillW / 2, pillY, pillW, pillH, 4);
        ctx.fill();
        ctx.stroke();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#cbd5e1";
        ctx.fillText(label, 0, pillY + pillH / 2 + 0.5);
      }
      ctx.restore();
    }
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
      for (let wx = startX, n = 0; wx <= bottomRight.x && n < 512; wx += minor, n++) {
        const sx = Math.round(worldToScreen(wx, 0).x) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, height);
      }
      const startZ = Math.floor(topLeft.z / minor) * minor;
      for (let wz = startZ, n = 0; wz <= bottomRight.z && n < 512; wz += minor, n++) {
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
    for (let wx = startMajorX, n = 0; wx <= bottomRight.x && n < 512; wx += major, n++) {
      const sx = Math.round(worldToScreen(wx, 0).x) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
    }
    const startMajorZ = Math.floor(topLeft.z / major) * major;
    for (let wz = startMajorZ, n = 0; wz <= bottomRight.z && n < 512; wz += major, n++) {
      const sy = Math.round(worldToScreen(0, wz).y) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
    }
    ctx.stroke();

    // Axis lines at X=0 and Z=0
    const origin = worldToScreen(0, 0);
    ctx.beginPath();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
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
  }

  function drawGridLabels(width, height) {
    const zoom = state.camera.zoom;
    const major = pickGridStep(zoom);
    const topLeft = screenToWorld(0, 0);
    const bottomRight = screenToWorld(width, height);
    const startMajorX = Math.floor(topLeft.x / major) * major;
    const startMajorZ = Math.floor(topLeft.z / major) * major;

    ctx.save();
    ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = "rgba(203, 213, 225, 0.45)";
    ctx.strokeStyle = "rgba(10, 14, 21, 0.72)";
    ctx.lineWidth = 2.5;
    ctx.lineJoin = "round";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";

    const topClear = (width <= 960 ? 116 : 64) + state.noticesOffset;
    const rightClear = state.sidebarOpen && width > 960 ? width - 340 : width - 48;

    for (let wx = startMajorX, n = 0; wx <= bottomRight.x && n < 512; wx += major, n++) {
      const sx = worldToScreen(wx, 0).x;
      if (sx > 48 && sx < rightClear) {
        const txt = String(wx);
        ctx.strokeText(txt, sx + 4, topClear);
        ctx.fillText(txt, sx + 4, topClear);
      }
    }
    for (let wz = startMajorZ, n = 0; wz <= bottomRight.z && n < 512; wz += major, n++) {
      const sy = worldToScreen(0, wz).y;
      if (sy > topClear + 18 && sy < height - 96) {
        const txt = String(wz);
        ctx.strokeText(txt, 8, sy + 4);
        ctx.fillText(txt, 8, sy + 4);
      }
    }
    ctx.restore();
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

  function getVisibleDimensionPins() {
    const catFilter = state.pinCategoryFilter;
    return (state.pins || []).filter(
      (pin) =>
        pin.dimension === state.activeDimension &&
        inCollectionView(pin) &&
        (catFilter === "all" || pin.category === catFilter)
    );
  }

  function drawPinSymbol(c, category, cx, cy, r) {
    c.save();
    c.translate(cx, cy);
    c.strokeStyle = "#ffffff";
    c.fillStyle = "#ffffff";
    c.lineWidth = 1.65;
    c.lineCap = "round";
    c.lineJoin = "round";

    switch (category) {
      case "base": {
        // House
        c.beginPath();
        c.moveTo(-r * 0.78, -r * 0.05);
        c.lineTo(0, -r * 0.78);
        c.lineTo(r * 0.78, -r * 0.05);
        c.stroke();
        c.beginPath();
        c.moveTo(-r * 0.54, -r * 0.12);
        c.lineTo(-r * 0.54, r * 0.65);
        c.lineTo(r * 0.54, r * 0.65);
        c.lineTo(r * 0.54, -r * 0.12);
        c.stroke();
        c.fillRect(-r * 0.18, r * 0.16, r * 0.36, r * 0.49);
        break;
      }
      case "portal": {
        // Portal ring
        c.beginPath();
        c.ellipse(0, 0, r * 0.56, r * 0.78, 0, 0, Math.PI * 2);
        c.stroke();
        c.lineWidth = 1.3;
        c.beginPath();
        c.ellipse(0, 0, r * 0.25, r * 0.44, 0, 0, Math.PI * 2);
        c.stroke();
        break;
      }
      case "town": {
        // Flag / tower
        c.beginPath();
        c.moveTo(-r * 0.46, r * 0.72);
        c.lineTo(-r * 0.46, -r * 0.72);
        c.lineTo(r * 0.66, -r * 0.72);
        c.lineTo(r * 0.34, -r * 0.3);
        c.lineTo(r * 0.66, r * 0.1);
        c.lineTo(-r * 0.46, r * 0.1);
        c.stroke();
        break;
      }
      case "farm": {
        // Wheat / leaf
        c.beginPath();
        c.moveTo(0, r * 0.72);
        c.lineTo(0, -r * 0.55);
        c.stroke();
        c.beginPath();
        c.moveTo(0, r * 0.18);
        c.quadraticCurveTo(-r * 0.72, r * 0.12, -r * 0.65, -r * 0.52);
        c.quadraticCurveTo(-r * 0.05, -r * 0.48, 0, r * 0.18);
        c.fill();
        c.beginPath();
        c.moveTo(0, -r * 0.05);
        c.quadraticCurveTo(r * 0.72, -r * 0.1, r * 0.65, -r * 0.72);
        c.quadraticCurveTo(r * 0.05, -r * 0.68, 0, -r * 0.05);
        c.fill();
        break;
      }
      case "poi": {
        // Star / compass
        c.beginPath();
        const spikes = 5;
        const outerR = r * 0.78;
        const innerR = r * 0.34;
        for (let i = 0; i < spikes * 2; i++) {
          const rad = i % 2 === 0 ? outerR : innerR;
          const ang = (i * Math.PI) / spikes - Math.PI / 2;
          const px = Math.cos(ang) * rad;
          const py = Math.sin(ang) * rad;
          if (i === 0) c.moveTo(px, py);
          else c.lineTo(px, py);
        }
        c.closePath();
        c.fill();
        break;
      }
      default: {
        // Pin dot
        c.beginPath();
        c.arc(0, 0, r * 0.42, 0, Math.PI * 2);
        c.fill();
        break;
      }
    }
    c.restore();
  }

  const MAX_PIN_SPRITES = 128;
  const pinSpriteCache = new Map();

  function getPinSprite(category, color, isSelected, isHovered) {
    const key = `${category || "other"}|${color}|${isSelected ? 1 : 0}|${isHovered ? 1 : 0}`;
    let sprite = pinSpriteCache.get(key);
    if (sprite) {
      pinSpriteCache.delete(key);
      pinSpriteCache.set(key, sprite);
      return sprite;
    }
    const scale = 2;
    const headR = isSelected ? 14.5 : isHovered ? 13.5 : 12;
    const headY = -(headR + 7);
    const padX = 28;
    const padTop = headR * 2 + 24;
    const padBottom = 16;
    const w = padX * 2;
    const h = padTop + padBottom;
    const c = document.createElement("canvas");
    c.width = Math.ceil(w * scale);
    c.height = Math.ceil(h * scale);
    const sctx = c.getContext("2d");
    sctx.scale(scale, scale);
    sctx.translate(padX, padTop);

    if (isSelected) {
      sctx.strokeStyle = hexToRgba(color, 0.75);
      sctx.lineWidth = 2;
      sctx.beginPath();
      sctx.arc(0, headY, headR + 5, 0, Math.PI * 2);
      sctx.stroke();
    }

    sctx.save();
    sctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    sctx.shadowBlur = 9;
    sctx.shadowOffsetX = 0;
    sctx.shadowOffsetY = 3;
    sctx.fillStyle = color;
    sctx.strokeStyle = isSelected ? "#ffffff" : "rgba(10, 13, 18, 0.85)";
    sctx.lineWidth = isSelected ? 2 : 1.5;
    sctx.beginPath();
    sctx.moveTo(0, 0);
    sctx.bezierCurveTo(-headR * 0.6, headY + headR * 0.75, -headR, headY + headR * 0.35, -headR, headY);
    sctx.arc(0, headY, headR, Math.PI, 0, false);
    sctx.bezierCurveTo(headR, headY + headR * 0.35, headR * 0.6, headY + headR * 0.75, 0, 0);
    sctx.closePath();
    sctx.fill();
    sctx.stroke();
    sctx.restore();

    drawPinSymbol(sctx, category, 0, headY, headR * 0.62);

    sprite = { canvas: c, w, h, anchorX: padX, anchorY: padTop };
    if (pinSpriteCache.size >= MAX_PIN_SPRITES) {
      pinSpriteCache.delete(pinSpriteCache.keys().next().value);
    }
    pinSpriteCache.set(key, sprite);
    return sprite;
  }

  function drawPins(width, height) {
    const dimPins = getVisibleDimensionPins();
    if (dimPins.length === 0) return;

    // Draw selected pin last so it sits on top
    dimPins.sort((a, b) => (a.id === state.selectedPinId ? 1 : b.id === state.selectedPinId ? -1 : 0));

    for (const pin of dimPins) {
      const pos = worldToScreen(pin.x, pin.z);
      if (pos.x < -100 || pos.x > width + 100 || pos.y < -100 || pos.y > height + 100) {
        continue;
      }

      const cat = getPinCategory(pin.category);
      const color = pin.color || cat.color;
      const isSelected = pin.id === state.selectedPinId;
      const isHovered = pin.id === state.hoveredPinId;
      const headR = isSelected ? 14.5 : isHovered ? 13.5 : 12;
      const headY = -(headR + 7);
      const sprite = getPinSprite(pin.category, color, isSelected, isHovered);

      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.drawImage(sprite.canvas, -sprite.anchorX, -sprite.anchorY, sprite.w, sprite.h);

      // Small lock indicator badge if locked
      if (pin.locked) {
        const lx = headR * 0.72;
        const ly = headY - headR * 0.72;
        ctx.fillStyle = "#11161f";
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(lx, ly, 6.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Mini padlock glyph
        ctx.fillStyle = "#fbbf24";
        ctx.fillRect(lx - 2.6, ly - 0.6, 5.2, 3.8);
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(lx, ly - 0.8, 1.8, Math.PI, 0, false);
        ctx.stroke();
      }

      // Name pill below anchor point
      const label = pin.name || "Pin";
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      const textW = ctx.measureText(label).width;
      const padX = 6.5;
      const pillW = textW + padX * 2;
      const pillH = 18;
      const pillY = 5;

      ctx.fillStyle = isSelected ? "rgba(15, 23, 35, 0.94)" : "rgba(10, 13, 18, 0.82)";
      ctx.strokeStyle = isSelected ? color : "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = 1;
      roundRectPath(ctx, -pillW / 2, pillY, pillW, pillH, 4.5);
      ctx.fill();
      ctx.stroke();

      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.fillStyle = "#f1f5f9";
      ctx.fillText(label, 0, pillY + pillH / 2 + 0.5);

      ctx.restore();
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

      // Voice speaking pulsing ring
      if (p.voice && p.voice.speaking) {
        const pulse = (Math.sin(performance.now() * 0.008) + 1) * 0.5;
        ctx.save();
        ctx.strokeStyle = `rgba(34, 211, 238, ${(0.85 - pulse * 0.45).toFixed(2)})`;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(0, 0, radius + 4 + pulse * 5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = "rgba(16, 185, 129, 0.72)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, radius + 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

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
      const avatar = getAvatarEntry(p.uuid, p.name, p.avatarRev);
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

      // Voice muted indicator dot
      if (p.voice && p.voice.muted) {
        ctx.save();
        ctx.fillStyle = "#ef4444";
        ctx.strokeStyle = "#0a0d12";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(radius - 1, -radius + 1, 4.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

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

  function drawDeaths(width, height) {
    const dimDeaths = getVisibleDimensionDeaths();
    if (dimDeaths.length === 0) return;

    dimDeaths.sort((a, b) => (a.id === state.selectedDeathId ? 1 : b.id === state.selectedDeathId ? -1 : 0));

    for (const d of dimDeaths) {
      const pos = worldToScreen(d.x, d.z);
      if (pos.x < -80 || pos.x > width + 80 || pos.y < -80 || pos.y > height + 80) {
        continue;
      }

      const isSelected = d.id === state.selectedDeathId;
      const isHovered = d.id === state.hoveredDeathId;
      const r = isSelected ? 12.5 : isHovered ? 11.5 : 10;

      ctx.save();
      ctx.translate(pos.x, pos.y);

      if (isSelected) {
        ctx.strokeStyle = "rgba(239, 68, 68, 0.78)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, r + 4.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.save();
      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;
      ctx.fillStyle = "rgba(28, 12, 16, 0.92)";
      ctx.strokeStyle = isSelected ? "#ffffff" : "#ef4444";
      ctx.lineWidth = isSelected ? 2 : 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Minimal skull vector glyph
      ctx.fillStyle = "#fca5a5";
      ctx.beginPath();
      ctx.arc(0, -1, r * 0.48, Math.PI, 0, false);
      ctx.lineTo(r * 0.48, r * 0.22);
      ctx.lineTo(r * 0.26, r * 0.22);
      ctx.lineTo(r * 0.26, r * 0.48);
      ctx.lineTo(-r * 0.26, r * 0.48);
      ctx.lineTo(-r * 0.26, r * 0.22);
      ctx.lineTo(-r * 0.48, r * 0.22);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = "rgba(28, 12, 16, 0.95)";
      ctx.beginPath();
      ctx.arc(-r * 0.19, -0.5, r * 0.13, 0, Math.PI * 2);
      ctx.arc(r * 0.19, -0.5, r * 0.13, 0, Math.PI * 2);
      ctx.fill();

      if (isSelected || isHovered || state.camera.zoom >= 0.45) {
        const ago = formatRelativeTime(d.timestamp);
        const label = `${d.player || "Player"} · ${ago}`;
        ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        const textW = ctx.measureText(label).width;
        const pillW = textW + 12;
        const pillH = 17;
        const pillY = r + 5;
        ctx.fillStyle = isSelected ? "rgba(42, 14, 18, 0.94)" : "rgba(15, 10, 14, 0.84)";
        ctx.strokeStyle = isSelected ? "#ef4444" : "rgba(239, 68, 68, 0.45)";
        ctx.lineWidth = 1;
        roundRectPath(ctx, -pillW / 2, pillY, pillW, pillH, 4.5);
        ctx.fill();
        ctx.stroke();

        ctx.textBaseline = "middle";
        ctx.textAlign = "center";
        ctx.fillStyle = "#fecaca";
        ctx.fillText(label, 0, pillY + pillH / 2 + 0.5);
      }

      ctx.restore();
    }
  }

  function drawMeasureEndpoint(sx, sy, tag, strokeColor) {
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
    ctx.shadowBlur = 7;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = "#0f172a";
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(sx, sy, 9.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.font = '700 10px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tag, sx, sy + 0.5);
  }

  function drawMeasureRuler(width, height) {
    if (!state.measureStart) return;
    const startPt = state.measureStart;
    const isLocked = Boolean(state.measureEnd);
    const endPt = state.measureEnd || (
      state.measureMode && state.hasHoverCursor
        ? { x: Math.round(state.cursor.x), z: Math.round(state.cursor.z) }
        : null
    );

    const p1 = worldToScreen(startPt.x, startPt.z);
    const accent = isLocked ? "#fbbf24" : "#38bdf8";

    ctx.save();
    if (endPt) {
      const p2 = worldToScreen(endPt.x, endPt.z);

      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.strokeStyle = "rgba(10, 14, 21, 0.72)";
      ctx.lineWidth = 4.5;
      ctx.setLineDash([7, 5]);
      ctx.stroke();

      ctx.strokeStyle = accent;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.setLineDash([]);

      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      if (midX > -140 && midX < width + 140 && midY > -60 && midY < height + 60) {
        const stats = computeMeasureStats(startPt, endPt, state.activeDimension);
        const primary = `${stats.blocks.toLocaleString()} blocks`;
        const secondary = stats.linkedLabel || "";

        ctx.font = '700 11.5px ui-monospace, Menlo, Consolas, monospace';
        const w1 = ctx.measureText(primary).width;
        let w2 = 0;
        if (secondary) {
          ctx.font = '600 10px ui-monospace, Menlo, Consolas, monospace';
          w2 = ctx.measureText(secondary).width;
        }
        const padX = 9;
        const pillW = Math.max(w1, w2) + padX * 2;
        const pillH = secondary ? 34 : 22;
        const pillX = midX - pillW / 2;
        const pillY = midY - pillH / 2 - 14;

        ctx.save();
        ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = "rgba(11, 16, 25, 0.92)";
        ctx.strokeStyle = isLocked ? "rgba(251, 191, 36, 0.72)" : "rgba(56, 189, 248, 0.72)";
        ctx.lineWidth = 1.25;
        roundRectPath(ctx, pillX, pillY, pillW, pillH, 6);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = '700 11.5px ui-monospace, Menlo, Consolas, monospace';
        ctx.fillStyle = "#f8fafc";
        ctx.fillText(primary, midX, secondary ? pillY + 11.5 : pillY + pillH / 2 + 0.5);

        if (secondary) {
          ctx.font = '600 10px ui-monospace, Menlo, Consolas, monospace';
          ctx.fillStyle = isLocked ? "#fde68a" : "#7dd3fc";
          ctx.fillText(secondary, midX, pillY + 24.5);
        }
      }

      if (p2.x > -40 && p2.x < width + 40 && p2.y > -40 && p2.y < height + 40) {
        drawMeasureEndpoint(p2.x, p2.y, "B", accent);
      }
    }

    if (p1.x > -40 && p1.x < width + 40 && p1.y > -40 && p1.y < height + 40) {
      drawMeasureEndpoint(p1.x, p1.y, "A", "#fbbf24");
    }
    ctx.restore();
  }

  function drawCompass(width) {
    if (state.sidebarOpen && width <= 960) return;
    const desktopSidebar = state.sidebarOpen && width > 960;
    const cx = desktopSidebar ? width - 358 : width - 34;
    const baseCy = width <= 960 ? 150 : 94;
    const noticeShift = width <= 960 || (desktopSidebar && width <= 1280) ? state.noticesOffset : 0;
    const cy = baseCy + noticeShift;
    ctx.save();
    ctx.translate(cx, cy);
    const holiday = state.holidayMode === true;
    ctx.fillStyle = holiday ? "rgba(14, 22, 36, 0.88)" : "rgba(13, 18, 27, 0.78)";
    ctx.strokeStyle = holiday ? "rgba(229, 185, 99, 0.72)" : "rgba(255, 255, 255, 0.15)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(0, 0, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (holiday) {
      // Festive gold star rose
      ctx.fillStyle = "rgba(229, 185, 99, 0.34)";
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const angle = (Math.PI / 4) * i - Math.PI / 2;
        const radius = i % 2 === 0 ? 12.5 : 5.4;
        const px = Math.cos(angle) * radius;
        const py = Math.sin(angle) * radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();

      // Warm gold north star and soft snow-white south star
      ctx.fillStyle = "#e5b963";
      ctx.beginPath();
      ctx.moveTo(0, -11.5);
      ctx.lineTo(3.4, -1.6);
      ctx.lineTo(0, -0.4);
      ctx.lineTo(-3.4, -1.6);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = "#f8fafc";
      ctx.beginPath();
      ctx.moveTo(0, 11.5);
      ctx.lineTo(3.1, 1.6);
      ctx.lineTo(0, 0.5);
      ctx.lineTo(-3.1, 1.6);
      ctx.closePath();
      ctx.fill();

      // Subtle holly leaves and berries nestled at the base
      ctx.lineWidth = 0.5;
      ctx.fillStyle = "#164e3b";
      ctx.strokeStyle = "rgba(229, 185, 99, 0.52)";
      const hollyLeaves = [
        [-10.5, 10.5, -0.55],
        [10.5, 10.5, 0.55],
        [-5.5, 13, -0.25],
        [5.5, 13, 0.25],
      ];
      for (const [lx, ly, rot] of hollyLeaves) {
        ctx.beginPath();
        ctx.ellipse(lx, ly, 3.8, 1.6, rot, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.fillStyle = "#b42339";
      for (const [bx, by] of [[-7.6, 13.8], [7.6, 13.8], [0, 15.2]]) {
        ctx.beginPath();
        ctx.arc(bx, by, 1.25, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.font = '700 9px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("N", 0, -23);
      ctx.restore();
      return;
    }

    // North arrow
    ctx.fillStyle = "#ef4444";
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(3.2, -2);
    ctx.lineTo(-3.2, -2);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "rgba(255, 255, 255, 0.28)";
    ctx.beginPath();
    ctx.moveTo(0, 10);
    ctx.lineTo(3.2, 2);
    ctx.lineTo(-3.2, 2);
    ctx.closePath();
    ctx.fill();

    ctx.font = '700 9px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("N", 0, -23);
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

  // Hit-testing player & pin markers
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

  function hitTestPin(sx, sy) {
    if (!state.showPins) return null;
    let closest = null;
    let bestDist = 20;
    const dimPins = getVisibleDimensionPins();
    for (const pin of dimPins) {
      const pos = worldToScreen(pin.x, pin.z);
      const headDist = Math.hypot(pos.x - sx, pos.y - 19 - sy);
      const tipDist = Math.hypot(pos.x - sx, pos.y - sy);
      const d = Math.min(headDist, tipDist + 4);
      if (d < bestDist) {
        bestDist = d;
        closest = pin;
      }
    }
    return closest;
  }

  function hitTestDeath(sx, sy) {
    if (!state.showDeaths) return null;
    let closest = null;
    let bestDist = 18;
    for (const d of getVisibleDimensionDeaths()) {
      const pos = worldToScreen(d.x, d.z);
      const dist = Math.hypot(pos.x - sx, pos.y - sy);
      if (dist < bestDist) {
        bestDist = dist;
        closest = d;
      }
    }
    return closest;
  }

  // Camera Actions & Shareable Map Deep-Links
  const DIM_HASH_ALIASES = {
    overworld: "minecraft:overworld",
    nether: "minecraft:the_nether",
    the_nether: "minecraft:the_nether",
    end: "minecraft:the_end",
    the_end: "minecraft:the_end",
  };

  const MAX_WORLD_COORD = 30000000;

  function clampCoord(v) {
    return Math.max(-MAX_WORLD_COORD, Math.min(MAX_WORLD_COORD, v));
  }

  function clampZoom(z) {
    return Math.max(0.015, Math.min(8, z));
  }

  function parseMapHash(hashStr) {
    if (typeof hashStr !== "string") return null;
    const stripped = hashStr.replace(/^#\/?/, "").replace(/\/+$/, "").trim();
    if (!stripped) return null;
    const parts = stripped.split("/");
    if (parts.length !== 3 && parts.length !== 4) return null;

    let rawDim;
    try {
      rawDim = decodeURIComponent(parts[0]).trim();
    } catch {
      return null;
    }
    if (!rawDim) return null;

    const dimension = DIM_HASH_ALIASES[rawDim.toLowerCase()] || rawDim;
    if (!/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/i.test(dimension)) return null;

    if (parts[1] === "" || parts[2] === "") return null;
    const rawX = Number(parts[1]);
    const rawZ = Number(parts[2]);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawZ)) return null;
    const x = clampCoord(rawX);
    const z = clampCoord(rawZ);

    let zoom = null;
    if (parts.length === 4) {
      if (parts[3] === "") return null;
      const zNum = Number(parts[3]);
      if (!Number.isFinite(zNum)) return null;
      zoom = clampZoom(zNum);
    }
    return { dimension, x, z, zoom };
  }

  function formatMapHash(dim, x, z, zoom) {
    const safeDim = typeof dim === "string" && dim.trim() ? dim.trim() : "minecraft:overworld";
    const rx = Number.isFinite(x) ? (Math.round(x) || 0) : 0;
    const rz = Number.isFinite(z) ? (Math.round(z) || 0) : 0;
    const clamped = clampZoom(Number.isFinite(zoom) ? zoom : 1);
    const decimals = clamped < 0.1 ? 3 : 2;
    const rzoom = Number(clamped.toFixed(decimals));
    return `#${safeDim.replace(/\//g, "%2F")}/${rx}/${rz}/${rzoom}`;
  }

  function buildMapUrl(dim, x, z, zoom) {
    const hash = formatMapHash(dim, x, z, zoom);
    try {
      const url = new URL(window.location.href);
      for (const key of ATLAS_QUERY_KEYS) url.searchParams.delete(key);
      url.hash = hash;
      return url.toString();
    } catch {
      return window.location.href.split("#")[0] + hash;
    }
  }

  const ATLAS_VIEW_VERSION = "1";
  const SHARED_COLLECTION_LIMIT = 48;
  const ATLAS_QUERY_KEYS = ["atlas", "layers", "collection", "route", "routeVisible", "tour", "event", "pin", "area"];
  let pendingAtlasTarget = null;
  const ATLAS_LAYERS = [
    ["elevation", "showElevation", toggleElevationBtn],
    ["terrain", "showTerrain", toggleTerrainBtn],
    ["grid", "showGrid", toggleGridBtn],
    ["trails", "showTrails", toggleTrailsBtn],
    ["pins", "showPins", togglePinsBtn],
    ["deaths", "showDeaths", toggleDeathsBtn],
    ["day-night", "showDayNight", toggleDayNightBtn],
    ["areas", "showAreas", toggleAreasBtn],
    ["offline", "showOffline", toggleOfflineBtn],
    ["snow", "showSnow", toggleSnowBtn],
  ];

  function syncElevationLayer() {
    elevationLegendEl.classList.toggle("hidden", !state.showElevation);
    document.body.classList.toggle("elevation-active", state.showElevation);
  }

  function setAtlasViewNotice(message) {
    atlasViewNoticeEl.textContent = message;
    atlasViewNoticeEl.classList.toggle("hidden", !message);
    updateNoticesOffset();
  }

  function parseAtlasIdParam(query, key) {
    if (!query.has(key)) return { present: false, id: null, malformed: false };
    const raw = query.get(key);
    if (
      typeof raw !== "string"
      || raw.length === 0
      || raw.length > 120
      || raw.includes("..")
      || !/^[A-Za-z0-9._:-]{1,120}$/.test(raw)
    ) {
      return { present: true, id: null, malformed: true };
    }
    return { present: true, id: raw, malformed: false };
  }

  function applyPendingAtlasTarget() {
    if (!pendingAtlasTarget || !state.data || pendingCollections.length > 0) return;
    const target = pendingAtlasTarget;
    pendingAtlasTarget = null;
    const dims = getAvailableDimensions(state.data);
    const dimVisible = (dim) => dims.includes(dim) || dim in DIMENSION_META;
    const notices = [];

    if (target.areaMalformed) {
      notices.push("Shared coverage area link is invalid. Showing the map view instead.");
    } else if (target.areaId) {
      const area = state.pins.find((p) => p.id === target.areaId && p.radius > 0);
      if (area && inCollectionView(area) && dimVisible(area.dimension)) {
        setCoverageOpen(true, false);
        renderCoverageAreaOptions();
        coverageAreaSelect.value = area.id;
        if (!target.hadHash || target.hashDim !== area.dimension) {
          setActiveDimension(area.dimension, true);
          state.following = false;
          state.camera.targetX = area.x;
          state.camera.targetZ = area.z;
          state.camera.targetZoom = clampZoom(Math.min(state.viewW, state.viewH) * 0.38 / area.radius);
        }
        updateCoverageWindow();
      } else {
        coverageAreaSelect.value = "";
        notices.push(
          area && !inCollectionView(area)
            ? "Shared coverage area is hidden by the active collection filter."
            : "Shared coverage area is no longer available."
        );
      }
    }

    if (target.pinMalformed) {
      notices.push("Shared place link is invalid. Showing the map view instead.");
    } else if (target.pinId) {
      const pin = state.pins.find((p) => p.id === target.pinId);
      if (!pin) {
        notices.push("Shared place is no longer available.");
      } else if (!state.showPins) {
        notices.push("Shared place is hidden while the Pins layer is off.");
      } else if (!inCollectionView(pin)) {
        notices.push("Shared place is hidden by the active collection filter.");
      } else {
        const shouldCenter = !target.hadHash || target.hashDim !== pin.dimension;
        focusPin(pin.id, shouldCenter);
      }
    }

    if (notices.length) {
      const existing = (atlasViewNoticeEl.textContent || "").trim();
      const combined = existing ? [existing] : [];
      for (const note of notices) {
        if (!combined.includes(note)) combined.push(note);
      }
      setAtlasViewNotice(combined.join(" "));
    }
  }

  function buildAtlasViewUrl(options = {}) {
    const dim = options.dim ?? state.activeDimension;
    const x = options.x ?? state.camera.targetX;
    const z = options.z ?? state.camera.targetZ;
    const zoom = options.zoom ?? state.camera.targetZoom;
    const url = new URL(buildMapUrl(dim, x, z, zoom));
    const query = url.searchParams;
    query.set("atlas", ATLAS_VIEW_VERSION);

    const hasExplicitPin = Boolean(options.pin);
    const targetPin = hasExplicitPin
      ? options.pin
      : (state.selectedPinId ? state.pins.find((pin) => pin.id === state.selectedPinId) : null);
    const validPin = targetPin
      && state.pins.some((pin) => pin.id === targetPin.id)
      && (state.showPins || hasExplicitPin)
      && inCollectionView(targetPin);

    const hasExplicitArea = Boolean(options.area);
    const targetArea = hasExplicitArea
      ? options.area
      : (coverageOpen() ? getCoverageAreaPin() : null);
    const validArea = targetArea
      && targetArea.radius > 0
      && state.pins.some((pin) => pin.id === targetArea.id && pin.radius > 0)
      && inCollectionView(targetArea);

    const layers = ATLAS_LAYERS.filter(([, property]) => state[property]).map(([name]) => name);
    if (validPin && !layers.includes("pins")) layers.push("pins");
    if (state.showMist) layers.push("mist");
    if (coverageOpen() || options.includeCoverage || validArea) layers.push("coverage");
    query.set("layers", layers.join(","));
    query.delete("demo");
    if (state.demoMode) query.set("demo", "1");
    for (const id of selectedCollections) query.append("collection", id);
    const availablePins = new Set(state.pins.map(pin => pin.id));
    const sharedStops = routeIds.map(id => availablePins.has(id) ? id : "");
    if (sharedStops.some(Boolean)) {
      for (const id of sharedStops) query.append("route", id);
      if (!routeVisible.checked) query.set("routeVisible", "0");
    }
    if (validPin) query.set("pin", targetPin.id);
    if (validArea) query.set("area", targetArea.id);
    return url.href;
  }

  function restoreAtlasView() {
    const query = new URLSearchParams(location.search);
    const version = query.get("atlas");
    if (version === null) {
      const legacyCollection = query.get("collection");
      if (legacyCollection && legacyCollection.length <= 120) pendingCollections = [legacyCollection];
      return;
    }
    if (version !== ATLAS_VIEW_VERSION) return;
    pendingDemoTour = false;

    const initialHash = parseMapHash(window.location.hash);
    const pinParam = parseAtlasIdParam(query, "pin");
    const areaParam = parseAtlasIdParam(query, "area");
    pendingAtlasTarget = (pinParam.present || areaParam.present)
      ? {
          pinId: pinParam.id,
          pinMalformed: pinParam.malformed,
          areaId: areaParam.id,
          areaMalformed: areaParam.malformed,
          hadHash: Boolean(initialHash),
          hashDim: initialHash?.dimension || null,
        }
      : null;

    pendingCollections = [...new Set(query.getAll("collection").filter(id => id && id.length <= 120))]
      .slice(0, SHARED_COLLECTION_LIMIT);
    if (query.has("layers")) {
      const layers = new Set(query.get("layers").split(","));
      for (const [name, property, button] of ATLAS_LAYERS) {
        state[property] = layers.has(name);
        syncLayerButton(button, state[property]);
      }
      state.showMist = layers.has("mist");
      unchartedValue.textContent = state.showMist ? "Mist" : "Classic";
      syncElevationLayer();
      if (layers.has("coverage")) setCoverageOpen(true, false);
    }

    const stops = query.getAll("route").slice(0, ROUTE_STOP_LIMIT).map(id => id.length <= 120 ? id : "");
    if (!stops.some(Boolean)) return;
    sharedRoute = true;
    routeIds = stops;
    routeVisible.checked = query.get("routeVisible") !== "0";
    sharedRouteControls.classList.remove("hidden");
    renderRouteLibrary();
    if (!coverageOpen()) setRouteOpen(true, false);
  }

  function clearSharedRoute() {
    if (!sharedRoute) return;
    stripSharedRouteParams();
    loadRouteDraft();
    syncRoute();
  }

  function flushHashSync() {
    if (state.hashSyncTimer) {
      clearTimeout(state.hashSyncTimer);
      state.hashSyncTimer = null;
    }
    if (!state.camera.initialized || state.pendingDeepLink) return;
    const nextHash = formatMapHash(
      state.activeDimension,
      state.camera.targetX,
      state.camera.targetZ,
      state.camera.targetZoom
    );
    state.lastHashKey = nextHash;
    state.lastHashFlushAt = performance.now();
    if (nextHash === state.lastSyncedHash && window.location.hash === nextHash) return;
    try {
      history.replaceState(null, "", nextHash);
      state.lastSyncedHash = nextHash;
    } catch {
      // Ignore restricted history environments (e.g. sandboxed iframe)
    }
  }

  function scheduleHashSync() {
    if (!state.camera.initialized || state.pendingDeepLink) return;
    const nextKey = formatMapHash(
      state.activeDimension,
      state.camera.targetX,
      state.camera.targetZ,
      state.camera.targetZoom
    );
    if (nextKey === state.lastHashKey) return;
    state.lastHashKey = nextKey;
    if (state.hashSyncTimer) {
      clearTimeout(state.hashSyncTimer);
      state.hashSyncTimer = null;
    }
    if (state.following && performance.now() - state.lastHashFlushAt >= 1000) {
      flushHashSync();
      return;
    }
    state.hashSyncTimer = setTimeout(flushHashSync, 300);
  }

  function applyDeepLink(dl, immediate = false) {
    if (!dl) return false;
    state.following = false;
    if (!state.data || getAvailableDimensions(state.data).includes(dl.dimension) || dl.dimension in DIMENSION_META) {
      setActiveDimension(dl.dimension, true);
    }
    state.camera.targetX = dl.x;
    state.camera.targetZ = dl.z;
    if (dl.zoom !== null) {
      state.camera.targetZoom = dl.zoom;
    }
    if (immediate) {
      state.camera.x = dl.x;
      state.camera.z = dl.z;
      if (dl.zoom !== null) {
        state.camera.zoom = dl.zoom;
      }
    }
    state.camera.initialized = true;
    updateSelectedPlayerCard();
    const normalized = formatMapHash(
      state.activeDimension,
      state.camera.targetX,
      state.camera.targetZ,
      state.camera.targetZoom
    );
    state.lastHashKey = normalized;
    state.lastSyncedHash = normalized;
    state.lastHashFlushAt = performance.now();
    try {
      history.replaceState(null, "", normalized);
    } catch {
      // Ignore restricted history environments
    }
    return true;
  }

  function fallbackCopyExecCommand(text) {
    if (typeof document.execCommand !== "function") return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    const prevFocus = document.activeElement;
    document.body.appendChild(ta);
    let ok = false;
    try {
      if (typeof ta.focus === "function") ta.focus({ preventScroll: true });
      if (typeof ta.select === "function") ta.select();
      if (typeof ta.setSelectionRange === "function") ta.setSelectionRange(0, text.length);
      ok = Boolean(document.execCommand("copy"));
    } catch {
      ok = false;
    } finally {
      if (ta.parentNode && typeof ta.parentNode.removeChild === "function") {
        ta.parentNode.removeChild(ta);
      } else if (typeof ta.remove === "function") {
        ta.remove();
      }
      if (prevFocus && prevFocus !== ta && typeof prevFocus.focus === "function") {
        try {
          prevFocus.focus({ preventScroll: true });
        } catch {
          // Ignore focus restore errors
        }
      }
    }
    return ok;
  }

  async function copyTextWithFeedback(text, promptLabel, onSuccess) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        if (onSuccess) onSuccess();
        return;
      }
    } catch {
      // Fall through to execCommand fallback
    }
    if (fallbackCopyExecCommand(text)) {
      if (onSuccess) onSuccess();
      return;
    }
    window.prompt(promptLabel, text);
  }

  function zoomAt(factor, screenX, screenY) {
    const before = screenToWorld(screenX, screenY);
    const nextZoom = clampZoom(state.camera.targetZoom * factor);
    state.camera.targetZoom = nextZoom;
    if (!state.following) {
      state.camera.targetX = before.x - (screenX - state.viewW / 2) / nextZoom;
      state.camera.targetZ = before.z - (screenY - state.viewH / 2) / nextZoom;
    }
  }

  function fitOrCenterSpawn() {
    const players = Array.from(state.trackedPlayers.values()).filter(
      (p) => p.dimension === state.activeDimension
    );
    state.following = false;
    updateSelectedPlayerCard();
    if (players.length === 0) {
      centerOnSpawn();
      return;
    }

    let targetX, targetZ, targetZoom;
    if (players.length === 1) {
      targetX = players[0].renderX;
      targetZ = players[0].renderZ;
      targetZoom = 1.25;
    } else {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of players) {
        minX = Math.min(minX, p.renderX);
        maxX = Math.max(maxX, p.renderX);
        minZ = Math.min(minZ, p.renderZ);
        maxZ = Math.max(maxZ, p.renderZ);
      }
      const spanX = Math.max(80, maxX - minX);
      const spanZ = Math.max(80, maxZ - minZ);
      targetX = (minX + maxX) / 2;
      targetZ = (minZ + maxZ) / 2;
      targetZoom = clampZoom(Math.min((state.viewW * 0.65) / spanX, (state.viewH * 0.65) / spanZ));
    }

    // If camera is already framed on the players, second click centers on spawn
    const nearPos = Math.hypot(state.camera.targetX - targetX, state.camera.targetZ - targetZ) < 12;
    const nearZoom = Math.abs(state.camera.targetZoom - targetZoom) / Math.max(0.01, targetZoom) < 0.08;
    if (nearPos && nearZoom) {
      centerOnSpawn();
      return;
    }
    state.camera.targetX = targetX;
    state.camera.targetZ = targetZ;
    state.camera.targetZoom = targetZoom;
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

  // Apple fluid physics helpers (exponential momentum projection + soft rubber-banding)
  function projectMomentum(velocityPxPerSec, decel = 0.995) {
    return (velocityPxPerSec / 1000) * decel / (1 - decel);
  }

  function rubberband(overshoot, dim, constant = 0.55) {
    return (overshoot * dim * constant) / (dim + constant * Math.abs(overshoot));
  }

  function prefersReducedMotion() {
    return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  }

  // Pointer & Wheel Interactions
  let isDragging = false;
  let dragMoved = false;
  let downPtrX = 0;
  let downPtrY = 0;
  let lastPtrX = 0;
  let lastPtrY = 0;
  let panSamples = [];
  let activePointers = new Map();
  let lastPinchDist = null;
  let lastPinchMidX = null;
  let lastPinchMidY = null;

  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (!canEditPins()) return;
    const rect = canvas.getBoundingClientRect();
    const world = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    openPinModal({
      mode: "add",
      x: Math.round(world.x),
      y: 64,
      z: Math.round(world.z),
      dimension: state.activeDimension,
    });
  });

  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.pointerType === "touch") {
      state.hasHoverCursor = false;
    }
    if (isEditableElement(document.activeElement)) {
      document.activeElement.blur();
    }
    canvas.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 1) {
      // Interrupt any in-flight glide immediately from the live presentation value
      state.camera.targetX = state.camera.x;
      state.camera.targetZ = state.camera.z;
      state.camera.targetZoom = state.camera.zoom;
      panSamples = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
      isDragging = true;
      dragMoved = false;
      downPtrX = lastPtrX = e.clientX;
      downPtrY = lastPtrY = e.clientY;
      canvas.classList.add("dragging");
    } else if (activePointers.size === 2) {
      isDragging = false;
      dragMoved = true;
      canvas.classList.remove("dragging");
      const rect = canvas.getBoundingClientRect();
      const pts = Array.from(activePointers.values());
      lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      lastPinchMidX = (pts[0].x + pts[1].x) / 2 - rect.left;
      lastPinchMidY = (pts[0].y + pts[1].y) / 2 - rect.top;
    } else if (activePointers.size > 2) {
      isDragging = false;
      dragMoved = true;
      canvas.classList.remove("dragging");
      lastPinchDist = null;
      lastPinchMidX = null;
      lastPinchMidY = null;
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    const world = screenToWorld(sx, sy);
    state.hasHoverCursor = e.pointerType !== "touch";
    state.cursor.x = world.x;
    state.cursor.z = world.z;
    const rx = Math.round(world.x);
    const rz = Math.round(world.z);
    cursorXEl.textContent = String(rx);
    cursorZEl.textContent = String(rz);
    cursorChunkEl.textContent = `Chunk ${Math.floor(rx / 16)}, ${Math.floor(rz / 16)}`;
    updatePortalHint();
    scheduleCursorInspect(rx, rz);

    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
      const midY = (pts[0].y + pts[1].y) / 2 - rect.top;
      if (lastPinchDist && lastPinchDist > 4 && dist > 4 && lastPinchMidX !== null) {
        if (state.following) {
          state.following = false;
          updateSelectedPlayerCard();
        }
        const worldAtPrevMid = screenToWorld(lastPinchMidX, lastPinchMidY);
        const nextZoom = clampZoom(state.camera.zoom * (dist / lastPinchDist));
        state.camera.zoom = state.camera.targetZoom = nextZoom;
        state.camera.x = state.camera.targetX = worldAtPrevMid.x - (midX - state.viewW / 2) / nextZoom;
        state.camera.z = state.camera.targetZ = worldAtPrevMid.z - (midY - state.viewH / 2) / nextZoom;
      }
      lastPinchDist = dist;
      lastPinchMidX = midX;
      lastPinchMidY = midY;
      return;
    }

    if (isDragging) {
      const dx = e.clientX - lastPtrX;
      const dy = e.clientY - lastPtrY;
      const tapSlop = e.pointerType === "touch" ? 8 : 3;
      if (!dragMoved && Math.hypot(e.clientX - downPtrX, e.clientY - downPtrY) > tapSlop) {
        dragMoved = true;
      }
      if (dragMoved) {
        if (state.following) {
          state.following = false;
          updateSelectedPlayerCard();
        }
        state.camera.targetX -= dx / state.camera.zoom;
        state.camera.targetZ -= dy / state.camera.zoom;
        state.camera.x = state.camera.targetX;
        state.camera.z = state.camera.targetZ;
      }
      const now = performance.now();
      panSamples.push({ x: e.clientX, y: e.clientY, t: now });
      while (panSamples.length > 2 && now - panSamples[0].t > 90) {
        panSamples.shift();
      }
      lastPtrX = e.clientX;
      lastPtrY = e.clientY;
    } else {
      if (state.addPinMode || state.measureMode) {
        state.hoveredUuid = null;
        state.hoveredPinId = null;
        state.hoveredDeathId = null;
        canvas.classList.remove("pointer");
      } else {
        const hitPlayer = hitTestPlayer(sx, sy);
        const hitDeath = hitPlayer ? null : hitTestDeath(sx, sy);
        const hitPin = (hitPlayer || hitDeath) ? null : hitTestPin(sx, sy);
        state.hoveredUuid = hitPlayer ? hitPlayer.uuid : null;
        state.hoveredDeathId = hitDeath ? hitDeath.id : null;
        state.hoveredPinId = hitPin ? hitPin.id : null;
        canvas.classList.toggle("pointer", Boolean(hitPlayer || hitDeath || hitPin));
      }
    }
  });

  function endPointer(e) {
    const rect = canvas.getBoundingClientRect();
    if (e.type === "pointerup" && isDragging && !dragMoved && activePointers.size === 1) {
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (state.addPinMode) {
        const world = screenToWorld(sx, sy);
        setAddPinMode(false);
        openPinModal({
          mode: "add",
          x: Math.round(world.x),
          y: 64,
          z: Math.round(world.z),
          dimension: state.activeDimension,
        });
      } else if (state.measureMode) {
        const world = screenToWorld(sx, sy);
        const pt = { x: Math.round(world.x), z: Math.round(world.z) };
        if (!state.measureStart || state.measureEnd) {
          state.measureStart = pt;
          state.measureEnd = null;
        } else {
          state.measureEnd = pt;
        }
        syncModeBanner();
      } else {
        const hitPlayer = hitTestPlayer(sx, sy);
        if (hitPlayer) {
          focusPlayer(hitPlayer.uuid, true);
        } else {
          const hitDeath = hitTestDeath(sx, sy);
          if (hitDeath) {
            focusDeath(hitDeath.id, false);
          } else {
            const hitPin = hitTestPin(sx, sy);
            if (hitPin) {
              focusPin(hitPin.id, false);
            } else {
              clearSelection();
            }
          }
        }
      }
    }
    activePointers.delete(e.pointerId);
    if (activePointers.size === 2) {
      // Re-seed pinch anchor on 3-finger -> 2-finger transition so zoom/camera never jumps
      const pts = Array.from(activePointers.values());
      lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      lastPinchMidX = (pts[0].x + pts[1].x) / 2 - rect.left;
      lastPinchMidY = (pts[0].y + pts[1].y) / 2 - rect.top;
    } else if (activePointers.size < 2) {
      lastPinchDist = null;
      lastPinchMidX = null;
      lastPinchMidY = null;
    }
    if (activePointers.size === 1) {
      // Seamless 2-finger -> 1-finger handoff with zero camera jump
      const [remaining] = activePointers.values();
      lastPtrX = remaining.x;
      lastPtrY = remaining.y;
      panSamples = [];
      isDragging = true;
      dragMoved = true;
      canvas.classList.add("dragging");
    } else if (activePointers.size === 0) {
      if (e.type === "pointerup" && isDragging && dragMoved && !prefersReducedMotion() && panSamples.length >= 2) {
        const last = panSamples[panSamples.length - 1];
        const first = panSamples[0];
        const elapsed = last.t - first.t;
        if (elapsed > 4 && performance.now() - last.t <= 60) {
          const vx = ((last.x - first.x) / elapsed) * 1000;
          const vy = ((last.y - first.y) / elapsed) * 1000;
          if (Math.hypot(vx, vy) > 80) {
            state.camera.targetX = clampCoord(state.camera.x - projectMomentum(vx, 0.994) / state.camera.zoom);
            state.camera.targetZ = clampCoord(state.camera.z - projectMomentum(vy, 0.994) / state.camera.zoom);
          }
        }
      }
      panSamples = [];
      isDragging = false;
      canvas.classList.remove("dragging");
    }
  }

  // Swipe-to-dismiss sidebar drawer (1:1 tracking, rubber-band left pull, momentum release)
  (() => {
    let swipeId = null;
    let startX = 0;
    let startY = 0;
    let committed = false;
    let samples = [];

    const resetSwipe = () => {
      swipeId = null;
      committed = false;
      samples = [];
      sidebarEl.classList.remove("dragging-drawer");
      sidebarEl.style.transform = "";
      sidebarEl.style.opacity = "";
    };

    sidebarEl.addEventListener("pointerdown", (e) => {
      if (!state.sidebarOpen || e.button > 0) return;
      if (!e.target.closest(".sidebar-tabs, .sidebar-header")) return;
      if (e.target.closest("input, select, textarea")) return;
      swipeId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      committed = false;
      samples = [{ x: e.clientX, t: performance.now() }];
    });

    sidebarEl.addEventListener("pointermove", (e) => {
      if (e.pointerId !== swipeId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!committed) {
        if (Math.hypot(dx, dy) < 10) return;
        if (Math.abs(dy) >= Math.abs(dx)) {
          swipeId = null;
          return;
        }
        committed = true;
        sidebarEl.classList.add("dragging-drawer");
        try { sidebarEl.setPointerCapture(e.pointerId); } catch {}
      }
      const w = sidebarEl.offsetWidth || 312;
      const offset = dx >= 0 ? dx : -rubberband(-dx, w, 0.55);
      sidebarEl.style.transform = `translateX(${offset}px)`;
      sidebarEl.style.opacity = dx >= 0 ? String(Math.max(0.25, 1 - (dx / w) * 0.45)) : "1";
      const now = performance.now();
      samples.push({ x: e.clientX, t: now });
      while (samples.length > 2 && now - samples[0].t > 90) samples.shift();
    });

    const finishSwipe = (e) => {
      if (e.pointerId !== swipeId) return;
      const wasCommitted = committed;
      const dx = e.clientX - startX;
      const w = sidebarEl.offsetWidth || 312;
      let projected = dx;
      if (wasCommitted && !prefersReducedMotion() && samples.length >= 2) {
        const last = samples[samples.length - 1];
        const first = samples[0];
        const dt = last.t - first.t;
        if (dt > 4 && performance.now() - last.t <= 60) {
          projected = dx + projectMomentum(((last.x - first.x) / dt) * 1000, 0.993);
        }
      }
      resetSwipe();
      if (wasCommitted && projected > w * 0.35) {
        setSidebarOpen(false);
      }
    };

    sidebarEl.addEventListener("pointerup", finishSwipe);
    sidebarEl.addEventListener("pointercancel", (e) => {
      if (e.pointerId === swipeId) resetSwipe();
    });
  })();

  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("pointerleave", () => {
    state.hasHoverCursor = false;
  });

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
    zoomAt(1.4, state.viewW / 2, state.viewH / 2);
  });

  document.getElementById("zoomOutBtn").addEventListener("click", () => {
    zoomAt(1 / 1.4, state.viewW / 2, state.viewH / 2);
  });

  fitSpawnBtn.addEventListener("click", fitOrCenterSpawn);

  layersBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setLayersOpen(!state.layersOpen);
  });

  document.addEventListener("pointerdown", (e) => {
    if (
      state.layersOpen &&
      !layersPopoverEl.contains(e.target) &&
      !layersBtn.contains(e.target)
    ) {
      setLayersOpen(false);
    }
  });

  toggleTerrainBtn.addEventListener("click", () => {
    state.showTerrain = !state.showTerrain;
    syncLayerButton(toggleTerrainBtn, state.showTerrain);
  });

  toggleElevationBtn.addEventListener("click", () => {
    state.showElevation = !state.showElevation;
    if (state.showElevation && !state.showTerrain) {
      state.showTerrain = true;
      syncLayerButton(toggleTerrainBtn, true);
    }
    syncLayerButton(toggleElevationBtn, state.showElevation);
    syncElevationLayer();
  });

  toggleTrailsBtn.addEventListener("click", () => {
    state.showTrails = !state.showTrails;
    syncLayerButton(toggleTrailsBtn, state.showTrails);
  });

  unchartedValue.textContent = state.showMist ? "Mist" : "Classic";
  document.getElementById("unchartedStyle").addEventListener("click", () => {
    state.showMist = !state.showMist;
    unchartedValue.textContent = state.showMist ? "Mist" : "Classic";
    try {
      localStorage.setItem(STYLE_KEY, unchartedValue.textContent);
    } catch { /* Keep the current session preference. */ }
  });

  toggleGridBtn.addEventListener("click", () => {
    state.showGrid = !state.showGrid;
    syncLayerButton(toggleGridBtn, state.showGrid);
  });

  togglePinsBtn.addEventListener("click", () => {
    state.showPins = !state.showPins;
    syncLayerButton(togglePinsBtn, state.showPins);
  });

  toggleDeathsBtn.addEventListener("click", () => {
    state.showDeaths = !state.showDeaths;
    syncLayerButton(toggleDeathsBtn, state.showDeaths);
    if (!state.showDeaths && state.selectedDeathId) {
      state.selectedDeathId = null;
      updateSelectedDeathCard();
    }
  });

  toggleDayNightBtn.addEventListener("click", () => {
    state.showDayNight = !state.showDayNight;
    syncLayerButton(toggleDayNightBtn, state.showDayNight);
  });

  toggleAreasBtn.addEventListener("click", () => {
    state.showAreas = !state.showAreas;
    syncLayerButton(toggleAreasBtn, state.showAreas);
  });

  toggleOfflineBtn.addEventListener("click", () => {
    state.showOffline = !state.showOffline;
    syncLayerButton(toggleOfflineBtn, state.showOffline);
  });

  syncLayerButton(toggleSnowBtn, state.showSnow);
  toggleSnowBtn.addEventListener("click", () => {
    snowUserOverride = true;
    state.showSnow = !state.showSnow;
    syncLayerButton(toggleSnowBtn, state.showSnow);
    try {
      localStorage.setItem("mcwebview_snow_v1", state.showSnow ? "1" : "0");
    } catch { /* Keep the current session preference. */ }
  });

  measureModeBtn.addEventListener("click", () => {
    setMeasureMode(!state.measureMode);
  });

  addPinModeBtn.addEventListener("click", () => {
    setLayersOpen(false);
    setAddPinMode(!state.addPinMode);
  });

  copyCoordsBtn.addEventListener("click", () => {
    const cmd = `/tp ${Math.round(state.cursor.x)} ~ ${Math.round(state.cursor.z)}`;
    copyTextWithFeedback(cmd, "Copy teleport command:", () => {
      coordsCopiedBadgeEl.classList.remove("hidden");
      if (state.coordsCopiedTimer) clearTimeout(state.coordsCopiedTimer);
      state.coordsCopiedTimer = setTimeout(() => {
        coordsCopiedBadgeEl.classList.add("hidden");
        state.coordsCopiedTimer = null;
      }, 1400);
    });
  });

  copyLinkBtn.addEventListener("click", () => {
    const url = buildAtlasViewUrl();
    const labelEl = copyLinkBtn.querySelector(".dock-link-label");
    copyTextWithFeedback(url, "Copy atlas view link:", () => {
      copyLinkBtn.classList.add("copied");
      if (labelEl) labelEl.textContent = "Copied";
      if (state.linkCopiedTimer) clearTimeout(state.linkCopiedTimer);
      state.linkCopiedTimer = setTimeout(() => {
        copyLinkBtn.classList.remove("copied");
        if (labelEl) labelEl.textContent = "Link";
        state.linkCopiedTimer = null;
      }, 1400);
    });
  });

  tabPlayersBtn.addEventListener("click", () => setSidebarTab("players"));
  tabPinsBtn.addEventListener("click", () => setSidebarTab("pins"));
  tabFeedBtn.addEventListener("click", () => setSidebarTab("feed"));
  feedSubLiveBtn.addEventListener("click", () => setFeedSubTab("live"));
  feedSubBoardBtn.addEventListener("click", () => setFeedSubTab("leaderboards"));
  feedFilterChipsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-feed-filter]");
    if (!btn) return;
    state.feedFilter = btn.dataset.feedFilter;
    feedFilterChipsEl.querySelectorAll(".cat-chip").forEach((c) => c.classList.toggle("active", c === btn));
    renderFeedPanel();
  });
  leaderboardMetricChipsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-lb-metric]");
    if (!btn) return;
    state.leaderboardMetric = btn.dataset.lbMetric;
    leaderboardMetricChipsEl.querySelectorAll(".cat-chip").forEach((c) => c.classList.toggle("active", c === btn));
    renderFeedPanel();
  });

  toggleSidebarBtn.addEventListener("click", () => {
    setSidebarOpen(!state.sidebarOpen);
  });

  playerSearchEl.addEventListener("input", () => {
    state.searchQuery = playerSearchEl.value;
    if (state.data) renderSidebar(state.data);
  });

  pinSearchEl.addEventListener("input", () => {
    state.pinSearchQuery = pinSearchEl.value;
    renderPinsSidebar();
  });

  addPinBtn.addEventListener("click", () => {
    openPinModal({
      mode: "add",
      x: Math.round(state.camera.x),
      y: 64,
      z: Math.round(state.camera.z),
      dimension: state.activeDimension,
    });
  });

  demoToggleBtn.addEventListener("click", () => {
    setDemoMode(!state.demoMode);
  });

  cardCloseBtn.addEventListener("click", clearSelection);
  pinCardCloseBtn.addEventListener("click", clearSelection);
  deathCardCloseBtn.addEventListener("click", clearSelection);

  deathCardCopyTpBtn.addEventListener("click", () => {
    const death = (state.activity || []).find((ev) => ev && ev.id === state.selectedDeathId);
    if (!death || !Number.isFinite(death.x) || !Number.isFinite(death.z)) return;
    const cmd = `/tp @s ${Math.round(death.x)} ${Math.round(death.y ?? 64)} ${Math.round(death.z)}`;
    copyTextWithFeedback(cmd, "Copy teleport command:", () => {
      deathCardCopyTpBtn.textContent = "Copied!";
      setTimeout(() => {
        deathCardCopyTpBtn.textContent = "Copy /tp";
      }, 1400);
    });
  });

  deathCardCopyLinkBtn.addEventListener("click", () => {
    const death = (state.activity || []).find((ev) => ev && ev.id === state.selectedDeathId);
    if (!death || !Number.isFinite(death.x) || !Number.isFinite(death.z)) return;
    const url = buildMapUrl(death.dimension || state.activeDimension, death.x, death.z, 2);
    copyTextWithFeedback(url, "Copy death location link:", () => {
      deathCardCopyLinkBtn.textContent = "Copied!";
      setTimeout(() => {
        deathCardCopyLinkBtn.textContent = "Copy Link";
      }, 1400);
    });
  });

  pinCardCopyTpBtn.addEventListener("click", () => {
    const pin = state.pins.find((p) => p.id === state.selectedPinId);
    if (!pin) return;
    const cmd = `/tp @s ${Math.round(pin.x)} ${Math.round(pin.y)} ${Math.round(pin.z)}`;
    copyTextWithFeedback(cmd, "Copy teleport command:", () => {
      pinCardCopyTpBtn.textContent = "Copied!";
      setTimeout(() => {
        pinCardCopyTpBtn.textContent = "Copy /tp";
      }, 1400);
    });
  });

  pinCardCopyLinkBtn.addEventListener("click", () => {
    const pin = state.pins.find((p) => p.id === state.selectedPinId);
    if (!pin) return;
    const url = buildAtlasViewUrl({
      pin,
      dim: pin.dimension,
      x: pin.x,
      z: pin.z,
      zoom: Math.max(state.camera.targetZoom || 1.25, 1.25),
    });
    copyTextWithFeedback(url, "Copy waypoint map link:", () => {
      pinCardCopyLinkBtn.textContent = "Copied!";
      setTimeout(() => {
        pinCardCopyLinkBtn.textContent = "Copy Link";
      }, 1400);
    });
  });

  pinCardPortalJumpBtn.addEventListener("click", () => {
    const pin = state.pins.find((p) => p.id === state.selectedPinId);
    if (!pin || pin.category !== "portal") return;
    const paired = confirmedPortal(pin);
    if (paired) {
      if (!inCollectionView(paired)) showAllCollections();
      focusPin(paired.id, true);
      return;
    }
    let targetDim, targetX, targetZ;
    if (pin.dimension === "minecraft:overworld") {
      targetDim = "minecraft:the_nether";
      targetX = Math.round(pin.x / 8);
      targetZ = Math.round(pin.z / 8);
    } else if (pin.dimension === "minecraft:the_nether") {
      targetDim = "minecraft:overworld";
      targetX = Math.round(pin.x * 8);
      targetZ = Math.round(pin.z * 8);
    } else {
      return;
    }

    state.following = false;
    setActiveDimension(targetDim);
    state.camera.targetX = targetX;
    state.camera.targetZ = targetZ;
    if (state.camera.targetZoom < 1.0) {
      state.camera.targetZoom = 1.25;
    }

    clearSelection();
  });

  pinCardEditBtn.addEventListener("click", () => {
    const pin = state.pins.find((p) => p.id === state.selectedPinId);
    if (!pin || pin.locked || !canEditPins()) return;
    openPinModal({ mode: "edit", pin });
  });

  pinCardDeleteBtn.addEventListener("click", () => {
    const pin = state.pins.find((p) => p.id === state.selectedPinId);
    if (!pin || pin.locked || !canEditPins()) return;
    if (state.deleteConfirmPinId === pin.id) {
      resetDeleteConfirm();
      deletePin(pin.id);
    } else {
      resetDeleteConfirm();
      state.deleteConfirmPinId = pin.id;
      pinCardDeleteBtn.textContent = "Confirm?";
      pinCardDeleteBtn.classList.add("confirming");
      state.deleteConfirmTimer = setTimeout(() => {
        resetDeleteConfirm();
      }, 3000);
    }
  });

  // Modal Events
  pinModalFormEl.addEventListener("submit", savePinFromModal);
  pinModalCloseBtn.addEventListener("click", closePinModal);
  pinModalCancelBtn.addEventListener("click", closePinModal);
  pinModalBackdropEl.addEventListener("click", (e) => {
    if (e.target === pinModalBackdropEl) closePinModal();
  });

  cardFollowBtn.addEventListener("click", () => {
    if (!state.selectedUuid) return;
    state.following = !state.following;
    updateSelectedPlayerCard();
  });

  cardCopyTpBtn.addEventListener("click", () => {
    const p = state.trackedPlayers.get(state.selectedUuid);
    if (!p) return;
    const cmd = `/tp @s ${Math.round(p.x)} ${Math.round(p.y)} ${Math.round(p.z)}`;
    copyTextWithFeedback(cmd, "Copy teleport command:", () => {
      cardCopyTpBtn.textContent = "Copied!";
      setTimeout(() => {
        cardCopyTpBtn.textContent = "Copy /tp";
      }, 1400);
    });
  });

  cardCopyLinkBtn.addEventListener("click", () => {
    const p = state.trackedPlayers.get(state.selectedUuid);
    if (!p) return;
    const url = buildMapUrl(p.dimension, p.x, p.z, 2);
    copyTextWithFeedback(url, "Copy player map link:", () => {
      cardCopyLinkBtn.textContent = "Copied!";
      setTimeout(() => {
        cardCopyLinkBtn.textContent = "Copy Link";
      }, 1400);
    });
  });

  function isEditableElement(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
  }

  window.addEventListener("keydown", (e) => {
    if (collectionDialog.open) return;
    if (e.key === "Escape") {
      if (state.modal.open) {
        closePinModal();
        return;
      }
      if (!atlasSearchPanel.classList.contains("hidden")) {
        e.preventDefault();
        setAtlasSearchOpen(false);
        return;
      }
      if (state.community.open) {
        e.preventDefault();
        setCommunityOpen(false);
        return;
      }
      if (coverageOpen()) {
        setCoverageOpen(false);
        return;
      }
      if (!routePanel.classList.contains("hidden")) {
        setRouteOpen(false);
        return;
      }
      if (state.sidebarOpen && window.innerWidth <= 960) {
        setSidebarOpen(false);
        return;
      }
      if (state.layersOpen) {
        setLayersOpen(false);
        return;
      }
      if (state.measureMode) {
        setMeasureMode(false);
        return;
      }
      if (state.addPinMode) {
        setAddPinMode(false);
        return;
      }
      if (state.selectedUuid || state.selectedPinId || state.selectedDeathId) {
        clearSelection();
        return;
      }
      return;
    }
    if (
      state.modal.open ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      isEditableElement(document.activeElement) ||
      isEditableElement(e.target)
    ) {
      return;
    }
    if (e.key === "b" || e.key === "B" || e.code === "KeyB") {
      if (e.repeat) return;
      e.preventDefault();
      setSidebarOpen(!state.sidebarOpen);
    } else if (e.key === "+" || e.key === "=") {
      zoomAt(1.3, state.viewW / 2, state.viewH / 2);
    } else if (e.key === "-") {
      zoomAt(1 / 1.3, state.viewW / 2, state.viewH / 2);
    }
  });

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(resizeCanvas).observe(canvas);
  }
  window.addEventListener("resize", resizeCanvas);
  window.addEventListener("hashchange", () => {
    if (window.location.hash === state.lastSyncedHash) return;
    const dl = parseMapHash(window.location.hash);
    if (!dl) return;
    state.pendingDeepLink = null;
    applyDeepLink(dl, false);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      pollStatus();
    }
  });

  // Boot (parse initial URL hash deep-link before first poll so it wins over spawn-center)
  const initialEventId = new URLSearchParams(window.location.search).get("event");
  if (initialEventId && initialEventId.length <= 120) {
    state.community.pendingEventId = initialEventId;
  }
  state.pendingDeepLink = parseMapHash(window.location.hash);
  if (state.pendingDeepLink) {
    const dl = state.pendingDeepLink;
    state.activeDimension = dl.dimension;
    document.body.setAttribute("data-dimension", dl.dimension in DIMENSION_META ? dl.dimension : "custom");
    state.camera.x = state.camera.targetX = dl.x;
    state.camera.z = state.camera.targetZ = dl.z;
    if (dl.zoom !== null) {
      state.camera.zoom = state.camera.targetZoom = dl.zoom;
    }
    state.camera.initialized = true;
  }
  restoreAtlasView();
  syncHolidayMode();
  setSidebarOpen(state.sidebarOpen);
  resizeCanvas();
  renderPinCategoryChips();
  updatePinEditControls();
  if (state.community.pendingEventId) {
    if (state.demoMode) applyDemoCommunity();
    else maybeRefreshCommunity({ allowConnecting: true });
  }
  pollStatus();
  setInterval(pollStatus, POLL_INTERVAL_MS);
  requestAnimationFrame(renderFrame);
})();
