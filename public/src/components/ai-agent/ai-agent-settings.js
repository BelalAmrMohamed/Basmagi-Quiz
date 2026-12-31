// =============================================================================
// public/src/components/ai-agent/ai-agent-settings.js
// Settings of الباشــمبصمج: provider, the user's own API key, the custom system
// prompt and the phone/Telegram access card. Keys are stored client-side ONLY
// (localStorage via the shared storage-helpers), never sent anywhere except as part
// of a single request body to /api/ai-agent/chat, which does not persist them.
//
// The VIEW (createSettingsPanel) is shown INSIDE the agent window, not in a modal:
// ai-agent.js mounts it with openWindowLayer() (ai-agent-window.js). Model and
// reasoning-effort are NOT settings anymore — they live in the chat's model bar
// (core/chat-settings.js), which still reads them through the storage helpers
// exported below (getSelectedModel / getSelectedEffort / …).
// =============================================================================

import { createTelegramBotCard } from "../telegram-bot-card/telegram-bot-card.js";
import { getFromStorage, setInStorage } from "../../shared/storage-helpers.js";
import { isAdminAuthenticated, getToken as getAdminToken } from "../../shared/adminAuth.js";
import { getUserToken } from "../../shared/userLevel.js";
import { normalizeReplyLanguage, REPLY_LANGUAGE_AUTO, REPLY_LANGUAGE_MAX_LENGTH, REPLY_LANGUAGE_PRESETS, replyLanguageChoice } from "./core/reply-language.js";
import { pick } from "./core/ui-strings.js";
import { createMemorySettings } from "./components/memory-settings.js";
import { askHelper } from "./core/helper-llm.js";
import { newTurnId } from "./core/agent-loop.js";
import { apiUrl } from "../../shared/api-base.js";
import { createToolStatsSettings } from "./components/tool-stats-settings.js";
import { getModels, getModelMeta, getEffortLevels, DEFAULT_MODELS, OWN_KEY_DEFAULT_MODELS } from "../../shared/ai-models.js";

const PROVIDER_STORAGE_KEY = "ai_agent_provider";
const KEY_STORAGE_PREFIX = "ai_agent_key__"; // + provider
const KEY_SOURCE_STORAGE_PREFIX = "ai_agent_key_source__"; // + provider ("own" | "platform")
const SYSTEM_PROMPT_STORAGE_PREFIX = "ai_agent_system_prompt__"; // + pageKey
const MODEL_STORAGE_PREFIX = "ai_agent_model__"; // + provider
const EFFORT_STORAGE_PREFIX = "ai_agent_effort__"; // + provider

// The model catalog lives in ../../shared/ai-models.js (shared with the server,
// so the allowlist, defaults, lock rules and thinking levels cannot drift).
export const EFFORT_LEVELS = [
  { value: "auto", label: "تلقائي (افتراضي)", hint: "يحدد النموذج عمق التفكير آلياً" },
  { value: "low", label: "منخفض (Low)", hint: "تفكير سريع وموجز" },
  { value: "medium", label: "متوسط (Medium)", hint: "تفكير متوازن" },
  { value: "high", label: "عالي (High)", hint: "تفكير عميق وتفصيلي" },
  { value: "xhigh", label: "فائق (XHigh)", hint: "أقصى عمق تفكير" },
];

/** Effort options valid for one model (empty = the model has no thinking control). */
export function getEffortLevelsForModel(provider, model) {
  const allowed = getEffortLevels(provider, model);
  return EFFORT_LEVELS.filter((e) => e.value === "auto" ? allowed.length > 0 : allowed.includes(e.value));
}

export const PROVIDERS = [
  { value: "google", label: "Gemini", sub: "Google AI Studio", keyHint: "AIza…", icon: "/assets/images/providers/google-gemini-icon.svg" },
  { value: "openai", label: "ChatGPT", sub: "OpenAI", keyHint: "sk-…", icon: "/assets/images/providers/chatgpt-icon.svg" },
  { value: "deepseek", label: "DeepSeek", sub: "DeepSeek", keyHint: "sk-…", icon: "/assets/images/providers/deepseek-icon.svg" },
  { value: "claude", label: "Claude", sub: "Anthropic", keyHint: "sk-ant-…", icon: "/assets/images/providers/claude-icon.svg" },
  { value: "openrouter", label: "OpenRouter", sub: "Qwen / GLM / Kimi / MiniMax", keyHint: "sk-or-…", icon: "/assets/images/providers/openrouter-icon.svg" },
];

