// Glue between a YouTube iframe (enablejsapi=1) and the progress store, using only the
// iframe postMessage protocol (no external script). Needs no CSP change: vercel.json sets none.
import { createTracker, parsePlayerMessage, resumeStart } from "./youtube-progress.js";
import { readProgress, saveVideoProgress } from "./youtube-progress-store.js";

const ORIGINS = new Set(["https://www.youtube-nocookie.com", "https://www.youtube.com"]);

/** `start` seconds for a video from the stored progress. */
export const resumeFor = (videoId) => resumeStart(readProgress()[videoId]);

/**
 * Starts listening to `iframe`. Returns { setVideo(id), flush(), dispose(), time(), seek(seconds) }.
 * Saves every 5 s while playing and on pause, end, video change, pagehide and dispose.
 * `onTime(seconds)` and `onState(playing)` follow the player for the UI.
 */
export function trackIframe(iframe, { onEnd, onPlay, onTime, onState } = {}) {
  const tracker = createTracker({ onSave: (id, t, d) => saveVideoProgress(id, t, d), onEnd, onPlay });
  let videoId = null;
  let time = 0;
  let live = false; // has this player answered yet?
  const onMessage = (e) => {
    if (e.source !== iframe.contentWindow || !ORIGINS.has(e.origin)) return;
    const msg = parsePlayerMessage(e.data);
    if (!msg || (msg.videoId && msg.videoId !== videoId)) return;
    live = true;
    tracker.feed(msg);
    if (typeof msg.t === "number") { time = msg.t; onTime?.(time); }
    if (typeof msg.state === "number") onState?.(msg.state === 1);
  };
  const command = (func, args = []) => {
    try {
      iframe.contentWindow?.postMessage(JSON.stringify({ event: "command", func, args, id: 1, channel: "widget" }), "*");
    } catch { /* cross-origin send failed */ }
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
    setVideo(id) {
      tracker.setVideo(id);
      videoId = id;
      time = 0;
      live = false;
      onState?.(false);
    },
    flush: () => tracker.flush(),
    time: () => time,
    /** Jumps to `seconds` and plays. Before the player has answered, it reloads at that point. */
    seek(seconds) {
      const t = Math.max(0, Math.floor(seconds));
      time = t;
      if (live) {
        command("seekTo", [t, true]);
        command("playVideo");
        return;
      }
      const url = new URL(iframe.src);
      url.searchParams.set("start", String(t));
      url.searchParams.set("autoplay", "1");
      iframe.src = url.href;
    },
    dispose() {
      tracker.flush();
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pagehide", onPageHide);
      iframe.removeEventListener("load", listen);
    },
  };
}
