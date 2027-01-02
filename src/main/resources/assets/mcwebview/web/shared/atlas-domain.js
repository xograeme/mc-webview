(() => {
  "use strict";

  const ATLAS_VIEW_VERSION = "1";
  const ATLAS_QUERY_KEYS = Object.freeze([
    "atlas",
    "layers",
    "collection",
    "route",
    "routeVisible",
    "routePack",
    "tour",
    "event",
    "pin",
    "area",
  ]);
  const ROUTE_STOP_LIMIT = 20;
  const ROUTE_LIBRARY_LIMIT = 24;
  const ROUTE_NAME_MAX = 64;
  const ROUTE_PACK_VERSION = 1;
  const ROUTE_PACK_MAX_BYTES = 32768;
  const ROUTE_PACK_MAX_URL_LENGTH = 2048;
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

  function utf8ByteLength(str) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str).length;
    if (typeof Buffer !== "undefined") return Buffer.byteLength(str, "utf8");
    return str.length;
  }

  function utf8ToBase64Url(str) {
    let bytes;
    if (typeof TextEncoder !== "undefined") {
      bytes = new TextEncoder().encode(str);
    } else if (typeof Buffer !== "undefined") {
      bytes = Buffer.from(str, "utf8");
    } else {
      throw new Error("UTF-8 encoding unavailable.");
    }
    let b64;
    if (typeof Buffer !== "undefined") {
      b64 = Buffer.from(bytes).toString("base64");
    } else {
      let bin = "";
      for (let i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
      }
      b64 = btoa(bin);
    }
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function base64UrlToUtf8(encoded) {
    if (typeof encoded !== "string" || !encoded || !/^[A-Za-z0-9_-]+={0,2}$/.test(encoded)) {
      return null;
    }
    const stripped = encoded.replace(/=+$/g, "");
    if (!stripped || stripped.length % 4 === 1) return null;
    const remainder = stripped.length % 4;
    const padded = stripped.replace(/-/g, "+").replace(/_/g, "/") + (remainder === 0 ? "" : "=".repeat(4 - remainder));
    try {
      if (typeof Buffer !== "undefined") {
        const bytes = Buffer.from(padded, "base64");
        if (typeof TextDecoder !== "undefined") {
          return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        }
        return bytes.toString("utf8");
      }
      const bin = atob(padded);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  }

  function serializeRoutePack(routes, { selectedIds } = {}) {
    const list = Array.isArray(routes) ? routes : [];
    const filterSet = selectedIds instanceof Set
      ? (selectedIds.size > 0 ? selectedIds : null)
      : (Array.isArray(selectedIds) && selectedIds.length > 0 ? new Set(selectedIds) : null);
    const serialized = [];
    for (const item of list) {
      if (serialized.length >= ROUTE_LIBRARY_LIMIT) break;
      if (!item || typeof item !== "object") continue;
      if (filterSet && !filterSet.has(item.id)) continue;
      const ids = sanitizeRouteIds(item.ids, ROUTE_STOP_LIMIT);
      if (ids.length === 0) continue;
      const name = cleanRouteName(item.name) || `Route ${serialized.length + 1}`;
      serialized.push({ name, ids });
    }
    if (serialized.length === 0) {
      return { ok: false, error: "Select at least one saved route with a stop to export." };
    }
    const pack = { version: ROUTE_PACK_VERSION, routes: serialized };
    return { ok: true, pack, json: JSON.stringify(pack) };
  }

  function encodeRoutePackShareUrl(baseHref, routes, { selectedIds, demoMode } = {}) {
    const serialized = serializeRoutePack(routes, { selectedIds });
    if (!serialized.ok) return serialized;
    let url;
    try {
      url = new URL(baseHref);
    } catch {
      return { ok: false, error: "Invalid base URL for route pack link." };
    }
    for (const key of ATLAS_QUERY_KEYS) url.searchParams.delete(key);
    url.searchParams.delete("demo");
    const encoded = utf8ToBase64Url(serialized.json);
    url.searchParams.set("atlas", ATLAS_VIEW_VERSION);
    url.searchParams.set("routePack", encoded);
    if (demoMode) url.searchParams.set("demo", "1");
    if (url.href.length > ROUTE_PACK_MAX_URL_LENGTH) {
      return {
        ok: false,
        error: "Selected routes are too large for a share link. Use Export JSON instead.",
      };
    }
    return { ok: true, url: url.href, count: serialized.pack.routes.length };
  }

  function extractRoutePackJson(trimmed) {
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      return { ok: true, json: trimmed };
    }
    if (trimmed.includes("routePack=")) {
      let params;
      try {
        if (trimmed.startsWith("?")) {
          params = new URLSearchParams(trimmed);
        } else if (trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.startsWith("/")) {
          params = new URL(trimmed, "http://localhost").searchParams;
        } else {
          params = new URLSearchParams(trimmed);
        }
      } catch {
        return { ok: false, error: "Malformed route pack share link." };
      }
      if (params.has("atlas") && params.get("atlas") !== ATLAS_VIEW_VERSION) {
        return { ok: false, error: "Unsupported atlas version in route pack link." };
      }
      const encoded = params.get("routePack");
      if (!encoded) {
        return { ok: false, error: "Route pack share link is missing pack data." };
      }
      const decoded = base64UrlToUtf8(encoded);
      if (decoded === null) {
        return { ok: false, error: "Malformed route pack share link encoding." };
      }
      if (utf8ByteLength(decoded) > ROUTE_PACK_MAX_BYTES) {
        return { ok: false, error: `Route pack exceeds maximum size (${ROUTE_PACK_MAX_BYTES} bytes).` };
      }
      return { ok: true, json: decoded };
    }
    return { ok: true, json: trimmed };
  }

  function parseRoutePackInput(rawInput, { existingRoutes = [], pinIds = null } = {}) {
    if (typeof rawInput !== "string") {
      return { ok: false, error: "Paste a route pack JSON or share link first." };
    }
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { ok: false, error: "Paste a route pack JSON or share link first." };
    }
    if (utf8ByteLength(trimmed) > ROUTE_PACK_MAX_BYTES) {
      return { ok: false, error: `Route pack exceeds maximum size (${ROUTE_PACK_MAX_BYTES} bytes).` };
    }
    const extracted = extractRoutePackJson(trimmed);
    if (!extracted.ok) return extracted;
    let parsed;
    try {
      parsed = JSON.parse(extracted.json);
    } catch {
      return { ok: false, error: "Invalid route pack JSON or share link." };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Route pack must be a JSON object." };
    }
    if (parsed.version !== ROUTE_PACK_VERSION) {
      return { ok: false, error: `Unsupported route pack version (expected version ${ROUTE_PACK_VERSION}).` };
    }
    if (!Array.isArray(parsed.routes)) {
      return { ok: false, error: "Route pack is missing a valid routes array." };
    }
    if (parsed.routes.length === 0) {
      return { ok: false, error: "Route pack does not contain any routes." };
    }
    const existingNames = new Set(
      (Array.isArray(existingRoutes) ? existingRoutes : [])
        .map((r) => cleanRouteName(r?.name).toLowerCase())
        .filter(Boolean)
    );
    const pinIdSet = pinIds instanceof Set
      ? pinIds
      : (Array.isArray(pinIds) ? new Set(pinIds.map(String)) : null);
    const routes = [];
    for (let i = 0; i < parsed.routes.length; i++) {
      const item = parsed.routes[i];
      if (!item || typeof item !== "object" || !Array.isArray(item.ids)) continue;
      const fallbackName = `Route ${routes.length + 1}`;
      const name = cleanRouteName(item.name) || fallbackName;
      if (item.ids.length > ROUTE_STOP_LIMIT) {
        return {
          ok: false,
          error: `Route "${name}" has ${item.ids.length} stops (maximum is ${ROUTE_STOP_LIMIT}).`,
        };
      }
      const ids = item.ids.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 120);
      if (ids.length === 0) continue;
      const nameCollision = existingNames.has(name.toLowerCase());
      const missingStopCount = pinIdSet ? ids.filter((id) => !pinIdSet.has(id)).length : 0;
      routes.push({
        name,
        ids,
        stopCount: ids.length,
        missingStopCount,
        nameCollision,
      });
    }
    if (routes.length === 0) {
      return { ok: false, error: "Route pack does not contain any valid routes with stops." };
    }
    const collisionCount = routes.filter((r) => r.nameCollision).length;
    const totalMissingStops = routes.reduce((sum, r) => sum + r.missingStopCount, 0);
    return { ok: true, routes, collisionCount, totalMissingStops };
  }

  function applyRoutePackImport(
    existingRoutes,
    packRoutes,
    { conflictMode = "keep-both", limit = ROUTE_LIBRARY_LIMIT, now = Date.now(), makeId } = {}
  ) {
    const result = (Array.isArray(existingRoutes) ? existingRoutes : []).map((r) => ({
      ...r,
      ids: Array.isArray(r?.ids) ? [...r.ids] : [],
    }));
    const existingLower = new Set(result.map((r) => cleanRouteName(r?.name).toLowerCase()).filter(Boolean));
    const incoming = Array.isArray(packRoutes) ? packRoutes : [];
    const ts = typeof now === "number" && Number.isFinite(now) ? Math.floor(now) : Date.now();
    const idFactory = typeof makeId === "function"
      ? makeId
      : (_route, idx) => `rt-${ts}-${idx}-${Math.random().toString(36).slice(2, 7)}`;
    let importedCount = 0;
    let skippedDuplicates = 0;
    let skippedCapacity = 0;
    for (let i = 0; i < incoming.length; i++) {
      const route = incoming[i];
      if (!route || typeof route !== "object") continue;
      const ids = sanitizeRouteIds(route.ids, ROUTE_STOP_LIMIT).filter((id) => id.length > 0);
      if (ids.length === 0) continue;
      const rawName = cleanRouteName(route.name) || `Route ${result.length + 1}`;
      const lower = rawName.toLowerCase();
      if (conflictMode === "skip-duplicates" && existingLower.has(lower)) {
        skippedDuplicates++;
        continue;
      }
      if (result.length >= limit) {
        skippedCapacity++;
        continue;
      }
      const finalName = existingLower.has(lower)
        ? makeUniqueRouteName(result, rawName)
        : rawName;
      result.push({
        id: String(idFactory(route, i)),
        name: finalName,
        ids,
        updatedAt: ts,
      });
      existingLower.add(finalName.toLowerCase());
      importedCount++;
    }
    return {
      routes: result,
      importedCount,
      skippedDuplicates,
      skippedCapacity,
    };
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

  function isHubDimension(dim) {
    return dim === "minecraft:overworld" || dim === "minecraft:the_nether";
  }

  function hubDimensionLabel(dim) {
    return dim === "minecraft:the_nether" ? "The Nether" : "Overworld";
  }

  function compareHubHeapItems(a, b) {
    const diff = a.cost - b.cost;
    if (Math.abs(diff) > 1e-12) return diff;
    if (a.hops !== b.hops) return a.hops - b.hops;
    if (a.isComplete !== b.isComplete) return a.isComplete ? -1 : 1;
    return a.tieKey.localeCompare(b.tieKey);
  }

  function heapPush(heap, item) {
    heap.push(item);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (compareHubHeapItems(heap[idx], heap[parent]) >= 0) break;
      const tmp = heap[idx];
      heap[idx] = heap[parent];
      heap[parent] = tmp;
      idx = parent;
    }
  }

  function heapPop(heap) {
    if (!heap.length) return null;
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let idx = 0;
      const len = heap.length;
      while (true) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && compareHubHeapItems(heap[left], heap[smallest]) < 0) smallest = left;
        if (right < len && compareHubHeapItems(heap[right], heap[smallest]) < 0) smallest = right;
        if (smallest === idx) break;
        const tmp = heap[idx];
        heap[idx] = heap[smallest];
        heap[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  }

  function hubStopsToInsert(fromId, toId, chosenPairs) {
    const stops = [];
    for (const step of chosenPairs) {
      for (const pinId of [step.entrance.id, step.exit.id]) {
        const prevId = stops.length ? stops[stops.length - 1] : fromId;
        if (pinId !== prevId) stops.push(pinId);
      }
    }
    if (stops.length && stops[stops.length - 1] === toId) {
      stops.pop();
    }
    return stops;
  }

  function rankPortalHubPaths(
    from,
    to,
    validPairs,
    { maxHops = 3, maxResults = 6, maxExpansions = 2500, requireShorterThanDirect = false } = {}
  ) {
    if (!from || !to || !isHubDimension(from.dimension) || !isHubDimension(to.dimension)) {
      return [];
    }
    if (!Array.isArray(validPairs) || validPairs.length === 0) return [];
    const seenPairIds = new Set();
    const pairs = [];
    for (const valid of validPairs) {
      if (!valid || !valid.pair || !valid.ow || !valid.nether) continue;
      const pairId = String(valid.pair.id ?? `${valid.ow.id}:${valid.nether.id}`);
      if (seenPairIds.has(pairId)) continue;
      seenPairIds.add(pairId);
      pairs.push({ pairId, pair: valid.pair, ow: valid.ow, nether: valid.nether });
    }
    if (!pairs.length) return [];

    const hopLimit = Math.max(1, Math.min(8, Math.floor(maxHops) || 3));
    const resultLimit = Math.max(1, Math.min(50, Math.floor(maxResults) || 6));
    const expansionLimit = Math.max(1, Math.min(20000, Math.floor(maxExpansions) || 2500));
    const directDist = from.dimension === to.dimension
      ? Math.hypot(to.x - from.x, to.z - from.z)
      : Infinity;
    const distCap = requireShorterThanDirect && Number.isFinite(directDist)
      ? directDist - 1e-6
      : Infinity;

    const heap = [];
    heapPush(heap, {
      isComplete: false,
      cost: 0,
      hops: 0,
      cur: from,
      curDim: from.dimension,
      usedPairIds: new Set(),
      chosenPairs: [],
      walkingLegs: [],
      dimSwitches: [],
      tieKey: "",
    });

    const results = [];
    let expansions = 0;

    while (heap.length > 0 && results.length < resultLimit) {
      const node = heapPop(heap);
      if (node.cost >= distCap) break;

      if (node.isComplete) {
        results.push({
          pathId: node.tieKey,
          hops: node.hops,
          pairs: node.chosenPairs,
          walkingLegs: node.walkingLegs,
          dimSwitches: node.dimSwitches,
          combinedDist: node.cost,
          stopsToInsert: hubStopsToInsert(from.id, to.id, node.chosenPairs),
        });
        continue;
      }

      if (expansions >= expansionLimit) break;
      expansions++;

      if (node.hops >= 1 && node.curDim === to.dimension) {
        const finalDist = Math.hypot(to.x - node.cur.x, to.z - node.cur.z);
        const totalCost = node.cost + finalDist;
        if (totalCost < distCap) {
          heapPush(heap, {
            isComplete: true,
            cost: totalCost,
            hops: node.hops,
            chosenPairs: node.chosenPairs,
            walkingLegs: [
              ...node.walkingLegs,
              { from: node.cur, to, dimension: node.curDim, distance: finalDist },
            ],
            dimSwitches: node.dimSwitches,
            tieKey: node.tieKey,
          });
        }
      }

      if (node.hops >= hopLimit) continue;

      const nextDim = node.curDim === "minecraft:overworld" ? "minecraft:the_nether" : "minecraft:overworld";
      const dimSwitchLabel = `${hubDimensionLabel(node.curDim)} → ${hubDimensionLabel(nextDim)}`;
      for (const candidate of pairs) {
        if (node.usedPairIds.has(candidate.pairId)) continue;
        const entrance = node.curDim === "minecraft:overworld" ? candidate.ow : candidate.nether;
        const exit = node.curDim === "minecraft:overworld" ? candidate.nether : candidate.ow;
        const legDist = Math.hypot(entrance.x - node.cur.x, entrance.z - node.cur.z);
        const nextCost = node.cost + legDist;
        if (nextCost >= distCap) continue;
        const nextUsed = new Set(node.usedPairIds);
        nextUsed.add(candidate.pairId);
        const nextTieKey = node.tieKey ? `${node.tieKey}->${candidate.pairId}` : candidate.pairId;
        heapPush(heap, {
          isComplete: false,
          cost: nextCost,
          hops: node.hops + 1,
          cur: exit,
          curDim: nextDim,
          usedPairIds: nextUsed,
          chosenPairs: [
            ...node.chosenPairs,
            { pairId: candidate.pairId, pair: candidate.pair, entrance, exit },
          ],
          walkingLegs: [
            ...node.walkingLegs,
            { from: node.cur, to: entrance, dimension: node.curDim, distance: legDist },
          ],
          dimSwitches: [...node.dimSwitches, dimSwitchLabel],
          tieKey: nextTieKey,
        });
      }
    }

    return results;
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

  function measureRouteLegs(legs) {
    let ascent = 0;
    let descent = 0;
    let elevationLegs = 0;
    let equivalentDistance = 0;
    let equivalentLegs = 0;
    let walkingLegs = 0;
    for (const leg of legs) {
      if (leg?.kind !== "walk" || !leg.from || !leg.to
        || leg.from.dimension !== leg.to.dimension) continue;
      walkingLegs++;
      if (Number.isFinite(leg.from.y) && Number.isFinite(leg.to.y)) {
        const rise = leg.to.y - leg.from.y;
        ascent += Math.max(0, rise);
        descent += Math.max(0, -rise);
        elevationLegs++;
      }
      const factor = leg.from.dimension === "minecraft:the_nether" ? 8
        : leg.from.dimension === "minecraft:overworld" ? 1 : 0;
      if (factor && Number.isFinite(leg.distance) && leg.distance >= 0) {
        equivalentDistance += leg.distance * factor;
        equivalentLegs++;
      }
    }
    return { ascent, descent, elevationLegs, equivalentDistance, equivalentLegs, walkingLegs };
  }

  const AtlasDomain = Object.freeze({
    measureRouteLegs,
    ATLAS_VIEW_VERSION,
    ATLAS_QUERY_KEYS,
    ROUTE_STOP_LIMIT,
    ROUTE_LIBRARY_LIMIT,
    ROUTE_NAME_MAX,
    ROUTE_PACK_VERSION,
    ROUTE_PACK_MAX_BYTES,
    ROUTE_PACK_MAX_URL_LENGTH,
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
    serializeRoutePack,
    encodeRoutePackShareUrl,
    parseRoutePackInput,
    applyRoutePackImport,
    isOpenOverworldNetherDimensions,
    crossingStopsToInsert,
    rankPortalCrossingPairs,
    rankPortalHubPaths,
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
