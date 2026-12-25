# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

## New Features

### AI Agent
* The `view_image` tool is specifically designed to preview PDF files that the **user** attaches directly to the conversation, it is currently not possible to use this same tool to preview a PDF file generated internally by the assistant
* Sometimes the AI Agent creates an empty Plan checklist.
* ![Screenshot](image.png). Fix this error.
* `.ai-agent-plan-card` should support RTL & LTR text.
* Improve the design of `.ai-agent-plan-card`.
* The animation/shimmer on the `.ai-agent-typing-label` is visually buggy, fix it.

CRITICAL ISSUE: I discovered that the AI Agents is missing important tools on some pages, I discovered it by accident while chatting with it on the `/notebook/` page, it wasn't able to use the interactive questions tool with me. That is extremely important to fix, for other tools, too.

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