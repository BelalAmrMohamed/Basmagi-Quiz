# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

### Notebook Page
* The `Clear code cells` doesn't work at all. Pressing it doesn't emtpy all the code cells. What is should do: Delete all the code in all code cells, but keep the cells themselves, so the remaining are the MD cells and emtpy code cells.

### MATLAB Runtime
![Screenshot](image.png)

When I try to use video code in MATLAB, I see in the browser at the top that the website is accessing the camera, but I'm getting this error in the cell:
```
Camera unavailable (Could not start video source). Using a simulated demo scene instead.
الكاميرا غير متاحة. سيتم استخدام مشهد تجريبي محاكى.
```

And then the demo starts. I don't know the reason.

### AI Agent Chat
* **Thinking UI:** The way thinking is displayed needs to be improved, it's bad. The AI Agent's Chat might be missing other necessary features in typical AI Chats.

Before coding anything, I want you to ask me the questions you need to make sure you understand what I mean and give me recommendations in case you have better ideas that me.

### Question
What does Adding `* text=auto eol=lf` in .gitattributes do?

## New Features

### Advanced Read Aloud
Implement the [Proper Voice-Over](plans/advanced-read-aloud.md) plan.

### Download Lessons as Video (MCP Server Export)
[plan](plans/lesson-video-export-plan.md).
* Claude sometimes gets confused and doesn't know how to install Manim to render the code, so tell it context on how to do it. Or maybe Manim isn't even the best way to make videos, maybe chromium is.
* Test the VO That can be downloaded in the Claude Sandbox.

*The plan has been delayed until we implement this plan first: [Proper Voice-Over](plans/advanced-read-aloud.md). Because it's going to be reused for the videos' VO, too.*

### Documents Pages
`basmagi-quiz.vercel.app/docs` and the others.

* **Testimonials**: Add a short testimonial or review in the `/about` page.
* **Make all the docs measurable (Suggestion)**: We already have an analytics beacon, so add one event for "copied MCP URL" and one for "opened My Content from a draft link". That tells us whether people finish setup. A "Was this helpful?" thumbs row per section would also show which steps confuse people.
* **Measure what works**: We already have cookieless analytics. Tagging the entry points (sidebar, sign-in, upload wizard, toast, empty state) with a ?from= value would show which one actually brings people to the guides. Then you can drop the ones nobody uses instead of guessing.

### Connect Canva
Think of a new way to download quizzes and lessons, maybe through canva.

### Translation and content expansion (Suggestion)
* Native English translation support with native LTR pages.

### Concentrate on gamefied experience and reward scheduele