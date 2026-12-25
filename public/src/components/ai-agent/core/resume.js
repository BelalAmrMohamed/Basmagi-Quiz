// PURE: makes an interrupted conversation safe to continue.
const INTERRUPTED = "Interrupted: outcome unknown. Check the library before repeating this action.";

/** Adds an error result for every tool call that never got one. @returns {"retry"|"resend"} how to continue */
export function repairInterrupted(history) {
  for (let i = 0; i < history.length; i++) {
    const m = history[i];
    if (m?.role !== "assistant" || !m.toolCalls?.length) continue;
    let end = i + 1;
    const answered = new Set();
    while (history[end]?.role === "tool") answered.add(history[end++].toolCallId);
    const missing = m.toolCalls.filter((c) => !answered.has(c.id));
    history.splice(end, 0, ...missing.map((c) => ({ role: "tool", toolCallId: c.id, toolName: c.name, input: c.input || {}, content: INTERRUPTED, isError: true,
      // A sub-agent cut off mid-run keeps the steps it had saved.
      ...(c.progress ? { subagent: { ...c.progress, status: "failed", error: "Interrupted before it finished.", endedAt: c.progress.endedAt || c.progress.startedAt, activity: undefined } } : {}),
    })));
    for (const c of missing) delete c.progress;
  }
  const last = history[history.length - 1];
  return last?.role === "assistant" && !last.toolCalls?.length ? "retry" : "resend";
}
