import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { placeActivity } from "../public/src/components/ai-agent/core/activity-row.js";

test("the row is the thinking block's header while the block is last, else it stands alone", () => {
  const { window } = new JSDOM("<!doctype html><body><div id='chat'></div></body>");
  const doc = window.document;
  const chat = doc.getElementById("chat");
  const row = doc.createElement("div");
  chat.appendChild(row);
  placeActivity(chat, row, null, doc);
  assert.equal(chat.lastElementChild, row);

  const wrap = doc.createElement("div");
  wrap.innerHTML = '<details class="ai-agent-thinking"><summary><span></span></summary></details>';
  chat.appendChild(wrap);
  const block = wrap.firstElementChild;
  placeActivity(chat, row, block, doc);
  assert.equal(row.parentElement.tagName, "SUMMARY");
  assert.ok(block.classList.contains("has-activity"));

  chat.appendChild(doc.createElement("p")); // the answer started
  placeActivity(chat, row, block, doc);
  assert.equal(chat.lastElementChild, row);
  assert.ok(!block.classList.contains("has-activity"));
});
