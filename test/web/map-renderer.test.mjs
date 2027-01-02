import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rendererPath = path.resolve(
  __dirname,
  "..",
  "..",
  "src",
  "main",
  "resources",
  "assets",
  "mcwebview",
  "web",
  "shared",
  "map-renderer.js",
);

const require = createRequire(import.meta.url);
const Renderer = require(rendererPath);

function createHarness(renderImpl = () => false) {
  let nextId = 1;
  const queue = new Map();
  const requested = [];
  const canceled = [];
  const calls = [];
  const staleCallbacks = [];

  const requestFrame = (callback) => {
    const id = nextId++;
    queue.set(id, callback);
    requested.push(id);
    return id;
  };
  const cancelFrame = (id) => {
    canceled.push(id);
    queue.delete(id);
  };
  const renderFrame = (now, mask) => {
    calls.push([now, mask]);
    return renderImpl(now, mask, scheduler);
  };

  const scheduler = Renderer.createFrameScheduler({ requestFrame, cancelFrame, renderFrame });

  function takeCallbacks() {
    const entries = [...queue.values()];
    queue.clear();
    return entries;
  }

  function flush(now) {
    for (const callback of takeCallbacks()) callback(now);
  }

  return {
    scheduler,
    queue,
    requested,
    canceled,
    calls,
    staleCallbacks,
    takeCallbacks,
    flush,
  };
}

test("idle scheduler does not request frames or render", () => {
  const h = createHarness();
  assert.equal(h.requested.length, 0);
  h.scheduler.resume();
  h.scheduler.pause();
  h.scheduler.resume();
  h.flush(10);
  assert.equal(h.requested.length, 0);
  assert.deepEqual(h.calls, []);
});

test("invalidate coalesces bit masks into one frame", () => {
  const h = createHarness(() => false);
  h.scheduler.invalidate(1);
  h.scheduler.invalidate(4);
  h.scheduler.invalidate(1);
  assert.equal(h.requested.length, 1);
  h.scheduler.invalidate(0);
  assert.equal(h.requested.length, 1);
  h.flush(100);
  assert.deepEqual(h.calls, [[100, 5]]);
  assert.equal(h.queue.size, 0);
  assert.equal(h.requested.length, 1);
});

test("default invalidation mask is 1", () => {
  const h = createHarness(() => false);
  h.scheduler.invalidate();
  h.flush(7);
  assert.deepEqual(h.calls, [[7, 1]]);
});

test("continuing animation schedules another frame with zero mask", () => {
  const h = createHarness((now) => now < 20);
  h.scheduler.invalidate(2);
  h.flush(10);
  assert.deepEqual(h.calls, [[10, 2]]);
  assert.equal(h.queue.size, 1);
  h.flush(20);
  assert.deepEqual(h.calls, [[10, 2], [20, 0]]);
  assert.equal(h.queue.size, 0);
});

test("reentrant invalidation during render is coalesced after render", () => {
  const h = createHarness((now, mask, scheduler) => {
    if (now === 1) {
      scheduler.invalidate(2);
      scheduler.invalidate(4);
    }
    return false;
  });
  h.scheduler.invalidate(1);
  h.flush(1);
  assert.equal(h.requested.length, 2);
  assert.deepEqual(h.calls, [[1, 1]]);
  h.flush(2);
  assert.deepEqual(h.calls, [[1, 1], [2, 6]]);
  assert.equal(h.queue.size, 0);
  assert.equal(h.requested.length, 2);
});

test("reentrant invalidation combines with animation continuation", () => {
  const h = createHarness((now, mask, scheduler) => {
    if (now === 1) {
      scheduler.invalidate(8);
      return true;
    }
    return false;
  });
  h.scheduler.invalidate(1);
  h.flush(1);
  assert.equal(h.queue.size, 1);
  assert.equal(h.requested.length, 2);
  h.flush(2);
  assert.deepEqual(h.calls, [[1, 1], [2, 8]]);
  assert.equal(h.queue.size, 0);
});

