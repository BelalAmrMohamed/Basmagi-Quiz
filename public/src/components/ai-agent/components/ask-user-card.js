// =============================================================================
// public/src/components/ai-agent/components/ask-user-card.js
// Claude.ai-style interactive question card for the `ask_user` tool:
// Supports single-choice (radio), multi-choice (checkbox), optional custom
// answer inputs, and free-text/essay questions.
// =============================================================================

/**
 * Renders an inline interactive question card and returns a Promise resolving
 * to the formatted answer string (sent back to the model as the tool result).
 *
 * @param {object} input - `{ title?: string, questions: Array<{id?, question, type, options?, allowCustom?, placeholder?}> }`
 * @param {{ container: HTMLElement, signal?: AbortSignal }} opts
 * @returns {Promise<string>}
 */
export function promptAskUserCard(input, { container, signal } = {}) {
  const questions = Array.isArray(input?.questions) ? input.questions.slice(0, 5) : [];
  if (!questions.length) {
    return Promise.resolve("No questions were provided.");
  }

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
      legend.textContent = `${idx + 1}. ${String(q?.question || "")}`;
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
          span.textContent = optText;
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
          if (qType === "multi") {
            if (customVal) selected.push(customVal);
            return { id: qId, question: q.question, answer: selected.join(", ") };
          }
          return { id: qId, question: q.question, answer: customVal || selected[0] || "" };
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

    footer.append(submitBtn, skipBtn);
    form.appendChild(footer);
    card.appendChild(form);

    let settled = false;
    const finish = (skipped, answers) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener?.("abort", onAbort);
      card.classList.add("is-answered");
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

    const onAbort = () => finish(true, []);
    signal?.addEventListener?.("abort", onAbort, { once: true });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      finish(false, collectors.map((fn) => fn()));
    });
    skipBtn.addEventListener("click", () => finish(true, []));

    if (container) {
      container.appendChild(card);
      container.scrollTop = container.scrollHeight;
    }
    const firstInput = form.querySelector("textarea, input[type='text'], input[type='radio'], input[type='checkbox']");
    firstInput?.focus?.();
  });
}
