// PURE: the one registry of built-in agent tools. Each tool declares who handles it and which pages offer it.
// handler "chat" = handled centrally in ai-agent-chat.js, so any page can offer it.
// handler "page" = handled by that page's onToolCall (tests/ai-agent-tooling.test.js checks it is).

export const AGENT_PAGES = ["home", "createQuiz", "createLesson", "lesson", "notebook", "result"];

const tools = (handler, pages, names) =>
  Object.fromEntries(names.split(/\s+/).map((name) => [name, { handler, pages: pages === "all" ? AGENT_PAGES : pages.split(" ") }]));

export const TOOL_CATALOG = {
  // Core: every page.
  ...tools("chat", "all", "get_quiz_history digest_source"),
  ...tools("chat", "all", "search_library parse_item_info get_user_activity"),
  ...tools("chat", "all", "get_creator_info display_creator_card"),
  ...tools("chat", "all", "create_file create_pdf edit_pdf"),
  ...tools("chat", "all", "load_skill read_skill_resource create_skill edit_skill ask_user suggest_plugin run_python run_matlab run_cpp run_rust run_sql update_plan save_memory delete_memory"),
  ...tools("chat", "all", "run_subagent view_image ocr_image"),

  ...tools("chat", "home createQuiz createLesson", "get_authoring_guide"),

  ...tools("page", "home createLesson", "create_lesson"),
  ...tools("page", "home lesson", "create_quiz fetch_attached_quiz fetch_attached_lesson"),
  ...tools("page", "home", "create_notebook edit_quiz edit_item delete_quiz create_folder create_course move_item"),
  ...tools("page", "home", "search_attached_content check_usage list_trash restore_trash_item"),
  ...tools("page", "home", "search_youtube list_youtube add_youtube summarize_youtube remove_youtube"),
  ...tools("page", "createQuiz", "edit_current_quiz reset_quiz_page"),
  ...tools("page", "createLesson", "add_lesson_section add_lesson_question"),
  ...tools("page", "lesson", "create_flashcards"),
  ...tools("page", "notebook", "notebook_add_cell notebook_edit_cell notebook_delete_cell notebook_set_cells notebook_search_cells"),
  ...tools("page", "notebook", "notebook_run_cell notebook_run_all notebook_clear_outputs notebook_list_files notebook_read_file"),
  ...tools("page", "notebook", "notebook_write_file notebook_delete_file notebook_rename_file notebook_list_samples notebook_add_from_samples"),
};

export const toolsForPage = (page) => Object.keys(TOOL_CATALOG).filter((name) => TOOL_CATALOG[name].pages.includes(page));
