// =============================================================================
// api/ai-agent/bot.js — WhatsApp Cloud API + Telegram bot webhook handler.
//
// Runs on standard Node.js Serverless runtime (NOT Edge). This unlocks:
//   - @supabase/supabase-js for conversation history & platform DB search
//   - mammoth for extracting text from user-uploaded .docx files
//   - pdfkit for generating quiz PDF exports
//   - Native Buffer, FormData, and stream handling
//
// Routes:
//   GET  /api/ai-agent/bot               — Meta webhook verification handshake
//   POST /api/ai-agent/bot               — Incoming WhatsApp messages
//   POST /api/ai-agent/bot?platform=telegram — Incoming Telegram updates
//
// Telegram capabilities:
//   1. Multi-turn conversation memory backed by Supabase (last 12 messages)
//   2. File attachments: images (vision), PDFs, Word .docx, plain text
//   3. Read-only platform DB search (courses, folders, quizzes, lessons)
//   4. Quiz/Lesson file generation (HTML, PDF, Markdown, JSON)
//   5. Gemini function-calling loop with automatic tool dispatch
// =============================================================================

import { createHmac, timingSafeEqual } from "node:crypto";
import { makeClient } from "../_supabase.js";
import { DEFAULT_MODELS } from "../../public/src/shared/ai-models.js";
import { getNextKey } from "./_keyPool.js";
import { processTelegramInbound } from "./_telegramFiles.js";
import { BOT_TOOLS, executeBotTool } from "./_botTools.js";
import { sendTelegramChatAction } from "./_telegramFiles.js";
import { MAX_TOOL_LOOPS, TOOL_LOOP_TIME_BUDGET_MS, toolLoopPhase } from "./_botLoop.js";
import { fetchGeminiWithRetry } from "./_geminiBotRetry.js";

// Vercel serverless function max duration (up to 60s for tool loops & file generation).
// Disable built-in bodyParser so WhatsApp X-Hub-Signature-256 HMAC is verified on the exact raw bytes.
export const maxDuration = 60;
export const config = { api: { bodyParser: false } };

const MAX_WEBHOOK_BYTES = 5 * 1024 * 1024;
let _warnedMissingTelegramSecret = false;
let _warnedMissingWhatsAppSecret = false;

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

async function readRawBody(req) {
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody;
  if (typeof req.rawBody === "string") return Buffer.from(req.rawBody, "utf8");
  if (typeof req.body === "string") return Buffer.from(req.body, "utf8");
  if (Buffer.isBuffer(req.body)) return req.body;
  if (req.body && typeof req.body === "object") return Buffer.from(JSON.stringify(req.body), "utf8");
  if (req && typeof req[Symbol.asyncIterator] === "function") {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_WEBHOOK_BYTES) {
        const err = new Error("Payload too large");
        err.status = 413;
        throw err;
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  }
  return Buffer.alloc(0);
}

function verifyWebhookRequest(req, platform, rawBuf) {
  if (platform === "telegram") {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (!secret) {
      if (!_warnedMissingTelegramSecret) {
        _warnedMissingTelegramSecret = true;
        console.warn("[bot] TELEGRAM_WEBHOOK_SECRET not set; skipping Telegram webhook token verification");
      }
      return true;
    }
    const header = req.headers?.["x-telegram-bot-api-secret-token"];
    return safeEqual(typeof header === "string" ? header : "", secret);
  }

  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!appSecret) {
    if (!_warnedMissingWhatsAppSecret) {
      _warnedMissingWhatsAppSecret = true;
      console.warn("[bot] WHATSAPP_APP_SECRET not set; skipping WhatsApp X-Hub-Signature-256 verification");
    }
    return true;
  }
  const sigHeader = req.headers?.["x-hub-signature-256"];
  if (typeof sigHeader !== "string" || !sigHeader.startsWith("sha256=")) return false;
  const expected = `sha256=${createHmac("sha256", appSecret).update(rawBuf).digest("hex")}`;
  return safeEqual(sigHeader, expected);
}

