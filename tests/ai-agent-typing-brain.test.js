import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createTypingBrain } from "../public/src/components/ai-agent/core/typing-brain.js";

test("tap to spark, one clock per wait, and a finish moment that can be cancelled", async () => {
  const { window } = new JSDOM("<!doctype html><body><div id='chat'><div id='a'></div><div id='b'></div></div></body>");
  globalThis.document = window.document;
  const calls = [];
  let sparks = 0;
  let time = 1000;
  const brain = createTypingBrain({
    now: () => time,
    load: async () => ({ mountBrain: () => ({ set: (o) => calls.push(o), spark: () => { sparks += 1; }, reset() {} }) }),
  });
  const chat = document.getElementById("chat");
  const a = document.getElementById("a");

  assert.equal(brain.finish(chat, "done"), false); // not mounted yet
  brain.attach(a, "thinking");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const host = a.querySelector(".ai-agent-typing-brain");
  assert.equal(host.getAttribute("role"), "button");
  assert.equal(host.hasAttribute("aria-hidden"), false);
  host.click();
  host.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
  host.dispatchEvent(new window.KeyboardEvent("keydown", { key: " " }));
  assert.equal(sparks, 3);

  time = 5000;
  brain.attach(a, "tool");
  assert.equal(calls.at(-1).since, 1000); // same wait
  brain.attach(document.getElementById("b"), "thinking");
  assert.equal(calls.at(-1).since, 5000); // next wait

  assert.equal(brain.finish(chat, "error"), true);
  assert.equal(calls.at(-1).activity, "error");
  assert.ok(chat.querySelector(".ai-agent-brain-finish"));
  brain.stopFinish();
  assert.equal(chat.querySelector(".ai-agent-brain-finish"), null);

  document.documentElement.dataset.motion = "reduced";
  assert.equal(brain.finish(chat, "done"), false);
});
