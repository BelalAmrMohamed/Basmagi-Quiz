// =============================================================================
// public/src/components/ai-agent/ai-agent-plugins.js
// In-window "Plugins & Skills" hub modeled on Claude.ai's /plugins view:
// - Tabs (المثبّتة / استكشاف / المهارات) + search; every plugin is Not installed -> Installed -> Enabled
// - Add buttons: custom MCP server + upload .skill / SKILL.md
// - Custom MCP Connector wizard with automatic auth discovery (No Auth / API Key / OAuth)
// - Connector detail view: Overview tab + Permissions tab (sorted by Read-only,
//   Write/Edit, Destructive, Other, with per-tool Allow / Ask / Disabled controls)
// - Exposed Prompts listing
// - Skills list, enable/disable toggles, detail preview, and delete
// =============================================================================

import { createConnectorBadge } from "./core/connector-icon.js";
import { parseSkillFile } from "./core/skill-parser.js";
import { CODE_PLUGINS } from "./core/code-plugins.js";
import { isPluginInstalled, isPluginEnabled, setPluginEnabled, setPluginInstalled, pluginDownload } from "./core/code-plugins.js";
import { enableIfReady, renderCodePluginDetail } from "./components/code-plugin-view.js";
import { stateBadge } from "./components/plugin-state.js";
import { installConnector, enableConnector, isConnected } from "./core/connector-lifecycle.js";
import {
  listAllSkills,
  saveCustomSkill,
  setSkillEnabled,
  deleteCustomSkill,
} from "./core/skills-store.js";
import {
  MCP_TOOL_CATEGORIES,
  MCP_PERMISSION_MODES,
  classifyMcpTool,
  listMcpServers,
  setMcpServerEnabled,
  setMcpToolPermission,
  setBulkMcpCategoryPermission,
  getMcpToolPermission,
  deleteMcpServer,
  syncMcpServer,
  slugifyServerName,
  saveMcpServer,
  signOutMcpServer,
  uninstallMcpServer,
  isMcpInstalled,
  isMcpEnabled,
  hasMcpSignIn,
} from "./core/mcp-store.js";

const BACK_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`;
const UPLOAD_ICON = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`;
const PLUG_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/></svg>`;
const SEARCH_ICON = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`;
const SKILL_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>`;
const TRASH_ICON = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;
const REFRESH_ICON = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>`;

const AUTH_LABELS = {
  none: "بدون مصادقة",
  api_key: "مفتاح API / ترويسة",
  oauth: "OAuth (تسجيل دخول مطلوب)",
  unknown: "غير محدد",
};

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return String(url || ""); }
}

