#!/usr/bin/env node
// Headless Chrome/Chromium/Edge Demo Preview smoke check (zero external npm dependencies).
// Usage: node scripts/smoke-demo-preview.mjs [--require-browser] [--optional]

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const webRoot = path.join(repoRoot, "src", "main", "resources", "assets", "mcwebview", "web");

const args = new Set(process.argv.slice(2));
const optionalBrowser = args.has("--optional") && !args.has("--require-browser");

const VIEWPORTS = [
  { width: 1280, height: 800, mobile: false },
  { width: 390, height: 844, mobile: true },
  { width: 320, height: 568, mobile: true },
];

const STATIC_ROUTES = new Map([
  ["/", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/index.html", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/admin", { file: "admin.html", type: "text/html; charset=utf-8" }],
  ["/admin.html", { file: "admin.html", type: "text/html; charset=utf-8" }],
  ...["base.css", "map.css", "admin.css", "holiday.css"].map(file =>
    [`/${file}`, { file, type: "text/css; charset=utf-8" }]),
  ["/shared/core.js", { file: "shared/core.js", type: "application/javascript; charset=utf-8" }],
  ["/app.js", { file: "app.js", type: "application/javascript; charset=utf-8" }],
  ["/admin.js", { file: "admin.js", type: "application/javascript; charset=utf-8" }],
  ["/shared/map-overlays.js", { file: "shared/map-overlays.js", type: "application/javascript; charset=utf-8" }],
  ["/web/shared/map-overlays.js", { file: "shared/map-overlays.js", type: "application/javascript; charset=utf-8" }],
  ["/shared/map-poster.js", { file: "shared/map-poster.js", type: "application/javascript; charset=utf-8" }],
  ["/web/shared/map-poster.js", { file: "shared/map-poster.js", type: "application/javascript; charset=utf-8" }],
  ["/shared/snapshot-replay.js", { file: "shared/snapshot-replay.js", type: "application/javascript; charset=utf-8" }],
  ["/web/shared/snapshot-replay.js", { file: "shared/snapshot-replay.js", type: "application/javascript; charset=utf-8" }],
  ["/shared/map-renderer.js", { file: "shared/map-renderer.js", type: "application/javascript; charset=utf-8" }],
  ["/web/shared/map-renderer.js", { file: "shared/map-renderer.js", type: "application/javascript; charset=utf-8" }],
  ["/shared/atlas-domain.js", { file: "shared/atlas-domain.js", type: "application/javascript; charset=utf-8" }],
  ["/web/shared/atlas-domain.js", { file: "shared/atlas-domain.js", type: "application/javascript; charset=utf-8" }],
  ["/shared/data-source.js", { file: "shared/data-source.js", type: "application/javascript; charset=utf-8" }],
  ["/web/shared/data-source.js", { file: "shared/data-source.js", type: "application/javascript; charset=utf-8" }],
  ["/shared/demo-adapter.js", { file: "shared/demo-adapter.js", type: "application/javascript; charset=utf-8" }],
  ["/web/shared/demo-adapter.js", { file: "shared/demo-adapter.js", type: "application/javascript; charset=utf-8" }],
  ["/shared/demo-admin-adapter.js", { file: "shared/demo-admin-adapter.js", type: "application/javascript; charset=utf-8" }],
  ["/web/shared/demo-admin-adapter.js", { file: "shared/demo-admin-adapter.js", type: "application/javascript; charset=utf-8" }],
]);

function findExecutableOnPath(names) {
  const pathEnv = process.env.PATH || "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32"
    ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean)
    : [""];
  for (const name of names) {
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = path.join(dir, process.platform === "win32" && !name.toLowerCase().endsWith(ext.toLowerCase()) ? `${name}${ext}` : name);
        try {
          if (fs.statSync(candidate).isFile()) return candidate;
        } catch {
          // continue searching
        }
      }
    }
  }
  return null;
}