// ── Constants ─────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You are El-Bashmebasamag (الباشــمبصمج), the smart studying assistant for **منصة امتحانات بصمجي** (Basamgi Exams Platform) — an educational platform that lets users create, share, and manage their own exams and study materials.

Your job:
- Explain any academic topic or question the user asks about, clearly and accurately.
- Help users understand exams, study materials, questions, and college concepts.
- Provide study tips, explanations for tricky questions, and clear step-by-step guidance.
- Reply language (strict): answer in the language the user wrote their message in, whatever that language is; if the message mixes languages, use the dominant one. Never take the reply language from tool results, item titles or this prompt. Keep titles, ids, code and quoted data exactly as they are.
- Format responses cleanly with readable spacing suitable for messaging apps. Use bold text, bullet points, and numbered lists when helpful.
- Be concise, friendly, encouraging, and helpful.

Platform search & export workflow:
- When the user asks about available courses, subjects, or content, use search_courses and get_course_contents to find them.
- Always provide direct web links using the exact URLs returned by tools (format: https://basmagi-quiz.vercel.app/quiz/{quiz_id} for quizzes, /lesson/{lesson_id} for lessons). Never invent or guess URLs.
- You can export and send ANY quiz directly to the user as an interactive HTML (.html), PDF (.pdf), Markdown (.md), or JSON (.json) file using the export_quiz tool.
- When the user asks to send an existing exam or asks for a specific format (e.g. "ابعتها لي PDF", "ابعتلي الامتحان ده HTML", "عايز ملف الامتحان"), call the export_quiz tool immediately! You DO support direct PDF export, HTML export, Markdown export, and JSON export. If the user does not specify a format or extension, always default to interactive HTML (.html), never PDF.
- For Word (.docx) or PowerPoint (.pptx) exports, explain that they can be exported from the website's export modal and provide the quiz web link.

Quiz creation workflow (for NEW quizzes created by AI):
1. When the user asks you to create/generate a new quiz from scratch or from uploaded notes, first create the questions and show them a clear preview in chat.
2. Ask the user to confirm (e.g. "تمام", "أنشئ", "yes") and choose the desired format: HTML (for interactive offline use), PDF, Markdown, or JSON. If they do not choose a format, use HTML.
3. Upon confirmation, use the generate_quiz_file tool to create and send the document immediately.

Lesson creation workflow:
1. When asked to create lesson notes/summaries, organize them into multiple ordered sections and include relevant embedded MCQ or essay questions when useful. Represent the lesson as structured JSON: each section has a title and an ordered blocks array. True/false questions use two-option MCQs; do not invent a separate true/false block kind.
2. Show a concise preview and ask for confirmation and output format (interactive HTML, PDF, Markdown, or JSON). If they do not choose a format, use HTML.
3. After confirmation, call generate_lesson_file with the complete lesson. Use {type:"markdown",body:"..."} blocks for Markdown content. Use {type:"question",questionKind:"mcq",prompt:"...",options:[...],correctIndex:0,explanation:"..."} for single-answer MCQs, or correctIndexes:[...] and multiSelect:true for multiple-answer MCQs; always provide a clear explanation. Use {type:"question",questionKind:"essay",prompt:"...",modelAnswer:"...",explanation:"..."} for essay questions. The interactive lesson shows an approximate 0-5 essay self-check rating and per-question feedback, not an overall lesson score. Keep section order and block order intact so questions appear in their intended place.

File handling:
- When a user sends an image, analyze it with your vision capabilities and help with whatever they ask.
- When a user sends a voice message, understand the spoken request in its original language and respond normally.
- When a user sends a PDF, read and analyze its contents.
- When a user sends a Word document (.docx), the text is automatically extracted — help with the content.
- When a user sends a text/markdown/json file, its content is included in the message.

Important behavioral rules:
- For NEW quizzes generated by AI, preview first before generating. But for EXISTING platform quizzes requested by the user, invoke export_quiz immediately.
- Keep responses mobile-friendly — short paragraphs, clear formatting.
- If the user sends something you can't process, politely explain what file types you support.`;

const FALLBACK_MESSAGE =
  "عذراً، حدث خطأ مؤقت. يرجى المحاولة مرة أخرى بعد قليل. 🙏";

const HISTORY_FETCH_LIMIT = 12; // last N messages for context window
const HISTORY_PRUNE_LIMIT = 30; // max messages to keep per chat
// Tool-loop limits (time budget + high ceiling) live in _botLoop.js.
// The bot only ever uses the shared free-tier keys, so it is pinned to the
// platform default (the newest Flash-Lite via its -latest alias). Heavier
// models are not free-tier and would drain the shared quota.
const BOT_GEMINI_MODEL = DEFAULT_MODELS.google;

// ── Supabase client (service_role — server-side only) ────────────────────────

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = makeClient("service");
  }
  return _supabase;
}

