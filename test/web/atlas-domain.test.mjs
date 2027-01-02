import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const atlasDomainPath = path.resolve(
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
  "atlas-domain.js",
);

const require = createRequire(import.meta.url);
const AtlasDomain = require(atlasDomainPath);

test("measures elevation at stops and Overworld-equivalent walking distance", () => {
  const leg = (dimension, fromY, toY, distance) => ({
    kind: "walk", from: { dimension, y: fromY }, to: { dimension, y: toY }, distance,
  });
  assert.deepEqual(AtlasDomain.measureRouteLegs([
    leg("minecraft:overworld", 64, 72, 20),
    { kind: "portal", from: { y: 72 }, to: { y: 10 }, distance: 999 },
    leg("minecraft:the_nether", 72, 68, 5),
    leg("minecraft:the_end", null, 70, 9),
    leg("minecraft:overworld", 0, 5, 0),
  ]), {
    ascent: 13, descent: 4, elevationLegs: 3, equivalentDistance: 60, equivalentLegs: 3, walkingLegs: 4,
  });
});

test("exports frozen McWebViewAtlasDomain on globalThis and CommonJS", () => {
  assert.equal(globalThis.McWebViewAtlasDomain, AtlasDomain);
  assert.equal(Object.isFrozen(AtlasDomain), true);
  assert.equal(AtlasDomain.ROUTE_STOP_LIMIT, 20);
  assert.equal(AtlasDomain.ROUTE_LIBRARY_LIMIT, 24);
  assert.equal(AtlasDomain.ROUTE_NAME_MAX, 64);
  assert.equal(AtlasDomain.MAX_WORLD_COORD, 30000000);
});

test("clampCoord and clampZoom enforce world and zoom bounds", () => {
  assert.equal(AtlasDomain.clampCoord(0), 0);
  assert.equal(AtlasDomain.clampCoord(12345), 12345);
  assert.equal(AtlasDomain.clampCoord(AtlasDomain.MAX_WORLD_COORD + 500), AtlasDomain.MAX_WORLD_COORD);
  assert.equal(AtlasDomain.clampCoord(-AtlasDomain.MAX_WORLD_COORD - 500), -AtlasDomain.MAX_WORLD_COORD);

  assert.equal(AtlasDomain.clampZoom(0.001), 0.015);
  assert.equal(AtlasDomain.clampZoom(0.015), 0.015);
  assert.equal(AtlasDomain.clampZoom(1.25), 1.25);
  assert.equal(AtlasDomain.clampZoom(20), 8);
});

test("formatMapHash and parseMapHash round-trip aliases, custom dimensions, clamping, and reject malformed input", () => {
  // Standard and alias round-trips
  const owHash = AtlasDomain.formatMapHash("minecraft:overworld", 123.6, -45.2, 1.256);
  assert.equal(owHash, "#minecraft:overworld/124/-45/1.26");
  assert.deepEqual(AtlasDomain.parseMapHash(owHash), {
    dimension: "minecraft:overworld",
    x: 124,
    z: -45,
    zoom: 1.26,
  });

  // Low-zoom 3-decimal precision and -0 normalization
  const farHash = AtlasDomain.formatMapHash("minecraft:the_nether", -0.2, 0.1, 0.0456);
  assert.equal(farHash, "#minecraft:the_nether/0/0/0.046");
  assert.deepEqual(AtlasDomain.parseMapHash(farHash), {
    dimension: "minecraft:the_nether",
    x: 0,
    z: 0,
    zoom: 0.046,
  });

  // Non-finite and empty dimension fallbacks
  assert.equal(AtlasDomain.formatMapHash("", Number.NaN, Number.POSITIVE_INFINITY, Number.NaN), "#minecraft:overworld/0/0/1");

  // Dimension aliases (case-insensitive)
  assert.deepEqual(AtlasDomain.parseMapHash("#overworld/10/20/2"), {
    dimension: "minecraft:overworld",
    x: 10,
    z: 20,
    zoom: 2,
  });
  assert.deepEqual(AtlasDomain.parseMapHash("#nether/-8/16"), {
    dimension: "minecraft:the_nether",
    x: -8,
    z: 16,
    zoom: null,
  });
  assert.deepEqual(AtlasDomain.parseMapHash("#NETHER/1/2/3"), {
    dimension: "minecraft:the_nether",
    x: 1,
    z: 2,
    zoom: 3,
  });
  assert.deepEqual(AtlasDomain.parseMapHash("#the_nether/1/2/3"), {
    dimension: "minecraft:the_nether",
    x: 1,
    z: 2,
    zoom: 3,
  });
  assert.deepEqual(AtlasDomain.parseMapHash("#end/100/-200/0.5"), {
    dimension: "minecraft:the_end",
    x: 100,
    z: -200,
    zoom: 0.5,
  });
  assert.deepEqual(AtlasDomain.parseMapHash("#/the_end/5/6/"), {
    dimension: "minecraft:the_end",
    x: 5,
    z: 6,
    zoom: null,
  });

  // Custom dimension with slash encoded as %2F
  const customHash = AtlasDomain.formatMapHash("mod_realm:sky/islands", 300, -400, 0.8);
  assert.equal(customHash, "#mod_realm:sky%2Fislands/300/-400/0.8");
  assert.deepEqual(AtlasDomain.parseMapHash(customHash), {
    dimension: "mod_realm:sky/islands",
    x: 300,
    z: -400,
    zoom: 0.8,
  });

  // Clamping out-of-range coordinates and zoom
  assert.deepEqual(AtlasDomain.parseMapHash("#overworld/99999999/-99999999/99"), {
    dimension: "minecraft:overworld",
    x: AtlasDomain.MAX_WORLD_COORD,
    z: -AtlasDomain.MAX_WORLD_COORD,
    zoom: 8,
  });
  assert.deepEqual(AtlasDomain.parseMapHash("#overworld/0/0/0.0001"), {
    dimension: "minecraft:overworld",
    x: 0,
    z: 0,
    zoom: 0.015,
  });

  // Malformed hashes rejected
  for (const bad of [
    null,
    undefined,
    "",
    "#",
    "#bad/NaN/NaN/oops",
    "#overworld/10",
    "#overworld/1/2/3/4",
    "#overworld//2/1",
    "#overworld/1//1",
    "#overworld/1/2/abc",
    "#%E0%A4%A/0/0/1",
    "#invalid dim!/0/0/1",
    "#   /0/0/1",
  ]) {
    assert.equal(AtlasDomain.parseMapHash(bad), null, `expected null for ${String(bad)}`);
  }
});

