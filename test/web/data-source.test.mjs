import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataSourcePath = path.resolve(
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
  "data-source.js",
);

const require = createRequire(import.meta.url);
const DataSource = require(dataSourcePath);
const encoder = new TextEncoder();

async function withGlobals(overrides, fn) {
  const saved = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    if (value === undefined) {
      delete globalThis[key];
    } else {
      Object.defineProperty(globalThis, key, {
        value,
        configurable: true,
        writable: true,
        enumerable: true,
      });
    }
  }
  try {
    return await fn();
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeout = 1500, interval = 5, message = "condition" } = {}) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeout) {
      throw new Error(`Timed out waiting for ${message}`);
    }
    await sleep(interval);
  }
}

function makeStream() {
  let controller;
  let canceled = false;
  const stream = new ReadableStream({
    start(next) {
      controller = next;
    },
    cancel() {
      canceled = true;
    },
  });
  return {
    stream,
    get canceled() {
      return canceled;
    },
    enqueue(chunk) {
      const value = typeof chunk === "string" ? encoder.encode(chunk) : chunk;
      try {
        controller.enqueue(value);
      } catch {
        // Stream already closed/cancelled.
      }
    },
    close() {
      try {
        controller.close();
      } catch {
        // Stream already closed/errored.
      }
    },
  };
}

function attachAbortClose(signal, handle) {
  if (!signal) return;
  if (signal.aborted) {
    handle.close();
    return;
  }
  signal.addEventListener("abort", () => handle.close(), { once: true });
}

function sseResponse(stream, { status = 200, contentType = "text/event-stream; charset=utf-8" } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return String(name).toLowerCase() === "content-type" ? contentType : null;
      },
    },
    body: stream,
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return String(name).toLowerCase() === "content-type"
          ? "application/json"
          : null;
      },
    },
    async json() {
      return body;
    },
  };
}

function createFakeDocument() {
  const appended = [];
  const head = {
    appendChild(script) {
      appended.push(script);
      script.parentNode = head;
      return script;
    },
  };
  const doc = {
    head,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        attrs: {},
        style: {},
        setAttribute(name, value) {
          this.attrs[name] = value;
        },
      };
    },
  };
  return { doc, appended };
}

test("exports frozen McWebViewDataSource on globalThis and CommonJS", () => {
  assert.equal(globalThis.McWebViewDataSource, DataSource);
  assert.equal(Object.isFrozen(DataSource), true);
  for (const name of [
    "createSseParser",
    "createStreamSubscription",
    "loadDemoAdapter",
    "createLiveMapAdapter",
    "createLiveAdminAdapter",
  ]) {
    assert.equal(typeof DataSource[name], "function");
  }
});

test("createSseParser handles split UTF-8 chunks, CRLF, multi-line data, comments, events, and ids", () => {
  const events = [];
  const comments = [];
  const parser = DataSource.createSseParser(
    (event) => events.push(event),
    { onComment: (comment) => comments.push(comment) },
  );

  const text = "event: status\r\ndata: {\"msg\":\"café 🌍\"}\r\nid: evt-7\r\n\r\n";
  for (const byte of encoder.encode(text)) {
    parser.feed(new Uint8Array([byte]));
  }
  parser.flush();

  assert.deepEqual(events, [
    { event: "status", data: "{\"msg\":\"café 🌍\"}", id: "evt-7" },
  ]);
  assert.deepEqual(comments, []);

  events.length = 0;
  comments.length = 0;
  parser.feed(": keepalive\r\n\r\n");
  parser.feed("event: ignored\r");
  parser.feed("\ndata: first line\r\ndata: second line\r\nid: 12\r\n\r\n");
  parser.feed("data: default message\n\n");
  parser.feed("event: custom\ndata: {\"ok\":true}\n\n");
  parser.feed("data: trailing");
  parser.flush();

  assert.deepEqual(comments, ["keepalive"]);
  assert.deepEqual(events, [
    { event: "ignored", data: "first line\nsecond line", id: "12" },
    { event: "message", data: "default message", id: "12" },
    { event: "custom", data: "{\"ok\":true}", id: "12" },
    { event: "message", data: "trailing", id: "12" },
  ]);
});