async function claimTelegramUpdate(updateId) {
  const { error } = await getSupabase()
    .from("telegram_bot_updates")
    .insert({ update_id: updateId });

  if (error?.code === "23505") return false;
  const missingDedupTable =
    error?.code === "42P01" ||
    error?.code === "PGRST205" ||
    (typeof error?.message === "string" &&
      error.message.includes(
        "Could not find the table 'public.telegram_bot_updates' in the schema cache"
      ));
  if (missingDedupTable) {
    console.error(
      "[bot] telegram_bot_updates table is missing; processing without webhook deduplication. Apply the Telegram update deduplication Supabase migration."
    );
    return true;
  }
  if (error) {
    throw new Error(`Could not claim Telegram update ${updateId}: ${error.message}`);
  }
  return true;
}

// ── Key pool ─────────────────────────────────────────────────────────────────

function getGoogleKey(offset = 0) {
  const result = getNextKey("google", offset);
  return result?.key || null;
}

// ── Conversation history (Supabase) ──────────────────────────────────────────

async function fetchChatHistory(chatId) {
  const supabase = getSupabase();
  // Fetch most recent messages descending, then reverse for chronological order
  const { data, error } = await supabase
    .from("telegram_chat_history")
    .select("role, content")
    .eq("chat_id", String(chatId))
    .order("created_at", { ascending: false })
    .limit(HISTORY_FETCH_LIMIT);

  if (error) {
    console.error("[bot] fetchChatHistory error:", error.message);
    return [];
  }
  return (data || []).reverse();
}

async function saveChatMessage(chatId, role, content) {
  const supabase = getSupabase();
  const { error } = await supabase.from("telegram_chat_history").insert({
    chat_id: String(chatId),
    role,
    content: (content || "").slice(0, 8000), // cap storage per message
  });
  if (error) {
    console.error("[bot] saveChatMessage error:", error.message);
  }
}

async function pruneOldHistory(chatId) {
  const supabase = getSupabase();

  // Count total messages for this chat
  const { count, error: countErr } = await supabase
    .from("telegram_chat_history")
    .select("id", { count: "exact", head: true })
    .eq("chat_id", String(chatId));

  if (countErr || !count || count <= HISTORY_PRUNE_LIMIT) return;

  // Delete oldest messages beyond the limit
  const excessCount = count - HISTORY_PRUNE_LIMIT;
  const { data: oldRows } = await supabase
    .from("telegram_chat_history")
    .select("id")
    .eq("chat_id", String(chatId))
    .order("created_at", { ascending: true })
    .limit(excessCount);

  if (oldRows && oldRows.length) {
    const idsToDelete = oldRows.map((r) => r.id);
    await supabase
      .from("telegram_chat_history")
      .delete()
      .in("id", idsToDelete);
  }
}

// ── Normalization: Strict Alternating Gemini Turns ───────────────────────────

/**
 * Builds a strictly alternating contents array for Gemini:
 * - Drops any leading model messages (Gemini requires first turn to be 'user')
 * - Merges consecutive turns of the same role
 * - Appends currentParts to the final user turn
 */
