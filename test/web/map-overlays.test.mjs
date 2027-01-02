import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const overlaysPath = path.resolve(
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
  "map-overlays.js",
);

const require = createRequire(import.meta.url);
const Overlays = require(overlaysPath);

function createContext() {
  const calls = [];
  let saved = 0;
  const ctx = {
    calls,
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineJoin: "miter",
    save() {
      saved++;
      calls.push(["save"]);
    },
    restore() {
      saved--;
      calls.push(["restore"]);
    },
    beginPath() {
      calls.push(["beginPath"]);
    },
    moveTo(x, y) {
      calls.push(["moveTo", x, y]);
    },
    lineTo(x, y) {
      calls.push(["lineTo", x, y]);
    },
    closePath() {
      calls.push(["closePath"]);
    },
    fill() {
      calls.push(["fill", ctx.fillStyle]);
    },
    stroke() {
      calls.push(["stroke", ctx.strokeStyle, ctx.lineWidth, ctx.lineJoin]);
    },
    get saved() {
      return saved;
    },
  };
  return ctx;
}

function overlay(overrides = {}) {
  return {
    type: "polygon",
    dimension: "minecraft:overworld",
    label: "Spawn",
    vertices: [
      { x: 0, z: 0 },
      { x: 10, z: 0 },
      { x: 10, z: 10 },
    ],
    ...overrides,
  };
}

test("exports frozen McWebViewMapOverlays on globalThis and CommonJS", () => {
  assert.equal(globalThis.McWebViewMapOverlays, Overlays);
  assert.equal(Object.isFrozen(Overlays), true);
  assert.equal(typeof Overlays.parseOverlays, "function");
  assert.equal(typeof Overlays.drawOverlays, "function");
  assert.equal(typeof Overlays.LIMITS, "object");
  assert.equal(typeof Overlays.DEFAULT_COLORS, "object");
});

test("parseOverlays normalizes valid polygon, claim and border entries", () => {
  const input = JSON.stringify([
    {
      type: " Polygon ",
      dimension: " minecraft:overworld ",
      label: "  Spawn  ",
      color: "#AABBCC",
      vertices: [
        { x: -0, z: 0 },
        { x: 10, z: 0 },
        { x: 10, z: 10 },
      ],
    },
    {
      type: "claim",
      dimension: "minecraft:the_nether",
      points: [
        { x: 1, z: 2 },
        { x: 3, z: 2 },
        { x: 3, z: 4 },
      ],
    },
    {
      type: "border",
      dimension: "minecraft:the_end",
      label: "",
      color: "#123456",
      vertices: [
        { x: 0, z: 0 },
        { x: 5, z: 5 },
      ],
    },
  ]);

  const parsed = Overlays.parseOverlays(input);
  assert.deepEqual(parsed, [
    {
      type: "polygon",
      dimension: "minecraft:overworld",
      label: "Spawn",
      color: "#aabbcc",
      vertices: [
        { x: 0, z: 0 },
        { x: 10, z: 0 },
        { x: 10, z: 10 },
      ],
    },
    {
      type: "claim",
      dimension: "minecraft:the_nether",
      label: "",
      color: Overlays.DEFAULT_COLORS.claim,
      vertices: [
        { x: 1, z: 2 },
        { x: 3, z: 2 },
        { x: 3, z: 4 },
      ],
    },
    {
      type: "border",
      dimension: "minecraft:the_end",
      label: "",
      color: "#123456",
      vertices: [
        { x: 0, z: 0 },
        { x: 5, z: 5 },
      ],
    },
  ]);
});

test("parseOverlays accepts an empty array", () => {
  assert.deepEqual(Overlays.parseOverlays("[]"), []);
});

test("parseOverlays rejects non-string, malformed JSON and non-array roots", () => {
  assert.throws(() => Overlays.parseOverlays(null), Error);
  assert.throws(() => Overlays.parseOverlays(42), Error);
  assert.throws(() => Overlays.parseOverlays("{"), Error);
  assert.throws(() => Overlays.parseOverlays("{}"), Error);
  assert.throws(() => Overlays.parseOverlays("null"), Error);
  assert.throws(() => Overlays.parseOverlays(""), Error);
});

