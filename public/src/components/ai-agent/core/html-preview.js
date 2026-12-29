// =============================================================================
// core/html-preview.js
// Sandboxed iframe that runs an HTML file with its scripts. The content goes to
// public/assets/preview/frame.html by postMessage (srcdoc would inherit the
// site's CSP). Never add "allow-same-origin": the file is untrusted.
// =============================================================================

export const PREVIEW_FRAME_URL = "/assets/preview/frame.html";

/** @returns {{ frame: HTMLIFrameElement, dispose: () => void }} */
export function createHtmlPreview(html, { title = "HTML Preview", doc = document, win = window, onError, onReset } = {}) {
  const frame = doc.createElement("iframe");
  frame.className = "ai-file-preview-iframe";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.title = title;
  // The frame asks on every load, so it is refilled when the pane moves it in the DOM.
  const onMessage = (event) => {
    if (event.source !== frame.contentWindow) return;
    if (event.data?.type === "basmagi:preview-error") {
      // Untrusted: the page can send anything, so it is only ever text, and short.
      const { kind, message, line } = event.data;
      onError?.({ kind: String(kind || "error"), message: String(message || "").slice(0, 500), line: Number(line) || 0 });
      return;
    }
    if (event.data?.type !== "basmagi:preview-ready") return;
    onReset?.(); // a (re)load starts clean
    // The sandboxed frame has an opaque origin, so "*" is the only possible target.
    frame.contentWindow.postMessage({ type: "basmagi:preview-html", html: String(html ?? "") }, "*");
  };
  win.addEventListener("message", onMessage);
  frame.src = PREVIEW_FRAME_URL;
  return { frame, dispose: () => win.removeEventListener("message", onMessage) };
}
