// =============================================================================
// public/src/components/ai-agent/core/skills-store.js
// IndexedDB-backed store for Claude Code / Claude.ai style Skills (.skill / SKILL.md),
// plus 3 built-in starter skills and built-in load_skill / read_skill_resource handlers.
// =============================================================================

const DB_NAME = "basmagi_ai_skills_v1";
const STORE_NAME = "skills";
const DISABLED_BUILTINS_KEY = "ai_agent_disabled_builtin_skills";

export const SKILL_TOOL_NAMES = ["load_skill", "read_skill_resource", "create_skill", "edit_skill"];

export const BUILTIN_SKILLS = [
  {
    id: "skill:quiz-quality-reviewer",
    name: "quiz-quality-reviewer",
    displayName: "مراجع جودة الامتحانات",
    description: "Review quizzes for duplicate questions, weak distractors, missing explanations, LaTeX formatting, and answer correctness.",
    trigger: "review-quiz",
    allowedTools: ["parse_item_info", "edit_item"],
    enabled: true,
    builtIn: true,
    source: "built-in",
    body: `# Quiz Quality Reviewer

When reviewing a quiz:
1. Inspect the quiz outline or questions using \`parse_item_info\`.
2. Check every question for:
   - Duplicate or near-duplicate question stems
   - Duplicate options or options with severe length skew (correct answer much longer than distractors)
   - Missing or vague \`explanation\` fields
   - Plain-text math that should be LaTeX (\`$...$\` inline, \`$$...$$\` display)
   - True/False options matching the quiz language (\`["صح", "خطأ"]\` or \`["True", "False"]\`)
   - Ambiguous or factually incorrect answer keys
3. Report concrete findings briefly, grouped by question number.
4. Apply fixes with \`edit_item\` using targeted \`patch.ops\` (such as \`set_questions\`) when asked to improve directly.`,
    resources: {},
  },
  {
    id: "skill:arabic-lecture-summarizer",
    name: "arabic-lecture-summarizer",
    displayName: "ملخّص المحاضرات الذكي",
    description: "Turn dense lectures, PDFs, or YouTube transcripts into crisp, structured Arabic study summaries with key takeaways and recall questions.",
    trigger: "summarize-lecture",
    allowedTools: ["fetch_attached_lesson", "summarize_youtube", "create_pdf", "create_lesson"],
    enabled: true,
    builtIn: true,
    source: "built-in",
    body: `# Arabic Lecture Summarizer

Structure every summary as:
1. **الفكرة الأساسية (TL;DR):** 2–3 sentences capturing the core theme.
2. **المفاهيم والمصطلحات المهمة:** Bullet list keeping technical English terms in parentheses next to the Arabic explanation.
3. **شرح منظم حسب الأقسام:** Short, scannable subsections with LaTeX formulas where applicable.
4. **أهم النقاط المتوقعة في الامتحان:** 3–5 high-yield exam tips.
5. **أسئلة مراجعة سريعة:** 3–5 short self-test questions with answers clearly separated at the bottom.

Output behavior:
- Write the summary cleanly in the chat by default.
- If the user asks for a PDF, downloadable document, printable summary, or says "PDF", call \`create_pdf\` immediately with this exact structured Markdown summary (do NOT paste the whole text twice in chat).
- If the user asks to save it as a lesson, call \`create_lesson\` instead.
- Avoid filler phrases. Keep all math in LaTeX.`,
    resources: {},
  },
  {
    id: "skill:coding-challenge-author",
    name: "coding-challenge-author",
    displayName: "مصمّم التحديات البرمجية",
    description: "Design graded MATLAB or C++17 notebook coding challenges with clear problem statements, starter code, exact expected stdout, hints, and model solutions.",
    trigger: "coding-challenge",
    allowedTools: ["create_notebook", "notebook_add_cell", "notebook_run_cell"],
    enabled: true,
    builtIn: true,
    source: "built-in",
    body: `# Coding Challenge Author

For each coding challenge:
1. Preceding **Markdown cell**: clear task statement, input/output format, and 1–2 concrete examples.
2. **Code cell**: runnable starter code with TODO comments, plus a \`challenge\` object:
   - \`expectedOutput\`: exact stdout produced by the model solution (never guessed)
   - \`matchMode\`: \`"trimmed"\` (default), \`"numeric"\` with \`tolerance\` for floating point, or \`"exact"\` when whitespace matters
   - \`testStdin\`: required for C++17 challenges reading from \`cin\`
   - \`hint\`: concise nudge without revealing the answer
   - \`solution\`: complete working model solution
3. In open notebooks, verify the solution output using \`notebook_run_cell\` whenever possible.`,
    resources: {},
  },
];

