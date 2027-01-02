import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const posterPath = path.resolve(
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
  "map-poster.js",
);

const require = createRequire(import.meta.url);
const Poster = require(posterPath);

function createFakeContext() {
  const ops = [];
  const ctx = {
    canvas: null,
    ops,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    lineJoin: "",
    lineCap: "",
    font: "",
    textAlign: "",
    textBaseline: "",
    save() {
      ops.push(["save"]);
    },
    restore() {
      ops.push(["restore"]);
    },
    scale(x, y) {
      ops.push(["scale", x, y]);
    },
    fillRect(x, y, w, h) {
      ops.push(["fillRect", x, y, w, h, this.fillStyle]);
    },
    fillText(text, x, y) {
      ops.push(["fillText", String(text), x, y, this.fillStyle]);
    },
    beginPath() {
      ops.push(["beginPath"]);
    },
    moveTo(x, y) {
      ops.push(["moveTo", x, y]);
    },
    lineTo(x, y) {
      ops.push(["lineTo", x, y]);
    },
    stroke() {
      ops.push(["stroke", this.strokeStyle, this.lineWidth]);
    },
  };
  return ctx;
}

function createFakeCanvasFactory({ toBlob = true, toDataURL = null } = {}) {
  const created = [];
  const createCanvas = (width, height) => {
    const ctx = createFakeContext();
    const canvas = {
      width,
      height,
      getContext(kind) {
        opsContextKinds.push(kind);
        return ctx;
      },
      toBlobCalls: [],
    };
    ctx.canvas = canvas;
    if (toBlob) {
      canvas.toBlob = (callback, mime) => {
        canvas.toBlobCalls.push(mime);
        callback(new Blob(["PNGDATA"], { type: mime }));
      };
    }
    if (toDataURL) {
      canvas.toDataURL = (mime) => {
        canvas.toDataURLCalls.push(mime);
        return toDataURL;
      };
      canvas.toDataURLCalls = [];
    }
    created.push({ canvas, ctx });
    return canvas;
  };
  const opsContextKinds = [];
  return { createCanvas, created, opsContextKinds };
}

function textOps(ctx) {
  return ctx.ops.filter((op) => op[0] === "fillText").map((op) => op[1]);
}

test("exports frozen McWebViewMapPoster on globalThis and CommonJS", () => {
  assert.equal(globalThis.McWebViewMapPoster, Poster);
  assert.equal(Object.isFrozen(Poster), true);
  assert.equal(typeof Poster.renderToOffscreen, "function");
  assert.deepEqual(Poster.SCALES, [2, 4]);
  assert.ok(Poster.MAX_EDGE > 0);
  assert.ok(Poster.MAX_PIXELS > 0);
});

test("rejects invalid dimensions, scales, zoom, route and bounds", async () => {
  const fake = createFakeCanvasFactory();
  const base = {
    width: 100,
    height: 80,
    scale: 2,
    zoom: 1,
    createCanvas: fake.createCanvas,
  };

  for (const scale of [1, 3, 0, -2, 2.5, "2", null, undefined]) {
    await assert.rejects(Poster.renderToOffscreen({ ...base, scale }), /scale/);
  }
  for (const width of [0, -10, 1.5, NaN, Infinity, "100"]) {
    await assert.rejects(Poster.renderToOffscreen({ ...base, width }), /width/);
  }
  for (const height of [0, -10, 1.5, NaN, Infinity, "80"]) {
    await assert.rejects(Poster.renderToOffscreen({ ...base, height }), /height/);
  }
  for (const zoom of [0, -1, NaN, Infinity, "1"]) {
    await assert.rejects(Poster.renderToOffscreen({ ...base, zoom }), /zoom/);
  }
  await assert.rejects(
    Poster.renderToOffscreen({ ...base, route: "bad" }),
    /route must be an array/,
  );
  await assert.rejects(
    Poster.renderToOffscreen({ ...base, paintTerrain: "bad" }),
    /paintTerrain/,
  );
  await assert.rejects(
    Poster.renderToOffscreen({ ...base, createCanvas: "bad" }),
    /createCanvas/,
  );
  await assert.rejects(Poster.renderToOffscreen(null), /options object/);

  // Edge bound: 2049 * 4 = 8196 > MAX_EDGE.
  await assert.rejects(
    Poster.renderToOffscreen({ ...base, width: 2049, height: 100, scale: 4 }),
    /edge exceeds/,
  );
  // Pixel bound: 4100 * 4096 > MAX_PIXELS while each edge stays under MAX_EDGE.
  await assert.rejects(
    Poster.renderToOffscreen({ ...base, width: 1025, height: 1024, scale: 4 }),
    /pixel count exceeds/,
  );
  // Exactly at the bounds is allowed.
  const boundary = await Poster.renderToOffscreen({ ...base, width: 1024, height: 1024, scale: 4 });
  assert.equal(boundary instanceof Blob, true);
  assert.equal(boundary.type, "image/png");
  assert.equal(fake.created.length, 1);
});

