# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

### Profile Page Admin Accounts
The profile page (i.e., `/profile` and `/@username`) and the sidebar's profile picture and name (and probably the whole platform) have many bugs and issues related to properly syncing admin and developer accounts. Things like profile picture, profile name, points, uploaded items, etc, aren't syncing properly. Sometimes the same info can display on the page with 2 different values, like the points on the `إجمالي النقاط` and in the `المتصدرين` leaderboard can be different. 

### AI Agent Chat
* **Thinking UI:** The way thinking is displayed needs to be improved, it's bad. The AI Agent's Chat might be missing other necessary features in typical AI Chats.

Before coding anything, I want you to ask me the questions you need to make sure you understand what I mean and give me recommendations in case you have better ideas that me.

### Question
What does Adding `* text=auto eol=lf` in .gitattributes do?

## New Features

### Notebook Page

#### Clear Code Cells
New Feature `Clear Code Cells`: A feature that clears code cells, so after reading the notebook and understanding it, students can clear all the code cells and start writing the code themselves to test their understanding. The current "Reset to published version" feature can still reset it to the published version.

Remove the `notebook_export_file`, it does nothing, it's useless.

### The YouTube Form (I.E., `إضافة فيديو يوتيوب`)

Improve the form: 
* Remove elements from the `لصق رابط` that already appear inside the YouTube iframe itself, like:
  * Channel Link.
  * Video Title
  * Video link (i.e., `فتح على يوتيوب`)
* The `← رجوع` button is too big, make it smaller and move it up in the `yt-modal__header` or in the `yt-modal__tabs`.
* The description should be next to the video instead of under it with a button to toggle it (show/hide).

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

### Public profile for all users
* Public profile for all users, so all users get a public `/@userName` instead of a localOnly `/profile`.
* That profile would be public for everyone.
* The local `المتصدرين` leaderboard (i.e., `#localLeaderboardCard`) will be replaced with a real leaderboard: Shows the top 10 students.
* Sync is really bad between admins' profile and their localStorage.

## Sign in Risks: After the multi device account support and the accound switcher 
- **Browser flows untested:** I didn't run OTP or OAuth sign-in, switching, or add-account in a browser, so try those first. The switcher UI and `devices.js` were only syntax-checked.
- **No per-device Supabase revoke:** Supabase has no API to revoke a single device's session. Revoking one device blocks its admin tokens, but its Supabase refresh token stays alive until that device signs out locally. "Sign out all other devices" does end the others' Supabase sessions.
- **Active account is browser-wide:** Supabase keeps one session per storage key, so switching in one tab makes the other tabs follow and reload.
- **localStorage quota:** per-account state is saved in localStorage. If it doesn't fit, the avatar images are dropped, and if it still fails, the switch aborts without losing anything.
- **Revocation delay:** a revoke made on another server instance can take up to 30 seconds to apply, because of the cache.
- **New redirect:** a developer who opens `/admin` is now sent to `/control`.

### Concentrate on gamefied experience and reward scheduele