test("createStreamSubscription delivers status SSE events without polling", async () => {
  const handle = makeStream();
  const calls = [];
  const received = [];
  const transports = [];
  const adapter = DataSource.createLiveMapAdapter({
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      attachAbortClose(init.signal, handle);
      queueMicrotask(() => {
        handle.enqueue("event: status\ndata: {\"tps\":20,\"players\":2}\n\n");
        handle.enqueue("event: ignored\ndata: {\"skip\":true}\n\n");
      });
      return Promise.resolve(sseResponse(handle.stream));
    },
  });
  const subscription = adapter.subscribeStatus({
    onData: (data, source) => received.push({ data, source }),
    onTransportChange: (transport) => transports.push(transport),
    pollIntervalMs: 15,
    staleTimeoutMs: 1000,
    retrySseMs: 1000,
  });
  subscription.start();
  await waitFor(() => received.length >= 1, { message: "status SSE payload" });

  assert.equal(subscription.getTransport(), "sse");
  assert.deepEqual(received, [{ data: { tps: 20, players: 2 }, source: "sse" }]);
  assert.deepEqual(transports, ["sse"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/stream");
  assert.equal(calls[0].init.headers["X-Admin-Token"], undefined);

  await sleep(40);
  assert.equal(calls.length, 1);
  subscription.stop();
  assert.equal(subscription.getTransport(), "stopped");
  assert.equal(calls[0].init.signal.aborted, true);
});

test("createStreamSubscription delivers admin SSE deltas and sends X-Admin-Token", async () => {
  const handle = makeStream();
  const calls = [];
  const received = [];
  const adapter = DataSource.createLiveAdminAdapter({
    getToken: () => "secret-token",
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      attachAbortClose(init.signal, handle);
      queueMicrotask(() => {
        handle.enqueue("event: admin\ndata: {\"type\":\"metrics\",\"tps\":19.8}\n\n");
      });
      return Promise.resolve(sseResponse(handle.stream));
    },
  });
  const subscription = adapter.subscribeAdmin({
    onData: (data, source) => received.push({ data, source }),
    pollIntervalMs: 1000,
    staleTimeoutMs: 1000,
    retrySseMs: 1000,
  });
  subscription.start();
  await waitFor(() => received.length >= 1, { message: "admin SSE payload" });

  assert.equal(subscription.getTransport(), "sse");
  assert.deepEqual(received, [{ data: { type: "metrics", tps: 19.8 }, source: "sse" }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/admin/stream");
  assert.equal(calls[0].init.headers["X-Admin-Token"], "secret-token");
  assert.equal(calls[0].init.cache, "no-store");

  subscription.stop();
  assert.equal(calls[0].init.signal.aborted, true);
});

test("createStreamSubscription falls back to polling on early stream close with one timer", async () => {
  const firstHandle = makeStream();
  const fetchCalls = [];
  const transports = [];
  const received = [];
  let pollCalls = 0;

  const subscription = DataSource.createStreamSubscription({
    url: "/api/stream",
    eventName: "status",
    fetchImpl: (url, init) => {
      fetchCalls.push({ url, init });
      attachAbortClose(init.signal, firstHandle);
      queueMicrotask(() => {
        firstHandle.enqueue("event: status\ndata: {\"tps\":20}\n\n");
        firstHandle.close();
      });
      return Promise.resolve(sseResponse(firstHandle.stream));
    },
    pollFn: async () => {
      pollCalls += 1;
      received.push({ source: "polling", pollCalls });
    },
    onData: (data, source) => received.push({ source, data }),
    onTransportChange: (transport) => transports.push(transport),
    pollIntervalMs: 20,
    staleTimeoutMs: 500,
    retrySseMs: 5000,
  });
  subscription.start();
  await waitFor(
    () => subscription.getTransport() === "polling" && pollCalls >= 1,
    { message: "polling fallback after stream close" },
  );

  assert.deepEqual(transports, ["sse", "polling"]);
  assert.equal(received[0].source, "sse");
  assert.deepEqual(received[0].data, { tps: 20 });
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].init.signal.aborted, true);

  await sleep(85);
  const pollCountAtCheckpoint = pollCalls;
  assert.ok(
    pollCountAtCheckpoint >= 3 && pollCountAtCheckpoint <= 7,
    `expected one polling interval (~4 calls), got ${pollCountAtCheckpoint}`,
  );

  subscription.stop();
  const stoppedCount = pollCalls;
  await sleep(60);
  assert.equal(pollCalls, stoppedCount, "stop() must cancel the polling timer");
  assert.equal(subscription.getTransport(), "stopped");
});

