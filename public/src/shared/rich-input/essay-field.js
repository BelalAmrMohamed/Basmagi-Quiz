// =============================================================================
// rich-input/essay-field.js
// Turns essay answer <textarea data-essay-field> elements (quiz + lesson pages)
// into the shared rich markdown input, with the same voice dictation (mic +
// live volume wave) as the AI Agent chat.
//
//   markup:  <textarea data-essay-field id=".." class=".." placeholder="..">saved markdown</textarea>
//   after inserting the markup:  mountEssayFields(containerElement)
//
// The textarea is replaced by the rich input's host element, which keeps the
// textarea's id and classes and the same members the pages already use:
//   host.value      plain text (use for "is it empty?")
//   host.markdown   the answer as markdown  <- store / grade this
//   host.disabled   lock it: stays rendered, read-only, toolbar + mic hidden
//   "input" event   fired on every user edit
// Calling mountEssayFields again is safe (already-mounted fields are skipped,
// and editors whose DOM was thrown away by a re-render are destroyed).
// =============================================================================
import { createRichInput } from "./rich-input.js";
import { createDictation } from "./dictation.js";

const live = new Set();

/** Destroys editors whose DOM was thrown away by a re-render. */
function sweep() {
  for (const inst of live) {
    if (!inst.el.isConnected) { inst.destroy(); live.delete(inst); }
  }
}

export function mountEssayFields(root = document, { onError } = {}) {
  sweep();
  root.querySelectorAll("textarea[data-essay-field]").forEach((ta) => mountEssayField(ta, { onError }));
}

/**
 * Replaces ONE textarea with the full rich markdown input (formatting toolbar,
 * mic + volume wave). Returns the rich-input instance (`rich.host` is the
 * textarea stand-in, `rich.destroy()` tears it down). Used directly by the
 * lesson comment forms, which manage their own lifetime.
 * @param {HTMLTextAreaElement} ta
 * @param {{ onError?: (msg: string) => void, maxHeight?: number, hideControlsWhenDisabled?: boolean, essay?: boolean }} [o]
 */