test("renders background, terrain, route, scale bar and generic legend at 2x", async () => {
  const fake = createFakeCanvasFactory();
  const events = [];
  const route = [
    { x: 10, y: 20, name: "Private Base", token: "secret-token", url: "https://example.invalid/private" },
    { x: 50, y: 60, label: "Secret User" },
    null,
    { x: 100, y: 30, marker: "player-steve" },
    { x: 120, y: 40 },
  ];

  const blob = await Poster.renderToOffscreen({
    width: 320,
    height: 200,
    scale: 2,
    dimension: "minecraft:the_nether",
    zoom: 1,
    route,
    createCanvas: fake.createCanvas,
    paintTerrain: async (ctx) => {
      events.push(["terrain", ctx, ctx.canvas]);
      await Promise.resolve();
      events.push(["terrain-done"]);
      ctx.ops.push(["painted"]);
    },
    markers: [{ name: "DoNotDraw", x: 1, y: 1 }],
    labels: ["DoNotDraw"],
    playerName: "DoNotDraw",
  });

  assert.equal(fake.created.length, 1);
  const { canvas, ctx } = fake.created[0];
  assert.equal(canvas.width, 640);
  assert.equal(canvas.height, 400);
  assert.equal(ctx.canvas, canvas);
  assert.equal(blob instanceof Blob, true);
  assert.equal(blob.type, "image/png");
  assert.equal(await blob.text(), "PNGDATA");
  assert.deepEqual(canvas.toBlobCalls, ["image/png"]);

  // Output context is scaled to logical viewport pixels before painting.
  const scaleIndex = ctx.ops.findIndex((op) => op[0] === "scale");
  assert.deepEqual(ctx.ops[scaleIndex], ["scale", 2, 2]);
  const backgroundIndex = ctx.ops.findIndex((op) => op[0] === "fillRect");
  assert.deepEqual(ctx.ops[backgroundIndex].slice(0, 5), ["fillRect", 0, 0, 320, 200]);
  assert.ok(scaleIndex < backgroundIndex);

  // Terrain is invoked once, on the fresh injected canvas, after scaling.
  assert.equal(events.length, 2);
  assert.equal(events[0][0], "terrain");
  assert.equal(events[0][1], ctx);
  assert.equal(events[0][2], canvas);
  assert.equal(events[1][0], "terrain-done");
  const paintedIndex = ctx.ops.findIndex((op) => op[0] === "painted");
  assert.ok(backgroundIndex < paintedIndex);

  // Route segments split on null boundaries and keep logical coordinates.
  const moveTos = ctx.ops.filter((op) => op[0] === "moveTo").map((op) => [op[1], op[2]]);
  const lineTos = ctx.ops.filter((op) => op[0] === "lineTo").map((op) => [op[1], op[2]]);
  assert.ok(moveTos.some(([x, y]) => x === 10 && y === 20));
  assert.ok(moveTos.some(([x, y]) => x === 100 && y === 30));
  assert.ok(lineTos.some(([x, y]) => x === 50 && y === 60));
  assert.ok(lineTos.some(([x, y]) => x === 120 && y === 40));
  // The legend adds one more short line; the route itself has no connecting stroke across null.
  assert.ok(lineTos.length >= 3);

  // Only generic overlay text is drawn; no input names/tokens/URLs/labels leak.
  const texts = textOps(ctx);
  assert.deepEqual(texts, ["64 blocks", "Route"]);
  for (const forbidden of ["Private Base", "Secret User", "secret-token", "example.invalid", "DoNotDraw", "steve"]) {
    assert.equal(texts.some((text) => text.includes(forbidden)), false);
  }
});