test("pause cancels queued frame, retains dirty mask, resume requeues it", () => {
  const h = createHarness(() => false);
  h.scheduler.invalidate(1);
  h.scheduler.invalidate(4);
  const [stale] = h.takeCallbacks();
  h.scheduler.pause();
  assert.deepEqual(h.canceled, [1]);
  assert.equal(h.queue.size, 0);
  stale(50);
  assert.deepEqual(h.calls, []);

  h.scheduler.resume();
  assert.equal(h.requested.length, 2);
  h.flush(60);
  assert.deepEqual(h.calls, [[60, 5]]);
});

test("pause retains animation continuation and resume requeues only that work", () => {
  const h = createHarness((now) => now === 1);
  h.scheduler.invalidate(3);
  h.flush(1);
  assert.equal(h.queue.size, 1);
  h.scheduler.pause();
  assert.deepEqual(h.canceled, [2]);
  h.scheduler.resume();
  assert.equal(h.requested.length, 3);
  h.flush(2);
  assert.deepEqual(h.calls, [[1, 3], [2, 0]]);
  assert.equal(h.queue.size, 0);

  h.scheduler.pause();
  h.scheduler.resume();
  assert.equal(h.requested.length, 3);
  h.flush(3);
  assert.equal(h.calls.length, 2);
});

test("canceled and duplicate callbacks are ignored", () => {
  const h = createHarness(() => false);
  h.scheduler.invalidate(2);
  const [oldCallback] = h.takeCallbacks();
  h.scheduler.pause();
  h.scheduler.resume();
  const requestedAfterResume = h.requested.length;

  oldCallback(10);
  assert.deepEqual(h.calls, []);
  assert.equal(h.queue.size, 1);

  h.flush(20);
  assert.deepEqual(h.calls, [[20, 2]]);
  assert.equal(h.requested.length, requestedAfterResume);

  oldCallback(30);
  assert.equal(h.calls.length, 1);
  assert.equal(h.requested.length, requestedAfterResume);
});

test("dispose is terminal, cancels queued work and protects old callbacks", () => {
  const h = createHarness(() => true);
  h.scheduler.invalidate(1);
  const [stale] = h.takeCallbacks();
  h.scheduler.dispose();
  assert.deepEqual(h.canceled, [1]);

  stale(10);
  h.scheduler.invalidate(4);
  h.scheduler.pause();
  h.scheduler.resume();
  h.scheduler.dispose();
  h.flush(20);

  assert.deepEqual(h.calls, []);
  assert.equal(h.requested.length, 1);
  assert.deepEqual(h.canceled, [1]);
  assert.equal(h.queue.size, 0);
});

test("dispose cancels animation continuation and stops reentrant scheduling", () => {
  const h = createHarness((now, mask, scheduler) => {
    scheduler.dispose();
    scheduler.invalidate(2);
    return true;
  });
  h.scheduler.invalidate(1);
  h.flush(10);
  assert.deepEqual(h.calls, [[10, 1]]);
  assert.equal(h.requested.length, 1);
  assert.equal(h.queue.size, 0);
});

test("exports createFrameScheduler and createMapRenderer on the global", () => {
  assert.equal(typeof Renderer.createFrameScheduler, "function");
  assert.equal(typeof Renderer.createMapRenderer, "function");
  assert.equal(globalThis.McWebViewMapRenderer, Renderer);
});

function createFakeContext(label) {
  const ops = [];
  return {
    ops,
    save() {
      ops.push([label, "save"]);
    },
    restore() {
      ops.push([label, "restore"]);
    },
    scale(x, y) {
      ops.push([label, "scale", x, y]);
    },
  };
}

