import test from "node:test";
import assert from "node:assert/strict";

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
globalThis.self = { location: { origin: "http://localhost" } };
const P = await import("../public/src/components/ai-agent/core/code-plugins.js");

test("code plugins are off by default and only known ids are kept", () => {
  assert.deepEqual(P.enabledPlugins(), []);
  P.setPluginEnabled("python", true);
  P.setPluginEnabled("nope", true);
  assert.deepEqual(P.enabledPlugins(), ["python"]);
  P.setPluginEnabled("python", false);
  assert.equal(P.isPluginEnabled("python"), false);
});

test("a suggestion never turns a plugin on", () => {
  assert.match(P.describeSuggestion({ plugin: "cpp" }), /only the user/);
  assert.equal(P.isPluginEnabled("cpp"), false);
  assert.match(P.describeSuggestion({ plugin: "x" }), /Unknown/);
});
