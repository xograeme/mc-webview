(() => {
  "use strict";

  const AtlasDomain = globalThis.McWebViewAtlasDomain;
  const {
    ATLAS_VIEW_VERSION,
    ATLAS_QUERY_KEYS,
    ROUTE_STOP_LIMIT,
    ROUTE_LIBRARY_LIMIT,
    ROUTE_NAME_MAX,
    SHARED_COLLECTION_LIMIT,
    clampCoord,
    clampZoom,
    parseMapHash,
    formatMapHash,
    parseAtlasIdParam,
    normalizeAtlasQuery,
    cleanRouteName,
    sanitizeRouteIds,
    sanitizeRouteLibrary,
    computeEventStatus,
  } = AtlasDomain;

  const WebCore = globalThis.McWebViewCore;
  const DataSource = globalThis.McWebViewDataSource;
  const MapRenderer = globalThis.McWebViewMapRenderer;
  const embedded = new URLSearchParams(location.search).get("embed") === "1";
  const initialReplayRequested = new URLSearchParams(location.search).get("replay") === "1";
  const initialDemoRequested = new URLSearchParams(window.location.search).get("demo") === "1"
    || window.location.protocol === "file:";
  let dataSource = DataSource.createLiveMapAdapter();
  let statusSubscription = null;
  let mapPalette = null;
  const {
    escapeHtml,
    makeFallbackAvatar,
    formatCommunityDate,
    formatEventDateTime,
  } = WebCore;

  const POLL_INTERVAL_MS = 1000;
  const COMMUNITY_REFRESH_MS = 5000;
  const TRAIL_MAX_POINTS = 45;
  const DEATH_MARKER_TTL_MS = MapRenderer.DEFAULT_DEATH_MARKER_TTL_MS;
  const AUTHOR_STORAGE_KEY = "mcwebview_author";
  const MAP_LAYER_STORAGE_KEY = "mcwebview_map_layer_v1";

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
      ...WebCore.getDimensionLabels("minecraft:overworld"),
      color: "#22c55e",
      gridMajor: "rgba(148, 179, 214, 0.14)",
      gridMinor: "rgba(148, 179, 214, 0.055)",
      bg: "#121821",
      mist: "#8fb9e2",
      patternInk: "rgba(216, 232, 255, 0.038)",
    },
    "minecraft:the_nether": {
      ...WebCore.getDimensionLabels("minecraft:the_nether"),
      color: "#f97316",
      gridMajor: "rgba(249, 140, 88, 0.15)",
      gridMinor: "rgba(249, 140, 88, 0.055)",
      bg: "#1c1012",
      mist: "#f47049",
      patternInk: "rgba(255, 200, 176, 0.04)",
    },
    "minecraft:the_end": {
      ...WebCore.getDimensionLabels("minecraft:the_end"),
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
    const labels = WebCore.getDimensionLabels(dimId);
    return {
      label: labels.label,
      short: labels.short,
      color: "#06b6d4",
      gridMajor: "rgba(56, 189, 248, 0.15)",
      gridMinor: "rgba(148, 184, 214, 0.055)",
      bg: "#101920",
      mist: "#84cbdc",
      patternInk: "rgba(200, 238, 255, 0.038)",
    };
  }

  // Reusable text/drafting pattern cache; terrain/halo buffers live in mapRenderer.
  const bedPatternCache = new Map();

  // DOM Elements
  const canvas = document.getElementById("mapCanvas");
  const liveCtx = canvas.getContext("2d");
  let ctx = liveCtx;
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
  function readStoredMapLayer() {
    try {
      const value = localStorage.getItem(MAP_LAYER_STORAGE_KEY);
      return value === "elevation" || value === "biome" ? value : "terrain";
    } catch {
      return "terrain";
    }
  }
  const storedMapLayer = readStoredMapLayer();
  const elevationLegendEl = document.getElementById("elevationLegend");
  const biomeLegendEl = document.getElementById("biomeLegend");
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
  const toggleBiomeBtn = document.getElementById("toggleBiomeBtn");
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
    showElevation: storedMapLayer === "elevation",
    showBiome: storedMapLayer === "biome",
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
    theme: "auto",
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
    return !embedded && (Boolean(dataSource.capabilities.pinsAlwaysEnabled) || Boolean(state.pinsEnabled));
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

  function buildAvatarUrl(uuid, name, rev) {
    if (typeof dataSource.buildAvatarUrl === "function") {
      return dataSource.buildAvatarUrl({ uuid, name, rev });
    }
    return WebCore.buildAvatarUrl({ uuid, name, rev, demo: false });
  }

  function canLoadRemoteAvatars() {
    return typeof dataSource.buildAvatarUrl !== "function";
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
        mapRenderer.invalidate();
      }
    };
    realImg.onerror = () => {
      entry.failed = true;
      mapRenderer.invalidate();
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
      if (canLoadRemoteAvatars() && effectiveRev && effectiveRev !== entry.rev && effectiveRev !== entry.loadingRev && (hasUuid || cleanName)) {
        loadAvatarIntoEntry(entry, buildAvatarUrl(hasUuid ? cleanUuid : "", cleanName, effectiveRev), effectiveRev);
      }
      return entry;
    }

    const fallbackSrc = makeFallbackAvatar(cleanName || "?");
    const fallbackImg = new Image();
    fallbackImg.onload = () => {
      if (entry && entry.img === fallbackImg) mapRenderer.invalidate();
    };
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
    fallbackImg.src = fallbackSrc;

    if (canLoadRemoteAvatars() && (hasUuid || cleanName)) {
      loadAvatarIntoEntry(entry, buildAvatarUrl(hasUuid ? cleanUuid : "", cleanName, effectiveRev), effectiveRev);
    } else {
      entry.loaded = true;
    }
    return entry;
  }

  function stopStatusSubscription() {
    if (statusSubscription) {
      try {
        statusSubscription.stop();
      } catch {
        // Ignore subscription stop failures during teardown.
      }
      statusSubscription = null;
    }
    if (dataSource && typeof dataSource.abortAll === "function") {
      try {
        dataSource.abortAll();
      } catch {
        // Ignore abort failures during teardown.
      }
    }
  }

  function startStatusSubscription() {
    if (statusSubscription) {
      try {
        statusSubscription.stop();
      } catch {
        // Ignore subscription stop failures.
      }
      statusSubscription = null;
    }
    const subscriptionDataSource = dataSource;
    const demoTransport = Boolean(subscriptionDataSource.isDemo);
    const subscription = subscriptionDataSource.subscribeStatus({
      pollIntervalMs: POLL_INTERVAL_MS,
      onData: (snapshot) => {
        if (dataSource !== subscriptionDataSource || !snapshot) return;
        state.consecutiveFailures = 0;
        if (subscriptionDataSource.isReplay) {
          ingestSnapshot(snapshot, "replay");
          return;
        }
        if (demoTransport) {
          ingestSnapshot(snapshot, "demo");
          return;
        }
        ingestSnapshot(snapshot, "live");
        maybeRefreshCommunity();
      },
      onError: () => {
        if (dataSource !== subscriptionDataSource || demoTransport) return;
        state.consecutiveFailures++;
        invalidateCommunityData({ resetThrottle: true });
        if ((!state.data && state.consecutiveFailures >= 2) || state.consecutiveFailures >= 3) {
          setConnectionState("offline");
          syncModeBanner();
        }
      },
    });
    statusSubscription = subscription;
    subscription.start();
  }

  function requestStatusRefresh() {
    if (statusSubscription && typeof statusSubscription.triggerPoll === "function") {
      return statusSubscription.triggerPoll();
    }
    return Promise.resolve();
  }

  function canvasStateSignature() {
    const data = state.data;
    const dim = state.activeDimension;
    const players = [];
    for (const p of state.trackedPlayers.values()) {
      players.push([
        p.uuid,
        p.dimension,
        p.x,
        p.z,
        p.y,
        p.yaw,
        p.name || "",
        p.avatarRev || "",
        p.trail ? p.trail.map(pt => [pt.x, pt.z]) : null,
        p.voice ? [Boolean(p.voice.speaking), Boolean(p.voice.muted)] : null,
      ]);
    }
    const pins = (state.pins || []).map(pin => pin ? [
      pin.id,
      pin.dimension,
      pin.x,
      pin.y,
      pin.z,
      pin.radius || 0,
      pin.name || "",
      pin.category || "",
      pin.color || "",
      pin.locked ? 1 : 0,
    ] : null);
    const offline = state.showOffline
      ? (state.offlinePlayers || []).map(p => p ? [
          p.uuid,
          p.dimension,
          p.x,
          p.z,
          p.name || "",
          p.avatarRev || "",
          p.lastSeen || 0,
        ] : null)
      : null;
    const deaths = state.showDeaths
      ? (state.activity || [])
          .filter(ev => ev && ev.type === "death")
          .map(ev => [
            ev.id,
            ev.dimension,
            ev.x,
            ev.z,
            ev.player || "",
            ev.timestamp || 0,
          ])
      : null;
    const collectionView = visibleCollectionPins
      ? Array.from(visibleCollectionPins).sort()
      : null;
    return JSON.stringify([
      dim,
      state.selectedUuid || "",
      state.selectedPinId || "",
      state.selectedDeathId || "",
      state.following ? 1 : 0,
      data?.spawn?.x || 0,
      data?.spawn?.z || 0,
      data?.tiles?.[dim] || null,
      state.tileSize,
      state.showDayNight ? [data?.worldTime ?? 0, data?.weather || "clear"] : null,
      state.showMist ? 1 : 0,
      state.showTerrain ? 1 : 0,
      state.showGrid ? 1 : 0,
      state.showTrails ? 1 : 0,
      state.showPins ? 1 : 0,
      state.showDeaths ? 1 : 0,
      state.showAreas ? 1 : 0,
      state.showOffline ? 1 : 0,
      state.showSnow ? 1 : 0,
      state.showElevation ? 1 : 0,
      state.showBiome ? 1 : 0,
      state.holidayMode ? 1 : 0,
      players,
      pins,
      offline,
      deaths,
      collectionView,
    ]);
  }

  function ingestSnapshot(snapshot, mode) {
    const canvasSigBefore = canvasStateSignature();
    state.data = snapshot;
    state.pins = Array.isArray(snapshot.pins) ? snapshot.pins : [];
    state.portalPairs = Array.isArray(snapshot.portalPairs) ? snapshot.portalPairs : [];
    state.offlinePlayers = Array.isArray(snapshot.offlinePlayers) ? snapshot.offlinePlayers : [];
    state.pinsEnabled = Boolean(dataSource.capabilities.pinsAlwaysEnabled) || Boolean(snapshot.pinsEnabled);
    state.activityEnabled = Boolean(dataSource.capabilities.activityAlwaysEnabled) || snapshot.activityEnabled !== false;
    state.activity = Array.isArray(snapshot.activity) ? snapshot.activity : [];
    state.leaderboards = snapshot.leaderboards || { playtime: [], distance: [], deaths: [] };
    tabFeedBtn.classList.toggle("hidden", !state.activityEnabled);
    if (!state.activityEnabled && state.sidebarTab === "feed") {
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
    if (mode === "demo") {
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
    if (pendingDemoTour && dataSource.capabilities.showTourBar) {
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
    if (pendingRoutePackParam !== null) {
      const rawParam = pendingRoutePackParam;
      pendingRoutePackParam = null;
      openRoutePackPreviewFromParam(rawParam);
    }
    if (!pendingCollections.length) applyPendingAtlasTarget();
    if (state.sidebarTab === "feed") {
      renderFeedPanel();
    }
    updateSelectedPlayerCard();
    updateSelectedPinCard();
    updateSelectedDeathCard();
    if (canvasStateSignature() !== canvasSigBefore) {
      mapRenderer.invalidate();
    }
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
    state.sidebarOpen = !embedded && Boolean(open);
    sidebarEl.classList.toggle("open", state.sidebarOpen);
    sidebarEl.inert = !state.sidebarOpen;
    sidebarEl.setAttribute("aria-hidden", String(!state.sidebarOpen));
    document.body.classList.toggle("sidebar-open", state.sidebarOpen);
    toggleSidebarBtn.classList.toggle("active", state.sidebarOpen);
    toggleSidebarBtn.setAttribute("aria-expanded", String(state.sidebarOpen));
    if (!state.sidebarOpen && sidebarEl.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    mapRenderer.invalidate();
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
      !dataSource.isDemo &&
      data &&
      data.mode === "live" &&
      data.holidayMode === true
    );
    const active = state.theme === "holiday" || (state.theme === "auto" && liveHoliday);
    if (active && !document.getElementById("holidayStyles")) {
      const link = document.createElement("link");
      link.id = "holidayStyles";
      link.rel = "stylesheet";
      link.href = "holiday.css";
      document.head.append(link);
    }
    const wasActive = state.holidayMode === true;
    const hadSnow = state.showSnow;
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
    if (wasActive !== active || state.showSnow !== hadSnow) {
      mapRenderer.invalidate();
    }
  }

  function setConnectionState(mode) {
    state.connectionState = mode;
    connectionPillEl.className = "conn-pill " + mode;
    if (mode === "replay") {
      connectionLabelEl.textContent = "REPLAY";
    } else if (mode === "live") {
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
    const showDemoChrome = Boolean(dataSource.capabilities.showDemoBanner);
    const hideDemoBtn = initialReplayRequested || (mode === "live" && !showDemoChrome);
    demoToggleBtn.classList.toggle("hidden", hideDemoBtn);
    demoToggleBtn.classList.toggle("active", showDemoChrome);
  }

  function resetModeViewState() {
    invalidateCommunityData({ resetThrottle: true });
    coverageAreaSelect.value = "";
    pendingAtlasTarget = null;
    resetCoverageData();
    clearSharedRoute();
    loadRouteDraft();
    resetCollections();
    state.trackedPlayers.clear();
    state.avatarCache.clear();
    state.tileCache.clear();
    tileVisualRevision++;
    terrainComposite = null;
    cachedRoutePaths = null;
    state.tileScaleCap = 16;
    state.renderCache = { dimTabs: "", sidebar: "", pins: "", activity: "", leaderboards: "" };
    clearSelection();
    state.consecutiveFailures = 0;
    syncDemoTourBar();
    mapRenderer.invalidate();
  }

  async function enterDemoMode() {
    if (initialReplayRequested || dataSource.isDemo) return;
    stopStatusSubscription();
    let demoModule;
    try {
      demoModule = await DataSource.loadDemoAdapter("map");
    } catch {
      showBanner("Demo Preview could not load. Check that shared/demo-adapter.js is available.");
      if (!dataSource.isDemo) startStatusSubscription();
      return;
    }
    if (dataSource.isDemo) return;
    dataSource = demoModule.createMapDemoAdapter();
    resetModeViewState();
    startStatusSubscription();
    refreshCollections();
  }

  function enterLiveMode() {
    if (!dataSource.isDemo) return;
    stopStatusSubscription();
    pendingDemoTour = false;
    dataSource = DataSource.createLiveMapAdapter();
    exitDemoPortalTour();
    resetModeViewState();
    startStatusSubscription();
    maybeRefreshCommunity({ allowConnecting: true });
    refreshCollections();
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
      mapRenderer.invalidate();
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
    mapRenderer.invalidate();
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

  function formatRelativeTime(ts, now = Date.now()) {
    return MapRenderer.formatRelativeTimeAt(ts, now);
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
            mapRenderer.invalidate();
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
    } else if (dataSource.capabilities.showDemoBanner) {
      showBanner("Demo Preview — simulated players & waypoints shown.", "Connect to Live", () => enterLiveMode());
    } else if (state.connectionState === "offline") {
      if (!state.data) {
        showBanner("Cannot reach /api/status on this host.", "Try Demo Mode", () => enterDemoMode());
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
    mapRenderer.invalidate();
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
    mapRenderer.invalidate();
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
    mapRenderer.invalidate();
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
        mapRenderer.invalidate();
      });
      pinCategoryChipsEl.appendChild(btn);
    }
  }

  function getAtlasResults(query) {
    return AtlasDomain.rankUnifiedAtlasResults({
      query,
      pins: state.pins,
      getCategoryLabel: (cat) => getPinCategory(cat).label,
      getDimLabel: (dim) => getDimMeta(dim).label,
    }).places;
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

  function compareAtlasDimensionGroups(a, b) {
    const rankA = Object.prototype.hasOwnProperty.call(ATLAS_DIM_RANK, a) ? ATLAS_DIM_RANK[a] : 50;
    const rankB = Object.prototype.hasOwnProperty.call(ATLAS_DIM_RANK, b) ? ATLAS_DIM_RANK[b] : 50;
    return rankA - rankB || a.localeCompare(b);
  }

  function compareAtlasItems(a, b) {
    return (b.score || 0) - (a.score || 0) ||
      a.title.localeCompare(b.title) ||
      a.dimensionGroup.localeCompare(b.dimensionGroup) ||
      a.id.localeCompare(b.id);
  }

  function getUnifiedAtlasResults(query) {
    const communityData = state.community.data;
    const communityEnabled = Boolean(
      isCommunityAvailable() && communityData?.enabled && communityData.mode === communityMode()
    );
    const ranked = AtlasDomain.rankUnifiedAtlasResults({
      query,
      pins: state.pins,
      collections: Array.isArray(collections) ? collections : [],
      events: communityEnabled && Array.isArray(communityData.events) ? communityData.events : [],
      communityEnabled,
      getCategoryLabel: (cat) => getPinCategory(cat).label,
      getDimLabel: (dim) => getDimMeta(dim).label,
    });

    const places = ranked.places.map((item) => ({
      key: `place:${item.id}`,
      kindKey: "place",
      kindGroup: ATLAS_KIND_LABELS.place,
      dimensionGroup: item.dimensionGroup,
      id: item.id,
      title: item.title,
      metadata: `${item.kind} · ${item.category} · ${item.dimension} · X ${Math.round(item.pin.x)}, Z ${Math.round(item.pin.z)}`,
      score: item.score,
      pin: item.pin,
    }));

    const collectionMatches = ranked.collections.map((item) => {
      const countLabel = `${item.memberCount} ${item.memberCount === 1 ? "place" : "places"}`;
      const metadata = item.dimensionGroup === "Other"
        ? `Collection · ${countLabel}`
        : `Collection · ${countLabel} · ${item.dimensionGroup}`;
      return {
        key: `collection:${item.id}`,
        kindKey: "collection",
        kindGroup: ATLAS_KIND_LABELS.collection,
        dimensionGroup: item.dimensionGroup,
        id: item.id,
        title: item.title,
        metadata,
        badgeText: "Collection",
        badgeClassName: "atlas-search-kind-badge",
        score: item.score,
        group: item.group,
      };
    });

    const events = ranked.events.map((item) => {
      const statusMeta = EVENT_STATUS_META[item.status] || EVENT_STATUS_META.scheduled;
      const recap = item.status === "ended" && item.event.recap ? item.event.recap : null;
      const metadata = item.isHunt
        ? `${item.statusLabel} · ${item.destinationText}`
        : `Event · ${item.statusLabel} · ${item.destinationText}`;
      return {
        key: `event:${item.id}`,
        kindKey: "event",
        kindGroup: ATLAS_KIND_LABELS.event,
        dimensionGroup: item.dimensionGroup,
        id: item.id,
        title: item.title,
        metadata,
        status: item.status,
        statusLabel: item.statusLabel,
        badgeText: item.statusLabel,
        badgeClassName: `event-status-badge ${statusMeta.className} atlas-search-kind-badge`,
        hasRecap: Boolean(recap),
        score: item.score,
        event: item.event,
      };
    });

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
    if (dataSource.isDemo) url.searchParams.set("demo", "1");
    return url.href;
  }

  function openCollectionView(collectionId) {
    if (dataSource.isDemo && !collections.length && typeof dataSource.getCollections === "function") {
      collections = dataSource.getCollections();
    }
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
  let collections = [];
  let selectedCollections = new Set();
  let visibleCollectionPins = null;
  let pendingCollections = [];
  let collectionRequest = null;
  let collectionRefreshAt = 0;
  let collectionSignature = "";
  let collectionEditor = null;

  function resetCollections() {
    const hadVisibleFilter = visibleCollectionPins !== null;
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
    if (hadVisibleFilter) mapRenderer.invalidate();
  }

  function inCollectionView(pin) {
    return visibleCollectionPins === null || visibleCollectionPins.has(pin.id);
  }

  function syncCollectionFilter() {
    const prevVisible = visibleCollectionPins ? JSON.stringify(Array.from(visibleCollectionPins).sort()) : null;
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
    const nextVisible = visibleCollectionPins ? JSON.stringify(Array.from(visibleCollectionPins).sort()) : null;
    if (nextVisible !== prevVisible) mapRenderer.invalidate();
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
    if (initialReplayRequested) return;
    if (collectionRequest || Date.now() < collectionRefreshAt) return;
    if (!dataSource.isDemo && !pendingCollections.length && state.sidebarTab !== "pins" && !selectedCollections.size
      && atlasSearchPanel.classList.contains("hidden")) return;
    const request = new AbortController();
    const requestDataSource = dataSource;
    collectionRequest = request;
    collectionRefreshAt = Date.now() + 5000;
    try {
      const response = await dataSource.fetchCollections(request.signal);
      if (!response.ok) throw new Error();
      const groups = await response.json();
      if (!request.signal.aborted && requestDataSource === dataSource) acceptCollections(groups);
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
        if (dataSource.isDemo) url.searchParams.set("demo", "1");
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
    const requestDataSource = dataSource;
    collectionSave.disabled = collectionDelete.disabled = true;
    showCollectionError("");
    try {
      let saved;
      let response;
      if (deleting && !dataSource.isDemo) {
        response = await fetch("/api/collections?id=" + encodeURIComponent(editor.id), { method: "DELETE" });
      } else {
        response = await dataSource.saveCollection({ id: editor.id || null, payload: record, deleting });
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not save collection.");
      if (!deleting) saved = data;
      if (requestDataSource !== dataSource) return;
      const next = collections.filter(group => group.id !== editor.id);
      if (saved) next.push(saved);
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
  const walkthrough = document.getElementById("communityWalkthrough");
  const walkthroughStart = document.getElementById("walkthroughStart");
  const walkthroughBack = document.getElementById("walkthroughBack");
  const walkthroughNext = document.getElementById("walkthroughNext");

  function getCommunityWalkthroughSteps() {
    return typeof dataSource.getWalkthroughSteps === "function" ? dataSource.getWalkthroughSteps() : [];
  }

  function getDataSourceTourStops() {
    return typeof dataSource.getTourStops === "function" ? dataSource.getTourStops() : [];
  }

  function resetCommunityWalkthrough() {
    state.community.walkthroughStep = -1;
    walkthrough.classList.add("hidden");
    walkthrough.querySelector(".community-walkthrough-start").classList.remove("hidden");
    walkthrough.querySelector(".community-walkthrough-active").classList.add("hidden");
    syncCommunityWalkthroughHighlight();
  }

  function syncCommunityWalkthroughHighlight(scroll = false) {
    const steps = getCommunityWalkthroughSteps();
    const step = steps[state.community.walkthroughStep];
    for (const card of communityBodyEl.querySelectorAll(".community-event-card")) {
      const selected = Boolean(dataSource.capabilities.showWalkthrough) && step?.eventId === card.dataset.eventId;
      card.classList.toggle("community-walkthrough-target", selected);
      if (selected && scroll) {
        const top = communityBodyEl.scrollTop + card.getBoundingClientRect().top
          - communityBodyEl.getBoundingClientRect().top - 4;
        communityBodyEl.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
      }
    }
  }

  function showWalkthroughStep(index) {
    if (!dataSource.capabilities.showWalkthrough || !state.community.open) return;
    const steps = getCommunityWalkthroughSteps();
    const step = steps[index];
    if (!step) {
      resetCommunityWalkthrough();
      walkthrough.classList.remove("hidden");
      walkthroughStart.focus({ preventScroll: true });
      return;
    }
    state.community.walkthroughStep = index;
    walkthrough.querySelector(".community-walkthrough-start").classList.add("hidden");
    walkthrough.querySelector(".community-walkthrough-active").classList.remove("hidden");
    const total = steps.length;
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

  function communityMode() {
    return dataSource.scopeKey === "demo" ? "demo" : "live";
  }

  function isCommunityAvailable() {
    const data = state.community.data;
    if (!data || !data.enabled || data.mode !== communityMode()) return false;
    return dataSource.isDemo || state.connectionState === "live";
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

  function getEventDestination(event) {
    const pins = Array.isArray(state.pins) ? state.pins : [];
    const pinMap = new Map(pins.map((pin) => [pin.id, pin]));
    return AtlasDomain.computeEventDestination(event, pinMap, {
      fallbackToStoredWhenEmpty: true,
    });
  }

  function describeEventDestination(event) {
    return AtlasDomain.describeEventDestination(getEventDestination(event), {
      formatDimName: (dim) => getDimMeta(dim).label,
      style: "public",
    });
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
      if (dataSource.isDemo) url.searchParams.set("demo", "1");
      url.hash = mapHash;
      return url.toString();
    } catch {
      const params = new URLSearchParams();
      params.set("event", eventId);
      if (dataSource.isDemo) params.set("demo", "1");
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
    if (!embedded) setCommunityOpen(true, false);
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
    walkthrough.classList.toggle("hidden", !dataSource.capabilities.showWalkthrough);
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
          tourHint.textContent = dataSource.isDemo ? "On a live server, join with /tour join <event ID>." : `Join in-game: /tour join ${event.id}`;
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
          if (typeof dataSource.downloadEventIcs === "function") {
            const calendarBtn = document.createElement("button");
            calendarBtn.type = "button";
            calendarBtn.className = "action-btn community-event-btn";
            calendarBtn.dataset.eventCalendar = event.id;
            calendarBtn.setAttribute("aria-label", calendarLabel);
            calendarBtn.textContent = "Add to calendar (.ics)";
            calendarBtn.addEventListener("click", () => dataSource.downloadEventIcs(event, buildEventShareUrl(event.id)));
            actions.appendChild(calendarBtn);
          } else {
            const calendarLink = document.createElement("a");
            calendarLink.className = "action-btn community-event-btn";
            calendarLink.href = dataSource.getEventIcsUrl(event.id);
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
    if (mode === "live" && (dataSource.isDemo || (state.connectionState !== "live" && state.connectionState !== "connecting"))) return;
    if (mode === "demo" && !dataSource.isDemo) return;
    state.community.data = normalizeCommunityData(payload, mode);
    syncHolidayMode();
    renderCommunity();
  }

  function applyDemoCommunity() {
    if (!dataSource.isDemo) return;
    if (!state.community.data || state.community.data.mode !== "demo") {
      if (typeof dataSource.getCommunityData === "function") {
        applyCommunityPayload(dataSource.getCommunityData(), "demo");
        return;
      }
      if (state.community.request) return;
      const request = new AbortController();
      const seq = ++state.community.seq;
      const requestDataSource = dataSource;
      state.community.request = request;
      Promise.resolve(dataSource.fetchCommunity(request.signal))
        .then((response) => {
          if (!response || !response.ok) throw new Error("Could not load community data.");
          return response.json();
        })
        .then((json) => {
          if (request.signal.aborted || seq !== state.community.seq || requestDataSource !== dataSource) return;
          if (state.community.request === request) state.community.request = null;
          applyCommunityPayload(json, "demo");
        })
        .catch(() => {
          if (seq === state.community.seq) invalidateCommunityData();
        });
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
    if (initialReplayRequested) return;
    if (dataSource.isDemo || document.hidden) return;
    if (state.community.request) return;
    const connecting = allowConnecting && state.connectionState === "connecting";
    if (state.connectionState !== "live" && !connecting) return;
    if (!state.data && !connecting) return;
    const now = Date.now();
    if (now - state.community.lastAttemptAt < COMMUNITY_REFRESH_MS) return;
    const request = new AbortController();
    const seq = ++state.community.seq;
    const requestDataSource = dataSource;
    state.community.request = request;
    state.community.lastAttemptAt = now;
    const timeout = setTimeout(() => request.abort(), 8000);
    try {
      const response = await dataSource.fetchCommunity(request.signal);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      if (request.signal.aborted || seq !== state.community.seq || requestDataSource !== dataSource
        || dataSource.isDemo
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
    if (!dataSource.isDemo) return;
    const link = event.target instanceof Element ? event.target.closest(".community-collection-link") : null;
    if (!link || !communityBodyEl.contains(link)) return;
    event.preventDefault();
    const id = link.dataset.communityCollection || "";
    if (!collections.length && typeof dataSource.getCollections === "function") collections = dataSource.getCollections();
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
  let customOverlays = [];
  const overlayEditor = document.getElementById("overlayEditor");
  const overlayInput = document.getElementById("overlayInput");
  const overlayStatus = document.getElementById("overlayStatus");
  document.getElementById("overlayEditBtn").addEventListener("click", () => {
    document.getElementById("overlayEditBtn").focus();
    overlayStatus.textContent = "";
    overlayInput.value = customOverlays.length ? JSON.stringify(customOverlays, null, 2) : "[]";
    overlayEditor.showModal();
  });
  document.getElementById("overlayForm").addEventListener("submit", event => {
    if (event.submitter?.value === "cancel") return;
    event.preventDefault();
    try {
      customOverlays = globalThis.McWebViewMapOverlays.parseOverlays(overlayInput.value);
      overlayStatus.textContent = "";
      overlayEditor.close();
      setLayersOpen(false);
      layersBtn.focus();
      mapRenderer.invalidate();
    } catch (error) {
      overlayStatus.textContent = error.message;
      overlayInput.focus();
    }
  });
  function drawCustomOverlays() {
    globalThis.McWebViewMapOverlays.drawOverlays(ctx, customOverlays, state.activeDimension, worldToScreen);
  }

  const posterStatus = document.getElementById("posterStatus");
  const poster2 = document.getElementById("posterExport2Btn");
  const poster4 = document.getElementById("posterExport4Btn");
  poster2.addEventListener("click", () => void savePoster(2));
  poster4.addEventListener("click", () => void savePoster(4));

  async function savePoster(scale) {
    if (poster2.disabled) return;
    poster2.disabled = poster4.disabled = true;
    posterStatus.textContent = "Preparing PNG…";
    try {
      const dimension = state.activeDimension;
      const width = Math.round(state.viewW);
      const height = Math.round(state.viewH);
      const zoom = state.camera.zoom;
      const route = routeVisible.checked ? routeLegs.flatMap(leg => {
        if (leg.kind !== "walk" || leg.from.dimension !== dimension) return [];
        return [worldToScreen(leg.from.x, leg.from.z), worldToScreen(leg.to.x, leg.to.z), null];
      }) : [];
      const tiles = state.showTerrain ? collectPosterTiles(width, height) : [];
      const blob = await globalThis.McWebViewMapPoster.renderToOffscreen({
        width, height, scale, dimension, zoom, route,
        paintTerrain: target => {
          target.imageSmoothingEnabled = zoom < 1.5;
          for (const tile of tiles) target.drawImage(tile.image, tile.x, tile.y, tile.size, tile.size);
        },
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "mc-webview-poster.png";
      document.body.append(link);
      try { link.click(); } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      posterStatus.textContent = "Poster downloaded.";
    } catch (error) {
      posterStatus.textContent = error.message || "Could not export poster.";
    } finally {
      poster2.disabled = poster4.disabled = false;
    }
  }

  function collectPosterTiles(width, height) {
    const dimension = state.activeDimension;
    const tiles = state.data?.tiles?.[dimension];
    if (!tiles) return [];
    const layer = getActiveTileLayer();
    const scale = getEffectiveTileScale(state.tileSize || 512);
    const blockSize = (state.tileSize || 512) * scale;
    const size = blockSize * state.camera.zoom;
    const a = screenToWorld(0, 0);
    const b = screenToWorld(width, height);
    const xs = clampTileSpan(Math.floor(a.x / blockSize), Math.floor(b.x / blockSize), MAX_VISIBLE_TILE_SPAN);
    const zs = clampTileSpan(Math.floor(a.z / blockSize), Math.floor(b.z / blockSize), MAX_VISIBLE_TILE_SPAN);
    if (!xs || !zs) return [];
    const groups = scale > 1 ? getSupertileGroups(tiles, scale) : null;
    const result = [];
    for (let rz = zs.min; rz <= zs.max; rz++) {
      for (let rx = xs.min; rx <= xs.max; rx++) {
        const rev = groups ? groups.get(rx + "," + rz)?.revision : tiles[rx + "," + rz];
        if (rev == null) continue;
        const image = state.tileCache.get(tileCacheKey(dimension, layer, scale, rx, rz, rev))?.img;
        if (image) result.push({ image, size, ...worldToScreen(rx * blockSize, rz * blockSize) });
      }
    }
    return result;
  }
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
  const routePackExportJsonBtn = document.getElementById("routePackExportJsonBtn");
  const routePackCopyLinkBtn = document.getElementById("routePackCopyLinkBtn");
  const routePackImportToggleBtn = document.getElementById("routePackImportToggleBtn");
  const routePackImportPanel = document.getElementById("routePackImportPanel");
  const routePackInput = document.getElementById("routePackInput");
  const routePackFileInput = document.getElementById("routePackFileInput");
  const routePackPreviewBtn = document.getElementById("routePackPreviewBtn");
  const routePackFeedback = document.getElementById("routePackFeedback");
  const routePackPreview = document.getElementById("routePackPreview");
  const routePackSummary = document.getElementById("routePackSummary");
  const routePackPreviewList = document.getElementById("routePackPreviewList");
  const routePackConflictMode = document.getElementById("routePackConflictMode");
  const routePackApplyBtn = document.getElementById("routePackApplyBtn");
  const routePackCancelBtn = document.getElementById("routePackCancelBtn");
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
  let selectedPackRouteIds = new Set();
  let pendingRoutePackPreview = null;
  let pendingRoutePackParam = null;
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

  function getValidPortalPairs() {
    if (!Array.isArray(state.portalPairs)) return [];
    const validPairs = [];
    for (const rawPair of state.portalPairs) {
      const valid = validPortalPair(rawPair);
      if (valid) validPairs.push(valid);
    }
    return validPairs;
  }

  function isHubRouteDimension(dim) {
    return dim === "minecraft:overworld" || dim === "minecraft:the_nether";
  }

  function isSameDimHubLeg(leg, from, to) {
    return leg?.kind === "walk"
      && Boolean(from) && Boolean(to)
      && isHubRouteDimension(from.dimension)
      && from.dimension === to.dimension;
  }

  function isEligibleHubRouteLeg(leg, from, to) {
    if (!from || !to) return false;
    return isOpenOverworldNetherLeg(leg, from, to) || isSameDimHubLeg(leg, from, to);
  }

  function isOpenOverworldNetherLeg(leg, from, to) {
    if (leg?.kind !== "open" || !from || !to) return false;
    return AtlasDomain.isOpenOverworldNetherDimensions(from.dimension, to.dimension);
  }

  function evaluateLegCoverage(from, to, checkedTiles) {
    const size = state.tileSize / ROUTE_GRID;
    if (!Number.isInteger(size) || size < 1 || size > 128) return "unverified";
    const spans = traceRouteLeg(from, to);
    if (!spans.length) return "charted";
    const dim = from.dimension;
    const layers = getRouteTileLayerOrder();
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
        if (rev === undefined || rev === null) {
          checkedTiles.set(cacheRegionKey, { status: "missing" });
        } else {
          const found = getCachedRegionTile(dim, rx, rz, rev, layers);
          if (!found) {
            checkedTiles.set(cacheRegionKey, { status: "unloaded" });
          } else {
            const mask = routeMask(found.entry.img, size, found.scale, found.subX, found.subZ);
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

  function formatHubPathCoverage(walkingLegCoverages) {
    const gapLegs = [];
    const unverifiedLegs = [];
    for (const leg of walkingLegCoverages) {
      const label = `${leg.from?.name || "Start"} → ${leg.to?.name || "Stop"}`;
      if (leg.coverage === "gap") gapLegs.push(label);
      else if (leg.coverage === "unverified") unverifiedLegs.push(label);
    }
    if (gapLegs.length) {
      const extra = unverifiedLegs.length
        ? ` (unverified ${unverifiedLegs.join(", ")})`
        : "";
      return {
        text: `Coverage: Known gap on ${gapLegs.join(", ")}${extra}`,
        hasGap: true,
      };
    }
    if (unverifiedLegs.length) {
      return {
        text: `Coverage: Unverified (tile not loaded in current view) on ${unverifiedLegs.join(", ")}`,
        hasGap: false,
      };
    }
    return {
      text: "Coverage: Charted on loaded tiles",
      hasGap: false,
    };
  }

  function getPortalCrossingCandidates(from, to, { sameDimension = false } = {}) {
    if (!Array.isArray(state.portalPairs) || !from || !to) return [];
    const validPairs = getValidPortalPairs();
    if (!validPairs.length) return [];
    const checkedTiles = new Map();
    return AtlasDomain.rankPortalHubPaths(from, to, validPairs, {
      maxHops: 3,
      maxResults: 6,
      requireShorterThanDirect: sameDimension,
    }).map((candidate) => {
      const walkingLegCoverages = candidate.walkingLegs.map((wLeg) => ({
        ...wLeg,
        coverage: evaluateLegCoverage(wLeg.from, wLeg.to, checkedTiles),
      }));
      return {
        ...candidate,
        pairId: candidate.pathId,
        walkingLegCoverages,
        leg1Coverage: walkingLegCoverages[0]?.coverage || "charted",
        leg2Coverage: walkingLegCoverages[walkingLegCoverages.length - 1]?.coverage || "charted",
      };
    });
  }

  function canSuggestHubCrossing(leg, from, to) {
    if (isOpenOverworldNetherLeg(leg, from, to)) return true;
    if (!isSameDimHubLeg(leg, from, to)) return false;
    return AtlasDomain.rankPortalHubPaths(from, to, getValidPortalPairs(), {
      maxHops: 3,
      maxResults: 1,
      requireShorterThanDirect: true,
    }).length > 0;
  }

  function choosePortalCrossing(legIndex, expectedFromId, expectedToId, pathId) {
    const fromId = routeIds[legIndex - 1];
    const toId = routeIds[legIndex];
    const pins = new Map(state.pins.map(p => [p.id, p]));
    const from = pins.get(fromId) || null;
    const to = pins.get(toId) || null;
    const leg = routeLegs[legIndex - 1];
    if (fromId !== expectedFromId || toId !== expectedToId || !isEligibleHubRouteLeg(leg, from, to)) {
      openCrossingLeg = null;
      syncRoute();
      routeStatus.textContent = "Route leg changed. Reopen portal crossing suggestions to try again.";
      return;
    }
    const sameDimension = from.dimension === to.dimension;
    const candidate = getPortalCrossingCandidates(from, to, { sameDimension })
      .find(item => item.pathId === String(pathId));
    if (!candidate || !candidate.pairs.every(step => Boolean(validPortalPair(step.pair)))) {
      syncRoute();
      routeStatus.textContent = "Selected portal path is no longer available.";
      return;
    }
    const { stopsToInsert } = candidate;
    if (routeIds.length + stopsToInsert.length > ROUTE_STOP_LIMIT) {
      syncRoute();
      routeStatus.textContent = `Cannot insert portal path: would exceed the ${ROUTE_STOP_LIMIT}-stop limit (${routeIds.length}/${ROUTE_STOP_LIMIT} stops). Remove stops first.`;
      return;
    }
    routeIds.splice(legIndex, 0, ...stopsToInsert);
    openCrossingLeg = null;
    saveRouteDraft();
    syncRoute();
    const chain = candidate.pairs.map(step => `${step.entrance.name} → ${step.exit.name}`).join(", ");
    routeStatus.textContent = `Inserted portal ${candidate.hops === 1 ? "crossing" : "hub path"}: ${chain}.`;
    const focusIndex = legIndex + stopsToInsert.length;
    const target = routeStopList.children[focusIndex]?.querySelector(".route-stop-name:not(:disabled)")
      || routeStopList.children[legIndex]?.querySelector(".route-stop-name:not(:disabled)")
      || routeSearch;
    target?.focus({ preventScroll: true });
  }

  function renderCrossingChooser(legIndex, from, to, sameDimension = false) {
    const panel = document.createElement("div");
    panel.className = "route-crossing-chooser";
    panel.dataset.crossingPanel = String(legIndex);

    const head = document.createElement("div");
    head.className = "route-crossing-head";
    const title = document.createElement("strong");
    title.textContent = sameDimension ? "Portal hub route options" : "Portal crossing options";
    const closeBtn = routeAction("Close", () => {
      openCrossingLeg = null;
      syncRoute();
      const toggle = routeStopList.children[legIndex]?.querySelector(".route-crossing-toggle");
      (toggle || routeStopList.children[legIndex]?.querySelector(".route-stop-name:not(:disabled)") || routeSearch)?.focus({ preventScroll: true });
    });
    closeBtn.dataset.routeFocus = legIndex + ":crossing-close";
    closeBtn.setAttribute("aria-label", sameDimension ? "Close portal hub route options" : "Close portal crossing options");
    head.append(title, closeBtn);
    panel.appendChild(head);

    const disclaimer = document.createElement("p");
    disclaimer.className = "route-crossing-disclaimer";
    disclaimer.textContent = "Straight-line estimates only — cannot establish passable terrain.";
    panel.appendChild(disclaimer);

    const candidates = getPortalCrossingCandidates(from, to, { sameDimension });
    if (!candidates.length) {
      const empty = document.createElement("p");
      empty.className = "route-crossing-empty";
      empty.textContent = sameDimension
        ? "No shorter confirmed portal hub routes available."
        : "No confirmed portal pairs available.";
      panel.appendChild(empty);
      return panel;
    }

    const anyExceedsLimit = candidates.some(c => routeIds.length + c.stopsToInsert.length > ROUTE_STOP_LIMIT);
    if (anyExceedsLimit) {
      const warning = document.createElement("p");
      warning.className = "route-crossing-limit-warning";
      warning.textContent = `Cannot insert portal path: would exceed the ${ROUTE_STOP_LIMIT}-stop limit (${routeIds.length}/${ROUTE_STOP_LIMIT} stops). Remove stops first.`;
      panel.appendChild(warning);
    }

    const list = document.createElement("ul");
    list.className = "route-crossing-list";

    for (const candidate of candidates) {
      const { pathId, hops, pairs, walkingLegCoverages, combinedDist, stopsToInsert } = candidate;
      const item = document.createElement("li");
      item.className = "route-crossing-option";
      item.dataset.pairId = pathId;
      item.dataset.pathId = pathId;

      const titleEl = document.createElement("div");
      titleEl.className = "route-crossing-title";
      const hopChain = pairs.map(step => `${step.entrance.name} → ${step.exit.name}`).join(", ");
      titleEl.textContent = `${hops} ${hops === 1 ? "hop" : "hops"}: ${hopChain} · ${Math.round(combinedDist).toLocaleString()} blocks total`;

      const dimEl = document.createElement("div");
      dimEl.className = "route-crossing-dim";
      const dimSequence = [getDimMeta(from.dimension).label];
      for (const step of pairs) {
        const last = dimSequence[dimSequence.length - 1];
        dimSequence.push(last === "Overworld" ? "The Nether" : "Overworld");
      }
      dimEl.textContent = dimSequence.join(" → ");

      const legsList = document.createElement("ul");
      legsList.className = "route-crossing-leg-list";
      for (const wLeg of walkingLegCoverages) {
        const legRow = document.createElement("li");
        legRow.className = "route-crossing-leg-row";
        const dimLabel = getDimMeta(wLeg.dimension).label;
        const covTag = wLeg.coverage === "gap"
          ? " · gap"
          : (wLeg.coverage === "unverified" ? " · unverified" : "");
        legRow.textContent = `${wLeg.from?.name || "Start"} → ${wLeg.to?.name || "Stop"}: ${Math.round(wLeg.distance).toLocaleString()} blocks (${dimLabel})${covTag}`;
        legsList.appendChild(legRow);
      }

      const coverage = formatHubPathCoverage(walkingLegCoverages);
      const gapEl = document.createElement("div");
      gapEl.className = "route-crossing-gap" + (coverage.hasGap ? " has-gap" : "");
      gapEl.textContent = coverage.text;

      const exceedsLimit = routeIds.length + stopsToInsert.length > ROUTE_STOP_LIMIT;
      const chooseBtn = routeAction("Choose path", () => {
        choosePortalCrossing(legIndex, from.id, to.id, pathId);
      }, exceedsLimit);
      chooseBtn.classList.add("route-crossing-choose");
      chooseBtn.dataset.choosePair = pathId;
      chooseBtn.dataset.choosePath = pathId;
      chooseBtn.dataset.routeFocus = `${legIndex}:choose:${pathId}`;

      item.append(titleEl, dimEl, legsList, gapEl, chooseBtn);
      list.appendChild(item);
    }

    panel.appendChild(list);
    return panel;
  }

  function routeModeKey() {
    return dataSource.scopeKey === "demo" ? "demo" : "live";
  }

  function routeStorageKey() {
    return "mcwebview_route_v1_" + routeModeKey();
  }

  function routeLibraryStorageKey() {
    return "mcwebview_route_library_v1_" + routeModeKey();
  }

  function makeRouteEntryId() {
    return "rt-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
  }

  function makeUniqueRouteName(base = "Route") {
    return AtlasDomain.makeUniqueRouteName(savedRoutes, base);
  }

  function makeUniqueCopyName(name) {
    return AtlasDomain.makeUniqueCopyName(savedRoutes, name);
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
    routeLibraryScopeNote.textContent = dataSource.isDemo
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
    if (initialReplayRequested) return { ok: true, value: null };
    try {
      const raw = localStorage.getItem(key);
      return { ok: true, value: raw ? JSON.parse(raw) : null };
    } catch {
      routeStorageUnavailable = true;
      return { ok: false, value: null };
    }
  }

  function writeRouteStorageJson(key, value) {
    if (initialReplayRequested) return true;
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
    if (embedded) return;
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
    selectedPackRouteIds.clear();
    clearRoutePackPreview();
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
    if (embedded || sharedRoute) return;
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
    selectedPackRouteIds.delete(entry.id);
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

  function pruneSelectedPackRouteIds() {
    const validIds = new Set(savedRoutes.map(r => r.id));
    for (const id of Array.from(selectedPackRouteIds)) {
      if (!validIds.has(id)) selectedPackRouteIds.delete(id);
    }
  }

  function syncRoutePackButtons() {
    pruneSelectedPackRouteIds();
    const hasRoutes = savedRoutes.length > 0;
    const count = selectedPackRouteIds.size;
    if (routePackExportJsonBtn) {
      routePackExportJsonBtn.disabled = !hasRoutes;
      routePackExportJsonBtn.textContent = count > 0 ? `Export JSON (${count})` : "Export JSON";
    }
    if (routePackCopyLinkBtn) {
      routePackCopyLinkBtn.disabled = !hasRoutes;
      routePackCopyLinkBtn.textContent = count > 0 ? `Copy pack link (${count})` : "Copy pack link";
    }
  }

  function setRoutePackImportOpen(open) {
    if (!routePackImportPanel || !routePackImportToggleBtn) return;
    routePackImportPanel.classList.toggle("hidden", !open);
    routePackImportToggleBtn.setAttribute("aria-expanded", String(open));
  }

  function clearRoutePackPreview() {
    pendingRoutePackPreview = null;
    if (routePackPreview) routePackPreview.classList.add("hidden");
    if (routePackSummary) routePackSummary.textContent = "";
    if (routePackPreviewList) routePackPreviewList.replaceChildren();
    if (routePackFeedback) routePackFeedback.textContent = "";
  }

  function renderRoutePackPreview(res) {
    if (!routePackPreview || !routePackSummary || !routePackPreviewList) return;
    const parts = [`${res.routes.length} ${res.routes.length === 1 ? "route" : "routes"} in pack`];
    if (res.collisionCount > 0) {
      parts.push(`${res.collisionCount} name ${res.collisionCount === 1 ? "collision" : "collisions"}`);
    }
    if (res.totalMissingStops > 0) {
      parts.push(`${res.totalMissingStops} missing ${res.totalMissingStops === 1 ? "stop" : "stops"}`);
    }
    routePackSummary.textContent = parts.join(" · ");
    const rows = res.routes.map(route => {
      const li = document.createElement("li");
      const meta = [`${route.stopCount} ${route.stopCount === 1 ? "stop" : "stops"}`];
      if (route.nameCollision) meta.push("name exists");
      if (route.missingStopCount > 0) {
        meta.push(`${route.missingStopCount} missing in world`);
      }
      li.textContent = `${route.name} — ${meta.join(" · ")}`;
      return li;
    });
    routePackPreviewList.replaceChildren(...rows);
    routePackPreview.classList.remove("hidden");
  }

  function runRoutePackPreview(rawText) {
    const res = AtlasDomain.parseRoutePackInput(rawText, {
      existingRoutes: savedRoutes,
      pinIds: state.pins.map(p => p.id),
    });
    if (!res.ok) {
      clearRoutePackPreview();
      if (routePackFeedback) routePackFeedback.textContent = res.error;
      return false;
    }
    pendingRoutePackPreview = res;
    renderRoutePackPreview(res);
    if (routePackFeedback) {
      routePackFeedback.textContent = "Preview ready. Review the routes below before importing.";
    }
    return true;
  }

  function openRoutePackPreviewFromParam(rawParam) {
    if (typeof rawParam !== "string" || !rawParam) return;
    setRouteOpen(true, false);
    setRoutePackImportOpen(true);
    const queryStr = `?atlas=1&routePack=${encodeURIComponent(rawParam)}`;
    if (routePackInput) routePackInput.value = queryStr;
    runRoutePackPreview(queryStr);
  }

  function renderRouteLibrary() {
    if (!routeLibraryList || !routeLibraryCount) return;
    routeLibraryCount.textContent = String(savedRoutes.length);
    updateRouteLibraryScopeNote();
    syncRoutePackButtons();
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

      const rowHead = document.createElement("div");
      rowHead.className = "route-library-row-head";
      const selectBox = document.createElement("input");
      selectBox.type = "checkbox";
      selectBox.className = "route-library-select";
      selectBox.checked = selectedPackRouteIds.has(entry.id);
      selectBox.setAttribute("aria-label", `Select ${entry.name} for pack export`);
      selectBox.addEventListener("change", () => {
        if (selectBox.checked) selectedPackRouteIds.add(entry.id);
        else selectedPackRouteIds.delete(entry.id);
        syncRoutePackButtons();
      });

      const openBtn = routeAction(entry.name, () => openSavedRoute(entry));
      openBtn.classList.add("route-library-open");
      openBtn.setAttribute("aria-pressed", String(isActive));
      rowHead.append(selectBox, openBtn);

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
      row.append(rowHead, meta, actions);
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

  function routeMask(image, chunksPerTile, scale = 1, subX = 0, subZ = 0) {
    let cache = routeMaskCache.get(image);
    if (!(cache instanceof Map)) {
      cache = new Map();
      routeMaskCache.set(image, cache);
    }
    const key = `${chunksPerTile}|${scale}|${subX}|${subZ}`;
    if (cache.has(key)) return cache.get(key);
    let data = null;
    try {
      routeMaskCanvas ||= document.createElement("canvas");
      if (routeMaskCanvas.width !== chunksPerTile || routeMaskCanvas.height !== chunksPerTile) {
        routeMaskCanvas.width = routeMaskCanvas.height = chunksPerTile;
      }
      const mask = routeMaskCanvas.getContext("2d", {willReadFrequently: true});
      mask.imageSmoothingEnabled = false;
      mask.clearRect(0, 0, chunksPerTile, chunksPerTile);
      const iw = image.naturalWidth || image.width || 0;
      const ih = image.naturalHeight || image.height || 0;
      const sw = iw / scale;
      const sh = ih / scale;
      const sx = subX * sw;
      const sz = subZ * sh;
      if (iw > 0 && ih > 0) {
        mask.drawImage(image, sx, sz, sw, sh, 0, 0, chunksPerTile, chunksPerTile);
        data = mask.getImageData(0, 0, chunksPerTile, chunksPerTile).data;
      }
    } catch {
      // Unknown coverage stays dashed if a tile cannot be sampled.
    }
    cache.set(key, data);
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
      let mask = null;
      if (rev !== undefined && rev !== null) {
        const found = getCachedRegionTile(dim, rx, rz, rev, getRouteTileLayerOrder());
        mask = found ? routeMask(found.entry.img, size, found.scale, found.subX, found.subZ) : null;
      }
      checkedTiles.set(region, mask);
    }
    const mask = checkedTiles.get(region);
    const x = cell.x - rx * size;
    const z = cell.z - rz * size;
    return Boolean(mask?.[(z * size + x) * 4 + 3]);
  }

  function drawRoute(width, height) {
    if (!routeVisible.checked || !routeStops.length) return;
    const dim = state.activeDimension;
    const camera = state.camera;
    const key = [dim, width, height, camera.x, camera.z, camera.zoom, state.tileSize,
      getActiveTileLayer(), routeGeometryKey, tileVisualRevision];
    const tiles = state.data?.tiles?.[dim];
    if (!cachedRoutePaths || cachedRoutePaths.tiles !== tiles
      || key.some((value, i) => value !== cachedRoutePaths.key[i])) {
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
      cachedRoutePaths = { key, tiles, charted, uncharted };
    }
    const { charted, uncharted } = cachedRoutePaths;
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
    const nextLegs = stops.slice(1).map((to, i) => {
      const from = stops[i];
      if (matchingPortalPair(routeIds[i], routeIds[i + 1])) {
        return {kind: from && to && confirmedPortal(from)?.id === to.id ? "portal" : "broken"};
      }
      if (!from || !to || from.dimension !== to.dimension) return {kind: "open"};
      return {kind: "walk", from, to, distance: Math.hypot(to.x - from.x, to.z - from.z), spans: traceRouteLeg(from, to)};
    });
    const validPairs = getValidPortalPairs();
    if (openCrossingLeg) {
      const idx = openCrossingLeg.index;
      const from = idx > 0 ? stops[idx - 1] : null;
      const to = idx < stops.length ? stops[idx] : null;
      const leg = idx > 0 ? nextLegs[idx - 1] : null;
      const matchesIds = idx > 0 && idx < routeIds.length
        && routeIds[idx - 1] === openCrossingLeg.fromId
        && routeIds[idx] === openCrossingLeg.toId;
      const isValidCrossing = matchesIds && from && to
        && (isOpenOverworldNetherLeg(leg, from, to)
          || (isSameDimHubLeg(leg, from, to) && canSuggestHubCrossing(leg, from, to)));
      if (!isValidCrossing) {
        openCrossingLeg = null;
      }
    }
    const validPairsSnapshot = validPairs.map(({ pair, ow, nether }) => [
      pair.id,
      ow.id, ow.name, ow.x, ow.z, ow.dimension,
      nether.id, nether.name, nether.x, nether.z, nether.dimension,
    ]);
    let crossingKey = null;
    if (openCrossingLeg) {
      const from = stops[openCrossingLeg.index - 1];
      const to = stops[openCrossingLeg.index];
      const sameDimension = from.dimension === to.dimension;
      const coverageSnap = getPortalCrossingCandidates(from, to, { sameDimension })
        .map(c => [c.pathId, c.walkingLegCoverages.map(w => w.coverage)]);
      crossingKey = [
        openCrossingLeg.index,
        openCrossingLeg.fromId,
        openCrossingLeg.toId,
        getActiveTileLayer(),
        validPairsSnapshot,
        coverageSnap,
      ];
    }
    const key = JSON.stringify([stops.map((pin, index) => pin
      ? [pin.id, pin.name, pin.dimension, pin.category, pin.radius, pin.x, pin.y, pin.z] : [routeIds[index]]),
    routeIds.map(id => portalRecord(id)),
    validPairsSnapshot,
    crossingKey,
    routeVisible.checked]);
    if (key !== routeGeometryKey) {
      routeGeometryKey = key;
      routeStops = stops;
      routeLegs = nextLegs;
      mapRenderer.invalidate();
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
      const stats = AtlasDomain.measureRouteLegs(routeLegs);
      const measurements = [];
      if (stats.elevationLegs) {
        const partial = stats.elevationLegs < stats.walkingLegs ? " (known stops)" : "";
        measurements.push(`Elevation at stops +${stats.ascent.toLocaleString()} / −${stats.descent.toLocaleString()} blocks${partial}`);
      }
      if (stats.equivalentLegs) {
        const partial = stats.equivalentLegs < stats.walkingLegs ? " (Overworld and Nether legs only)" : "";
        measurements.push(`${Math.round(stats.equivalentDistance).toLocaleString()} Overworld-equivalent blocks${partial}`);
      }
      document.getElementById("routeMeasurements").textContent = measurements.join(" · ");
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
    const sameDimension = isSameDimHubLeg(leg, fromPin, pin);
    const canSuggestCrossing = canSuggestHubCrossing(leg, fromPin, pin);
    const isCrossingOpen = Boolean(
      canSuggestCrossing
      && openCrossingLeg
      && openCrossingLeg.index === index
      && openCrossingLeg.fromId === fromPin.id
      && openCrossingLeg.toId === pin.id
    );
    if (canSuggestCrossing) {
      const toggleLabel = sameDimension
        ? (isCrossingOpen ? "Hide hub route suggestions" : "Suggest portal hub route")
        : (isCrossingOpen ? "Hide portal suggestions" : "Suggest portal crossing");
      const suggestBtn = routeAction(
        toggleLabel,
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
      row.appendChild(renderCrossingChooser(index, fromPin, pin, sameDimension));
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
    if (open && embedded) return;
    if (open && state.community.open) setCommunityOpen(false, false);
    if (open && coverageOpen()) setCoverageOpen(false, false);
    routePanel.classList.toggle("hidden", !open);
    routeBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      syncRoute();
      if (focusButton) routeSearch.focus();
    } else if (focusButton) routeBtn.focus({preventScroll: true});
  }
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
  let pendingDemoTour = !embedded && initialDemoRequested && new URLSearchParams(window.location.search).get("tour") === "1";

  function syncDemoTourBar() {
    const show = Boolean(dataSource.capabilities.showTourBar);
    demoTourBar.classList.toggle("hidden", !show);
    const active = show && demoTourStep >= 0;
    demoTourStartWrap.classList.toggle("hidden", active);
    demoTourActiveWrap.classList.toggle("hidden", !active);
    if (!active) return;
    const stops = getDataSourceTourStops();
    const stop = state.pins.find(pin => pin.id === stops[demoTourStep]);
    demoTourStepLabel.textContent = `Stop ${demoTourStep + 1} of ${stops.length} · ${stop ? stop.name : "Landmark"}`;
    demoTourPrevBtn.disabled = demoTourStep === 0;
    demoTourNextBtn.disabled = demoTourStep >= stops.length - 1;
  }

  function startDemoPortalTour() {
    if (!dataSource.capabilities.showTourBar) return;
    if (!collections.length && typeof dataSource.getCollections === "function") {
      collections = dataSource.getCollections();
    }
    const stops = getDataSourceTourStops();
    if (!stops.length) return;
    selectedCollections = new Set(["demo-portal-tour"]);
    syncCollectionFilter();
    sharedRoute = true;
    openCrossingLeg = null;
    routeIds = [...stops];
    routeVisible.checked = true;
    sharedRouteControls.classList.add("hidden");
    demoTourStep = 0;
    renderRouteLibrary();
    syncRoute();
    setRouteOpen(true, false);
    focusPin(stops[0], true);
    syncDemoTourBar();
  }

  function stepDemoPortalTour(delta) {
    if (demoTourStep < 0) return;
    const stops = getDataSourceTourStops();
    demoTourStep = Math.max(0, Math.min(stops.length - 1, demoTourStep + delta));
    focusPin(stops[demoTourStep], true);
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
  routeVisible.addEventListener("change", () => {
    saveRouteDraft();
    syncRoute();
    mapRenderer.invalidate();
  });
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

  routePackExportJsonBtn?.addEventListener("click", () => {
    const selectedIds = selectedPackRouteIds.size > 0 ? selectedPackRouteIds : undefined;
    const res = AtlasDomain.serializeRoutePack(savedRoutes, { selectedIds });
    if (!res.ok) {
      setRouteLibraryStatus(res.error);
      return;
    }
    const blob = new Blob([res.json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "mcwebview-route-pack.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setRouteLibraryStatus(`Exported ${res.pack.routes.length} ${res.pack.routes.length === 1 ? "route" : "routes"} as JSON.`);
  });

  routePackCopyLinkBtn?.addEventListener("click", () => {
    const selectedIds = selectedPackRouteIds.size > 0 ? selectedPackRouteIds : undefined;
    const res = AtlasDomain.encodeRoutePackShareUrl(window.location.href, savedRoutes, {
      selectedIds,
      demoMode: dataSource.isDemo,
    });
    if (!res.ok) {
      setRouteLibraryStatus(res.error);
      return;
    }
    copyTextWithFeedback(res.url, "Copy route pack link", () => {
      setRouteLibraryStatus(`Copied pack link (${res.count} ${res.count === 1 ? "route" : "routes"}).`);
    });
  });

  routePackImportToggleBtn?.addEventListener("click", () => {
    const open = Boolean(routePackImportPanel?.classList.contains("hidden"));
    setRoutePackImportOpen(open);
    if (open) {
      routePackInput?.focus();
    } else {
      clearRoutePackPreview();
    }
  });

  routePackFileInput?.addEventListener("change", async () => {
    const file = routePackFileInput.files?.[0];
    if (!file) return;
    if (file.size > AtlasDomain.ROUTE_PACK_MAX_BYTES) {
      clearRoutePackPreview();
      if (routePackFeedback) {
        routePackFeedback.textContent = `File exceeds maximum route pack size (${AtlasDomain.ROUTE_PACK_MAX_BYTES} bytes).`;
      }
      routePackFileInput.value = "";
      return;
    }
    try {
      const text = await file.text();
      if (routePackInput) routePackInput.value = text;
      runRoutePackPreview(text);
    } catch {
      clearRoutePackPreview();
      if (routePackFeedback) routePackFeedback.textContent = "Could not read selected file.";
    } finally {
      routePackFileInput.value = "";
    }
  });

  routePackPreviewBtn?.addEventListener("click", () => {
    runRoutePackPreview(routePackInput?.value || "");
  });

  routePackApplyBtn?.addEventListener("click", () => {
    if (!pendingRoutePackPreview?.ok) return;
    const conflictMode = routePackConflictMode?.value === "skip-duplicates" ? "skip-duplicates" : "keep-both";
    const merged = AtlasDomain.applyRoutePackImport(savedRoutes, pendingRoutePackPreview.routes, {
      conflictMode,
      limit: ROUTE_LIBRARY_LIMIT,
      now: Date.now(),
      makeId: makeRouteEntryId,
    });
    savedRoutes = merged.routes;
    saveRouteLibrary();
    renderRouteLibrary();
    const parts = [`Imported ${merged.importedCount} ${merged.importedCount === 1 ? "route" : "routes"}`];
    if (merged.skippedDuplicates > 0) parts.push(`${merged.skippedDuplicates} skipped as duplicate`);
    if (merged.skippedCapacity > 0) parts.push(`${merged.skippedCapacity} skipped at ${ROUTE_LIBRARY_LIMIT}-route limit`);
    setRouteLibraryStatus(parts.join(" · ") + ".");
    clearRoutePackPreview();
    if (routePackInput) routePackInput.value = "";
    setRoutePackImportOpen(false);
    routePackImportToggleBtn?.focus({ preventScroll: true });
  });

  routePackCancelBtn?.addEventListener("click", () => {
    clearRoutePackPreview();
    if (routePackInput) routePackInput.value = "";
    setRoutePackImportOpen(false);
    routePackImportToggleBtn?.focus({ preventScroll: true });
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
    const hadOverlay = coverage.overlay !== null;
    clearTimeout(coverage.timer);
    coverage.request?.abort();
    coverage.request = null;
    coverage.key = "";
    coverage.overlay = null;
    if (hadOverlay) mapRenderer.invalidate();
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
    const key = [dataSource.scopeKey, dim, area?.id, area?.name, area?.x, area?.z, area?.radius,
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
    const requestDataSource = dataSource;
    state.coverage.request = request;
    const { minRx, maxRx, minRz, maxRz } = bounds;
    try {
      const response = await dataSource.fetchCoverage({ dim, minRx, maxRx, minRz, maxRz }, request.signal);
      if (requestDataSource !== dataSource) return;
      if (response.status === 404) throw new Error("Terrain rendering is disabled.");
      if (!response.ok) throw new Error("Could not load coverage (HTTP " + response.status + ").");
      const payload = await response.json();
      if (!request.signal.aborted && requestDataSource === dataSource) {
        applyCoveragePayload(payload, dim, tileSize, area, bounds);
      }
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
    mapRenderer.invalidate();
    const label = getDimMeta(dim).label + (area ? " · " + area.name : "");
    const queueCount = payload.queueTruncated ? "at least " + queuedCount : queuedCount;
    coverageSummaryEl.textContent = label + " · " + renderedCount + " of " + total + " tiles rendered"
      + (dataSource.isDemo ? "" : " · " + queueCount + " with known queued chunks")
      + " · " + gapCount + " with no map data or known queue.";
    const notes = [];
    if (!payload.hasRenderedTiles) notes.push("No rendered tiles in this dimension.");
    if (clipped) notes.push("Showing the centre 16 × 16 tiles. Zoom in for a closer view.");
    if (payload.queueTruncated) notes.push("Queue coverage is incomplete.");
    if (dataSource.isDemo) notes.push("Queue positions are unavailable in Demo Preview.");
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
    mapRenderer.invalidate();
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
    mapRenderer.invalidate();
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
      ? `empty|${dataSource.scopeKey}`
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
          ${dataSource.capabilities.allowEmptyDemoButton ? '<button id="emptyDemoBtn" class="empty-demo-btn" type="button">Preview with Demo Players</button>' : ""}
        </div>
      `;
      const btn = document.getElementById("emptyDemoBtn");
      if (btn) btn.addEventListener("click", () => enterDemoMode());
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
    mapRenderer.invalidate();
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
    mapRenderer.invalidate();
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
    mapRenderer.invalidate();
  }

  function getVisibleDimensionDeaths(dimId = state.activeDimension, now = Date.now()) {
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
    mapRenderer.invalidate();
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

    const requestDataSource = dataSource;
    state.modal.submitting = true;
    pinModalSaveBtn.disabled = true;
    pinModalSaveBtn.textContent = "Saving…";
    pinModalErrorEl.classList.add("hidden");

    try {
      const isEdit = state.modal.mode === "edit" && state.modal.pinId;
      const res = await dataSource.savePin({ id: isEdit ? state.modal.pinId : null, payload });
      if (requestDataSource !== dataSource) return;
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
      requestStatusRefresh();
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
    const requestDataSource = dataSource;
    pinCardDeleteBtn.disabled = true;
    pinCardDeleteBtn.textContent = "Deleting…";
    try {
      const res = await dataSource.deletePin(pinId);
      if (requestDataSource !== dataSource) return;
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
      requestStatusRefresh();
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

  // Coordinate Conversion (shared renderer owns projection and active viewport)
  function worldToScreen(wx, wz) {
    return mapRenderer.worldToScreen(wx, wz);
  }

  function screenToWorld(sx, sy) {
    return mapRenderer.screenToWorld(sx, sy);
  }

  function pickGridStep(zoom) {
    return mapRenderer.pickGridStep(zoom);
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
    mapRenderer.invalidate();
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

  const motionPreference = window.matchMedia?.("(prefers-reduced-motion: reduce)");

  function cameraNeedsFrame() {
    const c = state.camera;
    return Math.abs(c.x - c.targetX) > 0.01
      || Math.abs(c.z - c.targetZ) > 0.01
      || Math.abs(c.zoom - c.targetZoom) > 1e-4 * Math.max(1, Math.abs(c.targetZoom));
  }

  function playersNeedFrame() {
    for (const p of state.trackedPlayers.values()) {
      if (Math.abs(p.renderX - p.x) > 0.01 || Math.abs(p.renderZ - p.z) > 0.01) return true;
      const yawDiff = ((p.yaw - p.renderYaw + 540) % 360) - 180;
      if (Math.abs(yawDiff) > 0.05) return true;
    }
    return false;
  }

  // App integration point: shared renderer owns frame/context/deadline lifecycle.
  // Existing painters are supplied as ordered dependency callbacks below.
  function prepareMapFrame(frame) {
    if (!frame.offscreen) {
      const dt = frame.dt;
      const playerSmooth = 1 - Math.exp(-dt * 7.5);
      for (const p of state.trackedPlayers.values()) {
        p.renderX += (p.x - p.renderX) * playerSmooth;
        p.renderZ += (p.z - p.renderZ) * playerSmooth;
        p.renderYaw = lerpAngleDeg(p.renderYaw, p.yaw, playerSmooth);
      }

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

      const camSmooth = 1 - Math.exp(-dt * 12);
      state.camera.x += (state.camera.targetX - state.camera.x) * camSmooth;
      state.camera.z += (state.camera.targetZ - state.camera.z) * camSmooth;
      state.camera.zoom += (state.camera.targetZoom - state.camera.zoom) * camSmooth;

      scheduleHashSync();
      updateScaleBar();
    }
    frame.dimMeta = mapPalette || getDimMeta(state.activeDimension);
    frame.retrying = false;
    return frame;
  }

  function expireTimedMarkerUi(frame) {
    if (!frame || frame.offscreen) return;
    const now = frame.wallNow;
    if (state.selectedDeathId) {
      const death = (state.activity || []).find(
        ev => ev && ev.id === state.selectedDeathId && ev.type === "death"
      );
      if (!death || !MapRenderer.deathMarkerExpiryDeadline(death, now, DEATH_MARKER_TTL_MS)) {
        state.selectedDeathId = null;
        deathCardEl.classList.add("hidden");
      }
    }
    if (state.hoveredDeathId) {
      const death = (state.activity || []).find(
        ev => ev && ev.id === state.hoveredDeathId && ev.type === "death"
      );
      if (!death || !MapRenderer.deathMarkerExpiryDeadline(death, now, DEATH_MARKER_TTL_MS)) {
        state.hoveredDeathId = null;
        canvas.classList.toggle("pointer", Boolean(state.hoveredUuid || state.hoveredPinId));
      }
    }
  }

  function finishMapFrame(frame) {
    tileRetryEl.classList.toggle("hidden", !frame.retrying);
    expireTimedMarkerUi(frame);
  }

  function shouldContinueMapFrame() {
    return cameraNeedsFrame()
      || playersNeedFrame()
      || (state.showSnow && !prefersReducedMotion());
  }

  const mapRenderer = MapRenderer.createMapRenderer({
    requestFrame: cb => requestAnimationFrame(cb),
    cancelFrame: id => cancelAnimationFrame(id),
    setTimeout: (fn, delay) => setTimeout(fn, delay),
    clearTimeout: id => clearTimeout(id),
    createCanvas: () => document.createElement("canvas"),
    getViewport: () => ({
      width: state.viewW,
      height: state.viewH,
      camera: state.camera,
    }),
    getSurface: () => ({
      ctx: liveCtx,
      width: state.viewW,
      height: state.viewH,
      dpr: window.devicePixelRatio || 1,
    }),
    bindContext: (nextCtx) => {
      const previousCtx = ctx;
      ctx = nextCtx;
      return () => {
        ctx = previousCtx;
      };
    },
    beginFrame: prepareMapFrame,
    afterFrame: finishMapFrame,
    shouldAnimate: shouldContinueMapFrame,
    layers: [
      {
        name: "draftingBed",
        draw: frame => drawDraftingBed(frame.width, frame.height, frame.dimMeta),
      },
      {
        name: "grid",
        enabled: () => state.showGrid,
        draw: frame => drawGrid(frame.width, frame.height, frame.dimMeta),
      },
      {
        name: "terrain",
        enabled: () => !coverageOpen() && state.showTerrain,
        draw: frame => {
          frame.retrying = drawTerrain(frame.width, frame.height, frame.dpr, frame);
        },
      },
      {
        name: "coverage",
        enabled: () => coverageOpen(),
        draw: frame => drawCoverageOverlay(frame),
      },
      {
        name: "dayNight",
        enabled: () => state.showDayNight,
        draw: frame => drawDayNightTint(frame.width, frame.height),
      },
      {
        name: "areas",
        enabled: () => state.showAreas,
        draw: frame => drawAreas(frame.width, frame.height),
      },
      {
        name: "customOverlays",
        enabled: () => customOverlays.length > 0,
        draw: drawCustomOverlays,
      },
      {
        name: "route",
        draw: frame => drawRoute(frame.width, frame.height),
      },
      {
        name: "gridLabels",
        enabled: () => state.showGrid,
        draw: frame => drawGridLabels(frame.width, frame.height),
      },
      {
        name: "origin",
        draw: frame => drawOriginAndSpawn(frame.width, frame.height, frame.dimMeta),
      },
      {
        name: "pins",
        enabled: () => state.showPins,
        draw: drawPinLayer,
      },
      {
        name: "deaths",
        enabled: () => state.showDeaths,
        draw: frame => drawDeaths(frame.width, frame.height, frame),
      },
      {
        name: "offline",
        enabled: () => state.showOffline,
        draw: frame => drawOfflinePlayers(frame.width, frame.height, frame),
      },
      {
        name: "players",
        draw: frame => drawPlayers(frame.width, frame.height, frame.dimMeta),
      },
      {
        name: "measure",
        draw: frame => drawMeasureRuler(frame.width, frame.height),
      },
      {
        name: "compass",
        enabled: () => !embedded,
        draw: frame => drawCompass(frame.width),
      },
      {
        name: "snow",
        enabled: () => state.showSnow,
        draw: frame => drawSnow(frame.width, frame.height, frame.dt),
      },
    ],
  });
  motionPreference?.addEventListener?.("change", () => mapRenderer.invalidate());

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

  function scheduleCursorInspect(rx, rz) {
    if (coverageOpen()) return;
    const dim = state.activeDimension;
    const key = `${dataSource.scopeKey}|${dim}|${rx},${rz}`;
    if (key === state.lastInspectKey) return;
    state.lastInspectKey = key;
    if (state.inspectTimer) clearTimeout(state.inspectTimer);
    state.inspectTimer = setTimeout(async () => {
      const seq = ++state.inspectSeq;
      const requestDataSource = dataSource;
      try {
        const res = await dataSource.fetchInspect(dim, rx, rz);
        if (!res || !res.ok || seq !== state.inspectSeq || dim !== state.activeDimension
          || requestDataSource !== dataSource) return;
        const json = await res.json();
        if (seq !== state.inspectSeq || requestDataSource !== dataSource) return;
        setCursorInspectDisplay(json.y, json.biome);
      } catch {
        // Ignore transient inspect errors
      }
    }, 180);
  }

  const MAX_TILE_CACHE = 160;
  let tileVisualRevision = 0;
  let terrainComposite = null;
  let cachedRoutePaths = null;
  const MAX_NEW_TILE_REQUESTS_PER_FRAME = 8;
  const MAX_TILE_REQUESTS_IN_FLIGHT = 8;
  const MAX_DERIVED_TILE_REQUESTS_IN_FLIGHT = 2;
  let tileRequestsInFlight = 0;
  let derivedTileRequestsInFlight = 0;
  const MAX_VISIBLE_TILE_SPAN = MapRenderer.MAX_VISIBLE_TILE_SPAN;

  function getActiveTileLayer() {
    if (state.showElevation) return "elevation";
    if (state.showBiome) return "biome";
    return "terrain";
  }

  function getRouteTileLayerOrder() {
    const active = getActiveTileLayer();
    const order = [active];
    for (const layer of ["terrain", "elevation", "biome"]) {
      if (!order.includes(layer)) order.push(layer);
    }
    return order;
  }

  function chooseTileScale(zoom, tileSize) {
    return mapRenderer.chooseTileScale(zoom, tileSize);
  }

  function getEffectiveTileScale(tileSize) {
    if (dataSource.isReplay) return 16;
    return chooseTileScale(state.camera.zoom, tileSize);
  }

  function tileCacheKey(dimId, layer, scale, rx, rz, rev) {
    const scope = dataSource?.scopeKey || "live";
    return mapRenderer.tileCacheKey(scope, dimId, layer, scale, rx, rz, rev);
  }

  function clampTileSpan(min, max, limit) {
    return mapRenderer.clampTileSpan(min, max, limit);
  }

  function getSupertileGroups(dimTiles, scale) {
    return mapRenderer.getSupertileGroups(dimTiles, scale);
  }

  function buildTileRequestUrl(dimId, rx, rz, rev, layer, scale) {
    const tileUrl = dataSource.getTileUrl(dimId, rx, rz, rev, layer, scale);
    const url = new URL(tileUrl, window.location.href);
    url.searchParams.delete("x");
    url.searchParams.delete("z");
    url.searchParams.set("rx", String(rx));
    url.searchParams.set("rz", String(rz));
    url.searchParams.set("v", String(rev));
    if (layer && layer !== "terrain") url.searchParams.set("layer", layer);
    else url.searchParams.delete("layer");
    if (scale && scale !== 1) url.searchParams.set("scale", String(scale));
    else url.searchParams.delete("scale");
    return url.pathname + url.search;
  }

  function pruneTileCache() {
    if (mapRenderer.pruneTileCache(state.tileCache, MAX_TILE_CACHE)) tileVisualRevision++;
  }

  function getOrFetchTile(dimId, rx, rz, rev, layer, scale, requestBudget) {
    const cacheKey = tileCacheKey(dimId, layer, scale, rx, rz, rev);
    if (typeof dataSource.renderTile === "function") {
      let tile = state.tileCache.get(cacheKey);
      if (!tile || tile.revision !== rev) {
        const drawable = dataSource.renderTile(dimId, rx, rz, layer, scale);
        tile = {
          img: drawable,
          revision: rev,
          retryAt: 0,
          lastUsedFrame: mapRenderer.frameSeq,
        };
        if (dataSource.isReplay && drawable instanceof HTMLImageElement) {
          if (!drawable.complete) {
            tile.img = null;
            drawable.addEventListener("load", () => {
              if (state.tileCache.get(cacheKey) !== tile) return;
              tile.img = drawable;
              tileVisualRevision++;
              mapRenderer.invalidate();
            }, { once: true });
          } else if (!drawable.naturalWidth) {
            tile.img = null;
          }
        }
        state.tileCache.set(cacheKey, tile);
        tileVisualRevision++;
        pruneTileCache();
      } else {
        tile.lastUsedFrame = mapRenderer.frameSeq;
        state.tileCache.delete(cacheKey);
        state.tileCache.set(cacheKey, tile);
      }
      return tile;
    }

    let entry = state.tileCache.get(cacheKey);
    if (!entry) {
      if (requestBudget && requestBudget.remaining <= 0) return null;
      entry = {
        img: null,
        revision: -1,
        requestedRev: -1,
        pending: false,
        retryAt: 0,
        lastUsedFrame: mapRenderer.frameSeq,
      };
      state.tileCache.set(cacheKey, entry);
      pruneTileCache();
    } else {
      entry.lastUsedFrame = mapRenderer.frameSeq;
      state.tileCache.delete(cacheKey);
      state.tileCache.set(cacheKey, entry);
    }

    if (entry.requestedRev !== rev) {
      entry.requestedRev = rev;
      entry.retryAt = 0;
      entry.pending = false;
    }
    if (entry.revision !== rev && !entry.pending && performance.now() >= entry.retryAt) {
      if (requestBudget && requestBudget.remaining <= 0) return entry;
      const derived = scale > 1 || layer === "biome";
      if (tileRequestsInFlight >= MAX_TILE_REQUESTS_IN_FLIGHT
          || (derived && derivedTileRequestsInFlight >= MAX_DERIVED_TILE_REQUESTS_IN_FLIGHT)) return entry;
      if (requestBudget) requestBudget.remaining--;
      tileRequestsInFlight++;
      if (derived) derivedTileRequestsInFlight++;
      const finishRequest = () => {
        tileRequestsInFlight--;
        if (derived) derivedTileRequestsInFlight--;
        mapRenderer.invalidate();
      };
      entry.pending = true;
      const requestDataSource = dataSource;
      const img = new Image();
      img.onload = () => {
        finishRequest();
        if (entry.requestedRev !== rev || dataSource !== requestDataSource) return;
        entry.pending = false;
        entry.img = img;
        tileVisualRevision++;
        entry.revision = rev;
        entry.retryAt = 0;
      };
      img.onerror = () => {
        finishRequest();
        if (entry.requestedRev !== rev || dataSource !== requestDataSource) return;
        entry.pending = false;
        entry.retryAt = performance.now() + 5000;
      };
      img.src = buildTileRequestUrl(dimId, rx, rz, rev, layer, scale);
    }

    return entry;
  }

  function getCachedRegionTile(dim, rx, rz, rev, layers) {
    for (const layer of layers) {
      const baseEntry = state.tileCache.get(tileCacheKey(dim, layer, 1, rx, rz, rev));
      if (baseEntry?.img && baseEntry.revision === rev) {
        return { entry: baseEntry, scale: 1, subX: 0, subZ: 0 };
      }
    }
    const dimTiles = state.data?.tiles?.[dim];
    if (!dimTiles) return null;
    for (const layer of layers) {
      for (const scale of [4, 16]) {
        const sx = Math.floor(rx / scale);
        const sz = Math.floor(rz / scale);
        const group = getSupertileGroups(dimTiles, scale).get(`${sx},${sz}`);
        if (!group) continue;
        const entry = state.tileCache.get(tileCacheKey(dim, layer, scale, sx, sz, group.revision));
        if (entry?.img && entry.revision === group.revision) {
          return { entry, scale, subX: rx - sx * scale, subZ: rz - sz * scale };
        }
      }
    }
    return null;
  }

  function drawTerrain(width, height, dpr, frame) {
    const dimId = state.activeDimension;
    const dimTiles = state.data?.tiles?.[dimId];
    if (!dimTiles || typeof dimTiles !== "object") return false;

    const tileSize = state.tileSize || 512;
    const layer = getActiveTileLayer();
    const scale = getEffectiveTileScale(tileSize);
    const worldTileSize = tileSize * scale;
    const topLeft = screenToWorld(0, 0);
    const bottomRight = screenToWorld(width, height);

    const rawMinX = Math.floor(topLeft.x / worldTileSize);
    const rawMaxX = Math.floor(bottomRight.x / worldTileSize);
    const rawMinZ = Math.floor(topLeft.z / worldTileSize);
    const rawMaxZ = Math.floor(bottomRight.z / worldTileSize);
    const xRange = clampTileSpan(rawMinX, rawMaxX, MAX_VISIBLE_TILE_SPAN);
    const zRange = clampTileSpan(rawMinZ, rawMaxZ, MAX_VISIBLE_TILE_SPAN);
    if (!xRange || !zRange) return false;

    const groups = scale > 1 ? getSupertileGroups(dimTiles, scale) : null;
    const requestBudget = { remaining: MAX_NEW_TILE_REQUESTS_PER_FRAME };
    const now = frame?.perfNow ?? performance.now();
    // Collect drawable tiles first so we avoid unnecessary offscreen clears
    const drawList = [];
    let retrying = false;
    let retryDeadline = 0;
    for (let rz = zRange.min; rz <= zRange.max; rz++) {
      for (let rx = xRange.min; rx <= xRange.max; rx++) {
        let rev;
        if (scale === 1) {
          rev = dimTiles[`${rx},${rz}`];
          if (rev === undefined || rev === null) continue;
        } else {
          const group = groups.get(`${rx},${rz}`);
          if (!group) continue;
          rev = group.revision;
        }
        const tile = getOrFetchTile(dimId, rx, rz, rev, layer, scale, requestBudget);
        if (!tile) continue;
        if (tile.retryAt) {
          retrying = true;
          if (tile.retryAt > now) {
            retryDeadline = retryDeadline
              ? Math.min(retryDeadline, tile.retryAt)
              : tile.retryAt;
          }
        }
        if (tile.img) drawList.push({ rx, rz, tileDrawable: tile.img });
      }
    }
    if (frame && retryDeadline) frame.noteDeadline(retryDeadline);
    if (drawList.length === 0) return retrying;

    // Reusable offscreen buffers are owned by the shared renderer cache.
    const margin = 96;
    const bufferWidth = width + margin * 2;
    const bufferHeight = height + margin * 2;
    const cw = Math.max(1, Math.floor(bufferWidth * dpr));
    const ch = Math.max(1, Math.floor(bufferHeight * dpr));
    const hw = Math.max(1, Math.round(bufferWidth / 8));
    const hh = Math.max(1, Math.round(bufferHeight / 8));
    const terrainBuffer = mapRenderer.getBuffer("terrain", cw, ch);
    const terrainCanvas = terrainBuffer.canvas;
    const terrainCtx = terrainBuffer.ctx;
    const haloBuffer = mapRenderer.getBuffer("halo", hw, hh);
    const haloCanvas = haloBuffer.canvas;
    const haloCtx = haloBuffer.ctx;
    const bleedBuffer = mapRenderer.getBuffer("halo-bleed", hw, hh);

    const camera = state.camera;
    const key = [cw, ch, hw, hh, dpr, width, height, dimId, layer, scale, worldTileSize,
      camera.zoom, state.showMist, getDimMeta(dimId).mist];
    if (!terrainComposite || key.some((value, i) => value !== terrainComposite.key[i])
      || Math.abs(camera.x - terrainComposite.x) * camera.zoom > margin - 16
      || Math.abs(camera.z - terrainComposite.z) * camera.zoom > margin - 16
      || drawList.length !== terrainComposite.tiles.length
      || drawList.some((tile, i) => tile.tileDrawable !== terrainComposite.tiles[i].tileDrawable
        || tile.rx !== terrainComposite.tiles[i].rx || tile.rz !== terrainComposite.tiles[i].rz)) {
      // 1. Composite all visible tiles onto single terrainCanvas (eliminates tile seam artifacts)
      terrainCtx.save();
      terrainCtx.setTransform(1, 0, 0, 1, 0, 0);
      terrainCtx.clearRect(0, 0, cw, ch);
      terrainCtx.scale(dpr, dpr);
      terrainCtx.imageSmoothingEnabled = state.camera.zoom < 1.5;

      const drawSize = worldTileSize * state.camera.zoom;
      for (const item of drawList) {
        const screenPos = worldToScreen(item.rx * worldTileSize, item.rz * worldTileSize);
        terrainCtx.drawImage(item.tileDrawable, screenPos.x + margin, screenPos.y + margin, drawSize + 0.5, drawSize + 0.5);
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

      // Blend the halo at its native resolution before drawing it to the map.
      const bleed = bleedBuffer.ctx;
      const spread = Math.max(4, Math.min(13, 5 + camera.zoom * 3.2));
      const x = spread * hw / bufferWidth;
      const y = spread * hh / bufferHeight;
      const alpha = Math.max(0.22, Math.min(0.35, 0.36 - camera.zoom * 0.02));
      bleed.clearRect(0, 0, hw, hh);
      bleed.save();
      bleed.globalAlpha = alpha * 0.34;
      bleed.drawImage(haloCanvas, -x, -y);
      bleed.drawImage(haloCanvas, x, -y);
      bleed.drawImage(haloCanvas, -x, y);
      bleed.drawImage(haloCanvas, x, y);
      bleed.globalAlpha = alpha * 0.45;
      bleed.drawImage(haloCanvas, 0, 0);
      bleed.restore();
      terrainComposite = { key, tiles: drawList, x: camera.x, z: camera.z };
    }

    const offsetX = (terrainComposite.x - camera.x) * camera.zoom - margin;
    const offsetY = (terrainComposite.z - camera.z) * camera.zoom - margin;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bleedBuffer.canvas, offsetX, offsetY, bufferWidth, bufferHeight);

    // 4. Composite crisp full-resolution terrain directly on top
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(terrainCanvas, 0, 0, cw, ch, offsetX, offsetY, bufferWidth, bufferHeight);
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

  function drawOfflinePlayers(width, height, frame) {
    const dimMeta = getDimMeta(state.activeDimension);
    const wallNow = frame ? frame.wallNow : Date.now();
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
        if (p.lastSeen && frame) {
          frame.noteWallDeadline(MapRenderer.nextRelativeLabelDeadline(p.lastSeen, wallNow));
        }
        const ago = p.lastSeen ? formatRelativeTime(p.lastSeen, wallNow) : "offline";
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

  const MAX_PIN_LABELS = 512;
  const MAX_PIN_LABEL_BYTES = 16 * 1024 * 1024;
  const PIN_LABEL_FONT = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const pinLabelCache = new Map();
  let pinLabelBytes = 0;

  function getPinLabel(label, selectedColor) {
    const key = JSON.stringify([label, selectedColor]);
    let sprite = pinLabelCache.get(key);
    if (sprite) {
      pinLabelCache.delete(key);
      pinLabelCache.set(key, sprite);
      return sprite;
    }
    const surface = document.createElement("canvas");
    const painter = surface.getContext("2d");
    painter.font = PIN_LABEL_FONT;
    const pillWidth = Math.ceil(painter.measureText(label).width + 13);
    const width = pillWidth + 2;
    const height = 20;
    surface.width = width * 2;
    surface.height = height * 2;
    painter.scale(2, 2);
    painter.fillStyle = selectedColor ? "rgba(15, 23, 35, 0.94)" : "rgba(10, 13, 18, 0.82)";
    painter.strokeStyle = selectedColor || "rgba(255, 255, 255, 0.14)";
    roundRectPath(painter, 1, 1, pillWidth, 18, 4.5);
    painter.fill();
    painter.stroke();
    painter.font = PIN_LABEL_FONT;
    painter.textBaseline = "middle";
    painter.textAlign = "center";
    painter.fillStyle = "#f1f5f9";
    painter.fillText(label, width / 2, 10.5);
    const bytes = surface.width * surface.height * 4;
    while (pinLabelCache.size && (pinLabelCache.size >= MAX_PIN_LABELS || pinLabelBytes + bytes > MAX_PIN_LABEL_BYTES)) {
      const [oldKey, old] = pinLabelCache.entries().next().value;
      pinLabelCache.delete(oldKey);
      pinLabelBytes -= old.bytes;
    }
    sprite = { surface, width, height, bytes };
    if (bytes <= MAX_PIN_LABEL_BYTES) {
      pinLabelCache.set(key, sprite);
      pinLabelBytes += bytes;
    }
    return sprite;
  }

  let pinLayer = null;

  function drawPinLayer(frame) {
    const { width, height, dpr } = frame;
    if (frame.offscreen || state.pins.length <= 80) {
      drawPins(width, height);
      return;
    }
    const margin = 96;
    const layerWidth = width + margin * 2;
    const layerHeight = height + margin * 2;
    const { x, z, zoom } = state.camera;
    const key = [width, height, dpr, zoom, state.activeDimension, state.pins,
      visibleCollectionPins, state.pinCategoryFilter, state.selectedPinId, state.hoveredPinId];
    const buffer = mapRenderer.getBuffer("dense-pins", layerWidth * dpr, layerHeight * dpr);
    if (!pinLayer || key.some((value, i) => value !== pinLayer.key[i])
      || Math.abs(x - pinLayer.x) * zoom > margin - 10
      || Math.abs(z - pinLayer.z) * zoom > margin - 10) {
      const screenCtx = ctx;
      ctx = buffer.ctx;
      ctx.save();
      try {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, buffer.canvas.width, buffer.canvas.height);
        ctx.scale(dpr, dpr);
        ctx.translate(margin, margin);
        drawPins(width, height);
      } finally {
        ctx.restore();
        ctx = screenCtx;
      }
      pinLayer = { key, x, z };
    }
    ctx.drawImage(buffer.canvas, (pinLayer.x - x) * zoom - margin,
      (pinLayer.z - z) * zoom - margin, layerWidth, layerHeight);
  }

  function drawPins(width, height) {
    const dimPins = getVisibleDimensionPins();
    if (dimPins.length === 0) return;

    // In dense views, leave room around labels while keeping all pin heads visible.
    const occupied = dimPins.length > 80 ? new Set() : null;
    function claimLabel(x, y, width, height) {
      if (!occupied) return true;
      const fromX = Math.floor((x - 2) / 24);
      const toX = Math.floor((x + width + 2) / 24);
      const fromY = Math.floor((y - 1) / 12);
      const toY = Math.floor((y + height + 1) / 12);
      const cells = [];
      for (let row = fromY; row <= toY; row++) {
        for (let col = fromX; col <= toX; col++) {
          const key = row * 65536 + col;
          if (occupied.has(key)) return false;
          cells.push(key);
        }
      }
      for (const cell of cells) occupied.add(cell);
      return true;
    }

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

      ctx.drawImage(sprite.canvas, pos.x - sprite.anchorX, pos.y - sprite.anchorY, sprite.w, sprite.h);

      // Small lock indicator badge if locked
      if (pin.locked) {
        ctx.save();
        ctx.translate(pos.x, pos.y);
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
        ctx.restore();
      }

      const label = getPinLabel(pin.name || "Pin", isSelected ? color : null);
      const x = pos.x - label.width / 2;
      const y = pos.y + 4;
      if (isSelected || isHovered || claimLabel(x, y, label.width, label.height)) {
        ctx.drawImage(label.surface, x, y, label.width, label.height);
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

  function drawDeaths(width, height, frame) {
    const wallNow = frame ? frame.wallNow : Date.now();
    const dimDeaths = getVisibleDimensionDeaths(state.activeDimension, wallNow);
    if (dimDeaths.length === 0) return;

    dimDeaths.sort((a, b) => (a.id === state.selectedDeathId ? 1 : b.id === state.selectedDeathId ? -1 : 0));

    for (const d of dimDeaths) {
      const pos = worldToScreen(d.x, d.z);
      if (pos.x < -80 || pos.x > width + 80 || pos.y < -80 || pos.y > height + 80) {
        continue;
      }

      if (frame) {
        frame.noteWallDeadline(
          MapRenderer.deathMarkerExpiryDeadline(d, wallNow, DEATH_MARKER_TTL_MS)
        );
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
        if (frame && d.timestamp) {
          frame.noteWallDeadline(
            MapRenderer.nextRelativeLabelDeadline(d.timestamp, wallNow)
          );
        }
        const ago = formatRelativeTime(d.timestamp, wallNow);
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

  // Hit-testing player & pin markers (shared renderer owns pure hit tests)
  function hitTestPlayer(sx, sy) {
    return mapRenderer.hitTestPlayers(sx, sy, state.trackedPlayers.values(), state.activeDimension);
  }

  function hitTestPin(sx, sy) {
    if (!state.showPins) return null;
    return mapRenderer.hitTestPins(sx, sy, getVisibleDimensionPins());
  }

  function hitTestDeath(sx, sy) {
    if (!state.showDeaths) return null;
    return mapRenderer.hitTestDeaths(sx, sy, getVisibleDimensionDeaths());
  }

  // Camera Actions & Shareable Map Deep-Links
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

  let pendingAtlasTarget = null;
  const ATLAS_LAYERS = [
    ["elevation", "showElevation", toggleElevationBtn],
    ["terrain", "showTerrain", toggleTerrainBtn],
    ["biome", "showBiome", toggleBiomeBtn],
    ["grid", "showGrid", toggleGridBtn],
    ["trails", "showTrails", toggleTrailsBtn],
    ["pins", "showPins", togglePinsBtn],
    ["deaths", "showDeaths", toggleDeathsBtn],
    ["day-night", "showDayNight", toggleDayNightBtn],
    ["areas", "showAreas", toggleAreasBtn],
    ["offline", "showOffline", toggleOfflineBtn],
    ["snow", "showSnow", toggleSnowBtn],
  ];

  function syncLayerButtons() {
    syncLayerButton(toggleTerrainBtn, state.showTerrain);
    syncLayerButton(toggleElevationBtn, state.showElevation);
    syncLayerButton(toggleBiomeBtn, state.showBiome);
    syncElevationLayer();
    mapRenderer.invalidate();
  }

  function persistMapLayer() {
    const layer = state.showElevation ? "elevation" : state.showBiome ? "biome" : "terrain";
    try {
      localStorage.setItem(MAP_LAYER_STORAGE_KEY, layer);
    } catch {
      // Keep the current session preference.
    }
  }

  function syncElevationLayer() {
    elevationLegendEl.classList.toggle("hidden", !state.showElevation);
    biomeLegendEl.classList.toggle("hidden", !state.showBiome);
    document.body.classList.toggle("elevation-active", state.showElevation);
    document.body.classList.toggle("biome-active", state.showBiome);
  }

  function setAtlasViewNotice(message) {
    atlasViewNoticeEl.textContent = message;
    atlasViewNoticeEl.classList.toggle("hidden", !message);
    updateNoticesOffset();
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
          mapRenderer.invalidate();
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

    const availablePins = new Set(state.pins.map(pin => pin.id));
    const sharedStops = routeIds.map(id => availablePins.has(id) ? id : "");

    return AtlasDomain.buildAtlasViewUrl(window.location.href, {
      dim,
      x,
      z,
      zoom,
      layers,
      demo: dataSource.isDemo,
      collections: selectedCollections,
      routeStops: sharedStops,
      routeVisible: routeVisible.checked,
      pinId: validPin ? targetPin.id : undefined,
      areaId: validArea ? targetArea.id : undefined,
    });
  }

  function restoreAtlasView() {
    const parsed = AtlasDomain.parseAtlasViewParams(location.search, window.location.hash);
    if (!parsed.isAtlas) {
      if (parsed.legacyCollection) pendingCollections = [parsed.legacyCollection];
      return;
    }
    if (!parsed.supportedVersion) return;
    pendingDemoTour = false;
    pendingAtlasTarget = parsed.target;
    pendingCollections = parsed.collections;

    const query = new URLSearchParams(location.search);
    if (!embedded && query.has("routePack")) {
      pendingRoutePackParam = query.get("routePack");
    }

    if (parsed.hasLayers) {
      // An explicit layer list takes priority over the server's default snowfall.
      snowUserOverride = true;
      const layers = new Set(parsed.layers);
      for (const [name, property, button] of ATLAS_LAYERS) {
        if (property === "showElevation" || property === "showBiome") continue;
        state[property] = layers.has(name);
        syncLayerButton(button, state[property]);
      }
      const wantsElevation = layers.has("elevation");
      const wantsBiome = layers.has("biome") && !wantsElevation;
      state.showElevation = wantsElevation;
      state.showBiome = wantsBiome;
      // Legacy terrain/elevation links that omit "terrain" still show the map.
      if (wantsElevation || wantsBiome) state.showTerrain = true;
      syncLayerButtons();
      state.showMist = layers.has("mist");
      unchartedValue.textContent = state.showMist ? "Mist" : "Classic";
      if (wantsElevation || wantsBiome) persistMapLayer();
      if (layers.has("coverage")) setCoverageOpen(true, false);
      mapRenderer.invalidate();
    }

    if (!parsed.routeStops.some(Boolean)) return;
    sharedRoute = true;
    routeIds = parsed.routeStops;
    routeVisible.checked = parsed.routeVisible;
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
    mapRenderer.invalidate();
    return true;
  }

  function copyTextWithFeedback(text, promptLabel, onSuccess) {
    return WebCore.copyTextWithFallback(text, promptLabel, onSuccess);
  }

  function zoomAt(factor, screenX, screenY) {
    const before = screenToWorld(screenX, screenY);
    const nextZoom = clampZoom(state.camera.targetZoom * factor);
    state.camera.targetZoom = nextZoom;
    if (!state.following) {
      state.camera.targetX = before.x - (screenX - state.viewW / 2) / nextZoom;
      state.camera.targetZ = before.z - (screenY - state.viewH / 2) / nextZoom;
    }
    mapRenderer.invalidate();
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
    mapRenderer.invalidate();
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
    mapRenderer.invalidate();
  }

  // Apple fluid physics helpers (exponential momentum projection + soft rubber-banding)
  function projectMomentum(velocityPxPerSec, decel = 0.995) {
    return (velocityPxPerSec / 1000) * decel / (1 - decel);
  }

  function rubberband(overshoot, dim, constant = 0.55) {
    return (overshoot * dim * constant) / (dim + constant * Math.abs(overshoot));
  }

  function prefersReducedMotion() {
    return Boolean(motionPreference?.matches);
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
    mapRenderer.invalidate();
  });

  canvas.addEventListener("pointermove", (e) => {
    const prevHover = `${state.hoveredUuid}|${state.hoveredPinId}|${state.hoveredDeathId}`;
    const prevCamera = `${state.camera.x}|${state.camera.z}|${state.camera.zoom}|${state.camera.targetX}|${state.camera.targetZ}|${state.camera.targetZoom}`;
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
      mapRenderer.invalidate();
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
        const hitPlayer = !embedded && hitTestPlayer(sx, sy);
        const hitDeath = hitPlayer ? null : hitTestDeath(sx, sy);
        const hitPin = (hitPlayer || hitDeath) ? null : hitTestPin(sx, sy);
        state.hoveredUuid = hitPlayer ? hitPlayer.uuid : null;
        state.hoveredDeathId = hitDeath ? hitDeath.id : null;
        state.hoveredPinId = hitPin ? hitPin.id : null;
        canvas.classList.toggle("pointer", Boolean(hitPlayer || hitDeath || hitPin));
      }
    }
    const nextHover = `${state.hoveredUuid}|${state.hoveredPinId}|${state.hoveredDeathId}`;
    const nextCamera = `${state.camera.x}|${state.camera.z}|${state.camera.zoom}|${state.camera.targetX}|${state.camera.targetZ}|${state.camera.targetZoom}`;
    if (nextHover !== prevHover || nextCamera !== prevCamera || state.measureMode) {
      mapRenderer.invalidate();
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
        const hitPlayer = !embedded && hitTestPlayer(sx, sy);
        if (hitPlayer) {
          focusPlayer(hitPlayer.uuid, true);
        } else {
          const hitDeath = !embedded && hitTestDeath(sx, sy);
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
    mapRenderer.invalidate();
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
    if (state.measureMode) mapRenderer.invalidate();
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
    syncLayerButtons();
  });

  toggleElevationBtn.addEventListener("click", () => {
    if (state.showElevation) {
      state.showElevation = false;
    } else {
      state.showElevation = true;
      state.showBiome = false;
      state.showTerrain = true;
    }
    syncLayerButtons();
    persistMapLayer();
  });

  toggleBiomeBtn.addEventListener("click", () => {
    if (state.showBiome) {
      state.showBiome = false;
    } else {
      state.showBiome = true;
      state.showElevation = false;
      state.showTerrain = true;
    }
    syncLayerButtons();
    persistMapLayer();
  });

  toggleTrailsBtn.addEventListener("click", () => {
    state.showTrails = !state.showTrails;
    syncLayerButton(toggleTrailsBtn, state.showTrails);
    mapRenderer.invalidate();
  });

  unchartedValue.textContent = state.showMist ? "Mist" : "Classic";
  document.getElementById("unchartedStyle").addEventListener("click", () => {
    state.showMist = !state.showMist;
    unchartedValue.textContent = state.showMist ? "Mist" : "Classic";
    try {
      localStorage.setItem(STYLE_KEY, unchartedValue.textContent);
    } catch { /* Keep the current session preference. */ }
    mapRenderer.invalidate();
  });

  toggleGridBtn.addEventListener("click", () => {
    state.showGrid = !state.showGrid;
    syncLayerButton(toggleGridBtn, state.showGrid);
    mapRenderer.invalidate();
  });

  togglePinsBtn.addEventListener("click", () => {
    state.showPins = !state.showPins;
    syncLayerButton(togglePinsBtn, state.showPins);
    mapRenderer.invalidate();
  });

  toggleDeathsBtn.addEventListener("click", () => {
    state.showDeaths = !state.showDeaths;
    syncLayerButton(toggleDeathsBtn, state.showDeaths);
    if (!state.showDeaths && state.selectedDeathId) {
      state.selectedDeathId = null;
      updateSelectedDeathCard();
    }
    mapRenderer.invalidate();
  });

  toggleDayNightBtn.addEventListener("click", () => {
    state.showDayNight = !state.showDayNight;
    syncLayerButton(toggleDayNightBtn, state.showDayNight);
    mapRenderer.invalidate();
  });

  toggleAreasBtn.addEventListener("click", () => {
    state.showAreas = !state.showAreas;
    syncLayerButton(toggleAreasBtn, state.showAreas);
    mapRenderer.invalidate();
  });

  toggleOfflineBtn.addEventListener("click", () => {
    state.showOffline = !state.showOffline;
    syncLayerButton(toggleOfflineBtn, state.showOffline);
    mapRenderer.invalidate();
  });

  syncLayerButton(toggleSnowBtn, state.showSnow);
  toggleSnowBtn.addEventListener("click", () => {
    snowUserOverride = true;
    state.showSnow = !state.showSnow;
    syncLayerButton(toggleSnowBtn, state.showSnow);
    try {
      localStorage.setItem("mcwebview_snow_v1", state.showSnow ? "1" : "0");
    } catch { /* Keep the current session preference. */ }
    mapRenderer.invalidate();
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
    if (dataSource.capabilities.showDemoBanner) enterLiveMode();
    else enterDemoMode();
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
    mapRenderer.invalidate();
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
    if (!embedded && (e.key === "b" || e.key === "B" || e.code === "KeyB")) {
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
    if (document.hidden) {
      mapRenderer.pause();
      return;
    }
    mapRenderer.resume();
    mapRenderer.invalidate();
    requestStatusRefresh();
  });

  function mapCommands() {
    const actions = [
      ["Find places", () => setAtlasSearchOpen(true)],
      ["Plan a route", () => setRouteOpen(true)],
      ["Exploration coverage", () => setCoverageOpen(true)],
      ["Map layers", () => { setLayersOpen(true); togglePinsBtn.focus(); }],
      ["Fit players or center spawn", () => fitSpawnBtn.click()],
      [initialReplayRequested ? "Replay controls" : "Open offline replay", () => document.getElementById("openReplayLink").click()],
    ];
    if (!communityBtn.classList.contains("hidden")) actions.push(["Community", () => setCommunityOpen(true)]);
    const panels = actions.map(([label, run]) => [label, () => {
      closeSidebarOnMobile();
      setLayersOpen(false);
      setAtlasSearchOpen(false, false);
      setCommunityOpen(false, false);
      setRouteOpen(false, false);
      setCoverageOpen(false, false);
      run();
    }]);
    panels.push(["Copy atlas link", () => copyTextWithFeedback(buildAtlasViewUrl(), "Copy atlas link", () => WebCore.toast("Atlas link copied"))]);
    return panels;
  }

  function setupEmbed() {
    document.body.classList.add("map-embed");
    document.querySelector(".hud-admin-link").remove();
    const link = document.getElementById("openFullMap");
    link.hidden = false;
    function updateLink() {
      const url = new URL(location.href);
      url.searchParams.delete("embed");
      if (state.camera.initialized) {
        url.hash = formatMapHash(state.activeDimension, state.camera.targetX, state.camera.targetZ, state.camera.targetZoom);
      }
      link.href = url.href;
    }
    updateLink();
    link.addEventListener("focus", updateLink);
    link.addEventListener("pointerdown", updateLink);
    link.addEventListener("click", updateLink);
    canvas.tabIndex = 0;
    canvas.setAttribute("aria-label", "Map. Arrow keys pan. Plus and minus zoom.");
    canvas.addEventListener("keydown", event => {
      const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!direction || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      const step = 48 / state.camera.targetZoom;
      state.camera.targetX += direction[0] * step;
      state.camera.targetZ += direction[1] * step;
      scheduleHashSync();
      mapRenderer.invalidate();
    });
  }

  function setupReplayPanel() {
    const panel = document.getElementById("replayPanel");
    const fileInput = document.getElementById("replayFile");
    const feedback = document.getElementById("replayFeedback");
    const timeline = document.getElementById("replayTimeline");
    const slider = document.getElementById("replaySeek");
    const summary = document.getElementById("replaySummary");
    let importGeneration = 0;
    function showFrame(index) {
      const frame = dataSource.seek(index).replayFrame;
      const elapsed = (frame.atMs / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " s";
      if (dataSource.metadata.kind === "tour") {
        summary.textContent = frame.phase === "start" ? elapsed + " \u00b7 Tour begins"
          : elapsed + " \u00b7 Tour ended \u00b7 " + (frame.attendance ?? 0) + " attended \u00b7 " + (frame.completed ?? 0) + " completed";
      } else {
        summary.textContent = elapsed + " \u00b7 " + frame.mspt.toLocaleString() + " MSPT"
          + (typeof frame.tps === "number" ? " \u00b7 " + frame.tps.toLocaleString() + " TPS" : "");
      }
      slider.setAttribute("aria-valuetext", summary.textContent);
    }
    slider.addEventListener("input", () => {
      const index = slider.valueAsNumber;
      showFrame(index);
    });
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      fileInput.value = "";
      const generation = ++importGeneration;
      try {
        if (file.size > 4 * 1024 * 1024) throw new Error("Choose a replay file under 4 MiB.");
        const value = JSON.parse(await file.text());
        if (generation !== importGeneration) return;
        const replay = globalThis.McWebViewSnapshotReplay.createSnapshotReplayAdapter(value);
        stopStatusSubscription();
        dataSource = replay;
        resetModeViewState();
        const firstSnapshot = replay.seek(0);
        const firstPin = firstSnapshot.pins[0];
        const firstDim = Object.keys(firstSnapshot.tiles)[0];
        const tileKey = firstDim && Object.keys(firstSnapshot.tiles[firstDim])[0];
        const [baseRx, baseRz] = tileKey ? tileKey.split(",").map(Number) : [];
        const firstTile = tileKey ? { dim: firstDim, x: baseRx * 512 + 4096, z: baseRz * 512 + 4096 } : null;
        if (firstPin || firstTile) {
          const x = firstPin?.x ?? firstTile.x;
          const z = firstPin?.z ?? firstTile.z;
          state.camera.x = state.camera.targetX = x;
          state.camera.z = state.camera.targetZ = z;
          state.camera.zoom = state.camera.targetZoom = 0.05;
          state.camera.initialized = true;
          setActiveDimension(firstPin?.dimension ?? firstTile.dim, true);
        }
        state.showTerrain = true;
        state.showElevation = state.showBiome = false;
        state.showSnow = false;
        pendingDemoTour = false;
        routeIds = [...replay.metadata.routeIds];
        routeVisible.checked = true;
        syncLayerButtons();
        slider.max = String(replay.metadata.frames - 1);
        slider.value = "0";
        timeline.classList.remove("hidden");
        feedback.textContent = "Replay loaded.";
        startStatusSubscription();
        syncRoute();
        showFrame(0);
      } catch (error) {
        if (generation === importGeneration) feedback.textContent = error.message || "Could not open replay.";
      }
    });
    const link = document.getElementById("openReplayLink");
    link.textContent = "Replay controls";
    link.addEventListener("click", event => { event.preventDefault(); panel.showModal(); });
    panel.showModal();
  }

  // Boot (parse initial URL hash deep-link before first poll so it wins over spawn-center)
  async function boot() {
    if (initialReplayRequested) {
      dataSource = globalThis.McWebViewSnapshotReplay.createSnapshotReplayAdapter({
        schemaVersion: 1, kind: "incident", pins: [], route: [], tiles: [], frames: [{ atMs: 0, mspt: 0 }],
      });
      setupReplayPanel();
    } else if (initialDemoRequested) {
      const demoModule = await DataSource.loadDemoAdapter("map");
      dataSource = demoModule.createMapDemoAdapter();
    }
    loadRouteDraft();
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
    if (embedded) setupEmbed();
    restoreAtlasView();
    syncLayerButtons();
    WebCore.installCommands({
      embedded,
      commands: mapCommands,
      blocked: () => state.modal.open,
      onMapTheme(theme) {
        state.theme = theme;
        const daylight = theme === "daylight";
        mapPalette = daylight || theme === "high-contrast" ? {
          bg: daylight ? "#e6eef1" : "#000000",
          mist: daylight ? "#6c94ac" : "#8999ab",
          gridMajor: daylight ? "#708898" : "#97a6b6",
          gridMinor: daylight ? "#c5d5dc" : "#46505a",
          patternInk: daylight ? "#c7d3da" : "#343e4b",
          color: daylight ? "#00664d" : "#ffdf36",
        } : null;
        syncHolidayMode();
        mapRenderer.invalidate();
      },
    });
    setSidebarOpen(state.sidebarOpen);
    resizeCanvas();
    renderPinCategoryChips();
    updatePinEditControls();
    if (state.community.pendingEventId) {
      if (dataSource.isDemo) applyDemoCommunity();
      else maybeRefreshCommunity({ allowConnecting: true });
    }
    startStatusSubscription();
    if (dataSource.isDemo) {
      refreshCollections();
    } else {
      maybeRefreshCommunity({ allowConnecting: true });
    }
    mapRenderer.invalidate();
    if (document.hidden) mapRenderer.pause();
  }

  boot().catch((error) => {
    console.error(error);
  });
})();
