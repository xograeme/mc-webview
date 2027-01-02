(() => {
  "use strict";

  const LIMITS = Object.freeze({
    MAX_TEXT_LENGTH: 512 * 1024,
    MAX_OVERLAYS: 512,
    MAX_VERTICES_PER_OVERLAY: 2048,
    MAX_TOTAL_VERTICES: 8192,
    MAX_LABEL_LENGTH: 200,
    MAX_DIMENSION_LENGTH: 128,
  });

  const DEFAULT_COLORS = Object.freeze({
    polygon: "#38bdf8",
    claim: "#f59e0b",
    border: "#f472b6",
  });

  const VALID_TYPES = new Set(["polygon", "claim", "border"]);
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
  const DIMENSION_RE = /^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/i;
  const FILL_ALPHA = 0.16;
  const STROKE_WIDTH = 2;

  const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

  function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  function assertNoForbiddenKeys(root) {
    const stack = [root];
    while (stack.length > 0) {
      const value = stack.pop();
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) stack.push(value[i]);
        continue;
      }
      if (!isRecord(value)) continue;
      for (const key of Object.keys(value)) {
        if (FORBIDDEN_KEYS.has(key)) {
          throw new Error(`Overlay input contains forbidden key: ${key}`);
        }
        stack.push(value[key]);
      }
    }
  }

  function normalizeColor(value, fallback, index) {
    if (value === undefined) return fallback;
    if (typeof value !== "string") {
      throw new Error(`Overlay ${index}: color must be a six-digit hex string`);
    }
    const color = value.trim().toLowerCase();
    if (!HEX_COLOR_RE.test(color)) {
      throw new Error(`Overlay ${index}: color must be a six-digit hex string`);
    }
    return color;
  }

  function normalizeDimension(value, index) {
    if (typeof value !== "string") {
      throw new Error(`Overlay ${index}: dimension must be a string`);
    }
    const dimension = value.trim();
    if (
      dimension.length === 0
      || dimension.length > LIMITS.MAX_DIMENSION_LENGTH
      || !DIMENSION_RE.test(dimension)
    ) {
      throw new Error(`Overlay ${index}: invalid dimension`);
    }
    return dimension;
  }

  function normalizeLabel(value, index) {
    if (value === undefined) return "";
    if (typeof value !== "string") {
      throw new Error(`Overlay ${index}: label must be a string`);
    }
    const label = value.trim();
    if (label.length > LIMITS.MAX_LABEL_LENGTH) {
      throw new Error(`Overlay ${index}: label is too long`);
    }
    return label;
  }

  function normalizeVertices(raw, type, index) {
    const minVertices = type === "border" ? 2 : 3;
    if (raw.length < minVertices) {
      throw new Error(`Overlay ${index}: not enough vertices`);
    }
    if (raw.length > LIMITS.MAX_VERTICES_PER_OVERLAY) {
      throw new Error(`Overlay ${index}: too many vertices`);
    }
    const vertices = new Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const vertex = raw[i];
      if (!isRecord(vertex) || !hasOwn(vertex, "x") || !hasOwn(vertex, "z")) {
        throw new Error(`Overlay ${index}: invalid vertex ${i}`);
      }
      const { x, z } = vertex;
      if (
        typeof x !== "number"
        || typeof z !== "number"
        || !Number.isFinite(x)
        || !Number.isFinite(z)
      ) {
        throw new Error(`Overlay ${index}: vertex ${i} must have finite x and z`);
      }
      vertices[i] = {
        x: x === 0 ? 0 : x,
        z: z === 0 ? 0 : z,
      };
    }
    return vertices;
  }

  function parseOverlays(text) {
    if (typeof text !== "string") {
      throw new Error("Overlay data must be a JSON string");
    }
    if (text.length > LIMITS.MAX_TEXT_LENGTH) {
      throw new Error("Overlay data is too large");
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("Overlay data must be valid JSON");
    }
    if (!Array.isArray(parsed)) {
      throw new Error("Overlay data must be a JSON array");
    }
    if (parsed.length > LIMITS.MAX_OVERLAYS) {
      throw new Error("Too many overlays");
    }
    assertNoForbiddenKeys(parsed);

    const overlays = new Array(parsed.length);
    let totalVertices = 0;
    for (let i = 0; i < parsed.length; i++) {
      const raw = parsed[i];
      if (!isRecord(raw)) {
        throw new Error(`Overlay ${i}: must be an object`);
      }
      if (typeof raw.type !== "string") {
        throw new Error(`Overlay ${i}: type must be a string`);
      }
      const type = raw.type.trim().toLowerCase();
      if (!VALID_TYPES.has(type)) {
        throw new Error(`Overlay ${i}: unsupported type`);
      }

      const dimension = normalizeDimension(raw.dimension, i);
      const label = normalizeLabel(raw.label, i);
      const color = normalizeColor(raw.color, DEFAULT_COLORS[type], i);

      const hasVertices = hasOwn(raw, "vertices");
      const rawVertices = hasVertices ? raw.vertices : hasOwn(raw, "points") ? raw.points : undefined;
      if (!Array.isArray(rawVertices)) {
        throw new Error(`Overlay ${i}: vertices must be an array`);
      }
      const vertices = normalizeVertices(rawVertices, type, i);
      totalVertices += vertices.length;
      if (totalVertices > LIMITS.MAX_TOTAL_VERTICES) {
        throw new Error("Too many total overlay vertices");
      }

      overlays[i] = { type, dimension, label, color, vertices };
    }
    return overlays;
  }

  function hexToRgba(hex, alpha) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function isCanvasContext(ctx) {
    return Boolean(
      ctx
      && typeof ctx.save === "function"
      && typeof ctx.restore === "function"
      && typeof ctx.beginPath === "function"
      && typeof ctx.moveTo === "function"
      && typeof ctx.lineTo === "function"
      && typeof ctx.closePath === "function"
      && typeof ctx.fill === "function"
      && typeof ctx.stroke === "function",
    );
  }

  function drawOverlays(ctx, overlays, dimension, worldToScreen) {
    if (!isCanvasContext(ctx) || !Array.isArray(overlays) || typeof worldToScreen !== "function") {
      return;
    }

    ctx.save();
    try {
      ctx.lineWidth = STROKE_WIDTH;
      ctx.lineJoin = "round";

      for (const overlay of overlays) {
        if (!isRecord(overlay) || overlay.dimension !== dimension) continue;
        const type = typeof overlay.type === "string" ? overlay.type.trim().toLowerCase() : "";
        if (!VALID_TYPES.has(type)) continue;
        const rawVertices = Array.isArray(overlay.vertices)
          ? overlay.vertices
          : Array.isArray(overlay.points)
            ? overlay.points
            : null;
        const minVertices = type === "border" ? 2 : 3;
        if (
          !rawVertices
          || rawVertices.length < minVertices
          || rawVertices.length > LIMITS.MAX_VERTICES_PER_OVERLAY
        ) {
          continue;
        }

        const points = [];
        let valid = true;
        for (const vertex of rawVertices) {
          if (
            !isRecord(vertex)
            || typeof vertex.x !== "number"
            || typeof vertex.z !== "number"
            || !Number.isFinite(vertex.x)
            || !Number.isFinite(vertex.z)
          ) {
            valid = false;
            break;
          }
          const screen = worldToScreen(vertex.x, vertex.z);
          if (
            !isRecord(screen)
            || typeof screen.x !== "number"
            || typeof screen.y !== "number"
            || !Number.isFinite(screen.x)
            || !Number.isFinite(screen.y)
          ) {
            valid = false;
            break;
          }
          points.push({ x: screen.x, y: screen.y });
        }
        if (!valid) continue;

        const candidateColor = typeof overlay.color === "string"
          ? overlay.color.trim().toLowerCase()
          : "";
        const color = HEX_COLOR_RE.test(candidateColor)
          ? candidateColor
          : DEFAULT_COLORS[type];

        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) {
          ctx.lineTo(points[i].x, points[i].y);
        }
        if (points.length >= 3) {
          ctx.closePath();
          ctx.fillStyle = hexToRgba(color, FILL_ALPHA);
          ctx.fill();
        }
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    } finally {
      ctx.restore();
    }
  }

  const api = Object.freeze({
    parseOverlays,
    drawOverlays,
    LIMITS,
    DEFAULT_COLORS,
  });

  if (typeof globalThis !== "undefined") {
    globalThis.McWebViewMapOverlays = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
