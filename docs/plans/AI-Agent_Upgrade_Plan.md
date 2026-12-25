# Important Notes
- "switching devices mid-task" is not possible, because normal users don't sign in, only admins must sign in, for normal users it's optional.
- "Live LLM Evals & Tool Telemetry" Must run rarely, the platform depends on Free API Keys from Google.
- Some of the items listed below are already implemented.

# What It's Missing to Be a True "Agent"

1. **Cross-Session Memory & a Real Learner Model (Biggest Gap)**
   - Conversations live isolated per `pageKey` inside IndexedDB ([ai-agent-history-idb.js](file:/public/src/components/ai-agent/ai-agent-history-idb.js)), and [get_user_activity](file:/public/src/components/ai-agent/ai-agent-readonly-tools.js#L258-L275) only exposes the single `last_quiz_result` record—not an attempt history or weak-topic profile.
   - **Recommendation:** Add a small, user-editable persistent memory (study goals, preferred difficulty/style, exam dates, weak concepts) injected into `<session_context>`, plus a real quiz-attempt history tool so the agent can act proactively across sessions instead of starting from scratch every chat.

2. **Explicit Planning / Checklist State**
   - [agent-loop.js](file:/public/src/components/ai-agent/core/agent-loop.js) executes one model round-trip at a time with no explicit plan or step tracker. On multi-step requests (e.g., *"turn this folder of 3 lectures into a course with lessons, quizzes, and a summary PDF"*), the plan lives only implicitly in context—where older tool results get cut to 300 chars.
   - **Recommendation:** Add a turn-scoped `update_plan` / checklist tool (never trimmed by `context-trim.js`) rendered as a compact progress card in the UI. Both the model and the user stay aligned on what's done, blocked, or next.

3. **Real Context Compaction (Instead of Lossy Truncation)**
   - [context-trim.js](file:/public/src/components/ai-agent/core/context-trim.js#L22-L25) trims old tool outputs (`TOOL_RESULT_LIMIT = 600` → `TOOL_RESULT_KEEP = 300`), drops attachments after `KEEP_ATTACHMENT_TURNS = 2`, and summarizes heavy tool inputs. It never compacts older conversation turns into a coherent state summary.
   - **Recommendation:** When estimated wire size or turn count crosses a threshold, run a cheap compaction step that summarizes older turns into a structured working-state block (decisions made, created IDs, open tasks) while keeping the most recent turns verbatim.

4. **Lazy / Deferred Tool Loading**
   - [HOME_TOOL_NAMES](file:/public/src/components/ai-agent/ai-agent-page-tools.js#L24-L53) sends ~40+ tool schemas on **every single step**, plus up to 64 custom MCP schemas ([chat.js](file:/api/ai-agent/chat.js)). That inflates token usage, adds latency, and hurts tool-selection accuracy on smaller/free-tier models.
   - **Recommendation:** Group rarely used tools (YouTube, Trash, Creator Info, Skill authoring, MCP connectors) behind a lightweight index + `search_tools` / `activate_tools` meta-tool (similar to how you already do progressive disclosure for Skills).

5. **Durable & Background Execution (Not Tied to an Open Tab)**
   - The entire loop runs in the browser tab and mutates client-side storage; [chat.js](file:/api/ai-agent/chat.js) is a stateless single-step proxy (`maxDuration = 60`). Refreshing or switching devices mid-task kills the turn, and the agent can't wake up on a schedule (e.g., spaced-repetition review nudges).
   - **Recommendation:** Checkpoint in-progress turn state to IndexedDB so interrupted multi-step turns can offer a *"Resume"* button. Longer term, leverage your existing Supabase + Telegram bot setup for background/scheduled tasks.

6. **Broader Closed-Loop Verification**
   - `create_quiz` already feeds [quiz-lint.js](file:/public/src/components/ai-agent/core/quiz-lint.js) warnings back to the model ([user-content-view.js](file:/public/src/features/home/user-content-view.js#L211-L223)), which is great.
   - **What's missing:**
     - **Lessons & PDFs** have no deterministic linter (broken LaTeX delimiters, missing explanations on embedded questions, empty sections).
     - **`create_notebook` on the home page** can't execute/verify its generated code or `challenge.expectedOutput` (unlike the open notebook editor, which has `notebook_run_cell`).
     - Your prompts don't explicitly tell the model to auto-fix `lintWarnings` returned by `create_quiz` before concluding.

7. **Sub-agents / Context Isolation for Heavy Reading**
   - Reading a long PDF or multi-part YouTube transcript dumps every chunk directly into the main reasoning context.
   - **Recommendation:** Add a narrow internal helper call (read/summarize in an isolated context, return only a compact fact sheet) so bulk ingestion doesn't crowd out the user's primary task.

8. **Live LLM Evals & Tool Telemetry**
   - You have strong unit tests in `tests/`, but they run against mocks. There's no evaluation suite measuring real model behavior (tool-selection accuracy, unnecessary confirmations, reply-language drift, truncated JSON, steps per task).
   - **Recommendation:** Build a small golden eval suite (~20–30 Arabic + English prompts) you run before changing prompts/schemas/models, and track tool error rates per tool name.

---

### High-ROI Concrete Fixes Spotted in the Code

- **Claude `max_tokens: 2048` silently truncates large tool calls** ([_providerClients.js](file:/api/ai-agent/_providerClients.js#L413)): Generating a 15-question quiz, a full lesson, or a notebook easily exceeds 2,048 tokens. When JSON cuts off mid-stream, `JSON.parse(call.json || "{}")` silently falls back to `{}`. Raise `max_tokens` (model-aware, e.g. 8192+) and return a structured error to the model when JSON parsing fails or `stop_reason === "max_tokens"`.
- **MCP `"lazy"` mode toggle is currently a no-op:** [composer-plugins-menu.js](file:/public/src/components/ai-agent/components/composer-plugins-menu.js#L242-L269) lets users switch between `"lazy"` and `"eager"` via `setMcpToolAccessMode()`, and [mcp-store.js](file:/public/src/components/ai-agent/core/mcp-store.js#L15-L31) stores it—but `getMcpToolAccessMode()` is never called anywhere else; [ai-agent-chat.js](file:/public/src/components/ai-agent/ai-agent-chat.js#L1833) always sends all enabled schemas (`customTools: getEnabledMcpToolSchemas()`). Either wire it up or hide the toggle until implemented.
- **No prompt caching on multi-step turns** ([_providerClients.js](file:/api/ai-agent/_providerClients.js)): You already read `cache_creation_input_tokens` and `cache_read_input_tokens` in `anthropicInput()`, but never send `cache_control` blocks. Marking the static system prompt + tool definitions (and `<library_context>` when unchanged) as cacheable will cut multi-step cost and latency sharply on Claude (and similarly for Gemini context caching where supported).
- **Tighten `LIBRARY_MUTATING_TOOL` in [turn-runner.js](file:/public/src/components/ai-agent/core/turn-runner.js#L76):** `/^(create|edit|delete|rename|move|add|remove|update)_/` misses `restore_trash_item` (so restored items can leave lookup caches stale) while unnecessarily invalidating caches for `create_file`, `create_pdf`, `edit_pdf`, `create_flashcards`, and `create_skill`. Switch to an explicit `Set`.
- **Prompt–tool parity in [ai-agent-default-prompts.js](file:/public/src/components/ai-agent/ai-agent-default-prompts.js):** `HOME_PAGE_SYSTEM_PROMPT` doesn't document `ask_user`, `check_usage`, `list_trash`, `restore_trash_item`, `get_user_activity`, or the skill tools (`load_skill`, `create_skill`, `edit_skill`). Even when schemas are attached, brief guidance on *when* to prefer `ask_user` vs. plain text or `edit_item` (`set_questions`) vs. `edit_quiz` makes tool selection noticeably more reliable.
- **Open-ended verification/note:** If you'd like to prioritize any of these, my top 3 to do first are: **(1)** fixing Claude's `max_tokens` + truncated tool JSON handling + `LIBRARY_MUTATING_TOOL` + prompt caching, **(2)** wiring up the MCP `"lazy"` mode / deferred tool loading, and **(3)** adding a lightweight `update_plan` tool + persistent learner memory.

I can turn any of these into a concrete implementation plan or fix the quick bugs directly if you'd like.