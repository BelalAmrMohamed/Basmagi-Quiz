import { attachmentFlag, describeAttachment } from "./chat-attachments.js";
import { pick } from "./ui-strings.js";
import { stepLabel, thinkingLabel, toolsLabel } from "./thinking-labels.js";
import { getToolStatusLabel } from "./tool-meta.js";

export function createMessageRenderer(deps) {
  const {
    document, messagesEl, renderMarkdown, decorateMessageTokens, getPageActions, getQuickAccessMentionDefinitions,
    pageKey, options, openAttachmentPreviewModal, iconForAttachment, addCopyButton, addSpeakButton, addEditButton,
    onBranchConversation, resetErrorDedup,
  } = deps;

// attachment object -> its card, so a card can be updated when the item it stands for finishes restoring.
const cardsByAttachment = new WeakMap();

/** Shows / clears the "unavailable" chip on the card of one attachment (see attachmentFlag). */
function syncAttachmentCard(att) {
  const card = att && typeof att === "object" ? cardsByAttachment.get(att) : null;
  if (!card) return;
  const flag = attachmentFlag(att);
  if (att.hydration) card.dataset.hydration = att.hydration;
  else delete card.dataset.hydration;
  card.classList.toggle("is-unavailable", !!flag);
  const chip = card.querySelector(".ai-agent-msg-attachment-flag");
  if (flag && !chip) {
    const el = document.createElement("span");
    el.className = "ai-agent-msg-attachment-flag";
    el.dataset.flag = flag.kind;
    el.textContent = pick(flag.label);
    (card.querySelector(".ai-agent-msg-attachment-text") || card).appendChild(el);
  } else if (!flag && chip) chip.remove();
}
function syncAttachmentCards(history) {
  for (const m of history || []) for (const att of m?.attachments || []) syncAttachmentCard(att);
}

function appendMessage(role, content, attachmentsForDisplay, historyIndex) {
  // Wrapper around the bubble itself — copy/edit controls live in this
  // wrapper, BELOW the bubble, rather than inside/on top of it (an
  // earlier version pinned them absolutely inside the bubble's own
  // bottom-right corner, which visually sat "on" the message text; see
  // the request that reverted this). The wrapper shares the bubble's
  // own alignment (flex-start for user/right, flex-end for
  // assistant/left, per .ai-agent-msg--user/--assistant) so the
  // controls end up under the correct edge of the bubble, not
  // full-width under the whole message column.
  const wrap = document.createElement("div");
  wrap.className = `ai-agent-msg-wrap ai-agent-msg-wrap--${role}`;

  const el = document.createElement("div");
  el.className = `ai-agent-msg ai-agent-msg--${role}`;

  // Attachments are cards ABOVE the bubble (not inside it), like claude.ai: image thumbnails stand on
  // their own, everything else is a card with a coloured icon tile, a title and a one-line subtitle.
  const attachmentCards = (Array.isArray(attachmentsForDisplay) ? attachmentsForDisplay : []).filter((att) => att?.name || att?.title);
  if (attachmentCards.length) {
    const row = document.createElement("div");
    row.className = "ai-agent-msg-attachments";
    attachmentCards.forEach((att, index) => {
      const info = describeAttachment(att);
      const card = document.createElement("button");
      card.type = "button";
      card.className = `ai-agent-msg-attachment${info.thumb ? " ai-agent-msg-attachment--thumb" : ""}`;
      card.dataset.accent = info.accent;
      card.style.setProperty("--i", String(index));
      card.title = info.title;
      const visual = document.createElement("span");
      visual.className = "ai-agent-msg-attachment-visual";
      if (info.thumb) {
        const img = document.createElement("img");
        img.src = info.thumb;
        img.alt = info.title;
        img.decoding = "async";
        visual.appendChild(img);
      } else {
        visual.innerHTML = iconForAttachment(att.kind ? att : { kind: "file" });
        if (info.badge) {
          const badge = document.createElement("span");
          badge.className = "ai-agent-msg-attachment-badge";
          badge.textContent = info.badge;
          visual.appendChild(badge);
        }
      }
      card.appendChild(visual);
      if (!info.thumb) {
        const text = document.createElement("span");
        text.className = "ai-agent-msg-attachment-text";
        const nameSpan = document.createElement("span");
        nameSpan.className = "ai-agent-msg-attachment-name";
        nameSpan.textContent = info.title;
        text.appendChild(nameSpan);
        if (info.subtitle) {
          const sub = document.createElement("span");
          sub.className = "ai-agent-msg-attachment-sub";
          sub.textContent = info.subtitle;
          text.appendChild(sub);
        }
        card.appendChild(text);
      }
      // Same preview as a pending tile (see buildAttachmentTile) — a sent message's attachment carries the
      // same {kind, title|name, summary, payload} shape, whether fresh or reloaded from IndexedDB history.
      card.addEventListener("click", (e) => {
        e.stopPropagation();
        openAttachmentPreviewModal(att, card);
      });
      row.appendChild(card);
      cardsByAttachment.set(att, card);
      syncAttachmentCard(att);
    });
    wrap.appendChild(row);
  }

  if (content) {
    // Both roles render through the same markdown pipeline now — a user
    // prompt containing e.g. a fenced code block, a list, or **bold**
    // should render just like an assistant reply does, not show up as
    // raw markdown syntax. renderMarkdown() already handles per-line
    // RTL/LTR direction internally (via scanDirections/_processElement),
    // so this also keeps the "mixed Arabic/English line" behavior that
    // _processByLine used to provide directly.
    el.insertAdjacentHTML("beforeend", renderMarkdown(content));
    decorateMessageTokens(el, {
      getCommands: () => getPageActions(pageKey, options.actions),
      getMentions: getQuickAccessMentionDefinitions,
    });
  }

  // An attachments-only message has no text bubble; the cards stand alone.
  if (!content && attachmentCards.length) el.hidden = true;
  wrap.appendChild(el);

  // Controls row — copy (+ edit, for user messages) — sits BELOW the
  // bubble as a sibling inside `wrap`, not layered inside/on top of the
  // bubble itself. Only created when there's at least one control to
  // show, so a bubble with neither (e.g. an assistant message that
  // somehow has no copy-able content) doesn't reserve empty space for
  // nothing.
  let controls = null;
  function ensureControls() {
    if (!controls) {
      controls = document.createElement("div");
      controls.className = `ai-agent-msg-controls ai-agent-msg-controls--${role}`;
      wrap.appendChild(controls);
    }
    return controls;
  }

  if (content) {
    addCopyButton(ensureControls(), content);
    if (role === "assistant") {
      addSpeakButton(ensureControls(), content);
    }
  }
  // Edit is only offered for user prompts with real text and a known
  // position in `history` (loadConversation's re-render also supplies
  // this — see below), and only when the caller actually wants
  // branching (onBranchConversation supplied) — otherwise the button
  // would be dead UI on pages that don't opt in.
  if (role === "user" && content && typeof historyIndex === "number" && onBranchConversation) {
    addEditButton(ensureControls(), el, historyIndex);
  }

  if (messagesEl.querySelector(".ai-agent-msg--empty")) {
    messagesEl.innerHTML = "";
  }
  messagesEl.appendChild(wrap);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  resetErrorDedup();
  return el;
}

const THINKING_CHEVRON =
  '<svg class="ai-agent-thinking-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

/**
 * Updates a thinking block in place. Direction and label language follow the
 * same `dir` (rtl -> Arabic label, ltr -> English label). A turn has ONE block: each agent step writes its
 * thinking into its own section (`step`), and `addDurationMs` adds that step's time to the total the label shows
 * ("Thinking…" while a step is live, "Thought for Ns" with the sum once none is).
 * @param {HTMLDetailsElement} block
 * @param {{text?: string, step?: number, dir?: "rtl"|"ltr", live?: boolean, durationMs?: number, addDurationMs?: number, collapse?: boolean}} patch
 */
function updateThinkingBlock(block, patch = {}) {
  if (!block) return;
  const body = block.querySelector(".ai-agent-thinking-body");
  const label = block.querySelector(".ai-agent-thinking-label");
  if (patch.dir) block.dir = patch.dir;
  if (typeof patch.live === "boolean") {
    const wasLive = block.classList.contains("ai-agent-thinking--live");
    block.classList.toggle("ai-agent-thinking--live", patch.live);
    // The live step's clock starts when it goes live (not on every streamed update) and stops when it is over.
    if (patch.live && !wasLive) block.dataset.liveSince = String(Date.now());
    if (!patch.live) delete block.dataset.liveSince;
  }
  if (typeof patch.durationMs === "number") block.dataset.durationMs = String(patch.durationMs);
  if (typeof patch.addDurationMs === "number" && patch.addDurationMs > 0) {
    block.dataset.durationMs = String((Number(block.dataset.durationMs) || 0) + patch.addDurationMs);
  }
  if (typeof patch.text === "string" && body) {
    // Only auto-follow the stream when the reader hasn't scrolled up.
    const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
    // The body holds one section per agent step, in order (a thin divider sits between them, see the CSS).
    // `step` picks the section (a new index appends one); omitted -> the latest one.
    const sections = thinkingSections(body);
    const index = Number.isInteger(patch.step) ? patch.step : Math.max(0, sections.length - 1);
    while (sections.length <= index) {
      const section = document.createElement("div");
      section.className = "ai-agent-thinking-step";
      body.appendChild(section);
      sections.push(section);
    }
    sections[index].innerHTML = renderMarkdown(patch.text);
    if (stick) body.scrollTop = body.scrollHeight;
  }
  const lang = block.dir === "rtl" ? "ar" : "en";
  // The divider before every section after the first says which step it is ("Step 2" / "الخطوة 2").
  if (body && (typeof patch.text === "string" || patch.dir)) {
    const sections = thinkingSections(body);
    for (let i = 1; i < sections.length; i++) sections[i].dataset.stepLabel = stepLabel(i + 1, lang);
  }
  if (label) {
    const ms = Number(block.dataset.durationMs) || 0;
    const since = Number(block.dataset.liveSince) || 0;
    // The text only changes when the whole second does, so a streamed update never rewrites it (1 / second at most).
    // Under reduced motion the live label stays static ("Thinking…") instead of counting.
    const live = block.classList.contains("ai-agent-thinking--live");
    const tools = body ? [...body.children].filter((c) => c.dataset?.toolName) : [];
    const running = tools.find((c) => c.dataset.status === "running");
    const awaiting = tools.some((c) => c.dataset.status === "awaiting-approval");
    let next = thinkingLabel({
      lang,
      live,
      ms,
      liveMs: ms + (since ? Date.now() - since : 0),
      showElapsed: document.documentElement?.dataset?.motion !== "reduced",
    });
    if (awaiting) next = lang === "ar" ? "بانتظار موافقتك" : "Waiting for your approval";
    else if (running) next = getToolStatusLabel(running.dataset.toolName);
    else if (tools.length && !live) {
      const errors = tools.filter((c) => c.dataset.status === "error").length;
      next = toolsLabel({ lang, count: tools.length, errors, thought: ms > 0 ? next : "" });
    }
    if (label.textContent !== next) label.textContent = next;
  }
  // Auto-collapse once thinking is over, unless the reader toggled it by hand.
  if (patch.collapse && !block.dataset.userToggled) block.open = false;
}

// Every child of the body that is not a tool card is a thinking section.
const thinkingSections = (body) => [...body.children].filter((c) => !c.dataset?.toolName);

/** Puts a tool card in the block's timeline. The block stays closed unless the card needs the user's approval. */
function addToolToBlock(block, card, toolName) {
  card.dataset.toolName = toolName;
  card.dir = "rtl";
  block.querySelector(".ai-agent-thinking-body").appendChild(card);
  let openedForApproval = false;
  card.addEventListener?.("toolcard:state", () => {
    const awaiting = card.dataset.status === "awaiting-approval";
    if (awaiting && !block.open) { block.open = true; openedForApproval = true; }
    else if (!awaiting && openedForApproval && !block.dataset.userToggled) { block.open = false; openedForApproval = false; }
    updateThinkingBlock(block, {});
  });
  updateThinkingBlock(block, {});
}

/**
 * @param {string|string[]} text one step's thinking, or the thinking of every step of a turn (one section each)
 * @param {{dir?: "rtl"|"ltr", live?: boolean, durationMs?: number}} [opts]
 */
function buildThinkingBlock(text, opts = {}) {
  const d = document.createElement("details");
  d.className = "ai-agent-thinking";
  const sum = document.createElement("summary");
  sum.className = "ai-agent-thinking-summary";
  sum.innerHTML = `<span class="ai-agent-thinking-label"></span>${THINKING_CHEVRON}`;
  // A real click means the reader took control; stop auto-collapsing.
  sum.addEventListener("click", () => { d.dataset.userToggled = "1"; });
  const body = document.createElement("div");
  body.className = "ai-agent-thinking-body";
  d.append(sum, body);
  // Closed by default, also while live: the label says what is happening.
  const parts = Array.isArray(text) ? text : [text];
  parts.forEach((part, i) => {
    updateThinkingBlock(d, i === 0
      ? { text: part, step: 0, dir: opts.dir || "ltr", live: !!opts.live, durationMs: opts.durationMs }
      : { text: part, step: i });
  });
  return d;
}

function appendThinkingBlock(text, opts) {
  const wrap = document.createElement("div");
  wrap.className = "ai-agent-msg-wrap ai-agent-msg-wrap--assistant";
  const block = buildThinkingBlock(text, opts);
  wrap.appendChild(block);
  messagesEl.appendChild(wrap);
  return block;
}

  return { appendMessage, buildThinkingBlock, appendThinkingBlock, updateThinkingBlock, addToolToBlock, syncAttachmentCard, syncAttachmentCards };
}