let memorySkillsCache = null;

function readDisabledBuiltins() {
  try {
    const raw = globalThis.localStorage?.getItem(DISABLED_BUILTINS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function writeDisabledBuiltins(set) {
  try {
    globalThis.localStorage?.setItem(DISABLED_BUILTINS_KEY, JSON.stringify([...set]));
  } catch {
    // ignore storage failures
  }
}

function openSkillsDb() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "name" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readCustomSkillsFromDb() {
  const db = await openSkillsDb();
  if (!db) return memorySkillsCache || [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function listAllSkills() {
  const disabledBuiltins = readDisabledBuiltins();
  const builtins = BUILTIN_SKILLS.map((s) => ({
    ...s,
    enabled: !disabledBuiltins.has(s.name),
  }));
  const custom = await readCustomSkillsFromDb();
  const merged = [...builtins, ...custom];
  memorySkillsCache = custom;
  return merged;
}

export function getCachedSkillsSnapshot() {
  const disabledBuiltins = readDisabledBuiltins();
  const builtins = BUILTIN_SKILLS.map((s) => ({
    ...s,
    enabled: !disabledBuiltins.has(s.name),
  }));
  const custom = Array.isArray(memorySkillsCache) ? memorySkillsCache : [];
  return [...builtins, ...custom];
}

export async function saveCustomSkill(skill) {
  const clean = {
    ...skill,
    builtIn: false,
    enabled: skill.enabled !== false,
    updatedAt: Date.now(),
  };
  const db = await openSkillsDb();
  if (db) {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(clean);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Failed to save skill"));
    });
  }
  const existing = Array.isArray(memorySkillsCache) ? memorySkillsCache : [];
  const idx = existing.findIndex((s) => s.name === clean.name);
  if (idx >= 0) existing[idx] = clean;
  else existing.push(clean);
  memorySkillsCache = existing;
  return clean;
}

export async function setSkillEnabled(name, enabled) {
  const isBuiltIn = BUILTIN_SKILLS.some((s) => s.name === name);
  if (isBuiltIn) {
    const disabled = readDisabledBuiltins();
    if (enabled) disabled.delete(name);
    else disabled.add(name);
    writeDisabledBuiltins(disabled);
    return;
  }
  const custom = await readCustomSkillsFromDb();
  const target = custom.find((s) => s.name === name);
  if (!target) return;
  await saveCustomSkill({ ...target, enabled: !!enabled });
}

export async function deleteCustomSkill(name) {
  const db = await openSkillsDb();
  if (db) {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(name);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Failed to delete skill"));
    });
  }
  if (Array.isArray(memorySkillsCache)) {
    memorySkillsCache = memorySkillsCache.filter((s) => s.name !== name);
  }
}

export async function findSkillByName(name) {
  const wanted = String(name || "").trim().toLowerCase();
  if (!wanted) return null;
  const all = await listAllSkills();
  return all.find((s) => s.name.toLowerCase() === wanted) || null;
}

/**
 * Compact one-line-per-skill index for <session_context> (progressive disclosure).
 * Full bodies are only loaded on demand via `load_skill`.
 */
export function formatSkillsIndex(skills) {
  const enabled = (skills || []).filter((s) => s && s.enabled !== false);
  if (!enabled.length) return "";
  return enabled
    .map((s) => `- ${s.name}: ${String(s.description || "").slice(0, 140)}`)
    .join("\n");
}

/** Same wire format as ai-agent-result-cards.js createItemCardResult (kept here so this module stays DOM-free). */
function skillCardResult(skill, updated) {
  return `[PLATFORM_ITEM_CARD]${JSON.stringify({ kind: "skill", id: skill.name, title: skill.displayName, updated })}`;
}

function skillError(message, agentMessage) {
  const err = new Error(message);
  err.agentMessage = agentMessage;
  return err;
}

async function editSkill(input) {
  const name = String(input.name || "").trim().replace(/^\//, "");
  const skill = await findSkillByName(name);
  if (!skill) throw skillError(`لم يتم العثور على المهارة «${name}».`, `Skill "${name}" not found. Use create_skill for a new skill.`);
  if (skill.builtIn) {
    throw skillError("المهارات المدمجة لا يمكن تعديلها.", `"${skill.name}" is built-in and read-only. Use create_skill with a new name to make a customised copy.`);
  }

  let body = String(input.body || "").trim() || skill.body;
  for (const edit of Array.isArray(input.edits) ? input.edits : []) {
    const oldText = String(edit?.oldText || "");
    if (!oldText || body.split(oldText).length !== 2) {
      throw skillError("تعذر تطبيق التعديل على المهارة.", `edits[].oldText must match exactly once in SKILL.md: ${JSON.stringify(oldText.slice(0, 80))}. Nothing was changed.`);
    }
    body = body.replace(oldText, () => String(edit.newText ?? ""));
  }

  const next = { ...skill, body };
  for (const key of ["displayName", "description"]) {
    if (String(input[key] || "").trim()) next[key] = String(input[key]).trim();
  }
  if (Array.isArray(input.allowedTools)) next.allowedTools = input.allowedTools.map(String);
  if (input.resources && typeof input.resources === "object") next.resources = { ...skill.resources, ...input.resources };

  const changed = ["body", "displayName", "description", "allowedTools", "resources"]
    .some((key) => JSON.stringify(next[key]) !== JSON.stringify(skill[key]));
  if (!changed) throw skillError("لا يوجد أي تغيير على المهارة.", "edit_skill received no changes. Pass body, edits, description, displayName, allowedTools or resources.");

  return skillCardResult(await saveCustomSkill(next), true);
}

/**
 * Built-in handler for load_skill and read_skill_resource.
 * Returns null if the tool is not a skill tool.
 */
export async function handleBuiltinSkillToolCall(toolCall) {
  if (toolCall?.name === "load_skill") {
    const name = String(toolCall?.input?.name || "").trim();
    const skill = await findSkillByName(name);
    if (!skill) {
      const all = await listAllSkills();
      const err = new Error(`لم يتم العثور على المهارة «${name}».`);
      err.agentMessage = `Skill "${name}" not found. Available skills: ${all.filter((s) => s.enabled).map((s) => s.name).join(", ") || "none"}.`;
      throw err;
    }
    const resourcePaths = Object.keys(skill.resources || {});
    const parts = [
      `# Skill: ${skill.displayName} (${skill.name})`,
      skill.description ? `Description: ${skill.description}` : "",
      resourcePaths.length ? `Bundled resources (read via read_skill_resource): ${resourcePaths.join(", ")}` : "",
      "",
      skill.body || "(empty SKILL.md body)",
    ];
    return parts.filter((line) => line !== undefined).join("\n").trim();
  }

  if (toolCall?.name === "read_skill_resource") {
    const skillName = String(toolCall?.input?.skillName || "").trim();
    const path = String(toolCall?.input?.path || "").trim().replace(/^\/+/, "");
    const skill = await findSkillByName(skillName);
    if (!skill) {
      const err = new Error(`لم يتم العثور على المهارة «${skillName}».`);
      err.agentMessage = `Skill "${skillName}" not found.`;
      throw err;
    }
    const content = skill.resources?.[path];
    if (content === undefined) {
      const available = Object.keys(skill.resources || {});
      const err = new Error(`الملف «${path}» غير موجود داخل المهارة.`);
      err.agentMessage = `Resource "${path}" not found in skill "${skill.name}". Available: ${available.join(", ") || "none"}.`;
      throw err;
    }
    return `## ${skill.name}/${path}\n\n${content}`;
  }

  if (toolCall?.name === "edit_skill") return editSkill(toolCall.input || {});

  if (toolCall?.name === "create_skill") {
    const input = toolCall?.input || {};
    const rawName = String(input.name || "").trim();
    const description = String(input.description || "").trim();
    const body = String(input.body || input.instructions || "").trim();
    if (!rawName || !body) {
      const err = new Error("اسم المهارة وتعليماتها (body) مطلوبة.");
      err.agentMessage = "create_skill requires non-empty 'name' and 'body' (Markdown instructions).";
      throw err;
    }
    const slug = rawName
      .toLowerCase()
      .replace(/[^a-z0-9\u0600-\u06FF_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "custom-skill";
    if (await findSkillByName(slug)) {
      throw skillError(`توجد مهارة بالاسم «${slug}» بالفعل.`, `Skill "${slug}" already exists. Use edit_skill to change it, or choose another name.`);
    }
    const allowedTools = Array.isArray(input.allowedTools) ? input.allowedTools.map(String) : [];
    const resources = input.resources && typeof input.resources === "object" ? input.resources : {};
    const saved = await saveCustomSkill({
      id: `skill:${slug}`,
      name: slug,
      displayName: String(input.displayName || rawName).trim(),
      description: description || "مهارة مخصصة تم إنشاؤها من المحادثة.",
      trigger: String(input.trigger || slug).trim(),
      allowedTools,
      body,
      resources,
      enabled: true,
      builtIn: false,
      source: "created-by-agent",
      updatedAt: Date.now(),
    });
    return skillCardResult(saved, false);
  }

  return null;
}

/** Hydrates memorySkillsCache in the background on panel mount. */
export async function warmupSkillsCache() {
  try {
    await listAllSkills();
  } catch {
    // non-fatal
  }
}
