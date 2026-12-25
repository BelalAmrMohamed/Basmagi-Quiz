// A single cheap, tool-less model call (summaries, isolated reading). Returns null on any error.
export const HELPER_MODELS = { google: "gemini-flash-lite-latest", deepseek: "deepseek-flash", claude: "claude-haiku-5-5" };

export async function askHelper({ apiUrl, provider, useOwnKey, ownKey, authToken, turnId, systemPrompt, text, signal, fetchImpl = globalThis.fetch }) {
  try {
    const headers = { "Content-Type": "application/json" };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const response = await fetchImpl(apiUrl("/api/ai-agent/chat"), {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({
        provider,
        model: HELPER_MODELS[provider],
        messages: [{ role: "user", content: text }],
        systemPrompt,
        useOwnKey: !!useOwnKey,
        ownKey: useOwnKey ? ownKey : undefined,
        enableTools: false,
        stream: false,
        turnId, // same turn: no extra daily charge
      }),
    });
    if (!response.ok) return null;
    const data = await response.json();
    return String(data?.text || "").trim() || null;
  } catch {
    return null;
  }
}
