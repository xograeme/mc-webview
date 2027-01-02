(() => {
  "use strict";

  const SCALES = Object.freeze([2, 4]);
  const MAX_EDGE = 8192;
  const MAX_PIXELS = 16777216;

  const BACKGROUND_COLORS = Object.freeze({
    overworld: "#101b18",
    "minecraft:overworld": "#101b18",
    nether: "#1b1010",
    "minecraft:the_nether": "#1b1010",
    the_nether: "#1b1010",
    end: "#111020",
    "minecraft:the_end": "#111020",
    the_end: "#111020",
  });
  const DEFAULT_BACKGROUND = "#12161b";
  const ROUTE_COLOR = "#ffb454";
  const TEXT_COLOR = "#f4f7fb";
  const PANEL_COLOR = "rgba(8, 12, 16, 0.74)";
  const LEGEND_TEXT = "Route";

  function backgroundForDimension(dimension) {
    if (typeof dimension !== "string") return DEFAULT_BACKGROUND;
    const key = dimension.trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(BACKGROUND_COLORS, key)
      ? BACKGROUND_COLORS[key]
      : DEFAULT_BACKGROUND;
  }

  function formatBlocks(blocks) {
    return String(blocks).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function normalizeRoute(route) {
    if (route === undefined || route === null) return [];
    if (!Array.isArray(route)) {
      throw new TypeError("route must be an array of points and null boundaries");
    }

    const segments = [];
    let current = [];
    for (const entry of route) {
      if (entry === null) {
        if (current.length > 0) segments.push(current);
        current = [];
        continue;
      }
      const x = entry && typeof entry === "object" ? entry.x : undefined;
      const y = entry && typeof entry === "object" ? entry.y : undefined;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        current.push({ x, y });
      } else if (current.length > 0) {
        // A malformed point ends the current segment; it is never drawn.
        segments.push(current);
        current = [];
      }
    }
    if (current.length > 0) segments.push(current);
    return segments;
  }

  function paintBackground(ctx, width, height, dimension) {
    ctx.fillStyle = backgroundForDimension(dimension);
    ctx.fillRect(0, 0, width, height);
  }

  function drawRoute(ctx, segments) {
    let hasDrawableSegment = false;
    for (const segment of segments) {
      if (segment.length >= 2) {
        hasDrawableSegment = true;
        break;
      }
    }
    if (!hasDrawableSegment) return false;

    ctx.save();
    ctx.beginPath();
    ctx.strokeStyle = ROUTE_COLOR;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const segment of segments) {
      if (segment.length < 2) continue;
      ctx.moveTo(segment[0].x, segment[0].y);
      for (let i = 1; i < segment.length; i += 1) {
        ctx.lineTo(segment[i].x, segment[i].y);
      }
    }
    ctx.stroke();
    ctx.restore();
    return true;
  }

  function layoutScaleBar(width, height, zoom) {
    const margin = Math.max(4, Math.min(14, Math.round(Math.min(width, height) * 0.04)));
    const padding = Math.max(4, Math.min(8, Math.round(Math.min(width, height) * 0.025)));
    const fontSize = Math.max(9, Math.min(12, Math.round(Math.min(width, height) * 0.03)));
    const barHeight = Math.max(3, Math.round(fontSize / 3));
    const gap = 5;
    const tick = 3;

    const maxBarPx = Math.max(
      8,
      Math.min(width <= 640 ? 64 : 132, Math.max(8, width - margin * 2 - padding * 2)),
    );
    const minBarPx = Math.min(width <= 640 ? 34 : 48, maxBarPx);
    const niceSteps = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768];
    let blocks = niceSteps[0];
    for (const step of niceSteps) {
      const px = step * zoom;
      if (px >= minBarPx && px <= maxBarPx) {
        blocks = step;
        break;
      }
      if (px < minBarPx) blocks = step;
    }
    const barWidth = Math.max(1, Math.min(maxBarPx, Math.round(blocks * zoom)));
    const panelWidth = barWidth + padding * 2;
    const panelHeight = padding * 2 + fontSize + gap + barHeight + tick * 2;
    return {
      margin,
      padding,
      fontSize,
      barHeight,
      gap,
      tick,
      blocks,
      barWidth,
      label: `${formatBlocks(blocks)} blocks`,
      x: margin,
      y: Math.max(margin, height - margin - panelHeight),
      width: panelWidth,
      height: panelHeight,
    };
  }

  function drawScaleBar(ctx, layout) {
    const { x, y, width, height, padding, fontSize, barHeight, gap, tick, barWidth, label } = layout;
    const font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;

    ctx.save();
    ctx.fillStyle = PANEL_COLOR;
    ctx.fillRect(x, y, width, height);

    ctx.fillStyle = TEXT_COLOR;
    ctx.font = font;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(label, x + padding, y + padding);

    const barX = x + padding;
    const barY = y + padding + fontSize + gap;
    ctx.fillRect(barX, barY, barWidth, barHeight);
    ctx.fillRect(barX, barY - tick, Math.min(2, barWidth), barHeight + tick * 2);
    if (barWidth > 2) {
      ctx.fillRect(barX + barWidth - 2, barY - tick, 2, barHeight + tick * 2);
    }
    ctx.restore();
    return { x, y, width, height };
  }

  function drawLegend(ctx, width, height, margin, padding, fontSize, scaleBox) {
    const lineLength = Math.max(14, Math.min(22, Math.round(width * 0.04)));
    const lineGap = 6;
    const panelWidth = padding * 2 + lineLength + lineGap + Math.round(fontSize * 3.1);
    const panelHeight = padding * 2 + fontSize + 2;
    let x = Math.max(margin, width - margin - panelWidth);
    let y = Math.max(margin, height - margin - panelHeight);
    if (scaleBox && x < scaleBox.x + scaleBox.width + 8) {
      if (y < scaleBox.y + scaleBox.height + 8) {
        y = Math.max(margin, scaleBox.y - 8 - panelHeight);
      }
    }

    ctx.save();
    ctx.fillStyle = PANEL_COLOR;
    ctx.fillRect(x, y, panelWidth, panelHeight);

    const lineY = y + panelHeight / 2;
    ctx.beginPath();
    ctx.moveTo(x + padding, lineY);
    ctx.lineTo(x + padding + lineLength, lineY);
    ctx.strokeStyle = ROUTE_COLOR;
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.stroke();

    ctx.fillStyle = TEXT_COLOR;
    ctx.font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(LEGEND_TEXT, x + padding + lineLength + lineGap, lineY);
    ctx.restore();
  }

  function defaultCreateCanvas() {
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      throw new Error("No canvas factory available; pass createCanvas in this environment");
    }
    return document.createElement("canvas");
  }

  function dataUrlToBlob(dataUrl) {
    if (typeof dataUrl !== "string") {
      throw new Error("Canvas toDataURL did not return a string");
    }
    const match = /^data:(image\/png);base64,([\s\S]*)$/.exec(dataUrl);
    if (!match) {
      throw new Error("Canvas toDataURL did not return a base64 PNG");
    }
    let binary;
    if (typeof atob === "function") {
      binary = atob(match[2]);
    } else if (typeof Buffer !== "undefined") {
      binary = Buffer.from(match[2], "base64").toString("binary");
    } else {
      throw new Error("No base64 decoder available for canvas PNG");
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: "image/png" });
  }

  async function canvasToPngBlob(canvas) {
    if (typeof canvas.toBlob === "function") {
      return await new Promise((resolve, reject) => {
        let settled = false;
        try {
          canvas.toBlob((blob) => {
            if (settled) return;
            settled = true;
            if (!blob) {
              reject(new Error("Canvas failed to produce a PNG Blob"));
            } else {
              resolve(blob);
            }
          }, "image/png");
        } catch (error) {
          if (!settled) {
            settled = true;
            reject(error);
          }
        }
      });
    }
    if (typeof canvas.convertToBlob === "function") {
      return await canvas.convertToBlob({ type: "image/png" });
    }
    if (typeof canvas.toDataURL === "function") {
      return dataUrlToBlob(canvas.toDataURL("image/png"));
    }
    throw new Error("Canvas does not support PNG export");
  }

  async function renderToOffscreen(options) {
    if (!options || typeof options !== "object") {
      throw new TypeError("renderToOffscreen requires an options object");
    }

    const { width, height, scale, dimension, zoom, paintTerrain, route, createCanvas } = options;

    if (!Number.isInteger(width) || width <= 0) {
      throw new RangeError("width must be a positive integer");
    }
    if (!Number.isInteger(height) || height <= 0) {
      throw new RangeError("height must be a positive integer");
    }
    if (scale !== 2 && scale !== 4) {
      throw new RangeError("scale must be exactly 2 or 4");
    }

    const zoomValue = zoom === undefined ? 1 : zoom;
    if (typeof zoomValue !== "number" || !Number.isFinite(zoomValue) || zoomValue <= 0) {
      throw new RangeError("zoom must be a positive finite number");
    }
    if (paintTerrain !== undefined && paintTerrain !== null && typeof paintTerrain !== "function") {
      throw new TypeError("paintTerrain must be a function");
    }
    if (createCanvas !== undefined && createCanvas !== null && typeof createCanvas !== "function") {
      throw new TypeError("createCanvas must be a function");
    }

    const segments = normalizeRoute(route);

    const outputWidth = width * scale;
    const outputHeight = height * scale;
    if (outputWidth > MAX_EDGE || outputHeight > MAX_EDGE) {
      throw new RangeError(`Poster edge exceeds ${MAX_EDGE} pixels`);
    }
    if (outputWidth * outputHeight > MAX_PIXELS) {
      throw new RangeError(`Poster pixel count exceeds ${MAX_PIXELS} pixels`);
    }

    const canvasFactory = createCanvas || defaultCreateCanvas;
    const canvas = canvasFactory(outputWidth, outputHeight);
    if (!canvas || typeof canvas !== "object") {
      throw new Error("createCanvas did not return a canvas");
    }
    canvas.width = outputWidth;
    canvas.height = outputHeight;

    if (typeof canvas.getContext !== "function") {
      throw new Error("Canvas does not provide getContext");
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context is unavailable");
    }

    ctx.save();
    ctx.scale(scale, scale);
    try {
      paintBackground(ctx, width, height, dimension);

      if (typeof paintTerrain === "function") {
        ctx.save();
        try {
          await paintTerrain(ctx);
        } finally {
          ctx.restore();
        }
      }

      const hasRoute = drawRoute(ctx, segments);
      const scaleLayout = layoutScaleBar(width, height, zoomValue);
      const scaleBox = drawScaleBar(ctx, scaleLayout);
      if (hasRoute) {
        drawLegend(
          ctx,
          width,
          height,
          scaleLayout.margin,
          scaleLayout.padding,
          scaleLayout.fontSize,
          scaleBox,
        );
      }
    } finally {
      ctx.restore();
    }

    return await canvasToPngBlob(canvas);
  }

  const api = Object.freeze({
    renderToOffscreen,
    SCALES,
    MAX_EDGE,
    MAX_PIXELS,
  });

  if (typeof globalThis !== "undefined") {
    globalThis.McWebViewMapPoster = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
