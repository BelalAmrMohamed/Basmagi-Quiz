// =============================================================================
// public/src/shared/youtube-transcript.js
// Pure formatting for the AI agent's summarize_youtube tool: turns a transcript
// ({ lines: [{ s, t }] }) or, when none exists, the video's title/description,
// into ONE text result for the model. Long videos are returned in parts so a
// 2-hour lecture never floods the context window.
// =============================================================================

export const TRANSCRIPT_PART_CHARS = 20000;

/** 75 -> "1:15", 3725 -> "1:02:05". */
export function formatTimestamp(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Splits transcript lines into parts of at most `maxChars` characters, never cutting a line. */
export function splitTranscriptParts(lines, maxChars = TRANSCRIPT_PART_CHARS) {
  const parts = [];
  let current = "";
  for (const line of lines || []) {
    const text = `[${formatTimestamp(line.s)}] ${line.t}`;
    if (current && current.length + text.length + 1 > maxChars) {
      parts.push(current);
      current = "";
    }
    current += (current ? "\n" : "") + text;
  }
  if (current) parts.push(current);
  return parts;
}

const REASONS = {
  no_captions: "the video has no captions or written transcript",
  blocked: "the transcript could not be fetched from the server right now",
  upstream: "YouTube could not be reached to fetch the transcript",
  service: "the transcript service is unavailable right now",
};

/**
 * @param {{title?:string, channelTitle?:string, durationSeconds?:number, publishedAt?:string, description?:string}} details
 * @param {{available:boolean, language?:string, kind?:string, lines?:{s:number,t:string}[], reason?:string}} transcript
 * @param {{part?:number, maxChars?:number}} [opts]
 */
export function buildSummarizeResult(details, transcript, { part = 1, maxChars = TRANSCRIPT_PART_CHARS } = {}) {
  const head = [`Video: ${details?.title || "Untitled"}`];
  if (details?.channelTitle) head.push(`Channel: ${details.channelTitle}`);
  if (Number.isInteger(details?.durationSeconds)) head.push(`Duration: ${formatTimestamp(details.durationSeconds)}`);
  if (details?.publishedAt) head.push(`Published: ${String(details.publishedAt).slice(0, 10)}`);

  if (!transcript?.available) {
    const why = REASONS[transcript?.reason] || REASONS.service;
    return [
      ...head,
      `Source: description only (${why}).`,
      "",
      "Video description:",
      details?.description?.trim() || "(no description)",
      "",
      "Task: no transcript is available, so tell the user clearly that the summary rests on the title and description only, and do not guess what is said in the video. If the description has chapters or bullet points, show them. Reply in the language of the user's message.",
    ].join("\n");
  }

  const parts = splitTranscriptParts(transcript.lines, maxChars);
  const total = Math.max(parts.length, 1);
  const n = Math.min(Math.max(Math.floor(Number(part)) || 1, 1), total);
  const lang = transcript.language ? ` · ${transcript.language}` : "";
  const how = transcript.kind === "auto" ? "auto-generated, may contain errors" : "human-made captions";
  const out = [
    ...head,
    `Source: video transcript (${how}${lang}) — part ${n} of ${total}`,
    "",
    parts[n - 1] || "",
    "",
  ];
  if (n < total) {
    out.push(`This is part ${n} of ${total}. For a full summary call the tool again with part=${n + 1} (up to part ${total}) and merge the parts.`);
  }
  out.push("Task: summarize from the transcript above only (key points in time order with timestamps) and add nothing that is not in it. Reply in the language of the user's message. Tell the user the summary is based on the video transcript; if they ask to save it, create a lesson with create_lesson.");
  return out.join("\n");
}
