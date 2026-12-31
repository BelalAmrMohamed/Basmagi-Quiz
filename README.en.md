<div align="center">

<img src="public/assets/images/icon-192.png" alt="Basmagi Quiz logo" width="110" />

# منصة امتحانات بصمجي · Basmagi Quiz

**ذاكر صح، واختبر نفسك.** A free, Arabic-first platform for quizzes, lessons and code notebooks,<br />with an AI Agent that helps you study and create.

[العربية](README.md) · **English**

[![Live](https://img.shields.io/badge/Live-basmagi--quiz.vercel.app-E0A526?style=for-the-badge&logo=vercel&logoColor=white)](https://basmagi-quiz.vercel.app/)
[![MCP](https://img.shields.io/badge/MCP-Claude%20%7C%20ChatGPT%20%7C%20Gemini-6C47FF?style=for-the-badge)](https://basmagi-quiz.vercel.app/how-to-connect-mcp)

![Version](https://img.shields.io/github/package-json/v/BelalAmrMohamed/Basmagi-Quiz?color=blue)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
![PWA](https://img.shields.io/badge/PWA-offline%20ready-5A0FC8)
[![Stars](https://img.shields.io/github/stars/BelalAmrMohamed/Basmagi-Quiz?style=social)](https://github.com/BelalAmrMohamed/Basmagi-Quiz/stargazers)

[**Try it**](https://basmagi-quiz.vercel.app/) · [**Create a quiz**](https://basmagi-quiz.vercel.app/create-quiz) · [**Start Coding**](https://basmagi-quiz.vercel.app/notebook/new) · [**Create a lesson**](https://basmagi-quiz.vercel.app/create-lesson) · [**Guides**](https://basmagi-quiz.vercel.app/docs)

<a href="https://basmagi-quiz.vercel.app/">
  <img src="public/assets/images/thumbnails/thumbnail.png" alt="Basmagi Quiz: test yourself at every level" width="100%" />
</a>

</div>

## 👀 A look inside

The screenshots follow your GitHub light or dark theme.

<table>
  <tr>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/about/quiz-dark.webp" />
        <img src="public/assets/images/about/quiz-light.webp" alt="Quiz with instant correction and explanation" />
      </picture>
      <br /><b>Quizzes</b> with instant feedback
    </td>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/about/results-dark.webp" />
        <img src="public/assets/images/about/results-light.webp" alt="Results page with score breakdown" />
      </picture>
      <br /><b>Results</b> that show where you stand
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/about/lesson-dark.webp" />
        <img src="public/assets/images/about/lesson-light.webp" alt="Interactive lesson with embedded questions" />
      </picture>
      <br /><b>Lessons</b> with math and checkpoints
    </td>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/about/notebook-dark.webp" />
        <img src="public/assets/images/about/notebook-light.webp" alt="MATLAB-style notebook with image windows and workspace" />
      </picture>
      <br /><b>Notebooks</b> that run in the browser
    </td>
  </tr>
</table>

## ✨ Features

| | |
|---|---|
| 📝 **Quizzes & exams** | Multiple choice (single or multi-select), true/false, essay, and fill-in-the-blank (`complete`) questions with explanations, images, audio, and video. Save progress and review mistakes. |
| 📤 **Export in 6 formats** | PDF, Word, PowerPoint, HTML, Markdown, or a reusable quiz file. |
| 📚 **Lessons** | Rich text, Markdown and KaTeX math, organized by college and course, with embedded questions, read-aloud (TTS), bookmarks, flashcards, and comments. |
| 💻 **Code notebooks** | Four runtimes sharing one UI: **MATLAB (MLWeb)** with image processing and figure windows, **C++17** (local Wasm-Clang or cloud fallback), **Python** (Pyodide with NumPy, Matplotlib, Pillow, and optional SciPy/OpenCV/pandas/scikit-learn packs), and **Rust** (online). Includes auto-graded challenge cells. |
| 👤 **Optional accounts** | Solving quizzes and reading public content needs **no account**. Signing in syncs progress and unlocks the leaderboard, streaks, weekly goals, and creator follows. |
| 📱 **Installable & offline** | A PWA with offline support for your local content. |
| 🔎 **Easy to find** | Server-rendered pages, sitemaps, RSS/JSON feeds, `llms.txt`, and dynamic Open Graph preview images. |

## 🤖 Study and create with AI

<a href="https://basmagi-quiz.vercel.app/how-to-use-ai-agent">
  <img src="public/assets/images/thumbnails/ai-agent-thumbnail.png" alt="The Basmagi AI agent" width="100%" />
</a>

- **The AI Agent (الباشــمبصمج)**: Supports **Gemini**, **DeepSeek**, and **Claude** with bring-your-own-key (BYOK) and own/platform key switching, thinking levels for supported models, client-side Arabic + English **OCR** (Tesseract.js), skills, memory, sub-agents, and PDF creation/editing.
- **Built-in code plugins**: Run **Python**, **MATLAB**, **C++**, **Rust**, and **SQL** (browser SQLite via `sql.js`), plus a sandboxed HTML/JS preview.
- **Telegram bot**: Available at [`@basmagi_quiz_bot`](https://t.me/basmagi_quiz_bot) to browse courses, create content, and export from your phone.
- **Bring your own assistant (MCP)**: Add the MCP server to Claude, Gemini, or ChatGPT to turn lectures into quizzes, lessons, or notebooks:

```text
https://basmagi-quiz.vercel.app/api/mcp
```

Follow the [step-by-step connection guide](https://basmagi-quiz.vercel.app/how-to-connect-mcp). You can also download the [authoring skill](public/assets/downloads/basmagi-authoring.skill).

## 🛠️ Built with

![JavaScript](https://img.shields.io/badge/Vanilla%20JS-ES%20modules-F7DF1E?logo=javascript&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-runtimes-3178C6?logo=typescript&logoColor=white)
![esbuild](https://img.shields.io/badge/esbuild-FFCF00?logo=esbuild&logoColor=black)
![Vercel](https://img.shields.io/badge/Vercel-serverless-000000?logo=vercel)
![Supabase](https://img.shields.io/badge/Supabase-database%20%26%20edge-3FCF8E?logo=supabase&logoColor=white)

No front-end framework: just web standards, bundled with esbuild.

## 🚀 Run it locally

You need **Node.js 22 or newer** and your own Supabase project.

```bash
git clone https://github.com/BelalAmrMohamed/Basmagi-Quiz.git
cd Basmagi-Quiz
npm install
cp .env.example .env.local   # then fill in your keys
npm run build:web
npm run dev:vercel
```

<details>
<summary><b>Useful scripts</b></summary>

| Command | What it does |
|---|---|
| `npm run dev:web` | Rebuild web bundles on change |
| `npm run build:runtimes` | Rebuild notebook runtimes and TipTap vendor bundles (commit the output) |
| `npm run build:edge` | Build Supabase Edge Functions |
| `npm run typecheck:runtimes` | Type-check the runtimes |
| `npm run sidebar:build` / `docs:build` | Regenerate the sidebar and guide pages |
| `npm run sync:mcp` | Sync content rules with the MCP server |
| `npm test` | Run the full test suite |
| `npm run test:ai-agent` / `test:runtimes` / `og:test` | Run targeted test suites |
| `npm run check` | Verify sidebar, docs, tests, and web build |
| `npm run seo:check` | Check SEO rules |
| `npm run release` | Bump the version, update the changelog, and tag |

</details>

<details>
<summary><b>Project layout</b></summary>

```text
api/        Vercel serverless & Edge endpoints, OG images, AI agent, SEO, profiles
public/     Pages, assets, service worker, and front-end source (public/src/)
runtimes/   Shared notebook UI, MATLAB/C++/Python/Rust engines, and TipTap vendor bundles
supabase/   Migrations and Edge Functions (AI, MCP, C++/Rust runner, YouTube, and more)
docs/       Technical docs (notes, runtimes, offline support, database schema)
docs-src/   Sources of the guide pages
scripts/    Build, release, and check scripts
tests/      Node test suite
```

</details>

**Deeper docs:** [Project map](PROJECT_STRUCTURE.md) · [Notebook runtimes](docs/runtimes.md) · [Technical notes](docs/NOTES.md) · [Offline support](docs/offline.md) · [Database schema](docs/Database-Schema-Context.md) · [Changelog](CHANGELOG.md)

## 🤝 Contributing

Found a bug or have an idea? [Open an issue](https://github.com/BelalAmrMohamed/Basmagi-Quiz/issues) or send a pull request. If Basmagi helped you study, a ⭐ helps other students find it.

## 👨‍💻 Author

Built by **[Belal Amr](https://github.com/BelalAmrMohamed)**, a Computers and AI student in Egypt. Released under the [MIT License](LICENSE).

<div align="center">
<br />
<img src="public/assets/images/icon-32.png" alt="" width="24" />
<br />
<sub><b>بصمجي</b> · اختبر أداءك في الامتحانات بجميع المستويات</sub>
</div>
