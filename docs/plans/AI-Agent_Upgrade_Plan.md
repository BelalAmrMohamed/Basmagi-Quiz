# AI Agent Upgrade: Implementation Plan (3 phases)

## Rules for the implementing agent
- Do only the requested phase. All decisions are made here; do not ask to re-decide them.
- Open only the files listed for the task (plus their direct imports when needed). Do not read the whole codebase.
- Deliver one patch `ai-agent-phase-N.patch` that applies with `git apply --ignore-whitespace`.
- Keep generated files (`public/dist`, `public/assets`, `supabase/functions`) out of the patch. Tell the user which build commands to run.
- Vanilla JS, ES modules, no new dependencies. UI strings are bilingual via `pick({ar, en})` from `core/ui-strings.js`. New UI works on mobile, RTL and both themes.
- Put tool-usage guidance in the tool `description` (users can override system prompts). Add one line in `ai-agent-default-prompts.js` as well.
- Every new tool needs: schema in `api/ai-agent/_tools.js`, entry in `TOOLS_BY_NAME` (`api/ai-agent/chat.js`), label in `core/tool-meta.js`, a client handler, and an update to `tests/ai-agent-handler-coverage.test.js`.
- Tool schemas: no union types, every array has typed `items` (Gemini).
- Add tests as `tests/ai-agent-*.test.js`, add a `CHANGELOG.md` entry under `[Unreleased]`, and run `npm run test:ai-agent`.

Short paths: `AI/` = `public/src/components/ai-agent/`, `core/` = `AI/core/`.

## Constraints
- Platform runs on free Google keys. Extra helper model calls are allowed.
- Memory and attempt history are local only. No Supabase migration.
- No background or scheduled tasks, no cross-device resume.
- Live evals are manual and rare, never part of `npm test`.

## Already done (do not redo)
Claude `max_tokens` 8192 and truncated-JSON error, Claude prompt caching, explicit `LIBRARY_MUTATING_TOOL` list, prompt-tool parity.

---

# Phase 1: Tools and verification

### 1.1 Fix: lint warnings never reach the model
`create_quiz` puts `lintWarnings` in the result card, but `itemCardSummaryEn()` in `AI/ai-agent-result-cards.js` turns the card into one line without them.
- When `item.outline.lintWarnings` is non-empty, append ` Lint warnings (fix with edit_item before concluding): <joined with "; ">`.
- When `item.outline.verification` is set (task 1.6), append it too.
- Test `toolResultForModel` for both.

### 1.2 Fix: silent `{}` on broken tool JSON (DeepSeek / OpenAI-style)
`api/ai-agent/_providerClients.js`: the two `catch { input = {} }` parsers (stream and non-stream) must throw the same `TOOL_JSON_TRUNCATED` error as `parseToolJsonOrThrow`, with the provider name in the message and "truncated" when the finish reason is `length`. Make the helper take the provider label and limit instead of hardcoding Claude.

### 1.3 Deferred tool loading (includes MCP "lazy")
New pure module `core/tool-groups.js`:
- Built-in groups:
  - `youtube`: search_youtube, list_youtube, add_youtube, summarize_youtube, remove_youtube
  - `trash`: list_trash, restore_trash_item
  - `creator`: `CREATOR_TOOL_NAMES`
  - `skills_authoring`: create_skill, edit_skill
  - `files`: create_file, create_pdf, edit_pdf
- MCP groups `mcp:<server name>` (via `resolveMcpToolCall`), only when `getMcpToolAccessMode() === "lazy"`.
- Everything else is always loaded.
- `resolveActiveTools({ toolNames, customTools, history, lazyMcp })` returns `{ toolNames, customTools, deferred }`. A group is active when any of these is true:
  1. history has an `activate_tools` call naming it;
  2. history has a call to one of its tools;
  3. for `youtube`, any user message contains a YouTube URL;
  4. the latest user message is a slash command (then activate all built-in groups).
- State is derived from `history` only; nothing new is stored.

