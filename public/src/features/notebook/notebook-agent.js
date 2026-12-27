// =============================================================================
// public/src/features/notebook/notebook-agent.js
// Mounts the AI Agent ("الباشــمبصمج") on the notebook page. Context + tools live in
// notebook-agent-tools.js; prompts and slash commands in components/ai-agent/.
// =============================================================================
import { createAIAgentFab, loadAIAgentModule } from "../../components/ai-agent/ai-agent-lazy.js";
import { NOTEBOOK_PAGE_SYSTEM_PROMPT } from "../../components/ai-agent/ai-agent-default-prompts.js";
import { NOTEBOOK_PAGE_SUGGESTED_PROMPTS } from "../../components/ai-agent/ai-agent-suggested-prompts.js";
import "../../components/ai-agent/ai-agent-actions.js";
import { NOTEBOOK_AGENT_TOOLS, buildNotebookContext, runNotebookTool } from "./notebook-agent-tools.js";

/** Mount the floating agent button. `getHandle` is lazy because the runtime mounts asynchronously. */
export function mountNotebookAgent({ getHandle, getNotebook, getBridge, notebook, lang }) {
  // Page mode passes a fixed notebook; the editor passes a getter because title/runtime/language change while editing.
  const info = getNotebook || (() => ({ title: notebook.title, runtime: notebook.runtime, language: lang, assets: notebook.assets || [] }));
  if (document.querySelector(".notebook-agent-fab") || document.documentElement.classList.contains("embed-mode")) return null;
  const options = {
    pageKey: "notebook",
    placeholder: info().language === "ar" ? "اطلب من الباشــمبصمج مساعدتك في هذا الدفتر" : "Ask El-Bashmebasamag about this notebook",
    defaultSystemPrompt: NOTEBOOK_PAGE_SYSTEM_PROMPT,
    suggestedPrompts: NOTEBOOK_PAGE_SUGGESTED_PROMPTS,
    contextPrompt: () => {
      const handle = getHandle();
      const nb = info();
      return buildNotebookContext({ title: nb.title, runtime: nb.runtime, language: nb.language, cells: handle ? handle.describe() : [] });
    },
    enableTools: true,
    enableFileUpload: true,
    toolNames: NOTEBOOK_AGENT_TOOLS,
    onToolCall: (toolCall, ctx) => {
      const nb = info();
      return runNotebookTool(toolCall, { handle: getHandle(), runtime: nb.runtime, bridge: getBridge?.() || null, assets: nb.assets || [], ctx });
    },
  };
  const fab = createAIAgentFab(options);
  /** Opens the agent with cell `n` (1-based) and its latest output waiting as an attachment. */
  fab.askAboutCell = async (n) => {
    const cell = getHandle()?.describe?.()[n - 1];
    if (!cell) return;
    const text = [`Notebook: ${info().title} (${info().runtime})`, `Cell ${n} (${cell.type}):`, cell.source, ...(cell.output ? ["", "Output:", cell.output] : [])].join("\n");
    const agent = await loadAIAgentModule();
    agent.openAIAgentModal(options, fab);
    agent.getChatPanelForPageKey("notebook")?.addPendingFile?.(new File([text], `cell-${n}.txt`, { type: "text/plain" }));
  };
  fab.classList.add("notebook-agent-fab");
  document.body.appendChild(fab);
  return fab;
}
