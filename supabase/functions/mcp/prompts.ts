// MCP prompts exposed by the Basmagi Quiz connector. Pure module (no Deno / npm imports), tested in Node.
// {name} placeholders in `text` are filled from the prompt's arguments.

export type PromptArgument = { name: string; description: string; required: boolean; values?: string[]; fallback?: string };
export type Prompt = { description: string; arguments: PromptArgument[]; text: string };

export const PROMPTS: Record<string, Prompt> = {
  convert_folder: {
    description: "Convert a shared folder / set of files (e.g. Google Drive) into Basmagi quizzes, lessons and MATLAB/C++ notebooks",
    arguments: [
      { name: "source", description: "Folder link (e.g. Google Drive) or a description of the files to convert", required: true },
    ],
    text: `Call get_authoring_guide(topic="convert") and follow it.\n- Inventory the folder recursively and read every file's real content.\n- Decide per file: questions/exams → quiz; lecture/notes → lesson; MATLAB code → notebook (runtime "matlab"); C++ code or C++ Jupyter notebooks → notebook (runtime "cpp"); other code languages remain non-runnable → offer a lesson with code blocks; unreadable/media-only files → skipped with a reason.\n- Show me one table (file → type → title → reason) and wait for my confirmation when anything is ambiguous or the folder is large; otherwise proceed.\n- Create one link per item (source = the file's own link), then give me a final table of links, warnings and skipped files. Each item is added to my «محتواي» when I open its link.\n\nNow convert this folder: {source}`,
  },
  matlab_notebook: {
    description: "Prompt for turning lecture/lab material into an executable MATLAB-style or C++17 notebook draft (create_notebook_import_link)",
    arguments: [
      { name: "material", description: "Lecture/lab material: a link, pasted text, or 'the attached files'", required: true },
    ],
    text: `Call get_authoring_guide(topic="notebook") first, then build a notebook and call create_notebook_import_link (use dry_run first if unsure).\n- runtime MUST be "matlab" or "cpp". MATLAB is the educational browser subset, not MathWorks MATLAB. C++ uses a remote online compiler with replay semantics; use stdin only on C++ cells.\n- Alternate short Arabic-friendly Markdown explanations (math in LaTeX, no raw HTML) with small runnable code cells (code/comments/output stay left-to-right).\n- Use only the bundled sample images (test.png, testgray.png, pepper.png, Test2.png, GrayTest1.png, BinaryImage.png, GrayscaleImage.png, ColorImage.png, test_lookup.gif).\n- Set "language" to "en" or "ar" (the language of the Markdown explanations; it drives the notebook page direction and UI).\n- Respect limits: ≤200 cells, ≤20000 chars per cell, ≤300KB total.\n- For practice, add coding CHALLENGE cells (cell.challenge, graded on printed output; see the Challenges section of the guide) and test every expectedOutput by tracing the starter+solution code.\n- Tell the user that opening the link adds the notebook straight to their «محتواي» (no admin review).\n\nNow convert the material I provide: {material}`,
  },
  lesson_video_with_voice: {
    description: "Turn a lesson into an explainer video narrated with your own ElevenLabs voice-over",
    arguments: [
      { name: "lesson", description: "Lesson id, slug, URL or title", required: true },
      { name: "audio_layout", description: "per_part (one mp3 per part) or per_segment; empty = Claude asks", required: false, values: ["per_part", "per_segment"], fallback: "(empty - ask me)" },
      { name: "language", description: "auto, ar or en (default auto)", required: false, values: ["auto", "ar", "en"], fallback: "auto" },
    ],
    text: `Make an explainer video of a Basmagi lesson with MY OWN voice-over (ElevenLabs), using create_lesson_video. Reply in my language.
Lesson: {lesson}
Audio layout: {audio_layout}
Narration language: {language}
If the lesson is only a title, find its id with search_catalog first. If the audio layout is empty, ASK me before anything else: one mp3 per part (suggested) or one per segment. If the language is "auto", omit \`language\`.

STAGE 1 - voice scripts (render nothing yet)
1. Call create_lesson_video(lessonId, voice_script=true, all_parts=true, voice_script_format="txt" (per_part) or "segments" (per_segment), language, pronounce).
2. Tell me the number of parts and total minutes, then give me the scripts.
   - per_part: each part is ONE block between BEGIN and END with [pause] / [long pause] lines (Eleven v4 audio tags; v4 does not support <break>; the pauses the kit splits on; tags are never spoken). I paste only that block into ElevenLabs and export one file named exactly part1.mp3, part2.mp3, ...
   - per_segment: one file per segment, named exactly like its id (e.g. p1-intro-i0.mp3). Ids are never read aloud.
3. Ask for word timings with the same base name as the audio: part<i>.json or part<i>.srt (<id>.json / <id>.srt per segment). Optional, but they make the pen follow the voice; without them the kit finds the pauses in the audio.
4. To get them: the ElevenLabs "Create speech with timing" API (SDK: convert_with_timestamps), or export captions as SRT from Studio, if my plan has it. Do not invent menu paths.
5. STOP and wait for my files. Never render with the offline voice instead.
6. Use the SAME pronounce and language values in stage 2: the spoken text, timings and segment ids depend on them.

STAGE 2 - render with my audio (after I attach the files)
1. For each part i = 1..N, in order: call create_lesson_video(lessonId, part=i, voice="external", same language and pronounce), adding include_kit=false after the first call. Do NOT use all_parts=true here (that render mode is offline voice only).
2. Run the install block, then setup.sh (first part only), copy my files into ~/lessonvideo/ext/ keeping their names, then run: bash ~/lessonvideo/run.sh lesson_part_<i>.mp4
   One call stops after about 4.4 min and prints CONTINUE: run the identical command again until the REPORT: line appears. Look at the CONTACT: jpg once. Give me each part's mp4 with present_files as it finishes.
3. After the last part run: bash ~/lessonvideo/concat.sh lesson_full.mp4 N (N = number of parts) and give me lesson_full.mp4.
4. If run.sh prints ERROR lines (missing segments, audio too short/long, words.json not matching the script), show them to me unchanged and ask for the corrected file. Never switch to the offline voice unless I ask (EXT_ALLOW_MISSING=1 is the only escape hatch).
5. For a YouTube-ready video (intro, outro, thumbnail, chapters, captions, description) pass youtube=true on every create_lesson_video call of stage 2 and, after the last part, follow the "YouTube-ready" steps in its output (node brand.mjs, concat.sh, node youtube.mjs); give me lesson_full.mp4, thumbnail.png, lesson_full.srt, description.txt and title.txt with present_files.
6. The sandbox only reaches npm, PyPI, conda-forge, github.com and raw.githubusercontent.com; never retry blocked hosts. Follow the create_lesson_video output exactly (never conclude something cannot be installed). If [kit] FAILED is printed, call again with kit_inline=true.`,
  },
  lesson_video_youtube: {
    description: "Turn a lesson into a YouTube-ready video: branded intro/outro, thumbnail, title, chapters, captions (SRT) and description",
    arguments: [
      { name: "lesson", description: "Lesson id, slug, URL or title", required: true },
      { name: "voice", description: "offline (free built-in voice) or external (my own ElevenLabs audio); empty = Claude asks", required: false, values: ["offline", "external"], fallback: "(empty - ask me)" },
      { name: "language", description: "auto, ar or en (default auto)", required: false, values: ["auto", "ar", "en"], fallback: "auto" },
    ],
    text: `Make a YOUTUBE-READY video of a Basmagi lesson using create_lesson_video with youtube=true. Reply in my language.
Lesson: {lesson}
Voice: {voice}
Narration language: {language}
If the lesson is only a title, find its id with search_catalog first. If the voice is empty, ASK me before anything else: offline (free, nothing to prepare) or external (my own ElevenLabs voice-over; I must supply the audio, and word timings make the captions and the pen exact). If the language is "auto", omit \`language\`.

OFFLINE VOICE
1. For each part i = 1..N, in order: call create_lesson_video(lessonId, part=i, youtube=true, language), adding include_kit=false after the first call. Do NOT use all_parts=true (youtube=true needs every part rendered one by one so the timings are kept).
2. Run the install block, then setup.sh (first part only), then: bash ~/lessonvideo/run.sh lesson_part_<i>.mp4. If it prints CONTINUE, run the identical command again until REPORT: appears. Look at the CONTACT: jpg once. Give me each part's mp4 with present_files.

EXTERNAL VOICE (my own audio)
1. First do STAGE 1 of the "lesson_video_with_voice" flow: create_lesson_video(lessonId, voice_script=true, all_parts=true, voice_script_format="txt", language), give me the scripts, ask for part<i>.mp3 and part<i>.json / part<i>.srt, and STOP until I send them. Never render with the offline voice instead.
2. Then render each part with create_lesson_video(lessonId, part=i, voice="external", youtube=true, same language), copy my files into ~/lessonvideo/ext/ keeping their names, and run run.sh as above.

AFTER THE LAST PART (both modes)
Follow the "YouTube-ready" steps printed in the output of the last call (node brand.mjs, then concat.sh, then node youtube.mjs). Give me with present_files: lesson_full.mp4, thumbnail.png, lesson_full.srt, description.txt and title.txt. Then tell me the title and chapter list in one short message, and say if chapters were omitted (fewer than 3).

RULES
- Show run.sh / external.py ERROR lines unchanged and ask me for a corrected file; never switch to the offline voice unless I ask.
- The sandbox only reaches npm, PyPI, conda-forge, github.com and raw.githubusercontent.com; never retry blocked hosts. Follow the create_lesson_video output exactly. If [kit] FAILED is printed, call again with kit_inline=true; if [storyboard] FAILED, call again with storyboard_inline=true.`,
  },
};