test("parseAtlasIdParam validates IDs and rejects invalid values", () => {
  assert.deepEqual(AtlasDomain.parseAtlasIdParam("?atlas=1", "pin"), {
    present: false,
    id: null,
    malformed: false,
  });
  assert.deepEqual(AtlasDomain.parseAtlasIdParam("?pin=demo_spawn:01-a.b", "pin"), {
    present: true,
    id: "demo_spawn:01-a.b",
    malformed: false,
  });

  const maxValid = "a".repeat(120);
  assert.deepEqual(AtlasDomain.parseAtlasIdParam(new URLSearchParams({ pin: maxValid }), "pin"), {
    present: true,
    id: maxValid,
    malformed: false,
  });

  for (const bad of [
    "",
    "a".repeat(121),
    "..",
    "foo..bar",
    "<script>alert(1)</script>",
    "has space",
    " leading",
    "trailing ",
    "a/b",
  ]) {
    const res = AtlasDomain.parseAtlasIdParam(new URLSearchParams({ pin: bad }), "pin");
    assert.deepEqual(res, { present: true, id: null, malformed: true }, `expected malformed for ${JSON.stringify(bad)}`);
  }
});

test("buildAtlasViewUrl and parseAtlasViewParams round-trip view state and handle legacy/unsupported versions", () => {
  const url = AtlasDomain.buildAtlasViewUrl("https://map.example.org/?keep=1&collection=old&pin=stale&atlas=999", {
    dim: "minecraft:the_nether",
    x: 120,
    z: -64,
    zoom: 1.5,
    layers: ["terrain", "grid", "pins"],
    demo: true,
    collections: ["col-a", "col-b", "col-a"],
    routeStops: ["stop-1", "stop-2"],
    routeVisible: false,
    pinId: "demo-spawn-town",
    areaId: "demo-market",
  });
  const parsedUrl = new URL(url);
  assert.equal(parsedUrl.searchParams.get("keep"), "1");
  assert.equal(parsedUrl.searchParams.get("demo"), "1");
  assert.equal(parsedUrl.hash, "#minecraft:the_nether/120/-64/1.5");

  const view = AtlasDomain.parseAtlasViewParams(parsedUrl.search, parsedUrl.hash);
  assert.equal(view.isAtlas, true);
  assert.equal(view.supportedVersion, true);
  assert.equal(view.legacyCollection, null);
  assert.deepEqual(view.collections, ["col-a", "col-b"]);
  assert.equal(view.hasLayers, true);
  assert.deepEqual(view.layers, ["terrain", "grid", "pins"]);
  assert.deepEqual(view.routeStops, ["stop-1", "stop-2"]);
  assert.equal(view.routeVisible, false);
  assert.deepEqual(view.target, {
    pinId: "demo-spawn-town",
    pinMalformed: false,
    areaId: "demo-market",
    areaMalformed: false,
    hadHash: true,
    hashDim: "minecraft:the_nether",
  });

  // String layers and demo: false clears previous demo flag
  const clearedUrl = new URL(
    AtlasDomain.buildAtlasViewUrl("https://map.example.org/?demo=1&routeVisible=0", {
      layers: "terrain,pins",
      demo: false,
      routeStops: ["stop-1"],
      routeVisible: true,
    }),
  );
  assert.equal(clearedUrl.searchParams.has("demo"), false);
  const clearedView = AtlasDomain.parseAtlasViewParams(clearedUrl.search, clearedUrl.hash);
  assert.deepEqual(clearedView.layers, ["terrain", "pins"]);
  assert.equal(clearedView.routeVisible, true);
  assert.equal(clearedView.target, null);

  // Legacy ?collection= without atlas=1
  const legacy = AtlasDomain.parseAtlasViewParams("?collection=hub-tour", "");
  assert.equal(legacy.isAtlas, false);
  assert.equal(legacy.supportedVersion, false);
  assert.equal(legacy.legacyCollection, "hub-tour");
  assert.equal(
    AtlasDomain.parseAtlasViewParams(`?collection=${"x".repeat(121)}`, "").legacyCollection,
    null,
  );

  // Unsupported atlas=999 ignored cleanly
  const unsupported = AtlasDomain.parseAtlasViewParams(
    "?atlas=999&layers=terrain&collection=hub&route=a&route=b&pin=p1",
    "#overworld/0/0/1",
  );
  assert.deepEqual(unsupported, {
    isAtlas: true,
    supportedVersion: false,
    legacyCollection: null,
    collections: [],
    hasLayers: false,
    layers: [],
    routeStops: [],
    routeVisible: true,
    target: null,
  });

  // Malformed pin/area surfaced cleanly
  const malformedTarget = AtlasDomain.parseAtlasViewParams("?atlas=1&pin=<script>&area=a..b", "");
  assert.deepEqual(malformedTarget.target, {
    pinId: null,
    pinMalformed: true,
    areaId: null,
    areaMalformed: true,
    hadHash: false,
    hashDim: null,
  });
});

