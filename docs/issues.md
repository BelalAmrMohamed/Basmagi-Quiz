# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

---

## Patches

---

## New Features

### Platform Icon & 3D shape
* Update the platform icon to: `public\assets\images\lesson-icon.svg`.
* Update the 3D element to look like the new icon.

### The AI Agent

#### Done, Not Tested
* **Improve Recommended Actions on Errors**: If the error has "يمكنك أيضًا تجربة نموذج آخر", then the "إعادة المحاولة" shouldn't appear, since it's going to fail again, like this error "وصل مفتاحك إلى حدّه اليومي (Google Gemini). حاول بعد حوالي 3 ساعات. يمكنك أيضًا تجربة نموذج آخر.", the recommended button should be to change the model to a different model.
* **Improve Auto Retry (Related to the issue above)**: When the same error happens, auto retry runs again 3 times. That shouldn't happen, since retrying on a "وصل مفتاحك إلى حدّه اليومي" error will not succeed. Auto Retry is important, specially for Gemini, and even Google uses it for Gemini in its production (e.g., Google Antigravity), so it needs to be solid.
* **Update The "Auto Retry" Label**: From "النموذج غير متاح مؤقتًا، جاري إعادة المحاولة…" to "النموذج غير متاح مؤقتًا، إعادة المحاولة خلال {remaining seconds before the next retry}..."
* **Fix HTML, CSS, & JS File Preview**: When the Agent creates a `.html` file, and the users clicks, the preview that opens on the side renders the it, but it's not interactive (i.e., buttons don't work).
* **Improve Memory and Memory Control for users**: Memory should be Claude.ai-style memory: ![example screenshot](image.png).
* **Code Highlight**: Use the already-existing markdown engine to highlight code files in the `ai-preview-pane`, you can improve-extend the markdown engine itself if needed. The markdown engine offers code highlighting with line numbering for a lot of coding languages, so we don't need to reimplement a different highlight engine. Also, use it for the `.ai-agent-code-run`.
* **Redesign Code Run Tools**: Improve the design of `.ai-agent-code-run`, make it like Claude Code.
* **Improve Thinking & Tool Usage UI**: This is a good example from Gemini ![screenshot](image-1.png), where model thinking + tool usage are both minimized under one seemless retractable & extendable "Thinking".

---

* **Thinking/Activity Indicator**: Implement a 3D loading animation for the AI Agent using the already designed 3D element `public/src/features/home/header-brain.js`, but use different movement compilation for it in the loading (rotate, levitate, flip, effects, etc).
* **Plugins**:
  * Custom and default plugins should have 3 states: Not Installed, Installed, Enabled.
  * Installing a plugin makes it appear in the "الموصلات" submenu in the More Menu `.ai-agent-more-btn`.
  * Enabling it, activates its sign-in/authintication (if it the connector requires so) and makes it usable by the Agent. 
  * Redesign the "الإضافات والمهارات" page accordingly. If you have other recommendations, feel free to tell me.
* **Improve the More Menu `.ai-agent-more-btn`**:
  * Label the built-in skills.
  * Change the label of the submenu from "الملفات" to "ملفات الموصلات".
  * Make the custom skills (from the custom connectors) under one submenu, like the "ملفات الموصلات" submenu.
  * Add a button to view memory in settings "الذاكرة".
  * Remove the slow and annoying hover transition/effect from buttons on the submenu, I really dislike slow hover transitions/effects on buttons, make them as fast as programatically possible.

### Notebook Page
* HTML/JS.
* SQL.

### Code runtimes and agent plugins, next release
Done: Python notebook runtime; agent plugins Python, MATLAB and C++. Next: online Rust runtime, HTML/JS preview plugin, SQL (SQLite) plugin. The browser terminal is postponed.

### Rust Runtime (after the first release of code runtimes)
* First version: online only, through `cpp-run` (Wandbox).
* Possible later: a browser option. It works (rustc compiled to WebAssembly: about 58 MB download, 175 MB unpacked) but needs cross-origin isolation headers, has no crates.io, and relies on third-party builds. See github.com/rntz-llm/rust-wasm-serve.

### Why C++ exceptions still run online
Programs using `try` / `catch` / `throw` go to the online compiler even when ⚡ Instant Compiler is downloaded. The downloaded Clang toolchain (wasm-clang) compiles with C++ exceptions disabled, so it rejects such code. The runtime (`runtimes/cpp/src/engine.ts`) detects the "exceptions disabled" error and retries online. A local fix would likely need a newer toolchain with WebAssembly exception handling (not tested).

### 3D Quiz element in the Quiz Page.
* Use `public\assets\images\quiz-icon.svg` for correct calculations to make the 3D Bulb.
* Implement Spacial Effects and animations: 
  * Clicking it.
  * Spamming it.
  * Rotation it (in touch or with mouse cursor).
* Integrate that bulb in the `/quiz` page and in the about page somewhere.

### Documents Pages
`basmagi-quiz.vercel.app/docs` and the others.

* **Testimonials**: Add a short testimonial or review in the `/about` page.
* **Measure what works**: We already have cookieless analytics. Tagging the entry points (sidebar, sign-in, upload wizard, toast, empty state) with a ?from= value would show which one actually brings people to the guides. Then you can drop the ones nobody uses instead of guessing.

### Connect Canva
Think of a new way to download quizzes and lessons, maybe through canva.

### Translation and content expansion (Suggestion)
* Implement English translation with Native RTL support. For all pages and for the AI Agent.

### Concentrate on gamefied experience and reward scheduele

### Remaining Tech Debt & Hardening
* **Expand distributed rate limiting**: Code migration to `isRateLimitedAsync(...)` is complete across all endpoints (`auth.js`, `admin.js`, `college-quiz.js`, `_analytics.js`, `_studentActions.js`, `user-profile.js`, `ai-agent/chat.js`). Remaining step: enable `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in production. See `.env.example` to know what is remaining.

---

## Code Quality
**Split large monolith files**: Gradually break down `create-quiz.js`, `create-lesson.js`, `ai-agent.css`, `ai-agent-chat.js`, `export-to-quiz.js`, and `quiz.js` into focused modules.