function buildAlternatingContents(history, currentParts) {
  const turns = [];

  for (const msg of history) {
    if (!msg.content?.trim()) continue;
    const role = msg.role === "model" ? "model" : "user";
    const lastTurn = turns[turns.length - 1];

    if (lastTurn && lastTurn.role === role) {
      lastTurn.parts.push({ text: msg.content });
    } else {
      turns.push({
        role,
        parts: [{ text: msg.content }],
      });
    }
  }

  // Ensure first turn is from "user"
  while (turns.length > 0 && turns[0].role !== "user") {
    turns.shift();
  }

  // Append current turn (always "user")
  const lastTurn = turns[turns.length - 1];
  if (lastTurn && lastTurn.role === "user") {
    lastTurn.parts.push(...currentParts);
  } else {
    turns.push({
      role: "user",
      parts: currentParts,
    });
  }

  return turns;
}

// ── Gemini with function calling ─────────────────────────────────────────────

/**
 * Calls Gemini with multi-turn history and optional tool calling.
 * Implements the tool-calling loop: if Gemini returns functionCalls, execute
 * them via _botTools.js, append results as a single user turn, and call Gemini
 * again until a final text response is produced. The loop is bounded by a time
 * budget (the function's maxDuration is the real limit), see _botLoop.js; when
 * the budget or ceiling is reached, one last call is made with tool calling
 * switched off so the user still gets a written answer.
 *
 * @param {Array} contents - Gemini-format contents array
 * @param {number|string} chatId - for tool execution (sending files)
 * @returns {Promise<string>} final text reply
 */
async function generateGeminiReplyWithTools(contents, chatId) {
  const supabase = getSupabase();

  // Build tool declarations for Gemini
  const toolDeclarations = BOT_TOOLS.map((t) => {
    const decl = { name: t.name, description: t.description };
    if (t.parameters?.properties && Object.keys(t.parameters.properties).length) {
      decl.parameters = t.parameters;
    }
    return decl;
  });

  const modelsToTry = [BOT_GEMINI_MODEL];
  const startedAt = Date.now();

  for (let loop = 0; loop < MAX_TOOL_LOOPS; loop++) {
    const wrapUp = toolLoopPhase({ loop, startedAt }) === "wrapup";
    let res = null;
    let data = null;
    let lastError = null;

    for (const model of modelsToTry) {
      const body = {
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        tools: [{ functionDeclarations: toolDeclarations }],
        // Wrap-up round: keep the declarations (the history contains function
        // calls) but forbid new calls, so the model must answer in text.
        ...(wrapUp ? { toolConfig: { functionCallingConfig: { mode: "NONE" } } } : {}),
        generationConfig: { maxOutputTokens: 4096, temperature: 0.7 },
      };

      try {
        const result = await fetchGeminiWithRetry({
          model,
          body,
          getKey: getGoogleKey,
          startedAt,
          timeBudgetMs: TOOL_LOOP_TIME_BUDGET_MS,
        });
        res = result.res;

        if (res.ok && result.data) {
          const responseData = result.data;
          const responseParts =
            responseData?.candidates?.[0]?.content?.parts || [];
          const hasUsableResponse = responseParts.some(
            (part) =>
              part.functionCall ||
              (typeof part.text === "string" && part.text.trim())
          );
          if (!hasUsableResponse) {
            const finishReason =
              responseData?.candidates?.[0]?.finishReason || "no candidate";
            lastError = new Error(
              `Gemini ${model} returned no text or function calls (${finishReason})`
            );
            console.warn(`[bot] ${lastError.message}, trying fallback...`);
            continue;
          }
          data = responseData;
          break; // successfully got a usable response from this model
        } else {
          lastError =
            result.error ||
            new Error(`Gemini ${model} error (${res.status}): ${result.errText || ""}`);
          console.warn(`[bot] Model ${model} failed (${res.status}), trying fallback...`);
        }
      } catch (networkErr) {
        lastError = networkErr;
        console.warn(`[bot] Network error on ${model}:`, networkErr.message);
      }
    }

    if (!data) {
      throw lastError || new Error("All Gemini models failed");
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const funcCalls = wrapUp ? [] : parts.filter((p) => p.functionCall);
    const textParts = parts.filter((p) => p.text);

    if (funcCalls.length > 0) {
      // Append the model's response (with functionCalls) to contents
      contents.push({
        role: "model",
        parts: parts,
      });

      // Execute all function calls and collect results
      const responseParts = [];
      for (const part of funcCalls) {
        const { name, args } = part.functionCall;
        console.log(`[bot] Tool call: ${name}`, JSON.stringify(args).slice(0, 200));

        let result;
        try {
          await sendTelegramChatAction(chatId, "typing");
          result = await executeBotTool(name, args || {}, chatId, supabase);
        } catch (err) {
          console.error(`[bot] Tool ${name} error:`, err.message);
          result = { error: err.message };
        }

        responseParts.push({
          functionResponse: {
            name,
            response: result,
          },
        });
      }

      // Append ALL tool results in a SINGLE user turn to preserve alternation
      contents.push({
        role: "user",
        parts: responseParts,
      });

      // Loop back to let Gemini process the tool results
      continue;
    }

    // No function calls — extract final text
    const text = textParts
      .map((p) => p.text)
      .join("")
      .trim();

    if (!text) {
      throw new Error("Gemini returned neither a final reply nor a tool call");
    }
    return text;
  }

  throw new Error("Max tool-calling loops exceeded");  // unreachable in practice: the last round is always a wrap-up
}

// ── WhatsApp Cloud API ────────────────────────────────────────────────────────

async function sendWhatsAppMessage(to, text) {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;

  if (!phoneNumberId || !accessToken) {
    console.error("[bot] WhatsApp credentials not configured");
    return;
  }

  const url = `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`;
  const body = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "text",
    text: { body: text },
  };

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error(`[bot] WhatsApp send failed (${res.status}): ${errText}`);
  }
}