test("parseAtlasRouteImportLink accepts valid same-origin/relative links and rejects unsafe or invalid links", () => {
  const places = Array.from({ length: 22 }, (_, i) => ({
    id: `stop-${i + 1}`,
    name: `Stop ${i + 1}`,
    dimension: i === 1 ? "minecraft:the_nether" : "minecraft:overworld",
  }));
  const opts = {
    pageOrigin: "https://map.example.org",
    pageProtocol: "https:",
    places,
    formatDimName: (dim) => (dim === "minecraft:the_nether" ? "The Nether" : "Overworld"),
  };

  // Same-origin absolute cross-dimension link
  const absRes = AtlasDomain.parseAtlasRouteImportLink(
    "https://map.example.org/?atlas=1&route=stop-1&route=stop-2#minecraft:overworld/0/0/1",
    opts,
  );
  assert.equal(absRes.ok, true);
  assert.deepEqual(absRes.stops.map((s) => s.id), ["stop-1", "stop-2"]);
  assert.deepEqual(absRes.dimensions, ["Overworld", "The Nether"]);

  // Relative path and query-only links
  const relRes = AtlasDomain.parseAtlasRouteImportLink("/?atlas=1&route=stop-1&route=stop-3", opts);
  assert.equal(relRes.ok, true);
  assert.deepEqual(relRes.dimensions, ["Overworld"]);

  const queryRes = AtlasDomain.parseAtlasRouteImportLink("?atlas=1&route=stop-1&route=stop-2", opts);
  assert.equal(queryRes.ok, true);
  assert.equal(queryRes.stops.length, 2);

  // Reject empty & overly long
  assert.equal(AtlasDomain.parseAtlasRouteImportLink("   ", opts).ok, false);
  assert.equal(AtlasDomain.parseAtlasRouteImportLink(`https://map.example.org/?atlas=1&x=${"a".repeat(4100)}`, opts).ok, false);

  // Cross-origin & protocol-relative rejections
  const crossOrigin = AtlasDomain.parseAtlasRouteImportLink(
    "https://evil.example/?atlas=1&route=stop-1&route=stop-2",
    opts,
  );
  assert.equal(crossOrigin.ok, false);
  assert.match(crossOrigin.error, /another server/i);

  const protoRel = AtlasDomain.parseAtlasRouteImportLink(
    "//evil.example/?atlas=1&route=stop-1&route=stop-2",
    opts,
  );
  assert.equal(protoRel.ok, false);
  assert.match(protoRel.error, /another server/i);

  // Non-http(s) schemes
  assert.equal(AtlasDomain.parseAtlasRouteImportLink("javascript:alert(1)", opts).ok, false);
  assert.equal(AtlasDomain.parseAtlasRouteImportLink("file:///etc/passwd", opts).ok, false);

  // Embedded credentials and secret query parameters
  for (const bad of [
    "https://user:pass@map.example.org/?atlas=1&route=stop-1&route=stop-2",
    "https://map.example.org/?atlas=1&route=stop-1&route=stop-2&token=abc",
    "https://map.example.org/?atlas=1&route=stop-1&route=stop-2&adminToken=abc",
    "https://map.example.org/?atlas=1&route=stop-1&route=stop-2&secret=xyz",
    "/?atlas=1&route=stop-1&route=stop-2&TOKEN=abc",
  ]) {
    const res = AtlasDomain.parseAtlasRouteImportLink(bad, opts);
    assert.equal(res.ok, false, `expected rejection for ${bad}`);
    assert.match(res.error, /credentials/i);
  }

  // ?event= hunt/event link rejection
  const eventLink = AtlasDomain.parseAtlasRouteImportLink(
    "/?atlas=1&event=evt-1&route=stop-1&route=stop-2",
    opts,
  );
  assert.equal(eventLink.ok, false);
  assert.match(eventLink.error, /event/i);

  // Unsupported atlas version
  assert.equal(AtlasDomain.parseAtlasRouteImportLink("/?atlas=2&route=stop-1&route=stop-2", opts).ok, false);

  // Stop count bounds (<2 and >20)
  assert.equal(AtlasDomain.parseAtlasRouteImportLink("/?atlas=1", opts).ok, false);
  assert.equal(AtlasDomain.parseAtlasRouteImportLink("/?atlas=1&route=stop-1", opts).ok, false);
  const twentyStops = places.slice(0, 20).map((p) => `route=${p.id}`).join("&");
  assert.equal(AtlasDomain.parseAtlasRouteImportLink(`/?atlas=1&${twentyStops}`, opts).ok, true);
  const twentyOneStops = places.slice(0, 21).map((p) => `route=${p.id}`).join("&");
  assert.equal(AtlasDomain.parseAtlasRouteImportLink(`/?atlas=1&${twentyOneStops}`, opts).ok, false);

  // Atomic missing-stop rejection
  const missing = AtlasDomain.parseAtlasRouteImportLink(
    "/?atlas=1&route=stop-1&route=missing-id&route=stop-2",
    opts,
  );
  assert.equal(missing.ok, false);
  assert.match(missing.error, /1 of 3 stop is missing/i);
  assert.match(missing.error, /stop 2/i);
});

test("route library sanitizers and unique name generators enforce limits", () => {
  assert.equal(AtlasDomain.cleanRouteName("  Spawn   to\tHub  "), "Spawn to Hub");
  assert.equal(AtlasDomain.cleanRouteName("x".repeat(80)).length, AtlasDomain.ROUTE_NAME_MAX);

  const manyIds = Array.from({ length: 25 }, (_, i) => `p${i}`);
  assert.equal(AtlasDomain.sanitizeRouteIds(manyIds).length, AtlasDomain.ROUTE_STOP_LIMIT);
  assert.deepEqual(AtlasDomain.sanitizeRouteIds(["ok", 123, null, "x".repeat(121), "ok2"]), ["ok", "ok2"]);
  assert.deepEqual(AtlasDomain.sanitizeRouteIds("not-an-array"), []);

  const libInput = {
    activeId: "r-2",
    routes: [
      { id: "r-1", name: "  Alpha  ", ids: manyIds, updatedAt: 1000.9 },
      { id: "r-1", name: "Duplicate", ids: ["x"], updatedAt: 2000 },
      { id: "   ", name: "Blank ID", ids: ["x"] },
      null,
      ...Array.from({ length: 30 }, (_, i) => ({
        id: `r-${i + 2}`,
        name: "",
        ids: [`id-${i}`],
        updatedAt: -1,
      })),
    ],
  };
  const sanitized = AtlasDomain.sanitizeRouteLibrary(libInput, { now: 99999 });
  assert.equal(sanitized.routes.length, AtlasDomain.ROUTE_LIBRARY_LIMIT);
  assert.equal(sanitized.activeId, "r-2");
  assert.equal(sanitized.routes[0].name, "Alpha");
  assert.equal(sanitized.routes[0].ids.length, AtlasDomain.ROUTE_STOP_LIMIT);
  assert.equal(sanitized.routes[0].updatedAt, 1000);
  assert.equal(sanitized.routes[1].name, "Route 2");
  assert.equal(sanitized.routes[1].updatedAt, 99999);

  // activeId dropped if not in kept routes
  assert.equal(
    AtlasDomain.sanitizeRouteLibrary({ activeId: "r-999", routes: sanitized.routes }, { now: 1 }).activeId,
    null,
  );

  // makeUniqueRouteName
  const existing = [{ name: "Route 1" }, { name: "route 2" }, { name: "Market Run" }];
  assert.equal(AtlasDomain.makeUniqueRouteName(existing), "Route 3");
  assert.equal(AtlasDomain.makeUniqueRouteName(existing, "Harbor Run"), "Harbor Run");
  assert.equal(AtlasDomain.makeUniqueRouteName(existing, "market run"), "market run 1");

  // makeUniqueCopyName
  assert.equal(AtlasDomain.makeUniqueCopyName(existing, "Market Run"), "Market Run copy");
  assert.equal(
    AtlasDomain.makeUniqueCopyName([...existing, { name: "Market Run copy" }], "Market Run"),
    "Market Run copy 2",
  );
  assert.equal(
    AtlasDomain.makeUniqueCopyName([{ name: "Hub copy" }], "Hub copy"),
    "Hub copy 2",
  );
  const longName = "L".repeat(80);
  assert.ok(AtlasDomain.makeUniqueCopyName([{ name: `${"L".repeat(59)} copy` }], longName).length <= AtlasDomain.ROUTE_NAME_MAX);
});