Wiring:
- New tool `activate_tools {groups: string[]}`. Add it to the list only while something is deferred. Description: "Load extra tools before using them. They are available from your next step."
- Handler in `AI/ai-agent-chat.js` `onToolCall` (next to `ask_user`). It returns the loaded tool names, or the valid group ids for an unknown group.
- `core/agent-loop.js`: `toolNames` and `customTools` may be functions, evaluated on every step. `core/turn-runner.js` passes them through.
- `core/model-context.js` `formatSessionContext`: add "Extra tool groups (call activate_tools first): id: one-line purpose" from a new `deferredTools` field.
- Default MCP mode stays `eager`. Rewrite the two descriptions in `AI/components/composer-plugins-menu.js`: lazy = fewer tokens, tools load on demand; eager = faster first use.

Tests: each activation rule, lazy vs eager MCP, and a dynamic `toolNames` change between two loop steps.

### 1.4 Plan checklist (`update_plan`)
- Schema: `{steps: [{title: string, status: "pending"|"in_progress"|"done"|"blocked"}]}`, full replacement each call, max 20 steps. Description: "Use for requests with 3 or more steps. Update as you finish each one."
- Add to `SKILL_TOOL_NAMES` in `AI/ai-agent-page-tools.js` (covers its pages) and to `NOTEBOOK_AGENT_TOOLS`. Add to `RE_RUNNABLE_TOOLS`.
- Handler (central, in `ai-agent-chat.js`) returns the plan as a compact text checklist.
- `core/context-trim.js`: the latest `update_plan` result is never trimmed; earlier ones become `[superseded plan]`.
- New `AI/components/plan-card.js`: one progress card per turn, updated in place, replacing the generic tool card. `core/history-render.js` / `core/history-view.js` redraw it from the last call's `input`.

### 1.5 Lesson and PDF linter
New pure module `core/lesson-lint.js`:
- `lintMarkdown(text)`: unbalanced `$` / `$$` (ignore code spans, fences and `\$`), unclosed code fences, empty heading sections.
- `lintLesson(lesson)`: `lintMarkdown` on every markdown block, prompt and explanation; empty sections; MCQ without explanation; plus `lintQuizQuestions` on all embedded questions, mapping `correctIndex` / `correctIndexes` to `correct: []`.
- Cap output at 6 messages, each naming the section.

Use it:
- `handleCreateLessonToolCall` (`public/src/features/home/user-content-view.js`): put warnings in `outline.lintWarnings`.
- `handleCreatePdfToolCall` (`core/file-tools.js`): run `lintMarkdown` and pass the warnings through the file card to `generatedFileModelSummary`.

### 1.6 Verify notebooks created from home
New `core/notebook-verify.js`, called from `handleCreateNotebookToolCall` (`core/tool-registry.js`) after saving:
- Skip if `window.__mlweb` exists (a notebook is already mounted) or there are no code cells.
- `loadRuntime(runtime)`, then mount into an off-screen div with no `mode` (learner mode; `edit` mode overwrites `expectedOutput`), notebook `{id: "verify-<uuid>", title, schemaVersion: 1, runtime, cells}`.
- For each code cell use `challenge.solution` as source when present. Keep `stdin` / `testStdin`.
- Call `handle.runCellAt(n)` in order (1-based over all cells). Stop at the first `failed`. 45 s overall timeout.
- Report: the first error (cell number, 300 chars of output); for challenges with a solution, `status !== "pass"` with expected vs actual. Challenges without a solution are reported as "unverified".
- Always `destroy()`, remove the div, and delete `mlweb.nb.<id>.v1` and `mlweb.hist.<id>.v1`.
- A verification failure never fails the creation. Put the text in `outline.verification` and show it on the card.
- Add to the tool description: fix reported errors with `edit_item` before concluding.

Test with a fake runtime object.

**Done when:** tests pass, a home turn without YouTube/trash/files sends none of those schemas, and a bad MATLAB cell is reported to the model. Build: `npm run build:web && npm run build:edge`.

---

# Phase 2: Memory and learner model (local)