function createRendererHarness(options = {}) {
  let nextFrameId = 1;
  let nextTimerId = 1;
  let perfClock = options.perfClock ?? 1000;
  let wallClock = options.wallClock ?? 500000;
  const frameQueue = new Map();
  const requested = [];
  const canceled = [];
  const timers = new Map();
  const timerDelays = [];
  const clearedTimers = [];
  const liveCtx = createFakeContext("live");
  const liveCanvas = {
    width: 100,
    height: 100,
    getContext(type) {
      return type === "2d" ? liveCtx : null;
    },
  };
  const createdCanvases = [];

  const createCanvas = () => {
    const ctx = options.createContext
      ? options.createContext(createdCanvases.length)
      : createFakeContext(`offscreen-${createdCanvases.length}`);
    const canvas = {
      width: 0,
      height: 0,
      getContext(type) {
        return type === "2d" ? ctx : null;
      },
    };
    createdCanvases.push({ canvas, ctx });
    return canvas;
  };

  const getViewport = options.getViewport
    || (() => ({ width: 100, height: 100, camera: { x: 0, z: 0, zoom: 1 } }));
  const getSurface = options.getSurface
    || (() => ({ ctx: liveCtx, width: 100, height: 100, dpr: 1 }));

  const renderer = Renderer.createMapRenderer({
    requestFrame: (callback) => {
      const id = nextFrameId++;
      frameQueue.set(id, callback);
      requested.push(id);
      return id;
    },
    cancelFrame: (id) => {
      canceled.push(id);
      frameQueue.delete(id);
    },
    setTimeout: (fn, delay) => {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      timerDelays.push(delay);
      return id;
    },
    clearTimeout: (id) => {
      clearedTimers.push(id);
      timers.delete(id);
    },
    now: () => perfClock,
    wallNow: () => wallClock,
    createCanvas,
    getViewport,
    getSurface,
    ...(options.rendererOptions || {}),
  });

  function flushFrame(nowMs = perfClock) {
    perfClock = nowMs;
    const entries = [...frameQueue.entries()];
    frameQueue.clear();
    for (const [, callback] of entries) callback(nowMs);
  }

  function runNextTimer() {
    const next = timers.entries().next().value;
    if (!next) return false;
    const [id, timer] = next;
    timers.delete(id);
    timer.fn();
    return true;
  }

  return {
    renderer,
    liveCtx,
    liveCanvas,
    createdCanvases,
    frameQueue,
    requested,
    canceled,
    timers,
    timerDelays,
    clearedTimers,
    get perfClock() {
      return perfClock;
    },
    get wallClock() {
      return wallClock;
    },
    setPerf(value) {
      perfClock = value;
    },
    setWall(value) {
      wallClock = value;
    },
    flushFrame,
    runNextTimer,
  };
}