test("allows 4x and uses a fresh offscreen canvas for every render", async () => {
  const fake = createFakeCanvasFactory();
  const painted = [];
  const common = {
    width: 200,
    height: 150,
    scale: 4,
    dimension: "minecraft:the_end",
    zoom: 4,
    route: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
    createCanvas: fake.createCanvas,
    paintTerrain: (ctx) => painted.push(ctx),
  };

  await Poster.renderToOffscreen(common);
  await Poster.renderToOffscreen(common);

  assert.equal(fake.created.length, 2);
  assert.equal(painted.length, 2);
  assert.notEqual(fake.created[0].canvas, fake.created[1].canvas);
  assert.notEqual(fake.created[0].ctx, fake.created[1].ctx);
  assert.equal(painted[0], fake.created[0].ctx);
  assert.equal(painted[1], fake.created[1].ctx);
  assert.equal(painted[0].canvas, fake.created[0].canvas);
  assert.equal(painted[1].canvas, fake.created[1].canvas);

  for (let i = 0; i < 2; i += 1) {
    const { canvas, ctx } = fake.created[i];
    assert.equal(canvas.width, 800);
    assert.equal(canvas.height, 600);
    assert.deepEqual(ctx.ops.find((op) => op[0] === "scale"), ["scale", 4, 4]);
    const background = ctx.ops.find((op) => op[0] === "fillRect");
    assert.deepEqual(background.slice(0, 5), ["fillRect", 0, 0, 200, 150]);
  }
  assert.deepEqual(textOps(fake.created[0].ctx), ["16 blocks", "Route"]);
});

test("scale bar label follows zoom and formats thousands", async () => {
  const fake = createFakeCanvasFactory();
  const blob = await Poster.renderToOffscreen({
    width: 800,
    height: 600,
    scale: 2,
    zoom: 0.0625,
    createCanvas: fake.createCanvas,
  });
  assert.equal(blob instanceof Blob, true);
  assert.deepEqual(textOps(fake.created[0].ctx), ["1,024 blocks"]);
  // No route means no route legend.
  assert.equal(textOps(fake.created[0].ctx).includes("Route"), false);
});

test("uses the DOM canvas by default when createCanvas is omitted", async () => {
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const fake = createFakeCanvasFactory();
  let createdTag = null;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: {
      createElement(tag) {
        createdTag = tag;
        return fake.createCanvas(0, 0);
      },
    },
  });
  try {
    const blob = await Poster.renderToOffscreen({
      width: 100,
      height: 80,
      scale: 2,
      zoom: 1,
    });
    assert.equal(createdTag, "canvas");
    assert.equal(fake.created.length, 1);
    assert.equal(fake.created[0].canvas.width, 200);
    assert.equal(fake.created[0].canvas.height, 160);
    assert.equal(blob instanceof Blob, true);
    assert.equal(blob.type, "image/png");
  } finally {
    if (savedDocument) {
      Object.defineProperty(globalThis, "document", savedDocument);
    } else {
      delete globalThis.document;
    }
  }
});

test("rejects clearly when no canvas factory exists", async () => {
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  if (savedDocument) delete globalThis.document;
  try {
    await assert.rejects(
      Poster.renderToOffscreen({ width: 20, height: 20, scale: 2 }),
      /canvas factory/i,
    );
  } finally {
    if (savedDocument) Object.defineProperty(globalThis, "document", savedDocument);
  }
});

test("propagates paintTerrain failures and does not serialize output", async () => {
  const fake = createFakeCanvasFactory();
  await assert.rejects(
    Poster.renderToOffscreen({
      width: 100,
      height: 80,
      scale: 2,
      createCanvas: fake.createCanvas,
      paintTerrain: async () => {
        throw new Error("terrain failed");
      },
    }),
    /terrain failed/,
  );
  assert.deepEqual(fake.created[0].canvas.toBlobCalls, []);
});

test("falls back to toDataURL when toBlob is unavailable", async () => {
  const fake = createFakeCanvasFactory({
    toBlob: false,
    toDataURL: "data:image/png;base64,UE5H",
  });
  const blob = await Poster.renderToOffscreen({
    width: 100,
    height: 80,
    scale: 2,
    zoom: 1,
    createCanvas: fake.createCanvas,
  });
  assert.equal(blob instanceof Blob, true);
  assert.equal(blob.type, "image/png");
  assert.equal(await blob.text(), "PNG");
  assert.deepEqual(fake.created[0].canvas.toDataURLCalls, ["image/png"]);
});