test("parseOverlays rejects invalid fields and malformed geometry", () => {
  const cases = [
    [null],
    [[overlay({ type: "circle" })]],
    [[overlay({ type: 1 })]],
    [[overlay({ dimension: "" })]],
    [[overlay({ dimension: "../overworld" })]],
    [[overlay({ dimension: "minecraft:overworld", label: 7 })]],
    [[overlay({ label: "x".repeat(Overlays.LIMITS.MAX_LABEL_LENGTH + 1) })]],
    [[overlay({ color: "red" })]],
    [[overlay({ color: "#fff" })]],
    [[overlay({ color: "#gggggg" })]],
    [[overlay({ color: null })]],
    [[overlay({ vertices: "nope" })]],
    [[overlay({ vertices: [{ x: 0, z: 0 }, { x: 1, z: 1 }] })]],
    [[overlay({ vertices: [{ x: 0, z: 0 }, { x: 1, z: 1 }, { x: 2 }] })]],
    [[overlay({ vertices: [{ x: 0, z: 0 }, { x: 1, z: 1 }, [2, 2]] })]],
    [[overlay({ vertices: [{ x: "0", z: 0 }, { x: 1, z: 1 }, { x: 2, z: 2 }] })]],
    [[overlay({ type: "border", vertices: [{ x: 0, z: 0 }] })]],
  ];
  for (const entries of cases) {
    assert.throws(() => Overlays.parseOverlays(JSON.stringify(entries)), Error);
  }
  // JSON number overflow parses to Infinity and must be rejected.
  assert.throws(
    () => Overlays.parseOverlays('[{"type":"polygon","dimension":"minecraft:overworld","label":"x","vertices":[{"x":1e999,"z":0},{"x":1,"z":1},{"x":2,"z":2}]}]'),
    Error,
  );
});

test("parseOverlays rejects oversized payloads, overlay counts, vertex counts and totals", () => {
  assert.throws(
    () => Overlays.parseOverlays(" ".repeat(Overlays.LIMITS.MAX_TEXT_LENGTH + 1)),
    Error,
  );

  const tooManyOverlays = Array.from(
    { length: Overlays.LIMITS.MAX_OVERLAYS + 1 },
    () => overlay(),
  );
  assert.throws(() => Overlays.parseOverlays(JSON.stringify(tooManyOverlays)), Error);

  const tooManyVertices = [overlay({
    vertices: Array.from(
      { length: Overlays.LIMITS.MAX_VERTICES_PER_OVERLAY + 1 },
      (_, i) => ({ x: i, z: i }),
    ),
  })];
  assert.throws(() => Overlays.parseOverlays(JSON.stringify(tooManyVertices)), Error);

  const perOverlay = 40;
  const tooManyTotal = Array.from(
    { length: Math.ceil(Overlays.LIMITS.MAX_TOTAL_VERTICES / perOverlay) + 1 },
    () => overlay({
      vertices: Array.from({ length: perOverlay }, (_, i) => ({ x: i, z: i })),
    }),
  );
  assert.throws(() => Overlays.parseOverlays(JSON.stringify(tooManyTotal)), Error);
});

test("parseOverlays rejects prototype-polluting keys without mutating prototypes", () => {
  const payloads = [
    '[{"__proto__":{"polluted":true},"type":"polygon","dimension":"minecraft:overworld","label":"x","vertices":[{"x":0,"z":0},{"x":1,"z":0},{"x":1,"z":1}]}]',
    '[{"type":"polygon","dimension":"minecraft:overworld","label":"x","vertices":[{"x":0,"z":0,"__proto__":{"polluted":true}},{"x":1,"z":0},{"x":1,"z":1}]}]',
    '[{"type":"polygon","dimension":"minecraft:overworld","label":"x","constructor":{"prototype":{"polluted":true}},"vertices":[{"x":0,"z":0},{"x":1,"z":0},{"x":1,"z":1}]}]',
  ];
  for (const payload of payloads) {
    assert.throws(() => Overlays.parseOverlays(payload), Error);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.prototype.polluted, undefined);
  }
});

