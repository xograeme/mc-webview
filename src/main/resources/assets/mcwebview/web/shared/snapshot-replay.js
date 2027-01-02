(() => {
  "use strict";

  const SCHEMA_VERSION = 1;
  const MAX_INPUT_BYTES = 4 * 1024 * 1024;
  const MAX_PINS = 64;
  const MAX_ROUTE_STOPS = 32;
  const MAX_FRAMES = 120;
  const MAX_TILES = 4;
  const MAX_TILE_DECODED_BYTES = 512 * 1024;
  const MAX_WORLD_COORD = 30000000;
  const MAX_SUPERTILE_INDEX = Math.ceil(MAX_WORLD_COORD / 8192);
  const MAX_RELATIVE_MS = 30 * 24 * 60 * 60 * 1000;
  const MAX_COUNT = 1000000000;
  const MAX_TPS = 1000;
  const MAX_MSPT = 1000000;
  const MAX_PNG_EDGE = 512;
  const TILE_SCALE = 16;
  const TILE_SIZE = 512;
  const MAX_CACHED_TILE_OBJECTS = 4;

  const DIMENSIONS = Object.freeze([
    "minecraft:overworld",
    "minecraft:the_nether",
    "minecraft:the_end",
  ]);
  const DIMENSION_SET = new Set(DIMENSIONS);
  const PIN_COLORS = Object.freeze([
    "#38bdf8",
    "#22c55e",
    "#eab308",
    "#f97316",
    "#c084fc",
    "#f43f5e",
  ]);
  const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

  let adapterSequence = 0;

  function invalid(message) {
    const error = new TypeError("Invalid replay bundle: " + message);
    error.code = "INVALID_REPLAY_BUNDLE";
    return error;
  }

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function expectObject(value, label) {
    if (!isPlainObject(value)) throw invalid(`${label} must be an object`);
    return value;
  }

  function expectExactKeys(value, allowedKeys, label) {
    expectObject(value, label);
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw invalid(`${label} must not contain symbol keys`);
    }
    const allowed = new Set(allowedKeys);
    for (const key of Object.keys(value)) {
      if (!allowed.has(key)) throw invalid(`${label} contains unknown field "${key}"`);
    }
  }

  function expectRequiredKeys(value, requiredKeys, label) {
    for (const key of requiredKeys) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) {
        throw invalid(`${label} is missing field "${key}"`);
      }
    }
  }

  function utf8ByteLength(text) {
    if (typeof globalThis.TextEncoder === "function") {
      return new globalThis.TextEncoder().encode(text).length;
    }
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff
        && i + 1 < text.length
        && text.charCodeAt(i + 1) >= 0xdc00
        && text.charCodeAt(i + 1) <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    }
    return bytes;
  }

  function parseInput(input) {
    let text;
    if (typeof input === "string") {
      if (input.length > MAX_INPUT_BYTES) throw invalid("input exceeds the 4 MiB limit");
      if (utf8ByteLength(input) > MAX_INPUT_BYTES) throw invalid("input exceeds the 4 MiB limit");
      text = input;
    } else if (isPlainObject(input)) {
      try {
        text = JSON.stringify(input);
      } catch (error) {
        throw invalid("input object is not JSON serializable");
      }
      if (typeof text !== "string") throw invalid("input object is not JSON serializable");
      if (text.length > MAX_INPUT_BYTES || utf8ByteLength(text) > MAX_INPUT_BYTES) {
        throw invalid("input exceeds the 4 MiB limit");
      }
    } else {
      throw invalid("input must be an object or JSON text");
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw invalid("input is not valid JSON");
    }
    return expectObject(parsed, "bundle");
  }

  function expectFiniteNumber(value, label, min, max) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw invalid(`${label} must be a finite number`);
    }
    if (value < min || value > max) {
      throw invalid(`${label} is out of range`);
    }
    return value === 0 ? 0 : value;
  }

  function expectInteger(value, label, min, max) {
    const n = expectFiniteNumber(value, label, min, max);
    if (!Number.isInteger(n)) throw invalid(`${label} must be an integer`);
    return n;
  }

  function expectOptionalInteger(object, key, label, min, max) {
    if (!Object.prototype.hasOwnProperty.call(object, key)) return undefined;
    return expectInteger(object[key], `${label}.${key}`, min, max);
  }

  function expectDimension(value, label) {
    if (typeof value !== "string" || !DIMENSION_SET.has(value)) {
      throw invalid(`${label} must be a canonical Minecraft dimension`);
    }
    return value;
  }

  function decodeBase64(text, label) {
    if (typeof text !== "string" || text.length === 0) {
      throw invalid(`${label} must be non-empty base64 text`);
    }
    if (text.startsWith("data:")) {
      throw invalid(`${label} must be plain base64 without a data: prefix`);
    }
    if (text.length > Math.ceil(MAX_TILE_DECODED_BYTES / 3) * 4) {
      throw invalid(`${label} exceeds the 512 KiB decoded tile limit`);
    }
    if (text.length % 4 !== 0 || !BASE64_PATTERN.test(text)) {
      throw invalid(`${label} is not valid base64`);
    }
    const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
    const byteLength = (text.length / 4) * 3 - padding;
    if (byteLength > MAX_TILE_DECODED_BYTES) {
      throw invalid(`${label} exceeds the 512 KiB decoded tile limit`);
    }
    const output = new Uint8Array(byteLength);
    let out = 0;
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (let i = 0; i < text.length; i += 4) {
      const c0 = alphabet.indexOf(text.charAt(i));
      const c1 = alphabet.indexOf(text.charAt(i + 1));
      const c2Char = text.charAt(i + 2);
      const c3Char = text.charAt(i + 3);
      const c2 = c2Char === "=" ? 0 : alphabet.indexOf(c2Char);
      const c3 = c3Char === "=" ? 0 : alphabet.indexOf(c3Char);
      if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw invalid(`${label} is not valid base64`);
      const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
      if (out < byteLength) output[out++] = (triplet >> 16) & 0xff;
      if (out < byteLength) output[out++] = (triplet >> 8) & 0xff;
      if (out < byteLength) output[out++] = triplet & 0xff;
    }
    return output;
  }

  function readU32BE(bytes, offset) {
    return ((bytes[offset] << 24) >>> 0)
      + (bytes[offset + 1] << 16)
      + (bytes[offset + 2] << 8)
      + bytes[offset + 3];
  }

  function inspectPng(bytes, label) {
    if (bytes.length < PNG_SIGNATURE.length) throw invalid(`${label} is not a PNG`);
    for (let i = 0; i < PNG_SIGNATURE.length; i++) {
      if (bytes[i] !== PNG_SIGNATURE[i]) throw invalid(`${label} is not a PNG`);
    }
    let width = TILE_SIZE;
    let height = TILE_SIZE;
    if (bytes.length >= 24
      && bytes[12] === 0x49 && bytes[13] === 0x48
      && bytes[14] === 0x44 && bytes[15] === 0x52) {
      const ihdrLength = readU32BE(bytes, 8);
      if (ihdrLength !== 13) throw invalid(`${label} has an invalid PNG header`);
      width = readU32BE(bytes, 16);
      height = readU32BE(bytes, 20);
      if (width < 1 || height < 1 || width > MAX_PNG_EDGE || height > MAX_PNG_EDGE) {
        throw invalid(`${label} PNG dimensions are out of range`);
      }
    }
    return { width, height };
  }

  function parsePins(rawPins) {
    if (!Array.isArray(rawPins)) throw invalid("pins must be an array");
    if (rawPins.length > MAX_PINS) throw invalid(`pins exceed the ${MAX_PINS} pin limit`);
    return rawPins.map((rawPin, index) => {
      const label = `pins[${index}]`;
      expectExactKeys(rawPin, ["dimension", "x", "y", "z"], label);
      expectRequiredKeys(rawPin, ["dimension", "x", "y", "z"], label);
      return Object.freeze({
        dimension: expectDimension(rawPin.dimension, `${label}.dimension`),
        x: expectFiniteNumber(rawPin.x, `${label}.x`, -MAX_WORLD_COORD, MAX_WORLD_COORD),
        y: expectFiniteNumber(rawPin.y, `${label}.y`, -MAX_WORLD_COORD, MAX_WORLD_COORD),
        z: expectFiniteNumber(rawPin.z, `${label}.z`, -MAX_WORLD_COORD, MAX_WORLD_COORD),
      });
    });
  }

  function parseRoute(rawRoute, pinCount) {
    if (!Array.isArray(rawRoute)) throw invalid("route must be an array");
    if (rawRoute.length > MAX_ROUTE_STOPS) {
      throw invalid(`route exceeds the ${MAX_ROUTE_STOPS} stop limit`);
    }
    return rawRoute.map((rawIndex, index) => {
      const value = expectInteger(rawIndex, `route[${index}]`, 0, MAX_PINS - 1);
      if (value >= pinCount) throw invalid(`route[${index}] does not reference an existing pin`);
      return value;
    });
  }

  function parseTiles(rawTiles) {
    if (!Array.isArray(rawTiles)) throw invalid("tiles must be an array");
    if (rawTiles.length > MAX_TILES) throw invalid(`tiles exceed the ${MAX_TILES} tile limit`);
    const seen = new Set();
    return rawTiles.map((rawTile, index) => {
      const label = `tiles[${index}]`;
      expectExactKeys(rawTile, ["dim", "rx", "rz", "png"], label);
      expectRequiredKeys(rawTile, ["dim", "rx", "rz", "png"], label);
      const dim = expectDimension(rawTile.dim, `${label}.dim`);
      const rx = expectInteger(rawTile.rx, `${label}.rx`, -MAX_SUPERTILE_INDEX, MAX_SUPERTILE_INDEX);
      const rz = expectInteger(rawTile.rz, `${label}.rz`, -MAX_SUPERTILE_INDEX, MAX_SUPERTILE_INDEX);
      const identity = `${dim}|${rx},${rz}`;
      if (seen.has(identity)) throw invalid(`${label} duplicates an existing tile coordinate`);
      seen.add(identity);
      if (typeof rawTile.png !== "string") throw invalid(`${label}.png must be base64 text`);
      const bytes = decodeBase64(rawTile.png, `${label}.png`);
      const size = inspectPng(bytes, `${label}.png`);
      return Object.freeze({
        dim,
        rx,
        rz,
        png: rawTile.png,
        width: size.width,
        height: size.height,
      });
    });
  }

  function parseTourFrame(rawFrame, index) {
    const label = `frames[${index}]`;
    expectExactKeys(rawFrame, ["atMs", "phase", "attendance", "completed"], label);
    expectRequiredKeys(rawFrame, ["atMs", "phase"], label);
    const atMs = expectFiniteNumber(rawFrame.atMs, `${label}.atMs`, 0, MAX_RELATIVE_MS);
    if (rawFrame.phase !== "start" && rawFrame.phase !== "end") {
      throw invalid(`${label}.phase must be "start" or "end"`);
    }
    const hasAttendance = Object.prototype.hasOwnProperty.call(rawFrame, "attendance");
    const hasCompleted = Object.prototype.hasOwnProperty.call(rawFrame, "completed");
    if (rawFrame.phase !== "end" && (hasAttendance || hasCompleted)) {
      throw invalid(`${label} may include counts only on an end frame`);
    }
    const frame = { atMs, phase: rawFrame.phase };
    if (hasAttendance) {
      frame.attendance = expectInteger(rawFrame.attendance, `${label}.attendance`, 0, MAX_COUNT);
    }
    if (hasCompleted) {
      frame.completed = expectInteger(rawFrame.completed, `${label}.completed`, 0, MAX_COUNT);
    }
    return Object.freeze(frame);
  }

  function parseIncidentFrame(rawFrame, index) {
    const label = `frames[${index}]`;
    expectExactKeys(rawFrame, [
      "atMs",
      "mspt",
      "tps",
      "loadedChunks",
      "queuedChunks",
      "onlinePlayers",
    ], label);
    expectRequiredKeys(rawFrame, ["atMs", "mspt"], label);
    const frame = {
      atMs: expectFiniteNumber(rawFrame.atMs, `${label}.atMs`, 0, MAX_RELATIVE_MS),
      mspt: expectFiniteNumber(rawFrame.mspt, `${label}.mspt`, 0, MAX_MSPT),
    };
    const tps = Object.prototype.hasOwnProperty.call(rawFrame, "tps")
      ? expectFiniteNumber(rawFrame.tps, `${label}.tps`, 0, MAX_TPS)
      : undefined;
    if (tps !== undefined) frame.tps = tps;
    for (const [key, max] of [
      ["loadedChunks", MAX_COUNT],
      ["queuedChunks", MAX_COUNT],
      ["onlinePlayers", MAX_COUNT],
    ]) {
      const value = expectOptionalInteger(rawFrame, key, label, 0, max);
      if (value !== undefined) frame[key] = value;
    }
    return Object.freeze(frame);
  }

  function parseFrames(rawFrames, kind) {
    if (!Array.isArray(rawFrames)) throw invalid("frames must be an array");
    if (rawFrames.length === 0) throw invalid("frames must contain at least one frame");
    if (rawFrames.length > MAX_FRAMES) throw invalid(`frames exceed the ${MAX_FRAMES} frame limit`);
    let previousAtMs = -1;
    return rawFrames.map((rawFrame, index) => {
      const frame = kind === "tour"
        ? parseTourFrame(rawFrame, index)
        : parseIncidentFrame(rawFrame, index);
      if (frame.atMs < previousAtMs) {
        throw invalid("frames must be sorted by relative atMs");
      }
      previousAtMs = frame.atMs;
      return frame;
    });
  }

  function normalizeBundle(input) {
    const root = parseInput(input);
    expectExactKeys(root, ["schemaVersion", "kind", "pins", "route", "tiles", "frames"], "bundle");
    expectRequiredKeys(root, ["schemaVersion", "kind", "pins", "route", "tiles", "frames"], "bundle");
    if (root.schemaVersion !== SCHEMA_VERSION) {
      throw invalid(`schemaVersion must be ${SCHEMA_VERSION}`);
    }
    if (root.kind !== "tour" && root.kind !== "incident") {
      throw invalid('kind must be "tour" or "incident"');
    }
    const kind = root.kind;
    const pins = parsePins(root.pins);
    const route = parseRoute(root.route, pins.length);
    const tiles = parseTiles(root.tiles);
    const frames = parseFrames(root.frames, kind);
    return Object.freeze({
      schemaVersion: SCHEMA_VERSION,
      kind,
      pins: Object.freeze(pins),
      route: Object.freeze(route),
      tiles: Object.freeze(tiles),
      frames: Object.freeze(frames),
    });
  }

  function cloneJson(value) {
    if (value === undefined || value === null) return value;
    return JSON.parse(JSON.stringify(value));
  }

  function responseLike(status, body) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => "application/json" },
      json: async () => cloneJson(body),
    };
  }

  function frozenEmptyCommunity() {
    return {
      enabled: false,
      announcements: [],
      events: [],
      featuredCollections: [],
    };
  }

  function buildTileLookup(tiles) {
    const exact = new Map();
    const scaled = new Map();
    tiles.forEach((tile, index) => {
      exact.set(`${tile.dim}|${tile.rx},${tile.rz}`, index);
      for (const scale of [1, 4, 16]) {
        const sx = Math.floor((tile.rx * TILE_SCALE) / scale);
        const sz = Math.floor((tile.rz * TILE_SCALE) / scale);
        scaled.set(`${scale}|${tile.dim}|${sx},${sz}`, index);
      }
    });
    return { exact, scaled };
  }

  function createSnapshotReplayAdapter(input) {
    const bundle = normalizeBundle(input);
    const routeIds = Object.freeze(bundle.route.map(index => `replay-${index}`));
    const metadata = Object.freeze({
      kind: bundle.kind,
      frames: bundle.frames.length,
      routeIds,
    });
    const capabilities = Object.freeze({
      canToggleLive: false,
      showDemoBanner: false,
      showWalkthrough: false,
      showTourBar: false,
      allowEmptyDemoButton: false,
      pinsAlwaysEnabled: false,
      activityAlwaysEnabled: false,
      readOnly: true,
    });

    adapterSequence += 1;
    const scopeKey = `replay-${bundle.kind}-${adapterSequence}`;
    const tileLookup = buildTileLookup(bundle.tiles);
    const tileObjects = new Map();
    const subscribers = new Set();
    let currentIndex = 0;

    function syntheticPins() {
      return bundle.pins.map((pin, index) => {
        const id = `replay-${index}`;
        return {
          id,
          name: id,
          category: "poi",
          dimension: pin.dimension,
          x: pin.x,
          y: pin.y,
          z: pin.z,
          note: "",
          radius: 0,
          color: PIN_COLORS[index % PIN_COLORS.length],
          createdBy: "Replay",
          createdAt: 0,
          updatedAt: 0,
          locked: true,
        };
      });
    }

    const basePins = Object.freeze(syntheticPins().map(pin => Object.freeze(pin)));

    function buildSnapshotTiles() {
      const result = {};
      for (const tile of bundle.tiles) {
        if (!result[tile.dim]) result[tile.dim] = {};
        const baseX = tile.rx * TILE_SCALE;
        const baseZ = tile.rz * TILE_SCALE;
        result[tile.dim][`${baseX},${baseZ}`] = `replay-${baseX},${baseZ}`;
      }
      return result;
    }

    function buildSpawn() {
      let chosen = null;
      if (bundle.route.length > 0) {
        const first = basePins[bundle.route[0]];
        const preferred = bundle.route
          .map(index => basePins[index])
          .find(pin => pin.dimension === "minecraft:overworld");
        chosen = preferred || first;
      }
      if (!chosen) {
        chosen = basePins.find(pin => pin.dimension === "minecraft:overworld") || basePins[0] || null;
      }
      if (chosen) return { x: chosen.x, y: chosen.y, z: chosen.z };
      return { x: 0, y: 64, z: 0 };
    }

    const spawn = Object.freeze(buildSpawn());

    function buildSnapshot(index) {
      const frame = bundle.frames[index];
      const pins = basePins.map(pin => ({ ...pin }));
      const dimensions = DIMENSIONS.slice();
      const tileStats = {
        regions: bundle.tiles.length,
        queuedChunks: 0,
        tileSize: TILE_SIZE,
        renderTotal: bundle.tiles.length,
        renderDone: bundle.tiles.length,
      };
      const snapshot = {
        serverName: bundle.kind === "tour" ? "Tour Replay" : "Incident Replay",
        version: "replay",
        voiceChatAvailable: false,
        onlineCount: 0,
        totalOnlineCount: 0,
        maxPlayers: 0,
        tps: 20,
        mspt: 0,
        worldTime: 6000,
        weather: "clear",
        spawn: { x: spawn.x, y: spawn.y, z: spawn.z },
        dimensions,
        players: [],
        pins,
        portalPairs: [],
        offlinePlayers: [],
        activity: [],
        leaderboards: { playtime: [], distance: [], deaths: [] },
        pinsEnabled: true,
        activityEnabled: false,
        tiles: buildSnapshotTiles(),
        tileStats,
        frameIndex: index,
        atMs: frame.atMs,
        replayKind: bundle.kind,
        route: routeIds.slice(),
        replayFrame: { ...frame },
      };

      if (bundle.kind === "tour") {
        snapshot.phase = frame.phase;
        if (Object.prototype.hasOwnProperty.call(frame, "attendance")) {
          snapshot.attendance = frame.attendance;
        }
        if (Object.prototype.hasOwnProperty.call(frame, "completed")) {
          snapshot.completed = frame.completed;
        }
      } else {
        snapshot.mspt = frame.mspt;
        snapshot.tps = Object.prototype.hasOwnProperty.call(frame, "tps") ? frame.tps : 20;
        if (Object.prototype.hasOwnProperty.call(frame, "loadedChunks")) {
          tileStats.loadedChunks = frame.loadedChunks;
        }
        if (Object.prototype.hasOwnProperty.call(frame, "queuedChunks")) {
          tileStats.queuedChunks = frame.queuedChunks;
        }
        if (Object.prototype.hasOwnProperty.call(frame, "onlinePlayers")) {
          snapshot.onlineCount = frame.onlinePlayers;
          snapshot.totalOnlineCount = frame.onlinePlayers;
        }
      }
      return snapshot;
    }

    function notifySubscriber(subscriber, index) {
      if (!subscriber.active) return;
      const snapshot = buildSnapshot(index);
      if (typeof subscriber.onData === "function") {
        try {
          subscriber.onData(snapshot, "replay");
        } catch {
          // Listener errors must not break the replay adapter.
        }
      }
    }

    function deliverToSubscribers() {
      for (const subscriber of Array.from(subscribers)) {
        notifySubscriber(subscriber, currentIndex);
      }
    }

    function seek(index) {
      if (typeof index !== "number" || !Number.isInteger(index)) {
        throw new TypeError("Replay frame index must be an integer");
      }
      if (index < 0 || index >= bundle.frames.length) {
        throw new RangeError("Replay frame index is out of range");
      }
      currentIndex = index;
      deliverToSubscribers();
      return buildSnapshot(currentIndex);
    }

    function subscribeStatus({ onData, onError, onTransportChange, pollIntervalMs } = {}) {
      const subscriber = {
        active: true,
        onData: typeof onData === "function" ? onData : null,
        onError: typeof onError === "function" ? onError : null,
        onTransportChange: typeof onTransportChange === "function" ? onTransportChange : null,
      };
      const subscriptionPollMs = Number.isFinite(Number(pollIntervalMs)) && Number(pollIntervalMs) >= 0
        ? Number(pollIntervalMs)
        : 0;
      void subscriptionPollMs;
      subscribers.add(subscriber);
      notifySubscriber(subscriber, currentIndex);
      if (subscriber.onTransportChange) {
        try {
          subscriber.onTransportChange("replay");
        } catch {
          // Ignore listener failures.
        }
      }
      return {
        start() {
          if (subscriber.active) return;
          subscriber.active = true;
          if (!subscribers.has(subscriber)) subscribers.add(subscriber);
          notifySubscriber(subscriber, currentIndex);
          if (subscriber.onTransportChange) {
            try {
              subscriber.onTransportChange("replay");
            } catch {
              // Ignore listener failures.
            }
          }
        },
        stop() {
          subscriber.active = false;
        },
        triggerPoll() {
          if (subscriber.active) notifySubscriber(subscriber, currentIndex);
          return Promise.resolve();
        },
        getTransport() {
          return subscriber.active ? "replay" : "stopped";
        },
      };
    }

    function fetchStatus() {
      return Promise.resolve(responseLike(200, buildSnapshot(currentIndex)));
    }

    function fetchCommunity() {
      return Promise.resolve(responseLike(200, frozenEmptyCommunity()));
    }

    function fetchCollections() {
      return Promise.resolve(responseLike(200, []));
    }

    function saveCollection() {
      return Promise.resolve(responseLike(403, { error: "Replay is read-only." }));
    }

    function fetchCoverage(params = {}) {
      const opts = isPlainObject(params) ? params : {};
      const dim = typeof opts.dim === "string" ? opts.dim : null;
      const hasBounds = [opts.minRx, opts.maxRx, opts.minRz, opts.maxRz]
        .every(value => typeof value === "number" && Number.isFinite(value));
      const rendered = [];
      for (const tile of bundle.tiles) {
        if (dim !== null && tile.dim !== dim) continue;
        const rx = tile.rx * TILE_SCALE;
        const rz = tile.rz * TILE_SCALE;
        if (hasBounds && (rx < opts.minRx || rx > opts.maxRx || rz < opts.minRz || rz > opts.maxRz)) {
          continue;
        }
        rendered.push(`${rx},${rz}`);
      }
      return Promise.resolve(responseLike(200, {
        rendered,
        queued: [],
        hasRenderedTiles: rendered.length > 0,
        queueTruncated: false,
      }));
    }

    function fetchInspect(dim, rx, rz) {
      void dim;
      void rx;
      void rz;
      return Promise.resolve(responseLike(200, { y: null, biome: null }));
    }

    function parseTileRequestArgs(layerOrOptions, scaleArg) {
      let scale = scaleArg;
      if (isPlainObject(layerOrOptions)) scale = layerOrOptions.scale;
      if (scale === undefined || scale === null || scale === "") return TILE_SCALE;
      const numeric = Number(scale);
      if (numeric === 1 || numeric === 4 || numeric === 16) return numeric;
      return TILE_SCALE;
    }

    function findTileIndex(dim, rx, rz, scale) {
      if (typeof dim !== "string" || !DIMENSION_SET.has(dim)) return -1;
      if (!Number.isInteger(rx) || !Number.isInteger(rz)) return -1;
      if (scale === TILE_SCALE) {
        const found = tileLookup.exact.get(`${dim}|${rx},${rz}`);
        return found === undefined ? -1 : found;
      }
      const found = tileLookup.scaled.get(`${scale}|${dim}|${rx},${rz}`);
      return found === undefined ? -1 : found;
    }

    function tileDataUrl(tile) {
      return "data:image/png;base64," + tile.png;
    }

    function createTileObject(tile) {
      try {
        if (typeof globalThis.Image === "function") {
          const img = new globalThis.Image();
          img.src = tileDataUrl(tile);
          return img;
        }
      } catch {
        // Fall through to the canvas path.
      }
      try {
        const doc = globalThis.document;
        if (doc && typeof doc.createElement === "function") {
          const img = doc.createElement("img");
          if (img && typeof img === "object") {
            img.src = tileDataUrl(tile);
            if ("src" in img) return img;
          }
          const canvas = doc.createElement("canvas");
          if (canvas && typeof canvas === "object") {
            canvas.width = tile.width;
            canvas.height = tile.height;
            return canvas;
          }
        }
      } catch {
        // No drawable object is available in this environment.
      }
      return null;
    }

    function getTileObject(index) {
      if (index < 0) return null;
      if (tileObjects.has(index)) {
        const existing = tileObjects.get(index);
        tileObjects.delete(index);
        tileObjects.set(index, existing);
        return existing;
      }
      if (tileObjects.size >= MAX_CACHED_TILE_OBJECTS) {
        tileObjects.delete(tileObjects.keys().next().value);
      }
      const created = createTileObject(bundle.tiles[index]);
      tileObjects.set(index, created);
      return created;
    }

    function renderTile(dim, rx, rz, layerOrKind, scaleArg) {
      void layerOrKind;
      const scale = parseTileRequestArgs(layerOrKind, scaleArg);
      const index = findTileIndex(dim, rx, rz, scale);
      if (index < 0) return null;
      return getTileObject(index);
    }

    function getTileUrl(dim, rx, rz, rev, layerOrOptions, scaleArg) {
      void rev;
      const scale = parseTileRequestArgs(layerOrOptions, scaleArg);
      const index = findTileIndex(dim, Number(rx), Number(rz), scale);
      if (index < 0) return "";
      return tileDataUrl(bundle.tiles[index]);
    }

    function savePin() {
      return Promise.resolve(responseLike(403, { error: "Replay is read-only." }));
    }

    function deletePin() {
      return Promise.resolve(responseLike(403, { error: "Replay is read-only." }));
    }

    function getEventIcsUrl() {
      return "";
    }

    function downloadEventIcs() {
      return "";
    }

    function getWalkthroughSteps() {
      return [];
    }

    function getTourStops() {
      return routeIds.slice();
    }

    function getCommunityData() {
      return cloneJson(frozenEmptyCommunity());
    }

    function getCollections() {
      return [];
    }

    function buildAvatarUrl() {
      return "";
    }

    function abortAll() {
      // Replay performs no network work.
    }

    return Object.freeze({
      mode: "replay",
      isDemo: false,
      isReplay: true,
      scopeKey,
      capabilities,
      metadata,
      subscribeStatus,
      fetchStatus,
      fetchCommunity,
      fetchCollections,
      saveCollection,
      fetchCoverage,
      fetchInspect,
      getTileUrl,
      renderTile,
      savePin,
      deletePin,
      getEventIcsUrl,
      downloadEventIcs,
      getWalkthroughSteps,
      getTourStops,
      getCommunityData,
      getCollections,
      buildAvatarUrl,
      abortAll,
      seek,
    });
  }

  const SnapshotReplay = Object.freeze({
    createSnapshotReplayAdapter,
  });

  if (typeof globalThis !== "undefined") {
    globalThis.McWebViewSnapshotReplay = SnapshotReplay;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = SnapshotReplay;
  }
})();