export function createPluginsPanel({ onBack, onChanged, target } = {}) {
  const root = document.createElement("div");
  root.className = "ai-agent-plugins";
  root.dir = "rtl";

  let skills = [];
  let servers = listMcpServers();
  let filter = "installed"; // "installed" | "discover" | "skills"
  let query = "";
  let view = "list"; // "list" | "add-mcp" | "skill-detail" | "mcp-detail"
  let selectedSkill = null;
  let selectedServerId = null;
  let codePlugin = { id: "", offer: false };
  let mcpTab = "overview"; // "overview" | "permissions"
  let signInPrompt = null; // { id, needsKey?, needsClientId?, message } — what enabling still needs
  let signInAbort = null;
  let notice = null;

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".skill,.zip,.md,.markdown,text/markdown";
  fileInput.hidden = true;

  // Header
  const header = document.createElement("header");
  header.className = "ai-agent-plugins__header";
  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "ai-agent-plugins__back";
  backBtn.innerHTML = `${BACK_ICON}<span>رجوع</span>`;
  backBtn.addEventListener("click", () => {
    if (view !== "list") {
      view = "list";
      selectedSkill = null;
      selectedServerId = null;
      render();
    } else {
      onBack?.();
    }
  });
  const titleEl = document.createElement("h2");
  titleEl.className = "ai-agent-plugins__title";
  titleEl.textContent = "الإضافات والمهارات";

  const addMcpBtn = document.createElement("button");
  addMcpBtn.type = "button";
  addMcpBtn.className = "ai-agent-plugins__sec-btn";
  addMcpBtn.innerHTML = `${PLUG_ICON}<span>موصّل مخصص</span>`;
  addMcpBtn.addEventListener("click", () => {
    view = "add-mcp";
    render();
  });

  const addSkillBtn = document.createElement("button");
  addSkillBtn.type = "button";
  addSkillBtn.className = "ai-agent-plugins__add-btn";
  addSkillBtn.innerHTML = `${UPLOAD_ICON}<span>رفع مهارة</span>`;
  addSkillBtn.addEventListener("click", () => fileInput.click());

  header.append(backBtn, titleEl, addMcpBtn, addSkillBtn);

  // Toolbar
  const toolbar = document.createElement("div");
  toolbar.className = "ai-agent-plugins__toolbar";
  const searchWrap = document.createElement("div");
  searchWrap.className = "ai-agent-plugins__search-wrap";
  searchWrap.innerHTML = SEARCH_ICON;
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "ai-agent-plugins__search";
  searchInput.placeholder = "ابحث عن موصّل أو مهارة…";
  searchInput.addEventListener("input", () => {
    query = searchInput.value.trim().toLowerCase();
    renderList();
  });
  searchWrap.appendChild(searchInput);

  const pillsWrap = document.createElement("div");
  pillsWrap.className = "ai-agent-plugins__pills";
  const pillDefs = [
    { id: "installed", label: "المثبّتة" },
    { id: "discover", label: "استكشاف" },
    { id: "skills", label: "المهارات" },
  ];
  const pillBtns = pillDefs.map((p) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ai-agent-plugins__pill-btn";
    b.textContent = p.label;
    b.addEventListener("click", () => {
      filter = p.id;
      syncPills();
      renderList();
    });
    pillsWrap.appendChild(b);
    return { id: p.id, el: b };
  });
  function syncPills() {
    for (const p of pillBtns) p.el.classList.toggle("is-active", p.id === filter);
  }
  syncPills();
  toolbar.append(searchWrap, pillsWrap);

  const noticeEl = document.createElement("div");
  noticeEl.className = "ai-agent-plugins__notice";
  noticeEl.hidden = true;

  const content = document.createElement("div");
  content.className = "ai-agent-plugins__content";

  root.append(fileInput, header, toolbar, noticeEl, content);
  root.focusTarget = searchInput;

  function showNotice(kind, text) {
    notice = { kind, text };
    noticeEl.hidden = false;
    noticeEl.dataset.kind = kind;
    noticeEl.textContent = text;
    if (kind === "ok") {
      setTimeout(() => {
        if (notice?.text === text) {
          notice = null;
          noticeEl.hidden = true;
        }
      }, 4500);
    }
  }

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    try {
      const skill = await parseSkillFile(file);
      await saveCustomSkill(skill);
      skills = await listAllSkills();
      onChanged?.();
      showNotice("ok", `تم تثبيت المهارة «${skill.displayName}» بنجاح.`);
      view = "list";
      render();
    } catch (err) {
      showNotice("err", err?.message || "تعذر قراءة ملف المهارة.");
    }
  });

  // ── Add Custom MCP Server Wizard ──────────────────────────────────────────
  function renderAddMcp() {
    toolbar.hidden = true;
    titleEl.textContent = "إضافة خادم MCP مخصص";
    content.innerHTML = "";

    const form = document.createElement("form");
    form.className = "ai-agent-mcp-form";

    const intro = document.createElement("div");
    intro.className = "ai-agent-mcp-form__intro";
    intro.innerHTML = `<span class="ai-agent-plugin-card__icon">${PLUG_ICON}</span><p>اربط المساعد بأدوات خارجية عبر خادم MCP. أضف فقط الخوادم التي تثق بها.</p>`;

    const nameField = document.createElement("label");
    nameField.className = "ai-agent-mcp-form__field";
    nameField.innerHTML = `<span>اسم الموصّل</span>`;
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.required = true;
    nameInput.placeholder = "مثال: My Docs MCP";
    nameField.appendChild(nameInput);

    const urlField = document.createElement("label");
    urlField.className = "ai-agent-mcp-form__field";
    urlField.innerHTML = `<span>رابط خادم MCP (HTTPS)</span>`;
    const urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.dir = "ltr";
    urlInput.required = true;
    urlInput.placeholder = "https://example.com/mcp";
    urlField.appendChild(urlInput);

    const actions = document.createElement("div");
    actions.className = "ai-agent-mcp-form__actions";
    const connectBtn = document.createElement("button");
    connectBtn.type = "submit";
    connectBtn.className = "ai-agent-plugins__add-btn";
    connectBtn.textContent = "تثبيت";
    actions.append(connectBtn);
    const hint = document.createElement("p");
    hint.className = "ai-agent-mcp-hint";
    hint.textContent = "بعد التثبيت اضغط «تفعيل» لتسجيل الدخول (إن لزم) واكتشاف الأدوات.";

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = nameInput.value.trim();
      const url = urlInput.value.trim();
      if (!name || !url) return;
      if (!/^https:\/\//i.test(url)) return showNotice("err", "يُسمح فقط بروابط HTTPS.");
      connectBtn.disabled = true;
      connectBtn.textContent = "جارٍ التثبيت…";
      const draft = { id: `mcp:${Date.now()}`, name, slug: slugifyServerName(name), url, installed: false, enabled: false, tools: [], prompts: [], toolPermissions: {} };
      saveMcpServer(draft);
      await installConnector(draft.id);
      servers = listMcpServers();
      onChanged?.();
      selectedServerId = draft.id;
      mcpTab = "overview";
      view = "mcp-detail";
      render();
    });

    form.append(intro, nameField, urlField, hint, actions);
    content.appendChild(form);
  }

  /** Enable (and sign in) a connector from a click. On a missing key or client ID, its page asks for it. */
  async function turnOn(server, credentials = {}, control) {
    signInPrompt = null;
    signInAbort?.abort();
    signInAbort = new AbortController();
    if (control) control.disabled = true;
    showNotice("warn", "جارٍ الاتصال… أكمل تسجيل الدخول في النافذة الصغيرة إن ظهرت.");
    try {
      const saved = await enableConnector(server.id, { ...credentials, signal: signInAbort.signal });
      showNotice("ok", `تم تفعيل «${saved.name}» (${(saved.tools || []).length} أداة).`);
    } catch (err) {
      signInPrompt = { id: server.id, needsKey: err?.needsKey, needsClientId: err?.needsClientId };
      selectedServerId = server.id;
      mcpTab = "overview";
      view = "mcp-detail";
      showNotice("err", err?.message || "تعذر تفعيل الموصّل.");
    }
    servers = listMcpServers();
    onChanged?.();
    render();
  }

  /** The key / client ID form shown after enabling asked for one. */
  function credentialsForm(server) {
    const form = document.createElement("form");
    form.className = "ai-agent-mcp-form";
    const field = (label, value, type = "text") => {
      const wrap = document.createElement("label");
      wrap.className = "ai-agent-mcp-form__field";
      const span = document.createElement("span");
      span.textContent = label;
      const input = document.createElement("input");
      input.type = type;
      input.dir = "ltr";
      input.required = true;
      input.value = value;
      wrap.append(span, input);
      form.appendChild(wrap);
      return input;
    };
    const byClient = signInPrompt.needsClientId;
    const header = byClient ? null : field("اسم الترويسة (Header)", server.authHeader || "Authorization");
    const value = byClient ? field("Client ID", "") : field("قيمة المفتاح (مثال: Bearer sk-...)", "", "password");
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "ai-agent-plugins__add-btn";
    submit.textContent = byClient ? "تسجيل الدخول" : "حفظ وتفعيل";
    form.appendChild(submit);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = value.value.trim();
      if (!text) return;
      void turnOn(server, byClient ? { clientId: text } : { authHeader: header.value.trim(), authValue: text }, submit);
    });
    return form;
  }

  // ── MCP Connector Detail View (Overview + Permissions tabs) ───────────────
  function renderMcpDetail(server) {
    toolbar.hidden = true;
    titleEl.textContent = server.name;
    content.innerHTML = "";

    const wrap = document.createElement("div");
    wrap.className = "ai-agent-mcp-detail";

    const head = document.createElement("div");
    head.className = "ai-agent-mcp-head";
    head.innerHTML = `<span class="ai-agent-plugin-card__icon">${PLUG_ICON}</span><div><h3 dir="auto"></h3><p></p></div>`;
    head.querySelector("h3").textContent = server.name;
    head.querySelector(".ai-agent-plugin-card__icon").replaceChildren(createConnectorBadge(server.name, "lg"));
    head.querySelector("p").textContent = `موصّل مخصص · ${hostOf(server.url)}`;
    wrap.appendChild(head);

    // Tabs matching Claude.ai screenshot 2
    const tabs = document.createElement("div");
    tabs.className = "ai-agent-mcp-tabs";
    for (const [id, label] of [["overview", "نظرة عامة"], ["permissions", `الصلاحيات (${(server.tools || []).length})`]]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ai-agent-mcp-tab${mcpTab === id ? " is-active" : ""}`;
      btn.textContent = label;
      btn.addEventListener("click", () => {
        mcpTab = id;
        renderMcpDetail(server);
      });
      tabs.appendChild(btn);
    }
    wrap.appendChild(tabs);

    if (mcpTab === "overview") {
      const metaGrid = document.createElement("div");
      metaGrid.className = "ai-agent-mcp-overview-grid";
      metaGrid.innerHTML = `
        <div class="ai-agent-mcp-meta-card">
          <span class="ai-agent-mcp-meta-label">الحالة</span>
          <strong class="ai-agent-mcp-meta-val">${server.status === "connected" ? (server.oauth ? "متصل · تم تسجيل الدخول" : "متصل") : "غير متصل"}</strong>
        </div>
        <div class="ai-agent-mcp-meta-card">
          <span class="ai-agent-mcp-meta-label">المصادقة</span>
          <strong class="ai-agent-mcp-meta-val">${AUTH_LABELS[server.authType] || server.authType || "غير محدد"}</strong>
        </div>
        <div class="ai-agent-mcp-meta-card">
          <span class="ai-agent-mcp-meta-label">الأمان والوصول</span>
          <strong class="ai-agent-mcp-meta-val" dir="auto">يمكنه إرسال بيانات إلى ${hostOf(server.url)}</strong>
        </div>
      `;
      wrap.appendChild(metaGrid);

      const actionBar = document.createElement("div");
      actionBar.className = "ai-plg-actions";
      const action = (text, onClick, className = "ai-agent-plugins__sec-btn") => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = className;
        b.textContent = text;
        b.addEventListener("click", () => onClick(b));
        actionBar.appendChild(b);
        return b;
      };
      const refresh = () => { servers = listMcpServers(); onChanged?.(); render(); };
      const installed = isMcpInstalled(server);
      const enabled = isMcpEnabled(server);
      actionBar.appendChild(stateBadge(installed, enabled));
      if (!installed) {
        action("تثبيت", async (b) => { b.disabled = true; await installConnector(server.id); refresh(); }, "ai-agent-plugins__add-btn");
      } else {
        if (enabled) action("إيقاف", () => { setMcpServerEnabled(server.id, false); refresh(); });
        else action("تفعيل", (b) => void turnOn(server, {}, b), "ai-agent-plugins__add-btn");
        if (server.status === "connected") {
          action("تحديث الأدوات", async (b) => {
            b.disabled = true;
            try {
              const updated = await syncMcpServer(server);
              showNotice("ok", `تم التحديث: ${updated.tools.length} أداة و${updated.prompts.length} Prompt.`);
              refresh();
            } catch (err) {
              b.disabled = false;
              showNotice("err", err?.message || "تعذر تحديث الموصّل.");
            }
          });
        }
        if (hasMcpSignIn(server)) action("تسجيل الخروج", () => { signOutMcpServer(server.id); refresh(); });
        action("إلغاء التثبيت", () => { uninstallMcpServer(server.id); refresh(); });
      }
      action("حذف", () => {
        deleteMcpServer(server.id);
        view = "list";
        selectedServerId = null;
        refresh();
      }, "ai-agent-plugins__delete-btn");
      wrap.appendChild(actionBar);
      if (signInPrompt?.id === server.id && (signInPrompt.needsKey || signInPrompt.needsClientId)) wrap.appendChild(credentialsForm(server));

      // Exposed Prompts
      const promptsTitle = document.createElement("div");
      promptsTitle.className = "ai-agent-skill-detail__section-title";
      promptsTitle.textContent = `الأوامر الجاهزة المكشوفة (Prompts: ${(server.prompts || []).length})`;
      wrap.appendChild(promptsTitle);

      if ((server.prompts || []).length) {
        const pList = document.createElement("div");
        pList.className = "ai-agent-mcp-prompts";
        for (const p of server.prompts) {
          const row = document.createElement("div");
          row.className = "ai-agent-mcp-prompt-row";
          const argCount = Array.isArray(p.arguments) ? p.arguments.length : 0;
          row.innerHTML = `<strong dir="ltr">/${slugifyServerName(server.slug || server.name)}-${p.name}</strong><span>${p.description || ""}${argCount ? ` (${argCount} معاملات)` : ""}</span>`;
          pList.appendChild(row);
        }
        wrap.appendChild(pList);
      } else {
        const none = document.createElement("div");
        none.className = "ai-agent-plugins__empty";
        none.textContent = "لا يكشف هذا الخادم عن أي Prompts.";
        wrap.appendChild(none);
      }
    } else {
      // Permissions tab: tools sorted & grouped by category
      const tools = server.tools || [];
      if (!tools.length) {
        const none = document.createElement("div");
        none.className = "ai-agent-plugins__empty";
        none.textContent = "لم يتم اكتشاف أي أدوات في هذا الخادم.";
        wrap.appendChild(none);
      } else {
        const hint = document.createElement("p");
        hint.className = "ai-agent-mcp-hint";
        hint.textContent = "اختر متى يُسمح للمساعد باستخدام هذه الأدوات.";
        wrap.appendChild(hint);
        for (const cat of MCP_TOOL_CATEGORIES) {
          const catTools = tools.filter((t) => classifyMcpTool(t) === cat.id);
          if (catTools.length) wrap.appendChild(renderToolCategory(server, cat, catTools));
        }
      }
    }

    content.appendChild(wrap);
  }

  const PERM_ICONS = {
    allow: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    ask: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>',
    disabled: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m5.7 5.7 12.6 12.6"/></svg>',
  };
  const collapsedCats = new Set();

  function renderToolCategory(server, cat, catTools) {
    const sec = document.createElement("section");
    sec.className = "ai-agent-mcp-cat";
    const head = document.createElement("div");
    head.className = "ai-agent-mcp-cat__head";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "ai-agent-mcp-cat__toggle";
    const open = !collapsedCats.has(cat.id);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = `${open ? "▾" : "◂"} ${cat.label} (${catTools.length})`;
    toggle.addEventListener("click", () => {
      if (open) collapsedCats.add(cat.id);
      else collapsedCats.delete(cat.id);
      renderMcpDetail(server);
    });

    const bulk = document.createElement("select");
    bulk.className = "ai-agent-mcp-perm-select";
    bulk.setAttribute("aria-label", `صلاحية كل أدوات ${cat.label}`);
    const modes = new Set(catTools.map((t) => getMcpToolPermission(server, t)));
    if (modes.size > 1) bulk.add(new Option("مخصص", "", true, true));
    for (const m of MCP_PERMISSION_MODES) bulk.add(new Option(m.label, m.id, false, modes.size === 1 && modes.has(m.id)));
    bulk.addEventListener("change", () => {
      if (!bulk.value) return;
      const updated = setBulkMcpCategoryPermission(server.id, cat.id, bulk.value);
      servers = listMcpServers();
      onChanged?.();
      if (updated) renderMcpDetail(updated);
    });
    head.append(toggle, bulk);
    sec.appendChild(head);
    if (!open) return sec;

    const body = document.createElement("div");
    body.className = "ai-agent-mcp-cat__body";
    for (const t of catTools) {
      const row = document.createElement("div");
      row.className = "ai-agent-mcp-tool-row";
      const info = document.createElement("button");
      info.type = "button";
      info.className = "ai-agent-mcp-tool-row__info";
      info.setAttribute("aria-expanded", "false");
      const nm = document.createElement("code");
      nm.dir = "ltr";
      nm.textContent = t.name;
      const d = document.createElement("span");
      d.dir = "auto";
      d.textContent = String(t.description || "");
      info.append(nm, d);
      info.addEventListener("click", () => {
        info.setAttribute("aria-expanded", String(row.classList.toggle("is-open")));
      });

      const group = document.createElement("div");
      group.className = "ai-agent-mcp-perm";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", t.name);
      const current = getMcpToolPermission(server, t);
      for (const m of MCP_PERMISSION_MODES) {
        const b = document.createElement("button");
        b.type = "button";
        b.innerHTML = PERM_ICONS[m.id] || "";
        b.title = m.label;
        b.setAttribute("aria-label", m.label);
        b.setAttribute("aria-pressed", String(m.id === current));
        b.addEventListener("click", () => {
          setMcpToolPermission(server.id, t.name, m.id);
          servers = listMcpServers();
          server.toolPermissions = { ...(server.toolPermissions || {}), [t.name]: m.id };
          onChanged?.();
          renderMcpDetail(server);
        });
        group.appendChild(b);
      }
      row.append(info, group);
      body.appendChild(row);
    }
    sec.appendChild(body);
    return sec;
  }

  // ── Skill Detail View ─────────────────────────────────────────────────────
  function renderSkillDetail(skill) {
    toolbar.hidden = true;
    titleEl.textContent = skill.displayName;
    content.innerHTML = "";

    const detail = document.createElement("div");
    detail.className = "ai-agent-skill-detail";

    const metaRow = document.createElement("div");
    metaRow.className = "ai-agent-skill-detail__meta";
    for (const text of [
      skill.builtIn ? "مهارة مدمجة" : "مهارة مخصصة",
      `/${skill.name}`,
      ...(skill.allowedTools?.length ? [`${skill.allowedTools.length} أدوات مقترحة`] : []),
    ]) {
      const b = document.createElement("span");
      b.className = "ai-agent-plugins__badge";
      b.dir = "auto";
      b.textContent = text;
      metaRow.appendChild(b);
    }

    const actions = document.createElement("div");
    actions.className = "ai-agent-skill-detail__actions";
    const toggle = document.createElement("label");
    toggle.className = "ai-agent-plugins__switch";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = skill.enabled !== false;
    const slider = document.createElement("span");
    slider.className = "ai-agent-plugins__slider";
    const lbl = document.createElement("span");
    lbl.textContent = cb.checked ? "مفعّلة" : "معطّلة";
    cb.addEventListener("change", async () => {
      await setSkillEnabled(skill.name, cb.checked);
      skills = await listAllSkills();
      selectedSkill = skills.find((s) => s.name === skill.name) || null;
      lbl.textContent = cb.checked ? "مفعّلة" : "معطّلة";
      onChanged?.();
    });
    toggle.append(cb, slider, lbl);
    actions.appendChild(toggle);

    if (!skill.builtIn) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "ai-agent-plugins__delete-btn";
      delBtn.innerHTML = `${TRASH_ICON}<span>حذف المهارة</span>`;
      delBtn.addEventListener("click", async () => {
        await deleteCustomSkill(skill.name);
        skills = await listAllSkills();
        selectedSkill = null;
        view = "list";
        onChanged?.();
        showNotice("ok", `تم حذف المهارة «${skill.displayName}».`);
        render();
      });
      actions.appendChild(delBtn);
    }

    const desc = document.createElement("p");
    desc.className = "ai-agent-skill-detail__desc";
    desc.dir = "auto";
    desc.textContent = skill.description;

    const bodyLabel = document.createElement("div");
    bodyLabel.className = "ai-agent-skill-detail__section-title";
    bodyLabel.textContent = "تعليمات المهارة (SKILL.md)";
    const bodyPre = document.createElement("pre");
    bodyPre.className = "ai-agent-skill-detail__code";
    bodyPre.dir = "auto";
    bodyPre.textContent = skill.body || "";

    detail.append(metaRow, actions, desc, bodyLabel, bodyPre);

    const resEntries = Object.entries(skill.resources || {});
    if (resEntries.length) {
      const resTitle = document.createElement("div");
      resTitle.className = "ai-agent-skill-detail__section-title";
      resTitle.textContent = `الملفات المرجعية المرفقة (${resEntries.length})`;
      detail.appendChild(resTitle);
      const resList = document.createElement("ul");
      resList.className = "ai-agent-skill-detail__resources";
      for (const [path, text] of resEntries) {
        const li = document.createElement("li");
        const det = document.createElement("details");
        const sum = document.createElement("summary");
        sum.dir = "ltr";
        sum.textContent = path;
        const pre = document.createElement("pre");
        pre.className = "ai-agent-skill-detail__code";
        pre.dir = "auto";
        pre.textContent = String(text || "");
        det.append(sum, pre);
        li.appendChild(det);
        resList.appendChild(li);
      }
      detail.appendChild(resList);
    }

    content.appendChild(detail);
  }

  // ── Main List View ────────────────────────────────────────────────────────
  function renderCodePlugin() {
    toolbar.hidden = true;
    titleEl.textContent = CODE_PLUGINS.find((x) => x.id === codePlugin.id).name;
    content.replaceChildren();
    renderCodePluginDetail(content, codePlugin.id, codePlugin, { notify: showNotice, onChanged });
  }

  function openItem(next) {
    if (next.pluginId) {
      codePlugin = { id: next.pluginId, offer: Boolean(next.offer) };
      view = "code-plugin";
    } else {
      selectedServerId = next.serverId;
      mcpTab = "overview";
      view = "mcp-detail";
    }
    render();
  }

  /** One row of the installed / discover tabs: enable switch when installed, "install" button when not. */
  function pluginCard({ icon, name, tag, description, installed, enabled, onOpen, onToggle, onInstall }) {
    const row = document.createElement("article");
    row.className = `ai-agent-plugin-card${installed && !enabled ? " is-disabled" : ""}`;
    const iconBox = document.createElement("div");
    iconBox.className = "ai-agent-plugin-card__icon";
    iconBox.append(icon);
    const info = document.createElement("div");
    info.className = "ai-agent-plugin-card__info";
    const nameRow = document.createElement("div");
    nameRow.className = "ai-agent-plugin-card__name-row";
    const title = document.createElement("h3");
    title.className = "ai-agent-plugin-card__name";
    title.dir = "auto";
    title.textContent = name;
    const badge = document.createElement("span");
    badge.className = "ai-agent-plugins__badge";
    badge.textContent = tag;
    nameRow.append(title, badge, stateBadge(installed, enabled));
    const desc = document.createElement("p");
    desc.className = "ai-agent-plugin-card__desc";
    desc.dir = "auto";
    desc.textContent = description;
    info.append(nameRow, desc);
    const controls = document.createElement("div");
    controls.className = "ai-agent-plugin-card__controls";
    controls.addEventListener("click", (e) => e.stopPropagation());
    if (installed) {
      const sw = document.createElement("label");
      sw.className = "ai-agent-plugins__switch";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = enabled;
      cb.setAttribute("aria-label", `تفعيل ${name}`);
      cb.addEventListener("change", () => onToggle(cb.checked, cb));
      sw.append(cb, Object.assign(document.createElement("span"), { className: "ai-agent-plugins__slider" }));
      controls.appendChild(sw);
    } else {
      const install = document.createElement("button");
      install.type = "button";
      install.className = "ai-agent-plugins__add-btn";
      install.textContent = "تثبيت";
      install.addEventListener("click", () => { install.disabled = true; void onInstall(); });
      controls.appendChild(install);
    }
    row.append(iconBox, info, controls);
    row.addEventListener("click", onOpen);
    return row;
  }

  const changed = () => { servers = listMcpServers(); onChanged?.(); renderList(); };

  function renderList() {
    toolbar.hidden = false;
    titleEl.textContent = "الإضافات والمهارات";
    content.innerHTML = "";
    syncPills();

    const matches = (text) => !query || text.toLowerCase().includes(query);
    const wantInstalled = filter === "installed";
    const filteredPlugins = filter === "skills" ? [] : CODE_PLUGINS.filter((x) => isPluginInstalled(x.id) === wantInstalled && matches(`${x.name} ${x.description}`));
    const filteredServers = filter === "skills" ? [] : servers.filter((s) => isMcpInstalled(s) === wantInstalled && matches(`${s.name} ${s.url}`));
    const filteredSkills = filter === "skills" ? skills.filter((s) => matches(`${s.displayName} ${s.name} ${s.description}`)) : [];

    if (!filteredPlugins.length && !filteredServers.length && !filteredSkills.length) {
      const empty = document.createElement("div");
      empty.className = "ai-agent-plugins__empty";
      empty.textContent = query ? "لا توجد نتائج مطابقة لبحثك."
        : filter === "installed" ? "لا توجد إضافات مثبّتة بعد. افتح «استكشاف» لتثبيت إضافة."
          : filter === "discover" ? "ثبّت كل الإضافات المتاحة. يمكنك إضافة موصّل مخصص من الأعلى."
            : "لا توجد مهارات. ارفع ملف مهارة (.skill).";
      content.appendChild(empty);
      return;
    }

    const list = document.createElement("div");
    list.className = "ai-agent-plugins__list";
    const heading = (text) => {
      const h = document.createElement("h3");
      h.className = "ai-agent-plugins__section";
      h.textContent = text;
      list.appendChild(h);
    };

    for (const plugin of filteredPlugins) {
      const open = (offer) => openItem({ pluginId: plugin.id, offer });
      list.appendChild(pluginCard({
        icon: plugin.icon,
        name: plugin.name,
        tag: "تشغيل كود",
        description: plugin.description,
        installed: isPluginInstalled(plugin.id),
        enabled: isPluginEnabled(plugin.id),
        onOpen: () => open(false),
        onToggle: async (on) => {
          if (!on) setPluginEnabled(plugin.id, false);
          else if (!(await enableIfReady(plugin.id))) return open(true);
          changed();
        },
        onInstall: async () => {
          if (!(await pluginDownload(plugin.id)).installed) return open(true);
          setPluginInstalled(plugin.id, true);
          showNotice("ok", `تم تثبيت «${plugin.name}».`);
          changed();
        },
      }));
    }

    for (const server of filteredServers) {
      list.appendChild(pluginCard({
        icon: createConnectorBadge(server.name, "lg"),
        name: server.name,
        tag: "موصّل MCP",
        description: `${hostOf(server.url)} · ${(server.tools || []).length} أداة`,
        installed: isMcpInstalled(server),
        enabled: isMcpEnabled(server),
        onOpen: () => openItem({ serverId: server.id }),
        onToggle: (on, box) => {
          if (on) return void turnOn(server, {}, box);
          setMcpServerEnabled(server.id, false);
          changed();
        },
        onInstall: async () => {
          await installConnector(server.id);
          showNotice("ok", `تم تثبيت «${server.name}».`);
          changed();
        },
      }));
    }

    if (filteredSkills.length) heading(`المهارات (${filteredSkills.length})`);
    for (const skill of filteredSkills) {
      const row = document.createElement("article");
      row.className = `ai-agent-plugin-card${skill.enabled === false ? " is-disabled" : ""}`;
      const icon = document.createElement("div");
      icon.className = "ai-agent-plugin-card__icon";
      icon.innerHTML = SKILL_ICON;

      const info = document.createElement("div");
      info.className = "ai-agent-plugin-card__info";
      const nameRow = document.createElement("div");
      nameRow.className = "ai-agent-plugin-card__name-row";
      const nameEl = document.createElement("h3");
      nameEl.className = "ai-agent-plugin-card__name";
      nameEl.dir = "auto";
      nameEl.textContent = skill.displayName;
      const badge = document.createElement("span");
      badge.className = "ai-agent-plugins__badge";
      badge.textContent = skill.builtIn ? "مهارة مدمجة" : "مهارة";
      nameRow.append(nameEl, badge);

      const desc = document.createElement("p");
      desc.className = "ai-agent-plugin-card__desc";
      desc.dir = "auto";
      desc.textContent = skill.description;
      const sub = document.createElement("span");
      sub.className = "ai-agent-plugin-card__sub";
      sub.dir = "ltr";
      const resCount = Object.keys(skill.resources || {}).length;
      sub.textContent = `/${skill.name}${resCount ? ` · ${resCount} files` : ""}`;
      info.append(nameRow, desc, sub);

      const controls = document.createElement("div");
      controls.className = "ai-agent-plugin-card__controls";
      const sw = document.createElement("label");
      sw.className = "ai-agent-plugins__switch";
      sw.addEventListener("click", (e) => e.stopPropagation());
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = skill.enabled !== false;
      cb.addEventListener("change", async () => {
        await setSkillEnabled(skill.name, cb.checked);
        skill.enabled = cb.checked;
        row.classList.toggle("is-disabled", !cb.checked);
        onChanged?.();
      });
      sw.append(cb, Object.assign(document.createElement("span"), { className: "ai-agent-plugins__slider" }));
      controls.appendChild(sw);

      row.append(icon, info, controls);
      row.addEventListener("click", () => {
        selectedSkill = skill;
        view = "skill-detail";
        render();
      });
      list.appendChild(row);
    }

    content.appendChild(list);
  }

  function render() {
    if (view === "add-mcp") renderAddMcp();
    else if (view === "code-plugin") renderCodePlugin();
    else if (view === "skill-detail" && selectedSkill) renderSkillDetail(selectedSkill);
    else if (view === "mcp-detail") {
      const server = servers.find((s) => s.id === selectedServerId);
      if (server) renderMcpDetail(server);
      else { view = "list"; renderList(); }
    } else renderList();
  }

  /** Jumps to a skill's or connector's detail view ({ skillName } | { serverId }). */
  async function showTarget(next) {
    skills = await listAllSkills();
    servers = listMcpServers();
    const skill = next?.skillName && skills.find((s) => s.name === next.skillName);
    if (skill) {
      selectedSkill = skill;
      filter = "skills";
      view = "skill-detail";
    } else if (next?.serverId) {
      selectedServerId = next.serverId;
      mcpTab = "overview";
      view = "mcp-detail";
      if (next.signIn) signInPrompt = { id: next.serverId, ...next.signIn };
    } else if (CODE_PLUGINS.some((x) => x.id === next?.pluginId)) {
      codePlugin = { id: next.pluginId, offer: Boolean(next.offer) };
      view = "code-plugin";
    } else if (next?.action === "add-mcp") {
      view = "add-mcp";
    } else {
      view = "list";
      if (next?.section === "skills" || next?.section === "discover") filter = next.section;
      else if (next?.section === "connectors") filter = "installed";
      if (next?.skillName) filter = "skills";
      if (next?.skillName) showNotice("err", `المهارة «${next.skillName}» لم تعد موجودة.`);
    }
    render();
  }
  root.showTarget = showTarget;
  void showTarget(target);

  return root;
}
