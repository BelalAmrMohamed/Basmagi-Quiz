// =============================================================================
// public/src/components/ai-agent/components/ask-user-card.js
// Claude.ai-style interactive question card for the `ask_user` tool:
// Supports single-choice (radio), multi-choice (checkbox), optional custom
// answer inputs, and free-text/essay questions.
// =============================================================================

import { createAskSummary, buildAskRecord } from "./ask-summary.js";

/** Wraps a bare TeX string (e.g. `O(\\log n)`) in `$…$` so it renders as math. */
export function toMathMarkdown(text) {
  const s = String(text || "");
  if (!/\\[a-zA-Z]+/.test(s) || /[$`\u0600-\u06FF]/.test(s) || s.includes("\\(") || s.includes("\\[")) return s;
  return `$${s}$`;
}

/**
 * Renders an inline interactive question card and returns a Promise resolving
 * to the formatted answer string (sent back to the model as the tool result).
 *
 * @param {object} input - `{ title?: string, questions: Array<{id?, question, type, options?, allowCustom?, placeholder?}> }`
 * @param {{ container: HTMLElement, signal?: AbortSignal, renderMarkdown?: (md: string) => string }} opts
 * @returns {Promise<string>}
 */
export function promptAskUserCard(input, { container, signal, renderMarkdown, onSettle } = {}) {
  const questions = Array.isArray(input?.questions) ? input.questions.slice(0, 5) : [];
  if (!questions.length) {
    return Promise.resolve("No questions were provided.");
  }

  // renderMarkdown is the app's sanitising renderer; without it the text stays plain.
  const setRich = (el, text) => {
    if (renderMarkdown) el.innerHTML = renderMarkdown(toMathMarkdown(text));
    else el.textContent = text;
  };

  return new Promise((resolve) => {
    const card = document.createElement("div");
    card.className = "ai-agent-ask-card";
    card.dir = "auto";

    const header = document.createElement("div");
    header.className = "ai-agent-ask-card__header";
    header.textContent = String(input?.title || "أسئلة سريعة لتوضيح طلبك").trim();
    card.appendChild(header);

    const form = document.createElement("form");
    form.className = "ai-agent-ask-card__form";

    const collectors = [];

    questions.forEach((q, idx) => {
      const qId = String(q?.id || `q${idx + 1}`);
      const qType = ["single", "multi", "text"].includes(q?.type) ? q.type : "single";
      const options = Array.isArray(q?.options) ? q.options.map(String).filter(Boolean) : [];
      const allowCustom = q?.allowCustom !== false;

      const block = document.createElement("fieldset");
      block.className = "ai-agent-ask-card__q";

      const legend = document.createElement("legend");
      legend.className = "ai-agent-ask-card__prompt";
      legend.dir = "auto";
      setRich(legend, String(q?.question || ""));
      block.appendChild(legend);

      if (qType === "text" || !options.length) {
        const ta = document.createElement("textarea");
        ta.className = "ai-agent-ask-card__textarea";
        ta.rows = 2;
        ta.placeholder = String(q?.placeholder || "اكتب إجابتك هنا…");
        block.appendChild(ta);
        collectors.push(() => ({
          id: qId,
          question: q.question,
          answer: ta.value.trim(),
        }));
      } else {
        const optsWrap = document.createElement("div");
        optsWrap.className = "ai-agent-ask-card__options";
        const groupName = `ask_${Date.now()}_${idx}`;
        const inputs = [];

        options.forEach((optText) => {
          const label = document.createElement("label");
          label.className = "ai-agent-ask-card__option";
          const inp = document.createElement("input");
          inp.type = qType === "multi" ? "checkbox" : "radio";
          inp.name = groupName;
          inp.value = optText;
          const span = document.createElement("span");
          span.dir = "auto";
          setRich(span, optText);
          label.append(inp, span);
          optsWrap.appendChild(label);
          inputs.push(inp);
        });
        block.appendChild(optsWrap);

        let customInput = null;
        if (allowCustom) {
          customInput = document.createElement("input");
          customInput.type = "text";
          customInput.className = "ai-agent-ask-card__custom";
          customInput.placeholder = String(q?.placeholder || "إجابة أخرى (اختياري)…");
          if (qType === "single") {
            customInput.addEventListener("input", () => {
              if (customInput.value.trim()) {
                for (const inp of inputs) inp.checked = false;
              }
            });
            for (const inp of inputs) {
              inp.addEventListener("change", () => {
                if (inp.checked) customInput.value = "";
              });
            }
          }
          block.appendChild(customInput);
        }

        collectors.push(() => {
          const selected = inputs.filter((i) => i.checked).map((i) => i.value);
          const customVal = customInput ? customInput.value.trim() : "";
          const custom = customVal && (qType === "multi" || !selected.includes(customVal)) ? customVal : "";
          if (qType === "multi") {
            if (customVal) selected.push(customVal);
            return { id: qId, question: q.question, answer: selected.join(", "), chosen: selected, custom };
          }
          return { id: qId, question: q.question, answer: customVal || selected[0] || "", chosen: customVal ? [customVal] : selected, custom };
        });
      }

      form.appendChild(block);
    });

    const footer = document.createElement("div");
    footer.className = "ai-agent-ask-card__footer";

    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = "ai-agent-ask-card__submit";
    submitBtn.textContent = "إرسال الإجابات";

    const skipBtn = document.createElement("button");
    skipBtn.type = "button";
    skipBtn.className = "ai-agent-ask-card__skip";
    skipBtn.textContent = "تخطي";

    const makeBtn = (cls, text) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls;
      b.textContent = text;
      return b;
    };
    const backBtn = makeBtn("ai-agent-ask-card__nav", "السابق");
    const nextBtn = makeBtn("ai-agent-ask-card__submit", "التالي");
    const step = document.createElement("span");
    step.className = "ai-agent-ask-card__step";
    step.dir = "ltr";
    step.setAttribute("aria-live", "polite");

    // One question at a time: every block stays in the form (answers are kept), only one is shown.
    const blocks = Array.from(form.children);
    const total = blocks.length;
    let current = 0;
    const showStep = (index, focus = true) => {
      current = Math.max(0, Math.min(index, total - 1));
      blocks.forEach((b, i) => { b.hidden = i !== current; });
      step.textContent = `${current + 1} / ${total}`;
      step.hidden = backBtn.hidden = total < 2;
      backBtn.disabled = current === 0;
      nextBtn.hidden = current === total - 1;
      submitBtn.hidden = current !== total - 1;
      if (focus) blocks[current].querySelector("textarea, input")?.focus?.();
    };
    backBtn.addEventListener("click", () => showStep(current - 1));
    nextBtn.addEventListener("click", () => showStep(current + 1));

    const navGroup = document.createElement("div");
    navGroup.className = "ai-agent-ask-card__nav-group";
    navGroup.append(backBtn, nextBtn, submitBtn);

    const metaGroup = document.createElement("div");
    metaGroup.className = "ai-agent-ask-card__meta-group";
    metaGroup.append(step, skipBtn);

    footer.append(navGroup, metaGroup);
    form.appendChild(footer);
    card.appendChild(form);
    showStep(0, false);

    let settled = false;
    const finish = (skipped, answers, cancelled = false) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener?.("abort", onAbort);
      card.classList.add("is-answered");
      const record = buildAskRecord(input, answers, cancelled ? "cancelled" : skipped ? "skipped" : "answered");
      onSettle?.(record);
      // The form is replaced by a compact read-only summary.
      card.replaceWith?.(createAskSummary(record, { document, setRich }));
      // Show every question again so the answered card reads as a record.
      blocks.forEach((b) => { b.hidden = false; });
      footer.hidden = true;
      form.querySelectorAll("input, textarea, button").forEach((el) => {
        el.disabled = true;
      });
      if (skipped) {
        resolve("The user skipped these questions. Proceed with reasonable defaults.");
        return;
      }
      const lines = answers.map((a, i) => `${i + 1}. ${a.question}\n   Answer: ${a.answer || "(no answer)"}`);
      resolve(`User answers:\n${lines.join("\n")}`);
    };

    const onAbort = () => finish(true, [], true);
    signal?.addEventListener?.("abort", onAbort, { once: true });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      // Enter inside an input moves to the next question instead of sending early.
      if (current < total - 1) return showStep(current + 1);
      finish(false, collectors.map((fn) => fn()));
    });
    skipBtn.addEventListener("click", () => finish(true, []));

    if (container) {
      container.appendChild(card);
      container.scrollTop = container.scrollHeight;
      // Again after layout/KaTeX sizing, so the footer is not left under the composer.
      globalThis.requestAnimationFrame?.(() => card.scrollIntoView?.({ block: "nearest" }));
    }
    const firstInput = form.querySelector("textarea, input[type='text'], input[type='radio'], input[type='checkbox']");
    firstInput?.focus?.({ preventScroll: true });
  });
}