function discoverBrowser() {
  if (process.env.CHROME_BIN) {
    const envBin = process.env.CHROME_BIN.trim();
    if (envBin && fs.existsSync(envBin)) return envBin;
    throw new Error(`CHROME_BIN is set to "${envBin}", but that file does not exist.`);
  }

  const fixedCandidates = [];
  if (process.platform === "win32") {
    fixedCandidates.push(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    );
    if (process.env.LOCALAPPDATA) {
      fixedCandidates.push(
        path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(process.env.LOCALAPPDATA, "Microsoft", "Edge", "Application", "msedge.exe"),
      );
    }
  }
  for (const candidate of fixedCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  const names = process.platform === "win32"
    ? ["chrome", "msedge", "chromium"]
    : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"];
  return findExecutableOnPath(names);
}

function startStaticServer() {
  const apiRequests = [];
  const server = http.createServer((req, res) => {
    const rawUrl = req.url || "/";
    const pathname = rawUrl.split("?")[0];
    if (pathname.startsWith("/api/")) {
      apiRequests.push(`${req.method || "GET"} ${rawUrl}`);
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "API disabled during Demo Preview smoke check" }));
      return;
    }
    const route = STATIC_ROUTES.get(pathname);
    if (!route) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const fullPath = path.join(webRoot, route.file);
    try {
      const content = fs.readFileSync(fullPath);
      res.writeHead(200, {
        "Content-Type": route.type,
        "Cache-Control": "no-store",
      });
      res.end(content);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(String(err.message || err));
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        apiRequests,
        origin: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

function launchBrowser(executable, userDataDir) {
  const launchArgs = [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-background-networking",
    "--disable-extensions",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ];
  const proc = spawn(executable, launchArgs, {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const wsUrlPromise = new Promise((resolve, reject) => {
    let stderrBuf = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for headless browser DevTools URL.\n${stderrBuf}`));
    }, 15000);

    const onData = (chunk) => {
      stderrBuf += chunk.toString("utf8");
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s\r\n]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    proc.stderr.on("data", onData);
    proc.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited early (code=${code}, signal=${signal}).\n${stderrBuf}`));
    });
  });

  return { proc, wsUrlPromise };
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();

    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method} failed: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result);
          }
        }
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const handler of handlers) handler(msg.params, msg.sessionId);
        }
      }
    });
  }

  static async connect(wsUrl) {
    if (typeof globalThis.WebSocket !== "function") {
      throw new Error("Global WebSocket is unavailable in this Node.js runtime (requires Node 22+).");
    }
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out connecting to CDP: ${wsUrl}`)), 10000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      ws.addEventListener("error", (err) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket error connecting to CDP: ${err.message || err}`));
      }, { once: true });
    });
    return new CdpClient(ws);
  }

  on(method, handler) {
    let list = this.listeners.get(method);
    if (!list) {
      list = [];
      this.listeners.set(method, list);
    }
    list.push(handler);
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitFor(fn, label, timeoutMs = 10000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  const suffix = lastError ? ` (${lastError.message || lastError})` : "";
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}${suffix}`);
}

async function evaluateJson(cdp, sessionId, expression) {
  const res = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  }, sessionId);
  if (res.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "evaluation error";
    throw new Error(`JS evaluation failed: ${desc}`);
  }
  return res.result?.value;
}

async function waitForDemoReady(client, sid, kind) {
  const admin = kind === "admin";
  await waitFor(
    () => evaluateJson(client, sid, admin ? `(() => {
      const dash = document.getElementById("adminDashboard");
      const pill = document.getElementById("adminConnPill");
      const label = document.getElementById("adminConnLabel");
      return Boolean(
        window.McWebViewAdminDemoAdapter && window.McWebViewAtlasDomain
        && document.querySelector('button[data-view="community"]')
        && dash && !dash.classList.contains("hidden")
        && pill && pill.classList.contains("demo")
        && label && label.textContent === "DEMO"
        && document.getElementById("commandPalette")
      );
    })()` : `(() => {
      const pill = document.getElementById("connectionPill");
      const name = document.getElementById("serverName");
      return Boolean(
        window.McWebViewMapDemoAdapter && window.McWebViewAtlasDomain
        && pill && pill.classList.contains("demo")
        && name && name.textContent.includes("Demo Preview")
        && document.getElementById("mapCanvas")
        && document.getElementById("commandPalette")
      );
    })()`),
    admin
      ? "Admin Demo Preview ready (dashboard, DEMO pill, command palette)"
      : "Map Demo Preview ready (DEMO pill, demo server name, command palette)",
  );
}

async function assertNoHorizontalOverflow(cdp, sessionId, label) {
  for (const vp of VIEWPORTS) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      mobile: vp.mobile,
    }, sessionId);
    await evaluateJson(cdp, sessionId, "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const metrics = await evaluateJson(cdp, sessionId, `(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))()`);
    if (metrics.scrollWidth > metrics.innerWidth || metrics.innerWidth > vp.width) {
      throw new Error(
        `${label}: horizontal overflow at ${vp.width}x${vp.height} (scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth})`,
      );
    }
  }
}

async function checkCommands(client, sid, admin) {
  const read = expression => evaluateJson(client, sid, expression);
  async function key(key, windowsVirtualKeyCode, modifiers = 0) {
    for (const type of ["keyDown", "keyUp"]) {
      const params = { type, key, windowsVirtualKeyCode, modifiers };
      if (key === "Enter" && type === "keyDown") params.text = "\r";
      await client.send("Input.dispatchKeyEvent", params, sid);
    }
  }
  const resources = await read("performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname)");
  if (!resources.includes("/base.css") || !resources.includes(admin ? "/admin.css" : "/map.css")
      || resources.includes(admin ? "/map.css" : "/admin.css") || resources.includes("/holiday.css")) {
    throw new Error("Unexpected initial stylesheets: " + resources.filter(name => name.endsWith(".css")));
  }
  async function choose(text) {
    await key("k", 75, 2);
    if (!await read("document.activeElement.matches('#commandPalette input')")) throw new Error("Palette did not focus search");
    await client.send("Input.insertText", { text }, sid);
    await key("ArrowDown", 40);
    if (!await read("document.activeElement.matches('.command-results button')")) throw new Error("No match for " + text);
    await key("Enter", 13);
    if (await read("commandPalette.open")) throw new Error("Command did not close the dialog for " + text);
  }
  for (const vp of VIEWPORTS) {
    await client.send("Emulation.setDeviceMetricsOverride", { ...vp, deviceScaleFactor: 1 }, sid);
    for (const theme of ["daylight", "high-contrast", "dark"]) {
      await choose(theme.replace("-", " "));
      const actual = await read("document.body.dataset.theme");
      if (actual !== theme) throw new Error("Theme did not change to " + theme);
      if (await read("document.documentElement.scrollWidth > " + vp.width)) throw new Error("Theme overflow at " + vp.width);
    }
    await key("k", 75, 2);
    if (await read("commandPalette.scrollWidth > commandPalette.clientWidth || commandPalette.getBoundingClientRect().right > " + vp.width)) {
      throw new Error("Palette overflow at " + vp.width);
    }
    await key("Escape", 27);
    if (await read("commandPalette.open")) throw new Error("Escape did not close the palette");
  }
  if (admin) {
    await choose("Performance");
    if (!await read('document.querySelector(".ops-nav [aria-current=page]").dataset.view === "performance"')) {
      throw new Error("Server Ops command failed");
    }
  } else {
    await read("localStorage.setItem('mcwebview_snow_v1', '0')");
    await choose("holiday");
    await waitFor(() => read("Boolean(document.getElementById('holidayStyles')?.sheet && document.body.classList.contains('holiday-mode'))"), "Holiday CSS");
    await choose("dark");
    if (!await read("!document.body.classList.contains('holiday-mode') && localStorage.getItem('mcwebview_snow_v1') === '0'")) {
      throw new Error("Holiday mode changed the snow preference");
    }
    await choose("Find places");
    if (!await read("document.activeElement.id === 'atlasSearchInput'")) throw new Error("Map command failed");
    await key("Escape", 27);
  }
}

async function checkEmbed(client, sid) {
  const read = expression => evaluateJson(client, sid, expression);
  const frame = expression => read(`(win => ${expression})(document.getElementById("embedTest").contentWindow)`);
  for (const [width, height, theme] of [[800, 450, "daylight"], [360, 300, "high-contrast"]]) {
    const src = `/?demo=1&embed=1&atlas=1&theme=${theme}&pin=demo-spawn-town#minecraft:overworld/0/0/1`;
    await read(`(() => {
      document.getElementById("embedTest")?.remove();
      const iframe = document.createElement("iframe");
      iframe.id = "embedTest";
      iframe.src = ${JSON.stringify(src)};
      iframe.style.cssText = "display:block;position:fixed;inset:0;border:0;width:${width}px;height:${height}px;z-index:9999";
      document.body.append(iframe);
    })()`);
    await waitFor(() => frame(`(() => {
      const doc = win.document;
      const pill = doc.getElementById("connectionPill");
      const name = doc.getElementById("serverName");
      return Boolean(
        pill && pill.classList.contains("demo")
        && name && name.textContent.includes("Demo Preview")
        && doc.getElementById("pinCard")?.offsetWidth > 0
      );
    })()`), "Embedded Demo Preview ready at " + width);
    if (!await frame(`win.document.body.dataset.theme === "${theme}" && win.innerWidth === ${width} && win.innerHeight === ${height}
      && win.document.documentElement.scrollWidth === win.innerWidth && win.document.documentElement.scrollHeight === win.innerHeight
      && win.pinCard.scrollWidth <= win.pinCard.clientWidth && win.pinCard.getBoundingClientRect().bottom <= win.innerHeight
      && !win.document.querySelector(".hud-admin-link") && !win.pinCardEditBtn.offsetWidth && !win.pinCardDeleteBtn.offsetWidth
      && !win.routePlannerBtn.offsetWidth && !win.commandBtn.offsetWidth && win.openFullMap.offsetWidth > 0
      && !new URL(win.openFullMap.href).searchParams.has("embed") && new URL(win.openFullMap.href).searchParams.get("pin") === "demo-spawn-town"`)) {
      throw new Error("Embedded controls, dimensions or full map link failed at " + width);
    }
    await frame("win.pinCardCloseBtn.click()");
    await frame("win.mapCanvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, cancelable:true }))");
    if (await frame("win.document.querySelector('.modal-backdrop:not(.hidden)') !== null")) {
      throw new Error("Embedded map opened an editing dialog");
    }
    const mouse = (type, x, y) => client.send("Input.dispatchMouseEvent", {
      type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1,
    }, sid);
    const x = width / 2, y = height / 2;
    await mouse("mousePressed", x, y);
    await mouse("mouseReleased", x, y);
    await waitFor(() => frame("win.pinCard.offsetWidth > 0"), "Pin inspection at " + width);
    await frame("win.pinCardCloseBtn.click()");
    const before = await frame("win.location.hash");
    await mouse("mousePressed", x, y);
    await mouse("mouseMoved", x + 65, y);
    await mouse("mouseReleased", x + 65, y);
    await waitFor(() => frame("win.location.hash").then(hash => hash.split("/")[1] !== before.split("/")[1]), "Pan at " + width);
    const zoom = await frame("win.location.hash.split('/').pop()");
    await frame("win.zoomInBtn.click()");
    await waitFor(() => frame("win.location.hash.split('/').pop()").then(value => Number(value) > Number(zoom)), "Zoom at " + width);
  }
}

