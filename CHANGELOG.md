# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

## AI agent: long tasks, resume, evals

- Older turns of long chats are summarized for the model (the saved chat is unchanged).
- New `digest_source` tool reads long videos/items in isolated helper calls and returns a fact sheet.
- A turn cut off by a refresh offers Resume.
- Local tool statistics in Settings; manual live eval script `npm run eval:ai-agent`.

## AI agent: learner memory

- Local, user-editable memory (`save_memory` / `delete_memory`, Settings → Memory), injected into the session context.
- Missed questions are logged on the device; new `get_quiz_history` tool reports scores, weak quizzes and recent mistakes.

## AI agent: tools and verification

- Rarely used tools (YouTube, Trash, Creator, Skill authoring, Files, and MCP servers in "lazy" mode) are only sent after `activate_tools` or when the chat needs them.
- New `update_plan` checklist with a progress card.
- New lesson/PDF linter; notebooks created from Home are run once and errors are reported to the model.
- Fixed: lint warnings never reached the model; broken DeepSeek tool JSON was silently read as `{}`.

## Notebook UI polish

- The "+ Code / + Text" pill under a cell sat on the cell's bottom edge and hid the last line of code while typing. It now sits in the gap between two cells (the gap on wide screens is 16px instead of 6px), so no code is covered.
- The cell's Run / ⋯ toolbar moved the same way (centred on the gap above the cell), so it no longer covers the end of the first line.
- Phones and tablets (no hover): the pill is back and always visible, the toolbar too; the gap is 44px so the buttons are finger-sized.
- The ⋯ cell menu shows keyboard shortcuts (A, B, M/Y, D D) and has "Insert code/text cell below". The pill's tooltip names the B shortcut.
- Command History entries are keyboard-reachable (Tab, Enter/Space), show a "+" on hover, and put the cursor in the new cell.
- "Time limit" has a visible label and sits next to Run all.
- The cell menu items are 40px tall again (46px on touch screens); the compact toolbar-button rule had shrunk them.
- The cell menu button is an SVG icon (same as the notebook menu). The cell toolbar has no CSS `transform`, because the host page opens the cell menu as `position: fixed` and a transformed parent would misplace it.
- Needs `npm run build:runtimes` (the built files are included in the patch).

## MCP prompts update (3.14.0)

- `convert_folder`: read-only safety rules, file text treated as data (not instructions), Drive PDFs over 80 pages via `download_file_content`, duplicate check with `search_catalog`, 72-hour one-use link reminder, new `mode` (ask/auto) and `types` arguments.
- `matlab_notebook` is replaced by `create_notebook` (works with every runtime in `NOTEBOOK_RUNTIMES`; no separate alias): `runtime` (auto or any supported runtime) and `challenges` arguments, `dry_run` always, own images via `add_workspace_asset`, limits and sample images generated from `LIMITS` / `notebook-samples.ts`; the authoring guide now lists the notebook `language` field.
- `lesson_video_with_voice` / `lesson_video_youtube`: sandbox and public-lesson pre-checks, pronounce glossary step, `storyboard_inline` fallback, client-neutral file delivery, resume at stage 2, `youtube` argument, `writing` / `quality` / `math_lang` / `extras` arguments, offline YouTube path through one `all_parts=true` call with a part-by-part fallback, and a closing `create_youtube_import_link` step.
- New prompts: `create_quiz`, `create_lesson`, `lesson_to_quiz`, `youtube_import`.
- Docs: new "ready-made prompts" section in the MCP guide and a line in `llms.txt`.
- Tests: `tests/mcp-prompts.test.js` checks prompt text against tool schemas, tool names, limits and the sample-image list.

## Lesson video fixes
- "معلومات الدرس" no longer stays on the loading skeleton for a lesson with a video (missing `escapeHtml` import); the admin video dialog loads and saves for such lessons, and a title suggestion can no longer replace an existing video; the "▶ فيديو" card entry is a chip.

## Lesson video polish
- Lesson cards show "▶ فيديو" when a video is linked; the lesson page shows a click-to-play card (skipped when the content already holds that video); the admin dialog suggests the upload whose title matches the lesson; `list-lessons` is routed. Needs the lesson `youtube_url` migration (the catalog falls back without it).

## YouTube channel, lesson videos, answer countdown (MCP 3.13.0)
- **About:** new chapter "قناة اليوتيوب" (08; Telegram is 09, creator 10) with a channel button and the latest lessons that have a video. Channel URL: `public/src/shared/youtube-channel.js`.
- **Admins:** "إضافة فيديو يوتيوب" (lesson card menu and lesson info dialog) -> `action=set-lesson-video`; `lessons.youtube_url`, shown in the lesson info dialog. Run migration `20261215100000_lesson_youtube_url.sql` BEFORE deploying.
- **Lesson videos:** a 3-2-1 ring is drawn in the silence before an answer reveal (no timing change). `video-kit.ts` rebuilt.

## MCP 3.12.0: lesson video fixes and YouTube extras
- **Fix:** a code block with blank lines crashed the renderer (`IndexError` in `compose.py`: an empty line has no box). Units without a box are skipped in `render.mjs` and `compose.py`.
- **Default writing is now `highlight`** (`DEFAULT_WRITING`, kit fallback in `render.mjs`); `writing="pencil"` still works.
- **`description.txt`** is now: lesson title, lesson link, creator profile link, chapter list (`* 0:00 Title`). **`title.txt` is removed** (the lesson title is the video title).
- **Thumbnail** redesigned in `brand.mjs`: dark navy with a gold bulb badge, whole title shrunk to fit (never cut), bracketed part as a sub-title, direction follows the title language, platform name once.
- Regenerate `video-kit.ts` (`node scripts/build-video-kit.mjs`), push the kit to GitHub, and redeploy the `mcp` function so the install block downloads the new files.

## MCP 3.11.1: new `lesson_video_youtube` prompt
- New MCP prompt `lesson_video_youtube` (arguments: `lesson`, `voice` offline|external, `language`) that drives `create_lesson_video` with `youtube=true` for every part and, after the last part, the brand / concat / youtube steps, handing over lesson_full.mp4, thumbnail.png, lesson_full.srt, description.txt and title.txt. Test added in `scripts/video-engine.test.mjs`.