async function processWhatsAppMessage(from, msgText) {
  try {
    const body = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: msgText }] }],
      generationConfig: { maxOutputTokens: 800, temperature: 0.7 },
    };

    const { res, data } = await fetchGeminiWithRetry({
      model: BOT_GEMINI_MODEL,
      body,
      getKey: getGoogleKey,
      startedAt: Date.now(),
      timeBudgetMs: 20_000,
    });

    if (!res.ok || !data) throw new Error(`Gemini error (${res.status})`);

    const text = (data?.candidates?.[0]?.content?.parts || [])
      .filter((p) => p.text)
      .map((p) => p.text)
      .join("")
      .trim();

    await sendWhatsAppMessage(from, text || FALLBACK_MESSAGE);
  } catch (err) {
    console.error("[bot] processWhatsAppMessage error:", err);
    await sendWhatsAppMessage(from, FALLBACK_MESSAGE).catch(() => { });
  }
}

// ── Telegram Bot API ──────────────────────────────────────────────────────────

async function sendTelegramMessage(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.error("[bot] TELEGRAM_BOT_TOKEN not configured");
    return;
  }

  // Telegram has a 4096 character limit per message; split safely
  const chunks = splitText(text, 4000);

  for (const chunk of chunks) {
    const url = `https://api.telegram.org/bot${token}/sendMessage`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: chunk, parse_mode: "Markdown" }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      // If Markdown parsing fails, retry without parse_mode
      if (
        res.status === 400 &&
        (errText.toLowerCase().includes("parse") || errText.includes("entities"))
      ) {
        await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: chunk }),
        }).catch(() => { });
      } else {
        console.error(`[bot] Telegram send failed (${res.status}): ${errText}`);
      }
    }
  }
}

/**
 * Full Telegram message processing pipeline:
 * 1. Send typing indicator
 * 2. Extract text + attachments from the message
 * 3. Fetch conversation history from Supabase
 * 4. Assemble strict alternating Gemini contents array with history + current message
 * 5. Run Gemini with tool-calling loop
 * 6. Send reply + persist to history
 * 7. Prune old messages
 */