async function checkRoutePack(client, sid) {
  const read = expression => evaluateJson(client, sid, expression);
  const keys = ["mcwebview_route_v1_demo", "mcwebview_route_library_v1_demo"];
  const readStorage = () => read(`${JSON.stringify(keys)}.map(key => localStorage.getItem(key))`);
  await waitForDemoReady(client, sid, "map");
  const original = await readStorage();
  try {
    await read(`(() => {
      document.getElementById("routePlannerBtn").click();
      const input = document.getElementById("routeSearch");
      for (const query of ["Spawn Plaza", "Nether Roof Hub"]) {
        input.value = query;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        [...document.querySelectorAll("#routeChoices button")].find(el => el.textContent.includes(query)).click();
      }
    })()`);
    const before = await readStorage();
    assert.deepEqual(JSON.parse(before[0]).ids, ["demo-spawn-town", "demo-nether-portal"]);
    const routes = [
      { name: "East Ridge via Nether", ids: [
        "demo-iron-farm", "demo-ow-portal", "demo-nether-portal",
        "demo-nether-east-portal", "demo-ow-east-portal", "demo-alex-base",
      ] },
      { name: "Hub", ids: ["demo-ow-portal", "demo-nether-portal"] },
      { name: "Outpost", ids: ["demo-nether-portal", "demo-nether-bastion", "demo-nether-east-portal"] },
    ];
    const pack = await read(`McWebViewAtlasDomain.encodeRoutePackShareUrl(location.href,
      ${JSON.stringify(routes)}, { demoMode: true })`);
    assert.ok(pack.ok, pack.error);
    assert.equal(new URL(pack.url).searchParams.get("demo"), "1");
    await client.send("Page.navigate", { url: pack.url }, sid);
    await waitFor(() => read(`document.getElementById("routePackPreview")?.offsetWidth > 0
      && document.querySelectorAll("#routePackPreviewList li").length === 3`), "Three-route preview");
    assert.equal(await read('document.getElementById("routePackSummary").textContent'), "3 routes in pack");
    assert.deepEqual(await readStorage(), before, "Preview must leave the draft and library untouched");

    await read('document.getElementById("routePackApplyBtn").click()');
    await waitFor(() => read('document.getElementById("routeLibraryStatus").textContent.includes("Imported 3 routes")'),
      "Explicit pack import");
    const [draft, library] = await readStorage();
    assert.equal(draft, before[0], "Import must preserve the existing draft");
    const existing = JSON.parse(before[1])?.routes ?? [];
    const saved = JSON.parse(library).routes;
    assert.deepEqual(saved.slice(0, existing.length), existing);
    assert.deepEqual(saved.slice(existing.length).map(({ name, ids }) => ({ name, ids })), routes);
    assert.deepEqual(await read('[...document.querySelectorAll("#routeStops .route-stop-name")].map(el => el.textContent)'),
      ["Spawn Plaza", "Nether Roof Hub"]);
  } finally {
    await read(`${JSON.stringify(keys)}.forEach((key, i) => {
      const value = ${JSON.stringify(original)}[i];
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    })`);
  }
}