## MCP 3.11.0: YouTube-ready lesson video (intro, outro, thumbnail, chapters, captions) + two pipeline fixes
- **New `create_lesson_video` arguments:** `youtube` (boolean, default false) switches on everything below; `intro` / `outro` (booleans) override one clip each; `outro_seconds` (default 5, min 2); the intro is 2.5 s. Without them nothing changes.
- **Server (`index.ts`, `video-engine.ts`):** the lesson select adds `created_by, question_count`; the creator credit is `"@" + admin_users.handle` (missing `created_by` / `handle` or a query error = no credit, silently). The storyboard gets a `youtube` block `{enabled, intro, outro, introSeconds, outroSeconds, title, courseName, creatorHandle|null, shortUrl (basmagi-quiz.vercel.app/lesson/<slug|id>), questionCount, estimatedMinutes}`. The install text has a "YouTube-ready" section after the last part (`brand.mjs` -> `concat.sh` -> `youtube.mjs` -> give `lesson_full.mp4`, `thumbnail.png`, `lesson_full.srt`, `description.txt`, `title.txt` with present_files); a new lesson's install block deletes the previous lesson's intro / outro / captions / `storyboard_*.json` / `timeline_*.json`.
- **New kit files (`scripts/video-kit`, registered in `build-video-kit.mjs`):** `brand.mjs` renders `intro.mp4`, `outro.mp4` (silent) and `thumbnail.png` (1280x720, ~0.4 MB) with Chromium and the board fonts: white-to-gold diagonal gradient, navy text, bulb-with-"?" icon, right-to-left layout, only a 0.3 s fade / scale-in; the outro keeps its lower 40% empty for end-screen elements. `youtube.mjs` (pure functions + CLI) writes `lesson_full.srt` (cues break at 9 words, 4.5 s or a 0.6 s gap), `description.txt` (title line, one sentence, link, "شرح: @handle", chapters, at most 3 hashtags, no channel links) and `title.txt` (lesson | course — بصمجي, max 70 characters). Global time = intro seconds + earlier part durations + `scene.start + w`. Chapters: one per section (continuation scenes `s3b` merged, also across parts), first at 0:00, under 10 s merged into the previous one (a short first chapter absorbs the next), fewer than 3 = omitted with a WARNING. A part without `timeline_<i>.json` gets a WARNING and no captions / chapters for its range.
- **`concat.sh`:** joins `[intro.mp4] + parts + [outro.mp4]` (still `-c copy`) after an `ffprobe` check that codec, size, fps, pixel format and audio match the parts (clear ERROR otherwise). `run_all.sh` runs `brand.mjs` / `youtube.mjs` itself when the storyboard has the block.
- **Pipeline fix 1 (`run.sh`):** after a part finishes, `storyboard.json` / `timeline.json` are copied to `storyboard_<i>.json` / `timeline_<i>.json` (they were overwritten by the next part).
- **Pipeline fix 2 (`external.py`):** a whole-part `partN.json` / `.srt` is validated before matching: word count within 3% of the script, first word under 1.5 s, last end within 3% of the audio, times increasing, no run of 4+ words in under 0.3 s. A failure prints ONE line with the time (mm:ss) and the fix (regenerate the timings for part<i> or delete part<i>.json/.srt); it never switches to the offline voice.
- Docs: `lib.ts` `video` guide topic and the `lesson_video_with_voice` prompt (pass `youtube=true`); `VIDEO_STORYBOARD_REMOTE=1` is recommended for this mode.
- Tests: `tests/video-youtube.test.js` (23: offsets with intro, SRT grouping, chapter merging, <3 chapters, missing timeline, title / description, brand HTML, storyboard block, external.py validation); `scripts/video-engine.test.mjs` still 72 pass. Checked by rendering a sample: intro / outro / thumbnail match the part specs (h264, 1280x720, 30 fps, yuv420p, aac 44100 Hz mono), joined with `-c copy` (a mismatching clip is refused).
- Deploy: commit `scripts/video-kit` (+ the regenerated `video-kit.ts`) to GitHub first (kit hashes), set `VIDEO_STORYBOARD_REMOTE=1`, `supabase functions deploy mcp`, reconnect the connector.

