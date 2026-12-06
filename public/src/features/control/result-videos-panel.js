// =============================================================================
// public/src/features/control/result-videos-panel.js
// Developer-only "فيديوهات صفحة النتيجة" panel on /control: pick a file, it is compressed in the
// browser (result-video-compress.js), then uploaded to the result-videos bucket through signed URLs
// (api/_resultVideos.js). Developers also edit the score range / theme, switch videos on or off,
// and delete them here. The result page then shows a video by the score band.
// =============================================================================
import { getToken, getAdminRoleInfo, isAdminAuthenticated } from "../../shared/adminAuth.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { RESULT_VIDEO_BUCKET, RESULT_VIDEO_THEMES, bandCoverage } from "../../shared/result-video-pick.js";
import { compressVideo, makePoster, formatMB, MB, COMPRESS_LIMITS } from "./result-video-compress.js";

const $ = (id) => document.getElementById(id);

async function call(action, body = {}) {
  const res = await fetch("/api/admin", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}` },
    body: JSON.stringify({ action, ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "تعذر تنفيذ العملية.");
  return data;
}

function say(text, isError = false) {
  const m = $("rvMsg");
  m.textContent = text || "";
  m.classList.toggle("rv-msg--error", !!text && isError);
}

function opt(select, value, label) {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = label;
  select.append(o);
}

function themeSelect(value) {
  const s = document.createElement("select");
  for (const t of RESULT_VIDEO_THEMES) opt(s, t.id, t.label);
  s.value = value;
  return s;
}

function numberInput(value, label) {
  const i = document.createElement("input");
  i.type = "number";
  i.min = "0";
  i.max = "100";
  i.step = "1";
  i.value = String(value);
  i.setAttribute("aria-label", label);
  i.className = "rv-num";
  return i;
}

// ── state of the file being prepared ───────────────────────────────────────────
let prepared = null; // { blob, poster, durationSec, bytes, previewUrl }
let working = false;
let abort = null;

function resetPrepared() {
  if (prepared?.previewUrl) URL.revokeObjectURL(prepared.previewUrl);
  prepared = null;
  $("rvPreview").hidden = true;
  $("rvPreviewVideo").removeAttribute("src");
  $("rvInfo").textContent = "";
  $("rvProgress").hidden = true;
  refreshSaveState();
}

function refreshSaveState() {
  $("rvSaveBtn").disabled = working || !prepared || !$("rvTitle").value.trim();
}

function applyThemeDefaults() {
  const t = RESULT_VIDEO_THEMES.find((x) => x.id === $("rvTheme").value);
  if (!t) return;
  $("rvMin").value = String(t.min);
  $("rvMax").value = String(t.max);
}

async function onFileChosen() {
  const file = $("rvFile").files?.[0];
  resetPrepared();
  say("");
  if (!file) return;
  if (!file.type.startsWith("video/")) return say("اختر ملف فيديو.", true);
  if (file.size > 500 * MB) return say("الملف الأصلي كبير جداً (أكثر من 500MB).", true);

  working = true;
  refreshSaveState();
  abort = new AbortController();
  $("rvCancelBtn").hidden = false;
  const progress = $("rvProgress");
  progress.hidden = false;
  progress.value = 0;
  say(`جارٍ الضغط… (الأصل ${formatMB(file.size)})`);
  try {
    const out = await compressVideo(file, {
      signal: abort.signal,
      onProgress: (p, attempt) => {
        progress.value = p;
        say(`جارٍ الضغط… ${Math.round(p * 100)}%${attempt > 1 ? ` (محاولة ${attempt}: جودة أقل لتصغير الحجم)` : ""}`);
      },
    });
    const poster = await makePoster(file, out.durationSec);
    prepared = { blob: out.blob, poster, durationSec: out.durationSec, bytes: out.bytes, previewUrl: URL.createObjectURL(out.blob) };
    $("rvPreviewVideo").src = prepared.previewUrl;
    $("rvPreview").hidden = false;
    $("rvInfo").textContent =
      `${formatMB(file.size)} ← ${formatMB(out.bytes)} (${Math.round((1 - out.bytes / file.size) * 100)}% أصغر) · ` +
      `${out.width}×${out.height} · ${out.durationSec} ثانية · صورة مصغّرة ${Math.round(poster.size / 1024)}KB`;
    say(out.warnings.join(" "), out.warnings.length > 0);
    if (!$("rvTitle").value.trim()) $("rvTitle").value = file.name.replace(/\.[^.]+$/, "").slice(0, 120);
  } catch (e) {
    if (e?.name === "AbortError") say("تم إلغاء الضغط.");
    else say(e.message || "فشل الضغط.", true);
  } finally {
    working = false;
    abort = null;
    $("rvCancelBtn").hidden = true;
    progress.hidden = true;
    refreshSaveState();
  }
}

async function upload(ev) {
  ev.preventDefault();
  if (!prepared || working) return;
  working = true;
  refreshSaveState();
  say("جارٍ الرفع…");
  let id = null;
  try {
    const prep = await call("result-video-prepare", {
      videoSize: prepared.blob.size, videoMime: "video/mp4",
      posterSize: prepared.poster.size, posterMime: "image/webp",
    });
    id = prep.id;
    const sb = await ensureSharedSupabaseClient();
    if (!sb) throw new Error("تعذر الاتصال بالتخزين.");
    const bucket = sb.storage.from(RESULT_VIDEO_BUCKET);
    const [v, p] = await Promise.all([
      bucket.uploadToSignedUrl(prep.video.path, prep.video.token, prepared.blob, { contentType: "video/mp4" }),
      bucket.uploadToSignedUrl(prep.poster.path, prep.poster.token, prepared.poster, { contentType: "image/webp" }),
    ]);
    if (v.error || p.error) throw new Error((v.error || p.error).message || "فشل رفع الملفات.");
    await call("result-video-save", {
      id,
      theme: $("rvTheme").value,
      title: $("rvTitle").value,
      credit: $("rvCredit").value,
      durationSec: prepared.durationSec,
      minPct: Number($("rvMin").value),
      maxPct: Number($("rvMax").value),
    });
    say("تم الرفع. الفيديو مُفعّل الآن.");
    $("rvFile").value = "";
    $("rvTitle").value = "";
    $("rvCredit").value = "";
    resetPrepared();
    await refreshList();
  } catch (e) {
    // The server already cleaned up when `save` failed; this covers a failed upload step.
    if (id) await call("storage-release", { bucket: RESULT_VIDEO_BUCKET, paths: [`${id}/video.mp4`, `${id}/poster.webp`] }).catch(() => {});
    say(e.message || "فشل الرفع.", true);
  } finally {
    working = false;
    refreshSaveState();
  }
}

// ── list ────────────────────────────────────────────────────────────────────────
function renderCoverage(videos) {
  const host = $("rvBands");
  host.replaceChildren(
    ...bandCoverage(videos).map((b) => {
      const chip = document.createElement("span");
      chip.className = "rv-band" + (b.count === 0 ? " rv-band--empty" : "");
      chip.textContent = `${b.min}–${b.max}%: ${b.count === 0 ? "لا فيديو" : `${b.count} فيديو`}`;
      return chip;
    }),
  );
}

function renderRow(v, publicUrl) {
  const row = document.createElement("div");
  row.className = "rv-row" + (v.enabled ? "" : " rv-row--off");

  const thumb = document.createElement("img");
  thumb.className = "rv-thumb";
  thumb.alt = "";
  thumb.loading = "lazy";
  thumb.src = publicUrl(v.poster_path);

  const title = document.createElement("input");
  title.type = "text";
  title.maxLength = 120;
  title.value = v.title;
  title.className = "rv-title";
  title.setAttribute("aria-label", "العنوان");

  const theme = themeSelect(v.theme);
  theme.setAttribute("aria-label", "الموضوع");
  const min = numberInput(v.min_pct, "من نسبة");
  const max = numberInput(v.max_pct, "إلى نسبة");
  const range = document.createElement("span");
  range.className = "rv-range";
  range.append(min, document.createTextNode("–"), max, document.createTextNode("%"));

  const credit = document.createElement("input");
  credit.type = "text";
  credit.maxLength = 200;
  credit.value = v.credit || "";
  credit.placeholder = "المصدر";
  credit.className = "rv-credit";
  credit.setAttribute("aria-label", "المصدر");

  const on = document.createElement("label");
  on.className = "rv-on";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = v.enabled;
  on.append(cb, document.createTextNode(" مفعّل"));

  const meta = document.createElement("span");
  meta.className = "rv-meta";
  meta.textContent = `${formatMB(v.size_bytes)} · ${v.duration_sec ?? "?"}ث`;

  const save = document.createElement("button");
  save.type = "button";
  save.className = "btn-nav";
  save.textContent = "حفظ";
  const del = document.createElement("button");
  del.type = "button";
  del.className = "btn-nav rv-del";
  del.textContent = "حذف";
  const open = document.createElement("a");
  open.href = publicUrl(v.video_path);
  open.target = "_blank";
  open.rel = "noopener";
  open.className = "rv-open";
  open.textContent = "معاينة";

  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      await call("result-video-update", {
        id: v.id, title: title.value, credit: credit.value, theme: theme.value,
        minPct: Number(min.value), maxPct: Number(max.value), enabled: cb.checked,
      });
      say("تم الحفظ.");
      await refreshList();
    } catch (e) { say(e.message, true); }
    finally { save.disabled = false; }
  });
  del.addEventListener("click", async () => {
    if (!confirm(`حذف الفيديو "${v.title}" نهائياً؟`)) return;
    del.disabled = true;
    try {
      await call("result-video-delete", { id: v.id });
      say("تم الحذف.");
      await refreshList();
    } catch (e) { say(e.message, true); del.disabled = false; }
  });

  const fields = document.createElement("div");
  fields.className = "rv-fields";
  fields.append(title, theme, range, credit);
  const actions = document.createElement("div");
  actions.className = "rv-actions";
  actions.append(on, meta, open, save, del);
  const body = document.createElement("div");
  body.className = "rv-body";
  body.append(fields, actions);
  row.append(thumb, body);
  return row;
}

async function refreshList() {
  const host = $("rvList");
  try {
    const { videos } = await call("result-video-list");
    const sb = await ensureSharedSupabaseClient();
    const publicUrl = (p) => (sb && p ? sb.storage.from(RESULT_VIDEO_BUCKET).getPublicUrl(p).data.publicUrl : "");
    renderCoverage(videos);
    host.replaceChildren(...(videos.length ? videos.map((v) => renderRow(v, publicUrl)) : [Object.assign(document.createElement("p"), { className: "admin-hint", textContent: "لا توجد فيديوهات بعد." })]));
    const total = videos.reduce((n, v) => n + Number(v.size_bytes || 0), 0);
    $("rvTotal").textContent = videos.length ? `${videos.length} فيديو · ${formatMB(total)}` : "";
  } catch (e) {
    host.textContent = e.message;
  }
}

function init() {
  const section = $("resultVideosSection");
  if (!section || !isAdminAuthenticated() || !getAdminRoleInfo()?.isOwner) return; // developers only
  section.hidden = false;
  for (const t of RESULT_VIDEO_THEMES) opt($("rvTheme"), t.id, t.label);
  applyThemeDefaults();
  $("rvHint").textContent =
    `يُضغط الفيديو في المتصفح قبل الرفع (MP4، حتى 480p، ${COMPRESS_LIMITS.maxDurationSec} ثانية، الهدف 3MB، الحد 6MB). ` +
    "تظهر الفيديوهات في صفحة النتيجة حسب النسبة، ولا تبدأ إلا بضغطة من الطالب.";
  $("rvTheme").addEventListener("change", applyThemeDefaults);
  $("rvFile").addEventListener("change", onFileChosen);
  $("rvTitle").addEventListener("input", refreshSaveState);
  $("rvCancelBtn").addEventListener("click", () => abort?.abort());
  $("rvForm").addEventListener("submit", upload);
  void refreshList();
}

init();