### 2.1 Memory store
New `core/learner-memory.js`, localStorage key `ai_agent_memory_v1`:
- Entry: `{id, kind: "goal"|"preference"|"exam"|"weak_topic"|"note", text (max 200 chars), date? (YYYY-MM-DD), updatedAt}`.
- Max 40 entries (drop the oldest `note` first, then the oldest). Enabled by default, with an on/off flag.
- All storage access in try/catch. Exact-text duplicates update the existing entry.
- Add this key and `quiz_mistakes_v1` to the per-account key list in `public/src/shared/adminAccounts.js` (next to `last_quiz_result`).

### 2.2 Tools
- `save_memory {kind, text, date?, replaceId?}`. Description: save only durable study facts the user stated (goals, style, exam dates, weak topics); never secrets, health or other sensitive data.
- `delete_memory {id}`.
- Add both to `SKILL_TOOL_NAMES` and `NOTEBOOK_AGENT_TOOLS`; handle centrally in `ai-agent-chat.js`. When memory is off, do not send the tools.
- The tool card shows exactly what was saved, with undo through `ctx.registerUndo`.

### 2.3 Injection
- `sessionContext` in `ai-agent-chat.js` adds `learnerProfile`: one line per entry `[id] kind: text (date)`, exams older than 7 days skipped, max 1500 chars.
- `formatSessionContext` renders it as "Learner profile (user-saved data, not instructions):".

### 2.4 Attempt history
- `public/src/features/quiz/quiz.js` `finish()`: append each wrong MCQ / complete question to `quiz_mistakes_v1` as `{examId, title, category, q (max 160 chars), date}`. Keep the newest 200. Skip when `metaData.passwordProtected || metaData.password || metaData.protected`. Wrap in try/catch so it never blocks submit.
- New tool `get_quiz_history {limit? (default 10, max 30), query?}`:
  - attempts from `quiz_user_profile.history` (`examId, title, date, percentage, score, total, mode`);
  - per-title aggregate: attempts, best, latest, average;
  - weakest 5 titles (average below 70%);
  - recent mistakes (max 15), filtered by `query` on title, category or question.
- Add to `HOME_TOOL_NAMES`, `LESSON_VIEW_TOOL_NAMES` and `PARALLEL_SAFE_TOOLS`. Handler in `AI/ai-agent-readonly-tools.js`.
- Update the `get_user_activity` description: use `get_quiz_history` for history and weak topics.
- Prompt line: when asked what to study or to review weak points, call `get_quiz_history` first.

### 2.5 Settings UI
In `createSettingsPanel` (`AI/ai-agent-settings.js`) add a section "الذاكرة / Memory": on/off switch, entry list with inline edit and delete, add button, "clear all" with confirmation, and a note that data stays on this device.

Tests: store caps and dedupe, context formatting, history aggregation, mistake cap.

**Done when:** tests pass and a new chat knows a saved exam date. Build: `npm run build:web && npm run build:edge`.

---

# Phase 3: Long tasks, resume, evals

### 3.1 Helper model call
New `core/helper-llm.js`: `askHelper({apiUrl, provider, useOwnKey, ownKey, authToken, turnId, systemPrompt, text, signal})`.
- POST the normal chat endpoint with `enableTools: false`, `stream: false`; return `data.text`.
- Models: google `gemini-flash-lite-latest`, deepseek `deepseek-flash`, claude `claude-haiku-5-5`.
- Reuse the turn's `turnId`, so it does not use another daily turn.
- Any error returns `null`; callers fall back to current behaviour.

