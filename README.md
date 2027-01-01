<div align="center" dir="rtl">

<img src="public/assets/images/icon-192.png" alt="شعار منصة امتحانات بصمجي" width="110" />

# منصة امتحانات بصمجي · Basmagi Quiz

**ذاكر صح، واختبر نفسك.** منصة عربية مجانية للامتحانات التفاعلية والدروس ودفاتر البرمجة،<br />مع مساعد ذكاء اصطناعي يساعدك في المذاكرة وإنشاء المحتوى.

**العربية** · [English](README.en.md)

[![الموقع](https://img.shields.io/badge/Live-basmagi--quiz.vercel.app-E0A526?style=for-the-badge&logo=vercel&logoColor=white)](https://basmagi-quiz.vercel.app/)
[![MCP](https://img.shields.io/badge/MCP-Claude%20%7C%20ChatGPT%20%7C%20Gemini-6C47FF?style=for-the-badge)](https://basmagi-quiz.vercel.app/how-to-connect-mcp)

![الإصدار](https://img.shields.io/github/package-json/v/BelalAmrMohamed/Basmagi-Quiz?color=blue)
[![الترخيص: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
![PWA](https://img.shields.io/badge/PWA-offline%20ready-5A0FC8)
[![النجوم](https://img.shields.io/github/stars/BelalAmrMohamed/Basmagi-Quiz?style=social)](https://github.com/BelalAmrMohamed/Basmagi-Quiz/stargazers)

[**جرّب المنصة**](https://basmagi-quiz.vercel.app/) · [**أنشئ امتحاناً**](https://basmagi-quiz.vercel.app/create-quiz) · [**ابدأ البرمجة**](https://basmagi-quiz.vercel.app/notebook/new) · [**أنشئ درساً**](https://basmagi-quiz.vercel.app/create-lesson) · [**الأدلة**](https://basmagi-quiz.vercel.app/docs)

<a href="https://basmagi-quiz.vercel.app/">
  <img src="public/assets/images/thumbnails/thumbnail.png" alt="منصة امتحانات بصمجي: اختبر نفسك في جميع المستويات" width="100%" />
</a>

</div>

<div dir="rtl">

## 👀 نظرة من الداخل

تتكيّف لقطات الشاشة تلقائياً مع الوضع الفاتح أو الداكن في GitHub.

<table>
  <tr>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/about/quiz-dark.webp" />
        <img src="public/assets/images/about/quiz-light.webp" alt="امتحان مع تصحيح فوري وشرح" />
      </picture>
      <br /><b>امتحانات</b> بتصحيح فوري وشرح
    </td>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/about/results-dark.webp" />
        <img src="public/assets/images/about/results-light.webp" alt="صفحة النتائج مع تحليل الدرجات" />
      </picture>
      <br /><b>نتائج</b> توضّح مستواك بالتفصيل
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/about/lesson-dark.webp" />
        <img src="public/assets/images/about/lesson-light.webp" alt="درس تفاعلي مع أسئلة مدمجة" />
      </picture>
      <br /><b>دروس</b> بمعادلات وأسئلة تفاعلية
    </td>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/about/notebook-dark.webp" />
        <img src="public/assets/images/about/notebook-light.webp" alt="دفتر برمجة بنمط MATLAB مع نوافذ الصور ومساحة العمل" />
      </picture>
      <br /><b>دفاتر برمجة</b> تعمل داخل المتصفح
    </td>
  </tr>
</table>

## ✨ المميزات

| | |
|---|---|
| 📝 **امتحانات واختبارات** | أسئلة اختيار من متعدد (إجابة واحدة أو متعددة)، صح/خطأ، أسئلة مقالية، وأسئلة أكمل الفراغ (`complete`) مع شرح وصور وصوت وفيديو، وحفظ التقدّم ومراجعة الأخطاء. |
| 📤 **تصدير بـ 6 صيغ** | تصدير إلى PDF وWord وPowerPoint وHTML وMarkdown أو ملف امتحان قابل لإعادة الاستخدام. |
| 📚 **دروس تفاعلية** | نصوص غنية وMarkdown ومعادلات KaTeX، منظمة حسب الكلية والمادة، مع أسئلة مدمجة، قراءة صوتية (TTS)، علامات مرجعية، فلاش كاردز، وتعليقات. |
| 💻 **دفاتر برمجة** | 4 بيئات تشغيل موحّدة: **MATLAB (MLWeb)** لمعالجة الصور ونوافذ الأشكال، **C++17** (محلياً عبر Wasm-Clang أو سحابياً)، **Python** (Pyodide مع NumPy وMatplotlib وPillow وحزم SciPy/OpenCV/pandas)، و**Rust** (عبر الإنترنت). مع دعم خلايا التحديات ذات التصحيح التلقائي للمخرجات. |
| 👤 **حسابات اختيارية** | حل الامتحانات وتصفّح المحتوى العام **لا يحتاج إلى حساب**. تسجيل الدخول اختياري لمزامنة تقدّمك، المتصدرين، سلاسل الأيام (streaks)، الهدف الأسبوعي، ومتابعة صُنّاع المحتوى. |
| 📱 **تطبيق قابل للتثبيت** | PWA مع دعم العمل دون اتصال لمحتواك المحلي. |
| 🔎 **سهولة الوصول والأرشفة** | صفحات مُولَّدة من الخادم، خرائط مواقع، خلاصات RSS/JSON، ملف `llms.txt`، وصور معاينة ديناميكية (`og`). |

## 🤖 ذاكر وأنشئ محتوى بالذكاء الاصطناعي

<a href="https://basmagi-quiz.vercel.app/how-to-use-ai-agent">
  <img src="public/assets/images/thumbnails/ai-agent-thumbnail.png" alt="مساعد بصمجي الذكي (الباشــمبصمج)" width="100%" />
</a>

- **المساعد الذكي (الباشــمبصمج)**: يدعم **Gemini** و**DeepSeek** و**Claude** مع إمكانية إضافة مفتاح API خاص بك (BYOK) والتبديل بين مفتاحك ومفتاح المنصة، والتحكم في مستوى التفكير (للنماذج الداعمة)، واستخراج النصوص من الصور (OCR عربي وإنجليزي عبر Tesseract.js)، ومهارات وذاكرة ووكلاء فرعيين وإنشاء/تعديل PDF.
- **إضافات البرمجة للمساعد**: تشغيل أكواد **Python** و**MATLAB** و**C++** و**Rust** و**SQL** (SQLite داخل المتصفح)، بالإضافة إلى معاينة آمنة (sandboxed) لملفات HTML/JS.
- **بوت تيليجرام**: متاح عبر [`@basmagi_quiz_bot`](https://t.me/basmagi_quiz_bot) لتصفح المقررات وإنشاء المحتوى والتصدير من الهاتف.
- **اربط مساعدك المفضّل عبر MCP**: أضف خادم MCP إلى Claude أو Gemini أو ChatGPT لتحويل المحاضرات إلى امتحانات ودروس ودفاتر:

```text
https://basmagi-quiz.vercel.app/api/mcp
```

اتبع [دليل الربط خطوة بخطوة](https://basmagi-quiz.vercel.app/how-to-connect-mcp). يمكنك أيضاً تحميل [مهارة تأليف المحتوى](public/assets/downloads/basmagi-authoring.skill).

## 🛠️ التقنيات المستخدمة

![JavaScript](https://img.shields.io/badge/Vanilla%20JS-ES%20modules-F7DF1E?logo=javascript&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-runtimes-3178C6?logo=typescript&logoColor=white)
![esbuild](https://img.shields.io/badge/esbuild-FFCF00?logo=esbuild&logoColor=black)
![Vercel](https://img.shields.io/badge/Vercel-serverless-000000?logo=vercel)
![Supabase](https://img.shields.io/badge/Supabase-database%20%26%20edge-3FCF8E?logo=supabase&logoColor=white)

بدون إطار عمل للواجهة الأمامية: معايير الويب القياسية فقط، مجمّعة عبر esbuild.

## 🚀 التشغيل محلياً

تحتاج إلى **Node.js 22 أو أحدث** ومشروع Supabase خاص بك.

```bash
git clone https://github.com/BelalAmrMohamed/Basmagi-Quiz.git
cd Basmagi-Quiz
npm install
cp .env.example .env.local   # ثم املأ المفاتيح المطلوبة
npm run build:web
npm run dev:vercel
```

<details>
<summary><b>الأوامر المفيدة</b></summary>

| الأمر | الوصف |
|---|---|
| `npm run dev:web` | إعادة بناء حزم الويب تلقائياً عند التعديل |
| `npm run build:runtimes` | إعادة بناء بيئات تشغيل الدفاتر وحزم TipTap (احفظ الناتج في Git) |
| `npm run build:edge` | بناء دوال Supabase Edge Functions |
| `npm run typecheck:runtimes` | فحص أنواع TypeScript لبيئات التشغيل |
| `npm run sidebar:build` / `docs:build` | إعادة توليد القائمة الجانبية وصفحات الأدلة |
| `npm run sync:mcp` | مزامنة قواعد المحتوى مع خادم MCP |
| `npm test` | تشغيل حزمة الاختبارات الكاملة |
| `npm run test:ai-agent` / `test:runtimes` / `og:test` | تشغيل اختبارات المساعد الذكي / الدفاتر / صور المعاينة |
| `npm run check` | فحص القائمة الجانبية والأدلة والاختبارات والبناء |
| `npm run seo:check` | فحص قواعد SEO |
| `npm run release` | تحديث رقم الإصدار وسجل التغييرات وإنشاء وسم (tag) |

</details>

<details>
<summary><b>هيكلة المشروع</b></summary>

```text
api/        دوال Vercel serverless وEdge (المساعد الذكي، صور OG، العرض، SEO، الملفات الشخصية)
public/     الصفحات، الملفات الثابتة، Service Worker، وكود الواجهة (public/src/)
runtimes/   واجهة الدفاتر الموحّدة ومحركات MATLAB وC++ وPython وRust وحزم TipTap
supabase/   الـ Migrations وEdge Functions (AI، MCP، مترجم C++/Rust، YouTube وغيرها)
docs/       التوثيق التقني (الملاحظات، بيئات التشغيل، العمل دون اتصال، مخطط القاعدة)
docs-src/   مصادر صفحات الأدلة
scripts/    أدوات البناء والإصدار والفحوصات
tests/      اختبارات Node.js
```

</details>

**توثيق أعمق:** [خريطة المشروع](PROJECT_STRUCTURE.md) · [بيئات التشغيل](docs/runtimes.md) · [ملاحظات تقنية](docs/NOTES.md) · [العمل دون اتصال](docs/offline.md) · [مخطط قاعدة البيانات](docs/Database-Schema-Context.md) · [سجل التغييرات](CHANGELOG.md)

## 🤝 المساهمة

وجدت خطأً أو لديك فكرة؟ [افتح Issue](https://github.com/BelalAmrMohamed/Basmagi-Quiz/issues) أو أرسل Pull Request. إذا ساعدتك المنصة في مذاكرتك، فإن ⭐ تساعد طلاباً آخرين على اكتشافها.

## 👨‍💻 المطوّر

طُوِّرت بواسطة **[بلال عمرو](https://github.com/BelalAmrMohamed)**، طالب حاسبات وذكاء اصطناعي في مصر. منشورة تحت [رخصة MIT](LICENSE).

</div>

<div align="center">
<br />
<img src="public/assets/images/icon-32.png" alt="" width="24" />
<br />
<sub><b>بصمجي</b> · اختبر أداءك في الامتحانات بجميع المستويات</sub>
</div>