export function mountEssayField(ta, { onError, maxHeight = 240, hideControlsWhenDisabled = true, essay = true } = {}) {
  {
    const rich = createRichInput({
      placeholder: ta.getAttribute("placeholder") || "",
      direction: "auto",
      maxHeight,
      initialMarkdown: ta.value,
      hideControlsWhenDisabled,
    });
    const host = rich.host;
    host.id = ta.id;
    host.className += ` ${ta.className}`;
    const inline = ta.getAttribute("oninput");
    if (inline) host.setAttribute("oninput", inline); // legacy inline handler keeps working
    if (essay) rich.el.classList.add("rmci-root--essay");

    // Same mic + live volume wave as the AI Agent chat (shared dictation.js).
    // When callers omit onError, render a visible inline alert right under the field.
    let errorEl = null;
    const clearInlineError = () => {
      if (errorEl) { errorEl.remove(); errorEl = null; }
    };
    const showInlineError = (message) => {
      if (onError) return onError(message);
      if (!errorEl) {
        errorEl = document.createElement("div");
        errorEl.className = "essay-dictation-error";
        errorEl.setAttribute("role", "alert");
        rich.el.after(errorEl);
      }
      errorEl.textContent = `⚠️ ${message}`;
    };
    const dictation = createDictation({
      getText: () => host.value,
      setText: (value) => {
        host.value = value;
        host.dispatchEvent(new Event("input", { bubbles: true })); // programmatic writes are silent
      },
      focus: () => rich.focus("end"),
      onError: showInlineError,
      onClearError: clearInlineError,
    });
    if (dictation.micBtn) rich.endSlot.appendChild(dictation.micBtn);
    rich.endSlot.appendChild(dictation.waveEl);

    const disabled = ta.disabled;
    ta.replaceWith(rich.el);
    if (dictation.firefoxWarningEl) rich.el.before(dictation.firefoxWarningEl);
    host.disabled = disabled;

    // Locking the answer (after "check") must also end a running dictation.
    // For essay fields, toggle `.is-expanded` so single-line input renders as a
    // compact pill ([T] [input] [mic]) and smoothly morphs into the stacked card
    // as soon as text wraps past one line, has newlines, or the toolbar opens.
    let expandCleanup = () => {};
    if (essay) {
      const shell = rich.el.querySelector(".rmci-editor");
      const toolbarSlot = rich.el.querySelector(".rmci-toolbar-slot");
      const scroller = rich.el.querySelector(".rmci-scroll");
      let expanded = false;
      let rafId = 0;
      let activeAnim = null;
      const reducedMotion = () => document.documentElement?.dataset?.motion === "reduced";

      const shouldExpand = () => {
        if (host.disabled) return false;
        if (toolbarSlot && !toolbarSlot.hidden) return true;
        const thumbs = shell?.querySelector(":scope > .essay-attach__thumbs");
        if (thumbs && thumbs.children.length > 0) return true;
        const pm = rich.el.querySelector(".ProseMirror");
        if (!pm) return false;
        // Multiple block nodes (including empty Enter lines, lists, headings, code blocks) always expand.
        if (pm.children.length > 1 || pm.querySelector("pre, ul, ol, blockquote, h1, h2, h3, h4, h5, h6, br.ProseMirror-trailingBreak + br")) {
          return true;
        }
        const text = (host.value || "").replace(/\r/g, "");
        if (text.includes("\n")) return true;
        if (!text.trim()) return false;
        const style = getComputedStyle(pm);
        const lineHeight = parseFloat(style.lineHeight) || 24;
        const height = pm.getBoundingClientRect().height;
        if (height > lineHeight * 1.55) return true;
        // Hysteresis when already expanded: only collapse back to the narrower
        // pill slot if the single line comfortably fits with room for [T] & [mic].
        if (expanded && scroller) {
          const p = pm.firstElementChild;
          if (p) {
            const range = document.createRange();
            range.selectNodeContents(p);
            const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
            if (rects.length > 1) return true;
            const textWidth = rects[0]?.width || 0;
            const availableForPill = scroller.clientWidth - 96;
            if (availableForPill > 0 && textWidth > availableForPill) return true;
          }
        }
        return false;
      };

      const applyExpanded = (next, animate = true) => {
        if (next === expanded) return;
        const canAnimate = animate && shell && !reducedMotion() && typeof shell.animate === "function";
        const beforeH = canAnimate ? shell.getBoundingClientRect().height : 0;
        expanded = next;
        rich.el.classList.toggle("is-expanded", expanded);
        if (canAnimate && beforeH > 0) {
          activeAnim?.cancel();
          const afterH = shell.scrollHeight;
          if (Math.abs(afterH - beforeH) > 2) {
            activeAnim = shell.animate(
              [{ height: `${beforeH}px`, overflow: "hidden" }, { height: `${afterH}px`, overflow: "hidden" }],
              { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
            );
            activeAnim.onfinish = () => { activeAnim = null; };
            activeAnim.oncancel = () => { activeAnim = null; };
          }
        }
      };

      const scheduleSync = (animate = true) => {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (!rich.el.isConnected) return;
          applyExpanded(shouldExpand(), animate);
        });
      };

      const onInput = () => scheduleSync(true);
      host.addEventListener("input", onInput);
      shell?.addEventListener("essay-thumbs-change", onInput);
      const attrWatch = new MutationObserver(() => scheduleSync(true));
      if (toolbarSlot) attrWatch.observe(toolbarSlot, { attributes: true, attributeFilter: ["hidden"] });
      attrWatch.observe(rich.el, { attributes: true, attributeFilter: ["class"] });
      const ro = typeof ResizeObserver === "function" && shell ? new ResizeObserver(() => scheduleSync(false)) : null;
      ro?.observe(shell);
      // Initial state without transition flicker (e.g. restored multi-line saved answer).
      scheduleSync(false);

      expandCleanup = () => {
        if (rafId) cancelAnimationFrame(rafId);
        activeAnim?.cancel();
        host.removeEventListener("input", onInput);
        shell?.removeEventListener("essay-thumbs-change", onInput);
        attrWatch.disconnect();
        ro?.disconnect();
      };
    }

    const lockWatch = new MutationObserver(() => {
      if (host.disabled && dictation.isActive()) dictation.stop();
    });
    lockWatch.observe(rich.el, { attributes: true, attributeFilter: ["class"] });
    const destroy = rich.destroy;
    rich.destroy = () => {
      expandCleanup();
      lockWatch.disconnect();
      dictation.stop();
      clearInlineError();
      dictation.firefoxWarningEl?.remove();
      destroy();
    };
    live.add(rich);
    return rich;
  }
}
