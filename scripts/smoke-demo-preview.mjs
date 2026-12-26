#!/usr/bin/env node
// Headless Chrome/Chromium/Edge Demo Preview smoke check (zero external npm dependencies).
// Usage: node scripts/smoke-demo-preview.mjs [--require-browser] [--optional]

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
  ["/style.css", { file: "style.css", type: "text/css; charset=utf-8" }],
  ["/app.js", { file: "app.js", type: "application/javascript; charset=utf-8" }],
  ["/admin.js", { file: "admin.js", type: "application/javascript; charset=utf-8" }],
  ["/shared/atlas-domain.js", { file: "shared/atlas-domain.js", type: "application/javascript; charset=utf-8" }],
  ["/web/shared/atlas-domain.js", { file: "shared/atlas-domain.js", type: "application/javascript; charset=utf-8" }],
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
  throw new Error(`Timed out waiting for: ${label}${suffix}`);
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
    if (metrics.scrollWidth > metrics.innerWidth) {
      throw new Error(
        `${label}: horizontal overflow at ${vp.width}x${vp.height} (scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth})`,
      );
    }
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
    exceptions.push(text);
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

    // Scenario 1: HTTP Map Demo Preview with deep-linked pin card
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

    // Scenario 2: HTTP Admin Demo Preview + Community route import preview
    await runPageScenario(cdp, {
      label: "HTTP Admin Demo Preview (/admin.html?demo=1 + route import)",
      url: `${origin}/admin.html?demo=1`,
      apiRequests,
      checkFn: async (client, sid) => {
        await waitFor(
          () => evaluateJson(client, sid, `(() => {
            const dash = document.getElementById("adminDashboard");
            const tab = document.querySelector('button[data-view="community"]');
            return Boolean(window.McWebViewAtlasDomain && dash && !dash.classList.contains("hidden") && tab);
          })()`),
          "window.McWebViewAtlasDomain + #adminDashboard visible",
        );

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

    // Scenario 3: Direct file:// Demo Preview (ensures shared/atlas-domain.js works offline with zero CORS errors)
    const fileUrl = pathToFileURL(path.join(webRoot, "index.html")).href;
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
  process.exit(1);
});
