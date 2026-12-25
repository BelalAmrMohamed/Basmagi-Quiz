import test from "node:test";
import assert from "node:assert/strict";
import { formatUsageLine } from "../public/src/components/ai-agent/core/turn-runner.js";
import { toMathMarkdown } from "../public/src/components/ai-agent/components/ask-user-card.js";
import { handleBuiltinSkillToolCall } from "../public/src/components/ai-agent/core/skills-store.js";
import { createItemCardResult, platformItemCardModelSummary } from "../public/src/components/ai-agent/ai-agent-result-cards.js";

test("formatUsageLine formats tokens, tool count, and elapsed time", () => {
  assert.equal(formatUsageLine({ input: 41200, output: 410, tools: 2, durationMs: 14200 }), "Tokens: 41.2K in · 410 out · 2 tools · 14.2s");
  assert.equal(formatUsageLine({ input: 1000, output: 50, tools: 1, durationMs: 65000 }), "Tokens: 1K in · 50 out · 1 tool · 1m 5s");
  assert.equal(formatUsageLine({ input: 500, output: 20 }), "Tokens: 500 in · 20 out");
});

test("toMathMarkdown wraps bare TeX only", () => {
  assert.equal(toMathMarkdown("O(\\log n)"), "$O(\\log n)$");
  assert.equal(toMathMarkdown("$O(\\log n)$"), "$O(\\log n)$");
  assert.equal(toMathMarkdown("plain text"), "plain text");
  assert.equal(toMathMarkdown("تعقيد \\log n"), "تعقيد \\log n");
  assert.equal(toMathMarkdown("`O(\\log n)`"), "`O(\\log n)`");
  assert.equal(toMathMarkdown("\\(x+1\\)"), "\\(x+1\\)");
});

test("create_skill, duplicate rejection, and edit_skill flow", async () => {
  const created = await handleBuiltinSkillToolCall({
    name: "create_skill",
    input: { name: "unit-test-skill", displayName: "Unit Test", description: "desc", body: "Step 1\nStep 2" },
  });
  assert.ok(created.startsWith("[PLATFORM_ITEM_CARD]"));
  const createdCard = JSON.parse(created.slice("[PLATFORM_ITEM_CARD]".length));
  assert.equal(createdCard.kind, "skill");
  assert.equal(createdCard.id, "unit-test-skill");
  assert.equal(createdCard.updated, false);

  await assert.rejects(
    () => handleBuiltinSkillToolCall({ name: "create_skill", input: { name: "unit-test-skill", body: "dup" } }),
    /already exists|بالفعل/
  );

  const edited = await handleBuiltinSkillToolCall({
    name: "edit_skill",
    input: { name: "unit-test-skill", edits: [{ oldText: "Step 2", newText: "Step 2 updated" }] },
  });
  const editedCard = JSON.parse(edited.slice("[PLATFORM_ITEM_CARD]".length));
  assert.equal(editedCard.updated, true);

  await assert.rejects(
    () => handleBuiltinSkillToolCall({ name: "edit_skill", input: { name: "unit-test-skill", edits: [{ oldText: "missing", newText: "x" }] } }),
    /match exactly once|تعذر/
  );

  await assert.rejects(
    () => handleBuiltinSkillToolCall({ name: "edit_skill", input: { name: "unit-test-skill" } }),
    /no changes|لا يوجد/
  );

  await assert.rejects(
    () => handleBuiltinSkillToolCall({ name: "edit_skill", input: { name: "nonexistent-skill-xyz", body: "hi" } }),
    /not found|العثور/
  );
});

test("platformItemCardModelSummary handles skill cards", () => {
  const created = createItemCardResult({ kind: "skill", id: "my-skill", title: "My Skill", updated: false });
  assert.match(platformItemCardModelSummary(created), /إنشاء وتفعيل.*\/my-skill/);
  assert.match(platformItemCardModelSummary(created, { lang: "en" }), /created and enabled/);

  const updated = createItemCardResult({ kind: "skill", id: "my-skill", title: "My Skill", updated: true });
  assert.match(platformItemCardModelSummary(updated), /تحديث.*\/my-skill/);
  assert.match(platformItemCardModelSummary(updated, { lang: "en" }), /updated/);
});