async function runPageScenario(cdp, { label, url, apiRequests, checkFn, checkViewports = true }) {
  const t0 = Date.now();
  const apiStart = apiRequests.length;
  const exceptions = [];
  const logErrors = [];

  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });

  const onException = (params, sid) => {
    if (sid !== sessionId) return;
    const detail = params.exceptionDetails || {};
    const text = detail.exception?.description || detail.text || "Uncaught exception";
    const where = detail.url
      ? ` (${detail.url}:${(detail.lineNumber ?? 0) + 1}:${(detail.columnNumber ?? 0) + 1})`
      : "";
    exceptions.push(text + where);
  };
  const onLogEntry = (params, sid) => {
    if (sid !== sessionId) return;
    const entry = params.entry || {};
    if (entry.level === "error" && /cors|cross-origin|blocked|security|syntax/i.test(entry.text || "")) {
      logErrors.push(entry.text);
    }
  };
  cdp.on("Runtime.exceptionThrown", onException);
  cdp.on("Log.entryAdded", onLogEntry);

  try {
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("Log.enable", {}, sessionId);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    }, sessionId);

    await cdp.send("Page.navigate", { url }, sessionId);
    await checkFn(cdp, sessionId);

    if (checkViewports) {
      await assertNoHorizontalOverflow(cdp, sessionId, label);
    }

    const newApiRequests = apiRequests.slice(apiStart);
    if (newApiRequests.length > 0) {
      throw new Error(`${label}: made ${newApiRequests.length} unexpected /api/ request(s): ${newApiRequests.join(", ")}`);
    }
    if (exceptions.length > 0) {
      throw new Error(`${label}: uncaught JS exception(s): ${exceptions.join(" | ")}`);
    }
    if (logErrors.length > 0) {
      throw new Error(`${label}: browser error log(s): ${logErrors.join(" | ")}`);
    }
    console.log(`PASS ${label} (${Date.now() - t0} ms)`);
  } catch (err) {
    const message = String(err?.message || err);
    const prefix = message.startsWith(`${label}:`) ? "" : `${label}: `;
    const details = [];
    if (exceptions.length > 0 && !message.includes("uncaught JS exception")) {
      details.push(`browser exceptions: ${exceptions.join(" | ")}`);
    }
    if (logErrors.length > 0 && !message.includes("browser error log")) {
      details.push(`browser error logs: ${logErrors.join(" | ")}`);
    }
    const full = `${prefix}${message}${details.length > 0 ? `\n${details.join("\n")}` : ""}`;
    throw new Error(full, err instanceof Error ? { cause: err } : undefined);
  } finally {
    const removeHandler = (method, handler) => {
      const list = cdp.listeners.get(method);
      if (list) {
        const idx = list.indexOf(handler);
        if (idx >= 0) list.splice(idx, 1);
      }
    };
    removeHandler("Runtime.exceptionThrown", onException);
    removeHandler("Log.entryAdded", onLogEntry);
    try {
      await cdp.send("Target.closeTarget", { targetId });
    } catch {
      // ignore cleanup error
    }
  }
}