test("portal crossing ranking picks shortest true walking distance with deterministic tie-breaking", () => {
  assert.equal(AtlasDomain.isOpenOverworldNetherDimensions("minecraft:overworld", "minecraft:the_nether"), true);
  assert.equal(AtlasDomain.isOpenOverworldNetherDimensions("minecraft:the_nether", "minecraft:overworld"), true);
  assert.equal(AtlasDomain.isOpenOverworldNetherDimensions("minecraft:overworld", "minecraft:overworld"), false);
  assert.equal(AtlasDomain.isOpenOverworldNetherDimensions("minecraft:overworld", "minecraft:the_end"), false);
  assert.equal(AtlasDomain.isOpenOverworldNetherDimensions("minecraft:the_nether", "minecraft:the_end"), false);
  assert.equal(AtlasDomain.isOpenOverworldNetherDimensions("mod:a", "minecraft:the_nether"), false);

  assert.deepEqual(AtlasDomain.crossingStopsToInsert("a", "b", "e1", "e2"), ["e1", "e2"]);
  assert.deepEqual(AtlasDomain.crossingStopsToInsert("e1", "b", "e1", "e2"), ["e2"]);
  assert.deepEqual(AtlasDomain.crossingStopsToInsert("a", "e2", "e1", "e2"), ["e1"]);
  assert.deepEqual(AtlasDomain.crossingStopsToInsert("e1", "e2", "e1", "e2"), []);

  // From Overworld (0, 0) to Nether (100, 0).
  // Exact 1:8 pair at OW (800, 0) <-> Nether (100, 0) => combined dist = 800 + 0 = 800.
  // Offset pair at OW (100, 0) <-> Nether (150, 0) => combined dist = 100 + 50 = 150 (wins!).
  const from = { id: "start", dimension: "minecraft:overworld", x: 0, z: 0 };
  const to = { id: "dest", dimension: "minecraft:the_nether", x: 100, z: 0 };
  const ranked = AtlasDomain.rankPortalCrossingPairs(from, to, [
    {
      pair: { id: "pair-ratio" },
      ow: { id: "ow-ratio", name: "Ratio Gate", x: 800, z: 0 },
      nether: { id: "ne-ratio", name: "Ratio Exit", x: 100, z: 0 },
    },
    {
      pair: { id: "pair-offset" },
      ow: { id: "ow-offset", name: "Offset Gate", x: 100, z: 0 },
      nether: { id: "ne-offset", name: "Offset Exit", x: 150, z: 0 },
    },
    // Duplicate pairId ignored
    {
      pair: { id: "pair-offset" },
      ow: { id: "ow-dup", name: "Dup Gate", x: 0, z: 0 },
      nether: { id: "ne-dup", name: "Dup Exit", x: 0, z: 0 },
    },
  ]);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].pairId, "pair-offset");
  assert.equal(ranked[0].leg1Dist, 100);
  assert.equal(ranked[0].leg2Dist, 50);
  assert.equal(ranked[0].combinedDist, 150);
  assert.deepEqual(ranked[0].stopsToInsert, ["ow-offset", "ne-offset"]);
  assert.equal(ranked[1].pairId, "pair-ratio");
  assert.equal(ranked[1].combinedDist, 800);

  // Deterministic tie-breaking by entrance name then pairId
  const tied = AtlasDomain.rankPortalCrossingPairs(
    { id: "n1", dimension: "minecraft:the_nether", x: 0, z: 0 },
    { id: "o1", dimension: "minecraft:overworld", x: 0, z: 0 },
    [
      { pair: { id: "p-z" }, ow: { id: "ow-z", x: 10, z: 0 }, nether: { id: "ne-z", name: "Beta", x: 10, z: 0 } },
      { pair: { id: "p-b" }, ow: { id: "ow-b", x: 10, z: 0 }, nether: { id: "ne-b", name: "Alpha", x: 10, z: 0 } },
      { pair: { id: "p-a" }, ow: { id: "ow-a", x: 10, z: 0 }, nether: { id: "ne-a", name: "Alpha", x: 10, z: 0 } },
    ],
  );
  assert.deepEqual(tied.map((item) => item.pairId), ["p-a", "p-b", "p-z"]);
});

