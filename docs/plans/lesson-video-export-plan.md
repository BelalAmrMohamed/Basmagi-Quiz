# Lesson → explainer video (MCP tool `create_lesson_video`) — plan v3 (PAUSED, ready to resume)

> **Executor instructions:** Facts under Verified are checked; treat them as true. Read a file only if you are about to edit it or a Read-only entry lists it. Do not scan or read the whole repo. If something contradicts the plan on contact, fix it and continue; do not stop to re-audit.
> Working prototype code is in `prototype.zip` (unzip into `scripts/video-prototype/`). Its `README.md` marks every file as tested / partial / untested. Start from it; do not rewrite it from scratch.

**Status (2026-12-09):** Resumed. Steps 1, 3, 4 (engine) and 2 (kit) are being built; step 6 (AI voice) is still blocked because no server-side TTS exists in the repo (checked 2026-12-09). Everything that does not depend on the AI voice can be built now; step 6 plugs it in later through the interface defined below. The offline voice is a working default and the permanent fallback. **The voice-over is the most important part of the video** (owner, 2026-12-09): how it pronounces English, Arabic and KaTeX math, and which voice says each. So voice routing, spoken math and the provider interface are built and tested before any visual polish (step 5), and step 6 is the critical path to a good result.

## Implementation status (2026-12-09)

