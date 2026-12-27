import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const corePath = path.resolve(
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
  "core.js",
);

const require = createRequire(import.meta.url);
const WebCore = require(corePath);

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

function createMockDocument({ copied = true, throwOnExec = false } = {}) {
  const state = {
    appended: [],
    removed: [],
    commands: [],
    textarea: null,
  };
  const previousFocus = {
    focusCalls: [],
    focus(options) {
      this.focusCalls.push(options);
    },
  };
  const body = {
    appendChild(el) {
      el.parentNode = body;
      state.appended.push(el);
    },
  };
  const doc = {
    activeElement: previousFocus,
    body,
    createElement(tag) {
      const textarea = {
        tagName: tag.toUpperCase(),
        value: "",
        attrs: {},
        style: {},
        parentNode: null,
        focusCalls: [],
        selected: false,
        selectionRange: null,
        setAttribute(name, value) {
          this.attrs[name] = value;
        },
        focus(options) {
          this.focusCalls.push(options);
        },
        select() {
          this.selected = true;
        },
        setSelectionRange(start, end) {
          this.selectionRange = [start, end];
        },
        remove() {
          this.parentNode = null;
          state.removed.push(this);
        },
      };
      state.textarea = textarea;
      return textarea;
    },
    execCommand(command) {
      state.commands.push(command);
      if (throwOnExec) throw new Error("copy blocked");
      return copied;
    },
  };
  return { doc, state, previousFocus };
}

test("exports frozen McWebViewCore on globalThis and CommonJS", () => {
  assert.equal(globalThis.McWebViewCore, WebCore);
  assert.equal(Object.isFrozen(WebCore), true);
  assert.equal(Object.isFrozen(WebCore.DIMENSION_LABELS), true);
  assert.equal(Object.isFrozen(WebCore.DIMENSION_SHORT_LABELS), true);
});

test("escapeHtml escapes markup characters and normalizes nullish values", () => {
  assert.equal(
    WebCore.escapeHtml('<a href="x&y">\'plain\'</a>'),
    "&lt;a href=&quot;x&amp;y&quot;&gt;'plain'&lt;/a&gt;",
  );
  assert.equal(WebCore.escapeHtml("&lt;already&gt;"), "&amp;lt;already&amp;gt;");
  assert.equal(WebCore.escapeHtml(null), "");
  assert.equal(WebCore.escapeHtml(undefined), "");
  assert.equal(WebCore.escapeHtml(0), "0");
  assert.equal(WebCore.escapeHtml(false), "false");
});

test("makeFallbackAvatar builds a deterministic pixel-style SVG data URL", () => {
  const prefix = "data:image/svg+xml;charset=utf-8,";
  const alex = WebCore.makeFallbackAvatar("Alex");
  assert.equal(alex.startsWith(prefix), true);
  const svg = decodeURIComponent(alex.slice(prefix.length));
  assert.match(svg, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="48" height="48" viewBox="0 0 48 48">/);
  assert.match(svg, /<rect width="48" height="48" fill="hsl\(\d+, 52%, 34%\)"\/>/);
  assert.match(svg, /<rect x="0" y="34" width="48" height="14" fill="hsl\(\d+, 52%, 24%\)"\/>/);
  assert.match(svg, />A<\/text>/);
  assert.equal(alex, WebCore.makeFallbackAvatar("Alex"));
  assert.notEqual(alex, WebCore.makeFallbackAvatar("Steve"));
  assert.equal(WebCore.makeFallbackAvatar(""), WebCore.makeFallbackAvatar("?"));
  assert.match(decodeURIComponent(WebCore.makeFallbackAvatar("<")), />&lt;<\/text>/);
  assert.match(decodeURIComponent(WebCore.makeFallbackAvatar("\u{1F331}")), />\u{1F331}<\/text>/u);
  const emptySvg = decodeURIComponent(WebCore.makeFallbackAvatar("").slice(prefix.length));
  assert.match(emptySvg, />\?<\/text>/);
});

