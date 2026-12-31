// =============================================================================
import { readSse } from "../../public/src/components/ai-agent/core/sse.js";
import { DEFAULT_MODELS, resolveModelId, resolveEffort } from "../../public/src/shared/ai-models.js";
// api/ai-agent/_providerClients.js
// Thin adapters that normalize { provider, apiKey, messages } into each
// LLM provider's own request shape, and normalize their responses back to
// a single { text, toolCalls? } shape for the frontend to render.
// `toolCalls` is always an array (possibly empty/absent) — a model turn
// can legitimately request more than one tool call at once, and every
// adapter below must surface all of them, not just the first.
// =============================================================================

/**
 * messages: [{ role: "user"|"assistant"|"tool", content: string, toolCalls?: [...], toolCallId?: string, toolName?: string, isError?: boolean, attachments?: [{mimeType, base64, name}] }, ...]
 *
 * `attachments` is only ever meaningful on user-role messages (a file the
 * user just uploaded). Each provider adapter below either forwards it
 * natively (Google, Claude) or ignores it (DeepSeek — see chat.js's
 * extractAttachmentText, which folds a text-extracted version of the file
 * into `content` itself before DeepSeek ever sees the message, so DeepSeek
 * always just sees plain text and never needs to look at `attachments`).
 */

// Model allowlists, defaults and legacy-id mapping live in ONE shared file
// (public/src/shared/ai-models.js) that the browser imports too. Every
// client-supplied `model` is validated against it before being interpolated
// into the Google request URL — an unchecked value there would be an open
// redirect/SSRF-shaped bug, not just a "wrong model" bug.
export { DEFAULT_MODELS };

function resolveModel(provider, requestedModel) {
  return resolveModelId(provider, requestedModel);
}

// Token counts in one shape ({ input, output }) for every provider.
const geminiUsage = (data) => data?.usageMetadata && {
  input: data.usageMetadata.promptTokenCount || 0,
  output: (data.usageMetadata.candidatesTokenCount || 0) + (data.usageMetadata.thoughtsTokenCount || 0),
};
const openAiUsage = (data) => data?.usage && {
  input: data.usage.prompt_tokens || 0,
  output: data.usage.completion_tokens || 0,
};
const anthropicInput = (usage) =>
  (usage?.input_tokens || 0) + (usage?.cache_creation_input_tokens || 0) + (usage?.cache_read_input_tokens || 0);

export function buildGeminiContents(messages) {
  const contents = [];
  for (const m of messages) {
    if (m.role === "tool") {
      const part = {
        functionResponse: {
          name: m.toolName || "tool",
          response: {
            output: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
            ...(m.isError ? { error: true } : {}),
          },
        },
      };
      const last = contents[contents.length - 1];
      if (last && last.role === "user" && last.parts.some((p) => p.functionResponse)) {
        last.parts.push(part);
      } else {
        contents.push({ role: "user", parts: [part] });
      }
      continue;
    }
    if (m.role === "assistant") {
      const parts = [];
      if (m.content) parts.push({ text: m.content });
      if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
        m.toolCalls.forEach((tc) => {
          const sig = tc.thoughtSignature || tc.thought_signature || "skip_thought_signature_validator";
          parts.push({
            functionCall: { name: tc.name, args: tc.input || {} },
            thought_signature: sig,
            thoughtSignature: sig,
          });
        });
      }
      if (!parts.length) parts.push({ text: "" });
      contents.push({ role: "model", parts });
      continue;
    }
    const parts = [{ text: m.content || "" }];
    if (Array.isArray(m.attachments)) {
      m.attachments.forEach((att) => {
        if (att?.base64 && att?.mimeType) {
          parts.push({ inlineData: { mimeType: att.mimeType, data: att.base64 } });
        }
      });
    }
    contents.push({ role: "user", parts });
  }
  return contents;
}

