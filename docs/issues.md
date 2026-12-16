# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

[No bugs found for now]

## New Features


### AI Agent

#### Create File
* Allow the AI Agent to create all types of text files: `.txt`, `.md`, `.js`, `.py`, `.m`, `.html`, etc... All types of files that could be just text.
* The file is presented as a card at the bottom (like how quizzes, lessons, notebooks are).
* The card has 2 icon buttons: Copy and Download.
* Pressing the card itself allows the user to preview it

#### Create PDF: If possible.
The AI Agent should be able to create PDF files, if that is too hard, see if allowing it to write Markdown then convert it to PDF is possible.

Related Files: 
* `api/ai-agent/`
* `public/src/components/ai-agent/`

### Lesson video (noted, not done)
* The admin dialog keeps Save disabled for an existing video until a video is picked, so changing only the three placements means re-picking it.
* The lesson info dialog waits for all detail requests; one that never settles keeps the creator placeholder (no timeout).

### YouTube pipeline (lesson videos)
**Done (MCP 3.12.0, kit in `scripts/video-kit`):** code scenes with blank lines no longer crash the renderer · default `writing` is `highlight` · `description.txt` is now title + lesson link + creator link + chapter list · `title.txt` removed · thumbnail redesigned (full title, bracketed part as a gold sub-title, platform name once, nothing cut). Chapter lines start with `* ` as requested; YouTube's docs only promise chapters for `0:00 Title` lines, so if Studio does not show chapters, set `CHAPTER_BULLET = ""` in `youtube.mjs`.

**Open:**
* ~~**About page YouTube area.**~~ Done (see CHANGELOG).
* (old note) **About page YouTube area.** The page already has a small channel card (`@طالب-حاسبات`) in the creator block. Needs: the new channel's URL/handle, then a dedicated section (subscribe button + latest lesson videos, taken from lessons that have a linked video, so no extra YouTube API quota).
* **Skipped from "Add YouTube Video to lesson":** no rate limit (neighbouring admin actions have none); Manim backend has no countdown.
* ~~**"Add YouTube Video to lesson" (admins).**~~ Done as `set-lesson-video`. (old note) Needs: migration `lessons.youtube_url text null` (+ `lesson_public` view), a new admin action `set-lesson-youtube` `{id, url, info, top, bottom}` that validates the link (existing `youtube-rules` + `/api/youtube?action=video`), stores `youtube_url` when "Add to the lesson information" is ticked, and inserts a `media` video block at the top / bottom of the content for the other two boxes (idempotent, so ticking twice does not duplicate), an audit-log entry, the row in the lesson info modal, and the entry point (item ⋮ menu + lesson page for admins).
* **Auto-sync audio with the script (instead of asking for `part1.json` / `.srt`).** Idea: in the kit, run a small offline ASR (sherpa-onnx, already pinned to 1.12.40) on `part1.mp3`, align the recognised words to the script words (monotone DP, anchored per segment so errors never accumulate like in the Colab notebook), write the same word timings `external.py` already reads, and keep asking the user for the files when alignment confidence is low. Open questions: the sandbox only reaches GitHub/PyPI, so the model must be a GitHub release asset; Arabic accuracy of the tiny/base models; run time on the sandbox CPU. Worth a spike before committing.

### Documents Pages
`basmagi-quiz.vercel.app/docs` and the others.

* **Testimonials**: Add a short testimonial or review in the `/about` page.
* **Make all the docs measurable (Suggestion)**: We already have an analytics beacon, so add one event for "copied MCP URL" and one for "opened My Content from a draft link". That tells us whether people finish setup. A "Was this helpful?" thumbs row per section would also show which steps confuse people.
* **Measure what works**: We already have cookieless analytics. Tagging the entry points (sidebar, sign-in, upload wizard, toast, empty state) with a ?from= value would show which one actually brings people to the guides. Then you can drop the ones nobody uses instead of guessing.

### Connect Canva
Think of a new way to download quizzes and lessons, maybe through canva.

### Translation and content expansion (Suggestion)
* Native English translation support.

### Concentrate on gamefied experience and reward scheduele