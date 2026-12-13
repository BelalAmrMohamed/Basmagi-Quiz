# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

[No bugs found for now]

## New Features

Do these or add them briefly in issues.md in the repo:

* YouTube Integration into the platform:
   * An area for the new YouTube channel in the /about page.
   * A new feature for lessons for admins: "Add YouTube Video to lesson", so admins can add a link of a lesson YouTube video they uploaded to the lesson itself on the platform. Admins get 3 checkbox: "Add to the lesson information", "Add to the top of the lesson", and "Add to the bottom of the lesson". 
   * The platform is already connected to the YouTube API and it's working. It can do all sort of stuff.
* Must be improved: YouTube Thumbnail that is provided by the MCP Server, it's really bad.
* Recommendation (Auto Sync audio with captions; if it's lite): Instead of asking for part1.json or part1.srt from the user, Claude/MCP should sync the audio with the captions it provided the user with. Because that is literally what I do, I generate the audio with Elevenlaps, then sync the audio with the text using a Google Colab Notebook, so if that is lite on Claude, it should do it. with a fallback to asking it from the user.


Tell me any recommendations you have too.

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