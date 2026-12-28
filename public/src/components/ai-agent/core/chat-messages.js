import { REF_SUMMARY_MAX, toPersistedAttachments } from "./attachment-refs.js";
import { wrapTag, wrapUserMessage } from "./model-context.js";

/**
 * Messages as stored in IndexedDB. Attachments become light references (see core/attachment-refs.js):
 * `attachments` holds one for EVERY attachment of the message and never a payload (tree, quiz, lesson,
 * notebook, transcript) or file bytes; the flat attachmentName/Kind/ItemType/Summary fields of the
 * first one stay for readers of older builds.
 */
export function toPersistedMessages(historyToPersist) {
  return historyToPersist.filter((message) => !message.hidden).map(({ role, content, attachments, type, toolName, toolCallId, toolCalls, isError, input, thinking, thinkingMs, subagent, imageView, askRecord, codeRun }) => {
    const first = attachments?.[0];
    const firstLabel = first?.name || first?.title;
    const refs = toPersistedAttachments(attachments);
    return {
      role, content,
      ...(type ? { type } : {}),
      ...(toolName ? { toolName } : {}),
      ...(toolCallId ? { toolCallId } : {}),
      ...(Array.isArray(toolCalls) && toolCalls.length ? { toolCalls } : {}),
      ...(isError ? { isError: true } : {}),
      ...(subagent ? { subagent } : {}),
      ...(imageView ? { imageView } : {}),
      ...(askRecord ? { askRecord } : {}),
      ...(codeRun ? { codeRun } : {}),
      ...(input ? { input } : {}),
      ...(thinking ? { thinking } : {}),
      ...(thinking && Number.isFinite(thinkingMs) && thinkingMs > 0 ? { thinkingMs: Math.round(thinkingMs) } : {}),
      ...(firstLabel ? { attachmentName: firstLabel } : {}),
      ...(first?.kind ? { attachmentKind: first.kind } : {}),
      ...(first?.itemType ? { attachmentItemType: first.itemType } : {}),
      ...(first?.summary ? { attachmentSummary: String(first.summary).slice(0, REF_SUMMARY_MAX) } : {}),
      ...(refs.length ? { attachments: refs } : {}),
    };
  });
}

export function serializeWireMessage(m, { expandPlatformAttachment, prependUndoNotes, compactAttachmentIds = null }) {
  if (m.role === "tool" || m.type === "tool-result") {
    return {
      role: "tool", toolCallId: m.toolCallId || `call_legacy_${m.toolName || "tool"}`,
      toolName: m.toolName || "tool", content: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
      isError: !!m.isError,
    };
  }
  const fileAttachments = (m.attachments || []).filter((a) => a.kind === "file" || (!a.kind && a.base64))
    .map(({ mimeType, base64, name }) => ({ mimeType, base64, name }));
  const platformAttachments = (m.attachments || []).filter((a) => ["quiz", "lesson", "course", "folder", "youtube"].includes(a.kind));
  const expandedContext = platformAttachments
    .map((a) => expandPlatformAttachment(a, { compact: !!compactAttachmentIds?.has(a) }))
    .join("\n\n");
  let effectiveContent;
  if (m.role === "user") {
    // Everything injected comes first, in English-labelled tags; the user's own words are LAST, in their own tag
    // (see core/model-context.js for why).
    const typed = typeof m.content === "string" ? m.content : "";
    const parts = [expandedContext];
    if (m.isSlashCommand || typed.trim().startsWith("/")) {
      const cmdName = m.slashCmdName || typed.trim().match(/^\/([^\s]+)/)?.[1] || "";
      const directive = m.slashDirective || "Execute the request and call the tool immediately, without asking for confirmation.";
      parts.push(wrapTag("slash_command", `This is an explicit, direct request through a slash command (/${cmdName}). ${directive}`, { name: cmdName }));
    }
    if (typed.trim()) parts.push(wrapUserMessage(typed));
    effectiveContent = parts.filter(Boolean).join("\n\n");
  } else {
    effectiveContent = expandedContext ? [m.content, expandedContext].filter(Boolean).join("\n\n") : (m.content || "");
  }
  if (m.role === "user" && Array.isArray(m.undoNotes) && m.undoNotes.length) effectiveContent = prependUndoNotes(effectiveContent, m.undoNotes);
  const out = { role: m.role, content: effectiveContent };
  if (fileAttachments.length) out.attachments = fileAttachments;
  if (Array.isArray(m.toolCalls) && m.toolCalls.length) out.toolCalls = m.toolCalls;
  return out;
}