export function getSelectedProvider() {
  return getFromStorage(PROVIDER_STORAGE_KEY, "google");
}

export function setSelectedProvider(provider) {
  setInStorage(PROVIDER_STORAGE_KEY, provider);
}

/** Whether the user has saved their own key for `provider` (regardless of active source toggle). */
export function hasStoredOwnKey(provider = getSelectedProvider()) {
  return !!getFromStorage(`${KEY_STORAGE_PREFIX}${provider}`, "");
}

/** Active key source for `provider`: "own" or "platform". Falls back to "platform" if no own key is saved. */
export function getKeySource(provider = getSelectedProvider()) {
  const hasSaved = hasStoredOwnKey(provider);
  if (!hasSaved) return "platform";
  const pref = getFromStorage(`${KEY_SOURCE_STORAGE_PREFIX}${provider}`, "own");
  return pref === "platform" ? "platform" : "own";
}

export function setKeySource(provider, source) {
  const next = source === "platform" ? "platform" : "own";
  setInStorage(`${KEY_SOURCE_STORAGE_PREFIX}${provider}`, next);
}

/**
 * @returns {{ key: string, savedKey: string, hasKey: boolean, hasSavedKey: boolean, source: "own"|"platform" }}
 *   `key` and `hasKey` reflect the ACTIVE key sent on requests (empty/false when switched to platform).
 *   `savedKey` and `hasSavedKey` reflect what is stored in localStorage so settings & toggles keep it visible.
 */
export function getOwnKey(provider = getSelectedProvider()) {
  const savedKey = getFromStorage(`${KEY_STORAGE_PREFIX}${provider}`, "");
  const hasSavedKey = !!savedKey;
  const source = getKeySource(provider);
  const useOwn = hasSavedKey && source === "own";
  return { key: useOwn ? savedKey : "", savedKey, hasKey: useOwn, hasSavedKey, source };
}

function setOwnKey(provider, key) {
  setInStorage(`${KEY_STORAGE_PREFIX}${provider}`, key);
  setKeySource(provider, "own");
}

function clearOwnKey(provider) {
  setInStorage(`${KEY_STORAGE_PREFIX}${provider}`, "");
  setKeySource(provider, "platform");
}

/**
 * @returns {Array<{value: string, label: string}>} the model catalog for
 *   the given provider, falling back to google's list shape for an
 *   unrecognized provider so callers never get `undefined`.
 */
export function getModelsForProvider(provider) {
  return getModels(provider).map((m) => ({
    value: m.id,
    label: m.label,
    description: m.description,
    badge: m.badge,
    platformFree: m.platformFree,
    vision: m.vision !== false,
    hasThinking: Array.isArray(m.effort) && m.effort.length > 0,
  }));
}

/**
 * Single snapshot of the active AI request configuration so callers never mix
 * up `hasKey` (active key sent on wire) with `hasSavedKey` (stored key).
 */
export function getActiveRequestConfig() {
  const provider = getSelectedProvider();
  const { key: ownKey, savedKey, hasKey: hasOwnKey, hasSavedKey, source } = getOwnKey(provider);
  const model = getSelectedModel();
  const effort = getSelectedEffort(provider) || undefined;
  return { provider, model, effort, ownKey, savedKey, hasOwnKey, hasSavedKey, source };
}

/**
 * @returns {string} the currently-selected model for the currently-selected
 *   provider, or "" (meaning "use the provider's own default") if unset.
 *   Cleared automatically per-provider — switching providers never leaks
 *   one provider's model id into another's request.
 */
export function getSelectedModel() {
  const provider = getSelectedProvider();
  const { hasKey } = getOwnKey();
  const stored = getFromStorage(`${MODEL_STORAGE_PREFIX}${provider}`, "");
  const meta = stored ? getModelMeta(provider, stored) : null; // also maps retired ids
  // Platform keys: only free-tier-safe models; everything else needs the user's own key.
  if (!hasKey && provider === "google") return meta?.platformFree ? meta.id : DEFAULT_MODELS.google;
  if (meta) {
    if (meta.id !== stored) setInStorage(`${MODEL_STORAGE_PREFIX}${provider}`, meta.id);
    return meta.id;
  }
  return (hasKey ? OWN_KEY_DEFAULT_MODELS : DEFAULT_MODELS)[provider] || "";
}

