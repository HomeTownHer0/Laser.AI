// "Connect your AI": a shop can run the stop reports on its own AI account.
//
//   claude-login  (default) Claude Code on this Mac with the signed-in Claude subscription. No key.
//   anthropic     Claude API with the shop's own key
//   openai        ChatGPT / OpenAI API with the shop's own key
//   gemini        Google Gemini API with the shop's own key
//   compatible    any other AI that speaks the OpenAI format (needs its web address)
//
// The key is kept ONLY on this Mac, in data/ai-settings.json (readable by this Mac user only, never in git).
// The page only ever gets the provider name, the model and the last 4 characters of the key.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Provider = "none" | "claude-login" | "anthropic" | "openai" | "gemini" | "xai" | "mistral" | "deepseek" | "perplexity" | "compatible";
export interface AiSettings { provider: Provider; key?: string; model?: string; baseUrl?: string; connectedAt?: string }

const FILE = join(import.meta.dirname, "..", "..", "data", "ai-settings.json");

export const PROVIDERS: Record<Provider, { label: string; needsKey: boolean; defaultModel?: string; keyHelp?: string }> = {
  none: { label: "No AI connected", needsKey: false },
  "claude-login": { label: "Claude (your Claude login on this computer)", needsKey: false },
  anthropic: { label: "Claude API", needsKey: true, defaultModel: "auto", keyHelp: "console.anthropic.com → API keys" },
  openai: { label: "ChatGPT (OpenAI API)", needsKey: true, defaultModel: "gpt-6.2-sol", keyHelp: "platform.openai.com → API keys" },
  gemini: { label: "Google Gemini", needsKey: true, defaultModel: "gemini-3.6-flash", keyHelp: "aistudio.google.com → Get API key" },
  xai: { label: "Grok (xAI)", needsKey: true, defaultModel: "grok-4.7", keyHelp: "console.x.ai → API keys" },
  mistral: { label: "Mistral", needsKey: true, defaultModel: "mistral-large-latest", keyHelp: "console.mistral.ai → API keys" },
  deepseek: { label: "DeepSeek", needsKey: true, defaultModel: "deepseek-chat", keyHelp: "platform.deepseek.com → API keys" },
  perplexity: { label: "Perplexity", needsKey: true, defaultModel: "sonar", keyHelp: "perplexity.ai → Settings → API" },
  compatible: { label: "Other AI (OpenAI-compatible)", needsKey: true, keyHelp: "the AI provider's dashboard" },
};

export function loadAiSettings(): AiSettings {
  try { if (existsSync(FILE)) return JSON.parse(readFileSync(FILE, "utf8")); } catch { /* fall back */ }
  return { provider: "claude-login" };
}

export function saveAiSettings(s: AiSettings) {
  if (s.provider === "claude-login" && (!s.model || s.model === "auto")) { rmSync(FILE, { force: true }); for (const k of Object.keys(aiHealth)) delete (aiHealth as Record<string, unknown>)[k]; return; }
  for (const k of Object.keys(aiHealth)) delete (aiHealth as Record<string, unknown>)[k]; // new key, fresh record
  writeFileSync(FILE, JSON.stringify({ ...s, connectedAt: new Date().toISOString() }, null, 2));
  chmodSync(FILE, 0o600);
}

// How the connected key did on its last real report. If it fails, the report is written with the
// Claude login instead (see investigate.ts), and the page says so.
export const aiHealth: { lastOkAt?: string; lastFailAt?: string; lastError?: string } = {};
// Every report written since the server started: when, which machine, which AI, and whether it fell back.
export const aiActivity: { at: string; machine: string; by: string; fellBack: boolean }[] = [];
export function logAiActivity(machine: string, by: string, fellBack: boolean) {
  aiActivity.push({ at: new Date().toISOString(), machine, by, fellBack });
  if (aiActivity.length > 50) aiActivity.shift();
}

// These speak the OpenAI chat format at their own fixed web address (from each provider's docs).
const OPENAI_STYLE: Partial<Record<Provider, { base: string; who: string }>> = {
  openai: { base: "https://api.openai.com/v1", who: "OpenAI" },
  xai: { base: "https://api.x.ai/v1", who: "Grok (xAI)" },
  mistral: { base: "https://api.mistral.ai/v1", who: "Mistral" },
  deepseek: { base: "https://api.deepseek.com", who: "DeepSeek" },
  perplexity: { base: "https://api.perplexity.ai", who: "Perplexity" },
};