test("relative label boundaries and death TTL deadlines match visible formatting", () => {
  const ts = 1000000;
  assert.equal(Renderer.formatRelativeTimeAt(ts, ts), "just now");
  assert.equal(Renderer.formatRelativeTimeAt(ts, ts + 9999), "just now");
  assert.equal(Renderer.formatRelativeTimeAt(ts, ts + 10000), "10s ago");
  assert.equal(Renderer.formatRelativeTimeAt(ts, ts + 60000), "1m ago");
  assert.equal(Renderer.formatRelativeTimeAt(ts, ts + 3600000), "1h ago");
  assert.equal(Renderer.formatRelativeTimeAt(ts, ts + 86400000), "1d ago");

  assert.equal(Renderer.nextRelativeLabelDeadline(ts, ts), ts + 10000);
  assert.equal(Renderer.nextRelativeLabelDeadline(ts, ts + 9999), ts + 10000);
  assert.equal(Renderer.nextRelativeLabelDeadline(ts, ts + 10000), ts + 11000);
  assert.equal(Renderer.nextRelativeLabelDeadline(ts, ts + 59999), ts + 60000);
  assert.equal(Renderer.nextRelativeLabelDeadline(ts, ts + 60000), ts + 120000);
  assert.equal(Renderer.nextRelativeLabelDeadline(ts, ts + 3599999), ts + 3600000);
  assert.equal(Renderer.nextRelativeLabelDeadline(ts, ts + 3600000), ts + 7200000);
  assert.equal(Renderer.nextRelativeLabelDeadline(ts, ts + 86400000), ts + 2 * 86400000);
  assert.equal(Renderer.nextRelativeLabelDeadline(ts + 1000000, ts), ts + 1010000);
  assert.equal(Renderer.nextRelativeLabelDeadline(0, ts), 0);
  assert.equal(Renderer.nextRelativeLabelDeadline("bad", ts), 0);

  const ttl = 3600000;
  const death = { timestamp: ts };
  assert.equal(Renderer.deathMarkerExpiryDeadline(death, ts, ttl), ts + ttl + 1);
  assert.equal(Renderer.deathMarkerExpiryDeadline(death, ts + ttl, ttl), ts + ttl + 1);
  assert.equal(Renderer.deathMarkerExpiryDeadline(death, ts + ttl + 1, ttl), 0);
  assert.equal(Renderer.deathMarkerExpiryDeadline({ timestamp: ts + 5000 }, ts, ttl), ts + 5000 + ttl + 1);
  assert.equal(Renderer.deathMarkerExpiryDeadline({}, ts, ttl), 0);
});

test("createMapRenderer composes ordered layers with balanced context lifecycle", () => {
  const events = [];
  const bindEvents = [];
  let harness;
  harness = createRendererHarness({
    rendererOptions: {
      bindContext(nextCtx) {
        bindEvents.push(["bind", nextCtx]);
        return () => bindEvents.push(["restore", nextCtx]);
      },
      beginFrame(frame) {
        frame.dimMeta = "overworld";
        frame.retrying = false;
      },
      layers: [
        {
          name: "first",
          draw(frame) {
            events.push([
              "draw",
              "first",
              frame.width,
              frame.height,
              frame.dpr,
              frame.dimMeta,
              frame.ctx === harness.liveCtx,
            ]);
            frame.retrying = true;
            frame.noteDeadline(2000);
          },
        },
        {
          name: "hidden",
          enabled: () => false,
          draw() {
            events.push(["draw", "hidden"]);
          },
        },
        {
          name: "second",
          draw() {
            events.push(["draw", "second"]);
          },
        },
      ],
      afterFrame(frame) {
        events.push(["after", frame.retrying, frame.deadline]);
      },
      shouldAnimate(frame) {
        events.push(["animate", frame.frameSeq]);
        return false;
      },
    },
  });

  harness.renderer.invalidate(1);
  harness.flushFrame(1016);

  assert.equal(harness.renderer.frameSeq, 1);
  assert.deepEqual(harness.liveCtx.ops, [
    ["live", "save"],
    ["live", "scale", 1, 1],
    ["live", "restore"],
  ]);
  assert.deepEqual(events, [
    ["draw", "first", 100, 100, 1, "overworld", true],
    ["draw", "second"],
    ["after", true, 2000],
    ["animate", 1],
  ]);
  assert.deepEqual(bindEvents, [["bind", harness.liveCtx], ["restore", harness.liveCtx]]);
  assert.equal(harness.timers.size, 1);
  assert.deepEqual(harness.timerDelays, [984]);
});

test("composeFrame restores context binding and active viewport when a layer throws", () => {
  let active = null;
  const harness = createRendererHarness({
    getViewport: () => ({ width: 100, height: 100, camera: { x: 0, z: 0, zoom: 1 } }),
    rendererOptions: {
      bindContext(nextCtx) {
        const previous = active;
        active = nextCtx;
        return () => {
          active = previous;
        };
      },
      layers: [
        () => {
          throw new Error("paint failed");
        },
      ],
    },
  });
  const target = createFakeContext("target");
  assert.throws(
    () => harness.renderer.composeFrame(target, { width: 100, height: 100, dpr: 2 }),
    /paint failed/,
  );
  assert.deepEqual(target.ops, [
    ["target", "save"],
    ["target", "scale", 2, 2],
    ["target", "restore"],
  ]);
  assert.equal(active, null);
  assert.deepEqual(harness.renderer.worldToScreen(0, 0), { x: 50, y: 50 });
});