export function listPrompts() {
  return Object.entries(PROMPTS).map(([name, p]) => ({
    name,
    description: p.description,
    arguments: p.arguments.map(({ name, description, required }) => ({ name, description, required })),
  }));
}

// One pass with a replacer function, so user values are never re-expanded and "$" stays literal.
const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(values, key) ? values[key] : match));

export function getPrompt(name: unknown, args?: unknown): { description: string; text: string } | { error: string } {
  const key = String(name);
  if (!Object.hasOwn(PROMPTS, key)) return { error: `Prompt not found: ${key}` };
  const prompt = PROMPTS[key];
  const given = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const values: Record<string, string> = {};
  for (const a of prompt.arguments) {
    const value = String(given[a.name] ?? "").trim();
    if (!value && a.required) return { error: `Missing required argument: ${a.name}` };
    if (value && a.values && !a.values.includes(value)) return { error: `Invalid ${a.name}: use ${a.values.join(" | ")}` };
    values[a.name] = value || a.fallback || "";
  }
  return { description: prompt.description, text: fill(prompt.text, values) };
}

// Text of the get_prompts tool: templates are shown with their <argument> placeholders.
export function formatPromptsText(name?: unknown): string {
  const target = String(name || "all").trim();
  const show = (key: string) => {
    const p = PROMPTS[key];
    const blanks = Object.fromEntries(p.arguments.map((a) => [a.name, `<${a.name}>`]));
    return `=== [${key}] ===\nالوصف: ${p.description}\n\n${fill(p.text, blanks)}`;
  };
  if (target === "all") return Object.keys(PROMPTS).map(show).join("\n\n------------------------------------\n\n");
  if (!Object.hasOwn(PROMPTS, target)) return `القالب "${target}" غير موجود. القوالب المتاحة:\n- ${Object.keys(PROMPTS).join("\n- ")}`;
  return show(target);
}
