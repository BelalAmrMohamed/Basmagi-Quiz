# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

## New Features

### AI Agent Design: Left for a good model like Claude Sonnet 5.6
* The Design of tool use needs to be improved.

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
* **Expand distributed rate limiting**: Code migration to `isRateLimitedAsync(...)` is complete across all endpoints (`auth.js`, `admin.js`, `college-quiz.js`, `_analytics.js`, `_studentActions.js`, `user-profile.js`, `ai-agent/chat.js`). Remaining step: enable `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in production. See `.env.example` to know what is remaining.
* **Split large monolith files**: Gradually break down `create-quiz.js`, `create-lesson.js`, `ai-agent.css`, `export-to-quiz.js`, and `quiz.js` into focused modules.

## Prompt
You are continuing work on the Basmagi Exams Platform AI Agent (`api/ai-agent/` and `public/src/components/ai-agent/`). Recent changes already added:
- Custom MCP Servers proxy & client store (`api/ai-agent/_mcpProxy.js`, `public/src/components/ai-agent/core/mcp-store.js`)
- Skills parser & IndexedDB store (`public/src/components/ai-agent/core/skill-parser.js`, `public/src/components/ai-agent/core/skills-store.js`) with `load_skill`, `read_skill_resource`, and `create_skill`
- Plugins & Skills UI (`public/src/components/ai-agent/ai-agent-plugins.js`)
- Interactive `ask_user` question card (`public/src/components/ai-agent/components/ask-user-card.js`)
- Rich tooltips for `/commands` and `/skills` (`public/src/components/ai-agent/ai-agent-message-tokens.js`)
- Collapsible tool-group accordion & tool cards (`public/src/components/ai-agent/components/tool-group.js`, `public/src/components/ai-agent/components/tool-call-card.js`)
- Result cards (`public/src/components/ai-agent/ai-agent-result-cards.js`) and chat shell (`public/src/components/ai-agent/ai-agent-chat.js`, `public/src/components/ai-agent/ai-agent.js`, `public/src/components/ai-agent/ai-agent.css`)

Please implement the following improvements and verify with the relevant `node --test` files (keep changes minimal and aligned with existing repo conventions):

1. **Paginate the Interactive Questions Tool (`ask_user`)**
   - In `public/src/components/ai-agent/components/ask-user-card.js` (and `ai-agent.css`), display questions **one at a time** (stepper/pagination) instead of stacking all questions vertically.
   - Add Next / Back navigation buttons and a step indicator (e.g. `1 / 3`), preserving answers when navigating between questions, and show the Submit button on the last question (with Skip still available).
   - Bonus fix spotted in screenshot 1: render Markdown/LaTeX inside question prompts and option labels (currently `O(\log n)` shows as raw text), and ensure the card stays fully visible above the composer.
   - Reference screenshots: `image-3.png` (current), `image-4.png` (Claude.ai target).

2. **Add `edit_skill` Tool + Skill Result Card**
   - Right now the model calls `create_skill` when editing an existing skill (`load_skill` -> `create_skill`). Add a dedicated `edit_skill` tool (schema in `api/ai-agent/_tools.js`, register in `api/ai-agent/chat.js`, `core/tool-meta.js`, `ai-agent-page-tools.js`, handler in `core/skills-store.js`) so creating and updating skills are distinct and clean.
   - When `create_skill` or `edit_skill` succeeds, emit a platform result card (in `ai-agent-result-cards.js` / `skills-store.js`) at the bottom of the assistant response—just like created quizzes, notebooks, and PDFs—with a button to open that skill's detail view directly in the **الإضافات والمهارات** panel (`openPluginsView` in `ai-agent.js`).
   - Reference screenshot: `image-2.png`.

3. **Make `/command` and `/skill` Tooltips Interactive / Clickable**
   - In `public/src/components/ai-agent/ai-agent-message-tokens.js`, hovering a `/command` or `/skill` token shows a rich tooltip, but it cannot be clicked.
   - Make the tooltip stay open while hovered/focused and clickable (with a clear action/link):
     - For a **skill**: open its full detail page in the **الإضافات والمهارات** panel (showing `SKILL.md` and bundled resources).
     - For a **command / tool**: open a compact popover/modal showing its full description, usage, and parameters.

4. **Include Elapsed Time & Tool Count in `.ai-agent-msg-usage`**
   - In `public/src/components/ai-agent/ai-agent-chat.js` and `core/turn-runner.js`, extend `.ai-agent-msg-usage` so it displays not just tokens (`Tokens: 41K in · 410 out`), but also the total turn duration and number of tools executed (e.g. `Tokens: 41K in · 410 out · 2 tools · 14.2s`).

5. **Improve the Composer More Menu (`.ai-agent-more-btn`) with an `إضافات` Submenu**
   - Add an `إضافات` (Plugins) submenu inside `.ai-agent-more-btn` modeled on Claude.ai's composer menu (`image.png`):
     - Quick search across installed skills & MCP connectors/prompts
     - Sub-entries for **الموصلات (MCP)** and **المهارات (Skills)** with quick toggle/invoke
     - Action at the bottom to open the **الإضافات والمهارات** management panel.

6. **Redesign the `إضافة خادم MCP مخصص` & Connector Pages**
   - Improve the layout and visual polish of the `add-mcp`, `mcp-detail`, and plugins list views in `public/src/components/ai-agent/ai-agent-plugins.js` and `ai-agent.css` (dark & light theme friendly, cleaner cards, clearer spacing/hierarchy, polished Permissions tab with grouped tool categories and inline permission selectors).
   - Reference screenshots: `image-6.png` (Claude.ai Plugins Page), `image-7.png` (Claude.ai Custom Connector Permissions tab).