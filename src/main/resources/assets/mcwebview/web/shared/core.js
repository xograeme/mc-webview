(() => {
  "use strict";

  const DIMENSION_LABELS = Object.freeze({
    "minecraft:overworld": "Overworld",
    "minecraft:the_nether": "The Nether",
    "minecraft:the_end": "The End",
  });
  const DIMENSION_SHORT_LABELS = Object.freeze({
    "minecraft:overworld": "Overworld",
    "minecraft:the_nether": "Nether",
    "minecraft:the_end": "The End",
  });

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function makeFallbackAvatar(name) {
    const clean = String(name || "?");
    let hash = 0;
    for (let i = 0; i < clean.length; i++) {
      hash = ((hash << 5) - hash + clean.charCodeAt(i)) | 0;
    }
    const hue = Math.abs(hash) % 360;
    const bg = `hsl(${hue}, 52%, 34%)`;
    const shade = `hsl(${hue}, 52%, 24%)`;
    const first = String.fromCodePoint(clean.codePointAt(0));
    const initial = escapeHtml(/^[\uD800-\uDFFF]$/.test(first) ? "?" : first.toUpperCase());
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
      <rect width="48" height="48" fill="${bg}"/>
      <rect x="0" y="34" width="48" height="14" fill="${shade}"/>
      <text x="24" y="31" text-anchor="middle" fill="#ffffff" font-family="monospace" font-size="24" font-weight="700">${initial}</text>
    </svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  function buildAvatarUrl({ uuid, name, rev, demo }) {
    if (demo) return "";
    const params = [];
    if (uuid) params.push("uuid=" + encodeURIComponent(uuid));
    if (name) params.push("name=" + encodeURIComponent(name));
    if (rev) params.push("v=" + encodeURIComponent(rev));
    return params.length > 0 ? "/api/avatar?" + params.join("&") : "";
  }

  function buildEventUrl(eventId, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const origin = opts.origin && opts.origin !== "null" ? String(opts.origin) : "";
    return `${origin}/?event=${encodeURIComponent(String(eventId))}${opts.demo ? "&demo=1" : ""}`;
  }

  function fallbackCopyExecCommand(text) {
    const doc = globalThis.document;
    if (!doc?.body || typeof doc.execCommand !== "function") return false;
    const ta = doc.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    const prevFocus = doc.activeElement;
    doc.body.appendChild(ta);
    let ok = false;
    try {
      ta.focus({ preventScroll: true });
      ta.select();
      ta.setSelectionRange(0, text.length);
      ok = Boolean(doc.execCommand("copy"));
    } catch {
      ok = false;
    } finally {
      ta.remove();
      prevFocus?.focus?.({ preventScroll: true });
    }
    return ok;
  }

  async function copyTextWithFallback(text, promptLabel, onSuccess) {
    let copied = false;
    try {
      if (globalThis.navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      // Clipboard writes may be blocked outside a secure context.
    }
    if (!copied) copied = fallbackCopyExecCommand(text);
    if (copied) onSuccess?.();
    else globalThis.window?.prompt?.(promptLabel, text);
    return copied;
  }

  function getDimensionLabels(dimId) {
    const raw = String(dimId || "unknown");
    if (Object.prototype.hasOwnProperty.call(DIMENSION_LABELS, raw)) {
      return { label: DIMENSION_LABELS[raw], short: DIMENSION_SHORT_LABELS[raw] };
    }
    const clean = raw.replace(/^[^:]+:/, "").replace(/_/g, " ");
    const label = clean.replace(/\b\w/g, (c) => c.toUpperCase());
    return { label, short: label };
  }

  function formatDimensionLabel(dimId) {
    return getDimensionLabels(dimId).label;
  }

  function formatDimensionShortLabel(dimId) {
    return getDimensionLabels(dimId).short;
  }

  function formatCommunityDate(timestamp) {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return "";
    try {
      return date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
    } catch {
      return date.toLocaleString();
    }
  }

  function formatCommunityTime(ms) {
    if (!(ms > 0)) return "unknown";
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? "unknown" : date.toLocaleString();
  }

  let eventDateFormatter = null;

  function getEventDateFormatter() {
    if (!eventDateFormatter) {
      eventDateFormatter = new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      });
    }
    return eventDateFormatter;
  }

  function formatEventDateTime(timestamp) {
    const date = new Date(Number(timestamp));
    if (!Number.isFinite(date.getTime())) return "";
    try {
      return getEventDateFormatter().format(date);
    } catch {
      return date.toLocaleString();
    }
  }

  function formatEventTime(ms) {
    return ms > 0 ? formatEventDateTime(ms) || "unknown" : "unknown";
  }

  let toastTimer;
  function toast(message) {
    let region = document.getElementById("commandToast");
    if (!region) {
      region = document.createElement("div");
      region.id = "commandToast";
      region.setAttribute("role", "status");
      document.body.append(region);
    }
    clearTimeout(toastTimer);
    region.textContent = message;
    toastTimer = setTimeout(() => { region.textContent = ""; }, 2500);
  }

  // URL themes are local to the view. Opening a link never changes a saved preference.
  function installCommands({ commands, onMapTheme, embedded = false, blocked = () => false }) {
    const themes = new Map([["dark", "Dark"], ["daylight", "Daylight"], ["high-contrast", "High contrast"]]);
    if (onMapTheme) {
      themes.set("holiday", "Holiday");
      themes.set("auto", "Follow server");
    }
    const key = onMapTheme ? "mcwebview_theme_v1_map" : "mcwebview_theme_v1_admin";
    const query = new URLSearchParams(location.search);
    const requested = query.get("theme");
    let current = onMapTheme ? "auto" : "dark";
    if (themes.has(requested)) current = requested;
    else if (onMapTheme && query.get("holiday") === "1") current = "holiday";
    else if (!embedded) {
      try {
        const saved = localStorage.getItem(key);
        if (themes.has(saved)) current = saved;
      } catch { /* The page still works without storage. */ }
    }

    function applyTheme(value) {
      current = value;
      document.body.dataset.theme = value;
      onMapTheme?.(value);
    }
    applyTheme(current);
    if (embedded) return;

    function choose(value) {
      applyTheme(value);
      let message = value === "auto" ? "Following server theme" : themes.get(value) + " theme";
      try {
        localStorage.setItem(key, value);
        const url = new URL(location.href);
        if (url.searchParams.has("theme") || url.searchParams.has("holiday")) {
          url.searchParams.delete("holiday");
          url.searchParams.set("theme", value);
          history.replaceState(history.state, "", url);
        }
      } catch { message += " for this page"; }
      toast(message);
    }

    const dialog = document.createElement("dialog");
    dialog.id = "commandPalette";
    dialog.setAttribute("aria-labelledby", "commandTitle");
    dialog.innerHTML = `
      <header><strong id="commandTitle">Commands &amp; themes</strong>
        <button type="button" class="action-btn" aria-label="Close commands">Esc</button>
      </header>
      <input type="search" autocomplete="off" placeholder="Find a command or theme" aria-label="Find a command or theme" autofocus>
      <div class="command-results"></div>
      <p role="status" hidden>No matching commands</p>`;
    document.body.append(dialog);
    const input = dialog.querySelector("input");
    const results = dialog.querySelector(".command-results");
    const close = dialog.querySelector("button");
    const trigger = document.getElementById("commandBtn");
    trigger.setAttribute("aria-controls", dialog.id);

    function filter() {
      const term = input.value.trim().toLowerCase();
      const entries = commands().concat(Array.from(themes, ([value, name]) =>
        ["Theme · " + name, () => choose(value), current === value]));
      results.replaceChildren();
      for (const [label, run, selected] of entries) {
        if (!label.toLowerCase().includes(term)) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        if (selected !== undefined) button.setAttribute("aria-pressed", String(selected));
        button.addEventListener("click", () => {
          dialog.close();
          run();
        });
        results.append(button);
      }
      dialog.querySelector("p").hidden = results.childElementCount !== 0;
      results.scrollTop = 0;
    }

    function open() {
      if (blocked() || document.querySelector("dialog[open]")) return;
      input.value = "";
      filter();
      dialog.showModal();
      input.focus();
    }
    trigger.addEventListener("click", open);
    close.addEventListener("click", () => dialog.close());
    input.addEventListener("input", filter);
    dialog.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Enter" && event.target === input) {
        event.preventDefault();
        results.firstElementChild?.click();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const down = event.key === "ArrowDown";
        const next = results.contains(event.target)
          ? (down ? event.target.nextElementSibling : event.target.previousElementSibling)
          : (down ? results.firstElementChild : results.lastElementChild);
        (next || input).focus();
      } else if (event.key === "Escape") {
        event.preventDefault();
        dialog.close();
      }
    });
    window.addEventListener("keydown", event => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (!event.repeat) open();
    }, true);
  }

  const WebCore = Object.freeze({
    installCommands,
    toast,
    DIMENSION_LABELS,
    DIMENSION_SHORT_LABELS,
    escapeHtml,
    makeFallbackAvatar,
    buildAvatarUrl,
    buildEventUrl,
    fallbackCopyExecCommand,
    copyTextWithFallback,
    getDimensionLabels,
    formatDimensionLabel,
    formatDimensionShortLabel,
    formatCommunityDate,
    formatCommunityTime,
    formatEventDateTime,
    formatEventTime,
  });

  if (typeof globalThis !== "undefined") {
    globalThis.McWebViewCore = WebCore;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = WebCore;
  }
})();
