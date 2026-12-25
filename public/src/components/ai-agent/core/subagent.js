// Sub-agent: a separate agent loop with its own context and read-only tools. Only its final report goes back
// to the main agent; the record (task, calls, result, tokens) is what the chat card shows and history keeps.

import { runAgentLoop } from "./agent-loop.js";

export const SUBAGENT_TOOL_NAMES = [
  "search_library", "parse_item_info", "get_user_activity", "get_quiz_history", "fetch_attached_quiz",
  "fetch_attached_lesson", "search_attached_content", "search_youtube", "list_youtube", "summarize_youtube",
  "get_authoring_guide", "load_skill", "read_skill_resource", "view_image",
  "notebook_search_cells", "notebook_list_files", "notebook_read_file", "notebook_list_samples",
];
export const SUBAGENT_MAX_STEPS = 12;
const RESULT_CAP = 16000;

const SYSTEM_PROMPT = "You are a sub-agent working for a study assistant. Complete the single task you are given using your read-only tools. "
  + "You cannot see the conversation and cannot ask the user anything. Finish with a concise, factual report of what you found.";

/**
 * @returns {Promise<{text: string, record: object}>} Throws (with `error.record`) when the sub-agent fails.
 */
export async function runSubagent(input, { loop = runAgentLoop, loopParams, executeToolCall, onUpdate = () => {}, now = Date.now, context = "" }) {
  const task = String(input?.task || "").trim();
  const record = {
    title: String(input?.title || task).trim().slice(0, 80) || "Sub-agent", task, status: "running",
    startedAt: now(), calls: [], result: "", error: "", usage: { input: 0, output: 0 },
  };
  const fail = (message) => {
    Object.assign(record, { status: "failed", error: message, endedAt: now() });
    for (const c of record.calls) if (c.status === "running") c.status = "failed";
    onUpdate(record);
    const err = new Error(message);
    err.agentMessage = `The sub-agent failed: ${message}`;
    err.record = record;
    return err;
  };
  if (!task) throw fail("Empty task.");
  onUpdate(record);
  const history = [{ role: "user", content: task }];
  let outcome;
  try {
    outcome = await loop({
      ...loopParams,
      history,
      systemPrompt: context ? `${SYSTEM_PROMPT}\n\n${context}` : SYSTEM_PROMPT,
      maxDepth: SUBAGENT_MAX_STEPS,
      executeToolCall,
      sessionExecutedTools: new Set(),
      onStepChange: ({ label, kind, step }) => {
        record.activity = { label, kind, step };
        onUpdate(record);
      },
      onToolCallStart: (tc) => {
        const call = { name: tc.name, target: String(tc.input?.query || tc.input?.title || tc.input?.id || tc.input?.quizId || tc.input?.lessonId || "").slice(0, 80), status: "running" };
        record.calls.push(call);
        onUpdate(record);
        return { updateStatus: (status) => { call.status = status === "success" ? "done" : "failed"; onUpdate(record); } };
      },
      onUsage: (usage) => {
        record.usage.input += usage.input || 0;
        record.usage.output += usage.output || 0;
        loopParams?.onUsage?.(usage);
        onUpdate(record);
      },
    });
  } catch (error) {
    throw fail(error?.message || "Request failed.");
  }
  if (!outcome?.success) throw fail(outcome?.aborted ? "Cancelled." : outcome?.error || "Request failed.");
  const report = history.filter((m) => m.role === "assistant" && m.content).map((m) => m.content).pop() || "";
  if (!report) throw fail("No report was returned.");
  Object.assign(record, { status: "done", result: report.slice(0, RESULT_CAP), endedAt: now() });
  onUpdate(record);
  return { text: record.result, record };
}