async function callGoogleAIStudio(apiKey, messages, systemPrompt, tools, requestedModel, effort, streamOptions = {}) {
  const model = resolveModel("google", requestedModel);
  const action = streamOptions.onEvent ? "streamGenerateContent" : "generateContent";
  // The key goes in the x-goog-api-key header, never in the URL, so it can't
  // leak into proxy/CDN/server logs or error messages that echo the URL.
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:${action}${streamOptions.onEvent ? "?alt=sse" : ""}`;

  const contents = buildGeminiContents(messages);

  const body = { contents };

  if (systemPrompt) {
    body.systemInstruction = { parts: [{ text: systemPrompt }] };
  }

  // includeThoughts asks Gemini to return thought *summaries* as parts flagged
  // `thought: true`. They are kept out of `text` and returned as `thinking`.
  const thinkingConfig = { includeThoughts: true };
  // Only send a thinking level the chosen model actually accepts (e.g. "xhigh"
  // is Helium-only; Flash-Lite has no level control). "auto" = model default.
  const level = resolveEffort("google", model, effort);
  if (level) thinkingConfig.thinkingLevel = level;
  body.generationConfig = { ...(body.generationConfig || {}), thinkingConfig };

  if (Array.isArray(tools) && tools.length) {
    const stripUnsupported = (node) => {
      if (Array.isArray(node)) return node.map(stripUnsupported);
      if (!node || typeof node !== "object") return node;
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        if (k === "additionalProperties" || k === "$schema") continue;
        out[k] = stripUnsupported(v);
      }
      return out;
    };
    body.tools = [
      {
        functionDeclarations: tools.map((t) => {
          const decl = { name: t.name, description: t.description };
          if (t.input_schema?.properties && Object.keys(t.input_schema.properties).length) {
            decl.parameters = stripUnsupported(t.input_schema);
          }
          return decl;
        }),
      },
    ];
  }

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify(body),
    signal: streamOptions.signal,
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    const err = new Error(`Google AI Studio error (${res.status}): ${errBody}`);
    err.upstreamStatus = res.status;
    throw err;
  }

  if (streamOptions.onEvent) {
    streamOptions.onOpen?.();
    let text = "";
    let thinking = "";
    const toolCalls = [];
    let usage;
    await readSse(res.body, { signal: streamOptions.signal, onEvent: ({ data }) => {
      if (!data || data === "[DONE]") return;
      const payload = JSON.parse(data);
      usage = geminiUsage(payload) || usage;
      for (const part of payload?.candidates?.[0]?.content?.parts || []) {
        if (part.text && part.thought) {
          thinking += part.text;
          streamOptions.onEvent({ type: "thinking", delta: part.text });
        } else if (part.text) {
          text += part.text;
          streamOptions.onEvent({ type: "text", delta: part.text });
        }
        if (part.functionCall) {
          const call = { id: `call_${Date.now()}_${toolCalls.length}`, name: part.functionCall.name, input: part.functionCall.args || {}, thoughtSignature: part.thoughtSignature || part.thought_signature || undefined };
          toolCalls.push(call);
          streamOptions.onEvent({ type: "toolCall", toolCall: call });
        }
      }
    }});
    const result = { text };
    if (thinking.trim()) result.thinking = thinking.trim();
    if (toolCalls.length) result.toolCalls = toolCalls;
    if (usage) result.usage = usage;
    return result;
  }

  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts
    .filter((p) => p.text && !p.thought)
    .map((p) => p.text)
    .join("");
  const thinking = parts
    .filter((p) => p.text && p.thought)
    .map((p) => p.text)
    .join("\n\n")
    .trim();
  const funcCallParts = parts.filter((p) => p.functionCall);
  const result = { text };
  if (geminiUsage(data)) result.usage = geminiUsage(data);
  if (thinking) result.thinking = thinking;
  if (funcCallParts.length) {
    result.toolCalls = funcCallParts.map((p, idx) => ({
      id: `call_${Date.now()}_${idx}`,
      name: p.functionCall.name,
      input: p.functionCall.args || {},
      thoughtSignature: p.thoughtSignature || p.thought_signature || undefined,
    }));
  }
  return result;
}

async function callOpenAICompatible(provider, endpoint, label, apiKey, messages, systemPrompt, tools, requestedModel, effort, streamOptions = {}, { supportsAttachments = false, extraHeaders = {}, useReasoningObject = false } = {}) {
  const chatMessages = messages.map((m) => {
    if (m.role === "tool") {
      const rawContent = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
      const content = m.isError && !rawContent.startsWith("[Tool error]:")
        ? `[Tool error]: ${rawContent}`
        : rawContent;
      return {
        role: "tool",
        tool_call_id: m.toolCallId || m.toolName || "call_default",
        content,
      };
    }
    if (m.role === "assistant") {
      const msg = { role: "assistant", content: m.content || "" };
      if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
        msg.tool_calls = m.toolCalls.map((tc, idx) => ({
          id: tc.id || `call_${idx}_${tc.name}`,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.input || {}),
          },
        }));
      }
      return msg;
    }
    if (supportsAttachments && Array.isArray(m.attachments) && m.attachments.length) {
      const parts = [{ type: "text", text: m.content || "" }];
      for (const att of m.attachments) {
        if (!att?.base64 || !att?.mimeType) continue;
        if (IMAGE_MIME_TYPES.has(att.mimeType)) {
          parts.push({
            type: "image_url",
            image_url: { url: `data:${att.mimeType};base64,${att.base64}` },
          });
        } else if (att.mimeType === "application/pdf") {
          parts.push({
            type: "file",
            file: {
              filename: att.name || "document.pdf",
              file_data: `data:application/pdf;base64,${att.base64}`,
            },
          });
        }
      }
      return { role: m.role, content: parts };
    }
    return { role: m.role, content: m.content || "" };
  });

  if (systemPrompt) {
    chatMessages.unshift({ role: "system", content: systemPrompt });
  }

  const model = resolveModel(provider, requestedModel);
  const level = resolveEffort(provider, model, effort);
  const reasoningField = level
    ? (useReasoningObject ? { reasoning: { effort: level } } : { reasoning_effort: level })
    : {};
  const body = {
    model,
    messages: chatMessages,
    ...reasoningField,
    ...(streamOptions.onEvent ? { stream: true, stream_options: { include_usage: true } } : {}),
  };

  if (Array.isArray(tools) && tools.length) {
    body.tools = tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.input_schema,
      },
    }));
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
    signal: streamOptions.signal,
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    const err = new Error(`${label} error (${res.status}): ${errBody}`);
    err.upstreamStatus = res.status;
    throw err;
  }

  if (streamOptions.onEvent) {
    streamOptions.onOpen?.();
    let text = "";
    let thinking = "";
    const calls = new Map();
    let usage;
    let finishReason = "";
    await readSse(res.body, { signal: streamOptions.signal, onEvent: ({ data }) => {
      if (!data || data === "[DONE]") return;
      const payload = JSON.parse(data);
      usage = openAiUsage(payload) || usage;
      finishReason = payload?.choices?.[0]?.finish_reason || finishReason;
      const delta = payload?.choices?.[0]?.delta || {};
      const reasoningDelta = delta.reasoning_content || delta.reasoning;
      if (reasoningDelta) {
        thinking += reasoningDelta;
        streamOptions.onEvent({ type: "thinking", delta: reasoningDelta });
      }
      if (delta.content) { text += delta.content; streamOptions.onEvent({ type: "text", delta: delta.content }); }
      for (const frag of delta.tool_calls || []) {
        const index = Number.isInteger(frag.index) ? frag.index : calls.size;
        const call = calls.get(index) || { id: "", name: "", arguments: "" };
        if (frag.id) call.id = frag.id;
        if (frag.function?.name) call.name += frag.function.name;
        if (frag.function?.arguments) call.arguments += frag.function.arguments;
        calls.set(index, call);
      }
    }});
    const toolCalls = [...calls.values()].filter((call) => call.name).map((call, index) => {
      const input = parseToolJsonOrThrow(call.arguments, call.name, finishReason, label, null);
      return { id: call.id || `call_${Date.now()}_${index}`, name: call.name, input };
    });
    for (const toolCall of toolCalls) streamOptions.onEvent({ type: "toolCall", toolCall });
    return { text, ...(thinking.trim() ? { thinking: thinking.trim() } : {}), ...(toolCalls.length ? { toolCalls } : {}), ...(usage ? { usage } : {}) };
  }

  const data = await res.json();
  const message = data?.choices?.[0]?.message;
  const text = message?.content || "";
  const rawThinking = typeof message?.reasoning_content === "string"
    ? message.reasoning_content
    : (typeof message?.reasoning === "string" ? message.reasoning : "");
  const thinking = rawThinking.trim();
  const result = { text };
  if (thinking) result.thinking = thinking;
  if (openAiUsage(data)) result.usage = openAiUsage(data);
  const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  const parsedCalls = toolCalls
    .filter((tc) => tc?.function)
    .map((tc) => {
      const input = parseToolJsonOrThrow(tc.function.arguments, tc.function.name, data?.choices?.[0]?.finish_reason, label, null);
      return { id: tc.id, name: tc.function.name, input };
    });
  if (parsedCalls.length) {
    result.toolCalls = parsedCalls;
  }
  return result;
}

const IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

function callDeepSeek(apiKey, messages, systemPrompt, tools, requestedModel, effort, streamOptions = {}) {
  return callOpenAICompatible(
    "deepseek",
    "https://api.deepseek.com/chat/completions",
    "DeepSeek",
    apiKey,
    messages,
    systemPrompt,
    tools,
    requestedModel,
    effort,
    streamOptions,
    { supportsAttachments: false },
  );
}

function callOpenAI(apiKey, messages, systemPrompt, tools, requestedModel, effort, streamOptions = {}) {
  return callOpenAICompatible(
    "openai",
    "https://api.openai.com/v1/chat/completions",
    "OpenAI",
    apiKey,
    messages,
    systemPrompt,
    tools,
    requestedModel,
    effort,
    streamOptions,
    { supportsAttachments: true },
  );
}

function callOpenRouter(apiKey, messages, systemPrompt, tools, requestedModel, effort, streamOptions = {}) {
  return callOpenAICompatible(
    "openrouter",
    "https://openrouter.ai/api/v1/chat/completions",
    "OpenRouter",
    apiKey,
    messages,
    systemPrompt,
    tools,
    requestedModel,
    effort,
    streamOptions,
    {
      supportsAttachments: true,
      useReasoningObject: true,
      extraHeaders: {
        "HTTP-Referer": "https://basmagi-quiz.vercel.app",
        "X-Title": "Basamgi Exams Platform",
      },
    },
  );
}

const CLAUDE_IMAGE_MIME_TYPES = IMAGE_MIME_TYPES;

const CLAUDE_MAX_TOKENS = 8192;

function parseToolJsonOrThrow(rawJson, toolName, stopReason, provider = "Claude", maxTokens = CLAUDE_MAX_TOKENS) {
  const trimmed = String(rawJson || "").trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    const reason = stopReason === "max_tokens" || stopReason === "length"
      ? `truncated${maxTokens ? ` (max_tokens=${maxTokens})` : ""}`
      : "invalid JSON";
    const err = new Error(`${provider} tool call "${toolName}" arguments were ${reason}.`);
    err.code = "TOOL_JSON_TRUNCATED";
    throw err;
  }
}

async function callClaude(apiKey, messages, systemPrompt, tools, requestedModel, effort, streamOptions = {}) {
  const claudeMessages = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "tool") {
      const toolBlock = {
        type: "tool_result",
        tool_use_id: m.toolCallId || m.toolName || "tool_default",
        content: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
        is_error: !!m.isError,
      };
      const lastMsg = claudeMessages[claudeMessages.length - 1];
      if (lastMsg && lastMsg.role === "user" && Array.isArray(lastMsg.content) && lastMsg.content[0]?.type === "tool_result") {
        lastMsg.content.push(toolBlock);
      } else {
        claudeMessages.push({ role: "user", content: [toolBlock] });
      }
      continue;
    }
    if (m.role === "assistant") {
      if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
        const blocks = [];
        if (m.content) blocks.push({ type: "text", text: m.content });
        m.toolCalls.forEach((tc, idx) => {
          blocks.push({
            type: "tool_use",
            id: tc.id || `toolu_${idx}_${tc.name}`,
            name: tc.name,
            input: tc.input || {},
          });
        });
        claudeMessages.push({ role: "assistant", content: blocks });
        continue;
      }
      claudeMessages.push({ role: "assistant", content: m.content || "" });
      continue;
    }
    if (!Array.isArray(m.attachments) || !m.attachments.length) {
      claudeMessages.push({ role: m.role, content: m.content || "" });
      continue;
    }
    const blocks = [{ type: "text", text: m.content || "" }];
    m.attachments.forEach((att) => {
      if (!att?.base64 || !att?.mimeType) return;
      if (CLAUDE_IMAGE_MIME_TYPES.has(att.mimeType)) {
        blocks.push({
          type: "image",
          source: { type: "base64", media_type: att.mimeType, data: att.base64 },
        });
      } else if (att.mimeType === "application/pdf") {
        blocks.push({
          type: "document",
          source: { type: "base64", media_type: att.mimeType, data: att.base64 },
        });
      }
    });
    claudeMessages.push({ role: m.role, content: blocks });
  }

  const claudeModel = resolveModel("claude", requestedModel);
  const claudeLevel = resolveEffort("claude", claudeModel, effort);
  const body = {
    model: claudeModel,
    max_tokens: CLAUDE_MAX_TOKENS,
    messages: claudeMessages,
    ...(claudeLevel ? { output_config: { effort: claudeLevel === "xhigh" ? "max" : claudeLevel } } : {}),
    ...(streamOptions.onEvent ? { stream: true } : {}),
  };

  if (systemPrompt) {
    body.system = [
      {
        type: "text",
        text: systemPrompt,
        cache_control: { type: "ephemeral" },
      },
    ];
  }

  if (Array.isArray(tools) && tools.length) {
    body.tools = tools.map((tool, idx) =>
      idx === tools.length - 1
        ? { ...tool, cache_control: { type: "ephemeral" } }
        : tool,
    );
  }

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
    signal: streamOptions.signal,
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    const err = new Error(`Claude error (${res.status}): ${errBody}`);
    err.upstreamStatus = res.status;
    throw err;
  }

  if (streamOptions.onEvent) {
    streamOptions.onOpen?.();
    let text = "";
    let thinking = "";
    let stopReason = "";
    const calls = new Map();
    const usage = { input: 0, output: 0 };
    await readSse(res.body, { signal: streamOptions.signal, onEvent: ({ event, data }) => {
      if (!data) return;
      const payload = JSON.parse(data);
      if (event === "message_start") usage.input = anthropicInput(payload.message?.usage);
      if (event === "message_delta") {
        usage.output = payload.usage?.output_tokens || usage.output;
        if (payload.delta?.stop_reason) stopReason = payload.delta.stop_reason;
      }
      if (event === "content_block_start" && payload.content_block?.type === "tool_use") {
        calls.set(payload.index, { id: payload.content_block.id, name: payload.content_block.name, json: "" });
      } else if (event === "content_block_delta") {
        const delta = payload.delta || {};
        if (delta.type === "text_delta" && delta.text) { text += delta.text; streamOptions.onEvent({ type: "text", delta: delta.text }); }
        else if (delta.type === "thinking_delta" && delta.thinking) { thinking += delta.thinking; streamOptions.onEvent({ type: "thinking", delta: delta.thinking }); }
        else if (delta.type === "input_json_delta") calls.get(payload.index) && (calls.get(payload.index).json += delta.partial_json || "");
      } else if (event === "content_block_stop") {
        const call = calls.get(payload.index);
        if (call && !call.emitted) {
          call.emitted = true;
          call.input = parseToolJsonOrThrow(call.json, call.name, stopReason);
          streamOptions.onEvent({ type: "toolCall", toolCall: { id: call.id, name: call.name, input: call.input } });
        }
      }
    }});
    const toolCalls = [...calls.values()].filter((call) => call.name).map((call) => {
      if (!call.emitted) {
        call.input = parseToolJsonOrThrow(call.json, call.name, stopReason);
      }
      return { id: call.id, name: call.name, input: call.input || {} };
    });
    return { text, ...(thinking ? { thinking } : {}), ...(toolCalls.length ? { toolCalls } : {}), ...(usage.input ? { usage } : {}) };
  }

  const data = await res.json();
  const blocks = data?.content || [];
  const text = blocks
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  const result = { text };
  if (data?.usage) result.usage = { input: anthropicInput(data.usage), output: data.usage.output_tokens || 0 };
  const toolUses = blocks.filter((b) => b.type === "tool_use");
  if (toolUses.length) {
    result.toolCalls = toolUses.map((tu) => ({ id: tu.id, name: tu.name, input: tu.input || {} }));
  }
  return result;
}

const PROVIDERS = {
  google: callGoogleAIStudio,
  deepseek: callDeepSeek,
  claude: callClaude,
  openai: callOpenAI,
  openrouter: callOpenRouter,
};

/**
 * @param {"google"|"deepseek"|"claude"|"openai"|"openrouter"} provider
 * @param {string} apiKey
 * @param {Array<{role:string, content:string, toolCalls?:Array<object>, toolCallId?:string, toolName?:string, isError?:boolean}>} messages
 * @param {string} [systemPrompt]
 * @param {Array<object>} [tools]
 * @param {string} [model]
 * @param {string} [effort]
 * @returns {Promise<{ text: string, toolCalls?: Array<{id?: string, name: string, input: object}>, thinking?: string }>}
 */
export async function callProvider(provider, apiKey, messages, systemPrompt, tools, model, effort, streamOptions) {
  const fn = PROVIDERS[provider];
  if (!fn) throw new Error(`Unsupported provider: ${provider}`);
  return fn(apiKey, messages, systemPrompt, tools, model, effort, streamOptions);
}

export function openProviderStream(provider, apiKey, messages, systemPrompt, tools, model, effort, options) {
  if (!isSupportedProvider(provider)) throw new Error(`Unsupported provider: ${provider}`);
  return callProvider(provider, apiKey, messages, systemPrompt, tools, model, effort, options);
}

export function isSupportedProvider(provider) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, provider);
}
