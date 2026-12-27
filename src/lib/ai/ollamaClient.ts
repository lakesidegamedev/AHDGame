import { servicesConfig } from "@/lib/config/services";

export interface OllamaChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface OllamaCompletionOptions {
  messages: OllamaChatMessage[];
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  includeReasoningEffort?: boolean;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface OllamaCompletionResult {
  content: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

function chatCompletionsEndpoint(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.endsWith("/") ? rawBaseUrl.slice(0, -1) : rawBaseUrl;
  return trimmed.endsWith("/v1") ? `${trimmed}/chat/completions` : `${trimmed}/v1/chat/completions`;
}

/**
 * Calls Ollama Cloud's OpenAI-compatible chat completions endpoint (same
 * provider used by Andy) with strict timeouts and token bounds. Returns null
 * when unconfigured or on failure so callers fall back cleanly.
 */
export async function callOllamaChat(
  options: OllamaCompletionOptions
): Promise<OllamaCompletionResult | null> {
  const apiKey = options.apiKey ?? servicesConfig.ollamaApiKey();
  if (!apiKey) return null;

  const endpoint = chatCompletionsEndpoint(options.baseUrl ?? servicesConfig.ollamaBaseUrl());
  const model = options.model ?? servicesConfig.ollamaSummaryModel();
  const includeReasoningEffort = options.includeReasoningEffort ?? true;
  const timeoutMs = options.timeoutMs ?? 12000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const body: Record<string, unknown> = {
      model,
      messages: options.messages,
      max_tokens: options.maxTokens ?? 220,
      temperature: options.temperature ?? 0.2,
      stream: false,
      response_format: { type: "json_object" },
    };
    if (includeReasoningEffort) {
      body.reasoning_effort = "none";
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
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
