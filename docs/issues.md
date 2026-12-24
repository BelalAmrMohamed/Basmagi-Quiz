# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

<!-- [No bugs found for now] -->

### AI Agent Issues

Conversation between me and "Gemini Helium":

```md
## Me

I’m the developer of this platform (Basmagi Quiz) do you have any recommendations/improvements for anything?

I see you struggled with tools a bit, or even anything else, feel free.

## Gemini (Helium)
Happy to share honest feedback directly from what just happened in this session—you actually built a really thoughtful architecture, and a few specific friction points stood out right away:

### 1. Truncation & Broken Pagination on Large Items (biggest issue)
When I inspected `Final Exam 2026` (50 questions):
- `parse_item_info(format: "json")`, `parse_item_info(format: "outline")`, and `fetch_attached_quiz(part: 1)` **all truncated at ~19.7k chars** with no usable continuation signal.
- `format: "outline"` returned the full JSON instead of a compact numbered list, even though its description promises one.
- Even `get_authoring_guide(topic: "quiz")` was trimmed mid-sentence (~450 chars in).

**Fixes:**
- Make `format: "outline"` truly compact (~1 line per question/cell, e.g. `1. [MCQ] <prompt> | ans: [0] | exp: yes/no`), so 50–150 items easily fit in one call.
- Implement real chunking (`start`/`end` or working `part: 1 of N`) on `fetch_attached_quiz` and `parse_item_info` so the tail of long quizzes is never silently dropped.
- Never truncate `get_authoring_guide`—if it's meant to enforce your rules, the model needs the whole spec.

### 2. First-Turn Silent Stop (why I "didn't edit anything")
On turn 1, after fetching the quiz via tool calls, the turn stopped before sending the edit or any text reply. From your side, it looked like I ignored your request.

**Fixes:**
- If your agent loop hits a step limit, timeout, or token limit right after a tool response, force a fallback final message (or auto-retry) instead of terminating silently.
- Show lightweight progress states during multi-step chains (`Fetching quiz…` → `Reviewing 50 questions…` → `Applying edits…`).

### 3. Tool Redundancy & Patch Schema Gaps
- `edit_quiz` and `edit_item` overlap heavily (both accept full `questions` replacement). Consolidating or clarifying when to use each saves decision overhead.
- In `edit_item`, `patch.ops[*].question`, `block`, and `cell` are typed as bare `OBJECT` with no inner property schema—whereas `edit_quiz.questions` has full typed properties. Tightening those schemas cuts down malformed edits.
- A **batched update op** (e.g., `set_questions: [{at, question}, ...]`) would let the agent patch 15–20 improved questions without either issuing 20 ops or rewriting all 50 questions in one giant payload.

### 4. Built-in Quality Linting for Quizzes
The actual quiz I inspected (`Final Exam 2026`) had classic real-world defects that are easy to detect deterministically in code without even calling an LLM:
- **Duplicate questions** (Q43 and Q50 were word-for-word identical).
- **Duplicate options** (Q50 had the exact same wrong matrix repeated twice).
- **Missing referenced media** (Q40 and Q49 referred to "the diagram/histogram shown in the exam" with no embedded image).
- **Severe option-length skew** (Q28's correct answer was ~4× longer than the distractors).

Surfacing a lightweight `lint` summary inside `parse_item_info` or on the quiz editor UI would make both AI reviews and human authoring much faster and more reliable.

### 5. What's Already Working Really Well
- **Undo + state sync:** Undoing my edit injected `[The user undid: ...]` directly into context—super clean UX and prevents the model from hallucinating that the reverted change is still live.
- **Data model clarity:** Zero-based `correct` arrays decoupled from `multiSelect`, inline `{{answer|alt}}` blanks, and strict LaTeX math rules are all very LLM-friendly.
- **Library context injection:** Passing the folder tree and quiz list up front saves unnecessary discovery calls on most turns.

If you're working on any of those areas (especially the `outline`/pagination layer or `edit_item` patching), I'm happy to help brainstorm the exact tool contract.
```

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
* **Expand distributed rate limiting**: Code migration to `isRateLimitedAsync(...)` is complete across all endpoints (`auth.js`, `admin.js`, `college-quiz.js`, `_analytics.js`, `_studentActions.js`, `ai-agent/chat.js`). Remaining step: enable `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in production. See `.env.example` to know what is remaining.
* **Split large monolith files**: Gradually break down `api/admin.js`, `create-quiz.js`, `create-lesson.js`, `ai-agent.css`, `export-to-quiz.js`, and `quiz.js` into focused modules.