test("event status transitions and destination computation/formatting handle area, route, missing stops, and hunts", () => {
  const base = 1_000_000;
  assert.equal(AtlasDomain.computeEventStatus(null, base), "draft");
  assert.equal(AtlasDomain.computeEventStatus({ publishedAt: 0, startsAt: base - 10 }, base), "draft");
  assert.equal(AtlasDomain.computeEventStatus({ publishedAt: base - 100, cancelledAt: base - 50, startsAt: base - 10 }, base), "cancelled");
  assert.equal(AtlasDomain.computeEventStatus({ publishedAt: base - 100, startsAt: base + 10 }, base), "scheduled");
  assert.equal(AtlasDomain.computeEventStatus({ publishedAt: base - 100, startsAt: base - 10, endsAt: 0 }, base), "live");
  assert.equal(AtlasDomain.computeEventStatus({ publishedAt: base - 100, startsAt: base - 10, endsAt: base + 10 }, base), "live");
  assert.equal(AtlasDomain.computeEventStatus({ publishedAt: base - 100, startsAt: base - 100, endsAt: base }, base), "ended");

  const pins = new Map([
    ["area-1", { id: "area-1", name: "Spawn Plaza", dimension: "minecraft:overworld", x: 10.4, y: 64, z: -20.6, radius: 48 }],
    ["pin-1", { id: "pin-1", name: "Start", dimension: "minecraft:overworld", x: 0, z: 0, radius: 0 }],
  ]);
  const formatDimName = (d) => (d === "minecraft:the_nether" ? "The Nether" : "Overworld");

  // Area event
  const areaDest = AtlasDomain.computeEventDestination({ targetType: "area", areaPinId: "area-1" }, pins);
  assert.equal(areaDest.type, "area");
  assert.equal(areaDest.available, true);
  assert.equal(
    AtlasDomain.describeEventDestination(areaDest, { style: "public", formatDimName }),
    "Spawn Plaza · Overworld · X 10, Z -21",
  );
  assert.match(
    AtlasDomain.describeEventDestination(areaDest, { formatDimName }),
    /Area Spawn Plaza · Overworld · X 10.4, Z -20.6 · radius 48/,
  );

  // Missing area fallback (pin has no radius)
  const missingArea = AtlasDomain.computeEventDestination({ targetType: "area", areaPinId: "pin-1" }, pins);
  assert.equal(missingArea.available, false);
  assert.equal(AtlasDomain.describeEventDestination(missingArea, { style: "public" }), "Area unavailable.");
  assert.match(AtlasDomain.describeEventDestination(missingArea), /pin pin-1/);

  // Route event with missing stop
  const routeDest = AtlasDomain.computeEventDestination(
    { targetType: "route", routePinIds: ["pin-1", "gone-2"] },
    pins,
  );
  assert.equal(routeDest.type, "route");
  assert.equal(routeDest.available, true);
  assert.equal(routeDest.stopCount, 2);
  assert.equal(routeDest.missingStops, 1);
  assert.equal(AtlasDomain.describeEventDestination(routeDest, { style: "public" }), "2 stops · 1 missing stop");
  assert.match(AtlasDomain.describeEventDestination(routeDest), /starts at Start/);

  // Hunt hiding
  const huntDest = AtlasDomain.computeEventDestination(
    { targetType: "route", huntMode: true, stageCount: 3, sequentialClues: true, firstClue: "Look under the arch" },
    pins,
  );
  assert.equal(huntDest.type, "hunt");
  assert.equal(huntDest.available, true);
  assert.equal(huntDest.stageCount, 3);
  assert.equal(
    AtlasDomain.describeEventDestination(huntDest, { style: "public" }),
    "Scavenger Hunt · 3 stages · Progressive clues",
  );
  assert.equal(
    AtlasDomain.describeEventDestination({ ...huntDest, sequentialClues: false }, { style: "public" }),
    "Scavenger Hunt · 3 stages · Open clues",
  );
  assert.equal(
    AtlasDomain.describeEventDestination(huntDest),
    "Scavenger hunt · 3 stages · sequential clues",
  );

  // Plain object pinMap + fallbackToStoredWhenEmpty
  const stored = { type: "area", available: true, name: "Cached Plaza", dimension: "minecraft:overworld", x: 5, z: 6, radius: 12 };
  assert.deepEqual(
    AtlasDomain.computeEventDestination(
      { targetType: "area", areaPinId: "missing", destination: stored },
      {},
      { fallbackToStoredWhenEmpty: true },
    ),
    stored,
  );
});

test("unified search ranks accurately, groups results, and enforces privacy/visibility rules", () => {
  assert.equal(AtlasDomain.normalizeAtlasQuery("  Café_Hub-01:Nether/East  "), "cafe hub 01 nether east");

  assert.equal(AtlasDomain.scoreAtlasSearchText("spawn", "Spawn"), 100);
  assert.equal(AtlasDomain.scoreAtlasSearchText("spawn", "Spawn Plaza"), 80);
  assert.equal(AtlasDomain.scoreAtlasSearchText("plaza", "Spawn Plaza"), 60);
  assert.equal(AtlasDomain.scoreAtlasSearchText("awn", "Spawn Plaza"), 40);
  assert.equal(AtlasDomain.scoreAtlasSearchText("nether", "Bastion", "The Nether"), 25);
  assert.equal(AtlasDomain.scoreAtlasSearchText("spawn nether", "Spawn", "Nether"), 10);
  assert.equal(AtlasDomain.scoreAtlasSearchText("missing", "Spawn Plaza", "Overworld"), 0);

  const now = 2_000_000;
  const pins = [
    { id: "p-exact", name: "Hub", category: "base", dimension: "minecraft:overworld", radius: 0 },
    { id: "p-prefix", name: "Hub Tower", category: "base", dimension: "minecraft:overworld", radius: 0 },
    { id: "p-sub", name: "Subhub", category: "farm", dimension: "minecraft:overworld", radius: 20 },
    { id: "p-secret-nether", name: "Hidden Vault", category: "base", dimension: "minecraft:the_nether", radius: 0 },
  ];
  const collections = [
    { id: "c-1", name: "Hub Tour", pinIds: ["p-exact", "p-prefix", "missing"] },
  ];
  const events = [
    {
      id: "e-cancelled",
      title: "Hub Festival",
      description: "Cancelled gathering",
      publishedAt: now - 1000,
      cancelledAt: now - 100,
      startsAt: now + 5000,
      targetType: "area",
      areaPinId: "p-sub",
    },
    {
      id: "e-draft",
      title: "Hub Secret Draft",
      description: "Never visible",
      publishedAt: 0,
      startsAt: now + 5000,
      targetType: "area",
      areaPinId: "p-sub",
    },
    {
      id: "e-hunt-seq",
      title: "Lantern Hunt",
      description: "Follow the clues",
      publishedAt: now - 1000,
      startsAt: now - 100,
      targetType: "route",
      routePinIds: ["p-secret-nether"],
      huntMode: true,
      sequentialClues: true,
      stageCount: 2,
      firstClue: "Find the copper lantern",
      clues: ["Find the copper lantern", "Secret obsidian vault"],
    },
    {
      id: "e-hunt-open",
      title: "Open Relic Hunt",
      publishedAt: now - 1000,
      startsAt: now - 100,
      targetType: "route",
      routePinIds: ["p-secret-nether"],
      huntMode: true,
      sequentialClues: false,
      stageCount: 2,
      firstClue: "First open clue",
      clues: ["First open clue", "Emerald courtyard"],
    },
  ];

  const baseOpts = {
    pins,
    collections,
    events,
    communityEnabled: true,
    now,
    getCategoryLabel: (c) => c,
    getDimLabel: (d) => (d === "minecraft:the_nether" ? "The Nether" : "Overworld"),
  };

  // Empty query returns empty groups
  assert.deepEqual(AtlasDomain.rankUnifiedAtlasResults({ ...baseOpts, query: "   " }), {
    places: [],
    collections: [],
    events: [],
  });

  // Ranking order & grouping + cancelled included + draft excluded
  const hubRes = AtlasDomain.rankUnifiedAtlasResults({ ...baseOpts, query: "hub" });
  assert.deepEqual(hubRes.places.map((p) => p.id), ["p-exact", "p-prefix", "p-sub"]);
  assert.deepEqual(hubRes.collections.map((c) => c.id), ["c-1"]);
  assert.equal(hubRes.collections[0].memberCount, 2);
  assert.deepEqual(hubRes.events.map((e) => e.id), ["e-cancelled"]);
  assert.equal(hubRes.events[0].status, "cancelled");
  assert.equal(hubRes.events[0].statusLabel, "Cancelled");

  // Future sequential hunt clue excluded, first clue searchable
  assert.deepEqual(
    AtlasDomain.rankUnifiedAtlasResults({ ...baseOpts, query: "obsidian" }).events,
    [],
  );
  assert.deepEqual(
    AtlasDomain.rankUnifiedAtlasResults({ ...baseOpts, query: "copper lantern" }).events.map((e) => e.id),
    ["e-hunt-seq"],
  );
  // Open hunt exposes later clues
  assert.deepEqual(
    AtlasDomain.rankUnifiedAtlasResults({ ...baseOpts, query: "emerald courtyard" }).events.map((e) => e.id),
    ["e-hunt-open"],
  );

  // Hidden hunt dimensions excluded from event search
  const netherRes = AtlasDomain.rankUnifiedAtlasResults({ ...baseOpts, query: "nether" });
  assert.deepEqual(netherRes.places.map((p) => p.id), ["p-secret-nether"]);
  assert.deepEqual(netherRes.events, []);

  // Events omitted when communityEnabled: false
  const disabledRes = AtlasDomain.rankUnifiedAtlasResults({
    ...baseOpts,
    communityEnabled: false,
    query: "hub",
  });
  assert.deepEqual(disabledRes.events, []);
  assert.equal(disabledRes.places.length, 3);
  assert.equal(disabledRes.collections.length, 1);
});

