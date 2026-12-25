import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import { maybeCompact, selectCompacted, validCompaction, KEEP_USER_TURNS } from "../public/src/components/ai-agent/core/compaction.js";
import { digestSource } from "../public/src/components/ai-agent/core/digest.js";
import { paginateResult } from "../public/src/components/ai-agent/ai-agent-attachment-tools.js";
import { repairInterrupted } from "../public/src/components/ai-agent/core/resume.js";
import { recordToolStat, readToolStats } from "../public/src/components/ai-agent/core/tool-stats.js";
import { findResumable } from "../public/src/components/ai-agent/components/resume-banner.js";
import { TOOLS_BY_NAME } from "../api/ai-agent/chat.js";

const chat = (turns) => Array.from({ length: turns }, (_, i) => [{ role: "user", content: `u${i}` }, { role: "assistant", content: `a${i}` }]).flat();
const serialize = (m) => m;

test("a 15-turn chat is cut to a summary plus the last 4 turns, and survives a reload", async () => {
  const history = chat(15);
  const compaction = await maybeCompact({ history, serialize, ask: async () => "summary" });
  assert.equal(compaction.uptoUserTurn, 15 - KEEP_USER_TURNS);
  const kept = selectCompacted(history, JSON.parse(JSON.stringify(compaction)));
  assert.equal(kept[0].content, "u11");
  assert.equal(kept.length, 8);
  assert.equal(history.length, 30);
  assert.equal(await maybeCompact({ history, compaction, serialize, ask: async () => "x" }), null);
  assert.ok(!validCompaction(chat(3), compaction));
});

test("short chats and helper failures are left alone", async () => {
  assert.equal(await maybeCompact({ history: chat(5), serialize, ask: async () => "s" }), null);
  assert.equal(await maybeCompact({ history: chat(15), serialize, ask: async () => null }), null);
});

test("digest: short stays raw, long is chunked, failure returns part 1", async () => {
  const reader = (text) => async (part) => paginateResult(text, part);
  assert.equal(await digestSource({}, { readPart: reader("short"), ask: async () => "no" }), "short");
  let calls = 0;
  const long = "x".repeat(100_000);
  const out = await digestSource({}, { readPart: reader(long), ask: async () => `s${++calls}` });
  assert.equal(calls, 3);
  assert.match(out, /Fact sheet/);
  assert.match(await digestSource({}, { readPart: reader(long), ask: async () => null }), /^\[Part 1 of 7/);
});

test("dangling tool calls get an error result", () => {
  const history = [{ role: "user", content: "x" }, { role: "assistant", content: "", toolCalls: [{ id: "1", name: "a" }, { id: "2", name: "b" }] }, { role: "tool", toolCallId: "1", content: "ok" }];
  assert.equal(repairInterrupted(history), "resend");
  assert.equal(history[3].toolCallId, "2");
  assert.ok(history[3].isError);
  assert.equal(repairInterrupted([{ role: "assistant", content: "half" }]), "retry");
});

test("resume is offered only for recent chats no tab is running", async () => {
  const row = { id: "c", pending: true, updatedAt: Date.now() };
  assert.equal(await findResumable([row], { locks: null }), row);
  assert.equal(await findResumable([row], { locks: { query: async () => ({ held: [{ name: "ai-agent-turn-c" }] }) } }), null);
  assert.equal(await findResumable([{ ...row, updatedAt: 0 }], { locks: null }), null);
});

test("stats count and group MCP tools; digest_source is known to the server", () => {
  const map = new Map();
  globalThis.localStorage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
  recordToolStat("mcp__a__b", "ok");
  recordToolStat("mcp__c__d", "error", "boom");
  assert.deepEqual(readToolStats().mcp, { calls: 2, errors: 1, declined: 0, lastError: "boom" });
  assert.ok(TOOLS_BY_NAME.digest_source);
});
