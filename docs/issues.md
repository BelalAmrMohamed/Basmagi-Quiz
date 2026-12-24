# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

[No bugs found for now]

## New Features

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

### Remaining Tech Debt & Hardening
* **Monitor & tighten enforced CSP**: Watch browser console/network logs after deploying `Content-Security-Policy` in `vercel.json` (especially PDF/PPTX export, AI Agent, YouTube/Drive embeds, and notebook runtimes) and tighten `'unsafe-inline'`/`'unsafe-eval'` where feasible.
* **Expand distributed rate limiting**: Enable `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in production, then migrate remaining `isRateLimited(...)` call sites (`admin.js`, `college-quiz.js`, `_analytics.js`, `_studentActions.js`, `chat.js`) to `isRateLimitedAsync(...)`.
* **Broader XSS sink review**: Continue auditing remaining `.innerHTML` assignments outside `markdown.js` (e.g., admin, quiz/lesson renderers, comments).
* **Split large monolith files**: Gradually break down `api/admin.js`, `create-quiz.js`, `create-lesson.js`, `ai-agent.css`, `export-to-quiz.js`, and `quiz.js` into focused modules.