// Glue between a YouTube iframe (enablejsapi=1) and the progress store, using only the
// iframe postMessage protocol (no external script). Needs no CSP change: vercel.json sets none.
import { createTracker, parsePlayerMessage, resumeStart } from "./youtube-progress.js";
import { readProgress, saveVideoProgress } from "./youtube-progress-store.js";

const ORIGINS = new Set(["https://www.youtube-nocookie.com", "https://www.youtube.com"]);

/** `start` seconds for a video from the stored progress. */
export const resumeFor = (videoId) => resumeStart(readProgress()[videoId]);

/**
 * Starts listening to `iframe`. Returns { setVideo(id), flush(), dispose() }.
 * Saves every 5 s while playing and on pause, end, video change, pagehide and dispose.
 */
export function trackIframe(iframe, { onEnd, onPlay } = {}) {
  const tracker = createTracker({ onSave: (id, t, d) => saveVideoProgress(id, t, d), onEnd, onPlay });
  const onMessage = (e) => {
    if (e.source !== iframe.contentWindow || !ORIGINS.has(e.origin)) return;
    tracker.feed(parsePlayerMessage(e.data));
  };
  const listen = () => {
    try {
      const w = iframe.contentWindow;
      w?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "*");
      w?.postMessage(JSON.stringify({ event: "command", func: "addEventListener", args: ["onStateChange"], id: 1, channel: "widget" }), "*");
    } catch { /* cross-origin send failed: progress just isn't tracked */ }
  };
  const onPageHide = () => tracker.flush();
  window.addEventListener("message", onMessage);
  window.addEventListener("pagehide", onPageHide);
  iframe.addEventListener("load", listen);
  return {
    setVideo: (id) => tracker.setVideo(id),
    flush: () => tracker.flush(),
    dispose() {
      tracker.flush();
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pagehide", onPageHide);
      iframe.removeEventListener("load", listen);
    },
  };
}