test("multi-route pack serialization, share URL encoding, parsing, and non-destructive merge", () => {
  assert.equal(AtlasDomain.ROUTE_PACK_VERSION, 1);
  assert.equal(AtlasDomain.ROUTE_PACK_MAX_BYTES, 32768);
  assert.equal(AtlasDomain.ROUTE_PACK_MAX_URL_LENGTH, 2048);
  assert.equal(AtlasDomain.ATLAS_QUERY_KEYS.includes("routePack"), true);

  const routes = [
    { id: "r1", name: "  Hub   Run  ", ids: ["p1", "p2", 123, "p3"], updatedAt: 100 },
    { id: "r2", name: "Café Trail", ids: ["p2", "missing-1"], updatedAt: 200 },
    { id: "r3", name: "Empty Route", ids: [], updatedAt: 300 },
  ];

  // Filter by selectedIds (Set & Array) and omit empty-stop routes
  const selRes = AtlasDomain.serializeRoutePack(routes, { selectedIds: new Set(["r1", "r3"]) });
  assert.equal(selRes.ok, true);
  assert.equal(selRes.pack.version, 1);
  assert.deepEqual(selRes.pack.routes, [{ name: "Hub Run", ids: ["p1", "p2", "p3"] }]);

  const allRes = AtlasDomain.serializeRoutePack(routes);
  assert.equal(allRes.ok, true);
  assert.equal(allRes.pack.routes.length, 2);
  assert.equal(allRes.pack.routes[1].name, "Café Trail");

  assert.equal(AtlasDomain.serializeRoutePack([{ id: "e", name: "Empty", ids: [] }]).ok, false);

  // Share URL strips ATLAS_QUERY_KEYS and round-trips UTF-8
  const linkRes = AtlasDomain.encodeRoutePackShareUrl(
    "https://map.example.org/?keep=1&route=old&pin=p1&atlas=1#overworld/0/0/1",
    routes,
    { demoMode: true },
  );
  assert.equal(linkRes.ok, true);
  assert.equal(linkRes.count, 2);
  const encodedUrl = new URL(linkRes.url);
  assert.equal(encodedUrl.searchParams.get("atlas"), "1");
  assert.equal(encodedUrl.searchParams.get("demo"), "1");
  assert.equal(encodedUrl.searchParams.get("keep"), "1");
  assert.equal(encodedUrl.searchParams.has("route"), false);
  assert.equal(encodedUrl.searchParams.has("pin"), false);
  assert.equal(encodedUrl.searchParams.has("routePack"), true);

  // buildAtlasViewUrl strips routePack on plain links
  const plainAtlas = new URL(AtlasDomain.buildAtlasViewUrl(linkRes.url, { dim: "minecraft:overworld", x: 0, z: 0, zoom: 1 }));
  assert.equal(plainAtlas.searchParams.has("routePack"), false);

  // Parse from URL with collision & missing stop annotation
  const existing = [{ id: "ex-1", name: "hub run", ids: ["p1"], updatedAt: 50 }];
  const parsedFromUrl = AtlasDomain.parseRoutePackInput(linkRes.url, {
    existingRoutes: existing,
    pinIds: new Set(["p1", "p2", "p3"]),
  });
  assert.equal(parsedFromUrl.ok, true);
  assert.equal(parsedFromUrl.collisionCount, 1);
  assert.equal(parsedFromUrl.totalMissingStops, 1);
  assert.equal(parsedFromUrl.routes[0].nameCollision, true);
  assert.equal(parsedFromUrl.routes[0].missingStopCount, 0);
  assert.equal(parsedFromUrl.routes[1].name, "Café Trail");
  assert.equal(parsedFromUrl.routes[1].missingStopCount, 1);

  // Parse from query string only and raw JSON
  const parsedFromQuery = AtlasDomain.parseRoutePackInput(encodedUrl.search);
  assert.equal(parsedFromQuery.ok, true);
  assert.equal(parsedFromQuery.routes.length, 2);

  const parsedFromJson = AtlasDomain.parseRoutePackInput(allRes.json, { existingRoutes: existing, pinIds: ["p1", "p2"] });
  assert.equal(parsedFromJson.ok, true);
  assert.equal(parsedFromJson.routes[0].missingStopCount, 1);

  // Fallback name for blank route name
  const fallbackParsed = AtlasDomain.parseRoutePackInput(JSON.stringify({ version: 1, routes: [{ name: "  ", ids: ["p1"] }] }));
  assert.equal(fallbackParsed.ok, true);
  assert.equal(fallbackParsed.routes[0].name, "Route 1");

  // Rejections: empty, oversize, malformed base64url/JSON, wrong version, missing routes, >20 stops
  assert.equal(AtlasDomain.parseRoutePackInput("   ").ok, false);
  assert.equal(AtlasDomain.parseRoutePackInput("{" + "a".repeat(AtlasDomain.ROUTE_PACK_MAX_BYTES) + "}").ok, false);
  assert.equal(AtlasDomain.parseRoutePackInput("?atlas=1&routePack=!!!not-base64!!!").ok, false);
  assert.equal(AtlasDomain.parseRoutePackInput("{bad json").ok, false);
  assert.equal(AtlasDomain.parseRoutePackInput(JSON.stringify({ version: 2, routes: [{ name: "A", ids: ["p1"] }] })).ok, false);
  assert.equal(AtlasDomain.parseRoutePackInput(JSON.stringify({ version: 1, routes: "nope" })).ok, false);
  assert.equal(AtlasDomain.parseRoutePackInput(JSON.stringify({ version: 1, routes: [] })).ok, false);
  assert.equal(AtlasDomain.parseRoutePackInput(JSON.stringify({ version: 1, routes: [{ name: "No stops", ids: [] }] })).ok, false);
  const tooManyStops = Array.from({ length: AtlasDomain.ROUTE_STOP_LIMIT + 1 }, (_, i) => `s${i}`);
  const overStopRes = AtlasDomain.parseRoutePackInput(JSON.stringify({ version: 1, routes: [{ name: "Huge", ids: tooManyStops }] }));
  assert.equal(overStopRes.ok, false);
  assert.match(overStopRes.error, /21 stops/i);

  // Oversize share URL rejected cleanly
  const bigRoutes = Array.from({ length: 12 }, (_, i) => ({
    id: `b-${i}`,
    name: `Long Route Name Number ${i}`,
    ids: Array.from({ length: 18 }, (_, j) => `waypoint-identifier-${i}-${j}`),
  }));
  const tooBigUrl = AtlasDomain.encodeRoutePackShareUrl("https://map.example.org/", bigRoutes);
  assert.equal(tooBigUrl.ok, false);
  assert.match(tooBigUrl.error, /Export JSON/i);

  // Non-destructive merge: keep-both
  const origSnapshot = JSON.stringify(existing);
  let seq = 0;
  const keepBoth = AtlasDomain.applyRoutePackImport(existing, parsedFromUrl.routes, {
    conflictMode: "keep-both",
    now: 9000,
    makeId: () => `new-${++seq}`,
  });
  assert.equal(JSON.stringify(existing), origSnapshot);
  assert.equal(keepBoth.importedCount, 2);
  assert.equal(keepBoth.skippedDuplicates, 0);
  assert.equal(keepBoth.skippedCapacity, 0);
  assert.equal(keepBoth.routes.length, 3);
  assert.equal(keepBoth.routes[0].name, "hub run");
  assert.equal(keepBoth.routes[1].name, "Hub Run 1");
  assert.equal(keepBoth.routes[1].id, "new-1");
  assert.equal(keepBoth.routes[2].name, "Café Trail");

  // skip-duplicates
  const skipped = AtlasDomain.applyRoutePackImport(existing, parsedFromUrl.routes, {
    conflictMode: "skip-duplicates",
    now: 9000,
    makeId: () => `sk-${++seq}`,
  });
  assert.equal(skipped.importedCount, 1);
  assert.equal(skipped.skippedDuplicates, 1);
  assert.equal(skipped.routes.length, 2);
  assert.equal(skipped.routes[1].name, "Café Trail");

  // Capacity cap at ROUTE_LIBRARY_LIMIT (24)
  const full23 = Array.from({ length: 23 }, (_, i) => ({ id: `f-${i}`, name: `Existing ${i}`, ids: ["p1"], updatedAt: 1 }));
  const capped = AtlasDomain.applyRoutePackImport(full23, parsedFromUrl.routes, {
    conflictMode: "keep-both",
    now: 9000,
    makeId: () => `cap-${++seq}`,
  });
  assert.equal(capped.routes.length, AtlasDomain.ROUTE_LIBRARY_LIMIT);
  assert.equal(capped.importedCount, 1);
  assert.equal(capped.skippedCapacity, 1);
});