// What the page may see: never the key itself.
export function publicAiStatus() {
  const s = loadAiSettings();
  return {
    provider: s.provider,
    label: PROVIDERS[s.provider]?.label ?? s.provider,
    model: s.model ?? PROVIDERS[s.provider]?.defaultModel ?? null,
    auto: s.provider === "claude-login" || s.provider === "anthropic" ? (s.model ?? "auto") === "auto" : null, // Auto switch on the page
    keyEnd: s.key ? s.key.slice(-4) : null,
    baseUrl: s.provider === "compatible" ? s.baseUrl ?? null : null,
    connectedAt: s.connectedAt ?? null,
    health: { ...aiHealth },
    activity: aiActivity.slice(-20),
    providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, needsKey: p.needsKey, defaultModel: p.defaultModel ?? "", keyHelp: p.keyHelp ?? "" })),
  };
}

// Send one prompt to a key-based provider and return its text answer.
export async function askProvider(s: AiSettings, prompt: string, timeoutMs: number): Promise<string> {
  const picked = s.model || PROVIDERS[s.provider]?.defaultModel;
  const model = picked === "auto" ? "claude-haiku-5-5" : picked; // Auto: tests and plain questions use the cheap model
  const signal = AbortSignal.timeout(timeoutMs);
  const fail = (who: string, res: Response, body: any) => {
    const msg = body?.error?.message ?? body?.error ?? res.statusText;
    if (res.status === 401 || res.status === 403) return new Error(`${who} did not accept the key.`);
    return new Error(`${who}: ${typeof msg === "string" ? msg : res.status}`);
  };
  if (!s.key) throw new Error("No key connected.");
  if (!model) throw new Error("No model chosen.");

  if (s.provider === "anthropic") {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", signal,
      headers: { "x-api-key": s.key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 2500, messages: [{ role: "user", content: prompt }] }),
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) throw fail("Claude API", res, body);
    return (body.content ?? []).map((c: any) => c.text ?? "").join("");
  }

  if (OPENAI_STYLE[s.provider] || s.provider === "compatible") {
    const base = OPENAI_STYLE[s.provider]?.base ?? String(s.baseUrl ?? "").replace(/\/+$/, "");
    if (!/^https?:\/\//.test(base)) throw new Error("Enter the AI's web address (for example https://api.example.com/v1).");
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST", signal,
      headers: { authorization: `Bearer ${s.key}`, "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }] }),
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) throw fail(OPENAI_STYLE[s.provider]?.who ?? "The AI", res, body);
    return String(body.choices?.[0]?.message?.content ?? "");
  }

  if (s.provider === "gemini") {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST", signal,
      headers: { "x-goog-api-key": s.key, "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }] }),
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) throw fail("Gemini", res, body);
    return (body.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
  }

  throw new Error(`Unknown AI: ${s.provider}`);
}

// Check a key works before saving it: one tiny question.
export async function testConnection(s: AiSettings): Promise<void> {
  const text = await askProvider(s, "Reply with the single word OK.", 30_000);
  if (!text.trim()) throw new Error("The AI answered with nothing.");
}

// The models this key can use right now, straight from the AI's own list, so the page's dropdown
// is always current. Only models that can write text are kept.
export async function listModels(s: AiSettings): Promise<{ id: string; name: string }[]> {
  if (!s.key) throw new Error("Paste your key first.");
  const signal = AbortSignal.timeout(15_000);
  const get = async (url: string, headers: Record<string, string>) => {
    const res = await fetch(url, { signal, headers });
    const body: any = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) throw new Error("The AI did not accept the key.");
    if (!res.ok) throw new Error(`Could not get the model list (${res.status}).`);
    return body;
  };
  if (s.provider === "anthropic") {
    const b = await get("https://api.anthropic.com/v1/models?limit=100", { "x-api-key": s.key, "anthropic-version": "2023-06-01" });
    return (b.data ?? []).map((m: any) => ({ id: m.id, name: m.display_name ?? m.id }));
  }
  if (s.provider === "gemini") {
    const b = await get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { "x-goog-api-key": s.key });
    return (b.models ?? []).filter((m: any) => (m.supportedGenerationMethods ?? []).includes("generateContent") && /gemini/i.test(m.name))
      .map((m: any) => ({ id: String(m.name).replace(/^models\//, ""), name: m.displayName ?? m.name }));
  }
  if (OPENAI_STYLE[s.provider] || s.provider === "compatible") {
    const base = OPENAI_STYLE[s.provider]?.base ?? String(s.baseUrl ?? "").replace(/\/+$/, "");
    if (!/^https?:\/\//.test(base)) throw new Error("Enter the AI's web address first.");
    const b = await get(`${base}/models`, { authorization: `Bearer ${s.key}` });
    const skip = /embed|whisper|tts|dall-e|image|audio|realtime|transcribe|moderation|search|vision-preview|instruct/i;
    return (b.data ?? []).map((m: any) => String(m.id)).filter((id: string) => !skip.test(id))
      .sort((a: string, z: string) => z.localeCompare(a)).map((id: string) => ({ id, name: id }));
  }
  throw new Error("This AI has no model list.");
}
