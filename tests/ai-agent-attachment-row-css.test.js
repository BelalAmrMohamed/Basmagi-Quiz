import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../public/src/components/ai-agent/ai-agent.css", import.meta.url), "utf8");

function ruleBody(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `rule ${selector} not found`);
  return m[1];
}

test("attachment card row starts on the same edge as the user bubble (RTL and LTR)", () => {
  const body = ruleBody(".ai-agent-msg-attachments");
  assert.match(body, /align-self:\s*(flex-)?start\b/);
  assert.match(body, /justify-content:\s*(flex-)?start\b/);
  assert.doesNotMatch(body, /(align-self|justify-content):\s*(flex-)?end/);
});

test("the user bubble column anchors to the same (start) edge", () => {
  assert.match(css, /\.ai-agent-chat-messages>\.ai-agent-msg-wrap--user\s*\{\s*align-items:\s*flex-start;/);
});