test("rankPortalHubPaths finds optimal multi-hop Nether hub routes with offset pairs and cycle safety", () => {
  // 4-portal network forming a cycle:
  // - pA (standard 1:8): OW (0, 0) <-> Nether (0, 0)
  // - pB (standard 1:8): OW (800, 0) <-> Nether (100, 0)
  // - pC (offset non-1:8): OW (400, 300) <-> Nether (40, 20)
  // - pD (cycle decoy): OW (410, 300) <-> Nether (45, 20)
  const validPairs = [
    {
      pair: { id: "pA" },
      ow: { id: "ow-A", name: "OW Hub A", dimension: "minecraft:overworld", x: 0, z: 0 },
      nether: { id: "ne-A", name: "Nether Hub A", dimension: "minecraft:the_nether", x: 0, z: 0 },
    },
    {
      pair: { id: "pB" },
      ow: { id: "ow-B", name: "OW Hub B", dimension: "minecraft:overworld", x: 800, z: 0 },
      nether: { id: "ne-B", name: "Nether Hub B", dimension: "minecraft:the_nether", x: 100, z: 0 },
    },
    {
      pair: { id: "pC" },
      ow: { id: "ow-C", name: "Offset OW C", dimension: "minecraft:overworld", x: 400, z: 300 },
      nether: { id: "ne-C", name: "Offset Nether C", dimension: "minecraft:the_nether", x: 40, z: 20 },
    },
    {
      pair: { id: "pD" },
      ow: { id: "ow-D", name: "Cycle OW D", dimension: "minecraft:overworld", x: 410, z: 300 },
      nether: { id: "ne-D", name: "Cycle Nether D", dimension: "minecraft:the_nether", x: 45, z: 20 },
    },
  ];

  // Overworld -> Overworld across 800 blocks via Nether highway (100 blocks!)
  const startOW = { id: "start-ow", name: "West Base", dimension: "minecraft:overworld", x: 0, z: 0 };
  const endOW = { id: "end-ow", name: "East Base", dimension: "minecraft:overworld", x: 800, z: 0 };
  const owHubPaths = AtlasDomain.rankPortalHubPaths(startOW, endOW, validPairs, {
    maxHops: 3,
    maxResults: 6,
    requireShorterThanDirect: true,
  });
  assert.ok(owHubPaths.length >= 1);
  assert.equal(owHubPaths[0].pathId, "pA->pB");
  assert.equal(owHubPaths[0].hops, 2);
  assert.equal(owHubPaths[0].combinedDist, 100);
  assert.deepEqual(owHubPaths[0].dimSwitches, ["Overworld → The Nether", "The Nether → Overworld"]);
  assert.equal(owHubPaths[0].walkingLegs.length, 3);
  assert.deepEqual(owHubPaths[0].stopsToInsert, ["ow-A", "ne-A", "ne-B", "ow-B"]);

  // Starting directly on entrance pin & ending directly on exit pin skips duplicate adjacent IDs
  const directPinPaths = AtlasDomain.rankPortalHubPaths(
    { id: "ow-A", dimension: "minecraft:overworld", x: 0, z: 0 },
    { id: "ow-B", dimension: "minecraft:overworld", x: 800, z: 0 },
    validPairs,
    { maxHops: 2, maxResults: 3, requireShorterThanDirect: true },
  );
  assert.equal(directPinPaths[0].pathId, "pA->pB");
  assert.deepEqual(directPinPaths[0].stopsToInsert, ["ne-A", "ne-B"]);

  // No pair is ever reused (cycle safety)
  for (const path of owHubPaths) {
    const ids = path.pairs.map((p) => p.pairId);
    assert.equal(new Set(ids).size, ids.length);
  }

  // requireShorterThanDirect skips hub paths when direct walk is already shorter
  const nearbyEnd = { id: "near", dimension: "minecraft:overworld", x: 50, z: 0 };
  assert.deepEqual(
    AtlasDomain.rankPortalHubPaths(startOW, nearbyEnd, validPairs, { maxHops: 3, requireShorterThanDirect: true }),
    [],
  );

  // Without requireShorterThanDirect, returns valid hub paths
  assert.ok(
    AtlasDomain.rankPortalHubPaths(startOW, nearbyEnd, validPairs, { maxHops: 3, requireShorterThanDirect: false }).length > 0,
  );

  // Overworld -> Nether finds 1-hop offset pair when shorter
  const startNearC = { id: "s-c", dimension: "minecraft:overworld", x: 400, z: 295 };
  const endNearC = { id: "e-c", dimension: "minecraft:the_nether", x: 40, z: 22 };
  const owToNether = AtlasDomain.rankPortalHubPaths(startNearC, endNearC, validPairs, { maxHops: 3, maxResults: 4 });
  assert.equal(owToNether[0].pathId, "pC");
  assert.equal(owToNether[0].hops, 1);
  assert.equal(owToNether[0].combinedDist, 7);
  assert.deepEqual(owToNether[0].dimSwitches, ["Overworld → The Nether"]);
  assert.deepEqual(owToNether[0].stopsToInsert, ["ow-C", "ne-C"]);

  // End and custom dimensions return []
  assert.deepEqual(
    AtlasDomain.rankPortalHubPaths(
      { id: "e1", dimension: "minecraft:the_end", x: 0, z: 0 },
      { id: "o1", dimension: "minecraft:overworld", x: 0, z: 0 },
      validPairs,
    ),
    [],
  );
  assert.deepEqual(
    AtlasDomain.rankPortalHubPaths(
      { id: "c1", dimension: "mod:sky", x: 0, z: 0 },
      { id: "c2", dimension: "mod:sky", x: 1000, z: 0 },
      validPairs,
    ),
    [],
  );
  assert.deepEqual(
    AtlasDomain.rankPortalHubPaths(null, endOW, validPairs),
    [],
  );

  // Results sorted ascending by combinedDist, then hops, then pathId
  for (let i = 1; i < owHubPaths.length; i++) {
    const prev = owHubPaths[i - 1];
    const curr = owHubPaths[i];
    assert.ok(
      prev.combinedDist < curr.combinedDist - 1e-12
      || (Math.abs(prev.combinedDist - curr.combinedDist) <= 1e-12 && prev.hops < curr.hops)
      || (Math.abs(prev.combinedDist - curr.combinedDist) <= 1e-12 && prev.hops === curr.hops && prev.pathId.localeCompare(curr.pathId) <= 0),
    );
  }
});

