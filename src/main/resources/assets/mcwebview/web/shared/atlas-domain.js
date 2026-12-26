(() => {
  "use strict";

  const ATLAS_VIEW_VERSION = "1";
  const ATLAS_QUERY_KEYS = Object.freeze([
    "atlas",
    "layers",
    "collection",
    "route",
    "routeVisible",
    "tour",
    "event",
    "pin",
    "area",
  ]);
  const ROUTE_STOP_LIMIT = 20;
  const ROUTE_LIBRARY_LIMIT = 24;
  const ROUTE_NAME_MAX = 64;
  const SHARED_COLLECTION_LIMIT = 48;
  const MAX_WORLD_COORD = 30000000;
  const COMMUNITY_EVENT_ROUTE_MIN = 2;
  const COMMUNITY_EVENT_ROUTE_MAX = 20;
  const DIM_HASH_ALIASES = Object.freeze({
    overworld: "minecraft:overworld",
    nether: "minecraft:the_nether",
    the_nether: "minecraft:the_nether",
    end: "minecraft:the_end",
    the_end: "minecraft:the_end",
  });

  const EVENT_STATUS_LABELS = Object.freeze({
    draft: "Draft",
    scheduled: "Scheduled",
    live: "Live now",
    ended: "Ended",
    cancelled: "Cancelled",
  });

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

  function parseAtlasIdParam(query, key) {
    const params = typeof query === "string" ? new URLSearchParams(query) : query;
    if (!params || typeof params.has !== "function" || !params.has(key)) {
      return { present: false, id: null, malformed: false };
    }
    const raw = params.get(key);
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

  function buildAtlasViewUrl(baseHref, opts = {}) {
    const dim = opts.dim ?? "minecraft:overworld";
    const x = opts.x ?? 0;
    const z = opts.z ?? 0;
    const zoom = opts.zoom ?? 1;
    const hash = formatMapHash(dim, x, z, zoom);
    const url = new URL(baseHref);
    for (const key of ATLAS_QUERY_KEYS) url.searchParams.delete(key);
    url.hash = hash;
    const query = url.searchParams;
    query.set("atlas", ATLAS_VIEW_VERSION);
    if (Array.isArray(opts.layers)) {
      query.set("layers", opts.layers.join(","));
    } else if (typeof opts.layers === "string") {
      query.set("layers", opts.layers);
    }
    query.delete("demo");
    if (opts.demo) query.set("demo", "1");
    if (Array.isArray(opts.collections)) {
      for (const id of opts.collections) {
        if (typeof id === "string" && id) query.append("collection", id);
      }
    }
    if (Array.isArray(opts.routeStops) && opts.routeStops.some(Boolean)) {
      for (const id of opts.routeStops) query.append("route", id);
      if (opts.routeVisible === false) query.set("routeVisible", "0");
    }
    if (typeof opts.pinId === "string" && opts.pinId) query.set("pin", opts.pinId);
    if (typeof opts.areaId === "string" && opts.areaId) query.set("area", opts.areaId);
    return url.href;
  }

  function parseAtlasViewParams(searchStr, hashStr) {
    const query = new URLSearchParams(searchStr || "");
    const version = query.get("atlas");
    if (version === null) {
      const legacy = query.get("collection");
      const legacyCollection = legacy && legacy.length <= 120 ? legacy : null;
      return {
        isAtlas: false,
        supportedVersion: false,
        legacyCollection,
        collections: [],
        hasLayers: false,
        layers: [],
        routeStops: [],
        routeVisible: true,
        target: null,
      };
    }
    if (version !== ATLAS_VIEW_VERSION) {
      return {
        isAtlas: true,
        supportedVersion: false,
        legacyCollection: null,
        collections: [],
        hasLayers: false,
        layers: [],
        routeStops: [],
        routeVisible: true,
        target: null,
      };
    }
    const initialHash = parseMapHash(hashStr || "");
    const pinParam = parseAtlasIdParam(query, "pin");
    const areaParam = parseAtlasIdParam(query, "area");
    const target = (pinParam.present || areaParam.present)
      ? {
          pinId: pinParam.id,
          pinMalformed: pinParam.malformed,
          areaId: areaParam.id,
          areaMalformed: areaParam.malformed,
          hadHash: Boolean(initialHash),
          hashDim: initialHash?.dimension || null,
        }
      : null;
    const collections = [...new Set(query.getAll("collection").filter((id) => id && id.length <= 120))]
      .slice(0, SHARED_COLLECTION_LIMIT);
    const hasLayers = query.has("layers");
    const layers = hasLayers ? query.get("layers").split(",").filter(Boolean) : [];
    const routeStops = query.getAll("route")
      .slice(0, ROUTE_STOP_LIMIT)
      .map((id) => (id.length <= 120 ? id : ""));
    const routeVisible = query.get("routeVisible") !== "0";
    return {
      isAtlas: true,
      supportedVersion: true,
      legacyCollection: null,
      collections,
      hasLayers,
      layers,
      routeStops,
      routeVisible,
      target,
    };
  }

  function parseAtlasRouteImportLink(rawInput, opts = {}) {
    const trimmed = String(rawInput ?? "").trim();
    if (!trimmed) {
      return { ok: false, error: "Paste an atlas route link from this server first." };
    }
    if (trimmed.length > 4096) {
      return { ok: false, error: "Link is too long to parse." };
    }
    const pageOrigin = opts.pageOrigin && opts.pageOrigin !== "null" ? String(opts.pageOrigin) : "";
    const pageProtocol = opts.pageProtocol === "https:" ? "https:" : "http:";
    const places = Array.isArray(opts.places) ? opts.places : [];
    const formatDimName = typeof opts.formatDimName === "function" ? opts.formatDimName : (d) => d;
    const minStops = Number.isFinite(opts.minStops) ? opts.minStops : COMMUNITY_EVENT_ROUTE_MIN;
    const maxStops = Number.isFinite(opts.maxStops) ? opts.maxStops : COMMUNITY_EVENT_ROUTE_MAX;

    let url;
    let wasRelative = false;
    if ((trimmed.startsWith("/") && !trimmed.startsWith("//")) || trimmed.startsWith("?")) {
      try {
        url = new URL(trimmed, pageOrigin || "http://localhost");
        wasRelative = true;
      } catch {
        return { ok: false, error: "Enter a valid atlas route link URL." };
      }
    } else {
      try {
        const candidate = trimmed.startsWith("//")
          ? `${pageProtocol}${trimmed}`
          : trimmed;
        url = new URL(candidate);
      } catch {
        return { ok: false, error: "Enter a valid atlas route link URL." };
      }
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { ok: false, error: "Only http(s) atlas route links from this server can be imported." };
    }
    if (url.username || url.password) {
      return { ok: false, error: "Links containing credentials cannot be imported." };
    }
    if (!wasRelative && pageOrigin && url.origin !== pageOrigin) {
      return {
        ok: false,
        error: `This link belongs to another server (${url.origin}). Only atlas route links from this server (${pageOrigin}) can be imported.`,
      };
    }
    const params = url.searchParams;
    if (params.has("event")) {
      return {
        ok: false,
        error: "Event and scavenger hunt links cannot be imported as a route. Copy an atlas route link (?atlas=1&route=…) instead.",
      };
    }
    for (const key of params.keys()) {
      const lower = key.toLowerCase();
      if (lower === "token" || lower === "admintoken" || lower === "secret") {
        return { ok: false, error: "Links containing credentials cannot be imported." };
      }
    }
    if (params.get("atlas") !== ATLAS_VIEW_VERSION) {
      return {
        ok: false,
        error: "Unsupported link format. Copy a shared atlas route link (?atlas=1&route=…) from this server.",
      };
    }
    const rawStops = params.getAll("route");
    if (rawStops.length === 0) {
      return { ok: false, error: "This atlas link does not contain any route stops." };
    }
    if (rawStops.length < minStops || rawStops.length > maxStops) {
      return {
        ok: false,
        error: `Imported routes must have between ${minStops} and ${maxStops} stops (found ${rawStops.length}).`,
      };
    }
    const placeById = new Map(places.map((p) => [String(p.id), p]));
    const resolved = [];
    const missingStops = [];
    for (let i = 0; i < rawStops.length; i++) {
      const id = typeof rawStops[i] === "string" ? rawStops[i].trim() : "";
      const place = id ? placeById.get(id) : null;
      if (!place) {
        missingStops.push(i + 1);
      } else {
        resolved.push({ id: String(place.id), place });
      }
    }
    if (missingStops.length > 0) {
      return {
        ok: false,
        error: `Cannot import route: ${missingStops.length} of ${rawStops.length} ${missingStops.length === 1 ? "stop is" : "stops are"} missing from this world (stop ${missingStops.join(", ")}). Update the route on the map and try again.`,
      };
    }
    const dimensions = [...new Set(resolved.map((r) => formatDimName(r.place.dimension)))];
    return { ok: true, stops: resolved, dimensions };
  }

  function cleanRouteName(raw) {
    return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, ROUTE_NAME_MAX);
  }

  function sanitizeRouteIds(raw, limit = ROUTE_STOP_LIMIT) {
    return Array.isArray(raw)
      ? raw.filter((id) => typeof id === "string" && id.length <= 120).slice(0, limit)
      : [];
  }

  function sanitizeRouteLibrary(raw, { limit = ROUTE_LIBRARY_LIMIT, stopLimit = ROUTE_STOP_LIMIT, now } = {}) {
    const list = Array.isArray(raw?.routes) ? raw.routes : [];
    const fallbackNow = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
    const seen = new Set();
    const routes = [];
    for (const item of list) {
      if (routes.length >= limit) break;
      if (!item || typeof item.id !== "string") continue;
      const id = item.id.trim().slice(0, 80);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name = cleanRouteName(item.name) || `Route ${routes.length + 1}`;
      const ids = sanitizeRouteIds(item.ids, stopLimit);
      const updatedAt = Number.isFinite(item.updatedAt) && item.updatedAt > 0
        ? Math.floor(item.updatedAt)
        : fallbackNow;
      routes.push({ id, name, ids, updatedAt });
    }
    const activeId = typeof raw?.activeId === "string" && seen.has(raw.activeId) ? raw.activeId : null;
    return { activeId, routes };
  }

  function makeUniqueRouteName(savedRoutes, base = "Route") {
    const list = Array.isArray(savedRoutes) ? savedRoutes : [];
    const existing = new Set(list.map((route) => String(route.name || "").toLowerCase()));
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

  function makeUniqueCopyName(savedRoutes, name) {
    const list = Array.isArray(savedRoutes) ? savedRoutes : [];
    const existing = new Set(list.map((route) => String(route.name || "").toLowerCase()));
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

  function isOpenOverworldNetherDimensions(fromDim, toDim) {
    return (fromDim === "minecraft:overworld" && toDim === "minecraft:the_nether")
      || (fromDim === "minecraft:the_nether" && toDim === "minecraft:overworld");
  }

  function crossingStopsToInsert(fromId, toId, entranceId, exitId) {
    const stops = [];
    if (fromId !== entranceId) stops.push(entranceId);
    if (toId !== exitId) stops.push(exitId);
    return stops;
  }

  function rankPortalCrossingPairs(from, to, validPairs) {
    if (!from || !to || !Array.isArray(validPairs)) return [];
    const seenPairIds = new Set();
    const candidates = [];
    for (const valid of validPairs) {
      if (!valid || !valid.pair || !valid.ow || !valid.nether) continue;
      const { pair, ow, nether } = valid;
      const pairId = String(pair.id ?? `${ow.id}:${nether.id}`);
      if (seenPairIds.has(pairId)) continue;
      seenPairIds.add(pairId);
      const entrance = from.dimension === "minecraft:overworld" ? ow : nether;
      const exit = from.dimension === "minecraft:overworld" ? nether : ow;
      const leg1Dist = Math.hypot(entrance.x - from.x, entrance.z - from.z);
      const leg2Dist = Math.hypot(to.x - exit.x, to.z - exit.z);
      const combinedDist = leg1Dist + leg2Dist;
      const stopsToInsert = crossingStopsToInsert(from.id, to.id, entrance.id, exit.id);
      candidates.push({
        pairId,
        pair,
        entrance,
        exit,
        leg1Dist,
        leg2Dist,
        combinedDist,
        stopsToInsert,
      });
    }
    candidates.sort((a, b) =>
      a.combinedDist - b.combinedDist ||
      String(a.entrance?.name || "").localeCompare(String(b.entrance?.name || "")) ||
      a.pairId.localeCompare(b.pairId)
    );
    return candidates;
  }

  function computeEventStatus(event, now = Date.now()) {
    if (!event || !(event.publishedAt > 0)) return "draft";
    if (event.cancelledAt > 0) return "cancelled";
    if (now < event.startsAt) return "scheduled";
    if (event.endsAt > 0 && now >= event.endsAt) return "ended";
    return "live";
  }

  function lookupPin(pinMap, id) {
    if (!pinMap || id == null || id === "") return null;
    if (pinMap instanceof Map) {
      return pinMap.get(id) || pinMap.get(String(id)) || null;
    }
    const key = String(id);
    return Object.prototype.hasOwnProperty.call(pinMap, key) ? pinMap[key] : null;
  }

  function pinMapSize(pinMap) {
    if (!pinMap) return 0;
    if (pinMap instanceof Map) return pinMap.size;
    return Object.keys(pinMap).length;
  }

  function computeEventDestination(event, pinMap, opts = {}) {
    const stored = event?.destination && typeof event.destination === "object" ? event.destination : null;
    const includeHunt = opts.includeHunt !== false;
    const fallbackToStoredWhenEmpty = Boolean(opts.fallbackToStoredWhenEmpty);
    const hasPins = pinMapSize(pinMap) > 0;

    if (includeHunt && (event?.huntMode === true || (stored && stored.type === "hunt"))) {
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
      const stopIds = Array.isArray(event.routePinIds) ? event.routePinIds : [];
      if (fallbackToStoredWhenEmpty && !hasPins && stored && stored.type === "route") return stored;
      const stops = stopIds.map((id) => {
        const pin = lookupPin(pinMap, id);
        if (!pin) {
          return { id: String(id), name: "", dimension: "", x: 0, z: 0, missing: true };
        }
        return {
          id: String(pin.id),
          name: pin.name || "",
          dimension: pin.dimension || "",
          x: Number(pin.x) || 0,
          z: Number(pin.z) || 0,
          missing: false,
        };
      });
      const resolved = stops.filter((stop) => !stop.missing);
      const firstStop = resolved.length ? {
        id: resolved[0].id,
        name: resolved[0].name,
        dimension: resolved[0].dimension,
        x: resolved[0].x,
        z: resolved[0].z,
      } : null;
      return {
        type: "route",
        available: resolved.length > 0,
        stopCount: stops.length,
        missingStops: stops.length - resolved.length,
        firstStop,
        stops,
      };
    }

    const pin = lookupPin(pinMap, event?.areaPinId);
    if (pin && Number(pin.radius) > 0) {
      return {
        type: "area",
        available: true,
        pinId: String(pin.id),
        name: pin.name || "",
        dimension: pin.dimension || "",
        x: Number(pin.x) || 0,
        y: Number(pin.y) || 0,
        z: Number(pin.z) || 0,
        radius: Number(pin.radius) || 0,
      };
    }
    if (fallbackToStoredWhenEmpty && !hasPins && stored && stored.type === "area") return stored;
    return {
      type: "area",
      available: false,
      pinId: String(event?.areaPinId || ""),
      name: "",
      dimension: "",
      x: 0,
      y: 0,
      z: 0,
      radius: 0,
    };
  }

  function describeEventDestination(destination, opts = {}) {
    const formatDimName = typeof opts.formatDimName === "function" ? opts.formatDimName : (d) => d;
    const isPublic = opts.style === "public";
    const isHunt = opts.huntMode === true || destination?.type === "hunt";

    if (!destination) {
      return isPublic ? "Destination unavailable." : "Destination unavailable";
    }

    if (isPublic) {
      if (isHunt) {
        const stageCount = Number.isFinite(Number(destination.stageCount))
          ? Number(destination.stageCount)
          : (Number.isFinite(Number(destination.stopCount)) ? Number(destination.stopCount) : 0);
        const mode = destination.sequentialClues === false ? "Open clues" : "Progressive clues";
        return stageCount > 0
          ? `Scavenger Hunt · ${stageCount} stage${stageCount === 1 ? "" : "s"} · ${mode}`
          : `Scavenger Hunt · ${mode}`;
      }
      if (destination.type === "area") {
        if (!destination.available) return "Area unavailable.";
        const name = destination.name || "Area";
        const dimension = destination.dimension ? `${formatDimName(destination.dimension)} · ` : "";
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

    if (destination.type === "area") {
      if (!destination.available) {
        const pin = destination.pinId ? `pin ${destination.pinId}` : "area pin";
        return `Area unavailable · ${pin} is missing or has no radius`;
      }
      const name = destination.name || "Unnamed area";
      return `Area ${name} · ${formatDimName(destination.dimension)} · X ${destination.x}, Z ${destination.z} · radius ${destination.radius}`;
    }
    if (isHunt) {
      const stageCount = Math.max(0, Number(destination.stageCount) || Number(destination.stopCount) || 0);
      const missingStops = Math.max(0, Number(destination.missingStops) || 0);
      let text = `Scavenger hunt · ${stageCount} stage${stageCount === 1 ? "" : "s"}`;
      if (destination.sequentialClues === false) text += " · open clues";
      else text += " · sequential clues";
      if (missingStops > 0) text += ` · ${missingStops} missing pin${missingStops === 1 ? "" : "s"}`;
      if (!destination.available) text += " · unavailable";
      return text;
    }
    if (destination.type === "route") {
      const stopCount = Math.max(0, Number(destination.stopCount) || 0);
      const missingStops = Math.max(0, Number(destination.missingStops) || 0);
      let text = `Route · ${stopCount} stop${stopCount === 1 ? "" : "s"}`;
      if (missingStops > 0) text += ` · ${missingStops} missing pin${missingStops === 1 ? "" : "s"}`;
      if (!destination.available) text += " · unavailable";
      else if (destination.firstStop) text += ` · starts at ${destination.firstStop.name || destination.firstStop.id}`;
      return text;
    }
    return "Destination unavailable";
  }

  function normalizeAtlasQuery(raw) {
    return String(raw ?? "").normalize("NFD").replace(/\p{M}/gu, "")
      .toLowerCase().replace(/[:_/-]/g, " ").replace(/\s+/g, " ").trim();
  }

  function scoreAtlasSearchText(query, primary, secondary = "") {
    const q = normalizeAtlasQuery(query);
    if (!q) return 0;
    const p = normalizeAtlasQuery(primary);
    const s = normalizeAtlasQuery(secondary);
    const combined = s ? `${p} ${s}` : p;
    const terms = q.split(" ");
    if (!terms.every((term) => combined.includes(term))) return 0;
    if (p === q) return 100;
    if (p.startsWith(q)) return 80;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|\\s)${escaped}`).test(p)) return 60;
    if (p.includes(q)) return 40;
    if (s && s.includes(q)) return 25;
    return 10;
  }

  function getAtlasDimensionGroup(dimLabels) {
    if (!dimLabels.length) return "Other";
    return dimLabels.length === 1 ? dimLabels[0] : "Multi-dimension";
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
    return source.slice(0, COMMUNITY_EVENT_ROUTE_MAX)
      .map((clue) => (typeof clue === "string" ? clue.trim() : ""))
      .filter(Boolean);
  }

  function getPublicEventDimensions(event, destination, dimLabelFn) {
    if (!event || event.huntMode === true || !destination) return [];
    if (destination.type === "area") {
      return destination.available && destination.dimension
        ? [dimLabelFn(destination.dimension)]
        : [];
    }
    if (destination.type === "route" && Array.isArray(destination.stops)) {
      return [...new Set(
        destination.stops
          .filter((stop) => stop && !stop.missing && stop.dimension)
          .map((stop) => dimLabelFn(stop.dimension))
      )];
    }
    return [];
  }

  function compareScoredItems(a, b) {
    return b.score - a.score
      || a.title.localeCompare(b.title)
      || a.dimensionGroup.localeCompare(b.dimensionGroup)
      || a.id.localeCompare(b.id);
  }

  function rankUnifiedAtlasResults(opts = {}) {
    const q = normalizeAtlasQuery(opts.query);
    if (!q) {
      return { places: [], collections: [], events: [] };
    }
    const pins = Array.isArray(opts.pins) ? opts.pins : [];
    const collections = Array.isArray(opts.collections) ? opts.collections : [];
    const events = Array.isArray(opts.events) ? opts.events : [];
    const communityEnabled = Boolean(opts.communityEnabled);
    const now = typeof opts.now === "number" && Number.isFinite(opts.now) ? opts.now : Date.now();
    const inCollectionView = typeof opts.inCollectionView === "function" ? opts.inCollectionView : null;
    const getCategoryLabel = typeof opts.getCategoryLabel === "function"
      ? opts.getCategoryLabel
      : (cat) => (typeof cat === "string" && cat ? cat : "Other");
    const getDimLabel = typeof opts.getDimLabel === "function"
      ? opts.getDimLabel
      : (dim) => (typeof dim === "string" && dim ? dim : "Overworld");
    const isEventVisible = typeof opts.isEventVisible === "function" ? opts.isEventVisible : null;

    const placeMatches = [];
    for (const pin of pins) {
      if (!pin) continue;
      if (inCollectionView && !inCollectionView(pin)) continue;
      const category = getCategoryLabel(pin.category);
      const dimension = getDimLabel(pin.dimension);
      const kind = pin.radius > 0 ? "Area" : "Waypoint";
      const score = scoreAtlasSearchText(q, pin.name, `${category} ${dimension} ${pin.dimension || ""} ${kind}`);
      if (score <= 0) continue;
      const id = String(pin.id);
      placeMatches.push({
        id,
        title: pin.name,
        category,
        dimension,
        dimensionGroup: dimension,
        kind,
        score,
        pin,
      });
    }

    const pinById = new Map(pins.filter(Boolean).map((pin) => [pin.id, pin]));
    const collectionMatches = [];
    for (const group of collections) {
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
      const dimLabels = [...new Set(validMembers.map((pin) => getDimLabel(pin.dimension)))];
      const dimensionGroup = getAtlasDimensionGroup(dimLabels);
      const groupTitle = group.name || "Collection";
      const score = scoreAtlasSearchText(q, groupTitle, `Collection ${dimLabels.join(" ")}`);
      if (score <= 0) continue;
      collectionMatches.push({
        id: group.id,
        title: groupTitle,
        dimensionGroup,
        memberCount: validMembers.length,
        validMembers,
        score,
        group,
      });
    }

    const eventMatches = [];
    if (communityEnabled) {
      for (const event of events) {
        if (!event || !(event.publishedAt > 0)) continue;
        if (isEventVisible && !isEventVisible(event)) continue;
        const eventTitle = event.title || "Event";
        const status = computeEventStatus(event, now);
        const statusLabel = EVENT_STATUS_LABELS[status] || EVENT_STATUS_LABELS.scheduled;
        const isHunt = event.huntMode === true;
        const description = typeof event.description === "string" ? event.description : "";
        const destination = computeEventDestination(event, pinById, {
          includeHunt: true,
          fallbackToStoredWhenEmpty: true,
        });
        const destinationText = describeEventDestination(destination, {
          formatDimName: getDimLabel,
          huntMode: isHunt,
          style: "public",
        });
        const dimLabels = getPublicEventDimensions(event, destination, getDimLabel);
        const dimensionGroup = isHunt ? "Scavenger hunts" : getAtlasDimensionGroup(dimLabels);
        const publicExtras = isHunt
          ? ["Scavenger Hunt", ...getPublicEventClueTexts(event)]
          : [destinationText, ...dimLabels];
        const secondary = [description, statusLabel, "Event", ...publicExtras].join(" ");
        const score = scoreAtlasSearchText(q, eventTitle, secondary);
        if (score <= 0) continue;
        eventMatches.push({
          id: String(event.id),
          title: eventTitle,
          status,
          statusLabel,
          isHunt,
          dimensionGroup,
          destination,
          destinationText,
          score,
          event,
        });
      }
    }

    placeMatches.sort(compareScoredItems);
    collectionMatches.sort(compareScoredItems);
    eventMatches.sort(compareScoredItems);

    return {
      places: placeMatches,
      collections: collectionMatches,
      events: eventMatches,
    };
  }

  const AtlasDomain = Object.freeze({
    ATLAS_VIEW_VERSION,
    ATLAS_QUERY_KEYS,
    ROUTE_STOP_LIMIT,
    ROUTE_LIBRARY_LIMIT,
    ROUTE_NAME_MAX,
    SHARED_COLLECTION_LIMIT,
    MAX_WORLD_COORD,
    COMMUNITY_EVENT_ROUTE_MIN,
    COMMUNITY_EVENT_ROUTE_MAX,
    DIM_HASH_ALIASES,
    clampCoord,
    clampZoom,
    parseMapHash,
    formatMapHash,
    parseAtlasIdParam,
    buildAtlasViewUrl,
    parseAtlasViewParams,
    parseAtlasRouteImportLink,
    cleanRouteName,
    sanitizeRouteIds,
    sanitizeRouteLibrary,
    makeUniqueRouteName,
    makeUniqueCopyName,
    isOpenOverworldNetherDimensions,
    crossingStopsToInsert,
    rankPortalCrossingPairs,
    computeEventStatus,
    computeEventDestination,
    describeEventDestination,
    normalizeAtlasQuery,
    scoreAtlasSearchText,
    rankUnifiedAtlasResults,
  });

  if (typeof globalThis !== "undefined") {
    globalThis.McWebViewAtlasDomain = AtlasDomain;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = AtlasDomain;
  }
})();
