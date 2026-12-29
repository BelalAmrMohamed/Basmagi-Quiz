// =============================================================================
// core/code-plugins.js
// The built-in code plugins of the agent (Python, MATLAB, C++). All are off until the user turns them
// on. Downloads are the notebook runtimes' own caches, so nothing is ever downloaded twice.
// `ready` becomes true in the release that lets the agent run that language in chat.
// =============================================================================
import { PY_PACKS, installedPacks } from "../../../shared/python-packs.js";
import { isWasmCached, TOTAL_WASM_DOWNLOAD, TOTAL_WASM_SIZE } from "../../../shared/cpp-wasm-cache.js";

import { isSqlInstalled, SQL_DOWNLOAD, SQL_UNPACKED } from "../../../shared/sql-engine.js";

export const CODE_PLUGINS = [
  { id: "python", name: "Python", icon: "🐍", ready: true, description: "تشغيل Python داخل المحادثة: تحليل البيانات والرسوم البيانية ومعالجة الصور." },
  { id: "matlab", name: "MATLAB", icon: "📊", ready: true, description: "تشغيل أكواد MATLAB على الصور وعرض النتائج (مجموعة تعليمية من MATLAB)." },
  { id: "cpp", name: "C++", icon: "⚙️", ready: true, description: "ترجمة وتشغيل برامج C++ على ملفاتك أو ملفات المساعد." },
  { id: "rust", name: "Rust", icon: "🦀", ready: true, description: "تشغيل برامج Rust عبر الإنترنت فقط (يحتاج اتصالاً، وله حد لعدد مرات التشغيل)." },
  { id: "sql", name: "SQL", icon: "🗄️", ready: true, description: "استعلامات SQLite داخل المتصفح على ملفات CSV وSQL وDB المرفقة." },
];
export const getCodePlugin = (id) => CODE_PLUGINS.find((p) => p.id === id);

export const CPP_ONLINE_NOTE = "سيُستخدم المترجم عبر الإنترنت: أبطأ، وله حد لعدد مرات التشغيل، وقد لا يعمل إذا كان Wandbox مزدحماً.";

export const RUST_ONLINE_NOTE = "يعمل عبر الإنترنت فقط: له حد لعدد مرات التشغيل، وقد لا يعمل إذا كان Wandbox مزدحماً.";

const KEY = "basmagi:ai:code-plugins";
export function enabledPlugins() {
  try {
    const ids = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(ids) ? ids.filter((id) => getCodePlugin(id)) : [];
  } catch {
    return [];
  }
}
export const isPluginEnabled = (id) => enabledPlugins().includes(id);

// Installed = added to the agent's connectors. A plugin enabled before this state existed counts as installed.
const INSTALLED_KEY = "basmagi:ai:installed-plugins";
function storedInstalled() {
  try {
    const ids = JSON.parse(localStorage.getItem(INSTALLED_KEY) || "[]");
    return Array.isArray(ids) ? ids.filter((id) => getCodePlugin(id)) : [];
  } catch {
    return [];
  }
}
export const isPluginInstalled = (id) => isPluginEnabled(id) || storedInstalled().includes(id);
export function setPluginInstalled(id, on) {
  if (!on) setPluginEnabled(id, false);
  const ids = storedInstalled().filter((x) => x !== id);
  if (on) ids.push(id);
  try { localStorage.setItem(INSTALLED_KEY, JSON.stringify(ids)); } catch { /* private mode */ }
}

export function setPluginEnabled(id, on) {
  // Turning a plugin off keeps it installed.
  if (!on && isPluginEnabled(id) && !storedInstalled().includes(id)) {
    try { localStorage.setItem(INSTALLED_KEY, JSON.stringify([...storedInstalled(), id])); } catch { /* private mode */ }
  }
  const ids = enabledPlugins().filter((x) => x !== id);
  if (on) ids.push(id);
  try { localStorage.setItem(KEY, JSON.stringify(ids)); } catch { /* private mode */ }
}

/** What a plugin needs before it can work locally. */
export async function pluginDownload(id) {
  if (id === "python") return { installed: (await installedPacks()).includes("basic"), download: PY_PACKS.basic.download, unpacked: PY_PACKS.basic.unpacked };
  if (id === "cpp") return { installed: await isWasmCached(), download: TOTAL_WASM_DOWNLOAD, unpacked: TOTAL_WASM_SIZE };
  if (id === "sql") return { installed: await isSqlInstalled(), download: SQL_DOWNLOAD, unpacked: SQL_UNPACKED };
  return { installed: true, download: 0, unpacked: 0 };
}

/** Result text of the suggest_plugin tool. The model can only suggest: the user turns plugins on. */
export function describeSuggestion(input) {
  const plugin = getCodePlugin(input?.plugin);
  if (!plugin) return `Unknown plugin. Valid ids: ${CODE_PLUGINS.map((p) => p.id).join(", ")}.`;
  const state = isPluginEnabled(plugin.id) ? "The user already turned it on." : "A card was shown; only the user can install it and turn it on.";
  const ready = plugin.ready ? "" : " Running code in chat with this plugin is not available yet (coming in an update): tell the user that, and do not claim to have run anything.";
  const use = plugin.ready && isPluginEnabled(plugin.id) ? ` Use run_${plugin.id} to run code.` : "";
  return `${plugin.name} plugin. ${state}${ready}${use}`;
}
