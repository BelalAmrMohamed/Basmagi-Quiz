// Manual, rare live eval of tool selection. Uses real quota: never part of `npm test`.
//   GEMINI_API_KEY=... npm run eval:ai-agent -- [--limit 8 | --all] [--model gemini-flash-lite-latest]
import { readFileSync } from "node:fs";
import { callProvider } from "../api/ai-agent/_providerClients.js";
import { TOOLS_BY_NAME } from "../api/ai-agent/chat.js";
import { HOME_PAGE_SYSTEM_PROMPT } from "../public/src/components/ai-agent/ai-agent-default-prompts.js";
import { HOME_TOOL_NAMES } from "../public/src/components/ai-agent/ai-agent-page-tools.js";
import { resolveActiveTools } from "../public/src/components/ai-agent/core/tool-groups.js";

const args = process.argv.slice(2);
const flag = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.error("Set GEMINI_API_KEY first.");
  process.exit(1);
}
const model = flag("--model", "gemini-flash-lite-latest");
const all = JSON.parse(readFileSync(new URL("./ai-agent-eval-cases.json", import.meta.url), "utf8"));
const cases = args.includes("--all") ? all : all.slice(0, Number(flag("--limit", 8)));

const totals = { run: 0, passed: 0, toolChecks: 0, toolOk: 0, confirmations: 0, drift: 0, badJson: 0 };
for (const [i, c] of cases.entries()) {
  if (i) await new Promise((r) => setTimeout(r, 5000));
  const history = [{ role: "user", content: c.message }];
  const { toolNames, deferred } = resolveActiveTools({ toolNames: HOME_TOOL_NAMES, history });
  const tools = toolNames.map((n) => TOOLS_BY_NAME[n]).filter(Boolean);
  const context = `<session_context>\nExtra tool groups (call activate_tools first):\n${deferred.map((g) => `- ${g.id}: ${g.purpose}`).join("\n")}\n</session_context>`;
  const messages = [{ role: "user", content: `${context}\n\n<user_message>\n${c.message}\n</user_message>` }];
  const problems = [];
  try {
    const out = await callProvider("google", key, messages, HOME_PAGE_SYSTEM_PROMPT, tools, model);
    const called = (out.toolCalls || []).map((t) => t.name);
    const text = out.text || "";
    if (c.expectTool) {
      totals.toolChecks++;
      if (called.includes(c.expectTool)) totals.toolOk++;
      else problems.push(`expected ${c.expectTool}, got ${called.join(", ") || "text"}`);
    }
    const forbidden = called.filter((n) => c.forbidTools?.includes(n));
    if (forbidden.length) problems.push(`forbidden: ${forbidden.join(", ")}`);
    if (c.expectNoConfirmation && (called.includes("ask_user") || (!called.length && /[?؟]/.test(text)))) {
      totals.confirmations++;
      problems.push("unnecessary confirmation");
    }
    if (c.replyLang && text.trim()) {
      const arabic = (text.match(/[\u0600-\u06FF]/g) || []).length > (text.match(/[A-Za-z]/g) || []).length;
      if (arabic !== (c.replyLang === "ar")) {
        totals.drift++;
        problems.push("reply language drift");
      }
    }
  } catch (err) {
    if (/429/.test(err.message) && /per ?day|daily|PerDay/i.test(err.message)) {
      console.error("Daily quota reached; stopping.");
      break;
    }
    if (err.code === "TOOL_JSON_TRUNCATED") totals.badJson++;
    problems.push(err.message.slice(0, 200));
  }
  totals.run++;
  if (!problems.length) totals.passed++;
  console.log(`${problems.length ? "FAIL" : "PASS"} ${c.id}${problems.length ? `: ${problems.join("; ")}` : ""}`);
}
console.log(`\n${totals.passed}/${totals.run} passed · tool accuracy ${totals.toolOk}/${totals.toolChecks} · unnecessary confirmations ${totals.confirmations} · language drift ${totals.drift} · invalid JSON ${totals.badJson}`);