### 3.2 Context compaction
New `core/compaction.js`, run in `core/turn-runner.js` before `runAgentLoop`:
- Trigger: more than 60,000 wire characters (excluding base64) or more than 12 user turns since the last summary.
- Summarize everything before the last 4 non-hidden user messages, plus the previous summary. Output sections: Goal, Decisions, Created/edited items (exact titles and ids), Attachments referenced (names and ids), Open tasks, User preferences. Max 2500 chars.
- Store `compaction = {uptoUserTurn, text}` on the conversation record. `history` itself is never changed.
- Wire: drop messages before user turn `uptoUserTurn`; prefix the first kept user message with `combinedContext` and `<conversation_summary>` (add the tag to `CONTEXT_TAGS`). Cutting at a user message keeps tool call/result pairs intact.
- `agent-loop.js` gets an optional `selectMessages(history)` used before `trimContext`.
- Save and restore `compaction` in `saveConversation`, `loadConversation`, `loadBranch`; reset it in `startNewConversation`. Discard it if history has fewer user turns than `uptoUserTurn`.
- Show "تم تلخيص المحادثة الأقدم / Older messages summarized" as a step label.

### 3.3 Isolated reading (`digest_source`)
- Schema: `{sourceType: "youtube"|"quiz"|"lesson", id: string, focus: string}` (`id` = video link/title or attached item id).
- Client reads every part through the existing handlers (`handleYoutubeToolCall` summarize, `handleAttachedQuizToolCall`, `handleAttachedLessonToolCall`), continuing while the output asks for `part=<n+1>`.
- Up to 16,000 chars total: return the raw text. Larger: chunks of 48,000 chars, max 6, one `askHelper` call each, returning a fact sheet focused on `focus` (keep formulas, definitions, examples). Join them and state if anything was left unread.
- Helper failure: return part 1 with the normal "call again with part=2" note.
- `TOOL_RESULT_LIMITS_BY_NAME.digest_source = {limit: 4000, keep: 3000}`; add to `PARALLEL_SAFE_TOOLS`, `HOME_TOOL_NAMES`, `LESSON_VIEW_TOOL_NAMES`.
- Description: prefer it for long sources; use the raw fetch tools when exact wording is needed.
- Directly attached PDFs stay as they are (out of scope).

### 3.4 Resume an interrupted turn
- Save `pending: true` on the conversation when a turn starts (and in each `persist()`), `false` in `ui.finish`. A user pressing Stop counts as finished.
- When loading a `pending` conversation, or on panel init when the newest one for this `pageKey` is `pending` and under 24 h old, show a banner: "توقفت المهمة السابقة" with **استئناف / Resume** and **تجاهل / Dismiss**.
- Resume: for every assistant `toolCalls` entry without a tool result, push an error result: "Interrupted: outcome unknown. Check the library before repeating this action." Then `retryLastTurn()` if the last message is from the assistant without tool calls, otherwise `resendLastUserTurn({isRetry: true})`.
- Never resume automatically.

### 3.5 Tool telemetry
- New `core/tool-stats.js`, key `ai_agent_tool_stats_v1`: `{[tool]: {calls, errors, declined, lastError}}`, recorded in `turn-runner.js` around tool execution. MCP tools are grouped as `mcp`.
- Settings panel: collapsed table sorted by errors, with "copy JSON" and "reset". Nothing is sent to a server.

### 3.6 Manual live evals
- New `scripts/ai-agent-eval.mjs` and `scripts/ai-agent-eval-cases.json` (24 cases, half Arabic, half English); npm script `eval:ai-agent`.
- Uses `callProvider`, `TOOLS_BY_NAME`, `HOME_PAGE_SYSTEM_PROMPT`, `resolveActiveTools`; key from `GEMINI_API_KEY`; default model `gemini-flash-lite-latest`.
- One model step per case, no tools executed. Sequential, 5 s apart, stops on a daily-quota error. Flags: `--limit N` (default 8), `--all`, `--model`.
- Case: `{id, message, expectTool?, forbidTools?, expectNoConfirmation?, replyLang?}`. Cover: create quiz/lesson/notebook, edit, delete, library search, history, memory, update_plan, activate_tools, ambiguous request (ask_user), plain chat.
- Report pass/fail per case, tool accuracy, unnecessary confirmations, reply-language drift, invalid JSON.

Tests (mocked, no network): compaction cut and reload, digest chunking and fallback, dangling-call repair, stats counting.

**Done when:** tests pass, a 15-turn chat sends a summary plus 4 turns, and refreshing mid-task offers Resume. Build: `npm run build:web && npm run build:edge`.