## MCP 3.10.0: lesson video fixes (real voice untouched, v4 scripts, per-page styles)
- **Your voice is played untouched.** A whole-part external file (`partN.mp3`, no per-segment files) is no longer cut, trimmed and padded: `ExternalProvider.timeline` (kit `external.py`) maps items and words onto the original audio (native sample rate, `master.wav` = the file). Silence is added ONLY before answer reveals (`pauseBefore`), in the middle of the natural pause there (a pause already long enough counts, so the total is `pauseBefore`), never inside a word. No `GAP` / `PAGE_GAP` / `LEAD`. Scenes start inside your pause before their first item (the 0.6 s xfade fits there); `compose.py` fits the page erase + title into the real pause between two pages (sweep 0.35-1.05 s, shortened or overlapping the first words when the pause is tiny); code is written inside the time its item has. Word times from words.json / SRT are trimmed to the voiced frames, so the pen stops with the sound. `EXT_CONTINUOUS=0` restores the old cut-and-gap behaviour; per-segment files keep it. Checked on part 3: output audio equals the input (SNR 41.9 dB after AAC, lag 0) except 3 reveal silences.
- **Eleven v4 scripts.** `voice_script_format="txt"` and the segment script use `[pause]` (`[long pause]` before reveals) instead of `<break time="1.0s" />` (the official ElevenLabs docs: v4/v3 have no SSML break). Every `[tag]` / `<tag>` is stripped from supplied words.json (words and character alignment) and SRT, so word counts and timing matching are unaffected. Tool schema, header, `prompts.ts`, guide text and tests updated.
- **Pen.** The sprite is mirrored for right-to-left writing units (Arabic) and unchanged for left-to-right units (English, math); chalk, marker and pencil; the tip is found per sprite (`tip_of`).
- **Storyboard delivery.** With the server secret `VIDEO_STORYBOARD_REMOTE=1` the storyboard(s) are uploaded to the private bucket `video-storyboards` (created on first use, folders older than 6 h are deleted) and the install block holds one `curl` of a 2 h signed URL + `sha256sum -c` instead of 20-60 KB of JSON for Claude to retype. Needs the sandbox to reach the Supabase host (add it to the allowed domains); `storyboard_inline=true` or any upload error gives the old heredoc. Manual steps: set the secret, allow `<project-ref>.supabase.co`.
- **Bullets not written (found by rendering):** the first word of a list item that is math (`$p$`) is left-to-right, so the "word covers its bullet" rectangle was built on the wrong side and spanned the whole line: the mask uncovered the rest of the line at once. The bullet side now follows the list direction.
- **Writing speed:** one constant `WRITE_FRAC = 0.85` (`sync.mjs`): a word is written in 85% of its spoken time.
- **One style per page, not per scene:** the style changes at every erase and continues across scenes and parts (`pageStyle(ordinal)`; `layout.mjs` assigns it, `pages.json` remembers earlier parts, the server's `part.pageBase` estimate is the fallback). Background, frame, colours, pen and wiping tool follow the new page; the wipe reveals the next style. Layout is measured with the narrowest text box so a page fits in every style.
- Tests: 72 pass (new: v4 script, tag stripping, untouched audio, writing speed, page styles + contrast, mirrored pen, storyboard block). Deploy: push to GitHub first (kit hashes), `supabase functions deploy mcp`, reconnect the connector.

## MCP 3.9.0: cleaner prompt menu + lesson video with your own voice
- Exposed prompts are now only `convert_folder`, `matlab_notebook` and the new `lesson_video_with_voice` (ElevenLabs voice-over, two stages around `create_lesson_video`). Removed `general_purpose_quiz`, `english_specializing`, `math_specializing`, `assistant_system_prompt` and the duplicated `QUIZ_JSON_INSTRUCTIONS` in the MCP server.
- Prompts have real arguments, substituted by `prompts/get`; a missing required or invalid argument returns `-32602`.
- The registry moved to `supabase/functions/mcp/prompts.ts` (pure, tested).
- Deploy: `supabase functions deploy mcp`.

## MCP: create_lesson_video (lesson → explainer video)
- MCP 3.8.1: **the whole lesson in one call.** (0) *New render mode `all_parts=true`* (without `voice_script`): one install block = kit (short download + sha256 when `VIDEO_KIT_BASE` is set) + `storyboard_1..N.json` + `rm -f .part_*.ok lesson_part_*.mp4 lesson_full.mp4 .done`; Claude then runs `bash ~/lessonvideo/run_all.sh N` repeatedly until it prints `ALL DONE` and gives `lesson_full.mp4` to the user. Only for the offline voice (an external voice needs one audio file per part), n ≤ 8 parts and storyboards under ~150 KB in total (`allPartsBlocker`); otherwise the normal one-part output comes back with a `WARNING:` saying why. `formatVideoResult` now shares `kitBlock()` with the new `formatAllPartsResult()`. The `all_parts` schema text describes both uses. Kit changes: (1) `audio.py` uses ONE thread per synthesis process (measured on a 1-core sandbox: Kokoro RTF 0.86 with 1 thread, 1.14 with 2, 1.77 with 4) and, when the sandbox has 2+ cores, pre-synthesizes all missing runs in `TTS_WORKERS` (default min(cores,4)) forked workers (`TTS_WORKERS` / `TTS_THREADS` override). (2) `run.sh` budget 235 → 265 s per call; it prints `${LV_CONTINUE_CMD}` when set. (3) New kit file `run_all.sh N`: renders `storyboard_1..N.json` into `lesson_part_1..N.mp4` one after another under one shared time budget, resumable (`.part_i.ok`), then `concat.sh lesson_full.mp4 N`. (4) `concat.sh [out] [N]` joins only parts 1..N (an older lesson's leftovers are ignored). Tests: 62 pass.
- MCP 3.8.0: **video tool improvements (from a real run of lesson `a0329185…`).** (1) *Short install block:* with the server secret `VIDEO_KIT_BASE` (a `raw.githubusercontent.com` folder holding `scripts/video-kit/`, pinned to a tag or commit) the output no longer contains ~120 KB of heredocs: it downloads the kit with `curl`, strips CR and checks every file against `KIT_HASHES` (sha256 of the LF text, generated into `video-kit.ts` with `KIT_VERSION`); a failed check prints `[kit] FAILED` and the new argument `kit_inline=true` returns the old inline block. Without `VIDEO_KIT_BASE` nothing changes. The build script now writes the bundled kit with LF endings. (2) *Code blocks are narrated:* `codeSpeech` says the code's own comments (`% convert the colour image to grayscale`), otherwise its loops and the functions it calls, instead of "as shown in the code example" (Arabic too; that sentence stays as the fallback). (3) *Pronunciation:* built-in `GLOSSARY` (`rgb2gray` → "R G B to gray", `imhist` → "im hist", `histeq`, `uint8` ...) and the new argument `pronounce` `{word: spoken}` (validated by `cleanPronounce`, 60 entries max, wins over the glossary); spoken weights use the same table so pen timing stays in sync. (4) *Fewer page flips:* `layout.mjs` tries text sizes 1 / 0.9 / 0.82 / 0.75 per scene and keeps the largest that reaches the fewest pages (board font sizes follow `--z`; `layout.json` gets `z`). (5) *Whole lesson:* new kit file `concat.sh` joins `lesson_part_N.mp4` into `lesson_full.mp4` without re-encoding and refuses when a part is missing; part 1 tells how many parts there are, the last part says to run it. (6) `run.sh` copies the mp4 to `/mnt/user-data/outputs` (`LV_OUT=` overrides; prints `OUTPUT:`) and writes a 4x3 contact sheet jpg (`CONTACT:`) so a layout problem is visible without watching the video; `render.mjs` prints `[progress] scene i/n`. (7) The `initialize` instructions say `get_authoring_guide` is not needed for `create_lesson_video`. Tests: 56 pass (`rgb2gray` / `im2double` expectations updated to the glossary). Not done: keeping the TTS models loaded between `CONTINUE` calls (each call is a new process).
- MCP 3.7.1: math identifiers of 4+ letters (`$NewImage$`, `$InputRows$`) are read as words ("new image"), not letter by letter.
- MCP 3.7.0: **voice script cleanup.** Brackets are pauses (an English comma, never `،` in English text, never read aloud as "open paren"); numbers in a row are comma-separated so a matrix row `100 50` is not read "one hundred fifty" and rows are separated by a sentence pause; codes are spelled "A, C, S, three five two"; a heading equal to its section title is no longer repeated; continuation scenes are `s2b`, `s2c` (not `s2-2`); the correct answer is spoken without the "Correct answer:" label (still shown on the board, pen timing adjusted); no stray spaces before punctuation. New `voice_script` options: `all_parts` (every part in one answer) and `voice_script_format="txt"` (only the text, `<break>` lines between segments, for pasting into ElevenLabs).
- MCP 3.6.0: **external (professional) voice-over, opt-in; the free offline voice stays the default.** (1) `create_lesson_video(..., voice_script=true)` returns the VOICE SCRIPT of the part: one numbered segment per board item (`[p1-s2-i3]`), the exact spoken text (math in words, blanks as "blank"), ~seconds, and how to bring the audio back. (2) The user makes the audio anywhere (ElevenLabs, any TTS, a recording): ONE file for the part (`part1.mp3`, segments in order with ~1 s pauses) or ONE per segment (`p1-s2-i3.mp3`), optionally with `words.json` (`[{"w","s","e"}]`, `{"words":[..]}`, `[[s,e]]` or ElevenLabs character alignment) and/or `.srt`, same name as the audio. (3) `create_lesson_video(..., voice="external")` + the files copied into `~/lessonvideo/ext/`; `external.py` (new kit file, imported by `audio.py`) loads and validates everything first and reports ALL problems together (`ERROR:` lines, exit 2): missing segments, files of another part, audio too short/long for its script, words.json in milliseconds or of another text, a whole-part file without enough pauses. No silent fallback to the offline voice (`EXT_ALLOW_MISSING=1` allows it per missing segment). (4) Timing: words.json is exact; SRT is spread over the words of each cue and every cut between segments is snapped to the real pause; audio-only matches pauses with the script (letter fractions, DP). Synthetic test (Kokoro word-by-word, exact truth): segment boundaries within 10 ms for all three. `run.sh` cache now also depends on the files in `ext/`. Part N accepts only `pN-*` / `partN` files. Not included: forced alignment (a model would be a heavy, fragile install; the pause matching is the fallback). Tests: 64 pass.
- MCP 3.5.3: **smoother video, pen in sync with the voice, better eraser, `writing` option.** (1) Chromium captures the board layers once per scene (background, one transparent PNG per page item, pen, tool) and `compose.py` (numpy → ffmpeg pipe) draws every frame at **30 fps** (was a full-page JPEG every 2nd frame = 15 fps): soft write-on edge, eased pen with a slight wobble, tool tilt/shadow, dust. (2) Sync: the engine emits `sw` (spoken letters per displayed word/cell), `audio.py` measures the voiced span and pauses of every run, `sync.mjs` maps letters to time, so formulas, blanks, numbers and acronyms get the time of what is SAID (measured against an independent ASR ruler: word-timing spread 356→162 ms and 232→125 ms); code is written at a fixed 32 chars/s. (3) Eraser: starts at the reading side, covers the whole frame (two passes for chalk/blackboard), the tool starts and ends fully outside the frame and the board is clean 0.5 s before the next page; the title is written again after the wipe; page gap 1.4 → 1.7 s. (4) New argument `writing`: `pencil` (a pen writes each word) or `highlight` (text visible and dimmed, a marker band follows the voice); default `DEFAULT_WRITING` in `video-engine.ts`; `WRITING=` env overrides at render time. Same speed as before (272 s lesson ~78 s). Tests: 61 pass. New fixture `scripts/video-fixtures/en-mixed-lesson.json`. `audio.py` can read external word timings (`audio.timings`) but this is not yet exposed in the tool.
- MCP 3.5.2: **questions in lesson videos** (all kinds, `questionItems` in `video-engine.ts`): fill-in-the-blank shows `______` (numbered when there are several) and says "blank" / "blank two" instead of printing `{{256}}` and reading the answer in the prompt, then pauses 4 s and reveals "Correct answer(s)"; single-answer MCQ (2 or more options, true/false) reveals "Correct answer: B) text" (the option letter shown on the board); multiple-answer MCQ says "Choose all the correct answers" and lists every correct option; essay pauses 6 s and shows the model answer (markdown, lists, code, math); explanations are labelled; the legacy `correct` / `answer` fields work. Board fixes found while rendering: `>` inside math was stripped ("C>1" showed "C1") and a word glued to inline math ("($M\times N$)") showed raw `$`. Fixture: `scripts/video-fixtures/questions-lesson.json`.
- MCP 3.5.1: **English lessons** (found by rendering lesson `a0329185…`, "Lec 8"): (1) the board now lays out left-to-right when `lesson.lang` is `en` (`sceneHTML(..., lang)`: left-aligned titles, bullets on the left, every English word is its own wrappable chunk instead of one unbreakable run, write-on / eraser / pen / notebook margin and spiral mirrored; Arabic and mixed lessons are unchanged). (2) Narration: `ACS352` → "A C S three five two" (letters + 3 or more digits are read digit by digit), `rgb2gray` → "r g b two gray". (3) Length estimate 0.46 s per word and 700 words per part for English (0.6 s and 550 for Arabic/mixed). Tests added in `scripts/video-engine.test.mjs`.
- MCP 3.5.0: **resumable render** — `run.sh` works ~4 min per call, then prints `CONTINUE` (exit 3); run the same command again until `REPORT` (audio, 20 s video segments and scene clips are cached; the final join only starts when it fits). **AI-voice remote mode** — `voice="provider[:voice]"` + server secret `VIDEO_AUDIO_BASE` (raw.githubusercontent.com folder) / `VIDEO_AUDIO_EXT`: the storyboard carries an `audio` manifest, the kit downloads `<sha256(provider|voice|lang|text)>.<ext>`, missing files fall back to the offline voice with a warning; `scripts/video-audio-needs.mjs` lists the files a TTS generator must produce. Narration: `A / B` between plain words is spoken "or" (still "divided by" in formulas), stray punctuation runs are collapsed. Parts are ~550 words (~5.5 min); the length estimate is 0.6 s per word. Opt-in `AR_TASH` modes in `audio.py` (loanword glossary / pausal endings) were measured and are off by default.
- New tool `create_lesson_video(lessonId, part, lessonType, language, mathLang, includeHidden, quality, backend, voice, include_kit)` (MCP 3.4.0). Public, non-protected lessons only. It returns a storyboard plus a render kit that Claude runs in its sandbox: Chromium + KaTeX board renderer (chalk / whiteboard / notebook / blueprint / blackboard styles that change per scene, write-on animation, page erase, xfade transitions) and an offline voice-over (English male Kokoro, Arabic Piper kareem + diacritics; math spoken in English by default; each Arabic/English run is spoken by its own voice).
- Engine: `supabase/functions/mcp/video-engine.ts` (pure TS, KaTeX parser injected); kit sources in `scripts/video-kit/`, generated into `video-kit.ts` with `node scripts/build-video-kit.mjs`. Tests: `node --experimental-strip-types --test scripts/video-engine.test.mjs`.
- `get_authoring_guide(topic="video")`. Plan: `docs/plans/lesson-video-export-plan.md` (updated 2026-12-09). `backend:"manim"` renders with Manim (also the automatic fallback when Chromium cannot start); optional `bgImages` per style (public raw.githubusercontent.com images). The AI voice provider (step 6) is not built yet; `voice` other than `offline` falls back to offline with a warning.
- Deploy: `supabase functions deploy mcp`.

## Notebook page and camera fixes
- `Clear code cells` now really empties the editors (the old text used to come back on render); same fix for challenge reset and `Reset to published version`.
- `Reset to published version` is disabled (with a tooltip) while the notebook already is the published version.
- Notebook size limit is measured the same way when saving and opening, so a notebook near 300KB can no longer save and then fail to open.
- Camera: closing the preview window stops the running cell; the camera is released when a run ends with no preview open (`videoinput` / `webcam` objects reopen it on their next `getsnapshot` / `snapshot` / `preview`); a camera request cancelled while the browser was asking no longer leaves the stream running; one retry and a clearer message when the camera is busy.
- `imaqhwinfo` lists the browser's real cameras and no longer says real webcams are unavailable.

## Result-page videos
- The result page shows one themed video card chosen by the final score (`actualPercentage`): قرآن, دعوية إسلامية, ميمز تشجيع إيجابية, ميمز تشجيع سلبية. Default ranges: positive memes 70-100, قرآن 70-89, دعوية 50-69, negative memes 0-49; each video has its own range, editable in `/control`.
- Tap-to-play: only the poster loads until the student taps; nothing autoplays. The pick is stable per attempt (a refresh shows the same video). Any failure, embed mode, or an opt-out renders nothing. Logic in `shared/result-video-pick.js` (unit-tested); card in `features/result/result-video.js` + `result-video.css`.
- Settings: a card with a master switch and one switch per theme (all on by default, stored in this browser: `result_video_prefs`).
- `/control` (developers only): new panel to upload, edit range/theme/credit, switch on/off and delete videos, with a coverage chip per score band. Videos are compressed in the browser before upload (`control/result-video-compress.js`, mediabunny from a pinned CDN URL, loaded only on `/control`): MP4 / H.264 / AAC mono, up to 480p, 24 fps, 30 s, target 3 MB, hard limit 6 MB (retries shrink resolution and frame rate when an encoder overshoots). Needs a browser with an H.264 encoder (Chrome, Edge, Safari).
- API: five `result-video-*` actions inside `api/admin.js` (`api/_resultVideos.js`; no new serverless function). Developer-only, reserved through `storage_reserve`, audited (`result_video_add|update|delete`).
- Migration `20261206120000_result_videos.sql`: table `result_videos` (public read of enabled rows, writes via service role only), public bucket `result-videos` (6 MB limit, mp4/webm/webp/jpeg), and `storage_orphans()` no longer treats referenced result videos as unused. `result-videos` was added to the storage guard buckets. Apply the migration before deploying.

## Glass folder cards
- Folder cards (platform folders and «محتواي») are now glass folders: back panel tinted by what the folder mostly holds, up to 3 files peeking from the pocket (exam, lesson, notebook, YouTube, subfolder), compact count chips, frosted front panel. Hover leans the front panel; keyboard focus and press (touch) open it and fan the files. Nothing needs hover to be read.
- An empty folder shows an empty (dashed) pocket and «لا يوجد محتوى بعد». The aria-label now includes the contents summary.
- Pure logic in `folder-card-model.js` (unit-tested); DOM in `folder-card-parts.js`; styles in `folder-card.css` with new `--fc-*` tokens per theme in `themes.css`. Layout is logical (RTL mirrors the shapes and the label placement); High Performance Mode drops the blur.
- `cards-v2.css` no longer uses `prefers-reduced-motion` (removed from the legacy list in `tests/motion-switch.test.js`).
- `createCategoryCard` takes a 7th `contents` argument; `getCategoryContentsStats` is exported.

## MLWeb: frequency domain, simulated camera, single-source docs
- Complex numbers (`1i`, `1j`, `+ - .* ./ *`, `exp`, `abs`, `angle`, `real`, `imag`, `conj`, `sum`, `mean`, indexing, `disp`) and `fft`, `ifft`, `fft2`, `ifft2` (padding, `dim`, `'symmetric'`), `fftshift`, `ifftshift`. Other functions given a complex value report `complex values are not supported`.
- Simulated camera for Lecture 9: `imaqhwinfo`, `videoinput`, `preview`, `closepreview`, `getsnapshot`, `start`, `stop`, `isrunning`, `delete`, `webcam`, `snapshot`. Deterministic demo scene (static for the first 2 s, then a rectangle crosses the frame every 12 s); real webcams are not available.
- `help`, `doc` and `lookfor` now read one documentation table (`interp/src/docs.ts`) shared with autocomplete; new help groups and snippets (pixel loop, histogram plot, motion detection, spectrum).
- `pause` now uses the interpreter clock.

## Contextual deep links on errors
- Error toasts link to the guide section that explains them; nothing extra is shown otherwise (`shared/guide-links.js`).
  - expired draft link (404) -> `/how-to-connect-mcp#s8` (FAQ);
  - failed MCP import / draft (server error, wrong kind, storage full) -> `/how-to-connect-mcp#faq-item-missing`, the new id on the "opened the link, can't find the item" FAQ entry; `doc-steps.js` opens a `<details>` targeted by the URL hash;
  - failed or partly failed upload in the admin wizard -> `/how-to-upload-content#s4` (verifying the upload). Session-expiry failures and network errors carry no link.
- Toasts with a guide link stay 25 s (`GUIDE_TOAST_SECONDS`) instead of the 5-10 s defaults, so they can be read in full.
- `tests/guide-links.test.js` checks that every link target exists in the generated guide pages.

## Docs discoverability
- Sidebar item «الأدلة والمساعدة» on every page that has the sidebar; docs links in the sign-in dialog, the admin upload wizard, the lesson editor help menu and the notebook creator.
- «محتواي»: the MCP URL with a copy button and a guide link now appears only inside the empty state (no content at all), via `connect-card.js`.
- One-time admin welcome toast after the first successful sign-in (`admin-welcome-toast.js`); `llms.txt` lists the guides and the MCP URL; MCP page video chapters restored for the new video.
- `showNotification` takes an optional 5th argument `{ action: { label, href } }`; the MCP import toast uses it once per browser.

## MCP docs: new video
- `how-to-connect-mcp`: embedded the new MCP video (`ysckQBfLFFw`), removed the "recorded before the update" note and the old chapter chips (timestamps belonged to the deleted video), bumped `updated`. Plan `docs/plans/documentation-pages.md` updated: new screenshots dropped, draft links save directly to «محتواي».

## Agent settings and attachment preview inside the window; summarize_youtube transcript fix
- Settings are a view INSIDE the agent window (back button, Esc, focus returns to the gear), redesigned in grouped sections: provider + own API key, system prompt, phone/Telegram access. Model and reasoning effort are no longer settings (they live in the chat's model bar; the storage keys are unchanged). The attachment preview opens inside the window too, with image, platform-item (quiz, lesson, notebook, YouTube, course, folder) and file layouts and an "open" action. Both use the new `openWindowLayer()` (`ai-agent-window.js`); the chat panel underneath is untouched, so a running reply keeps running.
- Fix: `summarize_youtube` always answered «الوصف فقط». The transcript is now read through the InnerTube player as the ANDROID, then IOS client (caption URLs without a web `pot` token), then the watch page; each caption URL is tried as json3, XML, srv3 and vtt. Failures are logged as one JSON line per call (`supabase functions logs youtube`) and `GET /api/youtube?action=transcript&id=VIDEO&debug=1` returns the per-step `debug` object (statuses, counts, byte lengths only).
- Deploy: `npm run build:edge`, then `supabase functions deploy youtube` (the Vercel app too, for the front-end). Check: `curl -s "https://<project-ref>.supabase.co/functions/v1/youtube?action=transcript&id=<VIDEO_ID_WITH_CAPTIONS>&debug=1"` (add the `apikey` header if the function enforces JWT). If `debug.steps` shows the `player` steps as `LOGIN_REQUIRED` or 403/429 from every source, YouTube is blocking the datacenter IP; the next step is an external transcript provider behind an env secret (not built).

## YouTube videos and playlists
- «فيديو يوتيوب» and «قائمة تشغيل» items in «محتواي»: search or paste a link, import preview, full-width 16:9 cards (duration / video-count badge, hover glyph, stacked bars for playlists), resizable player and playlist windows (snap, minimize, maximize, split with a description pane), per-device split width, local history.
- MCP: import links for videos and playlists, plus search over published items.
- Admin: YouTube videos and playlists are published through the normal upload wizard («رفع المجلد إلى المنصة» / «رفع إلى المنصة»), alone or inside a folder or course; the separate YouTube publish modal is gone. The wizard now uses icons instead of emoji. Deleting a course or folder also deletes its published YouTube items (not restorable from the trash).
- Course and folder OG thumbnails now include the الفيديوهات and قوائم التشغيل counts.
- Local dev: `npm run dev:vercel` loads `.env.local` itself (`dev:vercel:raw` is the old command). Missing Supabase variables now answer 503 naming the variable instead of crashing.
- Fix: the three YouTube admin actions are routed in `api/admin.js` (they fell through to the profile sync and answered "Nothing to sync").
- Deploy: apply `20261120120000_youtube_public_and_import_kinds.sql` and `20261120130000_youtube_public_placement.sql` (`supabase db push`), run `deno check` and deploy the `mcp` function (`supabase functions deploy mcp`), then deploy the Vercel app. Then check: create an MCP video import link, open it signed out; publish a video and a playlist as admin, list them, unpublish one.
- Published YouTube items now appear on course and folder pages (catalog reads `youtube_public`; folder cards count them). Deploy also `20261121100000_youtube_public_grants.sql`.
- The publish flow remembers the last destination (`bq-youtube-publish-last`) and opens on the review step.
- Not built: a per-video OG thumbnail / deep link.

## محتواي naming cleanup
- Renamed the `user-quizzes-*` / `user-quiz-*` modules, CSS classes and identifiers to `user-content-*` (and `copy-to-my-quizzes` to `copy-to-my-content`); «امتحاناتك» became «محتواي» in the UI. Storage keys and legacy routes are unchanged (see NOTES.md).
- Local محتواي items no longer show or expose a link; only published items do.

## Protected quizzes: questions locked server-side + rate-limited password checks
- Security: the questions of a password-protected quiz are no longer downloadable. Browsers can't read `quizzes.data` anymore; `quiz_public` returns only `meta` + `stats` for a protected quiz, and the questions come from the new `unlock_quiz(quiz_id, password)` RPC after the server verifies the password (same model as lessons). This closes the API read, copy-to-my-quizzes, "ask the assistant" and embedded-lesson-quiz bypasses.
- Security: password guessing is rate limited inside the database (`verify_quiz_password` / `unlock_quiz`): 8 wrong guesses per client per quiz per 10 minutes, and 150 per quiz overall per 10 minutes. The UI shows how long to wait.
- Protected quizzes now ask for the password wherever their questions are needed (quiz page, download, copy). The assistant attach, the Telegram bot and lesson embeds never read protected questions. The admin editor loads a quiz through the new `get-quiz` admin action.
- `api/render-quiz.js` and the OG image routes read `quiz_public` instead of `quizzes`.
- Deploy: apply `20261118120000_quiz_questions_private.sql` together with this release (the previous front-end still selects `quizzes.data`).

## AI agent deep link
- New shareable route `/ai-agent` (alias `/my-content/ai-agent`): opens «محتواي» with الباشــمبصمج already open and maximized. Maximizing the agent on «محتواي» now changes the address bar to `/ai-agent`; restoring, minimizing or closing puts the previous URL back.
- `api/render-ai-agent.js` serves these routes with the agent's own title, description and thumbnail (`ai-agent-thumbnail.png?v=3`) so shared links get a proper preview.

## C++ notebooks round 2
- Local compiler: gzip copies (about 19 MB instead of 60 MB) in `public/assets/wasm-clang/`, unpacked in the browser; the download no longer blocks the page (close the dialog, keep editing; the toolbar button shows progress) and the button shows a "warming up" state until the first run is instant.
- Pasting a whole program into an empty cell offers to split it into cells (header, prototypes, each function, main).
- "Run" on one cell now explains that a function defined in a later cell needs "Run all".
- Fixed page scroll jumping when running or adding cells (scroll position is kept by cell, never animated).
- Notebook download: C++ notebooks offer `.cpp` (not `.m`); new `.json` export with title, description, source, language, runtime and all cells. `.cpp` files with `//%%` separators import back as separate cells.
- Fixed `main` after a leading comment trapping at the end instead of returning 0.
- Image Tool (`imtool`): the window now opens sized to the image (100%; tiny images at the largest whole zoom up to 320 px so pixel values are readable; huge images shrunk to the screen) instead of a fixed 680x520, and is titled like MATLAB, `Image Tool 1 - I` (variable or file name; nothing for expressions). Saved/exported file names use that name too.
- Image Tool on phones: tapping or dragging a pixel keeps its info in the status bar after the finger lifts, with a yellow marker that follows pan and zoom.
- Image Tool: the per-figure remembered window size was removed (it fought with fit-to-image sizing). Needs `npm run build:runtimes` for the title to include the variable name.
- Image Tool toolbar: Zoom, Fit, 100%, Values and Info stay as flat buttons; View overlays, Export and Help moved into one `...` More menu. The menu floats above the page, so it is never clipped by a small window.
- Image Tool: click (or tap) a pixel to pin it. Its value stays in the status bar ("Pinned: ...") with a marker that follows pan and zoom; click it again to unpin.
- Image Tool: windows now snap to the edges of neighbouring windows (moving and resizing), not only the screen edges, so before/after images tile cleanly.
- Image Tool: minimized tabs show a thumbnail, the window number and the image name.

## [8.3.5] - 2026-11-07
### Changed
- Updated issues.md & notebook-editor.js.
- Updated issues.md, package.json, & notebook.html.

### Added
- Added a C++17 notebook runtime backed by the cpp-run Edge Function, with per-cell stdin and C++ notebook import/export.
- Notebook OG thumbnail (`/api/og?notebook=`) and server-rendered `/notebook/:id` meta tags.
- `tests/og-render.test.js`, `npm run og:test`, `npm run og:snapshot`.
### Changed
- Course/folder OG image: counts in the table, course info + Featured badge under it; SVG icons instead of emoji.
- `api/og.js` split into `api/_og/*` modules; shared card blocks; self-hosted Tajawal (`public/assets/fonts`).
- OG versions centralised in `api/_og/version.js` with content stamps; course page cache shortened.
### Fixed
- `seo.js` built quiz OG URLs as `?type=quiz&id=` (unsupported); now `?quizId=`.
- OG render failures redirect to a static thumbnail instead of a 500.

---

## [8.3.4] - 2026-09-16
### Changed
- Updated ackage.json
- Updated issues.md, naming-rule-audit-handoff-prompt.md, side-menu.css, category-view.js, copy-to-my-quizzes.js, exam-dropdown-menu.js, index.css, root-view.js, user-quizzes-folders.js, quiz.css, themes.css, & commit.js. Deleted amtihanatak-naming-rule-audit.md & content-rules.md. Added git-changes.js & release.js.
- Updated PROJECT_STRUCTURE.md, issues.md, & ai-agent-on-quiz-page-prompt.md.
- Updated CHANGELOG.md, _itemActions.js, admin.js, issues.md, package-lock.json, package.json, privacy-policy.html, service-worker.js, create-quiz.js, quiz-file-import.js, user-quizzes-view.js, console-core.js, & terms-of-service.html. Deleted amtihanatak-naming-rule-audit.md. Added amtihanatak-naming-rule-audit.md, content-rules.md, & naming-rule-audit-handoff-prompt.md.
- Added amtihanatak-naming-rule-audit.md.
- Updated quiz.css.
- Updated issues.md, create-quiz.html, index.html, profile.html, quiz.html, reports.html, result.html, settings.html, side-menu.css, documents-shell.js, & quiz.css.
- Updated og.js.
- Updated create-quiz.html, index.html, profile.html, quiz.html, reports.html, result.html, settings.html, ai-agent.css, side-menu.css, documents-shell.js, quiz.css, & themes.css.
- Updated issues.md, create-quiz.html, index.html, profile.html, quiz.html, reports.html, result.html, settings.html, side-menu.css, control.css, create-quiz.css, about.css, documents-shell.js, index.css, profile.css, quiz.css, settings.css, & themes.css.
- Updated issues.md, settings.html, index.css, root-view.js, settings.css, & settings.js.
- Updated PROJECT_STRUCTURE.md, issues.md, create-quiz.html, index.html, profile.html, reports.html, result.html, settings.html, side-menu.css, documents-shell.js, & navRoleBadge.js.
- Updated issues.md.
- Updated create-quiz.html, index.html, profile.html, reports.html, result.html, settings.html, ai-agent.css, side-menu.css, exam-dropdown-menu.css, index.css, profile.css, & navRoleBadge.js.
- Updated issues.md. Deleted image-1.png, image-2.png, image-5.png, image.png, & unsolved-localhost-sign-in-issue--maybe-related-to-AOth-console-config-or-DB-config.md.
- Updated PROJECT_STRUCTURE.md, ai-agent.css, side-menu.css, control.css, create-quiz.css, about.css, index.css, profile.css, quiz.css, & result.css.
- Updated PROJECT_STRUCTURE.md, create-quiz.html, index.html, profile.html, result.html, settings.html, side-menu.css, side-menu.js, profile.css, profile.js, quiz.css, quiz.js, & avatarEngine.js. Added menu-icon-draw.js & navRoleBadge.js.
- Updated issues.md & profile.css.
- Updated PROJECT_STRUCTURE.md, render-profile.js, issues.md, profile.html, profile.css, profile.js, & profileWidgets.js.
- Updated PROJECT_STRUCTURE.md, issues.md, profile.css, & profile.js. Added image-2.png.
- Updated PROJECT_STRUCTURE.md, issues.md, side-menu.css, profile.css, profile.js, & profileWidgets.js.
- Updated PROJECT_STRUCTURE.md, admin.js, issues.md, profile.html, leaderboardIdentity.js, profile.css, profile.js, & profileWidgets.js.
- Updated issues.md, package-lock.json, package.json, control.html, create-quiz.html, index.html, offline.html, onboarding.html, privacy-policy.html, profile.html, reports.html, result.html, service-worker.js, settings.html, sign-in.js, side-menu.css, side-menu.js, create-quiz.css, documents-shell.js, index-entrypoint.js, index.css, sign-in.js, profile.css, profile.js, console-core.js, & terms-of-service.html.
- Fixed Broken admins profiles
- Updated PROJECT_STRUCTURE.md.
- Updated issues.md. Deleted SEO-GEO-plan.md. Added NOTES.md.
- Updated _catalog.js, seo.js, & SEO-GEO-plan.md.
- Updated _catalog.js, seo.js, SEO-GEO-plan.md, llms.txt, & seo-check.mjs.
- Updated issues.md, package.json, & result.html. Added seo-check.mjs.
- Updated _courseFolders.js, admin.js, college-quiz.js, render-course.js, render-profile.js, render-quiz.js, seo.js, upload-folder.js, upload-quiz.js, issues.md, sitemap.xml, & vercel.json. Deleted Claude-SEO-GEO plan implementation adjustments-20260914-1621.md. Added llms.txt & sitemap-static.xml.
- Updated PROJECT_STRUCTURE.md. Deleted reports.js.
- Updated offline.html.
- Fixed old-style links. Added seo.js and other /api routs. Still didn't delete old /api routes that got merged.
- Updated issues.md. Added Claude-SEO-GEO plan implementation adjustments-20260914-1621.md.
- Added SEO-GEO-plan.md.
- Updated issues.md. Deleted basmagi_quiz_backup_pre_media_migration.json.
- Updated issues.md & landing-screen.js.
- Updated issues.md & commit.js.
- Updated commit.js.
- Updated create-quiz.js, exam-card.js, user-quiz-card.js, user-quizzes-folders.js, & vercel.json.
- Updated PROJECT_STRUCTURE.md & issues.md.
- Updated render-profile.js, issues.md, package-lock.json, package.json, manifest.json, quiz.html, sitemap.xml, download-password.js, quiz.css, quiz.js, & vercel.json. Added commit.js.
- Updated issues.md
- Updated quiz.js
- Removed legacy image, video, audio object logic
- Updated create-quiz
- Updated create-quizjs and others
- Updated docs
- Updated ai-prompts.js
- Updated markdown-media-migration-plan.md
- Updated create-quiz.js
- Deleted file
- Fixed Create-Quiz Page
- Partial Markdown Engine Enhancements #3
- Documented create-quiz page failure, not yet resolved
- Partial Markdown Engine Enhancements #2
- Partial Markdown Engine Enhancements
- Fixed search
- .
- Partially fixed search for the الله اعلم times
- updated search.css
- Partially fixed search
- Updated search.css
- Fixed search partially
- Updated side-menu
- Updated docs/issues.md
- Updated AI Agent favicon. Now size matched when side-bar expands/minimizes
- updated home page search
- Updated search

## [8.3.3] - 2026-9-16

### Fixed امتحاناتك naming-rule gaps
Audited every path that can create/rename/move/copy a quiz, folder, or course against the existing rule ("no 2 elements of the same type and the same name at the same level") — see [docs/amtihanatak-naming-rule-audit.md](docs/amtihanatak-naming-rule-audit.md) for the full trace. Found 7 paths that skipped the guard other paths already used, plus one closely-related twin gap found while fixing them:

**Local "امتحاناتك" (`user_quizzes`)** — all now route through the existing `hasSameLevelCollision()`:
- JSON file import (`quiz-file-import.js`) no longer silently creates duplicate root-level quizzes; colliding files are skipped with a warning listing which ones.
- The quiz editor's "save new quiz" and "update existing quiz" paths (`create-quiz.js`) now reject a same-level title collision instead of saving over it.
- The quiz editor's own rename button (`window.renameEntryItem`, a second implementation separate from the home page's `renameItem()`) now checks the same rule.
- The AI Helper's `edit_quiz` tool call now checks the rule when the model actually changes a quiz's title, matching what the human rename path already enforced.

**Shared/Supabase-backed quizzes** — folders and courses already had DB uniqueness constraints backing this rule; quizzes didn't, so a new `hasQuizNameCollision()` helper (`api/_itemActions.js`) does the equivalent app-level check, scoped to `course_id`/`folder_id`:
- Renaming a shared quiz (`action=rename-item`) now rejects a same-level duplicate title.
- Editing a shared quiz's title (`action=update-quiz`) now rejects a same-level duplicate title.
- Moving a shared quiz into a folder/course that already holds a same-titled quiz (`action=move-item`) is now blocked, matching the behavior folders already had via their DB constraint.

## [8.3.1] - 2026-9-9

### Updated og.js

## [8.2.8] - 2026-9-9

### Updated og.js

## [8.2.7] - 2026-9-9

### Updated og.js

## [8.2.6] - 2026-9-9

### Updated og.js

## [8.2.5] - 2026-9-9

### Updated og.js

## [8.2.4] - 2026-9-9

### Updated og.js

## [8.2.3] - 2026-9-9

### Fixed Og Images for folders and courses

## [8.2.2] - 2026-9-8

### Fixed Production Home-Page Freeze (Endless Skeleton)
- **Root cause**: the Supabase project API was unreachable (Cloudflare `522: Connection timed out`; Supabase status reported "Partially Degraded Service"). The home page fired its manifest queries with no timeout, so when Supabase hung instead of erroring, `getManifest()` never settled and the skeleton spinner spun forever.
- `quizManifest.js`: wrapped the three Supabase manifest queries (`quizzes`/`courses`/`folders`) in a 15-second timeout — a hung request now fails fast instead of wedging the page.
- `navigation.js`: a manifest load failure now sets the category tree to `null` (reserved `{}` for a genuinely empty catalog) and adds `retryLoadManifest()` so the page can retry without a full reload.
- `root-view.js`: `renderRootCategories()` detects the `null` tree and shows a clear "تعذّر تحميل المحتوى" error state with **إعادة المحاولة** + **تحديث الصفحة** buttons instead of the misleading "لا توجد مواد متاحة حالياً" empty state or the perpetual skeleton.
- **Last-good snapshot fallback**: `quizManifest.js` now persists the last successful catalog load (slimmed metadata only — never full quiz bodies, and capped well under localStorage's quota) and serves it when Supabase is unreachable, so returning users still see their courses during an outage instead of an error. A snapshot-aware fast timeout (~5 s) means the fallback kicks in quickly, and a healthy load always refreshes the snapshot. When serving from cache, the home page shows a "وضع عدم الاتصال" toast.
- `index-entrypoint.js`: expected auth-refresh rejections during a Supabase outage ("Failed to fetch" from supabase-js's auto-refresh of a stored session) are now logged as a single concise warning instead of a full stack trace.

## [8.2.1] - 2026-9-7

### Updated OG Images
- Folders and Courses get custom URLs now.

### Changed URLs
- `/quiz/` for quizzes and `/course/` for courses

### Updated the امتحاناتك section
- Copying rules and more 

## [2.1.0] - 2026-02-11

### 🌍 Localization
- **Major change**: Transitioned the entire platform interface to Arabic Language.
- Full RTL (Right-to-Left) support across all pages (Dashboard, Quiz Player, Summary).
- Localized PWA manifest and shortcuts for an Arabic-first native experience.
- Improved accessibility with Arabic-optimized typography.

### 📁 Custom Quiz Management
- Added "امتحاناتك" (Your Quizzes) dedicated card/folder on the main dashboard.
- Implemented quiz backup/download functionality for user-created content.

### 📤 Advanced Exports
- Added support for Microsoft PowerPoint (PPTX) exports with simulated transitions.
- Added support for Microsoft Word (DOCX) exports with professional formatting.
- Fixed image embedding issues in PDF, Markdown, and HTML exports.

### 🛠️ Creator Tools
- Overhauled `create-quiz` page with improved state persistence.
- Refined quiz creation workflow and error handling.

### 🎨 UI/UX Improvements
- Redesigned side menu for better mobile responsiveness and aesthetic.
- Implemented high-octane notification system in the quiz player.
- Updated FTUE (First-Time User Experience) wizard for localized onboarding.

### 🔧 Bug Fixes & Stability
- Resolved memory leaks in quiz timers.
- Fixed synchronization issues for bookmarks and streaks across sessions.
- Optimized service worker caching for Arabic assets.

---

## [2.0.0] - 2025-01-23

### 🎮 Gamification System

#### Added
- Complete point-based progression system with dynamic leveling algorithm
- 40+ achievement badges with diverse unlock criteria (completion, performance, speed, streaks)
- Daily streak tracking with consecutive day monitoring
- Leaderboard system for competitive learning
- Performance-based point multipliers (perfect score +30%, speed bonus +50pts, timed mode +20%)
- Level system with 30+ tiers from Beginner to Grandmaster
- `gameEngine.js` module managing all gamification logic
- Streak bonuses (+15% for 3+ day streaks)
- Consecutive perfect score tracking
- Badge categories: Starter, Completion, Performance, Speed, Streak, Points, Bookmarks, Categories, and Special Achievements

### 📊 Dashboard & Analytics

#### Added
- Comprehensive dashboard page with tabbed navigation
- Quiz history display with chronological order and detailed statistics
- Bookmarked questions section with quick access across all exams
- Badge collection showcase with visual icons and descriptions
- Performance analytics per category (attempts, best scores)
- Level progress visualization with XP bar
- Total points and current rank display
- Recent activity timeline
- Locked vs unlocked badge indicators

### 📥 Export & Sharing Capabilities

#### Added
- PDF export functionality with professional formatting
- Markdown (.md) export for documentation and note-taking
- Static HTML page export with syntax highlighting
- Interactive quiz export (.html) - fully functional standalone quizzes
- Export from main page (clean quiz without answers)
- Export from summary page (includes user answers and results)
- Download options menu with file format selection
- Auto-generated filenames based on quiz title
- Print-optimized layouts for PDF exports

### 🎨 Visual & UX Enhancements

#### Added
- 3 premium theme options: Light, Dark, and Dark Slate
- Theme selector in settings with instant preview
- Theme persistence across sessions via localStorage
- Animated gradient backgrounds (subtle, non-distracting)
- CSS animations for smooth transitions
- In-app notification system on summary page
- Achievement unlock animations
- Level-up celebration effects
- Improved card-based layout design
- Enhanced color schemes for better readability
- Micro-interactions on buttons and interactive elements
- Loading states and skeleton screens
- Toast notifications for user actions

#### Improved
- Mobile responsiveness across all pages
- Touch-friendly interface elements
- Accessibility with proper ARIA labels
- Contrast ratios for WCAG compliance
- Font sizing and readability

### 📱 Progressive Web App (PWA)

#### Added
- Full PWA support with service worker implementation
- App manifest with multiple icon sizes
- "Install App" button on main page header
- Offline functionality for cached quizzes
- Add to home screen capability
- Splash screen configuration
- App-like navigation without browser UI
- Fast, reliable performance with caching strategies
- Background sync for future features

### 🎓 Multi-Faculty Support System

#### Added
- User profile setup wizard (first-time users)
- Faculty selection with predefined options
- Academic year configuration (1st, 2nd, 3rd, 4th year)
- Term/semester selection (Term 1, Term 2)
- Student name personalization
- Dynamic course loading based on profile
- Custom course management (add/remove courses)
- Cross-faculty content support
- Profile editing capability
- Profile persistence in localStorage
- Automatic quiz filtering based on profile

### 📁 Architecture & Performance

#### Added
- Nested subdirectory support up to 5 levels deep
- Exam module caching system with LRU eviction strategy (max 10 modules)
- Debounced navigation rendering (100ms delay)
- Debounced state saving (300ms delay)
- DocumentFragment-based DOM updates for better performance
- Smart module preloading
- Lazy loading for quiz content
- Optimized localStorage read/write operations (reduced by 80%)
- Memory management for long quiz sessions

#### Changed
- Migrated hosting from GitHub Pages to Vercel
- New production URL: https://divquizzes.vercel.app
- Improved build and deployment pipeline
- Enhanced error boundaries and crash recovery

#### Improved
- Load time reduction of up to 70% with caching
- Smoother animations with requestAnimationFrame
- Reduced bundle size through code splitting
- Better memory usage in list/grid view rendering

### 🐛 Bug Fixes

#### Fixed
- Critical crash when `user.streaks` object is undefined during quiz submission
- TypeError: Cannot read properties of undefined (reading 'lastLoginDate')
- Auto-submit countdown timer removed for instant user experience
- Bookmark synchronization issues across multiple sessions
- Flag persistence problems after page refresh
- Progress bar calculation errors for essay-type questions
- Timer interval memory leaks during rapid navigation
- State save conflicts between debounced and immediate saves
- Incorrect percentage calculation when essay questions present
- Double-counting of badges in some edge cases
- LocalStorage quota exceeded errors with large histories

#### Improved
- Error handling in `gameEngine.js` for missing data structures
- Initialization sequence to prevent undefined object access
- State recovery logic for corrupted localStorage data
- Validation for user input in essay questions

### 🔧 Technical Improvements

#### Added
- Comprehensive JSDoc comments throughout codebase
- Input validation and sanitization
- HTML escaping for user-generated content (XSS prevention)
- Try-catch blocks for critical operations
- Graceful degradation for unsupported browsers
- Console logging for debugging (development mode only)

#### Improved
- Code organization with clear separation of concerns
- ES6 module structure for better maintainability
- Variable naming conventions for consistency
- Function documentation and type hints
- Error messages for user-friendly feedback

### 📚 Documentation

#### Added
- Comprehensive README with feature overview
- Installation instructions for local development
- Contribution guidelines
- Code of Conduct
- Detailed CHANGELOG
- Inline code comments for complex logic
- API documentation for gameEngine
- Quiz format specification guide

---

## [1.0.0] - 2024-XX-XX

### Added
- Initial release of the quiz application
- Full implementation of quiz logic and state management
- Multiple-choice question support (2-4 options)
- 40 curated HTML fundamental questions
- State persistence using localStorage
- Progress tracking (answered questions, score, time)
- Intuitive single-question view with navigation
- Dynamic progress bar and real-time timer
- Summary page with detailed results breakdown
- Modular architecture with ES6 modules
- Responsive design for all devices
- Question review mode showing correct/wrong answers
- Retry mechanism for individual questions
- "Finish Quiz" button with completion validation
- Animated feedback for user interactions

### Technical
- ES6 JavaScript with module imports
- Vanilla CSS with gradient aesthetics
- LocalStorage for client-side persistence
- Semantic HTML5 structure
- Mobile-first responsive design

---

## Getting Started

### Installation

```bash
# Clone the repository
git clone https://github.com/belalamrmohamed/Quiz.git
cd Quiz

# No dependencies to install - pure vanilla JavaScript!
```

### Local Development

Option 1: Using Python
```bash
python -m http.server 8000
# Open http://localhost:8000
```

Option 2: Using Node.js
```bash
npx http-server
# Open http://localhost:8080
```

Option 3: Using VS Code Live Server
- Install "Live Server" extension
- Right-click `index.html` → "Open with Live Server"

### Production Deployment

The project is automatically deployed to Vercel on every push to the main branch.

**Live URL:** https://divquizzes.vercel.app

---

## Upgrade Guide

### From v1.0.0 to v2.0.0

#### For End Users
1. Your quiz history will be automatically migrated
2. Bookmarked questions remain accessible
3. New gamification features start fresh - complete a quiz to initialize
4. Set up your profile on first launch of v2.0.0
5. Choose your preferred theme in settings

#### For Developers/Contributors

**Breaking Changes:**
- None! v2.0.0 is fully backward compatible

**New Features to Integrate:**
1. Update `examManifest.js` for nested directory support:
```javascript
{
  id: "unique-id",
  path: "./Exams/Faculty/Year/Term/Course/Quiz.js",
  title: "Quiz Title",
  category: "Course Name",
  faculty: "Engineering", // NEW
  year: 1, // NEW
  term: 1  // NEW
}
```

2. Optional question enhancements:
```javascript
{
  q: "Question text",
  options: ["Option 1", "Option 2"],
  correct: 0,
  explanation: "Detailed explanation", // NEW - recommended
  difficulty: "medium", // NEW - optional
  tags: ["tag1", "tag2"] // NEW - optional
}
```

**Recommended Updates:**
- Add explanations to all questions for better learning
- Organize quizzes in faculty/year/term structure
- Test PWA installation on your local setup

---

## Contributing

We welcome contributions! See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

### Quick Contribution Guide
1. Fork the repository
2. Create a feature branch (`git checkout -b feature/NewFeature`)
3. Make your changes with clear commit messages
4. Test thoroughly on multiple browsers
5. Submit a Pull Request with description

### Areas We Need Help
- 📝 Additional quiz content for various subjects
- 🌍 Translations for internationalization (i18n)
- 🎨 UI/UX design improvements
- ⚡ Performance optimizations
- 🐛 Bug reports with reproducible steps
- 📚 Documentation improvements

---

## Support

- **Bug Reports:** [GitHub Issues](https://github.com/belalamrmohamed/Quiz/issues)
- **Feature Requests:** [GitHub Discussions](https://github.com/belalamrmohamed/Quiz/discussions)
- **Questions:** Open a discussion thread

---

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

---

**Happy Learning! 🎓✨**
## Lesson page revamp follow-up

- Added local lesson-section bookmarks with add/remove, an in-page bookmark list, and smooth navigation back to saved sections.
- Bookmarks are scoped by lesson ID and stored locally; they work for database-backed and session/user-created lessons without adding backend storage.
- Added focus-visible section navigation styling and reduced-motion handling for lesson interactions.
- Verified JavaScript syntax across all `public` and `api` JavaScript/MJS files with `node --check`.

## Round 3
- Admins now get "رفع لقاعدة البيانات" on local notebook cards (⋮ menu) and notebooks can be bulk-uploaded with other items.
- Markdown cells in RTL notebooks use one direction for the whole cell (headings, lists, tables align with the paragraphs); math/code stay LTR, display math centered.
- Fix: uploading a folder or course that contains YouTube items no longer fails with "questions array must not be empty" (`api/upload-quiz.js` publishes them to `youtube_public`).
- Published YouTube cards have a ⋮ menu: «نسخ إلى محتواي», «اسأل الباشــمبصمج» (title, description, channel, publish date), and for admins «إدارة» → نقل / حذف (`move-item` accepts the new `youtube` type).