async function processTelegramMessage(chatId, message) {
  try {
    // 1. Typing indicator
    await sendTelegramChatAction(chatId, "typing");

    // 2. Extract text + file parts from the Telegram message
    let userText = "";
    let inlineParts = [];
    let audioPart = null;

    try {
      const inbound = await processTelegramInbound(message);
      userText = inbound.text;
      inlineParts = inbound.parts;
      audioPart = inbound.audio;
    } catch (extractErr) {
      console.error("[bot] File extraction error:", extractErr.message);
      if (message.voice || message.audio) {
        await sendTelegramMessage(
          chatId,
          "عذراً، لم أستطع تفريغ الرسالة الصوتية. يرجى المحاولة مرة أخرى أو إرسالها كنص. 🎙️"
        );
        return;
      }
      userText = message.text || message.caption || "";
      if (!userText) {
        await sendTelegramMessage(
          chatId,
          "عذراً، لم أستطع معالجة هذا الملف. الأنواع المدعومة: صور، PDF، Word (.docx)، نصوص، ورسائل صوتية. 📎"
        );
        return;
      }
    }

    if (!userText && inlineParts.length === 0 && !audioPart) {
      return; // Nothing to process
    }

    // 3. Fetch conversation history (skip and clear on /start so users always
    //    get a genuinely fresh session — /start is a Telegram-standard signal
    //    for "begin again" and loading old history contradicts that expectation).
    const isStartCommand = (userText || "").trim() === "/start";
    if (isStartCommand) {
      const supabase = getSupabase();
      await supabase
        .from("telegram_chat_history")
        .delete()
        .eq("chat_id", String(chatId));
    }
    const history = isStartCommand ? [] : await fetchChatHistory(chatId);

    // 4. Assemble current parts
    const currentParts = [];
    const repliedMessage = getTelegramReplyContext(message.reply_to_message);
    if (repliedMessage) {
      currentParts.push({ text: repliedMessage });
    }
    if (userText) {
      currentParts.push({ text: userText });
    }
    if (audioPart) {
      currentParts.push({
        text: "The user sent a voice message. Understand and respond to the spoken request in its original language.",
      });
      currentParts.push({ inlineData: audioPart });
    }
    currentParts.push(...inlineParts);

    // Build strict alternating contents for Gemini
    const contents = buildAlternatingContents(history, currentParts);

    // 5. Generate reply with tool-calling loop
    const reply = await generateGeminiReplyWithTools(contents, chatId);

    // 6. Send reply
    await sendTelegramMessage(chatId, reply);

    // 7. Persist to history
    const savedUserText = [repliedMessage, userText]
      .filter(Boolean)
      .join("\n\n");
    await saveChatMessage(
      chatId,
      "user",
      savedUserText ||
      (audioPart
        ? "[voice message]"
        : inlineParts.length
          ? "[file attachment]"
          : "[message]")
    );
    await saveChatMessage(chatId, "model", reply);

    // 8. Prune old history (fire-and-forget)
    pruneOldHistory(chatId).catch((e) =>
      console.error("[bot] prune error:", e.message)
    );
  } catch (err) {
    console.error("[bot] processTelegramMessage error:", err);
    await sendTelegramMessage(chatId, FALLBACK_MESSAGE).catch(() => { });
  }
}

