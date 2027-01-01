# Notes

## Password-protected quizzes (migration `20261118120000_quiz_questions_private.sql`)

**Deploy order.** Apply the migration and deploy the matching code together.
The previous front-end still selects `quizzes.data`, which browsers can no
longer read, so quizzes would stop loading if the migration lands first. To
roll back, restore the old column grant on `public.quizzes` (including `data`)
and redeploy the previous code; the new RPCs are harmless to leave in place.

**What changed**
- Browsers cannot read `quizzes.data`. `quiz_public` returns only `meta` and
  `stats` for a protected quiz. The questions come from `unlock_quiz(quiz_id,
  password)` after the server verifies the password. Lessons already worked
  this way.
- `verify_quiz_password` keeps its old contract (returns the stored value, or
  NULL). It is now rate limited like `unlock_quiz`.
- Anything that reads `quizzes` with the **anon** key must read `quiz_public`
  instead. Service-role code (edge functions, `api/*` with the service key)
  is unaffected, and the MCP function already skips protected quizzes.
- New columns on `quizzes` are private to browsers by default. Add them to the
  `GRANT SELECT (...)` list and to the `quiz_public` view if the browser needs
  them.

**Rate limits** (constants in `_quiz_pw_check`): 8 wrong guesses per client
(IP) per quiz per 10 minutes, and 150 wrong guesses per quiz overall per 10
minutes. The client key comes from `cf-connecting-ip`, `x-real-ip`, or the last
`X-Forwarded-For` hop. The per-quiz ceiling is the backstop if that header can
be spoofed. Trade-off: a determined attacker can burn the 150 per-quiz guesses
and make real students wait up to 10 minutes. Raise the ceiling if that
happens. Attempts are stored (hashed client key) in `quiz_password_attempts`,
trimmed after a day. To unlock someone manually:
`delete from quiz_password_attempts where quiz_id = '<id>';`

**Behaviour changes to expect**
- A protected quiz now asks for the password wherever its questions are needed
  (quiz page, download, copy). Copying a whole folder skips protected quizzes
  unless they were already unlocked in that tab.
- "Ask the assistant", embedded lesson quizzes and the Telegram bot never read
  protected questions, even after the user unlocks the quiz.
- Admins edit a quiz through the `get-quiz` admin action (no password needed).
  The password is never returned, only whether one is set.
- Unlocked questions are kept in the tab's `sessionStorage` so the quiz and
  result pages don't re-ask.
- A short title, description and question count of a protected quiz are still
  public (cards, link previews). Only the questions are hidden.

**Styles & known limits**
- Download password prompt styles live in
  `public/src/components/download-quiz-modal/download-quiz-modal.css` (included
  in `scripts/build-web.mjs` shared CSS bundle). Quiz-page prompt styles
  (`dialog.quiz-password-dialog`) live in `public/src/features/quiz/quiz.css`.
- Passwords are still unsalted SHA-256 in the database. That only matters if
  the database itself leaks. Salted hashing would be a separate change.
- A downloaded protected quiz file embeds the stored hash so it stays
  protected offline. Someone who already unlocked it holds the questions.

## Vercel Hobby plan: 12 serverless functions

The project is at the 12-function limit for Node.js serverless functions under
`api/` (underscore-prefixed files/folders are helpers and are not deployed as
functions):

1. `api/admin.js` (also serves `/api/admin-control`, `/api/admin-stats`, and purge-drafts cron)
2. `api/ai-agent/bot.js`
3. `api/ai-agent/chat.js` (also serves `/api/ai-agent/usage` via rewrite to `?action=usage`)
4. `api/auth.js`
5. `api/college-quiz.js` (also serves `/api/colleges`, `/api/delete-quiz`, `/api/reports`)
6. `api/og.js` (Node.js runtime — `@vercel/og` exceeds the 1 MB Edge size limit on Hobby)
7. `api/render-course.js` (also serves `/lesson/:id`, `/notebook/:id`, `/course/:full`)
8. `api/render-profile.js` (serves `/@:handle`)
9. `api/render-quiz.js` (serves `/quiz/:id`, `/q/:id`)
10. `api/seo.js` (also serves sitemap, RSS/JSON feeds, `llms-full.txt`, IndexNow key, SEO cron)
11. `api/upload-quiz.js`
12. `api/user-profile.js` (also serves `/api/user-profile/identify`, `/api/user-profile/sync-progress`)