test("a three-route pack keeps both endpoints and two portal hops after a name collision", () => {
  // The eastern portal links to Nether X=140 despite the usual 8:1 ratio.
  const pairs = [
    {
      pair: { id: "pWest" },
      ow: { id: "ow-west", dimension: "minecraft:overworld", x: 0, z: 0 },
      nether: { id: "ne-west", dimension: "minecraft:the_nether", x: 0, z: 0 },
    },
    {
      pair: { id: "pOffset" },
      ow: { id: "ow-east", dimension: "minecraft:overworld", x: 800, z: 0 },
      nether: { id: "ne-offset", dimension: "minecraft:the_nether", x: 140, z: 0 },
    },
  ];
  const [path] = AtlasDomain.rankPortalHubPaths(
    { id: "west-base", dimension: "minecraft:overworld", x: 0, z: 0 },
    { id: "east-base", dimension: "minecraft:overworld", x: 800, z: 0 },
    pairs,
    { maxHops: 3, maxResults: 4, requireShorterThanDirect: true },
  );
  assert.ok(path);
  assert.equal(path.pathId, "pWest->pOffset");
  assert.equal(path.combinedDist, 140);
  assert.deepEqual(path.dimSwitches, ["Overworld → The Nether", "The Nether → Overworld"]);
  assert.deepEqual(path.stopsToInsert, ["ow-west", "ne-west", "ne-offset", "ow-east"]);

  const existing = [{ id: "saved-nether", name: "Nether Shortcut", ids: ["spawn-plaza", "old-portal"], updatedAt: 1234 }];
  const snapshot = structuredClone(existing);
  const routes = [
    { id: "ranked-return", name: "Nether Shortcut", ids: ["west-base", ...path.stopsToInsert, "east-base"], updatedAt: 100 },
    { id: "market", name: "Market Loop", ids: ["market-gate", "village-well"], updatedAt: 200 },
    { id: "cave", name: "Cave Survey", ids: ["cave-mouth", "amethyst-hall", "deep-mine"], updatedAt: 300 },
  ];
  const exported = AtlasDomain.serializeRoutePack(routes);
  assert.equal(exported.ok, true);
  assert.equal(exported.pack.routes.length, 3);
  const parsed = AtlasDomain.parseRoutePackInput(exported.json, {
    existingRoutes: existing,
    pinIds: new Set(routes.flatMap((route) => route.ids)),
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.collisionCount, 1);
  assert.equal(parsed.totalMissingStops, 0);

  let seq = 0;
  const applied = AtlasDomain.applyRoutePackImport(existing, parsed.routes, {
    conflictMode: "keep-both",
    now: 9000,
    makeId: () => `import-${++seq}`,
  });
  assert.deepEqual(existing, snapshot);
  assert.equal(applied.importedCount, 3);
  assert.equal(applied.routes.length, 4);
  assert.deepEqual(applied.routes[0], snapshot[0]);
  assert.deepEqual(applied.routes[1], {
    id: "import-1",
    name: "Nether Shortcut 1",
    ids: ["west-base", "ow-west", "ne-west", "ne-offset", "ow-east", "east-base"],
    updatedAt: 9000,
  });
  assert.deepEqual(applied.routes.slice(2).map((route) => route.ids), [routes[1].ids, routes[2].ids]);
});
