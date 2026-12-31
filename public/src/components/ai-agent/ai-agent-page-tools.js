// =============================================================================
// public/src/components/ai-agent/ai-agent-page-tools.js
// The tool names each page offers to the AI Agent (the `toolNames` option of
// createAIAgentFab). Kept in one dependency-free module so that
//   1. every page mounts exactly the list defined here, and
//   2. tests/ai-agent-behaviour.test.js can check, in plain Node, that a page's
//      system prompt never promises a tool the page does not offer.
// The server only sends the tool schemas named in this list (api/ai-agent/chat.js),
// so a tool that is mentioned in a prompt but missing here simply does not exist
// for the model.
// =============================================================================

import { TOOL_CATALOG, AGENT_PAGES, toolsForPage } from "./core/tool-catalog.js";

/** Read-only library tools (handled by ai-agent-readonly-tools.js). */
export const READONLY_LIBRARY_TOOL_NAMES = ["search_library", "parse_item_info", "get_user_activity"];

/** Read-only creator profile tools (handled by ai-agent-creator-tools.js). */
export const CREATOR_TOOL_NAMES = ["get_creator_info", "display_creator_card"];

/** Standalone file & PDF creation tools (handled centrally by tool-registry.js). */
export const FILE_TOOL_NAMES = ["create_file", "create_pdf", "edit_pdf"];

/** Built-in Skills tools (handled centrally by core/skills-store.js). */
export const SKILL_TOOL_NAMES = ["load_skill", "read_skill_resource", "create_skill", "edit_skill", "ask_user", "update_plan", "save_memory", "delete_memory"];

/** Sub-agents and on-demand image reading (handled centrally in ai-agent-chat.js). */
export const AGENT_TOOL_NAMES = ["run_subagent", "view_image", "ocr_image"];

/** Tools every page with an agent offers (all handled centrally). */
export const CORE_TOOL_NAMES = Object.keys(TOOL_CATALOG).filter((name) => TOOL_CATALOG[name].pages === AGENT_PAGES);

/** Page lists; edit core/tool-catalog.js to change them. */
export const HOME_TOOL_NAMES = toolsForPage("home");
export const CREATE_QUIZ_PAGE_TOOL_NAMES = toolsForPage("createQuiz");
export const CREATE_LESSON_PAGE_TOOL_NAMES = toolsForPage("createLesson");
export const LESSON_VIEW_TOOL_NAMES = toolsForPage("lesson");