test("one scheduler deadline combines tile retry, wall expiry and label deadlines", () => {
  let noteDeadlines = true;
  const harness = createRendererHarness({
    perfClock: 1000,
    wallClock: 500000,
    rendererOptions: {
      layers: [
        {
          draw(frame) {
            if (!noteDeadlines) return;
            frame.noteDeadline(1600);
            frame.noteWallDeadline(500300);
            frame.noteWallDeadline(500900);
            frame.noteDeadline(2500);
          },
        },
      ],
    },
  });

  harness.renderer.invalidate(1);
  harness.flushFrame(1000);
  assert.equal(harness.timers.size, 1);
  assert.deepEqual(harness.timerDelays, [300]);

  const timerId = harness.timers.keys().next().value;
  harness.renderer.scheduleDeadline(1300);
  assert.equal(harness.timers.size, 1);
  assert.equal(harness.timers.has(timerId), true);
  assert.equal(harness.timerDelays.length, 1);

  noteDeadlines = false;
  assert.equal(harness.runNextTimer(), true);
  assert.equal(harness.frameQueue.size, 1);
  harness.flushFrame(1300);
  assert.equal(harness.timers.size, 0);
  assert.equal(harness.frameQueue.size, 0);
  assert.equal(harness.requested.length, 2);
  assert.equal(harness.renderer.frameSeq, 2);
});

test("deadline replaces earlier timers, clears when idle, and pauses/resumes without polling", () => {
  const harness = createRendererHarness();
  harness.renderer.scheduleDeadline(1500);
  assert.equal(harness.timers.size, 1);
  assert.deepEqual(harness.timerDelays, [500]);
  const firstTimer = harness.timers.keys().next().value;

  harness.renderer.scheduleDeadline(1400);
  assert.deepEqual(harness.clearedTimers, [firstTimer]);
  assert.equal(harness.timers.size, 1);
  assert.deepEqual(harness.timerDelays, [500, 400]);

  harness.renderer.pause();
  assert.equal(harness.timers.size, 0);
  harness.setPerf(1200);
  harness.renderer.resume();
  assert.equal(harness.timers.size, 1);
  assert.deepEqual(harness.timerDelays, [500, 400, 200]);

  harness.renderer.scheduleDeadline(0);
  assert.equal(harness.timers.size, 0);
  assert.equal(harness.frameQueue.size, 0);

  harness.renderer.scheduleDeadline(1300);
  harness.setPerf(1500);
  harness.renderer.pause();
  harness.renderer.resume();
  assert.equal(harness.timers.size, 0);
  assert.equal(harness.frameQueue.size, 1);

  harness.renderer.scheduleDeadline(1800);
  assert.equal(harness.timers.size, 1);
  harness.renderer.dispose();
  assert.equal(harness.timers.size, 0);
  harness.renderer.scheduleDeadline(4000);
  assert.equal(harness.timers.size, 0);
});

