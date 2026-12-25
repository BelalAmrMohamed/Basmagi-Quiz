# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

## New Features

### AI Agent
* **Viewing Images**: The UI of viewing images should be redesigned: ![screenshot 1](image.png), ![screenshot 2](image-1.png).

**Bugs and gaps**
- The create-quiz and create-lesson pages don't offer sub-agents or `view_image`.
- Sub-agents on the notebook page can't use the notebook's own read tools, so they can't inspect cells.
- Reloading mid-run shows a sub-agent as interrupted and loses its tool calls.
- Sub-agent steps count toward the same per-message step cap, so several parallel ones could use it up.

**New features**
- A stop button on each sub-agent card, so one stuck task doesn't force you to stop the whole reply.
- `view_image` for PDF pages, which would help with scanned lectures and past exams.

**Improvements**
- Show the current step in the collapsed sub-agent header, such as "Searching the library…".
- Show retries on the card too, so a "model unavailable" delay inside a sub-agent doesn't look like a freeze.

**UI/UX**
- In your second screenshot, the "تم تنفيذ أداة واحدة" pill also looks off-centre.
- Collapse older answered question cards automatically and keep the latest one open. You'd still see every option on expanding, and long chats would be easier to scan.
- The bright lime scrollbars in the sidebar stand out more than the content, so I'd tone them down.

### Notebook Page
Plot and Imhist and other windows don't get all the features other windows get, see `public\src\features\notebook\image-tool-window.css` and the other related files.

### Documents Pages
`basmagi-quiz.vercel.app/docs` and the others.

* **Testimonials**: Add a short testimonial or review in the `/about` page.
* **Make all the docs measurable (Suggestion)**: We already have an analytics beacon, so add one event for "copied MCP URL" and one for "opened My Content from a draft link". That tells us whether people finish setup. A "Was this helpful?" thumbs row per section would also show which steps confuse people.
* **Measure what works**: We already have cookieless analytics. Tagging the entry points (sidebar, sign-in, upload wizard, toast, empty state) with a ?from= value would show which one actually brings people to the guides. Then you can drop the ones nobody uses instead of guessing.

### Connect Canva
Think of a new way to download quizzes and lessons, maybe through canva.

### Translation and content expansion (Suggestion)
* Implement English translation with Native RTL support. For all pages and for the AI Agent.

### Concentrate on gamefied experience and reward scheduele

### Remaining Tech Debt & Hardening
* **Expand distributed rate limiting**: Code migration to `isRateLimitedAsync(...)` is complete across all endpoints (`auth.js`, `admin.js`, `college-quiz.js`, `_analytics.js`, `_studentActions.js`, `user-profile.js`, `ai-agent/chat.js`). Remaining step: enable `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in production. See `.env.example` to know what is remaining.
* **Split large monolith files**: Gradually break down `create-quiz.js`, `create-lesson.js`, `ai-agent.css`, `export-to-quiz.js`, and `quiz.js` into focused modules.