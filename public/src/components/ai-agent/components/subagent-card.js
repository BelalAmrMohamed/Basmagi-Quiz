// One card per sub-agent: task, live status and elapsed time; calls, result and tokens when expanded.
import { pick } from "../core/ui-strings.js";
import { getToolMeta } from "../core/tool-meta.js";
import { formatUsageLine } from "../core/turn-runner.js";
import { cardIcon, contentDir } from "./card-parts.js";

export function formatElapsed(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const STATUS = {
  running: { ar: "قيد التنفيذ", en: "Running" },
  done: { ar: "اكتمل", en: "Done" },
  failed: { ar: "فشل", en: "Failed" },
};

export function createSubagentCard(initial, { document = globalThis.document, renderMarkdown } = {}) {
  const node = (tag, className, text) => {
    const el = document.createElement(tag);
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const root = node("details", "ai-agent-x-card ai-agent-subagent");
  const head = node("summary", "ai-agent-x-card__head");
  const title = node("span", "ai-agent-x-card__title");
  title.dir = "auto";
  const pill = node("span", "ai-agent-x-card__pill");
  const time = node("span", "ai-agent-x-card__meta");
  time.dir = "ltr";
  const body = node("div", "ai-agent-subagent__body");
  head.append(
    cardIcon(document, "agent", "ai-agent-x-card__icon"), title, pill, time,
    cardIcon(document, "chevron", "ai-agent-x-card__chevron"),
  );
  root.append(head, body);
  const activity = node("span", "ai-agent-subagent__activity");
  activity.dir = "auto";
  const stop = node("button", "ai-agent-subagent__stop", pick({ ar: "إيقاف", en: "Stop" }));
  stop.type = "button";
  stop.hidden = true;
  head.insertBefore(activity, pill);
  head.insertBefore(stop, time);
  let onStop = null;
  stop.addEventListener("click", (event) => {
    event.preventDefault(); // do not toggle the card
    onStop?.();
    stop.disabled = true;
  });
  let record = initial;
  let timer = 0;

  const paintMeta = () => {
    const end = record.endedAt || (record.status === "running" ? Date.now() : record.startedAt);
    pill.textContent = pick(STATUS[record.status] || STATUS.failed);
    time.textContent = formatElapsed(end - record.startedAt);
  };
  const section = (label, el) => {
    const wrap = node("section", "ai-agent-subagent__section");
    wrap.append(node("div", "ai-agent-subagent__label", pick(label)), el);
    body.append(wrap);
  };

  root.update = (next) => {
    record = next;
    root.dataset.status = record.status;
    title.textContent = record.title;
    const running = record.status === "running";
    const now = running ? record.activity : null;
    activity.textContent = now ? `${now.label}${now.kind === "retrying" && now.step ? ` ${now.step}` : ""}` : "";
    activity.dataset.kind = now?.kind || "";
    stop.hidden = !running || !onStop;
    root.dir = contentDir(record.title || record.task);
    body.replaceChildren();
    const task = node("div", "ai-agent-subagent__text ai-agent-subagent__task", record.task);
    task.dir = "auto";
    section({ ar: "المهمة", en: "Task" }, task);
    if (record.calls.length) {
      const list = node("ul", "ai-agent-subagent__calls");
      for (const call of record.calls) {
        const li = node("li", `is-${call.status}`, `${getToolMeta(call.name).label}${call.target ? ` — ${call.target}` : ""}`);
        li.dir = "auto";
        list.append(li);
      }
      section({ ar: "استدعاءات الأدوات", en: "Tool calls" }, list);
    }
    const output = record.error || record.result;
    if (output) {
      const out = node("div", "ai-agent-subagent__text ai-agent-subagent__result");
      out.dir = "auto";
      if (renderMarkdown && !record.error) out.innerHTML = renderMarkdown(output);
      else out.textContent = output;
      section(record.error ? { ar: "الخطأ", en: "Error" } : { ar: "النتيجة", en: "Result" }, out);
    }
    const { input = 0, output: produced = 0 } = record.usage || {};
    const tools = record.calls.length;
    if (input || produced || tools) {
      const durationMs = record.endedAt ? record.endedAt - record.startedAt : 0;
      const usage = node("div", "ai-agent-msg-usage ai-agent-subagent__usage", formatUsageLine({ input, output: produced, tools, durationMs }));
      usage.dir = "ltr";
      body.append(usage);
    }
    paintMeta();
    if (record.status === "running" && !timer) {
      timer = setInterval(() => (root.isConnected === false ? clearInterval(timer) : paintMeta()), 1000);
      timer?.unref?.();
    } else if (record.status !== "running" && timer) {
      clearInterval(timer);
      timer = 0;
    }
  };
  // The agent loop reports the outcome here too (e.g. a Stop while it runs).
  root.updateStatus = (status) => {
    if (record.status === "running" && status !== "running") {
      root.update({ ...record, status: status === "success" ? "done" : "failed", endedAt: Date.now() });
    }
  };
  root.setStop = (fn) => { onStop = fn; stop.hidden = !fn || record.status !== "running"; };
  root.update(record);
  return root;
}
