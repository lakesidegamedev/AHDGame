import { servicesConfig } from "@/lib/config/services";

export interface DeepSeekChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface DeepSeekCompletionOptions {
  messages: DeepSeekChatMessage[];
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface DeepSeekCompletionResult {
  content: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

function normalizedBaseUrl(raw: string): string {
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

/**
 * Calls DeepSeek's OpenAI-compatible chat completions endpoint with strict
 * timeouts and token bounds. Returns null when unconfigured or on failure so
 * callers can fall back cheaply without interrupting requests.
 */
export async function callDeepSeekChat(
  options: DeepSeekCompletionOptions
): Promise<DeepSeekCompletionResult | null> {
  const apiKey = servicesConfig.deepseekApiKey();
  if (!apiKey) return null;

  const baseUrl = normalizedBaseUrl(servicesConfig.deepseekBaseUrl());
  const model = options.model ?? servicesConfig.deepseekSummaryModel();
  const timeoutMs = options.timeoutMs ?? 8000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: options.messages,
        max_tokens: options.maxTokens ?? 220,
        temperature: options.temperature ?? 0.2,
      }),
      signal: controller.signal,
    });

    if (!response.ok) return null;
    const data = (await response.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) return null;

    return {
      content,
      model: data.model ?? model,
      promptTokens: data.usage?.prompt_tokens ?? 0,
      completionTokens: data.usage?.completion_tokens ?? 0,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extracts a JSON object from a model response without relying on regular
 * expressions, tolerating optional markdown fences around the payload.
 */
export function parseJsonObjectFromText(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