test("avatar and event URL builders preserve encoding and demo privacy", () => {
  assert.equal(
    WebCore.buildAvatarUrl({ uuid: "u-1", name: "Alex", rev: "r 2" }),
    "/api/avatar?uuid=u-1&name=Alex&v=r%202",
  );
  assert.equal(WebCore.buildAvatarUrl({ uuid: "", name: "Alex", rev: "" }), "/api/avatar?name=Alex");
  assert.equal(WebCore.buildAvatarUrl({ uuid: "u/1", name: "", rev: "v&1" }), "/api/avatar?uuid=u%2F1&v=v%261");
  assert.equal(WebCore.buildAvatarUrl({ uuid: "", name: "", rev: "" }), "");
  assert.equal(
    WebCore.buildAvatarUrl({ uuid: "u-1", name: "Alex", rev: "r2" }),
    "/api/avatar?uuid=u-1&name=Alex&v=r2",
  );
  assert.equal(WebCore.buildAvatarUrl({ uuid: "u-1", name: "Alex", rev: "r2", demo: true }), "");

  assert.equal(
    WebCore.buildEventUrl("evt-1", { origin: "https://map.example.org" }),
    "https://map.example.org/?event=evt-1",
  );
  assert.equal(
    WebCore.buildEventUrl("evt 1&x", { origin: "https://map.example.org", demo: true }),
    "https://map.example.org/?event=evt%201%26x&demo=1",
  );
  assert.equal(WebCore.buildEventUrl("evt-1", {}), "/?event=evt-1");
  assert.equal(WebCore.buildEventUrl("evt-1", { origin: "null", demo: true }), "/?event=evt-1&demo=1");
});

test("fallbackCopyExecCommand uses a hidden textarea and restores focus", async () => {
  const { doc, state, previousFocus } = createMockDocument({ copied: true });
  await withGlobals({ document: doc }, () => {
    assert.equal(WebCore.fallbackCopyExecCommand("copy me"), true);
  });
  assert.equal(state.textarea.value, "copy me");
  assert.equal(state.textarea.attrs.readonly, "");
  assert.equal(state.textarea.style.position, "fixed");
  assert.equal(state.textarea.style.top, "-9999px");
  assert.equal(state.textarea.style.left, "-9999px");
  assert.equal(state.textarea.style.opacity, "0");
  assert.deepEqual(state.textarea.focusCalls, [{ preventScroll: true }]);
  assert.equal(state.textarea.selected, true);
  assert.deepEqual(state.textarea.selectionRange, [0, "copy me".length]);
  assert.deepEqual(state.commands, ["copy"]);
  assert.deepEqual(state.appended, [state.textarea]);
  assert.deepEqual(state.removed, [state.textarea]);
  assert.equal(state.textarea.parentNode, null);
  assert.deepEqual(previousFocus.focusCalls, [{ preventScroll: true }]);

  const failing = createMockDocument({ copied: false });
  await withGlobals({ document: failing.doc }, () => {
    assert.equal(WebCore.fallbackCopyExecCommand("nope"), false);
  });
  assert.deepEqual(failing.state.removed, [failing.state.textarea]);
  assert.deepEqual(failing.previousFocus.focusCalls, [{ preventScroll: true }]);

  const throwing = createMockDocument({ throwOnExec: true });
  await withGlobals({ document: throwing.doc }, () => {
    assert.equal(WebCore.fallbackCopyExecCommand("boom"), false);
  });
  assert.deepEqual(throwing.state.removed, [throwing.state.textarea]);
  assert.deepEqual(throwing.previousFocus.focusCalls, [{ preventScroll: true }]);

  await withGlobals({ document: undefined }, () => {
    assert.equal(WebCore.fallbackCopyExecCommand("no document"), false);
  });
  await withGlobals({ document: { createElement: () => ({}) } }, () => {
    assert.equal(WebCore.fallbackCopyExecCommand("no execCommand"), false);
  });
});