test("createStreamSubscription falls back to polling when a buffering stream stalls", async () => {
  const stalledHandle = makeStream();
  const fetchCalls = [];
  const transports = [];
  let pollCalls = 0;

  const subscription = DataSource.createStreamSubscription({
    url: "/api/stream",
    eventName: "status",
    fetchImpl: (url, init) => {
      fetchCalls.push({ url, init });
      attachAbortClose(init.signal, stalledHandle);
      return Promise.resolve(sseResponse(stalledHandle.stream));
    },
    pollFn: async () => {
      pollCalls += 1;
    },
    onTransportChange: (transport) => transports.push(transport),
    pollIntervalMs: 25,
    staleTimeoutMs: 30,
    retrySseMs: 5000,
  });
  subscription.start();
  await waitFor(
    () => subscription.getTransport() === "polling" && pollCalls >= 1,
    { message: "polling fallback after stale SSE timeout", timeout: 1000 },
  );

  assert.deepEqual(transports, ["sse", "polling"]);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].init.signal.aborted, true);
  assert.equal(stalledHandle.canceled || fetchCalls[0].init.signal.aborted, true);

  await sleep(70);
  const pollCountAtCheckpoint = pollCalls;
  assert.ok(
    pollCountAtCheckpoint >= 2 && pollCountAtCheckpoint <= 5,
    `expected one polling interval, got ${pollCountAtCheckpoint}`,
  );

  subscription.stop();
  const stoppedCount = pollCalls;
  await sleep(60);
  assert.equal(pollCalls, stoppedCount);
  assert.equal(subscription.getTransport(), "stopped");
});

test("createStreamSubscription retries SSE and cancels polling when SSE reconnects", async () => {
  const retryHandle = makeStream();
  const fetchCalls = [];
  const transports = [];
  const received = [];
  let pollCalls = 0;

  const subscription = DataSource.createStreamSubscription({
    url: "/api/stream",
    eventName: "status",
    fetchImpl: (url, init) => {
      fetchCalls.push({ url, init });
      if (fetchCalls.length === 1) {
        return Promise.resolve({
          ok: false,
          status: 502,
          headers: { get: () => "text/plain" },
          body: null,
        });
      }
      attachAbortClose(init.signal, retryHandle);
      queueMicrotask(() => {
        retryHandle.enqueue("event: status\ndata: {\"tps\":20,\"reconnected\":true}\n\n");
      });
      return Promise.resolve(sseResponse(retryHandle.stream));
    },
    pollFn: async () => {
      pollCalls += 1;
    },
    onData: (data, source) => received.push({ data, source }),
    onTransportChange: (transport) => transports.push(transport),
    pollIntervalMs: 15,
    staleTimeoutMs: 500,
    retrySseMs: 40,
  });
  subscription.start();
  await waitFor(
    () => subscription.getTransport() === "sse" && received.length >= 1,
    { message: "SSE reconnect", timeout: 1000 },
  );

  assert.deepEqual(transports, ["sse", "polling", "sse"]);
  assert.equal(fetchCalls.length, 2);
  assert.deepEqual(received[0], {
    data: { tps: 20, reconnected: true },
    source: "sse",
  });

  const pollsAfterReconnect = pollCalls;
  await sleep(65);
  assert.equal(pollCalls, pollsAfterReconnect, "polling timer must be cancelled after reconnect");
  subscription.stop();
  assert.equal(retryHandle.canceled || fetchCalls[1].init.signal.aborted, true);
});

