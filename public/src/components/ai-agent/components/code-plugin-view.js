// Rows, detail view and chat card of the built-in code plugins (see core/code-plugins.js).
import { CODE_PLUGINS, CPP_ONLINE_NOTE, getCodePlugin, isPluginEnabled, setPluginEnabled, pluginDownload } from "../core/code-plugins.js";
import { PY_PACKS, installedPacks, downloadPack, deletePack, withRequired } from "../../../shared/python-packs.js";
import { downloadSqlEngine, deleteSqlEngine, SQL_DOWNLOAD, SQL_UNPACKED } from "../../../shared/sql-engine.js";
import { downloadWasmAssets, deleteWasmCache, TOTAL_WASM_DOWNLOAD, TOTAL_WASM_SIZE } from "../../../shared/cpp-wasm-cache.js";

const mb = (bytes) => `${Math.round(bytes / 1e6)} م.ب`;
const sizes = (download, unpacked) => `التنزيل ${mb(download)} · بعد الفك ${mb(unpacked)}`;
const downloads = new Map(); // key -> {percent, abort, redraw}: survives leaving and reopening the view

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text, onClick, primary = false) {
  const b = el("button", primary ? "ai-agent-plugins__add-btn" : "ai-agent-plugins__sec-btn", text);
  b.type = "button";
  b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
  return b;
}

/** Turns a plugin on if nothing has to be downloaded first; otherwise returns false (show the offer). */
export async function enableIfReady(id) {
  if (!(await pluginDownload(id)).installed) return false;
  setPluginEnabled(id, true);
  return true;
}

export function codePluginRow(plugin, { onOpen, onChanged }) {
  const row = el("article", `ai-agent-plugin-card${isPluginEnabled(plugin.id) ? "" : " is-disabled"}`);
  const info = el("div", "ai-agent-plugin-card__info");
  const names = el("div", "ai-agent-plugin-card__name-row");
  names.append(el("h3", "ai-agent-plugin-card__name", plugin.name), el("span", "ai-agent-plugins__badge", "تشغيل كود"));
  info.append(names, el("p", "ai-agent-plugin-card__desc", plugin.description));
  const controls = el("div", "ai-agent-plugin-card__controls");
  const label = el("label", "ai-agent-plugins__switch");
  label.addEventListener("click", (e) => e.stopPropagation());
  const box = el("input");
  box.type = "checkbox";
  box.checked = isPluginEnabled(plugin.id);
  box.setAttribute("aria-label", `تفعيل ${plugin.name}`);
  box.addEventListener("change", async () => {
    if (!box.checked) setPluginEnabled(plugin.id, false);
    else if (!(await enableIfReady(plugin.id))) { box.checked = false; return onOpen(true); }
    row.classList.toggle("is-disabled", !box.checked);
    onChanged?.();
  });
  label.append(box, el("span", "ai-agent-plugins__slider"));
  controls.append(label);
  row.append(el("div", "ai-agent-plugin-card__icon", plugin.icon), info, controls);
  row.addEventListener("click", () => onOpen(false));
  return row;
}

