# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is a drafting scratchpad for **unverified ideas, rough bug reports, and follow-up work**. Nothing in this file is confirmed or ready to implement as written.

Every item here must be **studied, tested, and turned into an implementation plan** before any code is changed.

For verified technical reference notes, see [`docs/NOTES.md`](NOTES.md). For notebook runtime architecture and status, see [`docs/runtimes.md`](runtimes.md).

---

## Patches

### Tests
Tests are too big, too much, and take too much processing power; they need to be optimized, merged where related, and unnecessary ones removed.

### Lightening Fast Hover
The platform has an annoying issue, where hover has so much delay on so many UI elements and buttons. That makes the platform feel extremely slow. The HIGH PERFORMANCE MODE solved this if the user enables it manually, but the mode also disables most animations, and slow hover remains a problem from the source CSS itself, so it needs to be solved from the CSS itself, not by overriding, but by fixing the CSS code codebase wise, specially the home page (i.e., `index.html`).

---

## New Features

### Quiz 3D Bulb Placement
The title of the quiz is displayed left or right based on the language RTL/LTR. So the 3D quiz bulb should be on the opposite side of it. If the title is long and takes one whole row (like on phones: ![docs/image.png](image.png)), then the bulb should be placed in the middle.

Bulb File: `public\src\features\quiz\quiz-bulb.js`

### 3D Bulbs
* Implement special behavior on spamming for both, each with its own special behavior and/or animation.
* Implement long press behavior, too.
* Allow the user to rotate them with mouse or touch.
* The bulbs: `#headerBulb` and `.header-brain__model`

Related Files: 
* `public\src\features\home\header-brain.js`
* `public\src\features\home\header-bulb.js`

### Grade Essay with "الباشــمبصمج"
Add a new feature in for questions: Where an essay question can allow grading with AI, reading the user's text or an input image, and rating the answer:
* **The `/lesson/` Page**:
    * Call the AI Agent, with the user answer and tell it to rate their answer, since the AI Agent is allowed on the Lesson page.
* **The `/quiz/` Page**: 
    * The AI Agent isn't allowed, so it will only be the platform connecting to the AI model without any user input/prompt, so users don't get to prompt AI to cheat during the exam.
    * The AI only returns `rating` + `explanation`, displayed directly in the quiz page so the user can't prompt the AI.
* **Thinking/Grading Animation**: It must get a special loading animation, use the same 3D brain animation the AI Agent uses `.ai-agent-typing-brain`.

### The AI Agent

#### Done, Not Tested
* **Improve Recommended Actions on Errors**: If the error contains "يمكنك أيضًا تجربة نموذج آخر", then "إعادة المحاولة" shouldn't appear since it will fail again (e.g. "وصل مفتاحك إلى حدّه اليومي (Google Gemini). حاول بعد حوالي 3 ساعات. يمكنك أيضًا تجربة نموذج آخر."). The recommended button should be to switch to a different model.
* **Improve Auto Retry (related to the issue above)**: When the same error happens, auto retry runs again 3 times. Retrying on "وصل مفتاحك إلى حدّه اليومي" will not succeed. Auto Retry is important (especially for Gemini) and needs to be solid.
* **Update The "Auto Retry" Label**: At first, it displays the remaining seconds as numbers:`النموذج غير متاح مؤقتًا، إعادة المحاولة خلال 5 ثوانٍ...`, then at the end it displays it as text: `النموذج غير متاح مؤقتًا، إعادة المحاولة خلال ثانيتين...`. It should be consistent: Numbers only.

### Notebook Page
* HTML/JS notebook runtime idea.
* SQL notebook runtime idea.

### Code Runtimes & Plugins — Future Ideas
* **Browser terminal**: Postponed.
* **Rust browser-Wasm option (later)**: Investigate compiling Rust locally in the browser instead of online-only via Wandbox (see [`docs/runtimes.md`](runtimes.md) for the current implementation and trade-offs).
* **Local C++ exception support**: Investigate upgrading the local `wasm-clang` toolchain to one with WebAssembly exception handling so `try` / `catch` / `throw` run offline (see [`docs/runtimes.md`](runtimes.md)).

### Documents Pages
`basmagi-quiz.vercel.app/docs` and the other guides.

* **Testimonials**: Add a short testimonial or review in the `/about` page. Random users should be able to write testimonials: Name (Optional) & Message. They get reviewed by developers before they appear on the page.
* **Measure what works**: We already have cookieless analytics. Tagging entry points (sidebar, sign-in, upload wizard, toast, empty state) with a `?from=` value would show which ones actually bring people to the guides, so unused ones can be dropped.

### Connect Canva
Think of a new way to download quizzes and lessons, maybe through Canva.

### Translation and Content Expansion (Suggestion)
* Implement English translation with native RTL support across all pages and the AI Agent.

### Gamified Experience & Reward Schedule
Concentrate on the gamified experience and reward schedule.

### Remaining Tech Debt & Hardening
* **Enable distributed rate limiting in production**: Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in production (see `.env.example` and [`docs/NOTES.md`](NOTES.md)).

---

## Code Quality
* **Split large monolith files**: Gradually break down `create-quiz.js`, `create-lesson.js`, `ai-agent.css`, `ai-agent-chat.js`, `export-to-quiz.js`, and `quiz.js` into focused modules.
* **Extract AI model picker out of `rich-input.js`**: `public/src/shared/rich-input/rich-input.js` is over 1,000 lines and owns both the TipTap/ProseMirror editor and the model/provider/effort/usage menu UI. Move the menu into `public/src/shared/rich-input/model-menu.js` so `rich-input.js` stays focused and easier to test.