export function setSelectedModel(provider, model) {
  const { hasKey } = getOwnKey();
  const meta = getModelMeta(provider, model);
  if (provider === "google" && !hasKey && !meta?.platformFree) {
    setInStorage(`${MODEL_STORAGE_PREFIX}${provider}`, DEFAULT_MODELS.google);
    return;
  }
  setInStorage(`${MODEL_STORAGE_PREFIX}${provider}`, meta?.id || "");
}

export function getSelectedEffort(provider = getSelectedProvider()) {
  return getFromStorage(`${EFFORT_STORAGE_PREFIX}${provider}`, "auto");
}

export function setSelectedEffort(provider, effort) {
  setInStorage(`${EFFORT_STORAGE_PREFIX}${provider}`, effort || "auto");
}

// ── per-install options (localStorage, with the other settings) ──
const EXPORT_THINKING_KEY = "ai_agent_export_thinking";
const REPLY_LANGUAGE_KEY = "ai_agent_reply_language";

/** Whether a chat export includes the thinking (one block per turn). Off by default. */
export function getExportThinking() {
  return getFromStorage(EXPORT_THINKING_KEY, "0") === "1";
}
export function setExportThinking(value) {
  setInStorage(EXPORT_THINKING_KEY, value ? "1" : "0");
}

/** The reply-language setting: "auto" (default), or a language name. See core/reply-language.js. */
export function getReplyLanguage() {
  return normalizeReplyLanguage(getFromStorage(REPLY_LANGUAGE_KEY, REPLY_LANGUAGE_AUTO));
}
export function setReplyLanguage(value) {
  setInStorage(REPLY_LANGUAGE_KEY, normalizeReplyLanguage(value));
}

/**
 * @param {string} pageKey - "home" | "result"
 * @param {string} defaultPrompt - the page's default system prompt
 * @returns {string} the stored override, or defaultPrompt if unset/empty
 */
export function getSystemPrompt(pageKey, defaultPrompt) {
  const stored = getFromStorage(`${SYSTEM_PROMPT_STORAGE_PREFIX}${pageKey}`, "");
  return stored || defaultPrompt || "";
}

export function setSystemPrompt(pageKey, value) {
  setInStorage(`${SYSTEM_PROMPT_STORAGE_PREFIX}${pageKey}`, value);
}

export function resetSystemPrompt(pageKey) {
  setInStorage(`${SYSTEM_PROMPT_STORAGE_PREFIX}${pageKey}`, "");
}

/** True when the user saved their own prompt for this page (an empty override means "default"). */
export function hasCustomSystemPrompt(pageKey) {
  return !!getFromStorage(`${SYSTEM_PROMPT_STORAGE_PREFIX}${pageKey}`, "");
}

/**
 * Whether the AI Helper can actually be used right now. Platform-key access
 * is open to everyone (admins uncapped, everyone else subject to a daily
 * quota enforced server-side — see AI_AGENT_DAILY_LIMIT in
 * api/ai-agent/chat.js), so this always returns true; kept as a named
 * function rather than inlined `true` since ai-agent-chat.js still calls
 * it as its eligibility check at the two call sites that predate this
 * change.
 * @returns {boolean}
 */
export function isAiHelperAvailable() {
  // Platform-key access is now open to everyone (admins uncapped, everyone
  // else subject to a server-enforced daily quota — see AI_AGENT_DAILY_LIMIT
  // in api/ai-agent/chat.js). There's no client-side way to know remaining
  // quota without a round trip, so this just reflects "the feature exists
  // for this user"; a 429 from the backend surfaces the actual cap.
  return true;
}

// ── Settings view ─────────────────────────────────────────────────────────────
const ICON_BACK = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
const ICON_EYE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const ICON_EYE_OFF = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.9 4.24A10.9 10.9 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2"/><path d="M6.6 6.6A17.4 17.4 0 0 0 2 12s3.6 7 10 7a10.6 10.6 0 0 0 5.4-1.5"/><path d="m2 2 20 20"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
const ICON_LOCK = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const NAV_ICONS = {
  model: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 2 7l10 5 10-5-10-5Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/></svg>',
  assistant: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>',
  memory: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M12 5v13"/></svg>',
  usage: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>',
  phone: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/></svg>',
};

// Unsaved system-prompt edits survive closing and reopening the view (in memory only).
const promptDrafts = new Map(); // pageKey -> text