- **Done 2026-12-11 (external voice-over, step 4 of the follow-ups; MCP 3.6.0):** opt-in flow, free offline voice stays the default. `voice_script=true` returns numbered segments (`p{part}-{scene}-i{item}`); `voice="external"` renders from the user's audio in `~/lessonvideo/ext/` (one file per part `partN.*` or per segment `<id>.*`, optional `words.json` / `.srt` named like the audio). `external.py` validates first and lists every problem at once; part N only takes its own files; no silent offline fallback. **Design opinion (verified):** words.json is the robust path, SRT-only is phrase-level and fragile when a cue spans two segments (so cuts are snapped to the real pause), audio-only needs ~1 s silence between segments (the DP then matches pauses with the script), forced alignment with a model was NOT built (heavy install, fragile on spelled-out math/Arabic). Verified with synthetic exact-truth audio (cut error ≤ 10 ms) and a full render (`voice=external (14/14 items)`); not verified with real ElevenLabs output or with Arabic audio.
- **Done 2026-12-11 (smoother writing, voice sync, eraser; MCP 3.5.3):** layers are captured once per scene and `compose.py` draws 30 fps frames; board words follow the spoken letters (`sw`, `sync.mjs`, runs/pauses measured by `audio.py`); the eraser covers the whole frame and the board is clean before the next page; new `writing` option (`pencil` | `highlight`). Verified by rendering English (all five styles incl. eraser) and Arabic/RTL lessons and viewing frames; 61 tests pass, `deno check` clean. **Not done:** external word timings (`audio.timings` json|srt) are read by `audio.py` but not plumbed through the manifest/tool (the repo had no external-voice flow to extend); `DEFAULT_WRITING` is `pencil` (owner's choice).
- **Done and tested:** step 1 (engine + tool `create_lesson_video`, MCP 3.4.0), step 3 (spoken math incl. matrices, cases, `\text`, logic symbols), step 4 (language runs, article dropping, plain-text formulas, numbers/years/ordinals/percent/acronyms), step 2 (kit: `scripts/video-kit/`, generated into `video-kit.ts`), step 8 (guide topic `video`, changelog). `node --experimental-strip-types --test scripts/video-engine.test.mjs` passes (21 tests). Fixture lesson: `scripts/video-fixtures/simplex-lesson.json`.
- **Verified end to end** in a clean HOME using only the tool output: setup ~45 s, 7 scenes / 3.4 min render ~2 min (0.6x real time, so a 5-minute part is ~3 min; the 20 fps rule is built in as `WRITE_STEP=2`), mp4 duration = audio + 0.6 s, five styles cycle, pen sits at the writing edge, erase sweep works, nothing leaves the frame after the table/math margin fix.
- **Done 2026-12-09 (second pass):** `deno check supabase/functions/mcp/index.ts` is clean (Deno 2.9.6 from npm: `npm i deno`); 42 tests pass. **Step 7 (Manim backend)**: `backend:"manim"` now really renders with Manim (`prep_manim.mjs` MathJax SVGs, `manim_lib.py`, `layout_manim.py`, `render_manim.py`, `mkfont.py`, `join.mjs`; plain look = style colours; inline formulas on their own line; tables as text rows; every `Text` asserted non-empty). Simplex lesson: 205 s video in 155 s. `run.sh` also switches to Manim by itself when Chromium cannot start (tested by hiding playwright-core). **Step 5 polish**: optional `bgImages` (tool parameter, `raw.githubusercontent.com` png/jpg/webp only, falls back to procedural), lighter chalk roughen on titles, larger titles, spacing around Latin chunks and formulas inside Arabic text. Contact sheet reviewed: five distinct backgrounds, Arabic right-to-left, equations left-to-right, pen at the writing edge. `run.sh` no longer hides `audio.py` failures.
- **Timing of a full part (offline voice, Chromium, 2 cores):** part 1 of a 3-part test lesson = 736 spoken words = 13 scenes = **403 s of video** (6.7 min: the 0.9x math speed and pauses make a 750-word part longer than 5 min). Render 260 s (0.64x real time), whole `run.sh` 313 s (5.2 min; audio had many cache hits because the test lesson repeats sections; cold audio is 0.29x real time, so a fully fresh part is about 6 min). Below the 6-minute rule for the render itself; the 20 fps rule (`WRITE_STEP=2`) stays on.
- **ASR round trip of Arabic runs (Whisper-small, 23 runs from the Simplex lesson, normalised WER):** with mishkal 28.7% pooled over all runs, but the prose runs (mathLang=en, the default) are 19% per run / 14.3% when joined into paragraphs; without mishkal 40-56%. So diacritization is essential, but the ≤10% goal for runs of ≥4 words is **not met** on this lesson's wording (short runs, loanwords such as السمبلكس, ASR spelling variants). Arabic letter-name math (mathLang="ar") scores 40-100% (partly ASR writing Latin letters and digits), which supports the English-math default. Test tool: `scripts/video-asr-check.mjs` + `scripts/video-asr-check.py` (not in the kit).
- **Not done:** step 6 (AI voice): still no server-side TTS in the repo (the only audio code is Gemini speech-to-text in `api/ai-agent/_telegramFiles.js` and browser `speechSynthesis`). Deploy of the `mcp` function: needs a Supabase access token (none in the build environment); run `supabase functions deploy mcp`.

- **Third pass 2026-12-09 (MCP 3.5.0; overrides the timing and "Not done" lines above):**
  - **Live check of the deployed 3.4.0 tool** (Simplex lesson `76c7857c…`): `tools/list`, the `video` guide and the tool work; part 1 of 2 (539 words) rendered in a clean HOME from the tool's own storyboard: setup 52 s, mp4 332.37 s = audio 331.76 s + 0.61 s. A nonexistent lesson id gives the "not found" message; the password-protected refusal is covered by a unit test only (no protected lesson id was available for a live call).
  - **Found and fixed:** (1) a whole `run.sh` took > 300 s for a 5.5-minute part, which a sandbox that stops commands at 300 s kills mid-render. `run.sh` is now **resumable**: ~235 s budget per call (`BUDGET`), then `CONTINUE` + exit code 3; scenes render in cached 20 s segments (`clips/<scene>.<key>/`), finished scenes carry a `.key`, audio is cached per run, and the final join (~0.3 s per second of video on 1 CPU, 94 s for 332 s) only starts when it fits. Tested with `BUDGET=100`: 4 calls, 205.1 s mp4; a rerun after finishing returns at once. (2) The length estimate said 3.6 min for 332 s of video: it is now 0.6 s per spoken word (measured 0.62 and 0.55). `PART_WORDS` is **550** (about 5.5 min). (3) `Pivot Key / Pivot Element` was spoken "divided by": ` / ` between plain words is now "or" unless the text contains ` = ` (formula). (4) stray punctuation runs such as `Z ، . .` are collapsed (`tidyPunct`).
  - **Step 6 built (remote AI voice), everything except the owner's generator:** see step 6. Tested with a local HTTP library: partial library (10 of 35 items remote, the rest offline + one warning), unreachable library (all offline, stops after 3 failures), `timeline.voice` says what was used.
  - **Arabic voice (step 4 check, ≤10% not met):** Piper's random noise makes one text score 8–22% from run to run, so single measurements are unreliable; `AR_NOISE=0 AR_NOISE_W=0` makes the check repeatable. On 12 prose runs (63 words) with noise 0: baseline 14.9% WER, loanword glossary 17.0% (no gain), pausal word endings 30.0% (clearly worse), both 32.0%. Mishkal tuning is a dead end; `AR_TASH` modes (`gloss`, `pausal`) stay in `audio.py` but default to `none`. The remaining way to reach the goal is the AI voice (step 6).
  - **Still needs the owner:** which TTS provider generates the audio, running `scripts/video-audio-needs.mjs` + the generator, committing the files to a public GitHub folder, `supabase secrets set VIDEO_AUDIO_BASE=https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<folder>` (optional `VIDEO_AUDIO_EXT`, default mp3), then `supabase functions deploy mcp`. Optional: real background images (Appendix B), Manim gaps below.

- **Fourth pass 2026-12-10 (MCP 3.5.1):** rendering the English lesson `a0329185…` (Lec 8, part 1 of 8) found three bugs, fixed: (1) `board.mjs` only knew the Arabic RTL layout; `sceneHTML` now takes the lesson language (`render.mjs` / `layout.mjs` pass `storyboard.lesson.lang`) and for `en` lays out left-to-right (per-word wrappable chunks, left titles/bullets, mirrored reveal, eraser, pen and notebook margin); Arabic output is unchanged. (2) Narration of letter+digit tokens: `ACS352` → "A C S three five two", `rgb2gray` → "r g b two gray". (3) Length estimate and part size per language: English 0.46 s per word (measured 324 words = 148 s) and `PART_WORDS_EN` 700; Arabic/mixed stay 0.6 s and 550.

- **Fifth pass 2026-12-10 (MCP 3.5.2):** questions are first-class in the video. `questionItems` (engine) turns every lesson question kind into board items: fill-in-the-blank (`{{a|b}}` blanks drawn as `______`, spoken "blank", answers revealed after a 4 s pause), single-answer MCQ (any option count, true/false), multiple-answer MCQ ("Choose all the correct answers", every correct option listed), essay (6 s pause, model answer as markdown). Fixture `scripts/video-fixtures/questions-lesson.json` (all kinds, rendered and checked frame by frame). Board: `>` kept inside math, words next to inline math no longer show raw `$`.

## Review 2026-12-09 (what changed since v3; these override the older text below)

- **Line numbers are stale; find things by name.** `index.ts` is now ~2,200 lines: `const SERVER_VERSION = "3.3.0"` (:59; the header comment stops at 3.2.0), `switch (toolName)` :2154, `TOOLS` :142, `handleGetLessonContent` :1368. In `lib.ts`: `AUTHORING_GUIDE` :406, `outlineLesson` :550. New tool version: **3.4.0**.
- **`get_lesson_content` is no longer a tool.** It was merged into `get_lesson` (`format: text|metadata|json|outline`); `handleGetLessonContent` is still used internally and keeps a legacy `case`. `create_lesson_video` must copy its protected-lesson handling (`password_protected` → refuse).
- **More block types exist** and are skipped with a reason: `notebook-reference`, `folder-reference`, `course-reference` (besides `media`, `quizRef`, `lesson-reference`).
- **The site has its own read-aloud code**: `public/src/shared/tts/` (`math-speech.js` = KaTeX AST → English, math is always English there; `speech-text.js` = Arabic/English run segmentation; unit-tested in `tests/tts-*.test.js`). It uses browser `speechSynthesis`, so it cannot make video audio, but its rules are the reference for what a lesson should sound like. Keep the video engine's spoken-math rules consistent with it (same default: math in English). The engine keeps its own copy (the edge function cannot import from `public/`).
- **No AI voice feature exists yet** (no server TTS, no audio provider anywhere in `api/` or `supabase/`). Step 6 stays blocked.
- **Packages:** `sherpa-onnx` 1.12.40 still installs; newer 1.13.x and 2.0.3 exist (only 2.0.1 was tested and failed). Keep the pin. `manim` 0.22.1 is still the latest. The `kareem` model URL still resolves; `vits-mms-ara` still 404.
- **Prototype is already unzipped** at `scripts/video-prototype/`; the plan's "unzip prototype.zip" steps are done.
- Sandbox network and Chromium path claims could not be re-verified outside a Claude sandbox; the kit's probe step checks them at run time.

## Why Chromium and not Manim (for Claude, who gets confused here)

Chromium + KaTeX is the primary renderer: it needs only `npm` packages (a browser is preinstalled, or `@sparticuz/chromium` supplies one in 3 s), renders in ~23 s, does Arabic/RTL natively and draws the same KaTeX as the website. Manim is **only** an opt-in fallback (`backend:"manim"`): `pip install manim` fails in the sandbox, the working route is micromamba (~2 min, recipe step 6), and Arabic needs three workarounds. Do not try to install Manim unless `backend:"manim"` was requested or Chromium cannot start.

Goal: a Claude on the free tier calls one MCP tool and gets an `.mp4` explainer of a Basmagi lesson that looks like a teacher writing on a board, with voice-over, correct math (shown and spoken), and correct Arabic/English mixed speech. The server engine converts the lesson; Claude only runs the kit.
Done when: (1) `create_lesson_video` returns storyboard + kit for any public, non-protected lesson; (2) running the kit in a Claude-style sandbox gives one mp4 per part whose duration matches its audio, with no element outside the frame; (3) a math lesson shows KaTeX equations and speaks them correctly; (4) an Arabic lesson with English terms is spoken with the right voice per word; (5) consecutive sections use different board styles and transitions; (6) a provider other than the offline one can be selected without changing the storyboard or the renderer (step 6).

## What the owner reported after watching the v1 samples (drives v3)

- Manim video: no layout problems. Chromium video: elements fell outside the frame (equation cut off at the bottom). → pagination fix (Decisions → Layout).
- Both videos: word animation poor; not the "writing on a board" (الكتابة على السبورة) look wanted; every scene had the same solid background. → style system (Decisions → Look).
- English voice fine but wants a **male** voice. Arabic voice "straight bad, boring". Math was spoken by the Arabic voice and sounded bad; asked to try English for math. → voices (Decisions → Voices). The Arabic quality problem cannot be fixed offline (measured below); the owner is adding an AI voice feature for it.

## Backend comparison (measured 2026-10-30; same 105 s Arabic math scene, 1280×720, 30 fps, same audio)

| Backend | Install | Render | Arabic / RTL | Equations | Tables, code, lists | Verdict |
|---|---|---|---|---|---|---|
| **Chromium + KaTeX** (frame stepping) | 3 s if a browser exists; `@sparticuz/chromium` from npm supplies one (3 s) | **22.7 s** (static slides) | native | KaTeX 0.16.9 = the site; inline math inside Arabic sentences | native HTML/CSS | **Primary** |
| Remotion 4.0.539 | 21 s, 301 MB | 237 s | native | same | native | Rejected: 10× slower, its Chrome download is blocked, non-MIT license (check terms) |
| Manim 0.22.1 | ~2 min via micromamba; `pip install manim` fails | 25 s | needs 3 workarounds; mixed lines need manual bidi | MathJax SVG; no inline math | manual layout | Fallback + opt-in (owner saw no layout problems in it) |
| skia-canvas | 3 s | 21.5 s | native, correct | MathJax SVG image | manual | Not chosen |
| Motion Canvas, ffmpeg+libass | not tested | | | | | Same class as Remotion / no equations |

Caveat: the 22.7 s figure is for static slides with fade-ins (351 screenshots for 3,203 frames). The write-on animation changes the picture every frame while writing, so expect many more screenshots; step 2 measures it.

## Verified (trust these; do not re-check)

Repo (paths relative to repo root):
- MCP server is a Deno edge function: `supabase/functions/mcp/index.ts`. `TOOLS` array (e.g. `get_lesson_content` at :238); dispatch `switch (toolName)` at :1500-1519 with `default: Unknown tool`; `serverInfo.version` `"3.1.0"` at :1479; handlers return a string.
- `supabase/functions/mcp/lib.ts`: pure helpers, no Deno globals, imported at index.ts:29-33. `LIMITS` :12, `AUTHORING_GUIDE` :350, `outlineLesson` :424.
- `handleGetLessonContent` (index.ts:1137) reads view `lesson_public` (id, slug, title, description, source, content, course_id, folder_id, password_protected); `content` is NULL when protected.
- Lesson content: `{sections:[{id,title,defaultHidden,blocks[]}]}`; blocks `markdown`, `media`, `question` (mcq|essay), `quizRef`, `lesson-reference` (`api/_validateLesson.js:30-50`). ≤60 sections, markdown ≤20,000 chars.
- Markdown: `$inline$`, `$$display$$`, `\(..\)`, `\[..\]`, GFM tables, code fences, ```` ```passage ```` (`public/src/shared/markdown.js:196, 1766-1844, 2363`). Platform KaTeX 0.16.9.
- No language/subject field on lessons; `courses` has `name`, `education_type` only. Supabase project ref `esdfdzhtavraczrhxnmp` (`vercel.json:104`).
- Real lessons today are Arabic with English terms (e.g. Simplex lesson `76c7857c-02b0-4c61-b60e-9479d8f961be`) and write formulas as **plain text** (`New x_i = Old Row / Pivot Key`), not LaTeX. No LaTeX-heavy lesson exists on the platform (Math 2, Discrete Structure, Probability courses are empty). Use `prototype/fixture.json` / `fixture2.json` for math tests.

Sandbox (Claude cloud sandbox: Python 3.13, 2 cores, 8 GB, no apt):
- Reachable: npm, PyPI, conda-forge, `github.com/.../releases/download/...`, **`raw.githubusercontent.com/<owner>/<repo>/...` files (HTTP 200)**. **Blocked:** Bing/edge-tts, huggingface, Google (fonts, storage.googleapis.com, chrome-for-testing), jsdelivr/unpkg/cdnjs, supabase.co, vercel.app, GitHub API and release listing pages (`api.github.com`, `.../releases/expanded_assets/...` → 403). Consequences: no cloud TTS from inside the sandbox, and server → sandbox file transfer is possible only through a public GitHub repo (raw URLs) or inside the tool result text.
- Chromium: preinstalled at `/opt/pw-browsers/chromium-*/chrome-linux64/chrome` here; otherwise `npm i @sparticuz/chromium playwright-core`, launch with `executablePath: await chromium.executablePath()`, `args: chromium.args` (works, 3 s). Remotion/Playwright browser downloads are blocked.
- Offline TTS: `pip install sherpa-onnx==1.12.40` (**2.0.1 fails**). Models at `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/<name>.tar.bz2`: `vits-piper-ar_JO-kareem-medium` / `-low` (**the only Arabic voices**; probes for `vits-mms-ar*` returned 404), `kokoro-en-v0_19` (320 MB; speaker ids 5/6 male US, 9/10 male UK), `vits-piper-en_US-{amy,ryan-high,joe,john,norman}-medium`, `vits-piper-en_US-lessac-medium`.
- Scoring ASR: `.../releases/download/asr-models/sherpa-onnx-whisper-small.tar.bz2` (640 MB; for tests only, never in the kit). Arabic diacritizer: `pip install mishkal`. Pitch analysis: `pip install praat-parselmouth`.
- Fonts from npm only: `@fontsource/playpen-sans-arabic` (handwriting-style Arabic + Latin), `@fontsource/aref-ruqaa` (calligraphic titles), `@fontsource/cairo`, `@fontsource/caveat`; woff2 under `node_modules/@fontsource/<name>/files/`.
- `katex.__parse(tex)` (0.16.9) returns a typed AST.
- Not reachable even from outside the sandbox for use inside it: VoiceTuT-TTS (Egyptian Arabic with Arabic↔English switching; weights on Hugging Face, needs a GPU) and `nipponjo/tts-arabic-pytorch` (weights on Google Drive).

Measured voice results (ASR round trip with Whisper-small; lower is better):
- English female Amy 4% error; Lessac 9%; Kokoro 7-10%. Male candidates (all ≈3-10%, remaining errors are digits in the transcript): Kokoro 6 (US), Kokoro 9 (UK), Piper Ryan-high, Piper Joe, John, Norman.
- Arabic kareem-medium: 13-15% raw; **3-4% after `mishkal` diacritization**; kareem-low 19%. Slowing speech does not help.
- English terms read by the Arabic voice: 53-70% error. By an English voice: ~0%.
- Pitch variation (F0 std in semitones): Arabic kareem 2.2 regardless of `noise_scale`/`noise_scale_w` settings (0.667-1.1); English Amy 1.8; Kokoro male 3.4-4.0. So voice-parameter tuning does **not** make the Arabic voice livelier; EQ/compression only changes timbre. This is why the offline Arabic voice is "boring" and why the AI voice feature is needed.

## Decisions

Architecture (unchanged from v2)
- Engine-generated: server code builds storyboard, narration runs and the kit; Claude only runs the kit.
- Primary renderer Chromium + KaTeX; fallback and opt-in Manim (`backend:"manim"`). Whiteboard styles exist **only in the Chromium backend**; the Manim backend keeps a plain look using the style's background colour and ink colours (reason: duplicating the style system doubles the work for a fallback).
- One tool: `create_lesson_video(lessonId, part=1, lessonType="auto"|math|english|arabic|general, language="auto"|ar|en, mathLang="en"|"ar", includeHidden=true, quality="720p30", backend="auto"|"chromium"|"manim", voice="offline"|<provider id>, include_kit=true)`; `readOnlyHint:true`; rejects password-protected lessons like `get_lesson_content`.
- `supabase/functions/mcp/video-engine.ts`: pure TS, no Deno globals, no `npm:` imports; KaTeX `__parse` injected. Kit text in `video-kit.ts` string constants; `include_kit=false` after the first call per conversation.
- Language: Arabic letters >50% → `ar`, else `en`. Type auto: ≥1 math span per 60 words → `math`; course name matching `رياضيات|جبر|تفاضل|فيزياء|math|calculus|algebra|physics` → `math`; `لغة عربية|نحو|بلاغة|أدب|Arabic` → `arabic`; `English|إنجليزي|انجليزي` → `english`; else `general`.
- Parts of ≤ ~750 spoken words (~5 min). Skipped (listed in output): `media`, `quizRef`, `lesson-reference`, `notebook-reference`, `folder-reference`, `course-reference`. Questions: read prompt, pause, reveal correct answer, then explanation. `defaultHidden` sections included.

Layout (fixes the off-screen bug)
- Each scene is a sequence of **board pages**. In the browser, measure every item's height, then fill pages greedily (title repeated at the top of each page). When the next item does not fit, the board is **erased** (sponge sweep right→left, 0.9 s) and a new page starts. An item taller than a page is scaled down (min 0.5). Prototype: `paginate.mjs` (tested on `fixture2.json`: three scenes split into two pages, nothing overflows).
- The erase pause is inserted into the **audio timeline** before the first item of a new page (≥1.2 s of silence), so narration never talks over the erase.
- Item timing comes from each item's audio length, never from fractions of the scene.

Look (the "writing on the board" style)
- Five procedural styles (no image files needed): `chalk` (green board, wooden frame, chalk tray), `whiteboard` (marker colours, metal frame, marker tray), `notebook` (ruled paper, red margin, spiral on the right for RTL), `blueprint` (blue grid, white ink), `blackboard`. Scenes cycle through them in order; `lessonType` can pin one style. Prototype: `board.mjs` (`STYLES`, `STYLE_ORDER`).
- Fonts: Playpen Sans Arabic (body, handwriting feel), Aref Ruqaa (titles), KaTeX for equations coloured with the style's `math` colour. English terms are coloured with the accent colour.
- Write-on animation: text appears **word by word**, each word wiped in along its reading direction (right→left for Arabic, left→right for Latin and equations), timed to the narration of that item (word weight = character count), with a pen / chalk / marker / pencil cursor at the leading edge and a small fixed hand-written wobble per word. Chalk styles add a roughen filter. Lists write bullet by bullet, tables row by row. Prototype `board.mjs`.
- Transitions between scenes: ffmpeg `xfade` of 0.6 s cycling `slideleft`, `circleopen`, `wipeleft`, `fadeblack`, `dissolve` (so every scene change looks different); one re-encode of the joined video (libx264 veryfast crf 20). Each scene clip is `audio length + 0.6 s`; scene audio starts with ≥0.6 s of silence so the transition never covers speech.
- Optional image backgrounds: a storyboard scene may carry `bgImage` (URL on a public GitHub raw path, since the sandbox cannot reach anything else) that replaces the procedural background; prompts for generating such images are in Appendix B. Not required for the feature.
- Performance rule for step 2: measure the render of a 5-minute part. If it exceeds 6 minutes, render the writing phases at 20 fps and duplicate frames, and keep static phases deduplicated.

Voices
- Offline provider (default, permanent fallback): English **Kokoro male, speaker id 6** (US; id 9 UK is the alternative via config); Arabic `kareem-medium` with every Arabic run diacritized by `mishkal`, then EQ + compressor + loudnorm (`pipeline.py` `AR_FX`), optional `atempo` up to 1.1.
- **Math is spoken in English by the English male voice by default** (`mathLang="en"`; the owner suggested it because the Arabic voice reads math badly). `mathLang="ar"` keeps Arabic math phrasing. Inline math inside an Arabic sentence switches voice for the span. (Owner has the A/B samples; if they prefer Arabic math, flip the default constant.)
- Split every narration into script runs; Arabic runs → Arabic voice, Latin runs → English voice; drop a bare Arabic article before a Latin word (`الـ discriminant`); plain-text formulas in Latin text: ` = `→"equals", ` - `→"minus", ` * `→"times", ` / `→"divided by", `x_i`→"x i" (needed for real platform lessons).
- Spoken math from the KaTeX AST (prototype `speech.mjs`, includes fixes found in testing): command names (`\le`, `\to`, `\pm`, `\alpha`, `\pi`…), drop parentheses around ≤3 simple tokens, `f(x)` → "f of x" in English, `\frac{d}{dx}` → "the derivative with respect to x of", integral/sum/limit phrasing, "للمقدار" instead of "لـ" in Arabic. Arabic math uses letter names (إكس, واي, زد), Greek names, "جا/جتا/ظا", MSA number words.

**TTS provider interface (the extension point for the owner's AI voice feature)**
- The storyboard never contains audio. For every item it contains `say: [{lang, text, role?}]` (runs already split by language, numbers already spelled out, math already spoken, Arabic **without** diacritics; each provider adds what it needs).
- A provider turns runs into audio and returns a **manifest**: `{provider, sampleRate, items:[{scene, item, runs:[{file|url, dur}], dur}]}`. The kit only needs, per item, an audio file and its duration; it never inspects how the audio was made.
- Two delivery modes, same manifest:
  1. `local`: the kit synthesizes inside the sandbox (offline provider; needs the models in the Bootstrap recipe).
  2. `remote`: a server-side provider (the AI voice) pre-generates audio, stores it in a **public GitHub repo** under a content hash (`sha256(provider|voice|lang|text)` → file name, so repeated lessons reuse audio), and the tool result lists `{url, dur}` for each run; the kit downloads from `raw.githubusercontent.com` (verified reachable) and skips local synthesis and model downloads. Reason for GitHub: it is the only upload target the sandbox allowlist reaches; embedding audio in the tool result would cost hundreds of thousands of tokens per part.
- `voice` parameter selects the provider; unknown or failing provider → automatic fallback to `offline` with a one-line warning in the run report.
- Provider-specific text prep (diacritics, SSML, dialect hints) lives inside the provider, never in the storyboard.

## Bootstrap recipe for Claude (verbatim into the kit's `setup.sh` and the tool result)

Rule printed at the top: **"Do not conclude that something cannot be installed. Follow this recipe; a failed `pip install manim` or a missing browser is expected and has a fix below."**

1. Work dir `~/lessonvideo`. Idempotent (skip a step if its marker file exists); one status line per step.
2. Probe (10 s): `node -v`, `python3 -V`, `ffmpeg -version`, browser (`ls /opt/pw-browsers/chromium-*/chrome-linux64/chrome`), reachability of npm / PyPI / GitHub.
3. Node: `npm i katex@0.16.9 @fontsource/playpen-sans-arabic @fontsource/aref-ruqaa playwright-core @sparticuz/chromium`; copy the needed woff2 files to `./fonts`. (`mathjax-full@3.2.2` only for the Manim backend.)
4. Browser: preinstalled Chromium if present, else `@sparticuz/chromium`.
5. Offline voice only (`voice="offline"`): `pip install --break-system-packages sherpa-onnx==1.12.40 soundfile numpy mishkal`; download and `tar xjf` `vits-piper-ar_JO-kareem-medium` (67 MB) and `kokoro-en-v0_19` (320 MB) from the release URL above. Skipped entirely in `remote` mode.
6. Manim backend only: download `https://github.com/mamba-org/micromamba-releases/releases/latest/download/micromamba-linux-64`, `chmod +x`, `MAMBA_ROOT_PREFIX=~/mamba ./micromamba create -y -n m -c conda-forge manim` (~2 min; may print "unknown MAMBA_EXE" but the env is created: check `~/mamba/envs/m/bin/manim`); `pip install fonttools brotli`; build merged `Cairo-400.ttf` / `Cairo-700.ttf` with `fontTools.merge` from `@fontsource/cairo` woff2.
7. Known failures and fixes (printed in the kit):
   - `pip install manim` → manimpango build error: use step 6.
   - Remotion/Playwright try to download a browser and hang (blocked): use step 4.
   - `sherpa-onnx` "Failed to convert text to token IDs": version 2.x; pin 1.12.40.
   - Manim `MathTex` → `dvisvgm` not found: use MathJax SVG + `SVGMobject`.
   - Manim `Text("arabic")` is **silently empty** (width 0): prefix every Arabic run with U+200E.
   - Manim `register_font(path)` does nothing unless used as `with register_font(path):`.
   - Manim mixed Arabic/English line in wrong order: one `Text` per script run, `arrange(LEFT)`, trailing `: ، .` as its own run on the left.
   - Inline KaTeX in RTL text appears reversed: wrap in `<span dir="ltr" style="unicode-bidi:isolate">`.
   - Chromium launch fails with missing libs: use `@sparticuz/chromium`; if that fails, Manim backend.

## Storyboard contract (tool output; consumed by the kit)

```json
{ "v":2, "lesson":{"id":"","title":"","lang":"ar|en","type":"math|english|arabic|general","url":""},
  "part":{"i":1,"n":3}, "video":{"w":1280,"h":720,"fps":30}, "backend":"chromium|manim", "voice":"offline|<id>",
  "scenes":[{ "id":"s1","style":"chalk|whiteboard|notebook|blueprint|blackboard","bgImage":null,"items":[
     {"k":"title|text|math|line|list|table|code","md":"","tex":"","items":[],"rows":[],
      "say":[{"lang":"ar|en","text":""}] } ]}],
  "audio":null,
  "skipped":[{"section":"s3","type":"media","why":"url not fetchable"}] }
```
In `remote` mode `audio` is the manifest described above. Page breaks and per-item timings are computed by the kit (it needs the browser for heights) and are never part of the storyboard.

## Steps (each leaves the project working; stop anywhere)

1. **Engine + tool returning a storyboard (no audio).** (Prototype already in `scripts/video-prototype/`.) Port markdown → items (title, paragraphs with inline math kept, lists, tables, code, questions), language/type detection, style assignment per scene, `say` runs per item (with `mathLang`), parts, `skipped`.
   Edit: `supabase/functions/mcp/video-engine.ts` (new), `supabase/functions/mcp/index.ts` (import, TOOLS entry, switch case, header comment, `SERVER_VERSION` → 3.4.0), `scripts/video-engine.test.mjs` (new).
   Read only: `supabase/functions/mcp/lib.ts` (copy `outlineLesson` style), `scripts/video-prototype/speech.mjs`, `sb_build.mjs`.
   Check: `node --experimental-strip-types scripts/video-engine.test.mjs` passes on `fixture2.json` and on the Simplex lesson JSON; deploy the `mcp` function (Supabase connector or `supabase functions deploy mcp`); the tool returns valid JSON.

2. **Kit v1: board renderer + offline voice.** `video-kit.ts` constants: `setup.sh` (recipe 1-5), `paginate.mjs`, `audio.py` (per-item synth through the provider interface, timeline with erase pauses and ≥0.6 s scene lead-in, master audio), `render.mjs` (from `board.mjs`: per-scene mp4 written to a temp name then renamed, `xfade` join, audio mux), `run.sh` printing a one-line report. Start with two styles (`chalk`, `whiteboard`) to prove the pipeline.
   Edit: `supabase/functions/mcp/video-kit.ts` (new), `video-engine.ts`, `index.ts`.
   Read only: `scripts/video-prototype/board.mjs`, `paginate.mjs`, `pipeline.py`, `bk_chromium.mjs`.
   Check: following only the tool output in a clean sandbox, `fixture2.json` gives an mp4 whose `ffprobe` duration equals audio + 0.6 s; extract frames at the end of every page: nothing outside the frame; 5-minute-part render time recorded (apply the 20 fps rule if > 6 min).

3. **Math shown and spoken.** Port `speech.mjs` to `video-engine.ts` (`mathToSpeech(tex, lang, parse)`; `MATH_SPEECH` tables as plain objects); golden tests from `t_speech.mjs` plus ≥15 more (matrices, cases, `\text{}`, nested fractions, `\sum_{i=1}^{n}`); display math with `displayMode:true`; `aligned` blocks become one item per row.
   Edit: `video-engine.ts`, `video-kit.ts`, `scripts/video-engine.test.mjs`.
   Read only: `scripts/video-prototype/speech.mjs`, `t_speech.mjs`.
   Check: golden tests pass; render `fixture.json`; look at 3 frames (inline math inside an Arabic sentence, a fraction, a stepped derivation).

4. **Arabic and mixed-language narration.** Run segmentation, article dropping, plain-text-formula rules, number words (ar/en, decimals, negatives, percent), English abbreviation/acronym prep (`e.g.`, `i.e.`, `vs.`, years, ordinals, spelled-out acronyms), per-type presets (`math`: rate 0.9; `english`: vocabulary tables read row by row; `arabic`: tashkeel kept on screen).
   Edit: `video-engine.ts`, `video-kit.ts`, `scripts/video-engine.test.mjs`.
   Read only: `scripts/video-prototype/speech.mjs`, `pipeline.py`.
   Check: ≥30 mixed sentences give the expected run lists; render the Simplex lesson end to end; Arabic runs ≥4 words stay ≤10% error under the ASR round trip (test script kept out of the kit).

5. **Style polish.** All five styles, write-on animation with pen cursors, chalk roughen filter, sponge erase, `xfade` transition cycle, optional `bgImage`. Produce a contact sheet (one frame per style) and review it.
   Edit: `video-kit.ts` (board page), `scripts/video-prototype/board.mjs` (reference copy).
   Read only: `scripts/video-prototype/board.mjs`.
   Check: contact sheet shows five distinct backgrounds; consecutive scenes differ in style and transition; Arabic words appear right-to-left, equations left-to-right; pen sits at the writing edge.

6. **AI voice provider (BUILT 2026-12-09 as a hash-addressed audio library; only the owner's audio generator and the `VIDEO_AUDIO_BASE` secret are missing).** Design as built: `voice="provider[:voice]"` → storyboard `audio` = `{v:1, provider, voice, base, ext, key:"sha256(provider|voice|lang|text)", fallback:"offline"}`; the kit (`audio.py` `RemoteProvider`) fetches `<base>/<sha256 hex>.<ext>` per narration run with curl, converts with ffmpeg, falls back per item to the offline voice, and writes the summary to `timeline.json` warnings. `scripts/video-audio-needs.mjs` lists the (key, lang, text) a generator must produce. Original text: Implement `remote` mode: manifest in the tool result, GitHub-raw audio download in the kit, `voice` parameter routing, automatic fallback to offline. Wire the owner's provider behind the interface above.
   Edit: `supabase/functions/mcp/index.ts`, `video-engine.ts`, `video-kit.ts`, the provider module the owner supplies.
   Read only: the owner's AI voice module (its entry points only).
   Check: same lesson rendered with `voice="offline"` and with the AI voice differs only in audio; with the provider forced to fail the run falls back to offline with a warning; second run of the same lesson reuses cached audio files.

7. **Manim fallback/opt-in.** Recipe step 6 in `setup.sh`; `render_manim.py` from `bk_manim.py` with the three workarounds; plain style (style colours only); tables/code as monospace `Text`; inline math as a separate line.
   Edit: `video-kit.ts`, `video-engine.ts` (backend switch).
   Read only: `scripts/video-prototype/bk_manim.py`, `tex2svg.js`, `run_manim.sh`.
   Check: `backend:"manim"` on `fixture.json` gives an mp4 with no empty Arabic lines (assert every `Text` width > 0 in `render_manim.py`).

8. **Docs and release.** Add the tool to the `index.ts` header list; add a `video` topic to `AUTHORING_GUIDE` (when to call, loop over `part`, `include_kit=false` after the first call, `voice` values); save this plan to `docs/plans/lesson-video-export-plan.md`.
   Edit: `supabase/functions/mcp/index.ts`, `supabase/functions/mcp/lib.ts`.
   Read only: none.
   Check: `tools/list` shows the tool; `get_authoring_guide topic=video` returns the text.

## Out of scope

- Download button in the web UI (`public/src/features/home/lesson-download.js`).
- Image/audio/video blocks, quiz embedding, lesson cross-references.
- Improving the offline Arabic voice further (measured: parameters do not help; a better voice comes from the AI voice feature).
- Chalk-writing sound effects, background music, captions/SRT, branding, server-side caching of rendered videos.
- Remotion, skia-canvas, Motion Canvas, libass.

## Appendix A — verification status (updated 2026-12-09)

- Verified end to end with the deployed tool in a clean HOME: Chromium board renderer (five styles, write-on, erase, xfade), offline voice, KaTeX math shown and spoken, resumable run, duration = audio + 0.6 s. The Manim backend renders the Simplex lesson (155 s for 205 s of video).
- Unit tests: 42 + the 3.5.0 additions (`node --experimental-strip-types --test scripts/video-engine.test.mjs tests/mcp-lib.test.js`); `deno check supabase/functions/mcp/index.ts` is clean.
- Known gaps (only if the owner wants them): Manim has no write-on animation, no bgImage, plain-text tables and inline formulas on their own line; `bgImages` was only tested with a stand-in image; the password-protected refusal has no live check; the Arabic offline voice stays above the 10% goal (see the third pass).

## Appendix B — optional background-image prompts (for an image generator such as Nano Banana; 16:9, 1280×720, no text, no people, empty centre)

- chalk: "Empty classroom green chalkboard with a wooden frame and a chalk tray at the bottom, faint eraser smudges, soft light, no writing, flat front view, 16:9"
- whiteboard: "Clean white classroom whiteboard with aluminium frame and a marker tray holding blue, red, green markers, soft glare, no writing, flat front view, 16:9"
- notebook: "Close-up of a cream lined notebook page with a red margin on the right and spiral binding on the right edge, subtle paper grain, no writing, 16:9"
- blueprint: "Engineering blueprint paper, deep blue with fine white grid lines, subtle corner title block outline with no text, 16:9"
- blackboard: "Dark slate blackboard with a thin metal frame and light chalk dust haze, no writing, flat front view, 16:9"

## Update 3.8.0 (video tool improvements)
- Kit delivery: set `VIDEO_KIT_BASE` (raw.githubusercontent.com folder with `scripts/video-kit/`, pin a tag/commit) to get the short download + sha256 block; `kit_inline=true` forces the inline kit. After changing anything in `scripts/video-kit/` run `node scripts/build-video-kit.mjs` (updates the hashes) and push the kit to that folder before deploying the function, otherwise the hash check fails (and the output tells Claude to use `kit_inline=true`).
- Code blocks are narrated (`codeSpeech`), pronunciations come from `GLOSSARY` + the `pronounce` argument, `layout.mjs` picks a text size per scene, `concat.sh` joins the parts, `run.sh` copies outputs and writes a contact sheet.
- Open: keep the TTS models loaded between `CONTINUE` calls; render parts in the background.

## Update 3.8.1 (whole lesson in one call)
- `all_parts=true` without `voice_script` returns ONE install block (kit + `storyboard_1..N.json` + cleanup of old `.part_*.ok` / `lesson_part_*.mp4`) and the steps `setup.sh`, then `bash ~/lessonvideo/run_all.sh N` until it prints `ALL DONE`, then give `lesson_full.mp4` (and the `OUTPUT:` / `CONTACT:` files) to the user. Limits: offline voice, n between 2 and 8 parts, storyboards under ~150 KB in total, else the normal one-part output with a `WARNING:`. Storyboards stay inline in the tool output because the sandbox only reaches npm, PyPI, conda-forge and GitHub.
- Kit: `audio.py` uses 1 synthesis thread per process (Kokoro RTF on 1 core: 0.86 with 1 thread, 1.14 with 2, 1.77 with 4) and a fork-based worker pool when the sandbox has 2+ cores (`TTS_WORKERS` / `TTS_THREADS`); `run.sh` budget 265 s per call and `$LV_CONTINUE_CMD`; new `run_all.sh N` (resumable through `.part_i.ok`, exit 3 = CONTINUE); `concat.sh [out.mp4] [N]` joins only parts 1..N.
- Deploy order: push `scripts/video-kit/` to GitHub `main` BEFORE deploying the function with the new `KIT_HASHES` (the secret `VIDEO_KIT_BASE` pins to `main`); set the secret `VIDEO_KIT_BASE=https://raw.githubusercontent.com/BelalAmrMohamed/Basmagi-Quiz/main/scripts/video-kit` (no redeploy needed).
- Not possible in the sandbox (1 CPU, every bash call is a new process, background processes die when the call returns, a call stops at 300 s): keeping the TTS models loaded between `CONTINUE` calls and rendering in the background. The substitutes are the thread fix, the bigger budget, the worker pool and `run_all.sh`.

## Update 3.9.0 (MCP prompt)

The MCP prompt `lesson_video_with_voice` (`supabase/functions/mcp/prompts.ts`; arguments `lesson`, `audio_layout`, `language`) drives the external voice-over flow: voice scripts of all parts first, then one `voice="external"` render per part and `concat.sh`. The tool and the render kit are unchanged.
