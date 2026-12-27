#!/usr/bin/env tsx
/**
 * Standalone bulk background-nation AI batch runner.
 *
 * Runs strictly outside processTurn: fetches up to 16 stalest background-macro
 * nations, sends them in ONE compact LLM call, validates strict JSON output,
 * and posts clamped updates to /api/internal/antagonist/background-batch.
 */
import { callAntagonistLlm } from "@/lib/antagonist/llm";
import {
  BACKGROUND_BATCH_DEFAULT_CADENCE_TURNS,
  BACKGROUND_BATCH_DEFAULT_MAX_COUNTRIES,
  backgroundBatchPayloadSchema,
  buildBackgroundBatchPrompt,
  type BackgroundBatchBrief,
} from "@/lib/antagonist/rules/backgroundBatch";

interface CliOptions {
  once: boolean;
  shadow: boolean;
  cadenceTurns: number;
  maxCountries: number;
  baseUrl: string;
  intervalMs: number;
}

function parseCliArgs(argv: string[]): CliOptions {
  let once = false;
  let shadow = false;
  let cadenceTurns = BACKGROUND_BATCH_DEFAULT_CADENCE_TURNS;
  let maxCountries = BACKGROUND_BATCH_DEFAULT_MAX_COUNTRIES;
  let baseUrl = process.env.EVIL_KEIR_BASE_URL?.trim() || "http://127.0.0.1:3000";
  let intervalMs = 600_000;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--once") {
      once = true;
    } else if (arg === "--shadow") {
      shadow = true;
    } else if (arg === "--cadence" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 1) {
        cadenceTurns = Math.min(168, Math.round(parsed));
      }
      i += 1;
    } else if (arg === "--max-countries" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 1) {
        maxCountries = Math.min(32, Math.round(parsed));
      }
      i += 1;
    } else if (arg === "--base-url" && argv[i + 1]) {
      baseUrl = argv[i + 1].trim();
      i += 1;
    } else if (arg === "--interval-ms" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 1000) {
        intervalMs = Math.round(parsed);
      }
      i += 1;
    }
  }

  return {
    once,
    shadow,
    cadenceTurns,
    maxCountries,
    baseUrl: baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl,
    intervalMs,
  };
}

interface BackgroundBriefResponse {
  due?: boolean;
  currentTurn?: number;
  cadenceTurns?: number;
  lastBatchTurn?: number | null;
  countries?: BackgroundBatchBrief[];
}

async function runBatchOnce(token: string, options: CliOptions): Promise<void> {
  const briefUrl =
    `${options.baseUrl}/api/internal/antagonist/background-brief` +
    `?cadence=${options.cadenceTurns}&maxCountries=${options.maxCountries}`;

  const briefRes = await fetch(briefUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!briefRes.ok) {
    console.error(`[bg-batch] brief failed with HTTP ${briefRes.status}`);
    return;
  }

  const brief = (await briefRes.json()) as BackgroundBriefResponse;
  const countries = Array.isArray(brief.countries) ? brief.countries : [];
  const currentTurn = typeof brief.currentTurn === "number" ? brief.currentTurn : 0;

  if (countries.length === 0) {
    console.log(`[bg-batch] turn=${currentTurn} no eligible background nations`);
    return;
  }

  if (!options.shadow && brief.due === false) {
    console.log(
      `[bg-batch] turn=${currentTurn} skipped (not due; last=${brief.lastBatchTurn ?? "never"} cadence=${options.cadenceTurns})`
    );
    return;
  }

  const prompt = buildBackgroundBatchPrompt(countries);
  const llm = await callAntagonistLlm({
    countryId: "US",
    maxTokens: 2000,
    temperature: 0.25,
    timeoutMs: 45_000,
    messages: [
      {
        role: "system",
        content:
          "You are a concise macroeconomic and diplomatic batch simulator for background nations. Return strict JSON only with no markdown fences and no em or en dashes.",
      },
      { role: "user", content: prompt },
    ],
  });

  if (!llm.ok) {
    console.error(
      `[bg-batch] turn=${currentTurn} LLM failed (${llm.attempts.map((a) => `${a.model}:${a.outcome}`).join(", ")})`
    );
    return;
  }

  const validated = backgroundBatchPayloadSchema.safeParse(llm.parsed);
  if (!validated.success) {
    console.error(
      `[bg-batch] turn=${currentTurn} invalid JSON payload: ${validated.error.issues.map((i) => i.message).join("; ")}`
    );
    return;
  }

  if (options.shadow) {
    console.log(
      `[bg-batch] shadow turn=${currentTurn} model=${llm.modelUsed} count=${validated.data.decisions.length}`
    );
    console.log(JSON.stringify(validated.data, null, 2));
    return;
  }

  const postRes = await fetch(`${options.baseUrl}/api/internal/antagonist/background-batch`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(validated.data),
  });
  const body = (await postRes.json().catch(() => ({}))) as {
    updatedCount?: number;
    briefCount?: number;
    skippedEntityIds?: string[];
  };
  console.log(
    `[bg-batch] turn=${currentTurn} model=${llm.modelUsed} fallback=${llm.fallbackUsed} http=${postRes.status} updated=${body.updatedCount ?? 0} briefs=${body.briefCount ?? 0} skipped=${body.skippedEntityIds?.length ?? 0}`
  );
}

async function main(): Promise<void> {
  const token = process.env.ANTAGONIST_INTERNAL_TOKEN?.trim();
  if (!token) {
    console.error("[bg-batch] ANTAGONIST_INTERNAL_TOKEN is required.");
    process.exitCode = 1;
    return;
  }

  const options = parseCliArgs(process.argv.slice(2));
  if (options.once) {
    await runBatchOnce(token, options);
    return;
  }

  while (true) {
    await runBatchOnce(token, options);
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs));
  }
}

void main();