test("renderToOffscreen always creates a fresh canvas and never schedules live work", () => {
  let activeCtx = null;
  const layerCalls = [];
  let harness;
  harness = createRendererHarness({
    getViewport: () => ({ width: 100, height: 100, camera: { x: 0, z: 0, zoom: 1 } }),
    rendererOptions: {
      bindContext(nextCtx) {
        const previous = activeCtx;
        activeCtx = nextCtx;
        return () => {
          activeCtx = previous;
        };
      },
      beginFrame(frame) {
        frame.dimMeta = "poster";
      },
      layers: [
        {
          draw(frame) {
            layerCalls.push({
              offscreen: frame.offscreen,
              width: frame.width,
              height: frame.height,
              dpr: frame.dpr,
              dimMeta: frame.dimMeta,
              activeCtx,
              frameCtx: frame.ctx,
              projection: harness.renderer.worldToScreen(0, 0),
            });
            frame.noteDeadline(1500);
            frame.noteWallDeadline(600000);
          },
        },
      ],
    },
  });

  const poster = harness.renderer.renderToOffscreen({ width: 400, height: 300, dpr: 2, now: 10 });
  assert.equal(harness.createdCanvases.length, 1);
  assert.equal(poster, harness.createdCanvases[0].canvas);
  assert.notEqual(poster, harness.liveCanvas);
  assert.equal(poster.width, 800);
  assert.equal(poster.height, 600);
  const offscreenCtx = harness.createdCanvases[0].ctx;
  assert.deepEqual(offscreenCtx.ops, [
    ["offscreen-0", "save"],
    ["offscreen-0", "scale", 2, 2],
    ["offscreen-0", "restore"],
  ]);
  assert.deepEqual(harness.liveCtx.ops, []);
  assert.deepEqual(layerCalls[0], {
    offscreen: true,
    width: 400,
    height: 300,
    dpr: 2,
    dimMeta: "poster",
    activeCtx: offscreenCtx,
    frameCtx: offscreenCtx,
    projection: { x: 200, y: 150 },
  });
  assert.equal(activeCtx, null);
  assert.deepEqual(harness.renderer.worldToScreen(0, 0), { x: 50, y: 50 });
  assert.equal(harness.timers.size, 0);
  assert.equal(harness.frameQueue.size, 0);
  assert.equal(harness.requested.length, 0);
  assert.equal(harness.renderer.frameSeq, 0);

  const second = harness.renderer.renderToOffscreen({ width: 200, height: 100, dpr: 1 });
  assert.equal(harness.createdCanvases.length, 2);
  assert.notEqual(second, poster);
  assert.equal(harness.liveCtx.ops.length, 0);
  assert.throws(() => harness.renderer.renderToOffscreen({ width: 0, height: 100 }), TypeError);
  assert.throws(() => harness.renderer.renderToOffscreen({ width: 100, height: 100, dpr: 0 }), TypeError);
});

test("world/screen projection and hit tests match map marker geometry", () => {
  const camera = { x: 10, z: -4, zoom: 2 };
  const projected = Renderer.worldToScreen(camera, 800, 600, 14, 8);
  assert.deepEqual(projected, { x: 408, y: 324 });
  const world = Renderer.screenToWorld(camera, 800, 600, projected.x, projected.y);
  assert.ok(Math.abs(world.x - 14) < 1e-9);
  assert.ok(Math.abs(world.z - 8) < 1e-9);

  const harness = createRendererHarness({
    getViewport: () => ({ width: 1000, height: 800, camera: { x: 0, z: 0, zoom: 1 } }),
  });
  assert.deepEqual(harness.renderer.worldToScreen(0, 0), { x: 500, y: 400 });
  assert.deepEqual(harness.renderer.screenToWorld(500, 400), { x: 0, z: 0 });

  const players = [
    { uuid: "other-dim", dimension: "minecraft:the_nether", renderX: 0, renderZ: 0 },
    { uuid: "far", dimension: "minecraft:overworld", renderX: 10, renderZ: 0 },
    { uuid: "near", dimension: "minecraft:overworld", renderX: 0, renderZ: 0 },
  ];
  assert.equal(
    harness.renderer.hitTestPlayers(501, 400, players, "minecraft:overworld").uuid,
    "near",
  );
  assert.equal(
    harness.renderer.hitTestPlayers(501, 400, players, "minecraft:the_nether").uuid,
    "other-dim",
  );
  assert.equal(
    harness.renderer.hitTestPlayers(523, 400, [players[2]], "minecraft:overworld"),
    null,
  );

  const pins = [{ id: "pin", x: 0, z: 0 }];
  assert.equal(harness.renderer.hitTestPins(500, 381, pins).id, "pin");
  assert.equal(harness.renderer.hitTestPins(504, 400, pins).id, "pin");
  assert.equal(harness.renderer.hitTestPins(520, 400, pins), null);

  const deaths = [{ id: "death", x: 0, z: 0 }];
  assert.equal(harness.renderer.hitTestDeaths(517, 400, deaths).id, "death");
  assert.equal(harness.renderer.hitTestDeaths(518, 400, deaths), null);
});