test("copyTextWithFallback prefers clipboard, falls back to execCommand, then prompt", async () => {
  const written = [];
  let successes = 0;
  const navigatorMock = {
    clipboard: {
      async writeText(text) {
        written.push(text);
      },
    },
  };
  const noPrompt = {
    prompt() {
      throw new Error("prompt should not be called");
    },
  };
  await withGlobals({ navigator: navigatorMock, window: noPrompt, document: undefined }, async () => {
    assert.equal(
      await WebCore.copyTextWithFallback("clip-text", "Copy label", () => {
        successes++;
      }),
      true,
    );
  });
  assert.deepEqual(written, ["clip-text"]);
  assert.equal(successes, 1);

  const { doc, state } = createMockDocument({ copied: true });
  const fallbackPrompts = [];
  await withGlobals(
    {
      navigator: {
        clipboard: {
          async writeText() {
            throw new Error("denied");
          },
        },
      },
      document: doc,
      window: {
        prompt(label, text) {
          fallbackPrompts.push([label, text]);
        },
      },
    },
    async () => {
      assert.equal(
        await WebCore.copyTextWithFallback("fallback-text", "Copy fallback", () => {
          successes++;
        }),
        true,
      );
    },
  );
  assert.equal(state.textarea.value, "fallback-text");
  assert.deepEqual(state.commands, ["copy"]);
  assert.deepEqual(fallbackPrompts, []);
  assert.equal(successes, 2);

  const promptCalls = [];
  await withGlobals(
    {
      navigator: undefined,
      document: createMockDocument({ copied: false }).doc,
      window: {
        prompt(label, text) {
          promptCalls.push([label, text]);
        },
      },
    },
    async () => {
      assert.equal(await WebCore.copyTextWithFallback("prompt-text", "Copy manually"), false);
    },
  );
  assert.deepEqual(promptCalls, [["Copy manually", "prompt-text"]]);

  await withGlobals({ navigator: undefined, document: undefined, window: undefined }, async () => {
    assert.equal(await WebCore.copyTextWithFallback("nowhere", "Copy manually"), false);
  });
});

test("dimension label helpers preserve known and custom dimension naming", () => {
  assert.deepEqual(WebCore.getDimensionLabels("minecraft:overworld"), {
    label: "Overworld",
    short: "Overworld",
  });
  assert.deepEqual(WebCore.getDimensionLabels("minecraft:the_nether"), {
    label: "The Nether",
    short: "Nether",
  });
  assert.deepEqual(WebCore.getDimensionLabels("minecraft:the_end"), {
    label: "The End",
    short: "The End",
  });
  assert.deepEqual(WebCore.getDimensionLabels("mod:sky_islands"), {
    label: "Sky Islands",
    short: "Sky Islands",
  });
  assert.deepEqual(WebCore.getDimensionLabels("custom-dim"), {
    label: "Custom-Dim",
    short: "Custom-Dim",
  });
  for (const empty of ["", null, undefined, 0, false]) {
    assert.deepEqual(WebCore.getDimensionLabels(empty), { label: "Unknown", short: "Unknown" });
  }

  assert.equal(WebCore.formatDimensionLabel("minecraft:the_nether"), "The Nether");
  assert.equal(WebCore.formatDimensionShortLabel("minecraft:the_nether"), "Nether");
  assert.equal(WebCore.formatDimensionLabel("mod:deep_dark"), "Deep Dark");
  assert.equal(WebCore.formatDimensionLabel("mod:a_b_c"), "A B C");
});

test("event and community date formatters preserve page fallbacks and locale formats", () => {
  const ts = Date.UTC(2026, 4, 17, 14, 5, 0);
  const expectedEvent = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(ts));
  assert.equal(WebCore.formatEventDateTime(ts), expectedEvent);
  assert.equal(WebCore.formatEventDateTime(String(ts)), expectedEvent);
  assert.equal(WebCore.formatEventDateTime("not a date"), "");
  assert.equal(WebCore.formatEventDateTime(undefined), "");
  assert.equal(WebCore.formatEventDateTime(Number.NaN), "");
  assert.equal(WebCore.formatEventDateTime(null), new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(0)));

  assert.equal(WebCore.formatEventTime(ts), expectedEvent);
  assert.equal(WebCore.formatEventTime(0), "unknown");
  assert.equal(WebCore.formatEventTime(-1000), "unknown");
  assert.equal(WebCore.formatEventTime("not a date"), "unknown");
  assert.equal(WebCore.formatEventTime(Number.NaN), "unknown");

  const expectedCommunity = new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  assert.equal(WebCore.formatCommunityDate(ts), expectedCommunity);
  assert.equal(WebCore.formatCommunityDate("not a date"), "");
  assert.equal(WebCore.formatCommunityDate(undefined), "");
  assert.equal(WebCore.formatCommunityDate(Number.NaN), "");
  assert.equal(
    WebCore.formatCommunityDate(0),
    new Date(0).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }),
  );

  assert.equal(WebCore.formatCommunityTime(ts), new Date(ts).toLocaleString());
  assert.equal(WebCore.formatCommunityTime(0), "unknown");
  assert.equal(WebCore.formatCommunityTime(-1), "unknown");
  assert.equal(WebCore.formatCommunityTime("not a date"), "unknown");
  assert.equal(WebCore.formatCommunityTime(undefined), "unknown");
});