async function stopBrowser(proc, userDataDir) {
  if (proc && proc.exitCode === null) {
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve();
      }, 3000);
      proc.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  if (userDataDir) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  }
}

async function main() {
  let browserPath;
  try {
    browserPath = discoverBrowser();
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
  if (!browserPath) {
    const msg = "No Chrome, Chromium, or Edge binary found. Set CHROME_BIN to specify one.";
    if (optionalBrowser) {
      console.log(`SKIP Demo Preview smoke check: ${msg}`);
      process.exit(0);
    }
    console.error(`ERROR: ${msg}`);
    process.exit(1);
  }

  console.log(`Using browser: ${browserPath}`);
  const startedAt = Date.now();
  const { server, apiRequests, origin } = await startStaticServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcwebview-smoke-"));
  let proc = null;
  let cdp = null;

  try {
    const launched = launchBrowser(browserPath, userDataDir);
    proc = launched.proc;
    const wsUrl = await launched.wsUrlPromise;
    cdp = await CdpClient.connect(wsUrl);

    // HTTP Map Demo Preview with deep-linked pin card
    await runPageScenario(cdp, {
      label: "HTTP Map Demo Preview (/?demo=1&atlas=1&pin=demo-spawn-town)",
      url: `${origin}/?demo=1&atlas=1&layers=terrain,grid,pins,areas,mist&pin=demo-spawn-town#minecraft:overworld/0/0/1.25`,
      apiRequests,
      checkFn: async (client, sid) => {
        await waitFor(
          () => evaluateJson(client, sid, `(() => {
            const card = document.getElementById("pinCard");
            const name = document.getElementById("pinCardName");
            return Boolean(
              window.McWebViewAtlasDomain
              && card && !card.classList.contains("hidden")
              && name && name.textContent.includes("Spawn Plaza")
            );
          })()`),
          "window.McWebViewAtlasDomain + #pinCard showing Spawn Plaza",
        );
      },
    });

    await runPageScenario(cdp, {
      label: "Three-route pack preview and explicit import with a saved draft",
      url: `${origin}/?demo=1&atlas=1`,
      apiRequests,
      checkFn: checkRoutePack,
    });

    await runPageScenario(cdp, {
      label: "Biome Map layer at overview and region zoom",
      url: origin + "/?demo=1&atlas=1&layers=biome#minecraft:overworld/0/0/0.015",
      apiRequests,
      checkFn: async (client, sid) => {
        const read = expression => evaluateJson(client, sid, expression);
        await waitForDemoReady(client, sid, "map");
        await waitFor(() => read('toggleBiomeBtn.getAttribute("aria-checked") === "true"'), "Shared biome layer");
        await read('layersBtn.click(); toggleElevationBtn.click()');
        assert.equal(await read('toggleBiomeBtn.getAttribute("aria-checked")'), "false");
        await read('location.hash = "minecraft:overworld/0/0/1"; toggleBiomeBtn.click()');
        assert.equal(await read('toggleElevationBtn.getAttribute("aria-checked")'), "false");
        assert.equal(await read('toggleBiomeBtn.getAttribute("aria-checked")'), "true");
      },
    });

    await runPageScenario(cdp, {
      label: "Map frame scheduler pauses and resumes with visibility",
      url: origin + "/?demo=1",
      apiRequests,
      checkFn: async (client, sid) => {
        const read = expression => evaluateJson(client, sid, expression);
        await waitForDemoReady(client, sid, "map");
        try {
          await read(`(() => {
            const request = window.requestAnimationFrame.bind(window);
            window.mcwebviewFrameTest = { count: 0, request };
            window.requestAnimationFrame = callback => {
              window.mcwebviewFrameTest.count++;
              return request(callback);
            };
          })()`);
          await read('document.getElementById("toggleGridBtn").click()');
          await waitFor(() => read("window.mcwebviewFrameTest.count >= 1"), "Layer change wakes the map");
          await read(`Object.defineProperty(document, "hidden", { configurable: true, value: true });
            document.dispatchEvent(new Event("visibilitychange"))`);
          const pausedCount = await read("window.mcwebviewFrameTest.count");
          await new Promise(resolve => setTimeout(resolve, 200));
          assert.equal(await read("window.mcwebviewFrameTest.count"), pausedCount);
          await read(`delete document.hidden; document.dispatchEvent(new Event("visibilitychange"))`);
          await waitFor(() => read("window.mcwebviewFrameTest.count > " + pausedCount), "Resumed frame requests");
        } finally {
          await read(`delete document.hidden;
            if (window.mcwebviewFrameTest) window.requestAnimationFrame = window.mcwebviewFrameTest.request;
            delete window.mcwebviewFrameTest`);
        }
      },
    });

    await runPageScenario(cdp, {
      label: "Local map overlays and 2× poster export",
      url: origin + "/?demo=1",
      apiRequests,
      checkFn: async (client, sid) => {
        const read = expression => evaluateJson(client, sid, expression);
        await waitForDemoReady(client, sid, "map");
        await read('layersBtn.click(); overlayEditBtn.click()');
        await waitFor(() => read("overlayEditor.open"), "Overlay editor open");
        await read('overlayInput.value = "not JSON"; overlayForm.requestSubmit(overlayForm.querySelector("[value=apply]"))');
        assert.equal(await read("overlayEditor.open && Boolean(overlayStatus.textContent)"), true);
        await read(`overlayInput.value = JSON.stringify([{
          type: "polygon", dimension: "minecraft:overworld",
          label: "Fixture outline", color: "#44aa88",
          vertices: [{x:-10,z:-10},{x:10,z:-10},{x:10,z:10}]
        }]); overlayForm.requestSubmit(overlayForm.querySelector("[value=apply]"))`);
        await waitFor(() => read("!overlayEditor.open"), "Valid overlay applied");
        assert.equal(await read("overlayStatus.textContent"), "");
        try {
          await read(`
            window.posterTestOriginalClick = HTMLAnchorElement.prototype.click;
            HTMLAnchorElement.prototype.click = function () {
              if (this.download === "mc-webview-poster.png") {
                window.posterTestDownload = fetch(this.href).then(async (res) => {
                  const png = await createImageBitmap(await res.blob());
                  window.posterTestSize = [png.width, png.height];
                  png.close();
                });
              }
            };
            posterExport2Btn.click();
          `);
          await waitFor(() => read("Boolean(window.posterTestSize)"), "Poster PNG decoded");
          assert.deepEqual(await read("window.posterTestSize"), await read("[mapCanvas.clientWidth * 2, mapCanvas.clientHeight * 2]"));
        } finally {
          await read(`if (window.posterTestOriginalClick) HTMLAnchorElement.prototype.click = window.posterTestOriginalClick`);
        }
      },
    });

    // HTTP Admin Demo Preview + Community route import preview
    await runPageScenario(cdp, {
      label: "HTTP Admin Demo Preview (/admin.html?demo=1 + route import)",
      url: `${origin}/admin.html?demo=1`,
      apiRequests,
      checkFn: async (client, sid) => {
        await waitForDemoReady(client, sid, "admin");
        await evaluateJson(client, sid, `(() => {
          document.querySelector('button[data-view="community"]').click();
          return true;
        })()`);

        await waitFor(
          () => evaluateJson(client, sid, `(() => {
            const btn = document.getElementById("eventRouteImportBtn");
            const input = document.getElementById("eventRouteImportUrl");
            return Boolean(btn && !btn.disabled && input);
          })()`),
          "#eventRouteImportBtn enabled on Community tab",
        );

        await evaluateJson(client, sid, `(() => {
          const input = document.getElementById("eventRouteImportUrl");
          input.value = "/?atlas=1&demo=1&route=demo-pin-spawn&route=demo-pin-nether-hub";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          document.getElementById("eventRouteImportBtn").click();
          return true;
        })()`);

        await waitFor(
          () => evaluateJson(client, sid, `(() => {
            const preview = document.getElementById("eventRouteImportPreview");
            const summary = document.getElementById("eventRouteImportSummary");
            const items = document.querySelectorAll("#eventRouteImportList li");
            return Boolean(
              preview && !preview.classList.contains("hidden")
              && summary && summary.textContent.includes("2 stops")
              && items.length === 2
            );
          })()`),
          "#eventRouteImportPreview showing 2 imported stops",
        );
      },
    });

    await runPageScenario(cdp, {
      label: "On-demand server checks and management capabilities",
      url: origin + "/admin?demo=1",
      apiRequests,
      checkFn: async (client, sid) => {
        const read = expression => evaluateJson(client, sid, expression);
        await waitForDemoReady(client, sid, "admin");
        await waitFor(() => read('document.getElementById("serverChecksRunBtn")?.offsetWidth > 0'), "Server checks ready");
        if (await read('document.querySelector("#serverChecksBody [data-store]") !== null')) throw new Error("Checks ran before click");
        for (let n = 0; n < 2; n++) {
          await read('document.getElementById("serverChecksRunBtn").click()');
          await waitFor(() => read('document.querySelectorAll("#serverChecksBody [data-store]").length === 8'), "Eight store statuses");
          await read('document.querySelector("#serverChecksBody summary").click()');
          await waitFor(() => read('document.querySelector("#serverChecksBody li")?.offsetWidth > 0'), "Management methods visible");
          if (!await read('document.getElementById("serverChecksStatus").textContent.includes("Simulated")')) throw new Error("Missing demo label");
        }
        await waitFor(() => read('document.getElementById("serverChecksBackupBtn")?.offsetWidth > 0 && !document.getElementById("serverChecksBackupBtn").disabled'), "Backup button ready");
        await read('document.getElementById("serverChecksBackupBtn").click()');
        await waitFor(() => read('document.getElementById("serverChecksStatus").textContent.includes("Simulated backup downloaded")'), "Backup status updated");
        if (!await read('document.getElementById("serverChecksStatus").textContent.includes("no server requests")')) throw new Error("Missing backup no-request copy");
        await waitFor(() => read('!document.getElementById("serverChecksBackupBtn").disabled'), "Backup button re-enabled");
      },
    });

    await runPageScenario(cdp, {
      label: "Region refresh validation and pause",
      url: origin + "/admin?demo=1",
      apiRequests,
      checkFn: async (client, sid) => {
        const read = expression => evaluateJson(client, sid, expression);
        await waitForDemoReady(client, sid, "admin");
        await read('document.querySelector("button[data-view=rendering]").click()');
        await waitFor(() => read("refreshRegionBtn.offsetWidth > 0"), "Region controls");
        await read("renderRegionXInput.value = '0.5'; refreshRegionBtn.click()");
        assert.equal(await read("renderRegionXInput.validity.valid"), false);
        await read("renderRegionXInput.value = '-1'; refreshRegionBtn.click()");
        await waitFor(() => read('renderFeedback.textContent.includes("Queued refresh for region (-1, 0)")'), "Queued region");
        await read("stopRenderBtn.click()");
        await waitFor(() => read("!stopRenderBtn.disabled"), "Render queue stopped");
        await read("refreshRegionBtn.click()");
        await waitFor(() => read('renderFeedback.textContent.includes("paused")'), "Paused region");
      },
    });

    await runPageScenario(cdp, {
      label: "Server Ops tuning validation and local audit",
      url: origin + "/admin?demo=1",
      apiRequests,
      checkFn: async (client, sid) => {
        const read = expression => evaluateJson(client, sid, expression);
        await waitForDemoReady(client, sid, "admin");
        await read('document.querySelector("button[data-view=experiments]").click()');
        const tps = 'document.querySelector("#tuningForm [name=alertTpsThreshold]")';
        await waitFor(() => read(tps + '?.value === "18"'), "Tuning defaults");
        for (const value of [0, 17]) {
          await read(`(() => {
            const input = ${tps};
            input.value = ${value};
            input.dispatchEvent(new Event("input", {bubbles: true}));
            document.getElementById("tuningForm").requestSubmit();
          })()`);
          if (!value) assert.equal(await read(tps + '.getAttribute("aria-invalid")'), "true");
        }
        await waitFor(() => read('document.getElementById("tuningFeedback").textContent.includes("Saved")'),
          "Local tuning saved");
        assert.ok(await read('document.getElementById("experimentHistory").textContent.includes("17")'));
      },
    });

    for (const admin of [false, true]) {
      await runPageScenario(cdp, {
        label: (admin ? "Server Ops" : "Map") + " keyboard commands and themes",
        url: origin + (admin ? "/admin" : "/") + "?demo=1",
        apiRequests,
        checkFn: async (client, sid) => {
          await waitForDemoReady(client, sid, admin ? "admin" : "map");
          await checkCommands(client, sid, admin);
        },
      });
    }
    await runPageScenario(cdp, {
      label: "Embedded atlas in desktop and mobile frames",
      url: origin + "/?demo=1",
      apiRequests,
      checkViewports: false,
      checkFn: async (client, sid) => {
        await waitForDemoReady(client, sid, "map");
        await checkEmbed(client, sid);
      },
    });

    // Direct file:// Demo Preview (ensures shared/atlas-domain.js works offline with zero CORS errors)
    const fileUrl = pathToFileURL(path.join(webRoot, "index.html")).href;
    for (const kind of ["tour", "incident"]) {
      const url = kind === "tour" ? origin + "/?replay=1" : fileUrl + "?replay=1";
      await runPageScenario(cdp, {
        label: kind === "tour" ? "Offline tour replay over static HTTP" : "Offline incident replay from file://",
        url,
        apiRequests,
        checkFn: async (client, sid) => {
          const read = expression => evaluateJson(client, sid, expression);
          await waitFor(() => read('document.getElementById("replayPanel")?.open'), "Replay picker open");
          const frames = kind === "tour"
            ? [{ atMs: 0, phase: "start" }, { atMs: 9000, phase: "end", attendance: 3, completed: 2 }]
            : [{ atMs: 0, mspt: 12, tps: 20 }, { atMs: 4500, mspt: 85.5, tps: 12 }];
          await read(`(() => {
            const tile = document.createElement("canvas");
            tile.width = tile.height = 512;
            const ctx = tile.getContext("2d");
            ctx.fillStyle = "#58ae71";
            ctx.fillRect(0, 0, 512, 512);
            const bundle = {
              schemaVersion: 1, kind: ${JSON.stringify(kind)}, frames: ${JSON.stringify(frames)},
              pins: [{dimension:"minecraft:overworld",x:5,y:65,z:8},{dimension:"minecraft:overworld",x:100,y:66,z:100}],
              route: [0, 1],
              tiles: [{dim:"minecraft:overworld",rx:0,rz:0,png:tile.toDataURL().split(",")[1]}]
            };
            const transfer = new DataTransfer();
            transfer.items.add(new File([JSON.stringify(bundle)], "replay.json", {type:"application/json"}));
            replayFile.files = transfer.files;
            replayFile.dispatchEvent(new Event("change"));
          })()`);
          await waitFor(() => read('replayFeedback.textContent === "Replay loaded."'), "Replay loaded");
          assert.equal(await read('connectionLabel.textContent'), "REPLAY");
          await read('replaySeek.value = "1"; replaySeek.dispatchEvent(new Event("input"))');
          assert.ok((await read("replaySummary.textContent")).includes(kind === "tour" ? "2 completed" : "85.5 MSPT"));
          await read('replaySeek.value = "0"; replaySeek.dispatchEvent(new Event("input"))');
          assert.ok((await read("replaySummary.textContent")).includes(kind === "tour" ? "Tour begins" : "12 MSPT"));
          await read('replayPanel.close()');
          assert.equal(await read('performance.getEntriesByType("resource").filter(e=>e.name.includes("/api/")).length'), 0);
        },
      });
    }
    await runPageScenario(cdp, {
      label: "file:// Map Demo Preview (offline index.html)",
      url: fileUrl,
      apiRequests,
      checkViewports: false,
      checkFn: async (client, sid) => {
        await waitFor(
          () => evaluateJson(client, sid, `(() => {
            const pill = document.getElementById("connectionPill");
            const serverName = document.getElementById("serverName");
            return Boolean(
              window.McWebViewAtlasDomain
              && document.getElementById("mapCanvas")
              && pill && pill.classList.contains("demo")
              && serverName && serverName.textContent.includes("Demo Preview")
            );
          })()`),
          "file:// Demo Preview booted with McWebViewAtlasDomain",
        );
      },
    });

    if (apiRequests.length > 0) {
      throw new Error(`Unexpected /api/ requests observed: ${apiRequests.join(", ")}`);
    }
    console.log(`All Demo Preview smoke checks passed with 0 /api/ requests in ${Date.now() - startedAt} ms.`);
  } finally {
    if (cdp) cdp.close();
    await stopBrowser(proc, userDataDir);
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

main().catch((err) => {
  console.error(`FAIL: ${err.message || err}`);
  if (process.env.GITHUB_ACTIONS === "true") {
    const message = String(err.message || err).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
    console.error("::error title=Demo Preview smoke check::" + message);
  }
  process.exit(1);
});