There is **1 Edge function**: `api/render-ai-agent.js` (`export const config = { runtime: "edge" }`), which serves `/ai-agent` and `/my-content/ai-agent`. It does not count toward the 12 Node.js function limit. It fetches the site's own home page and swaps in the agent's title, description, and thumbnail.

`/api/youtube` and `/api/mcp` are rewritten in `vercel.json` to Supabase Edge Functions (`youtube`, `mcp`).

Before adding any new file under `api/`, make it Edge, put it in a Supabase Edge Function, or merge it into an existing handler.

## Distributed rate limiting (`api/_rateLimit.js`)

- `isRateLimitedAsync(key, limit, windowMs)` uses the Upstash Redis REST API (`INCR` + `PEXPIRE` via `/pipeline`, 1.5 s timeout) when both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set.
- When either variable is missing or Upstash is unreachable, it falls back gracefully to the per-instance in-memory sliding-window `isRateLimited()` Map (with expired-key pruning at 500 entries) and logs a single warning in production.
- Callers currently using `isRateLimitedAsync(...)`:
  - `api/auth.js`
  - `api/college-quiz.js`
  - `api/user-profile.js`
  - `api/_analytics.js`
  - `api/_studentActions.js`
  - `api/ai-agent/chat.js`
  - `api/ai-agent/_mcpProxy.js`
  - `api/_admin/stats.js`
- Confirmed via `vercel env ls production`: neither `UPSTASH_REDIS_REST_URL` nor
  `UPSTASH_REDIS_REST_TOKEN` is currently set in Vercel production (so
  production uses the per-instance in-memory fallback). Both are also empty in
  `.env.example`.

## محتواي naming cleanup

The local collection is "user content" (quizzes, lessons, notebooks, folders,
courses), not "user quizzes". Renamed:

| Before | After |
|---|---|
| `user-quiz-card.js` | `user-content-card.js` |
| `user-quizzes-folders.js` | `user-content-folders.js` |
| `user-quizzes-view.js` | `user-content-view.js` |
| `user-quizzes-trash.js`, `-trash-panel.js/.css` | `user-content-trash*.js/.css` |
| `copy-to-my-quizzes.js` | `copy-to-my-content.js` |
| `renderUserQuizzesView`, `readUserQuizzes`, `saveUserQuizzes`, ... | `...UserContent...` |
| `.user-quizzes-container`, `.user-quiz-select-checkbox`, `data-user-quizzes-card`, ... | `.user-content-*`, `data-user-content-card` |
| `createUserQuizCard`, `showUserQuizActionsOverlay`, `closeUserQuizContextMenu`, ... | `...UserContent...` |

The Arabic section name «امتحاناتك» became «محتواي» where it names the section
(buttons, notifications, AI agent actions, the how-to page). Plain uses like
"your exams" (page descriptions, "نتائج امتحاناتك") were left alone.

**Deliberately not renamed** (renaming would orphan data or break old links):
- localStorage keys `user_quizzes`, `user_quizzes_trash`,
  `user_quizzes_trash_retention_days`. Every user's saved content lives there.
  Renaming them needs a one-time migration that copies old to new.
- `search-manager.js` and `user-content-view.js` still accept the old
  section name «امتحاناتك» when matching saved folder titles.
