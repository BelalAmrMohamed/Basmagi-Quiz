# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

[No bugs found for now]

### Notebook Page: Annoying UI
* When the user is typing code in a code cell, the `.cell-insert` makes some of the code invisible.
![Screenshot](image.png)
* Same issue but with 

## New Features

### Lesson video (noted, not done)
* The admin dialog keeps Save disabled for an existing video until a video is picked, so changing only the three placements means re-picking it.
* The lesson info dialog waits for all detail requests; one that never settles keeps the creator placeholder (no timeout).

**Open:**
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