// Suffixed onto every generated id so two views on one page never collide.
let settingsPanelInstanceCounter = 0;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function group(id, title, description) {
  const section = el("section", "ai-set-group");
  section.setAttribute("aria-labelledby", id);
  const head = el("div", "ai-set-group-head");
  const h = el("h3", "ai-set-group-title", title);
  h.id = id;
  head.appendChild(h);
  if (description) head.appendChild(el("p", "ai-set-group-desc", description));
  section.appendChild(head);
  return section;
}

/**
 * @param {object} [options]
 * @param {string} [options.pageKey] - "home" | "result" | …; keys the per-page system prompt.
 * @param {string} [options.defaultSystemPrompt] - the page's default prompt (shown until the user saves their own).
 * @param {() => void} [options.onKeyChanged] - fired after the provider or the saved key changes
 *   (the chat refreshes its availability gate and model bar).
 * @param {() => void} [options.onBack] - the back button.
 * @param {string} [options.section] - section shown first: "model" (default) | "assistant" | "memory" | "usage" | "phone".
 * @returns {HTMLElement} the settings view root (header, a section menu and the section's content)
 */
export function createSettingsPanel(options = {}) {
  const { pageKey = "default", defaultSystemPrompt = "", onKeyChanged = null, onBack = null, section = "model" } = options;
  const id = `ai-set-${settingsPanelInstanceCounter++}`;
  const notify = () => { if (typeof onKeyChanged === "function") onKeyChanged(); };

  const root = el("div", "ai-set");
  root.dir = "rtl";

  // ── Header ──
  const header = el("div", "ai-set-header");
  const backBtn = el("button", "ai-set-back");
  backBtn.type = "button";
  backBtn.setAttribute("aria-label", "رجوع إلى المحادثة");
  backBtn.innerHTML = `${ICON_BACK}<span>رجوع</span>`;
  backBtn.addEventListener("click", () => { if (typeof onBack === "function") onBack(); });
  const title = el("h2", "ai-set-title", "الإعدادات");
  title.id = `${id}-title`;
  header.append(backBtn, title);
  root.appendChild(header);

  // Sections, like Claude.ai: a menu beside the content (a strip above it in narrow windows).
  // Every section is built once and hidden, so unsaved edits stay while the user moves around.
  const layout = el("div", "ai-set-layout");
  const nav = el("nav", "ai-set-nav");
  nav.setAttribute("aria-label", pick({ ar: "أقسام الإعدادات", en: "Settings sections" }));
  const scroll = el("div", "ai-set-scroll");
  layout.append(nav, scroll);
  root.appendChild(layout);

  const panes = new Map(); // id -> { pane, button }
  function addSection(key, label) {
    const pane = el("div", "ai-set-content");
    pane.dataset.section = key;
    const button = el("button", "ai-set-nav__item");
    button.type = "button";
    const icon = el("span", "ai-set-nav__icon");
    icon.innerHTML = NAV_ICONS[key] || "";
    button.append(icon, el("span", "ai-set-nav__label", label));
    button.addEventListener("click", () => showSection(key));
    panes.set(key, { pane, button });
    nav.appendChild(button);
    scroll.appendChild(pane);
    return pane;
  }
  function showSection(key) {
    const current = panes.has(key) ? key : "model";
    for (const [id_, { pane, button }] of panes) {
      pane.hidden = id_ !== current;
      if (id_ === current) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    scroll.scrollTop = 0;
  }
  const modelPane = addSection("model", pick({ ar: "المزوّد والمفتاح", en: "Provider and key" }));
  const assistantPane = addSection("assistant", pick({ ar: "المساعد", en: "Assistant" }));
  const memoryPane = addSection("memory", pick({ ar: "الذاكرة", en: "Memory" }));
  const usagePane = addSection("usage", pick({ ar: "الاستخدام", en: "Usage" }));
  const phonePane = addSection("phone", pick({ ar: "الهاتف وتيليجرام", en: "Phone and Telegram" }));

  // ══ 1) Provider + own key ══
  const connect = group(`${id}-g-connect`, "المزوّد ومفتاح API", "اختر مزوّد الذكاء الاصطناعي، وأضف مفتاحك الخاص إن أردت استخدامًا بلا حد يومي من المنصة.");
  const connectCard = el("div", "ai-set-card");

  const sourceBox = el("div", "ai-set-source");
  const sourceDot = el("span", "ai-set-source-dot");
  sourceDot.setAttribute("aria-hidden", "true");
  const sourceCopy = el("div", "ai-set-source-copy");
  const sourceTitle = el("strong", "ai-set-source-title");
  const sourceText = el("span", "ai-set-source-text");
  sourceCopy.append(sourceTitle, sourceText);
  sourceBox.append(sourceDot, sourceCopy);
  connectCard.appendChild(sourceBox);

  const providerSet = el("fieldset", "ai-set-fieldset");
  providerSet.appendChild(el("legend", "ai-set-label", "المزوّد"));
  const providerRow = el("div", "ai-set-segments ai-set-providers");
  const providerCards = new Map();
  PROVIDERS.forEach(({ value, label, sub, icon }) => {
    const choice = el("label", "ai-set-segment ai-set-provider");
    choice.dataset.provider = value;
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = `${id}-provider`;
    radio.value = value;
    radio.checked = value === getSelectedProvider();
    const iconWrap = el("span", "ai-set-provider-icon");
    iconWrap.dataset.provider = value;
    if (icon) {
      const img = document.createElement("img");
      img.src = icon;
      img.alt = "";
      img.width = 22;
      img.height = 22;
      img.draggable = false;
      img.loading = "lazy";
      iconWrap.appendChild(img);
    }
    const textWrap = el("span", "ai-set-provider-text");
    textWrap.append(el("span", "ai-set-segment-name", label), el("span", "ai-set-segment-sub", sub));
    const check = el("span", "ai-set-provider-check");
    check.setAttribute("aria-hidden", "true");
    check.innerHTML = ICON_CHECK;
    const keyDot = el("span", "ai-set-provider-keydot");
    keyDot.title = "يوجد مفتاح محفوظ";
    keyDot.hidden = !hasStoredOwnKey(value);
    choice.append(radio, iconWrap, textWrap, keyDot, check);
    providerCards.set(value, { keyDot });
    providerRow.appendChild(choice);
  });
  providerSet.appendChild(providerRow);
  connectCard.appendChild(providerSet);

  const keyField = el("div", "ai-set-field");
  const keyLabel = el("label", "ai-set-label", "مفتاح API الخاص بك (اختياري)");
  keyLabel.htmlFor = `${id}-key`;
  const keyWrap = el("div", "ai-set-input-wrap");
  const keyInput = document.createElement("input");
  keyInput.id = `${id}-key`;
  keyInput.type = "password";
  keyInput.className = "ai-set-input";
  keyInput.dir = "ltr";
  keyInput.autocomplete = "off";
  keyInput.spellcheck = false;
  keyInput.setAttribute("autocapitalize", "off");
  keyInput.setAttribute("aria-describedby", `${id}-key-hint ${id}-key-status`);
  const eyeBtn = el("button", "ai-set-icon-btn");
  eyeBtn.type = "button";
  eyeBtn.setAttribute("aria-label", "إظهار المفتاح");
  eyeBtn.setAttribute("aria-pressed", "false");
  eyeBtn.innerHTML = ICON_EYE;
  eyeBtn.addEventListener("click", () => {
    const show = keyInput.type === "password";
    keyInput.type = show ? "text" : "password";
    eyeBtn.setAttribute("aria-pressed", String(show));
    eyeBtn.setAttribute("aria-label", show ? "إخفاء المفتاح" : "إظهار المفتاح");
    eyeBtn.innerHTML = show ? ICON_EYE_OFF : ICON_EYE;
  });
  keyWrap.append(keyInput, eyeBtn);
  const keyHint = el("p", "ai-set-hint");
  keyHint.id = `${id}-key-hint`;
  keyHint.innerHTML = `${ICON_LOCK}<span>يُحفظ المفتاح على متصفحك فقط ولا نخزّنه على خوادمنا.</span>`;
  keyField.append(keyLabel, keyWrap, keyHint);
  connectCard.appendChild(keyField);

  const keyActions = el("div", "ai-set-actions");
  const saveBtn = el("button", "ai-set-btn ai-set-btn--primary", "حفظ المفتاح");
  saveBtn.type = "button";
  const testKeyBtn = el("button", "ai-set-btn", "اختبار المفتاح");
  testKeyBtn.type = "button";
  const clearBtn = el("button", "ai-set-btn ai-set-btn--danger", "مسح المفتاح");
  clearBtn.type = "button";
  keyActions.append(saveBtn, testKeyBtn, clearBtn);
  connectCard.appendChild(keyActions);
  const keyStatus = el("div", "ai-set-status");
  keyStatus.id = `${id}-key-status`;
  keyStatus.setAttribute("role", "status");
  connectCard.appendChild(keyStatus);

  connect.appendChild(connectCard);
  modelPane.appendChild(connect);

  function setStatus(node, text, kind = "") {
    node.className = `ai-set-status${kind ? ` ai-set-status--${kind}` : ""}`;
    if (kind === "loading") node.setAttribute("aria-busy", "true");
    else node.removeAttribute("aria-busy");
    node.textContent = text;
  }
  const currentProvider = () => providerRow.querySelector("input:checked")?.value || getSelectedProvider();

  // Mirrors the precedence ai-agent-chat.js::sendMessage uses (own key first, otherwise the
  // platform pool: admins uncapped, everyone else under a server-enforced daily quota).
  function refreshSource() {
    const { hasKey } = getOwnKey();
    const isAdmin = !hasKey && isAdminAuthenticated();
    sourceBox.dataset.source = hasKey ? "own" : "platform";
    sourceTitle.textContent = hasKey ? "تستخدم مفتاحك الخاص" : "تستخدم مفتاح المنصة";
    sourceText.textContent = hasKey
      ? "الطلبات تُحسب على حسابك لدى المزوّد، دون حد يومي من المنصة."
      : isAdmin
        ? "بلا حد استخدام يومي (حساب مشرف)."
        : "يوجد حد استخدام يومي. احفظ مفتاحك الخاص لاستخدام غير محدود.";
  }

  // Save / clear only appear when they can do something:
  //   nothing saved, nothing typed → both hidden · typing → Save · saved and untouched → Clear ·
  //   saved value edited → both.
  function refreshKeyActions() {
    const { savedKey, hasSavedKey } = getOwnKey();
    const typed = keyInput.value.trim();
    saveBtn.hidden = !(typed !== "" && (typed !== savedKey || !hasSavedKey));
    testKeyBtn.hidden = typed === "";
    clearBtn.hidden = !hasSavedKey;
    keyActions.hidden = saveBtn.hidden && testKeyBtn.hidden && clearBtn.hidden;
    for (const [providerId, { keyDot }] of providerCards) {
      keyDot.hidden = !hasStoredOwnKey(providerId);
    }
  }

  function loadKeyForProvider() {
    keyInput.value = getOwnKey().savedKey;
    keyInput.placeholder = PROVIDERS.find((p) => p.value === currentProvider())?.keyHint || "";
  }

  providerRow.addEventListener("change", () => {
    setSelectedProvider(currentProvider());
    loadKeyForProvider();
    setStatus(keyStatus, "");
    refreshSource();
    refreshKeyActions();
    notify(); // the model bar lists the new provider's models
  });

  keyInput.addEventListener("input", () => { setStatus(keyStatus, ""); refreshKeyActions(); });
  keyInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !saveBtn.hidden) { e.preventDefault(); saveBtn.click(); }
  });
  testKeyBtn.addEventListener("click", async () => {
    const key = keyInput.value.trim();
    if (!key) { setStatus(keyStatus, "أدخل مفتاحًا أولًا", "error"); return; }
    testKeyBtn.disabled = true;
    setStatus(keyStatus, "جارٍ اختبار المفتاح…", "loading");
    try {
      const res = await fetch(apiUrl("/api/ai-agent/chat"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test-key", provider: currentProvider(), apiKey: key, model: getSelectedModel() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) {
        setStatus(keyStatus, "المفتاح يعمل بنجاح ✓", "saved");
      } else {
        setStatus(keyStatus, data?.error || "تعذّر التحقق من المفتاح.", "error");
      }
    } catch (_) {
      setStatus(keyStatus, "تعذّر الاتصال بالخادم لاختبار المفتاح.", "error");
    } finally {
      testKeyBtn.disabled = false;
    }
  });
  saveBtn.addEventListener("click", () => {
    const key = keyInput.value.trim();
    if (!key) { setStatus(keyStatus, "أدخل مفتاحًا صالحًا أولًا", "error"); return; }
    setOwnKey(currentProvider(), key);
    setStatus(keyStatus, "تم حفظ المفتاح ✓", "saved");
    refreshSource();
    refreshKeyActions();
    notify();
  });
  clearBtn.addEventListener("click", () => {
    clearOwnKey(currentProvider());
    keyInput.value = "";
    setStatus(keyStatus, "تم مسح المفتاح", "cleared");
    refreshSource();
    refreshKeyActions();
    notify();
  });
  loadKeyForProvider();
  refreshSource();
  refreshKeyActions();

  // ══ 2) System prompt ══
  const promptGroup = group(`${id}-g-prompt`, "تعليمات المساعد", "تحدّد شخصية المساعد وأسلوب ردوده في هذه الصفحة. يمكنك تعديلها أو العودة إلى الافتراضية.");
  const promptCard = el("div", "ai-set-card");
  const promptTop = el("div", "ai-set-field-top");
  const promptLabel = el("label", "ai-set-label", "التعليمات (System Prompt)");
  promptLabel.htmlFor = `${id}-prompt`;
  const promptBadge = el("span", "ai-set-badge");
  promptTop.append(promptLabel, promptBadge);

  const promptArea = document.createElement("textarea");
  promptArea.id = `${id}-prompt`;
  promptArea.className = "ai-set-input ai-set-textarea";
  promptArea.rows = 8;
  promptArea.dir = "auto";
  promptArea.setAttribute("aria-describedby", `${id}-prompt-meta ${id}-prompt-status`);
  const savedPrompt = () => getSystemPrompt(pageKey, defaultSystemPrompt);
  promptArea.value = promptDrafts.has(pageKey) ? promptDrafts.get(pageKey) : savedPrompt();

  const promptMeta = el("div", "ai-set-meta");
  promptMeta.id = `${id}-prompt-meta`;
  const promptCount = el("span", "ai-set-count");
  const promptDirty = el("span", "ai-set-dirty", "تعديلات غير محفوظة");
  promptMeta.append(promptCount, promptDirty);

  const promptActions = el("div", "ai-set-actions");
  const savePromptBtn = el("button", "ai-set-btn ai-set-btn--primary", "حفظ التعليمات");
  savePromptBtn.type = "button";
  const resetPromptBtn = el("button", "ai-set-btn ai-set-btn--quiet", "استعادة الافتراضية");
  resetPromptBtn.type = "button";
  promptActions.append(savePromptBtn, resetPromptBtn);
  const promptStatus = el("div", "ai-set-status");
  promptStatus.id = `${id}-prompt-status`;
  promptStatus.setAttribute("role", "status");

  function refreshPromptState() {
    const dirty = promptArea.value.trim() !== savedPrompt().trim();
    promptCount.textContent = `${promptArea.value.length.toLocaleString("ar-EG")} حرف`;
    promptDirty.hidden = !dirty;
    savePromptBtn.disabled = !dirty;
    const custom = hasCustomSystemPrompt(pageKey);
    promptBadge.textContent = custom ? "مخصّصة" : "افتراضية";
    promptBadge.classList.toggle("ai-set-badge--on", custom);
    resetPromptBtn.disabled = !custom && promptArea.value.trim() === (defaultSystemPrompt || "").trim();
    if (dirty) promptDrafts.set(pageKey, promptArea.value); else promptDrafts.delete(pageKey);
  }
  promptArea.addEventListener("input", () => { setStatus(promptStatus, ""); refreshPromptState(); });
  savePromptBtn.addEventListener("click", () => {
    const value = promptArea.value.trim();
    // Saving the default text unchanged is the same as having no override.
    if (!value || value === (defaultSystemPrompt || "").trim()) resetSystemPrompt(pageKey);
    else setSystemPrompt(pageKey, value);
    promptDrafts.delete(pageKey);
    refreshPromptState();
    setStatus(promptStatus, "تم حفظ التعليمات ✓", "saved");
  });
  resetPromptBtn.addEventListener("click", () => {
    resetSystemPrompt(pageKey);
    promptDrafts.delete(pageKey);
    promptArea.value = defaultSystemPrompt || "";
    refreshPromptState();
    setStatus(promptStatus, "عادت التعليمات إلى الافتراضية", "cleared");
  });
  refreshPromptState();

  promptCard.append(promptTop, promptArea, promptMeta, promptActions, promptStatus);
  promptGroup.appendChild(promptCard);
  assistantPane.appendChild(promptGroup);

  // ══ 2b) Reply language ══
  const langGroup = group(
    `${id}-g-lang`,
    pick({ ar: "لغة الرد", en: "Reply language" }),
    pick({ ar: "تلقائي: يرد المساعد بلغة رسالتك. اختر لغة لتفرضها على كل الردود.", en: "Auto: the assistant answers in the language of your message. Pick a language to force it on every reply." }),
  );
  const langCard = el("div", "ai-set-card");
  const langSet = el("fieldset", "ai-set-fieldset");
  langSet.appendChild(el("legend", "ai-set-label", pick({ ar: "اللغة", en: "Language" })));
  const langRow = el("div", "ai-set-segments");
  const langChoices = [...REPLY_LANGUAGE_PRESETS.map((p) => ({ value: p.value, label: pick(p.label) })), { value: "custom", label: pick({ ar: "لغة أخرى", en: "Other language" }) }];
  const langRadios = new Map();
  const currentLang = getReplyLanguage();
  const currentChoice = replyLanguageChoice(currentLang);
  langChoices.forEach(({ value, label }) => {
    const choice = el("label", "ai-set-segment");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = `${id}-lang`;
    radio.value = value;
    radio.checked = value === currentChoice;
    choice.append(radio, el("span", "ai-set-segment-name", label));
    langRadios.set(value, radio);
    langRow.appendChild(choice);
  });
  langSet.appendChild(langRow);
  langCard.appendChild(langSet);
  const langInput = document.createElement("input");
  langInput.type = "text";
  langInput.className = "ai-set-input";
  langInput.maxLength = REPLY_LANGUAGE_MAX_LENGTH;
  langInput.placeholder = pick({ ar: "مثال: Français أو 中文", en: "e.g. Français or 中文" });
  langInput.setAttribute("aria-label", pick({ ar: "اسم اللغة", en: "Language name" }));
  langInput.dir = "auto";
  langInput.value = currentChoice === "custom" ? currentLang : "";
  langInput.hidden = currentChoice !== "custom";
  langCard.appendChild(langInput);
  const langStatus = el("div", "ai-set-status");
  langStatus.setAttribute("role", "status");
  langCard.appendChild(langStatus);
  const saveLang = () => {
    const picked = [...langRadios].find(([, r]) => r.checked)?.[0] || REPLY_LANGUAGE_AUTO;
    langInput.hidden = picked !== "custom";
    const value = picked === "custom" ? langInput.value : picked;
    setReplyLanguage(value);
    const saved = getReplyLanguage();
    langStatus.className = "ai-set-status ai-set-status--ok";
    langStatus.textContent = saved === REPLY_LANGUAGE_AUTO
      ? pick({ ar: "تم الحفظ: تلقائي.", en: "Saved: Auto." })
      : pick({ ar: `تم الحفظ: الرد بلغة ${saved}.`, en: `Saved: replies in ${saved}.` });
  };
  langRadios.forEach((r) => r.addEventListener("change", saveLang));
  langInput.addEventListener("change", saveLang);
  langGroup.appendChild(langCard);
  assistantPane.appendChild(langGroup);

  // ══ 2c) Learner memory ══
  const memoryGroup = group(
    `${id}-g-memory`,
    pick({ ar: "الذاكرة", en: "Memory" }),
    pick({ ar: "ما يتذكره المساعد عن مذاكرتك. يبقى على هذا الجهاز فقط، ويُرسل مع رسائلك إلى النموذج.", en: "What the assistant remembers about your studying. Stored on this device only, and sent with your messages to the model." }),
  );
  // The "tell the assistant what to change" box: one tool-less model call, like the chat's own helper calls.
  memoryGroup.appendChild(createMemorySettings({
    ask: async (systemPrompt, text) => {
      const provider = getSelectedProvider();
      const { key, hasKey } = getOwnKey();
      const authToken = hasKey ? null : isAdminAuthenticated() ? getAdminToken() : await getUserToken();
      return askHelper({ apiUrl, provider, useOwnKey: hasKey, ownKey: key, authToken, turnId: newTurnId(), systemPrompt, text });
    },
  }));
  memoryPane.appendChild(memoryGroup);

  const usageGroup = group(
    `${id}-g-usage`,
    pick({ ar: "الاستخدام وإحصاءات الأدوات", en: "Usage and tool statistics" }),
    pick({ ar: "ملخّص استدعاءات الأدوات والأخطاء والرفض المسجّلة محليًا على هذا الجهاز فقط.", en: "Summary of tool calls, errors, and declines recorded locally on this device only." }),
  );
  usageGroup.appendChild(createToolStatsSettings());
  usagePane.appendChild(usageGroup);

  // ══ 3) Phone / external apps ══
  const phoneGroup = group(`${id}-g-phone`, "الوصول من الهاتف والتطبيقات الخارجية");
  const phoneCard = el("div", "ai-set-card ai-set-card--flush");
  phoneCard.appendChild(createTelegramBotCard({ variant: "compact", showFeatures: false }));
  phoneGroup.appendChild(phoneCard);
  phonePane.appendChild(phoneGroup);
  showSection(section);
  root.showSection = showSection;

  root.focusTarget = backBtn;
  return root;
}
