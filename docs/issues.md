# Project Issues and Follow-up Work

## What is this file
`docs/issues.md` is were I draft my notes/ideas on updated that I'm currently doing, or things I found while testing the pages. These are mostly either fixes or new features ideas. These are drafts that changes constantly, not actual plans that are ready to be implemented. 

Issues in here have to be studies and tested well, then turned into a plan, before actually implementing it.

## Patches

### AI Agent
![Screemshot](image-1.png)

Support text and code files.

### Notebook Page
* The `Clear code cells` doesn't work at all. Pressing it doesn't emtpy all the code cells. What is should do: Delete all the code in all code cells, but keep the cells themselves, so the remaining are the MD cells and emtpy code cells.
* Notebooks that are created by the AI Agent sometimes break for some reason. When I open them, the notebook page shows an error message, I remember it being about the content being corrupt or something similar. But when I download the notebook that was created as JSON, and recreate it myself using the 
* The `Reset to published version` should appear visually disabled when the notebook is already "Published version".

### MATLAB Runtime

#### Bug
![Screenshot](image.png)

When I try to use video code in MATLAB, I see in the browser at the top that the website is accessing the camera, but I'm getting this error in the cell:
```
Camera unavailable (Could not start video source). Using a simulated demo scene instead.
الكاميرا غير متاحة. سيتم استخدام مشهد تجريبي محاكى.
```

And then the demo starts. I don't know the reason.

This may be the cause:
* When I close the camera preview window (i.e., `.mlfw.is-focused.is-video`), the code keeps running and doesn't stop.
* And the camera can't be opened by other apps, even though the preview is closed on the website.
* There appears to be way more bugs similar to this. Like when a user runs this in a cell: `videoinput('winvideo', 1, 'MJPG_640x360');`, The camera gets used by the website even when the cell doesn't even show as running (i.e., there is no "Stop" button).
* Other code snippets could also block the camera for other websites/programs, like this code snippet:
    ```
    Vid=videoinput('winvideo', 1, 'MJPG_640x360');
    preview(Vid)
    i=getsnapshot(Vid);
    imtool(i);
    closepreview
    ```
    Which also doesn't show a "Stop" button after it runs, yet it keeps using the camera after that.

Solution:
* Make sure we free the camera when it's not being used.
* Make sure that closing the video preview automatically stops the running cell.

#### Legacy Code
The `imaqhwinfo` should be updated, since we added actual support of cameras now.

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