- The legacy `#my-quizzes` route has been removed; use `/my-content` /
  `/#my-content` everywhere (`sign-in-dialog.js` magic-link and OAuth redirects
  now target `/#my-content` — make sure the Supabase Auth redirect allow-list
  includes it).
- Quiz-specific names (`buildUserQuizEntry`, `playUserQuiz`, `quiz.js`,
  `quiz-data-loader.js`, the `data-quiz-id` attribute) stay: those really are
  about quizzes.
- `CHANGELOG.md` history was not rewritten.

Run `npm run docs:check` (and `npm run docs:build` if needed) after editing
guide sources in `docs-src` / `public`.

## No links for local items

Items saved in محتواي exist only in the user's browser, so a link to them is
dead for everyone else. Local items no longer show or hand out a link:
- Quiz info modal: no "رابط الامتحان" row for a local quiz (lesson and notebook
  info modals already did this).
- AI agent "created item" card: the open action is now a button, not an
  `<a href>` that could be copied.
Links remain for published items only.

## SEO/GEO Catalog (`api/_catalog.js`)

In `api/_catalog.js`, `admin_users` has no `updated_at` column (only `handle`,
`display_name`, `created_at` are selected), so profile `lastmod` falls back to
`created_at`. If an `updated_at` column is ever added to `admin_users`, update
that query/mapping in `api/_catalog.js` to get edit-accurate profile freshness
in the sitemap and feed.

## C++ Cloud Runtime Backup (`PISTON_TOKEN`)

In `supabase/functions/cpp-run/providers.ts`, C++ requests try Wandbox first and
fall back to Piston only when `PISTON_TOKEN` is configured (Rust uses Wandbox
only). When `PISTON_TOKEN` is unset, `runProviders()` reports
`Piston: not configured (set PISTON_TOKEN)`.

Confirmed via `supabase secrets list`: `PISTON_TOKEN` is **not set** in
production Supabase secrets. `IP_SALT`, `WANDBOX_COMPILER`, and
`WANDBOX_RUST_COMPILER` are also not set (`cpp-run` falls back to
`SUPABASE_SERVICE_ROLE_KEY`, which is set, and defaults to `gcc-head` /
`rust-1.100.0`).

To configure `PISTON_TOKEN` in Supabase (PowerShell):
```shell
supabase secrets set PISTON_TOKEN="your-piston-token"
```

## Deployed Supabase Edge Functions (confirmed via `supabase functions list`)

All 10 deployed functions are `ACTIVE`:
- `verify_jwt: true`: `cpp-run`
- `verify_jwt: false`: `ai-bot`, `ai-chat`, `ai-usage`, `college-quiz`, `mcp`, `pulse`, `track`, `upload-quiz`, `youtube`

Confirmed via `supabase secrets list` and `vercel env ls production`: for AI
agent platform keys, `AI_AGENT_GOOGLE_KEYS` is set in both Supabase and Vercel;
`AI_AGENT_DEEPSEEK_KEYS`, `AI_AGENT_CLAUDE_KEYS`, and the `AI_AGENT_*_WEEKLY_LIMIT`
overrides are not set in either (default weekly limit applies).

## OCR Space API Keys

1. Required (optional — falls back to client-side `tesseract.js` if unset)
  - **Secret name:** `OCR_SPACE_API_KEY`
  - **Where to get it (free):** https://ocr.space/ocrapi/freekey
    - Enter your email and they send a free API key immediately (no credit card required).

2. Optional
  - **`OCR_SPACE_ENGINE`**: Defaults to `"1"` (OCR.space Engine 1, which supports Arabic `ara`). You don't need to set this unless you want to switch engines.

```bash
supabase secrets set OCR_SPACE_API_KEY=key_1,key_2,key_3
```

If `OCR_SPACE_API_KEY` is not set (or hits its free-tier rate limit / errors), the server returns `503` and the frontend automatically falls back to client-side `tesseract.js` (`ara+eng`) via CDN with no extra setup needed.