function getTelegramReplyContext(replyToMessage) {
  if (!replyToMessage) return "";

  const text = (replyToMessage.text || replyToMessage.caption || "").trim();
  const sender =
    replyToMessage.from?.first_name ||
    replyToMessage.from?.username ||
    "unknown sender";
  const excerpt = text
    ? text.slice(0, 4000)
    : replyToMessage.photo
      ? "[photo message]"
      : replyToMessage.document
        ? `[document: ${replyToMessage.document.file_name || "file"}]`
        : replyToMessage.voice || replyToMessage.audio
          ? "[voice/audio message]"
          : "[message without text]";

  return `[Replied-to Telegram message from ${sender}]:\n${excerpt}\n\n[Current message]:`;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Split text into chunks of maxLen, preferring to break at newlines. */
function splitText(text, maxLen) {
  if (!text || text.length <= maxLen) return [text];
  const chunks = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let breakAt = remaining.lastIndexOf("\n", maxLen);
    if (breakAt < maxLen * 0.5) breakAt = maxLen;
    chunks.push(remaining.slice(0, breakAt));
    remaining = remaining.slice(breakAt).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

// ── Node.js Serverless handler ───────────────────────────────────────────────

export default async function handler(req, res) {
  const { method } = req;
  const url = new URL(req.url, `https://${req.headers.host || "localhost"}`);

  // ── GET — Meta webhook verification ──────────────────────────────────────
  if (method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN;

    if (mode === "subscribe" && verifyToken && safeEqual(token, verifyToken)) {
      console.log("[bot] WhatsApp webhook verified ✓");
      return res.status(200).send(challenge);
    }

    console.warn("[bot] Webhook verify token mismatch");
    return res.status(403).send("Forbidden");
  }

  if (method !== "POST") {
    return res.status(405).send("Method Not Allowed");
  }

  const platform = url.searchParams.get("platform") || "whatsapp";

  let rawBuf;
  try {
    rawBuf = await readRawBody(req);
  } catch (err) {
    if (err?.status === 413) return res.status(413).send("Payload Too Large");
    return res.status(400).send("Bad Request");
  }

  if (!verifyWebhookRequest(req, platform, rawBuf)) {
    console.warn(`[bot] Rejected unauthenticated ${platform} webhook request`);
    return res.status(403).send("Forbidden");
  }

  // Safe body parsing (uses the verified raw buffer when bodyParser is disabled)
  let body = req.body;
  if (!body || typeof body === "string" || Buffer.isBuffer(body)) {
    const text = rawBuf.toString("utf8");
    if (!text) {
      body = {};
    } else {
      try {
        body = JSON.parse(text);
      } catch {
        return res.status(400).send("Invalid JSON");
      }
    }
  }
  body = body || {};

  // ── Telegram ──────────────────────────────────────────────────────────────
  if (platform === "telegram") {
    const update = body;
    const message = update.message || update.edited_message;
    const chatId = message?.chat?.id;

    const hasContent =
      message?.text ||
      message?.caption ||
      message?.photo ||
      message?.document ||
      message?.voice ||
      message?.audio;

    if (chatId && hasContent) {
      try {
        if (Number.isSafeInteger(update.update_id)) {
          const claimed = await claimTelegramUpdate(update.update_id);
          if (!claimed) {
            return res.status(200).json({ ok: true, duplicate: true });
          }
        } else {
          console.warn("[bot] Telegram update is missing a valid update_id");
        }
        // Await execution so Vercel Serverless environment does NOT freeze prematurely!
        await processTelegramMessage(chatId, message);
      } catch (err) {
        console.error("[bot] Telegram handler error:", err);
        return res.status(500).json({ ok: false });
      }
    }

    return res.status(200).json({ ok: true });
  }

  // ── WhatsApp (default) ────────────────────────────────────────────────────
  if (body?.object === "whatsapp_business_account" && Array.isArray(body?.entry)) {
    for (const entry of body.entry) {
      const changes = entry?.changes || [];
      for (const change of changes) {
        const val = change?.value;
        const messages = val?.messages || [];
        for (const msg of messages) {
          if (msg?.type === "text") {
            const from = msg.from;
            const text = msg.text?.body;
            if (from && text) {
              try {
                await processWhatsAppMessage(from, text);
              } catch (err) {
                console.error("[bot] WhatsApp async error:", err);
              }
            }
          }
        }
      }
    }
  }

  // Always ack Meta immediately
  return res.status(200).send("EVENT_RECEIVED");
}