test("createStreamSubscription stops immediately on 401/503 auth responses without polling", async () => {
  for (const status of [401, 503]) {
    const fetchCalls = [];
    const authErrors = [];
    let pollCalls = 0;
    const adapter = DataSource.createLiveAdminAdapter({
      getToken: () => "admin-token",
      fetchImpl: (url, init) => {
        fetchCalls.push({ url, init });
        return Promise.resolve({
          ok: false,
          status,
          headers: { get: () => "application/json" },
          body: null,
        });
      },
    });
    const subscription = adapter.subscribeAdmin({
      onAuthError: (code) => authErrors.push(code),
      pollIntervalMs: 10,
      staleTimeoutMs: 100,
      retrySseMs: 10,
    });
    subscription.start();
    await waitFor(() => authErrors.length === 1, { message: `auth error ${status}` });
    await sleep(40);

    assert.deepEqual(authErrors, [status]);
    assert.equal(subscription.getTransport(), "stopped");
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "/api/admin/stream");
    assert.equal(fetchCalls[0].init.headers["X-Admin-Token"], "admin-token");
    subscription.stop();
    assert.equal(pollCalls, 0);
  }
});

test("createStreamSubscription falls back to polling on 503 when no onAuthError handler is set", async () => {
  let pollCalls = 0;
  const subscription = DataSource.createStreamSubscription({
    url: "/api/stream",
    eventName: "status",
    fetchImpl: () => Promise.resolve({
      ok: false,
      status: 503,
      headers: { get: () => "application/json" },
      body: null,
    }),
    pollFn: async () => {
      pollCalls += 1;
    },
    pollIntervalMs: 20,
    staleTimeoutMs: 100,
    retrySseMs: 5000,
  });
  subscription.start();
  await waitFor(
    () => subscription.getTransport() === "polling" && pollCalls >= 1,
    { message: "public /api/stream 503 must fall back to polling" },
  );
  subscription.stop();
  assert.ok(pollCalls >= 1);
});

test("loadDemoAdapter returns cached globals and injects one script per concurrent load", async () => {
  const cached = { marker: "cached-map" };
  await withGlobals({ McWebViewMapDemoAdapter: cached }, async () => {
    assert.equal(await DataSource.loadDemoAdapter("map"), cached);
  });

  const { doc, appended } = createFakeDocument();
  await withGlobals(
    { document: doc, McWebViewMapDemoAdapter: undefined },
    async () => {
      const first = DataSource.loadDemoAdapter("map");
      const second = DataSource.loadDemoAdapter("map");
      assert.equal(appended.length, 1);
      assert.equal(appended[0].src, "shared/demo-adapter.js");
      assert.equal(appended[0].attrs.src, "shared/demo-adapter.js");

      const loaded = { marker: "loaded-map" };
      globalThis.McWebViewMapDemoAdapter = loaded;
      appended[0].onload();
      const [a, b] = await Promise.all([first, second]);
      assert.equal(a, loaded);
      assert.equal(b, loaded);
      assert.equal(appended.length, 1);
    },
  );
});

