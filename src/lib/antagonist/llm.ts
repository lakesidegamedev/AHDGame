import {
  callOllamaChat,
  parseJsonObjectFromText,
  type OllamaChatMessage,
  type OllamaCompletionOptions,
  type OllamaCompletionResult,
} from "@/lib/ai/ollamaClient";
import { servicesConfig } from "@/lib/config/services";
import type { CountryId } from "@/lib/constants/countries";
import { isModelRefusal } from "./rules/refusal";

/** Countries where DeepSeek models are skipped unless explicitly opted in. */
const DEEPSEEK_SENSITIVE_COUNTRIES: ReadonlySet<CountryId> = new Set(["CN"]);

export type AntagonistAttemptOutcome = "ok" | "error_or_timeout" | "refusal" | "invalid_json";

export interface AntagonistLlmAttempt {
  model: string;
  outcome: AntagonistAttemptOutcome;
}

export interface AntagonistLlmOptions {
  countryId: CountryId;
  messages: OllamaChatMessage[];
  primaryModel?: string;
  fallbackModels?: string[];
  allowCnDeepseek?: boolean;
  apiKey?: string;
  baseUrl?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  includeReasoningEffort?: boolean;
  chatFn?: (options: OllamaCompletionOptions) => Promise<OllamaCompletionResult | null>;
}

export type AntagonistLlmResult =
  | {
      ok: true;
      parsed: Record<string, unknown>;
      rawContent: string;
      modelUsed: string;
      fallbackUsed: boolean;
      attempts: AntagonistLlmAttempt[];
      promptTokens: number;
      completionTokens: number;
    }
  | {
      ok: false;
      parsed: null;
      rawContent: null;
      modelUsed: null;
      fallbackUsed: boolean;
      attempts: AntagonistLlmAttempt[];
      error: "all_models_failed" | "no_models_configured";
    };

const CHECKED_TEXT_FIELDS = [
  "rationale",
  "title",
  "message",
  "headline",
  "body",
  "justification",
] as const;

function payloadContainsRefusal(payload: Record<string, unknown>): boolean {
  for (const field of CHECKED_TEXT_FIELDS) {
    const value = payload[field];
    if (typeof value === "string" && isModelRefusal(value)) {
      return true;
    }
  }
  const action = payload.action;
  if (action && typeof action === "object" && !Array.isArray(action)) {
    const actionRecord = action as Record<string, unknown>;
    for (const field of CHECKED_TEXT_FIELDS) {
      const value = actionRecord[field];
      if (typeof value === "string" && isModelRefusal(value)) {
        return true;
      }
    }
  }
  return false;
}

/** Resolves the ordered primary + fallback model list for a country turn. */
export function resolveAntagonistModelChain(
  countryId: CountryId,
  options?: {
    primaryModel?: string;
    fallbackModels?: string[];
    allowCnDeepseek?: boolean;
  }
): string[] {
  const primary = options?.primaryModel ?? servicesConfig.antagonistModel();
  const fallbacks = options?.fallbackModels ?? servicesConfig.antagonistFallbackModels();
  const allowCnDeepseek = options?.allowCnDeepseek ?? servicesConfig.antagonistAllowCnDeepseek();
  const skipDeepseek = DEEPSEEK_SENSITIVE_COUNTRIES.has(countryId) && !allowCnDeepseek;

  const seen = new Set<string>();
  const chain: string[] = [];
  for (const raw of [primary, ...fallbacks]) {
    const model = raw.trim();
    if (!model || seen.has(model)) continue;
    if (skipDeepseek && model.toLowerCase().includes("deepseek")) continue;
    seen.add(model);
    chain.push(model);
  }
  return chain;
}

/**
 * Calls Ollama Cloud through the shared `callOllamaChat` transport with
 * refusal detection, JSON validation, and transparent model fallback.
 */
export async function callAntagonistLlm(
  options: AntagonistLlmOptions
): Promise<AntagonistLlmResult> {
  const chain = resolveAntagonistModelChain(options.countryId, {
    primaryModel: options.primaryModel,
    fallbackModels: options.fallbackModels,
    allowCnDeepseek: options.allowCnDeepseek,
  });

  if (chain.length === 0) {
    return {
      ok: false,
      parsed: null,
      rawContent: null,
      modelUsed: null,
      fallbackUsed: false,
      attempts: [],
      error: "no_models_configured",
    };
  }

  const chatFn = options.chatFn ?? callOllamaChat;
  const attempts: AntagonistLlmAttempt[] = [];

  for (let index = 0; index < chain.length; index += 1) {
    const model = chain[index];
    const response = await chatFn({
      messages: options.messages,
      model,
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      maxTokens: options.maxTokens ?? 500,
      temperature: options.temperature ?? 0.3,
      timeoutMs: options.timeoutMs ?? 25000,
      includeReasoningEffort: options.includeReasoningEffort ?? true,
    });

    if (!response) {
      attempts.push({ model, outcome: "error_or_timeout" });
      continue;
    }

    if (isModelRefusal(response.content)) {
      attempts.push({ model, outcome: "refusal" });
      continue;
    }

    const parsed = parseJsonObjectFromText(response.content);
    if (!parsed) {
      attempts.push({ model, outcome: "invalid_json" });
      continue;
    }

    if (payloadContainsRefusal(parsed)) {
      attempts.push({ model, outcome: "refusal" });
      continue;
    }

    attempts.push({ model, outcome: "ok" });
    return {
      ok: true,
      parsed,
      rawContent: response.content,
      modelUsed: response.model || model,
      fallbackUsed: index > 0,
      attempts,
      promptTokens: response.promptTokens,
      completionTokens: response.completionTokens,
    };
  }

  return {
    ok: false,
    parsed: null,
    rawContent: null,
    modelUsed: null,
    fallbackUsed: attempts.length > 1,
    attempts,
    error: "all_models_failed",
  };
}
