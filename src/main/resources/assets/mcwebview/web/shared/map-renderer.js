(() => {
  "use strict";

  /*
   * Shared map renderer extraction.
   *
   * App integration points (web/app.js):
   * - createMapRenderer({ requestFrame, cancelFrame, setTimeout, clearTimeout,
   *   getViewport, getSurface, bindContext, beginFrame, layers, afterFrame,
   *   shouldAnimate, createCanvas }) owns the scheduler, the single deadline
   *   timer, live context save/scale/restore, coordinate projection, hit tests,
   *   tile layout/pruning caches and reusable offscreen buffers.
   * - The app supplies existing painters as ordered layer callbacks. Layers can
   *   call frame.noteDeadline(performanceClockMs) or frame.noteWallDeadline(epochMs)
   *   to contribute to the one next-frame deadline; the renderer keeps only the
   *   earliest deadline and clears it when no work remains.
   * - beginFrame prepares interpolation/follow/hash/scale for live frames and
   *   leaves state untouched for offscreen poster frames (frame.offscreen).
   * - bindContext lets legacy closure-based painters follow the active canvas
   *   context while the renderer still owns balanced save/scale/restore.
   * - renderToOffscreen({ width, height, dpr }) always creates a fresh canvas
   *   through createCanvas; it never reuses the live map canvas.
   *
   * Deliberately left in app.js (exact remaining extraction limits):
   * - Painter bodies and DOM/UI state, map palette/dimension metadata, image
   *   tile fetching (Image objects, request budgets, in-flight counters, network
   *   URLs) and avatar/pattern/pin-sprite asset caches.
   * - Live camera/player interpolation, follow mode, hash sync and scale labels.
   * - Which death/offline markers are visible (dimension/layer/filter/viewport)
   *   and their app-specific labels and selection cards.
   * - Coverage request/overlay generation and poster export UI (only the
   *   offscreen render primitive is exposed here).
   */

  const DEFAULT_DEATH_MARKER_TTL_MS = 60 * 60 * 1000;
  const MAX_VISIBLE_TILE_SPAN = 45;
  const TILE_SCALE_16_MAX_BASE_PX = 32;
  const TILE_SCALE_4_MAX_BASE_PX = 128;

  function createFrameScheduler({ requestFrame, cancelFrame, renderFrame } = {}) {
    if (typeof requestFrame !== "function" || typeof cancelFrame !== "function" || typeof renderFrame !== "function") {
      throw new TypeError("createFrameScheduler requires requestFrame, cancelFrame and renderFrame");
    }

    let dirty = 0;
    let animating = false;
    let inRender = false;
    let paused = false;
    let disposed = false;
    let token = 0;
    let activeToken = 0;
    let handle = null;

    function cancelPending() {
      if (activeToken === 0) return;
      const pendingHandle = handle;
      activeToken = 0;
      handle = null;
      if (pendingHandle !== null) cancelFrame(pendingHandle);
    }

    function schedule() {
      if (disposed || paused || inRender || activeToken !== 0) return;
      const myToken = ++token;
      activeToken = myToken;
      let frameHandle;
      try {
        frameHandle = requestFrame((now) => {
          if (disposed || paused || activeToken !== myToken) return;
          activeToken = 0;
          handle = null;
          if (dirty === 0 && !animating) return;

          const mask = dirty;
          dirty = 0;
          let more = false;
          inRender = true;
          try {
            more = renderFrame(now, mask) === true;
          } finally {
            inRender = false;
            animating = more;
            if (!disposed && !paused && (dirty !== 0 || animating)) schedule();
          }
        });
      } catch (error) {
        if (activeToken === myToken) {
          activeToken = 0;
          handle = null;
        }
        throw error;
      }
      if (activeToken === myToken) handle = frameHandle;
    }

    function invalidate(mask = 1) {
      if (disposed) return;
      const bits = mask >>> 0;
      if (bits === 0) return;
      dirty = (dirty | bits) >>> 0;
      schedule();
    }

    function pause() {
      if (disposed || paused) return;
      paused = true;
      cancelPending();
    }

    function resume() {
      if (disposed || !paused) return;
      paused = false;
      if (dirty !== 0 || animating) schedule();
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      dirty = 0;
      animating = false;
      cancelPending();
    }

    return { invalidate, pause, resume, dispose };
  }

  function worldToScreen(camera, viewWidth, viewHeight, wx, wz) {
    return {
      x: viewWidth / 2 + (wx - camera.x) * camera.zoom,
      y: viewHeight / 2 + (wz - camera.z) * camera.zoom,
    };
  }

  function screenToWorld(camera, viewWidth, viewHeight, sx, sy) {
    return {
      x: camera.x + (sx - viewWidth / 2) / camera.zoom,
      z: camera.z + (sy - viewHeight / 2) / camera.zoom,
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

  function clampTileSpan(min, max, limit) {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    const span = max - min + 1;
    if (span <= limit) return { min, max };
    const start = min + Math.floor((span - limit) / 2);
    return { min: start, max: start + limit - 1 };
  }

  function chooseTileScale(zoom, tileSize) {
    const baseTileScreenPx = tileSize * zoom;
    if (baseTileScreenPx <= TILE_SCALE_16_MAX_BASE_PX) return 16;
    if (baseTileScreenPx <= TILE_SCALE_4_MAX_BASE_PX) return 4;
    return 1;
  }

  function hashGroupRevision(entries, scale) {
    let h1 = (2166136261 ^ scale) >>> 0;
    let h2 = 5381;
    for (const [rx, rz, rev] of entries) {
      const part = `${rx},${rz}:${rev};`;
      for (let i = 0; i < part.length; i++) {
        const code = part.charCodeAt(i);
        h1 ^= code;
        h1 = Math.imul(h1, 16777619);
        h2 = Math.imul(h2, 33) + code;
      }
      h1 ^= 0x1f;
      h1 = Math.imul(h1, 16777619);
      h2 = Math.imul(h2, 33) + 0x1f;
    }
    return `m${scale}-${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}-${entries.length}`;
  }

  function buildSupertileGroups(dimTiles, scale) {
    const groups = new Map();
    const keys = Object.keys(dimTiles);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const comma = key.indexOf(",");
      if (comma <= 0) continue;
      const rx = Number(key.slice(0, comma));
      const rz = Number(key.slice(comma + 1));
      if (!Number.isInteger(rx) || !Number.isInteger(rz)) continue;
      const rev = dimTiles[key];
      if (rev === undefined || rev === null) continue;
      const sx = Math.floor(rx / scale);
      const sz = Math.floor(rz / scale);
      const groupKey = `${sx},${sz}`;
      let group = groups.get(groupKey);
      if (!group) {
        group = { sx, sz, entries: [] };
        groups.set(groupKey, group);
      }
      group.entries.push([rx, rz, String(rev)]);
    }
    for (const group of groups.values()) {
      group.entries.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
      group.revision = group.entries.length === 1
        ? group.entries[0][2]
        : hashGroupRevision(group.entries, scale);
      delete group.entries;
    }
    return groups;
  }

  function tileCacheKey(scope, dimId, layer, scale, rx, rz, rev) {
    return `${scope}|${dimId}|${layer}|${scale}|${rx},${rz}|${rev}`;
  }

  function formatRelativeTimeAt(ts, now = Date.now()) {
    if (!ts) return "";
    const diff = Math.max(0, Math.floor((now - ts) / 1000));
    if (diff < 10) return "just now";
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  function nextRelativeLabelDeadline(ts, now = Date.now()) {
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0 || !Number.isFinite(now)) return 0;
    const elapsed = now - ts;
    if (elapsed < 10000) return ts + 10000;
    if (elapsed < 60000) return ts + (Math.floor(elapsed / 1000) + 1) * 1000;
    if (elapsed < 3600000) return ts + (Math.floor(elapsed / 60000) + 1) * 60000;
    if (elapsed < 86400000) return ts + (Math.floor(elapsed / 3600000) + 1) * 3600000;
    return ts + (Math.floor(elapsed / 86400000) + 1) * 86400000;
  }

  function deathMarkerExpiryDeadline(ev, now, ttlMs = DEFAULT_DEATH_MARKER_TTL_MS) {
    if (!ev || typeof ev.timestamp !== "number" || !Number.isFinite(ev.timestamp)) return 0;
    if (!Number.isFinite(now) || !Number.isFinite(ttlMs) || ttlMs < 0) return 0;
    if (now - ev.timestamp > ttlMs) return 0;
    // Markers are visible through now - timestamp === ttlMs; expire one tick later.
    return ev.timestamp + ttlMs + 1;
  }

  function hitTestPlayersAt(sx, sy, players, dimension, camera, viewWidth, viewHeight, radius = 22) {
    let closest = null;
    let bestDist = radius;
    for (const p of players) {
      if (!p || p.dimension !== dimension) continue;
      const pos = worldToScreen(camera, viewWidth, viewHeight, p.renderX, p.renderZ);
      const d = Math.hypot(pos.x - sx, pos.y - sy);
      if (d < bestDist) {
        bestDist = d;
        closest = p;
      }
    }
    return closest;
  }

  function hitTestPinsAt(sx, sy, pins, camera, viewWidth, viewHeight, radius = 20) {
    let closest = null;
    let bestDist = radius;
    for (const pin of pins) {
      if (!pin) continue;
      const pos = worldToScreen(camera, viewWidth, viewHeight, pin.x, pin.z);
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

  function hitTestDeathsAt(sx, sy, deaths, camera, viewWidth, viewHeight, radius = 18) {
    let closest = null;
    let bestDist = radius;
    for (const d of deaths) {
      if (!d) continue;
      const pos = worldToScreen(camera, viewWidth, viewHeight, d.x, d.z);
      const dist = Math.hypot(pos.x - sx, pos.y - sy);
      if (dist < bestDist) {
        bestDist = dist;
        closest = d;
      }
    }
    return closest;
  }

  function defaultNow() {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      return performance.now();
    }
    return Date.now();
  }

  function defaultWallNow() {
    return Date.now();
  }

  function defaultCreateCanvas() {
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      throw new Error("createMapRenderer requires a createCanvas dependency outside a browser");
    }
    return document.createElement("canvas");
  }

  function createMapRenderer(options = {}) {
    const {
      requestFrame,
      cancelFrame,
      setTimeout: scheduleTimeout = globalThis.setTimeout,
      clearTimeout: cancelTimeout = globalThis.clearTimeout,
      now = defaultNow,
      wallNow = defaultWallNow,
      createCanvas = defaultCreateCanvas,
      getViewport = null,
      getSurface = null,
      beginFrame = null,
      layers = [],
      afterFrame = null,
      bindContext = null,
      shouldAnimate = null,
    } = options;

    if (typeof scheduleTimeout !== "function" || typeof cancelTimeout !== "function") {
      throw new TypeError("createMapRenderer requires setTimeout and clearTimeout dependencies");
    }
    if (typeof createCanvas !== "function") {
      throw new TypeError("createMapRenderer requires a createCanvas dependency");
    }
    if (!Array.isArray(layers)) {
      throw new TypeError("createMapRenderer layers must be an array");
    }

    let lastFrameTime = now();
    let frameSeq = 0;
    let activeViewport = null;
    let paused = false;
    let disposed = false;
    let deadlineAt = 0;
    let deadlineTimer = null;
    let deadlineToken = 0;
    const bufferCache = new Map();
    const supertileGroupCache = new WeakMap();

    function cancelDeadlineTimer() {
      deadlineToken += 1;
      if (deadlineTimer !== null) {
        cancelTimeout(deadlineTimer);
        deadlineTimer = null;
      }
    }

    function armDeadline() {
      if (disposed || paused || deadlineTimer !== null || !deadlineAt) return;
      const delay = Math.max(0, deadlineAt - now());
      const token = ++deadlineToken;
      const handle = scheduleTimeout(() => {
        if (token !== deadlineToken) return;
        deadlineToken += 1;
        deadlineTimer = null;
        deadlineAt = 0;
        if (disposed || paused) return;
        scheduler.invalidate();
      }, delay);
      if (token === deadlineToken) deadlineTimer = handle;
    }

    function scheduleDeadline(deadline) {
      if (disposed) return;
      const next = Number.isFinite(deadline) && deadline > 0 ? deadline : 0;
      if (next === 0) {
        cancelDeadlineTimer();
        deadlineAt = 0;
        return;
      }
      if (next === deadlineAt) {
        if (!paused && deadlineTimer === null) armDeadline();
        return;
      }
      cancelDeadlineTimer();
      deadlineAt = next;
      if (!paused) armDeadline();
    }

    function getSupertileGroups(dimTiles, scale) {
      let byScale = supertileGroupCache.get(dimTiles);
      if (!byScale) {
        byScale = new Map();
        supertileGroupCache.set(dimTiles, byScale);
      }
      let groups = byScale.get(scale);
      if (!groups) {
        groups = buildSupertileGroups(dimTiles, scale);
        byScale.set(scale, groups);
      }
      return groups;
    }

    function pruneTileCache(cache, maxSize) {
      if (cache.size <= maxSize) return false;
      for (const [key, entry] of cache) {
        if (cache.size <= maxSize) break;
        if (!entry.pending) cache.delete(key);
      }
      // Pending entries are bounded by the request caps. Drop cache references
      // as a last resort without canceling or resetting the in-flight counters.
      while (cache.size > maxSize) cache.delete(cache.keys().next().value);
      return true;
    }

    function getBuffer(name, pixelWidth, pixelHeight) {
      if (disposed) throw new Error("Map renderer is disposed");
      const w = Math.max(1, Math.floor(Number(pixelWidth) || 0));
      const h = Math.max(1, Math.floor(Number(pixelHeight) || 0));
      let buffer = bufferCache.get(name);
      if (!buffer) {
        const bufferCanvas = createCanvas();
        if (!bufferCanvas || typeof bufferCanvas.getContext !== "function") {
          throw new Error("createCanvas must return a canvas with getContext");
        }
        const bufferCtx = bufferCanvas.getContext("2d");
        if (!bufferCtx) throw new Error("Could not create a 2D context for an offscreen map buffer");
        buffer = { canvas: bufferCanvas, ctx: bufferCtx };
        bufferCache.set(name, buffer);
      }
      if (buffer.canvas.width !== w || buffer.canvas.height !== h) {
        buffer.canvas.width = w;
        buffer.canvas.height = h;
      }
      return buffer;
    }

    function currentViewport() {
      if (activeViewport) return activeViewport;
      if (typeof getViewport === "function") {
        const viewport = getViewport();
        if (viewport) return viewport;
      }
      return { width: 1, height: 1, camera: { x: 0, z: 0, zoom: 1 } };
    }

    function currentCamera() {
      const viewport = currentViewport();
      return viewport.camera || { x: 0, z: 0, zoom: 1 };
    }

    function buildFrame({ now: frameNow, mask, dt, offscreen, width, height, dpr, ctx, wallNowOverride }) {
      const frame = {
        now: frameNow,
        perfNow: now(),
        wallNow: Number.isFinite(wallNowOverride) ? wallNowOverride : wallNow(),
        mask,
        dt,
        offscreen,
        width,
        height,
        dpr,
        ctx,
        frameSeq,
        renderer: api,
        retrying: false,
        deadline: 0,
        noteDeadline(deadline) {
          if (!Number.isFinite(deadline) || deadline <= 0) return;
          if (this.deadline === 0 || deadline < this.deadline) this.deadline = deadline;
        },
        noteWallDeadline(deadline) {
          if (!Number.isFinite(deadline) || !Number.isFinite(this.wallNow)) return;
          if (deadline <= this.wallNow) return;
          this.noteDeadline(this.perfNow + (deadline - this.wallNow));
        },
      };
      if (typeof beginFrame === "function") beginFrame(frame);
      return frame;
    }

    function composeFrame(targetCtx, frame) {
      if (!targetCtx) throw new TypeError("composeFrame requires a 2D context and frame");
      if (!frame || typeof frame !== "object") throw new TypeError("composeFrame requires a frame object");
      const viewport = currentViewport();
      const previousViewport = activeViewport;
      activeViewport = {
        width: frame.width,
        height: frame.height,
        camera: (typeof getViewport === "function" && getViewport()?.camera) || viewport.camera || { x: 0, z: 0, zoom: 1 },
      };
      let restoreContext = null;
      if (typeof bindContext === "function") restoreContext = bindContext(targetCtx);
      targetCtx.save();
      try {
        targetCtx.scale(frame.dpr, frame.dpr);
        for (const layer of layers) {
          if (!layer) continue;
          const draw = typeof layer === "function" ? layer : layer.draw;
          if (typeof draw !== "function") continue;
          if (typeof layer === "object" && typeof layer.enabled === "function" && !layer.enabled(frame)) continue;
          draw(frame);
        }
      } finally {
        try {
          targetCtx.restore();
        } finally {
          if (typeof restoreContext === "function") restoreContext();
          activeViewport = previousViewport;
        }
      }
      return frame;
    }

    let scheduler;
    function runFrame(frameNow, mask) {
      if (disposed) return false;
      const currentNow = Number.isFinite(frameNow) ? frameNow : now();
      const dt = Math.max(0, Math.min(0.1, (currentNow - lastFrameTime) / 1000));
      lastFrameTime = currentNow;
      frameSeq += 1;
      const surface = typeof getSurface === "function" ? getSurface() : null;
      if (!surface || !surface.ctx) {
        scheduleDeadline(0);
        return false;
      }
      const width = Number.isFinite(surface.width) && surface.width > 0 ? surface.width : 1;
      const height = Number.isFinite(surface.height) && surface.height > 0 ? surface.height : 1;
      const dpr = Number.isFinite(surface.dpr) && surface.dpr > 0 ? surface.dpr : 1;
      const frame = buildFrame({
        now: currentNow,
        mask,
        dt,
        offscreen: false,
        width,
        height,
        dpr,
        ctx: surface.ctx,
      });
      composeFrame(surface.ctx, frame);
      if (typeof afterFrame === "function") afterFrame(frame);
      scheduleDeadline(frame.deadline);
      return typeof shouldAnimate === "function" ? shouldAnimate(frame) === true : false;
    }

    function renderToOffscreen(renderOptions = {}) {
      if (disposed) throw new Error("Map renderer is disposed");
      const width = Number(renderOptions.width);
      const height = Number(renderOptions.height);
      if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
        throw new TypeError("renderToOffscreen requires positive width and height");
      }
      const dpr = renderOptions.dpr === undefined ? 1 : Number(renderOptions.dpr);
      if (!Number.isFinite(dpr) || dpr <= 0) {
        throw new TypeError("renderToOffscreen requires a positive dpr");
      }
      const offscreenCanvas = createCanvas();
      if (!offscreenCanvas || typeof offscreenCanvas.getContext !== "function") {
        throw new Error("createCanvas must return a canvas with getContext");
      }
      offscreenCanvas.width = Math.max(1, Math.floor(width * dpr));
      offscreenCanvas.height = Math.max(1, Math.floor(height * dpr));
      const offscreenCtx = offscreenCanvas.getContext("2d");
      if (!offscreenCtx) throw new Error("Could not create a 2D context for an offscreen map render");
      const frameNow = Number.isFinite(renderOptions.now) ? renderOptions.now : now();
      const frame = buildFrame({
        now: frameNow,
        mask: 0,
        dt: 0,
        offscreen: true,
        width,
        height,
        dpr,
        ctx: offscreenCtx,
        wallNowOverride: renderOptions.wallNow,
      });
      composeFrame(offscreenCtx, frame);
      return offscreenCanvas;
    }

    scheduler = createFrameScheduler({
      requestFrame,
      cancelFrame,
      renderFrame: (frameNow, mask) => runFrame(frameNow, mask),
    });

    function invalidate(mask = 1) {
      scheduler.invalidate(mask);
    }

    function pause() {
      if (disposed || paused) return;
      paused = true;
      cancelDeadlineTimer();
      scheduler.pause();
    }

    function resume() {
      if (disposed || !paused) return;
      paused = false;
      lastFrameTime = now();
      scheduler.resume();
      if (deadlineAt) {
        if (deadlineAt <= lastFrameTime) {
          deadlineAt = 0;
          scheduler.invalidate();
        } else {
          armDeadline();
        }
      }
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      cancelDeadlineTimer();
      deadlineAt = 0;
      bufferCache.clear();
      scheduler.dispose();
    }

    const api = {
      invalidate,
      pause,
      resume,
      dispose,
      scheduleDeadline,
      composeFrame,
      renderToOffscreen,
      getBuffer,
      worldToScreen(wx, wz) {
        const viewport = currentViewport();
        return worldToScreen(currentCamera(), viewport.width, viewport.height, wx, wz);
      },
      screenToWorld(sx, sy) {
        const viewport = currentViewport();
        return screenToWorld(currentCamera(), viewport.width, viewport.height, sx, sy);
      },
      pickGridStep,
      clampTileSpan,
      chooseTileScale,
      tileCacheKey,
      getSupertileGroups,
      pruneTileCache,
      hitTestPlayers(sx, sy, players, dimension, radius = 22) {
        const viewport = currentViewport();
        return hitTestPlayersAt(sx, sy, players, dimension, currentCamera(), viewport.width, viewport.height, radius);
      },
      hitTestPins(sx, sy, pins, radius = 20) {
        const viewport = currentViewport();
        return hitTestPinsAt(sx, sy, pins, currentCamera(), viewport.width, viewport.height, radius);
      },
      hitTestDeaths(sx, sy, deaths, radius = 18) {
        const viewport = currentViewport();
        return hitTestDeathsAt(sx, sy, deaths, currentCamera(), viewport.width, viewport.height, radius);
      },
      get frameSeq() {
        return frameSeq;
      },
    };
    return api;
  }

  const api = {
    createFrameScheduler,
    createMapRenderer,
    worldToScreen,
    screenToWorld,
    pickGridStep,
    clampTileSpan,
    chooseTileScale,
    hashGroupRevision,
    buildSupertileGroups,
    tileCacheKey,
    formatRelativeTimeAt,
    nextRelativeLabelDeadline,
    deathMarkerExpiryDeadline,
    DEFAULT_DEATH_MARKER_TTL_MS,
    MAX_VISIBLE_TILE_SPAN,
  };

  if (typeof globalThis !== "undefined") {
    globalThis.McWebViewMapRenderer = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