test("loadDemoAdapter cleans up a failed load so admin retry succeeds", async () => {
  const { doc, appended } = createFakeDocument();
  await withGlobals(
    { document: doc, McWebViewAdminDemoAdapter: undefined },
    async () => {
      const first = DataSource.loadDemoAdapter("admin");
      const firstRejection = assert.rejects(first, /Failed to load demo adapter/);
      assert.equal(appended.length, 1);
      assert.equal(appended[0].src, "shared/demo-admin-adapter.js");
      appended[0].onerror();
      await firstRejection;

      const second = DataSource.loadDemoAdapter("admin");
      assert.equal(appended.length, 2);
      assert.equal(appended[1].src, "shared/demo-admin-adapter.js");
      const loaded = { marker: "loaded-admin" };
      globalThis.McWebViewAdminDemoAdapter = loaded;
      appended[1].onload();
      assert.equal(await second, loaded);
    },
  );
});

test("createLiveMapAdapter exposes capabilities, URLs, mutations, and abortAll", async () => {
  const calls = [];
  const pending = [];
  const adapter = DataSource.createLiveMapAdapter({
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      if (url === "/api/status" && pending.length === 0) {
        pending.push({ url, init });
        return new Promise((resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    },
  });

  assert.equal(adapter.mode, "live");
  assert.equal(adapter.isDemo, false);
  assert.equal(adapter.scopeKey, "live");
  assert.deepEqual(adapter.capabilities, {
    canToggleLive: false,
    showDemoBanner: false,
    showWalkthrough: false,
    showTourBar: false,
    allowEmptyDemoButton: true,
  });
  assert.equal(Object.isFrozen(adapter.capabilities), true);
  assert.equal(
    adapter.getTileUrl("minecraft:the_nether", 1, -2, 7),
    "/api/tiles?dim=minecraft%3Athe_nether&x=1&z=-2&v=7",
  );
  const lod = new URL(adapter.getTileUrl("minecraft:the_nether", -1, 2, 7, "biome", 16), "http://localhost");
  assert.equal(lod.searchParams.get("layer"), "biome");
  assert.equal(lod.searchParams.get("scale"), "16");
  assert.equal(lod.searchParams.get("rx") ?? lod.searchParams.get("x"), "-1");
  assert.equal(adapter.getEventIcsUrl("event 1"), "/api/community/event.ics?id=event%201");

  const aborted = adapter.fetchStatus();
  await waitFor(() => pending.length === 1, { message: "pending status request" });
  adapter.abortAll();
  await assert.rejects(aborted, /aborted/);

  await adapter.fetchCommunity();
  await adapter.fetchCollections();
  await adapter.fetchCoverage({ dim: "minecraft:overworld", minRx: 1, maxRx: 2 });
  await adapter.fetchInspect("minecraft:overworld", 3, 4);
  await adapter.saveCollection({ id: "c1", payload: { name: "One" } });
  await adapter.saveCollection({ payload: { name: "Two" } });
  await adapter.savePin({ payload: { name: "Pin" } });
  await adapter.savePin({ id: "p1", payload: { name: "Edited" } });
  await adapter.deletePin("p 1");

  const recent = calls.slice(-9);
  assert.equal(recent[0].url, "/api/community");
  assert.equal(recent[1].url, "/api/collections");
  assert.equal(recent[2].url, "/api/coverage?dim=minecraft%3Aoverworld&minRx=1&maxRx=2");
  assert.equal(recent[3].url, "/api/inspect?dim=minecraft%3Aoverworld&x=3&z=4");
  assert.equal(recent[4].url, "/api/collections?id=c1");
  assert.equal(recent[4].init.method, "PUT");
  assert.equal(recent[4].init.body, JSON.stringify({ name: "One" }));
  assert.equal(recent[4].init.headers["Content-Type"], "application/json");
  assert.equal(recent[5].url, "/api/collections");
  assert.equal(recent[5].init.method, "POST");
  assert.equal(recent[6].url, "/api/pins");
  assert.equal(recent[6].init.method, "POST");
  assert.equal(recent[7].url, "/api/pins?id=p1");
  assert.equal(recent[7].init.method, "PUT");
  assert.equal(calls.at(-1).url, "/api/pins?id=p%201");
  assert.equal(calls.at(-1).init.method, "DELETE");
});

test("createLiveAdminAdapter attaches token and maps backup/download helpers", async () => {
  const calls = [];
  const adapter = DataSource.createLiveAdminAdapter({
    getToken: () => "live-token",
    fetchImpl: (url, init = {}) => {
      calls.push({ url, init });
      if (url === "/api/admin/backup") {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: {
            get(name) {
              return String(name).toLowerCase() === "content-disposition"
                ? "attachment; filename=\"mc-webview-atlas-backup-2026.zip\""
                : null;
            },
          },
          blob: async () => ({ size: 42 }),
        });
      }
      if (url === "/api/admin/backup-auth") {
        return Promise.resolve({ ok: false, status: 401, headers: { get: () => null } });
      }
      return Promise.resolve(jsonResponse({}, 200));
    },
  });

  await adapter.fetchMetricsAndPlayers();
  assert.deepEqual(calls.slice(0, 2).map((call) => call.url), [
    "/api/admin/metrics",
    "/api/admin/players",
  ]);
  assert.equal(calls[0].init.headers["X-Admin-Token"], "live-token");
  assert.equal(calls[0].init.cache, "no-store");

  await adapter.fetchPortalPairs(new AbortController().signal);
  assert.ok(calls.at(-1).init.signal);
  await adapter.mutatePortalPair({ removeId: "pair 1" });
  assert.equal(calls.at(-1).url, "/api/admin/portal-pairs?id=pair%201");
  assert.equal(calls.at(-1).init.method, "DELETE");
  await adapter.mutatePortalPair({ payload: { id: "pair-2" } });
  assert.equal(calls.at(-1).url, "/api/admin/portal-pairs");
  assert.equal(calls.at(-1).init.method, "POST");
  await adapter.fetchCommunity();
  await adapter.mutateCommunity({ action: "publish" });
  await adapter.fetchTourProgress("evt 1");
  await adapter.fetchAccess();
  await adapter.mutateAccess({ uuid: "u1", action: "block" });
  await adapter.fetchDiagnostics(["storage", "runtime"]);
  await adapter.fetchPlayerSession("uuid/1");
  await adapter.sendAlertTest();
  await adapter.fetchChunkActivity("minecraft:overworld");
  await adapter.fetchIncidents();
  await adapter.mutateExperiment({ id: "x", enabled: true });
  await adapter.fetchTuning();
  await adapter.saveTuning({ values: {}, revision: 1 });
  await adapter.fetchDoctor();
  await adapter.fetchHistory("24h");
  await adapter.mutateRender({ action: "stop" });
  await adapter.sendDiscordTest();

  const backup = await adapter.downloadBackup();
  assert.equal(backup.filename, "mc-webview-atlas-backup-2026.zip");
  assert.equal(backup.blob.size, 42);
  assert.equal(backup.response.status, 200);
  assert.equal(calls.find((call) => call.url === "/api/admin/diagnostics?sections=storage%2Cruntime") !== undefined, true);
  assert.equal(calls.find((call) => call.url === "/api/admin/player-session?uuid=uuid%2F1") !== undefined, true);
  assert.equal(calls.find((call) => call.url === "/api/admin/chunk-activity?dim=minecraft%3Aoverworld") !== undefined, true);
  assert.equal(calls.find((call) => call.url === "/api/admin/tour-progress?eventId=evt%201") !== undefined, true);
  assert.equal(calls.find((call) => call.url === "/api/admin/history?range=24h") !== undefined, true);

  const authFail = await DataSource.createLiveAdminAdapter({
    getToken: () => "",
    fetchImpl: async () => ({ ok: false, status: 401 }),
  }).downloadBackup();
  assert.deepEqual(authFail, { authError: 401 });
});

