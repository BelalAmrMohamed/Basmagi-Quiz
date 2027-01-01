// public/src/features/documents/docs-nav.js
// Single source of truth for the documentation navigation. Used by the
// sidebar (documents-shell.js) and by the page generator (scripts/build-docs.mjs)
// so the group labels, order and page titles never drift apart.
//
// Groups follow the reader's journey: Start → Create → Connect AI → Legal.
// /docs is the hub: it lists the guides by audience (docs-src/pages/docs.html) and is not part of GUIDE_ORDER.

export const DOCS_GROUPS = [
  {
    id: "start",
    label: "ابدأ من هنا",
    links: [
      { href: "/docs", label: "الأدلة والمساعدة", icon: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>` },
      { href: "/about", label: "عن المنصة", icon: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>` },
    ],
  },
  {
    id: "create",
    label: "الإنشاء والنشر",
    links: [
      { href: "/how-to-create-content", label: "إنشاء محتوى", icon: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/><path d="m15 5 3 3"/></svg>` },
      { href: "/how-to-upload-content", label: "رفع محتوى", icon: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>` },
    ],
  },
  {
    id: "ai",
    label: "الذكاء الاصطناعي",
    links: [
      { href: "/how-to-connect-mcp", label: "ربط Claude / ChatGPT", icon: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>` },
      { href: "/how-to-use-ai-agent", label: "الباشــمبصمج", icon: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/></svg>` },
    ],
  },
  {
    id: "legal",
    label: "قانوني",
    links: [
      { href: "/privacy-policy", label: "سياسة الخصوصية", icon: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/></svg>` },
      { href: "/terms-of-service", label: "شروط الخدمة", icon: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>` },
    ],
  },
];

export const DOCS_LINKS = DOCS_GROUPS.flatMap((group) => group.links);

/** Reading order of the how-to guides (used for the "next guide" footer link). */
export const GUIDE_ORDER = [
  "/how-to-create-content",
  "/how-to-upload-content",
  "/how-to-connect-mcp",
  "/how-to-use-ai-agent",
];

/** Important sections per page, listed in the docs top bar. */
export const DOCS_SECTIONS = {
  "/about": [
    ["#origin-heading", "البداية"],
    ["#tour-heading", "من الداخل"],
    ["#stats-heading", "المنصة بالأرقام"],
    ["#stack-heading", "كيف بُنيت"],
    ["#creator-heading", "الشخص خلف بصمجي"],
  ],
  "/how-to-create-content": [
    ["#s1", "ما هو المحتوى المتاح على المنصة؟"],
    ["#s2", "الطريقة الأولى: الإنشاء اليدوي"],
    ["#s3", "الطريقة الثانية: نسخ الأوامر الجاهزة (Prompt Templates)"],
    ["#s4", "الطريقة الثالثة: المساعد الذكي المدمج (الباشــمبصمج)"],
    ["#s5", "الطريقة الرابعة: الربط عبر خادم الـ MCP Server"],
    ["#s6", "أنواع المحتوى والروابط المباشرة"],
  ],
  "/how-to-upload-content": [
    ["#s1", "تقديم طلب إشراف وتسجيل الدخول"],
    ["#s2", "طريقة رفع المحتوى والمجلدات"],
    ["#s3", "طريقة رفع مواد دراسية جديدة"],
    ["#s4", "التحقق من سلامة الرفع ونشره"],
  ],
  "/how-to-connect-mcp": [
    ["#s1", "ما الذي ستحصل عليه؟"],
    ["#claude", "الربط مع Claude"],
    ["#chatgpt", "الربط مع ChatGPT"],
    ["#gemini", "الربط مع Gemini"],
    ["#s5", "جرّب: أنشئ أول امتحان"],
    ["#s6", "التعديل والنسخ"],
    ["#skill", "Skill للحصول على نتيجة أدق"],
    ["#prompts", "قوالب جاهزة"],
    ["#s8", "حل المشكلات الشائعة"],
  ],
  "/how-to-use-ai-agent": [
    ["#s1", "أين تجده وكيف تفتحه"],
    ["#s2", "واجهة النافذة والشريط الجانبي"],
    ["#s3", "القدرات والأدوات داخل «محتواي»"],
    ["#s4", "الإرفاق والاختصارات (@ و / والملفات)"],
    ["#s5", "الإعدادات، حل مشكلة Overloaded، ومفتاح API المجاني"],
    ["#s6", "الباشــمبصمج على تطبيق تيليجرام"],
    ["#s7", "ربط المنصة بـ Claude و ChatGPT و Gemini"],
  ],
  "/privacy-policy": [
    ["#s1", "المعلومات التي نجمعها"],
    ["#s2", "كيف نستخدم معلوماتكم"],
    ["#s3", "مشاركة البيانات والجهات الخارجية"],
    ["#s4", "أمان البيانات"],
    ["#s5", "حقوقكم"],
    ["#s6", "التعديلات على سياسة الخصوصية"],
  ],
  "/terms-of-service": [
    ["#s1", "قبول الشروط"],
    ["#s2", "حسابات المستخدمين وأمنها"],
    ["#s3", "الاستخدام المقبول للمنصة"],
    ["#s4", "الملكية الفكرية"],
    ["#s5", "المحتوى التعليمي وسياسة الإزالة السريعة"],
    ["#s6", "إخلاء المسؤولية"],
    ["#s7", "التعديل على الشروط"],
  ],
};

const CHEVRON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;

/** The docs top bar as HTML. scripts/build-docs.mjs writes it into every doc page; docs-topbar.js wires it up. */
export function docsBarHtml(here) {
  const items = DOCS_LINKS.map(({ href, label }, i) => {
    const sections = DOCS_SECTIONS[href] || [];
    const flyout = sections.length
      ? `<button type="button" class="docs-bar__more" aria-expanded="false" aria-controls="docsBarSub${i}" aria-label="أقسام ${label}">${CHEVRON}</button><div class="docs-bar__flyout" id="docsBarSub${i}">${sections.map(([hash, text]) => `<a href="${href}${hash}">${text}</a>`).join("")}</div>`
      : "";
    const current = href === here ? ' aria-current="page"' : "";
    return `        <li class="docs-bar__item"><a class="docs-bar__link" href="${href}"${current}>${label}</a>${flyout}</li>`;
  });
  return [
    `    <nav class="docs-bar" dir="rtl" aria-label="مستندات المنصة">`,
    `        <button type="button" class="docs-bar__toggle" aria-expanded="false"><span>الأدلة</span>${CHEVRON}</button>`,
    `        <ul class="docs-bar__list">`,
    ...items.map((item) => `    ${item}`),
    `        </ul>`,
    `    </nav>`,
  ].join("\n");
}
