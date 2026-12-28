// =============================================================================
// core/html-preview.js
// Sandboxed iframe that runs an HTML file with its scripts. The content goes to
// public/assets/preview/frame.html by postMessage (srcdoc would inherit the
// site's CSP). Never add "allow-same-origin": the file is untrusted.
// =============================================================================

export const PREVIEW_FRAME_URL = "/assets/preview/frame.html";

/** @returns {{ frame: HTMLIFrameElement, dispose: () => void }} */
export function createHtmlPreview(html, { title = "HTML Preview", doc = document, win = window } = {}) {
  const frame = doc.createElement("iframe");
  frame.className = "ai-file-preview-iframe";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.title = title;
  // The frame asks on every load, so it is refilled when the pane moves it in the DOM.
  const onMessage = (event) => {
    if (event.source !== frame.contentWindow || event.data?.type !== "basmagi:preview-ready") return;
    // The sandboxed frame has an opaque origin, so "*" is the only possible target.
    frame.contentWindow.postMessage({ type: "basmagi:preview-html", html: String(html ?? "") }, "*");
  };
  win.addEventListener("message", onMessage);
  frame.src = PREVIEW_FRAME_URL;
  return { frame, dispose: () => win.removeEventListener("message", onMessage) };
}