test("tile scale, span, supertile cache, keys and pruning live in the shared renderer", () => {
  assert.equal(Renderer.chooseTileScale(0.0625, 512), 16);
  assert.equal(Renderer.chooseTileScale(0.0626, 512), 4);
  assert.equal(Renderer.chooseTileScale(0.25, 512), 4);
  assert.equal(Renderer.chooseTileScale(0.2501, 512), 1);
  assert.deepEqual(Renderer.clampTileSpan(0, 10, 45), { min: 0, max: 10 });
  assert.deepEqual(Renderer.clampTileSpan(0, 100, 45), { min: 28, max: 72 });
  assert.equal(Renderer.clampTileSpan(Number.NaN, 10, 45), null);
  assert.equal(
    Renderer.tileCacheKey("live", "minecraft:overworld", "terrain", 4, 3, -2, "r1"),
    "live|minecraft:overworld|terrain|4|3,-2|r1",
  );

  const dimTiles = {
    "0,0": "a",
    "1,0": "b",
    "16,0": "c",
    "16,4": "d",
    "bad": "x",
    "2,0": null,
  };
  const groups = Renderer.buildSupertileGroups(dimTiles, 4);
  assert.equal(groups.size, 3);
  assert.equal(
    groups.get("0,0").revision,
    Renderer.hashGroupRevision([[0, 0, "a"], [1, 0, "b"]], 4),
  );
  assert.equal(groups.get("4,0").revision, "c");
  assert.equal(groups.get("4,1").revision, "d");

  const harness = createRendererHarness();
  assert.equal(
    harness.renderer.getSupertileGroups(dimTiles, 4),
    harness.renderer.getSupertileGroups(dimTiles, 4),
  );
  assert.notEqual(
    harness.renderer.getSupertileGroups(dimTiles, 4),
    harness.renderer.getSupertileGroups(dimTiles, 16),
  );

  harness.renderer.invalidate(1);
  harness.flushFrame(1016);
  harness.renderer.invalidate(1);
  harness.flushFrame(1032);
  assert.equal(harness.renderer.frameSeq, 2);
  const cache = new Map([
    ["pending", { pending: true, lastUsedFrame: 0 }],
    ["stale", { pending: false, lastUsedFrame: 0 }],
    ["recent", { pending: false, lastUsedFrame: 1 }],
  ]);
  harness.renderer.pruneTileCache(cache, 2);
  assert.deepEqual([...cache.keys()], ["pending", "recent"]);

  const firstBuffer = harness.renderer.getBuffer("terrain", 100, 50);
  assert.equal(firstBuffer.canvas.width, 100);
  assert.equal(firstBuffer.canvas.height, 50);
  assert.equal(harness.renderer.getBuffer("terrain", 100, 50), firstBuffer);
  const resized = harness.renderer.getBuffer("terrain", 200, 80);
  assert.equal(resized, firstBuffer);
  assert.equal(resized.canvas.width, 200);
  assert.equal(resized.canvas.height, 80);
  const halo = harness.renderer.getBuffer("halo", 25, 10);
  assert.notEqual(halo, firstBuffer);
  assert.equal(harness.createdCanvases.length, 2);
});
