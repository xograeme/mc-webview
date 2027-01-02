import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const replayPath = path.resolve(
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
  "snapshot-replay.js",
);

const require = createRequire(import.meta.url);
const SnapshotReplay = require(replayPath);

const OVERWORLD = "minecraft:overworld";
const NETHER = "minecraft:the_nether";
const END = "minecraft:the_end";
const MINI_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function baseBundle(overrides = {}) {
  return {
    schemaVersion: 1,
    kind: "tour",
    pins: [
      { dimension: OVERWORLD, x: 0, y: 64, z: 0 },
      { dimension: NETHER, x: 12, y: 80, z: -8 },
      { dimension: END, x: -20, y: 70, z: 30 },
    ],
    route: [0, 1, 2],
    tiles: [
      { dim: OVERWORLD, rx: 1, rz: -2, png: MINI_PNG_BASE64 },
      { dim: NETHER, rx: 0, rz: 0, png: MINI_PNG_BASE64 },
    ],
    frames: [
      { atMs: 0, phase: "start" },
      { atMs: 1500, phase: "end", attendance: 3, completed: 2 },
    ],
    ...overrides,
  };
}

function incidentBundle(overrides = {}) {
  return {
    schemaVersion: 1,
    kind: "incident",
    pins: [
      { dimension: OVERWORLD, x: 10, y: 64, z: 20 },
      { dimension: OVERWORLD, x: 30, y: 65, z: 40 },
    ],
    route: [1, 0],
    tiles: [{ dim: OVERWORLD, rx: 0, rz: 1, png: MINI_PNG_BASE64 }],
    frames: [
      { atMs: 0, mspt: 18.5, tps: 20, loadedChunks: 120, queuedChunks: 4, onlinePlayers: 2 },
      { atMs: 2500, mspt: 95, tps: 12.5, loadedChunks: 140, queuedChunks: 18, onlinePlayers: 3 },
    ],
    ...overrides,
  };
}

function pngBytesOfLength(length) {
  const bytes = Buffer.alloc(length);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  return bytes;
}

function withGlobals(overrides, fn) {
  const saved = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    if (value === undefined) delete globalThis[key];
    else {
      Object.defineProperty(globalThis, key, {
        value,
        configurable: true,
        writable: true,
        enumerable: true,
      });
    }
  }
  const restore = () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

test("exports frozen McWebViewSnapshotReplay on globalThis and CommonJS", () => {
  assert.equal(globalThis.McWebViewSnapshotReplay, SnapshotReplay);
  assert.equal(Object.isFrozen(SnapshotReplay), true);
  assert.equal(typeof SnapshotReplay.createSnapshotReplayAdapter, "function");
});

