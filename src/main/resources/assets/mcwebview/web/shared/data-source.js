(() => {
  "use strict";

  const STREAM_DEFAULTS = Object.freeze({
    pollIntervalMs: 1000,
    staleTimeoutMs: 25000,
    retrySseMs: 30000,
  });
  const ADMIN_POLL_INTERVAL_MS = 3000;

  function resolveFetch(fetchImpl) {
    if (typeof fetchImpl === "function") return fetchImpl;
    return (input, init) => {
      if (typeof globalThis.fetch !== "function") {
        throw new Error("fetch is unavailable");
      }
      return globalThis.fetch(input, init);
    };
  }

  function nonNegativeOr(value, fallback) {
    if (value === undefined || value === null || value === "") return fallback;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  }

  function isAuthStatus(status) {
    return status === 401 || status === 503;
  }

  function getHeader(headers, name) {
    if (!headers) return "";
    if (typeof headers.get === "function") {
      try {
        return headers.get(name) || "";
      } catch {
        return "";
      }
    }
    const lower = String(name).toLowerCase();
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lower) return headers[key] || "";
    }
    return "";
  }

  function isSseResponse(response) {
    if (!response || !response.ok) return false;
    const contentType = String(getHeader(response.headers, "content-type")).toLowerCase();
    if (!contentType.includes("text/event-stream")) return false;
    return Boolean(response.body && typeof response.body.getReader === "function");
  }

  function createSseParser(onEvent, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const handler = typeof onEvent === "function" ? onEvent : null;
    const onComment = typeof opts.onComment === "function" ? opts.onComment : null;
    const onActivity = typeof opts.onActivity === "function" ? opts.onActivity : null;
    const decoder = typeof globalThis.TextDecoder === "function"
      ? new globalThis.TextDecoder("utf-8")
      : null;

    let buffer = "";
    let pendingCR = false;
    let dataLines = [];
    let eventType = "";
    let lastEventId = null;

    function dispatch() {
      if (dataLines.length === 0) {
        eventType = "";
        return;
      }
      const event = {
        event: eventType || "message",
        data: dataLines.join("\n"),
        id: lastEventId,
      };
      dataLines = [];
      eventType = "";
      if (handler) handler(event);
    }

    function processLine(line) {
      if (line === "") {
        dispatch();
        return;
      }
      if (line.charAt(0) === ":") {
        const comment = line.slice(1).replace(/^ /, "");
        if (onComment) onComment(comment, line);
        if (onActivity) onActivity(comment, line);
        return;
      }
      const colon = line.indexOf(":");
      let field;
      let value;
      if (colon === -1) {
        field = line;
        value = "";
      } else {
        field = line.slice(0, colon);
        value = line.slice(colon + 1);
        if (value.charAt(0) === " ") value = value.slice(1);
      }
      if (field === "data") {
        dataLines.push(value);
      } else if (field === "event") {
        eventType = value;
      } else if (field === "id") {
        if (!value.includes("\u0000")) lastEventId = value;
      }
    }

    function consumeText(text) {
      if (!text) return;
      let pos = 0;
      if (pendingCR) {
        pendingCR = false;
        if (text.charAt(0) === "\n") pos = 1;
      }
      let lineStart = pos;
      for (let i = pos; i < text.length; i++) {
        const ch = text.charAt(i);
        if (ch === "\n" || ch === "\r") {
          const line = buffer + text.slice(lineStart, i);
          buffer = "";
          processLine(line);
          if (ch === "\r") {
            if (i + 1 < text.length) {
              if (text.charAt(i + 1) === "\n") i++;
            } else {
              pendingCR = true;
            }
          }
          lineStart = i + 1;
        }
      }
      if (lineStart < text.length) buffer += text.slice(lineStart);
    }

    function feed(chunk) {
      if (chunk === undefined || chunk === null) return;
      if (typeof chunk === "string") {
        consumeText(chunk);
        return;
      }
      const isBinary = (typeof Uint8Array !== "undefined" && chunk instanceof Uint8Array)
        || (typeof ArrayBuffer !== "undefined" && chunk instanceof ArrayBuffer)
        || (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView && ArrayBuffer.isView(chunk));
      if (isBinary) {
        if (decoder) {
          consumeText(decoder.decode(chunk, { stream: true }));
        } else {
          const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
          let text = "";
          for (let i = 0; i < bytes.length; i++) {
            text += String.fromCharCode(bytes[i]);
          }
          consumeText(text);
        }
        return;
      }
      consumeText(String(chunk));
    }

    function flush() {
      if (decoder) {
        const tail = decoder.decode();
        if (tail) consumeText(tail);
      }
      if (buffer.length > 0) {
        const line = buffer;
        buffer = "";
        processLine(line);
      }
      dispatch();
    }

    return { feed, flush };
  }

  function createStreamSubscription(options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const url = typeof opts.url === "string" ? opts.url : "";
    const eventName = typeof opts.eventName === "string" && opts.eventName
      ? opts.eventName
      : "message";
    const headers = opts.headers && typeof opts.headers === "object"
      ? Object.assign({}, opts.headers)
      : {};
    headers.Accept = "text/event-stream; profile=delta";
    const pollFn = typeof opts.pollFn === "function" ? opts.pollFn : null;
    const pollIntervalMs = nonNegativeOr(opts.pollIntervalMs, STREAM_DEFAULTS.pollIntervalMs);
    const staleTimeoutMs = nonNegativeOr(opts.staleTimeoutMs, STREAM_DEFAULTS.staleTimeoutMs);
    const retrySseMs = nonNegativeOr(opts.retrySseMs, STREAM_DEFAULTS.retrySseMs);
    const fetchImpl = resolveFetch(opts.fetchImpl);
    const onData = typeof opts.onData === "function" ? opts.onData : null;
    const onAuthError = typeof opts.onAuthError === "function" ? opts.onAuthError : null;
    const onError = typeof opts.onError === "function" ? opts.onError : null;
    const onTransportChange = typeof opts.onTransportChange === "function"
      ? opts.onTransportChange
      : null;

    let stopped = true;
    let transport = "stopped";
    let controller = null;
    let pollTimer = null;
    let retryTimer = null;
    let staleTimer = null;
    let pollInFlight = false;
    let sseToken = 0;
    let pollToken = 0;

    function emit(callback, ...args) {
      if (typeof callback !== "function") return;
      try {
        callback(...args);
      } catch {
        // Listener failures must not wedge the transport state machine.
      }
    }

    function clearPollTimer() {
      if (pollTimer !== null) {
        globalThis.clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function clearRetryTimer() {
      if (retryTimer !== null) {
        globalThis.clearTimeout(retryTimer);
        retryTimer = null;
      }
    }

    function clearStaleTimer() {
      if (staleTimer !== null) {
        globalThis.clearTimeout(staleTimer);
        staleTimer = null;
      }
    }

    function clearAllTimers() {
      clearPollTimer();
      clearRetryTimer();
      clearStaleTimer();
    }

    function abortActiveController() {
      if (!controller) return;
      const active = controller;
      controller = null;
      try {
        active.abort();
      } catch {
        // Ignore abort errors from already-finished requests.
      }
    }

    function setTransport(next) {
      if (transport === next) return;
      transport = next;
      emit(onTransportChange, next);
    }

    function armStaleWatchdog(token, mode) {
      clearStaleTimer();
      if (stopped || token !== sseToken || !(staleTimeoutMs > 0)) return;
      staleTimer = globalThis.setTimeout(() => {
        staleTimer = null;
        if (stopped || token !== sseToken) return;
        sseToken++;
        abortActiveController();
        if (mode === "retry") {
          if (transport === "polling") scheduleRetry();
        } else {
          enterPolling();
        }
      }, staleTimeoutMs);
    }

    function runPollOnce(token) {
      if (stopped || transport !== "polling" || token !== pollToken || pollInFlight) return;
      if (!pollFn) return;
      pollInFlight = true;
      let result;
      try {
        result = pollFn(() => !stopped && token === pollToken && transport === "polling");
      } catch (err) {
        pollInFlight = false;
        if (!stopped && token === pollToken) emit(onError, err);
        return;
      }
      if (result && typeof result.then === "function") {
        Promise.resolve(result)
          .catch((err) => {
            if (!stopped && token === pollToken && transport === "polling") emit(onError, err);
          })
          .finally(() => {
            if (token === pollToken) pollInFlight = false;
          });
      } else {
        pollInFlight = false;
      }
    }

    function scheduleRetry() {
      clearRetryTimer();
      if (stopped || transport !== "polling" || !(retrySseMs > 0)) return;
      retryTimer = globalThis.setTimeout(() => {
        retryTimer = null;
        if (stopped || transport !== "polling") return;
        void attemptSseRetry();
      }, retrySseMs);
    }

    function enterPolling() {
      if (stopped) return;
      clearAllTimers();
      abortActiveController();
      sseToken++;
      pollToken++;
      pollInFlight = false;
      setTransport("polling");
      const token = pollToken;
      runPollOnce(token);
      if (pollIntervalMs > 0) {
        clearPollTimer();
        pollTimer = globalThis.setInterval(() => {
          runPollOnce(token);
        }, pollIntervalMs);
      }
      scheduleRetry();
    }

    function handleStreamLoss(token, ac, mode) {
      if (stopped || token !== sseToken) return;
      clearStaleTimer();
      if (controller === ac) controller = null;
      try {
        ac.abort();
      } catch {
        // Ignore abort errors from already-finished requests.
      }
      if (mode === "retry") {
        if (transport === "polling") scheduleRetry();
      } else {
        enterPolling();
      }
    }

    async function readSseStream(response, token, ac, mode) {
      let reader;
      try {
        reader = response.body.getReader();
      } catch (err) {
        emit(onError, err);
        handleStreamLoss(token, ac, mode);
        return;
      }
      // A reconnect always needs its own full snapshot. Deltas replace whole fields.
      let snapshot = null;
      const parser = createSseParser((event) => {
        if (stopped || token !== sseToken) return;
        const delta = event.event === eventName + "-delta";
        if (!delta && event.event !== eventName && event.event !== "message") return;
        const data = JSON.parse(event.data);
        if (!data || typeof data !== "object" || Array.isArray(data) || (delta && !snapshot)) {
          throw new Error("Invalid SSE snapshot or missing delta base");
        }
        snapshot = delta ? { ...snapshot, ...data } : data;
        if (mode === "retry") {
          mode = "sse";
          clearAllTimers();
          pollInFlight = false;
          setTransport("sse");
          armStaleWatchdog(token, mode);
        }
        pollToken++; // Supersede manual refreshes started before this frame.
        emit(onData, snapshot, "sse");
      }, {
        onComment: () => {
          if (!stopped && token === sseToken) armStaleWatchdog(token, mode);
        },
      });
      try {
        while (true) {
          const chunk = await reader.read();
          if (stopped || token !== sseToken) {
            try {
              if (reader.cancel) void Promise.resolve(reader.cancel()).catch(() => {});
            } catch {
              // Ignore stream cancellation errors.
            }
            return;
          }
          if (chunk.done) break;
          armStaleWatchdog(token, mode);
          parser.feed(chunk.value);
          if (stopped || token !== sseToken) return;
        }
        if (stopped || token !== sseToken) return;
        try {
          parser.flush();
        } catch (err) {
          emit(onError, err);
        }
        if (stopped || token !== sseToken) return;
        handleStreamLoss(token, ac, mode);
      } catch (err) {
        if (stopped || token !== sseToken) return;
        if (!ac.signal || !ac.signal.aborted) emit(onError, err);
        handleStreamLoss(token, ac, mode);
      }
    }

    function stopForAuth(status) {
      stopped = true;
      sseToken++;
      pollToken++;
      pollInFlight = false;
      clearAllTimers();
      abortActiveController();
      transport = "stopped";
      emit(onAuthError, status);
    }

    async function connectSse() {
      if (stopped) return;
      clearAllTimers();
      abortActiveController();
      pollToken++;
      pollInFlight = false;
      const token = ++sseToken;
      const ac = new globalThis.AbortController();
      controller = ac;
      setTransport("sse");
      armStaleWatchdog(token, "sse");
      let response;
      try {
        response = await fetchImpl(url, { headers, cache: "no-store", signal: ac.signal });
      } catch (err) {
        if (stopped || token !== sseToken) return;
        clearStaleTimer();
        if (!ac.signal || !ac.signal.aborted) emit(onError, err);
        enterPolling();
        return;
      }
      if (stopped || token !== sseToken) return;
      if (onAuthError && isAuthStatus(response && response.status)) {
        stopForAuth(response.status);
        return;
      }
      if (!isSseResponse(response)) {
        enterPolling();
        return;
      }
      await readSseStream(response, token, ac, "sse");
    }

    async function attemptSseRetry() {
      if (stopped || transport !== "polling") return;
      clearRetryTimer();
      abortActiveController();
      const token = ++sseToken;
      const ac = new globalThis.AbortController();
      controller = ac;
      armStaleWatchdog(token, "retry");
      let response;
      try {
        response = await fetchImpl(url, { headers, cache: "no-store", signal: ac.signal });
      } catch (err) {
        if (stopped || token !== sseToken) return;
        clearStaleTimer();
        if (controller === ac) controller = null;
        if (!ac.signal || !ac.signal.aborted) emit(onError, err);
        scheduleRetry();
        return;
      }
      if (stopped || token !== sseToken) return;
      if (onAuthError && isAuthStatus(response && response.status)) {
        stopForAuth(response.status);
        return;
      }
      if (!isSseResponse(response)) {
        clearStaleTimer();
        if (controller === ac) controller = null;
        try {
          ac.abort();
        } catch {
          // Ignore abort errors from already-finished requests.
        }
        scheduleRetry();
        return;
      }
      // Keep polling until the retry actually delivers a valid frame.
      await readSseStream(response, token, ac, "retry");
    }

    function start() {
      if (!stopped) return;
      stopped = false;
      clearAllTimers();
      abortActiveController();
      pollToken++;
      pollInFlight = false;
      void connectSse();
    }

    function stop() {
      stopped = true;
      sseToken++;
      pollToken++;
      pollInFlight = false;
      clearAllTimers();
      abortActiveController();
      transport = "stopped";
    }

    function triggerPoll() {
      if (stopped || !pollFn) return Promise.resolve();
      if (transport === "polling") {
        runPollOnce(pollToken);
        return Promise.resolve();
      }
      const token = ++pollToken;
      const isCurrent = () => !stopped && token === pollToken;
      try {
        const result = pollFn(isCurrent);
        if (result && typeof result.then === "function") {
          return Promise.resolve(result).catch((err) => {
            if (!stopped) emit(onError, err);
          });
        }
        return Promise.resolve(result);
      } catch (err) {
        if (!stopped) emit(onError, err);
        return Promise.resolve();
      }
    }

    function getTransport() {
      return stopped ? "stopped" : transport;
    }

    return { start, stop, triggerPoll, getTransport };
  }

  const DEMO_ADAPTERS = Object.freeze({
    map: Object.freeze({
      globalName: "McWebViewMapDemoAdapter",
      script: "shared/demo-adapter.js",
    }),
    admin: Object.freeze({
      globalName: "McWebViewAdminDemoAdapter",
      script: "shared/demo-admin-adapter.js",
    }),
  });
  const demoAdapterPromises = new Map();

  function loadDemoAdapter(kind, options = {}) {
    const spec = DEMO_ADAPTERS[kind];
    if (!spec) {
      return Promise.reject(new Error(`Unknown demo adapter kind: ${String(kind)}`));
    }
    const existing = globalThis[spec.globalName];
    if (existing !== undefined && existing !== null) {
      return Promise.resolve(existing);
    }
    if (demoAdapterPromises.has(kind)) {
      return demoAdapterPromises.get(kind);
    }
    const opts = options && typeof options === "object" ? options : {};
    const doc = opts.document || globalThis.document;
    const src = typeof opts.scriptSrc === "string" && opts.scriptSrc
      ? opts.scriptSrc
      : spec.script;
    const promise = new Promise((resolve, reject) => {
      if (!doc || typeof doc.createElement !== "function") {
        reject(new Error(`Cannot load demo adapter without a document: ${src}`));
        return;
      }
      const head = doc.head || doc.body;
      if (!head || typeof head.appendChild !== "function") {
        reject(new Error(`Cannot load demo adapter without document.head: ${src}`));
        return;
      }
      const script = doc.createElement("script");
      script.src = src;
      script.async = true;
      if (typeof script.setAttribute === "function") {
        script.setAttribute("src", src);
      }
      script.onload = () => {
        const adapter = globalThis[spec.globalName];
        if (adapter === undefined || adapter === null) {
          reject(new Error(`Demo adapter global ${spec.globalName} was not registered.`));
          return;
        }
        resolve(adapter);
      };
      script.onerror = () => {
        reject(new Error(`Failed to load demo adapter script: ${src}`));
      };
      head.appendChild(script);
    }).then((adapter) => {
      demoAdapterPromises.delete(kind);
      return adapter;
    }, (error) => {
      demoAdapterPromises.delete(kind);
      throw error;
    });
    demoAdapterPromises.set(kind, promise);
    return promise;
  }

  function serializeQuery(params) {
    if (params === undefined || params === null) return "";
    if (typeof params === "string") return params.replace(/^\?/, "");
    if (typeof URLSearchParams !== "undefined" && params instanceof URLSearchParams) {
      return params.toString();
    }
    if (Array.isArray(params)) return new URLSearchParams(params).toString();
    if (typeof params === "object") {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null) continue;
        query.set(key, String(value));
      }
      return query.toString();
    }
    return String(params);
  }

  function withSignal(signal) {
    return signal ? { signal } : {};
  }

  function jsonRequest(method, payload, signal) {
    const init = {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    };
    if (signal) init.signal = signal;
    return init;
  }

  function createLiveMapAdapter(options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const fetchImpl = resolveFetch(opts.fetchImpl);
    const trackedControllers = new Set();

    function fetchTracked(url, init = {}, signal) {
      const controller = new globalThis.AbortController();
      trackedControllers.add(controller);
      let onExternalAbort = null;
      if (signal) {
        if (signal.aborted) {
          controller.abort();
        } else if (typeof signal.addEventListener === "function") {
          onExternalAbort = () => controller.abort();
          signal.addEventListener("abort", onExternalAbort, { once: true });
        }
      }
      const requestInit = Object.assign({}, init);
      if (!requestInit.cache) requestInit.cache = "no-store";
      requestInit.signal = controller.signal;
      const cleanup = () => {
        trackedControllers.delete(controller);
        if (signal && onExternalAbort && typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onExternalAbort);
        }
      };
      let result;
      try {
        result = fetchImpl(url, requestInit);
      } catch (error) {
        cleanup();
        return Promise.reject(error);
      }
      return Promise.resolve(result).finally(cleanup);
    }

    function fetchStatus(signal) {
      return fetchTracked("/api/status", {}, signal);
    }

    function fetchCommunity(signal) {
      return fetchTracked("/api/community", {}, signal);
    }

    function fetchCollections(signal) {
      return fetchTracked("/api/collections", {}, signal);
    }

    function saveCollection({ id, payload } = {}) {
      const url = id
        ? "/api/collections?id=" + encodeURIComponent(String(id))
        : "/api/collections";
      const method = id ? "PUT" : "POST";
      return fetchTracked(url, jsonRequest(method, payload));
    }

    function fetchCoverage(params, signal) {
      const query = serializeQuery(params);
      return fetchTracked("/api/coverage" + (query ? "?" + query : ""), {}, signal);
    }

    function fetchInspect(dim, rx, rz, signal) {
      const query = new URLSearchParams({
        dim: String(dim ?? ""),
        x: String(rx ?? ""),
        z: String(rz ?? ""),
      }).toString();
      return fetchTracked("/api/inspect?" + query, {}, signal);
    }

    function getTileUrl(dim, rx, rz, rev, layerOrOptions, scaleArg) {
      let layer = layerOrOptions;
      let scale = scaleArg;
      if (layerOrOptions && typeof layerOrOptions === "object") {
        layer = layerOrOptions.layer;
        scale = layerOrOptions.scale;
      }
      let url = "/api/tiles?dim=" + encodeURIComponent(String(dim ?? ""))
        + "&x=" + encodeURIComponent(String(rx ?? ""))
        + "&z=" + encodeURIComponent(String(rz ?? ""))
        + "&v=" + encodeURIComponent(String(rev ?? ""));
      if (layer !== undefined && layer !== null && layer !== "") {
        url += "&layer=" + encodeURIComponent(String(layer));
      }
      if (scale !== undefined && scale !== null && scale !== "") {
        url += "&scale=" + encodeURIComponent(String(scale));
      }
      return url;
    }

    function savePin({ id, payload } = {}) {
      const url = id ? "/api/pins?id=" + encodeURIComponent(String(id)) : "/api/pins";
      const method = id ? "PUT" : "POST";
      return fetchTracked(url, jsonRequest(method, payload));
    }

    function deletePin(pinId) {
      return fetchTracked("/api/pins?id=" + encodeURIComponent(String(pinId ?? "")), {
        method: "DELETE",
      });
    }

    function getEventIcsUrl(eventId) {
      return "/api/community/event.ics?id=" + encodeURIComponent(String(eventId ?? ""));
    }

    function abortAll() {
      for (const controller of Array.from(trackedControllers)) {
        try {
          controller.abort();
        } catch {
          // Ignore abort errors from already-finished requests.
        }
      }
      trackedControllers.clear();
    }

    function subscribeStatus({
      onData,
      onError,
      onTransportChange,
      pollIntervalMs,
      staleTimeoutMs,
      retrySseMs,
    } = {}) {
      const subscription = createStreamSubscription({
        url: "/api/stream",
        headers: {},
        eventName: "status",
        pollFn: async (isCurrent) => {
          const response = await fetchStatus();
          if (!response || !response.ok) {
            throw new Error(`HTTP ${response ? response.status : "error"}`);
          }
          const data = typeof response.json === "function" ? await response.json() : response;
          if (!isCurrent()) return;
          if (typeof onData === "function") onData(data, "polling");
        },
        pollIntervalMs,
        staleTimeoutMs,
        retrySseMs,
        fetchImpl,
        onData,
        onError,
        onTransportChange,
      });
      return subscription;
    }

    const capabilities = Object.freeze({
      canToggleLive: false,
      showDemoBanner: false,
      showWalkthrough: false,
      showTourBar: false,
      allowEmptyDemoButton: true,
    });

    return Object.freeze({
      mode: "live",
      isDemo: false,
      scopeKey: "live",
      capabilities,
      subscribeStatus,
      fetchStatus,
      fetchCommunity,
      fetchCollections,
      saveCollection,
      fetchCoverage,
      fetchInspect,
      getTileUrl,
      savePin,
      deletePin,
      getEventIcsUrl,
      abortAll,
    });
  }

  function createLiveAdminAdapter(options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const fetchImpl = resolveFetch(opts.fetchImpl);
    const getToken = typeof opts.getToken === "function"
      ? opts.getToken
      : () => opts.token || "";

    function readToken() {
      const token = getToken();
      return token === undefined || token === null ? "" : String(token);
    }

    function adminFetch(url, fetchOptions = {}) {
      const rawHeaders = fetchOptions.headers;
      let headers;
      if (rawHeaders && typeof rawHeaders.forEach === "function" && !Array.isArray(rawHeaders)) {
        headers = {};
        rawHeaders.forEach((value, key) => {
          headers[key] = value;
        });
      } else {
        headers = Object.assign({}, rawHeaders || {});
      }
      const token = readToken();
      if (token) headers["X-Admin-Token"] = token;
      return fetchImpl(url, Object.assign({}, fetchOptions, {
        headers,
        cache: "no-store",
      }));
    }

    function subscribeAdmin({
      onData,
      onAuthError,
      onError,
      onTransportChange,
      pollIntervalMs,
      staleTimeoutMs,
      retrySseMs,
    } = {}) {
      const token = readToken();
      const headers = token ? { "X-Admin-Token": token } : {};
      const effectivePollInterval = pollIntervalMs === undefined || pollIntervalMs === null
        ? ADMIN_POLL_INTERVAL_MS
        : pollIntervalMs;
      const subscription = createStreamSubscription({
        url: "/api/admin/stream",
        headers,
        eventName: "admin",
        pollFn: async (isCurrent) => {
          if (!isCurrent()) return;
          const [metricsResponse, playersResponse] = await Promise.all([
            adminFetch("/api/admin/metrics"),
            adminFetch("/api/admin/players"),
          ]);
          if (!isCurrent()) return;
          if (metricsResponse && isAuthStatus(metricsResponse.status)) {
            subscription.stop();
            if (typeof onAuthError === "function") onAuthError(metricsResponse.status);
            return;
          }
          if (playersResponse && isAuthStatus(playersResponse.status)) {
            subscription.stop();
            if (typeof onAuthError === "function") onAuthError(playersResponse.status);
            return;
          }
          if (!metricsResponse || !metricsResponse.ok || !playersResponse || !playersResponse.ok) {
            throw new Error(`HTTP ${!metricsResponse || !metricsResponse.ok
              ? metricsResponse && metricsResponse.status
              : playersResponse && playersResponse.status}`);
          }
          const [metrics, playersRaw] = await Promise.all([
            typeof metricsResponse.json === "function" ? metricsResponse.json() : metricsResponse,
            typeof playersResponse.json === "function" ? playersResponse.json() : playersResponse,
          ]);
          if (!isCurrent()) return;
          const players = Array.isArray(playersRaw)
            ? playersRaw
            : (playersRaw && Array.isArray(playersRaw.players) ? playersRaw.players : []);
          if (typeof onData === "function") {
            onData({ metrics, players }, "polling");
          }
        },
        pollIntervalMs: effectivePollInterval,
        staleTimeoutMs,
        retrySseMs,
        fetchImpl,
        onData,
        onAuthError,
        onError,
        onTransportChange,
      });
      return subscription;
    }

    function fetchMetricsAndPlayers(signal) {
      return Promise.all([
        adminFetch("/api/admin/metrics", withSignal(signal)),
        adminFetch("/api/admin/players", withSignal(signal)),
      ]);
    }

    function fetchPortalPairs(signal) {
      return adminFetch("/api/admin/portal-pairs", withSignal(signal));
    }

    function mutatePortalPair({ removeId, payload } = {}) {
      const url = "/api/admin/portal-pairs"
        + (removeId ? "?id=" + encodeURIComponent(String(removeId)) : "");
      if (removeId) {
        return adminFetch(url, { method: "DELETE" });
      }
      return adminFetch(url, jsonRequest("POST", payload));
    }

    function fetchCommunity(signal) {
      return adminFetch("/api/admin/community", withSignal(signal));
    }

    function mutateCommunity(payload) {
      return adminFetch("/api/admin/community", jsonRequest("POST", payload));
    }

    function fetchTourProgress(eventId, signal) {
      return adminFetch(
        "/api/admin/tour-progress?eventId=" + encodeURIComponent(String(eventId ?? "")),
        withSignal(signal),
      );
    }

    function fetchAccess(signal) {
      return adminFetch("/api/admin/access", withSignal(signal));
    }

    function mutateAccess(payload) {
      return adminFetch("/api/admin/access", jsonRequest("POST", payload));
    }

    function fetchDiagnostics(sections, signal) {
      const selected = Array.isArray(sections) ? sections.join(",") : String(sections ?? "");
      return adminFetch(
        "/api/admin/diagnostics?sections=" + encodeURIComponent(selected),
        withSignal(signal),
      );
    }

    function fetchPlayerSession(uuid, signal) {
      return adminFetch(
        "/api/admin/player-session?uuid=" + encodeURIComponent(String(uuid ?? "")),
        withSignal(signal),
      );
    }

    function sendAlertTest() {
      return adminFetch("/api/admin/alerts/test", { method: "POST" });
    }

    function fetchChunkActivity(dimension, signal) {
      return adminFetch(
        "/api/admin/chunk-activity?dim=" + encodeURIComponent(String(dimension ?? "")),
        withSignal(signal),
      );
    }

    function fetchIncidents(signal) {
      return adminFetch("/api/admin/incidents", withSignal(signal));
    }

    function downloadReplay({ kind, eventId, incident } = {}) {
      const query = new URLSearchParams({ kind: String(kind ?? "") });
      if (kind === "tour" && eventId != null) query.set("eventId", String(eventId));
      if (kind === "incident") query.set("incident", String(incident ?? 0));
      return adminFetch("/api/admin/replay?" + query);
    }

    function mutateExperiment(payload) {
      return adminFetch("/api/admin/experiments", jsonRequest("POST", payload));
    }

    function fetchTuning(signal) {
      return adminFetch("/api/admin/tuning", withSignal(signal));
    }

    function saveTuning(payload) {
      return adminFetch("/api/admin/tuning", jsonRequest("POST", payload));
    }

    function fetchDoctor(signal) {
      return adminFetch("/api/admin/doctor", withSignal(signal));
    }

    async function downloadBackup() {
      const response = await adminFetch("/api/admin/backup");
      if (response && isAuthStatus(response.status)) {
        return { authError: response.status };
      }
      if (!response || !response.ok) {
        let detail = "";
        try {
          const body = response && typeof response.json === "function"
            ? await response.json()
            : null;
          if (body && typeof body.error === "string") detail = body.error;
        } catch {
          detail = "";
        }
        throw new Error(detail || `Could not download backup (HTTP ${response ? response.status : "error"}).`);
      }
      const disposition = getHeader(response.headers, "content-disposition");
      const match = String(disposition).match(/filename="([^"]+)"/i);
      const filename = match && /^[A-Za-z0-9._-]+$/.test(match[1])
        ? match[1]
        : "mc-webview-atlas-backup.zip";
      const blob = await response.blob();
      return { response, filename, blob };
    }

    function fetchHistory(range, signal) {
      return adminFetch(
        "/api/admin/history?range=" + encodeURIComponent(String(range ?? "")),
        withSignal(signal),
      );
    }

    function mutateRender(payload) {
      return adminFetch("/api/admin/render", jsonRequest("POST", payload));
    }

    function sendDiscordTest() {
      return adminFetch("/api/admin/discord/test", { method: "POST" });
    }

    return Object.freeze({
      mode: "live",
      isDemo: false,
      adminFetch,
      subscribeAdmin,
      fetchMetricsAndPlayers,
      fetchPortalPairs,
      mutatePortalPair,
      fetchCommunity,
      mutateCommunity,
      fetchTourProgress,
      fetchAccess,
      mutateAccess,
      fetchDiagnostics,
      fetchPlayerSession,
      sendAlertTest,
      fetchChunkActivity,
      fetchIncidents,
      downloadReplay,
      mutateExperiment,
      fetchTuning,
      saveTuning,
      fetchDoctor,
      downloadBackup,
      fetchHistory,
      mutateRender,
      sendDiscordTest,
    });
  }

  const DataSource = Object.freeze({
    createSseParser,
    createStreamSubscription,
    loadDemoAdapter,
    createLiveMapAdapter,
    createLiveAdminAdapter,
  });

  if (typeof globalThis !== "undefined") {
    globalThis.McWebViewDataSource = DataSource;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = DataSource;
  }
})();