test("SSE deltas replace complete fields and reset the base on reconnect", async () => {
  const streams = [makeStream(), makeStream(), makeStream()];
  const received = [];
  let calls = 0;
  const subscription = DataSource.createStreamSubscription({
    url: "/api/stream",
    eventName: "status",
    fetchImpl: async (url, init) => {
      assert.equal(init.headers.Accept, "text/event-stream; profile=delta");
      const handle = streams[calls++];
      attachAbortClose(init.signal, handle);
      return sseResponse(handle.stream);
    },
    onData: data => received.push(data),
    retrySseMs: 15,
    staleTimeoutMs: 2000,
  });
  subscription.start();
  try {
    streams[0].enqueue('event: status\ndata: {"pins":[1],"stats":{"x":1,"y":2}}\n\n');
    streams[0].enqueue('event: status-delta\ndata: {"stats":{"x":3},"added":null}\n\n');
    await waitFor(() => received.length === 2);
    assert.deepEqual(received[0].stats, { x: 1, y: 2 });
    assert.deepEqual(received[1], { pins: [1], stats: { x: 3 }, added: null });
    streams[0].enqueue("event: status-delta\ndata: {bad}\n\n");
    await waitFor(() => calls === 2);
    assert.equal(subscription.getTransport(), "polling");
    streams[1].enqueue('event: status-delta\ndata: {"pins":[2]}\n\n');
    await waitFor(() => calls === 3);
    assert.equal(received.length, 2);
    streams[2].enqueue('event: status\ndata: {"pins":[]}\n\n');
    await waitFor(() => received.length === 3);
    assert.deepEqual(received[2], { pins: [] });
    assert.equal(subscription.getTransport(), "sse");
  } finally {
    subscription.stop();
  }
});