test("creates a read-only tour adapter from an object with frozen metadata and unique replay scope", () => {
  const bundle = baseBundle();
  const adapter = SnapshotReplay.createSnapshotReplayAdapter(bundle);
  const sibling = SnapshotReplay.createSnapshotReplayAdapter(JSON.stringify(bundle));

  assert.equal(Object.isFrozen(adapter), true);
  assert.equal(adapter.mode, "replay");
  assert.equal(adapter.isDemo, false);
  assert.equal(adapter.isReplay, true);
  assert.match(adapter.scopeKey, /^replay-/);
  assert.notEqual(adapter.scopeKey, sibling.scopeKey);
  assert.equal(adapter.scopeKey.includes("demo"), false);
  assert.equal(adapter.capabilities.readOnly, true);
  assert.equal(Object.isFrozen(adapter.capabilities), true);
  for (const key of [
    "canToggleLive",
    "showDemoBanner",
    "showWalkthrough",
    "showTourBar",
    "allowEmptyDemoButton",
    "pinsAlwaysEnabled",
    "activityAlwaysEnabled",
  ]) {
    assert.equal(adapter.capabilities[key], false, key);
  }

  assert.equal(Object.isFrozen(adapter.metadata), true);
  assert.equal(adapter.metadata.kind, "tour");
  assert.equal(adapter.metadata.frames, 2);
  assert.equal(Object.isFrozen(adapter.metadata.routeIds), true);
  assert.deepEqual(adapter.metadata.routeIds, ["replay-0", "replay-1", "replay-2"]);

  const first = adapter.seek(0);
  assert.equal(first.frameIndex, 0);
  assert.equal(first.atMs, 0);
  assert.equal(first.phase, "start");
  assert.equal(Object.prototype.hasOwnProperty.call(first, "attendance"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(first, "completed"), false);
  assert.deepEqual(first.dimensions, [OVERWORLD, NETHER, END]);
  assert.deepEqual(first.pins.map(pin => pin.id), ["replay-0", "replay-1", "replay-2"]);
  assert.equal(first.pins[0].locked, true);
  assert.equal(first.pins[0].note, "");
  assert.deepEqual(first.route, ["replay-0", "replay-1", "replay-2"]);
  assert.equal(first.pinsEnabled, true);
  assert.equal(first.activityEnabled, false);
  assert.equal(first.players.length, 0);
  assert.equal(first.tiles[OVERWORLD]["16,-32"] !== undefined, true);
  assert.equal(first.tiles[NETHER]["0,0"] !== undefined, true);
  assert.equal(first.tiles[END], undefined);

  const second = adapter.seek(1);
  assert.notEqual(first, second);
  assert.equal(second.frameIndex, 1);
  assert.equal(second.atMs, 1500);
  assert.equal(second.phase, "end");
  assert.equal(second.attendance, 3);
  assert.equal(second.completed, 2);
  assert.notEqual(second.pins, first.pins);
  assert.equal(first.phase, "start");

  assert.throws(() => adapter.seek(-1), RangeError);
  assert.throws(() => adapter.seek(2), RangeError);
  assert.throws(() => adapter.seek(1.5), TypeError);
  assert.throws(() => adapter.seek("1"), TypeError);
});

test("projects incident timeline frames into snapshot metrics without text fields", () => {
  const adapter = SnapshotReplay.createSnapshotReplayAdapter(incidentBundle());
  assert.equal(adapter.metadata.kind, "incident");
  assert.deepEqual(adapter.metadata.routeIds, ["replay-1", "replay-0"]);

  const first = adapter.seek(0);
  assert.equal(first.mspt, 18.5);
  assert.equal(first.tps, 20);
  assert.equal(first.onlineCount, 2);
  assert.equal(first.totalOnlineCount, 2);
  assert.equal(first.tileStats.loadedChunks, 120);
  assert.equal(first.tileStats.queuedChunks, 4);
  assert.equal(first.tileStats.tileSize, 512);
  assert.equal(Object.prototype.hasOwnProperty.call(first, "phase"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(first, "attendance"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(first, "completed"), false);
  assert.equal("message" in first, false);

  const second = adapter.seek(1);
  assert.equal(second.mspt, 95);
  assert.equal(second.tps, 12.5);
  assert.equal(second.onlineCount, 3);
  assert.equal(second.tileStats.loadedChunks, 140);
  assert.equal(second.tileStats.queuedChunks, 18);
  assert.equal(adapter.metadata.frames, 2);

  const minimal = SnapshotReplay.createSnapshotReplayAdapter(incidentBundle({
    frames: [{ atMs: 500, mspt: 50 }],
  })).seek(0);
  assert.equal(minimal.mspt, 50);
  assert.equal(minimal.tps, 20);
  assert.equal(minimal.onlineCount, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(minimal.replayFrame, "onlinePlayers"), false);
});

test("subscribeStatus delivers fresh snapshots on seek and triggerPoll, and stop halts delivery", async () => {
  const adapter = SnapshotReplay.createSnapshotReplayAdapter(baseBundle());
  const receivedA = [];
  const receivedB = [];
  const transportChanges = [];
  const subA = adapter.subscribeStatus({
    onData: (snapshot, transport) => receivedA.push({ snapshot, transport }),
    onTransportChange: transport => transportChanges.push(transport),
  });
  const subB = adapter.subscribeStatus({
    onData: snapshot => receivedB.push(snapshot),
  });

  assert.equal(subA.getTransport(), "replay");
  assert.equal(receivedA.length, 1);
  assert.equal(receivedB.length, 1);
  assert.equal(receivedA[0].transport, "replay");
  assert.equal(receivedA[0].snapshot.frameIndex, 0);
  assert.deepEqual(transportChanges, ["replay"]);

  subA.start();
  assert.equal(receivedA.length, 1, "start on an active subscription does not duplicate a frame");

  const polled = subA.triggerPoll();
  assert.equal(typeof polled.then, "function");
  await polled;
  assert.equal(receivedA.length, 2);
  assert.equal(receivedA[1].snapshot.frameIndex, 0);

  const seekResult = adapter.seek(1);
  assert.equal(seekResult.frameIndex, 1);
  assert.equal(receivedA.length, 3);
  assert.equal(receivedA[2].snapshot.frameIndex, 1);
  assert.equal(receivedA[2].snapshot.phase, "end");
  assert.equal(receivedB.length, 2);
  assert.equal(receivedB[1].frameIndex, 1);
  assert.equal(receivedA[2].snapshot !== receivedB[1], true);

  subA.stop();
  assert.equal(subA.getTransport(), "stopped");
  await subA.triggerPoll();
  assert.equal(receivedA.length, 3);
  adapter.seek(0);
  assert.equal(receivedA.length, 3);
  assert.equal(receivedB.length, 3);
  assert.equal(receivedB[2].frameIndex, 0);

  subA.start();
  assert.equal(subA.getTransport(), "replay");
  assert.equal(receivedA.length, 4);
  assert.equal(receivedA[3].snapshot.frameIndex, 0);

  const throwing = adapter.subscribeStatus({
    onData: () => {
      throw new Error("listener failure");
    },
  });
  assert.doesNotThrow(() => adapter.seek(1));
  assert.equal(receivedA.length, 5);
  assert.equal(receivedB.length, 4);
  throwing.stop();
  subB.stop();
});

test("renderTile serves cached data-URL images at scale 16 and caps drawable object count", () => {
  const created = [];
  class FakeImage {
    constructor() {
      this.tag = "img";
      this._src = "";
      created.push(this);
    }
    get src() {
      return this._src;
    }
    set src(value) {
      this._src = value;
    }
  }

  return withGlobals({ Image: FakeImage }, async () => {
    const adapter = SnapshotReplay.createSnapshotReplayAdapter(baseBundle());
    let fetchCalls = 0;
    await withGlobals({
      fetch: () => {
        fetchCalls += 1;
        throw new Error("network disabled");
      },
    }, async () => {
      const tileA = adapter.renderTile(OVERWORLD, 1, -2, "terrain", 16);
      const tileAAgain = adapter.renderTile(OVERWORLD, 1, -2, "elevation", 16);
      assert.ok(tileA instanceof FakeImage);
      assert.equal(tileA, tileAAgain);
      assert.equal(tileA.src, "data:image/png;base64," + MINI_PNG_BASE64);
      assert.equal(created.length, 1);

      const tileB = adapter.renderTile(NETHER, 0, 0, "terrain", 16);
      assert.ok(tileB instanceof FakeImage);
      assert.equal(created.length, 2);

      assert.equal(adapter.renderTile(OVERWORLD, 99, 99, "terrain", 16), null);
      assert.equal(adapter.renderTile(END, 0, 0, "terrain", 16), null);
      assert.equal(adapter.renderTile(OVERWORLD, 1, -2, "terrain", 4), null);
      assert.equal(adapter.renderTile(OVERWORLD, 16, -32, "terrain", 1), tileA);

      for (let i = 0; i < 40; i++) {
        adapter.renderTile(i % 2 === 0 ? OVERWORLD : NETHER, i % 2 === 0 ? 1 : 0, i % 2 === 0 ? -2 : 0, "terrain", 16);
      }
      assert.equal(created.length, 2);
      assert.ok(created.length <= 4);

      assert.equal(
        adapter.getTileUrl(OVERWORLD, 1, -2, "anything", "terrain", 16),
        "data:image/png;base64," + MINI_PNG_BASE64,
      );
      assert.equal(adapter.getTileUrl(OVERWORLD, 5, 5, 1, "terrain", 16), "");
      assert.equal(adapter.getTileUrl(NETHER, 0, 0, 1, { layer: "biome", scale: 16 }),
        "data:image/png;base64," + MINI_PNG_BASE64);

      const status = await adapter.fetchStatus();
      assert.equal(status.ok, true);
      assert.equal((await status.json()).frameIndex, 0);
      const community = await adapter.fetchCommunity();
      assert.equal(community.ok, true);
      assert.equal((await community.json()).enabled, false);
      const collections = await adapter.fetchCollections();
      assert.deepEqual(await collections.json(), []);

      const coverage = await adapter.fetchCoverage({
        dim: OVERWORLD,
        minRx: 16,
        maxRx: 16,
        minRz: -32,
        maxRz: -32,
      });
      assert.equal(coverage.ok, true);
      const coverageBody = await coverage.json();
      assert.deepEqual(coverageBody.rendered, ["16,-32"]);
      assert.deepEqual(coverageBody.queued, []);
      assert.equal(coverageBody.hasRenderedTiles, true);
      const allCoverage = await (await adapter.fetchCoverage()).json();
      assert.deepEqual(allCoverage.rendered.sort(), ["0,0", "16,-32"]);

      const inspect = await adapter.fetchInspect(OVERWORLD, 1, -2);
      assert.equal(inspect.ok, true);
      assert.deepEqual(await inspect.json(), { y: null, biome: null });

      for (const response of [
        await adapter.savePin({ payload: { name: "Nope" } }),
        await adapter.deletePin("replay-0"),
        await adapter.saveCollection({ payload: { name: "Nope" } }),
      ]) {
        assert.equal(response.ok, false);
        assert.equal(response.status, 403);
        assert.match((await response.json()).error, /read-only/i);
      }
      assert.equal(adapter.getEventIcsUrl("x"), "");
      assert.equal(adapter.downloadEventIcs({ id: "x" }, "http://example.invalid"), "");
      assert.deepEqual(adapter.getWalkthroughSteps(), []);
      assert.deepEqual(adapter.getTourStops(), ["replay-0", "replay-1", "replay-2"]);
      assert.deepEqual(adapter.getCollections(), []);
      assert.equal(adapter.getCommunityData().enabled, false);
      assert.equal(adapter.buildAvatarUrl({ uuid: "x" }), "");
      assert.doesNotThrow(() => adapter.abortAll());
      assert.equal(fetchCalls, 0);
    });
  });
});

test("renderTile falls back to a cached canvas when Image is unavailable", async () => {
  const canvases = [];
  const doc = {
    createElement(tag) {
      if (String(tag).toLowerCase() === "canvas") {
        const canvas = { tagName: "CANVAS", width: 0, height: 0 };
        canvases.push(canvas);
        return canvas;
      }
      return null;
    },
  };
  await withGlobals({ Image: undefined, document: doc }, async () => {
    const adapter = SnapshotReplay.createSnapshotReplayAdapter(baseBundle({
      tiles: [{ dim: OVERWORLD, rx: 0, rz: 0, png: MINI_PNG_BASE64 }],
    }));
    const canvas = adapter.renderTile(OVERWORLD, 0, 0, "terrain", 16);
    assert.ok(canvas);
    assert.equal(canvas.tagName, "CANVAS");
    assert.equal(canvas.width, 1);
    assert.equal(canvas.height, 1);
    assert.equal(adapter.renderTile(OVERWORLD, 0, 0, "terrain", 16), canvas);
    assert.equal(canvases.length, 1);
  });
});

test("rejects malformed JSON, non-object input, oversized input, and malicious fields", () => {
  const create = SnapshotReplay.createSnapshotReplayAdapter;
  for (const bad of [null, undefined, 42, true, [], "not json", "{", "[]", "\"text\""]) {
    assert.throws(() => create(bad), /Invalid replay bundle/, `expected rejection for ${String(bad)}`);
  }
  assert.throws(
    () => create(" ".repeat(4 * 1024 * 1024 + 1)),
    /4 MiB/,
  );
  assert.throws(() => create(baseBundle({ schemaVersion: 2 })), /schemaVersion/);
  assert.throws(() => create(baseBundle({ kind: "admin" })), /kind/);
  assert.throws(() => create(baseBundle({ extra: { script: "alert(1)" } })), /unknown field/);
  assert.throws(() => create(baseBundle({ message: "arbitrary text" })), /unknown field/);
  assert.throws(
    () => create(JSON.parse('{"schemaVersion":1,"kind":"tour","__proto__":{"polluted":true}}')),
    /Invalid replay bundle/,
  );
  assert.throws(
    () => create(baseBundle({ frames: [{ atMs: 0, phase: "start", text: "hello" }] })),
    /unknown field/,
  );
  assert.throws(
    () => create(baseBundle({ pins: [{ dimension: OVERWORLD, x: 0, y: 64, z: 0, label: "spawn" }] })),
    /unknown field/,
  );
});

test("validates pin coordinates, dimensions, route indices, and count limits", () => {
  const create = SnapshotReplay.createSnapshotReplayAdapter;
  for (const dimension of [OVERWORLD, NETHER, END]) {
    const adapter = create(baseBundle({
      pins: [{ dimension, x: -30000000, y: 64, z: 30000000 }],
      route: [0],
    }));
    const snapshot = adapter.seek(0);
    assert.equal(snapshot.pins[0].dimension, dimension);
    assert.equal(snapshot.pins[0].x, -30000000);
  }

  for (const badPin of [
    { dimension: "overworld", x: 0, y: 64, z: 0 },
    { dimension: "minecraft:the_nether ", x: 0, y: 64, z: 0 },
    { dimension: OVERWORLD, x: 30000001, y: 64, z: 0 },
    { dimension: OVERWORLD, x: 0, y: -30000001, z: 0 },
    { dimension: OVERWORLD, x: 0, y: 64, z: Number.POSITIVE_INFINITY },
    { dimension: OVERWORLD, x: Number.NaN, y: 64, z: 0 },
    { dimension: OVERWORLD, x: "1", y: 64, z: 0 },
    { dimension: OVERWORLD, x: 0, y: 64 },
  ]) {
    assert.throws(() => create(baseBundle({ pins: [badPin] })), /Invalid replay bundle/);
  }

  assert.throws(
    () => create(baseBundle({ pins: Array.from({ length: 65 }, () => ({ dimension: OVERWORLD, x: 0, y: 64, z: 0 })) })),
    /64/,
  );
  assert.throws(() => create(baseBundle({ route: Array.from({ length: 33 }, () => 0) })), /32/);
  for (const badRoute of [[3], [-1], [1.5], ["0"], [null], [Number.POSITIVE_INFINITY]]) {
    assert.throws(() => create(baseBundle({ route: badRoute })), /Invalid replay bundle/);
  }
  const noPins = create(baseBundle({ pins: [], route: [] }));
  assert.equal(noPins.seek(0).pins.length, 0);
  assert.throws(() => create(baseBundle({ pins: [], route: [0] })), /does not reference/);
});

test("enforces tile count, base64, PNG signature, coordinate, and 512 KiB decoded limits", () => {
  const create = SnapshotReplay.createSnapshotReplayAdapter;
  const validTile = { dim: OVERWORLD, rx: 0, rz: 0, png: MINI_PNG_BASE64 };

  assert.throws(
    () => create(baseBundle({ tiles: Array.from({ length: 5 }, (_, i) => ({ ...validTile, rx: i })) })),
    /4 tile/,
  );
  assert.throws(
    () => create(baseBundle({ tiles: [validTile, { ...validTile }] })),
    /duplicates/,
  );
  for (const badTile of [
    { ...validTile, png: "data:image/png;base64," + MINI_PNG_BASE64 },
    { ...validTile, png: "not base64!!!" },
    { ...validTile, png: "" },
    { ...validTile, png: Buffer.from("not a png").toString("base64") },
    { ...validTile, dim: "overworld" },
    { ...validTile, rx: 1.2 },
    { ...validTile, rz: 999999 },
    { dim: OVERWORLD, rx: 0, rz: 0, png: MINI_PNG_BASE64, layer: "biome" },
  ]) {
    assert.throws(() => create(baseBundle({ tiles: [badTile] })), /Invalid replay bundle/);
  }

  const atLimitBase64 = pngBytesOfLength(512 * 1024).toString("base64");
  const atLimit = create(baseBundle({ tiles: [{ ...validTile, png: atLimitBase64 }] }));
  const snapshot = atLimit.seek(0);
  assert.equal(snapshot.tiles[OVERWORLD]["0,0"] !== undefined, true);
  assert.equal(atLimit.renderTile(OVERWORLD, 0, 0, "terrain", 16), null);

  const overLimitBase64 = pngBytesOfLength(512 * 1024 + 1).toString("base64");
  assert.throws(
    () => create(baseBundle({ tiles: [{ ...validTile, png: overLimitBase64 }] })),
    /512 KiB/,
  );

  const fourTiles = Array.from({ length: 4 }, (_, i) => ({
    dim: OVERWORLD,
    rx: i - 2,
    rz: i,
    png: MINI_PNG_BASE64,
  }));
  const fourSnapshot = create(baseBundle({ tiles: fourTiles })).seek(0);
  assert.equal(Object.keys(fourSnapshot.tiles[OVERWORLD]).length, 4);
});

test("validates tour and incident frame shapes, ordering, relative times, and counts", () => {
  const create = SnapshotReplay.createSnapshotReplayAdapter;

  assert.throws(() => create(baseBundle({ frames: [] })), /at least one frame/);
  assert.throws(
    () => create(baseBundle({ frames: Array.from({ length: 121 }, (_, i) => ({ atMs: i, phase: "start" })) })),
    /120/,
  );
  assert.throws(
    () => create(baseBundle({ frames: [{ atMs: 100, phase: "start" }, { atMs: 50, phase: "end" }] })),
    /sorted/,
  );
  assert.throws(
    () => create(baseBundle({ frames: [{ atMs: -1, phase: "start" }] })),
    /out of range/,
  );
  assert.throws(
    () => create(baseBundle({ frames: [{ atMs: Date.now(), phase: "start" }] })),
    /out of range/,
  );
  for (const badFrame of [
    { atMs: 0 },
    { atMs: 0, phase: "begin" },
    { atMs: 0, phase: "start", attendance: 1 },
    { atMs: 0, phase: "start", completed: 1 },
    { atMs: 0, phase: "end", attendance: -1 },
    { atMs: 0, phase: "end", completed: 1.5 },
    { atMs: 0, phase: "end", summary: "text" },
    { atMs: 0, phase: "end", attendance: "3" },
  ]) {
    assert.throws(() => create(baseBundle({ frames: [badFrame] })), /Invalid replay bundle/);
  }
  const equalTimes = create(baseBundle({
    frames: [
      { atMs: 0, phase: "start" },
      { atMs: 0, phase: "end" },
    ],
  }));
  assert.equal(equalTimes.metadata.frames, 2);
  const endZeroCounts = create(baseBundle({
    frames: [{ atMs: 30 * 24 * 60 * 60 * 1000 - 1, phase: "end", attendance: 0, completed: 0 }],
  }));
  assert.equal(endZeroCounts.seek(0).attendance, 0);

  for (const badFrame of [
    { atMs: 0 },
    { atMs: 0, mspt: -1 },
    { atMs: 0, mspt: Number.POSITIVE_INFINITY },
    { atMs: 0, mspt: "10" },
    { atMs: 0, mspt: 10, tps: -1 },
    { atMs: 0, mspt: 10, loadedChunks: -1 },
    { atMs: 0, mspt: 10, queuedChunks: 1.2 },
    { atMs: 0, mspt: 10, onlinePlayers: "2" },
    { atMs: 0, mspt: 10, message: "lag" },
  ]) {
    assert.throws(
      () => create(incidentBundle({ frames: [badFrame] })),
      /Invalid replay bundle/,
    );
  }
  assert.throws(
    () => create(incidentBundle({ frames: [{ atMs: 10, mspt: 1 }, { atMs: 5, mspt: 1 }] })),
    /sorted/,
  );
  assert.throws(
    () => create(incidentBundle({ frames: [{ atMs: Date.now(), mspt: 1 }] })),
    /out of range/,
  );
});

test("supports exact aggregate limits with synthetic input under 4 MiB", () => {
  const pins = Array.from({ length: 64 }, (_, i) => ({
    dimension: [OVERWORLD, NETHER, END][i % 3],
    x: i * 100,
    y: 64,
    z: -i * 100,
  }));
  const route = Array.from({ length: 32 }, (_, i) => i);
  const tiles = Array.from({ length: 4 }, (_, i) => ({
    dim: [OVERWORLD, NETHER, END][i % 3],
    rx: i,
    rz: -i,
    png: MINI_PNG_BASE64,
  }));
  const frames = Array.from({ length: 120 }, (_, i) => (
    i % 2 === 0
      ? { atMs: i * 100, phase: "start" }
      : { atMs: i * 100, phase: "end", attendance: i, completed: i - 1 }
  ));
  const bundle = { schemaVersion: 1, kind: "tour", pins, route, tiles, frames };
  const text = JSON.stringify(bundle);
  assert.ok(Buffer.byteLength(text) < 4 * 1024 * 1024);
  const adapter = SnapshotReplay.createSnapshotReplayAdapter(text);
  assert.equal(adapter.metadata.frames, 120);
  assert.equal(adapter.metadata.routeIds.length, 32);
  const last = adapter.seek(119);
  assert.equal(last.attendance, 119);
  assert.equal(last.completed, 118);
  assert.equal(last.pins.length, 64);
  assert.equal(Object.keys(last.tiles).length, 3);
});
