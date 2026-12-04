# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

### AI Agent Chat
* **Thinking UI:** The way thinking is displayed needs to be improved, it's bad. The AI Agent's Chat might be missing other necessary features in typical AI Chats.

Before coding anything, I want you to ask me the questions you need to make sure you understand what I mean and give me recommendations in case you have better ideas that me.

### Question
What does Adding `* text=auto eol=lf` in .gitattributes do?

## New Features

### Result Pages

#### Videos (Easy to make and are an intersting idea)
* Add a result-page feature that displays themed meme videos based on the user’s degree or score.
* Suggested themes include:
  * دعوية
  * إسلامية
  * قرآن
  * ميمز تشجيع سلبية
  * ميمز تشجيع إيجابية
* Some vidoes will be displayed based on the percentage of the result.

### `public\about.html` Page

#### Redesign
Redesign the whole page:
* Journey style page with different scroll effects for each different sections.
* Natural Scrolling smoothness, don't make it too smooth like how typical AI-made scroll effects look. See standards, or search.
* It should use its own CSS styling instead of importing from the main page or other pages.
* It sill should be resposive to the themes of the platform, even if new themes get added.
* It shouldn't use the shared animations, it should get its own animations (or no animations).
* It lacks images or visual elements. Tell me what you need to add.

#### Suggestions
* Add a short testimonial or review.
* **Make all the docs measurable.** We already have an analytics beacon, so add one event for "copied MCP URL" and one for "opened My Content from a draft link". That tells us whether people finish setup. A "Was this helpful?" thumbs row per section would also show which steps confuse people.

#### Measure what works. 

We already have cookieless analytics. Tagging the entry points (sidebar, sign-in, upload wizard, toast, empty state) with a ?from= value would show which one actually brings people to the guides. Then you can drop the ones nobody uses instead of guessing.

### Connect Canva
Think of a new way to download quizzes and lessons, maybe through canva.

### Download Lessons as Video (MCP Server Export)
[plan](plans/lesson-video-export-plan.md).
* Claude sometimes gets confused and doesn't know how to install Manim to render the code, so tell it context on how to do it. Or maybe Manim isn't even the best way to make videos, maybe chromium is.
* Test the VO That can be downloaded in the Claude Sandbox.

*The plan has been delayed until we implement this plan first: [Proper Voice-Over](plans/advanced-read-aloud.md). Because it's going to be reused for the videos' VO, too.*

### Translation and content expansion (Suggestion)
* Native English translation support with native LTR pages.

## Suggestions

### Public profile for all users (Suggestion)
* Public profile for all users, so all users get a public `/@userName` instead of a localOnly `/profile`.
* That profile would be public for everyone.
* The local `المتصدرين` leaderboard (i.e., `#localLeaderboardCard`) will be replaced with a real leaderboard: Shows the top 10 students.
* That would replace all the localStorage data storing and make everything on the server.
* We must plan carefully how to save space as much as possible before we do this. 

Why I didn't do this earier.

## Sign in Risks: After the multi device account support and the accound switcher 
- **Browser flows untested:** I didn't run OTP or OAuth sign-in, switching, or add-account in a browser, so try those first. The switcher UI and `devices.js` were only syntax-checked.
- **No per-device Supabase revoke:** Supabase has no API to revoke a single device's session. Revoking one device blocks its admin tokens, but its Supabase refresh token stays alive until that device signs out locally. "Sign out all other devices" does end the others' Supabase sessions.
- **Active account is browser-wide:** Supabase keeps one session per storage key, so switching in one tab makes the other tabs follow and reload.
- **localStorage quota:** per-account state is saved in localStorage. If it doesn't fit, the avatar images are dropped, and if it still fails, the switch aborts without losing anything.
- **Revocation delay:** a revoke made on another server instance can take up to 30 seconds to apply, because of the cache.
- **New redirect:** a developer who opens `/admin` is now sent to `/control`.

### Concentrate on gamefied experience and reward scheduele

### Feature ideas

<!-- - **Follow an admin or course** so students get notified of new uploads. We already have subscriptions and a notification center. -->
- **Achievements timeline** on the profile (level-ups, new badges, with dates). We already create level and badge notifications (for admins/developers), so the data exists.
<!-- - **Streak and weekly goal** with a gentle reminder. This fits the "gamified experience and reward schedule" note in `docs/issues.md`. -->
- **Profile privacy options** for admins: hide points, hide heatmap.
<!-- - **Export or import my progress** as a file. It's cheap insurance for users without accounts, since their progress is only in one browser's localStorage today. -->
- **"Verified creator" stats** for admins: views per lesson, completion rate, most reported questions. Much of this data is already collected.