test("a pending status poll cannot overwrite a reconnected SSE snapshot", async () => {
  const handle = makeStream();
  const received = [];
  let finishPoll;
  let attempts = 0;
  const adapter = DataSource.createLiveMapAdapter({
    fetchImpl: async (url, init) => {
      if (url === "/api/status") return new Promise(resolve => { finishPoll = resolve; });
      if (++attempts === 1) return { status: 503, ok: false };
      attachAbortClose(init.signal, handle);
      return sseResponse(handle.stream);
    },
  });
  const sub = adapter.subscribeStatus({ retrySseMs: 15, onData: data => received.push(data) });
  sub.start();
  try {
    await waitFor(() => attempts === 2 && finishPoll);
    assert.equal(sub.getTransport(), "polling");
    handle.enqueue('event: status\ndata: {"n":2}\n\n');
    await waitFor(() => received.length === 1);
    finishPoll({ ok: true, json: async () => ({ n: 1 }) });
    await sleep(15);
    assert.deepEqual(received, [{ n: 2 }]);
  } finally {
    sub.stop();
  }
});

test("explicit refresh works on a live stream and yields to the next frame", async () => {
  const handle = makeStream();
  const received = [];
  let resolveStatus;
  const adapter = DataSource.createLiveMapAdapter({
    fetchImpl: async (url, init) => {
      if (url === "/api/status") return new Promise(resolve => { resolveStatus = resolve; });
      attachAbortClose(init.signal, handle);
      return sseResponse(handle.stream);
    },
  });
  const sub = adapter.subscribeStatus({ onData: data => received.push(data.n) });
  sub.start();
  try {
    handle.enqueue('event: status\ndata: {"n":1}\n\n');
    await waitFor(() => received.length === 1);
    const first = sub.triggerPoll();
    resolveStatus({ ok: true, json: async () => ({ n: 2 }) });
    await first;
    assert.deepEqual(received, [1, 2]);
    const pending = sub.triggerPoll();
    handle.enqueue('event: status-delta\ndata: {"n":4}\n\n');
    await waitFor(() => received.length === 3);
    resolveStatus({ ok: true, json: async () => ({ n: 3 }) });
    await pending;
    assert.deepEqual(received, [1, 2, 4]);
  } finally {
    sub.stop();
  }
});