/** `state.offer` is set when the user tried to turn the plugin on before downloading. */
export function renderCodePluginDetail(host, id, state, { notify, onChanged }) {
  const plugin = getCodePlugin(id);
  const box = el("div", "ai-agent-skill-detail ai-agent-code-plugin");
  host.replaceChildren(box);
  const redraw = () => { if (box.isConnected) void draw(); };

  const enable = () => { setPluginEnabled(id, true); state.offer = false; onChanged?.(); };
  const useOnline = () => { enable(); notify("warn", CPP_ONLINE_NOTE); redraw(); };

  async function start(key, run) {
    const task = { percent: 0, abort: new AbortController(), redraw };
    downloads.set(key, task);
    redraw();
    const progress = (percent) => { if (percent !== task.percent) { task.percent = percent; task.redraw(); } };
    try {
      await run(progress, task.abort.signal);
      if (state.offer) enable();
      notify("ok", "اكتمل التنزيل.");
    } catch (error) {
      if (!task.abort.signal.aborted) notify("err", `فشل التنزيل: ${error?.message || error}`);
      else if (id === "cpp" && state.offer) { enable(); notify("warn", CPP_ONLINE_NOTE); }
    }
    downloads.delete(key);
    task.redraw();
    redraw();
  }

  function row({ key, title, download, unpacked, installed, run, remove }) {
    const line = el("div", "ai-agent-code-plugin__row");
    const copy = el("div");
    copy.append(el("strong", "", installed ? `${title} ✅` : title), el("span", "", sizes(download, unpacked)));
    const task = downloads.get(key);
    if (task) task.redraw = redraw;
    line.append(copy, task
      ? button(`${task.percent}% · إلغاء`, () => task.abort.abort())
      : installed
        ? button("حذف", async () => { await remove(); redraw(); })
        : button("تنزيل", () => void start(key, run), true));
    return line;
  }

  async function draw() {
    const status = await pluginDownload(id);
    const packs = id === "python" ? await installedPacks() : [];
    const nodes = [el("p", "", plugin.description)];
    if (!plugin.ready) nodes.push(el("p", "ai-agent-code-plugin__note", "التشغيل داخل المحادثة يصل في تحديث قريب. يمكنك تجهيز الإضافة من الآن."));
    const enabled = isPluginEnabled(id);
    if (state.offer && !status.installed) {
      nodes.push(el("p", "ai-agent-code-plugin__note", id === "cpp" ? "نزّل المترجم لتشغيل أسرع داخل المتصفح، أو ألغِ لاستخدام المترجم عبر الإنترنت." : `تحتاج هذه الإضافة إلى تنزيل ${plugin.name} قبل تفعيلها.`));
      nodes.push(button("إلغاء", () => {
        downloads.get(id === "python" ? "basic" : id)?.abort.abort();
        if (id === "cpp") return useOnline();
        state.offer = false;
        redraw();
      }));
    } else {
      nodes.push(button(enabled ? "إيقاف الإضافة" : "تفعيل الإضافة", async () => {
        if (enabled) setPluginEnabled(id, false);
        else if (!(await enableIfReady(id))) state.offer = true;
        onChanged?.();
        redraw();
      }, !enabled));
      if (enabled && id === "cpp" && !status.installed) nodes.push(el("p", "ai-agent-code-plugin__note", CPP_ONLINE_NOTE));
    }
    if (id === "matlab") nodes.push(el("p", "", "لا تحتاج إلى أي تنزيل."));
    if (id === "cpp") {
      nodes.push(row({ key: "cpp", title: "المترجم المحلي", download: TOTAL_WASM_DOWNLOAD, unpacked: TOTAL_WASM_SIZE, installed: status.installed,
        run: (progress, signal) => downloadWasmAssets((p) => progress(p.percent), signal), remove: deleteWasmCache }));
    }
    if (id === "sql") {
      nodes.push(row({ key: "sql", title: "محرك SQLite", download: SQL_DOWNLOAD, unpacked: SQL_UNPACKED, installed: status.installed, run: downloadSqlEngine, remove: deleteSqlEngine }));
    }
    if (id === "python") {
      for (const [packId, pack] of Object.entries(PY_PACKS)) {
        const missing = withRequired(packId).filter((p) => !packs.includes(p));
        const counted = missing.length ? missing : [packId];
        const total = (key) => counted.reduce((sum, p) => sum + PY_PACKS[p][key], 0);
        nodes.push(row({ key: packId, title: pack.labelAr, download: total("download"), unpacked: total("unpacked"), installed: packs.includes(packId),
          run: (progress, signal) => downloadPack(packId, progress, signal), remove: () => deletePack(packId) }));
      }
    }
    box.replaceChildren(...nodes);
  }
  void draw();
}

/** Chat card of the suggest_plugin tool. It only opens the plugin's page; the user decides there. */
export function createPluginSuggestionCard(input) {
  const plugin = getCodePlugin(input?.plugin);
  if (!plugin) return null;
  const card = el("div", "ai-agent-code-plugin__card");
  card.dir = "rtl";
  const copy = el("div");
  copy.append(el("strong", "", `${plugin.icon} إضافة ${plugin.name}`), el("span", "", String(input.reason || plugin.description).slice(0, 200)));
  card.append(copy, button("فتح الإضافة", () => {
    window.dispatchEvent(new CustomEvent("ai-agent:open-plugins", { detail: { pluginId: plugin.id, anchor: card } }));
  }, true));
  return card;
}