test("drawOverlays draws matching outlines and translucent fills then restores context", () => {
  const ctx = createContext();
  const overlays = Overlays.parseOverlays(JSON.stringify([
    {
      type: "polygon",
      dimension: "minecraft:overworld",
      label: "Spawn",
      color: "#ff8000",
      vertices: [
        { x: 0, z: 0 },
        { x: 10, z: 0 },
        { x: 10, z: 10 },
      ],
    },
    {
      type: "claim",
      dimension: "minecraft:the_nether",
      label: "Other",
      vertices: [
        { x: 0, z: 0 },
        { x: 1, z: 0 },
        { x: 1, z: 1 },
      ],
    },
    {
      type: "border",
      dimension: "minecraft:overworld",
      label: "Edge",
      vertices: [
        { x: 5, z: 5 },
        { x: 15, z: 15 },
      ],
    },
  ]));

  const transforms = [];
  const worldToScreen = (x, z) => {
    transforms.push([x, z]);
    return { x: x * 2 + 100, y: z * 2 + 50 };
  };
  const result = Overlays.drawOverlays(ctx, overlays, "minecraft:overworld", worldToScreen);

  assert.equal(result, undefined);
  assert.equal(ctx.saved, 0);
  assert.deepEqual(transforms, [
    [0, 0],
    [10, 0],
    [10, 10],
    [5, 5],
    [15, 15],
  ]);
  assert.deepEqual(ctx.calls, [
    ["save"],
    ["beginPath"],
    ["moveTo", 100, 50],
    ["lineTo", 120, 50],
    ["lineTo", 120, 70],
    ["closePath"],
    ["fill", "rgba(255, 128, 0, 0.16)"],
    ["stroke", "#ff8000", 2, "round"],
    ["beginPath"],
    ["moveTo", 110, 60],
    ["lineTo", 130, 80],
    ["stroke", "#f472b6", 2, "round"],
    ["restore"],
  ]);
});

test("drawOverlays uses parsed default colors for fills and strokes", () => {
  const ctx = createContext();
  const overlays = Overlays.parseOverlays(JSON.stringify([
    {
      type: "claim",
      dimension: "minecraft:overworld",
      label: "Base",
      vertices: [
        { x: 0, z: 0 },
        { x: 2, z: 0 },
        { x: 2, z: 2 },
      ],
    },
  ]));
  Overlays.drawOverlays(ctx, overlays, "minecraft:overworld", (x, z) => ({ x, y: z }));
  const fill = ctx.calls.find(([name]) => name === "fill");
  const stroke = ctx.calls.find(([name]) => name === "stroke");
  assert.equal(fill[1], "rgba(245, 158, 11, 0.16)");
  assert.equal(stroke[1], "#f59e0b");
  assert.equal(ctx.saved, 0);
});

test("drawOverlays restores context and propagates errors from worldToScreen", () => {
  const ctx = createContext();
  const overlays = Overlays.parseOverlays(JSON.stringify([overlay()]));
  assert.throws(() => {
    Overlays.drawOverlays(ctx, overlays, "minecraft:overworld", () => {
      throw new Error("transform failed");
    });
  }, /transform failed/);
  assert.equal(ctx.saved, 0);
  assert.equal(ctx.calls[0][0], "save");
  assert.equal(ctx.calls[ctx.calls.length - 1][0], "restore");
});

test("drawOverlays skips malformed entries and non-finite transformed points", () => {
  const ctx = createContext();
  const overlays = [
    null,
    overlay({ dimension: "minecraft:overworld", vertices: [{ x: 0, z: 0 }, { x: 1, z: 1 }] }),
    overlay({ dimension: "minecraft:overworld", vertices: [{ x: Number.NaN, z: 0 }, { x: 1, z: 0 }, { x: 1, z: 1 }] }),
    overlay({ dimension: "minecraft:overworld", vertices: [{ x: 1, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 2 }] }),
    overlay({ dimension: "minecraft:overworld", vertices: [{ x: 5, z: 0 }, { x: 6, z: 0 }, { x: 6, z: 2 }] }),
  ];
  let calls = 0;
  Overlays.drawOverlays(ctx, overlays, "minecraft:overworld", (x, z) => {
    calls++;
    if (x === 2) return { x: Number.POSITIVE_INFINITY, y: z };
    if (x === 6) return { x, y: Number.NaN };
    return { x, y: z };
  });
  assert.equal(calls, 4);
  assert.equal(ctx.saved, 0);
  assert.deepEqual(ctx.calls, [["save"], ["restore"]]);
});

test("drawOverlays safely ignores invalid arguments", () => {
  const ctx = createContext();
  assert.doesNotThrow(() => Overlays.drawOverlays(null, [], "minecraft:overworld", () => ({ x: 0, y: 0 })));
  assert.doesNotThrow(() => Overlays.drawOverlays(ctx, null, "minecraft:overworld", () => ({ x: 0, y: 0 })));
  assert.doesNotThrow(() => Overlays.drawOverlays(ctx, [], "minecraft:overworld", null));
  assert.equal(ctx.saved, 0);
  assert.deepEqual(ctx.calls, []);
});
