#!/usr/bin/env tsx
/**
 * Standalone Project Evil Keir runner.
 *
 * Runs strictly outside processTurn as independent state brains for any
 * full-simulation country configured in `evilKeirConfig.countries` or
 * discovered via `--auto` from `/api/internal/antagonist/eligible`.
 * Built-in doctrines cover RU, CN, DE, UK and JP; other countries get a
 * coalition fallback doctrine.
 *
 * Flow per country: GET /brief -> callAntagonistLlm -> POST /act.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CountryId } from "@/lib/constants/countries";
import { ALL_COUNTRY_IDS } from "@/lib/constants/countryClientConfig";
import { callAntagonistLlm } from "@/lib/antagonist/llm";
import {
  DEFAULT_ANTAGONIST_RUNNER_COUNTRIES,
  doctrineForCountry,
  type AntagonistRunnerCountry,
} from "@/lib/antagonist/rules/prompts";

type SupportedCountry = AntagonistRunnerCountry;

interface RunnerState {
  doctrineId: string;
  countryId: CountryId;
  lastTurn: number | null;
  lastRunAt: string | null;
  lastAction: string | null;
  lastModelUsed: string | null;
  fallbackUsed: boolean;
  policyGoals: string[];
  lastPolicyGoals?: string[];
  recentMemory: Array<{ turn: number; action: string; note: string }>;
}

interface CliOptions {
  once: boolean;
  shadow: boolean;
  auto: boolean;
  countries: SupportedCountry[];
  stateDir: string;
  baseUrl: string;
  intervalMs: number;
  concurrency: number;
}

const MAX_CONCURRENCY = 20;

function isSupportedCountry(value: string): value is SupportedCountry {
  return ALL_COUNTRY_IDS.includes(value as CountryId);
}

function parseCountryValues(raw: string): SupportedCountry[] {
  const out: SupportedCountry[] = [];
  for (const part of raw.split(",")) {
    const value = part.trim().toUpperCase();
    if (!value) continue;
    if (!isSupportedCountry(value)) {
      throw new Error(`Unsupported --country value: ${value}.`);
    }
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

function parseCliArgs(argv: string[]): CliOptions {
  let once = false;
  let shadow = false;
  let auto = process.env.EVIL_KEIR_AUTO === "true";
  let countries: SupportedCountry[] | null = null;
  let stateDir = process.env.EVIL_KEIR_STATE_DIR?.trim() || "/var/lib/evil-keir";
  let baseUrl = process.env.EVIL_KEIR_BASE_URL?.trim() || "http://127.0.0.1:3000";
  let intervalMs = 300_000;
  let concurrency = 4;

  const envCountries = process.env.EVIL_KEIR_COUNTRIES?.trim();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--once") {
      once = true;
    } else if (arg === "--shadow") {
      shadow = true;
    } else if (arg === "--auto") {
      auto = true;
    } else if ((arg === "--country" || arg === "--countries") && argv[i + 1]) {
      const parsed = parseCountryValues(argv[i + 1]);
      countries = [...(countries ?? []), ...parsed.filter((code) => !countries?.includes(code))];
      i += 1;
    } else if (arg === "--state-dir" && argv[i + 1]) {
      stateDir = argv[i + 1].trim();
      i += 1;
    } else if (arg === "--base-url" && argv[i + 1]) {
      baseUrl = argv[i + 1].trim();
      i += 1;
    } else if (arg === "--concurrency" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 1) {
        concurrency = Math.min(MAX_CONCURRENCY, Math.round(parsed));
      }
      i += 1;
    } else if (arg === "--interval-ms" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 1000) {
        intervalMs = Math.round(parsed);
      }
      i += 1;
    }
  }

  const resolvedCountries =
    countries ??
    (envCountries ? parseCountryValues(envCountries) : [...DEFAULT_ANTAGONIST_RUNNER_COUNTRIES]);

  return {
    once,
    shadow,
    auto,
    countries:
      resolvedCountries.length > 0 ? resolvedCountries : [...DEFAULT_ANTAGONIST_RUNNER_COUNTRIES],
    stateDir,
    baseUrl: baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl,
    intervalMs,
    concurrency,
  };
}

function emptyState(countryId: CountryId, doctrineId: string): RunnerState {
  return {
    doctrineId,
    countryId,
    lastTurn: null,
    lastRunAt: null,
    lastAction: null,
    lastModelUsed: null,
    fallbackUsed: false,
    policyGoals: [],
    lastPolicyGoals: [],
    recentMemory: [],
  };
}

async function readState(
  filePath: string,
  countryId: CountryId,
  doctrineId: string
): Promise<RunnerState> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<RunnerState>;
    return {
      ...emptyState(countryId, doctrineId),
      ...parsed,
      policyGoals: Array.isArray(parsed.policyGoals)
        ? parsed.policyGoals.filter((goal): goal is string => typeof goal === "string").slice(-3)
        : Array.isArray(parsed.lastPolicyGoals)
          ? parsed.lastPolicyGoals
              .filter((goal): goal is string => typeof goal === "string")
              .slice(-3)
          : [],
      recentMemory: Array.isArray(parsed.recentMemory) ? parsed.recentMemory.slice(-10) : [],
    };
  } catch {
    return emptyState(countryId, doctrineId);
  }
}

async function saveState(filePath: string, state: RunnerState): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function parsePolicyGoals(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .slice(0, 3);
  }
  if (typeof raw === "string" && raw.trim().length > 0) return [raw.trim()];
  return [];
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const width = Math.max(1, Math.min(limit, items.length));
  const runners = Array.from({ length: width }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

function parseConfiguredCountries(brief: {
  evilKeirConfig?: { countries?: unknown };
}): SupportedCountry[] {
  const raw = brief.evilKeirConfig?.countries;
  if (!Array.isArray(raw)) return [];
  const out: SupportedCountry[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const value = item.trim().toUpperCase();
    if (isSupportedCountry(value) && !out.includes(value)) out.push(value);
  }
  return out;
}

async function runCountryOnce(
  countryId: CountryId,
  token: string,
  options: CliOptions
): Promise<{ configuredCountries: SupportedCountry[] }> {
  const briefRes = await fetch(`${options.baseUrl}/api/internal/antagonist/${countryId}/brief`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!briefRes.ok) {
    console.error(`[evil-keir:${countryId}] brief failed with HTTP ${briefRes.status}`);
    return { configuredCountries: [] };
  }
  const brief = (await briefRes.json()) as {
    currentTurn?: number;
    preset?: string | null;
    evilKeirConfig?: { enabled?: boolean; mode?: string; countries?: unknown };
    control?: { isTargeted?: boolean; skipReason?: string | null };
  };
  const configuredCountries = parseConfiguredCountries(brief);

  if (brief.control?.skipReason === "player-led") {
    console.log(`[evil-keir:${countryId}] skipped (player-led)`);
    return { configuredCountries };
  }
  if (!options.shadow && (!brief.evilKeirConfig?.enabled || brief.evilKeirConfig?.mode === "off")) {
    console.log(`[evil-keir:${countryId}] skipped (config disabled or off)`);
    return { configuredCountries };
  }
  if (!options.shadow && brief.control?.isTargeted === false) {
    console.log(`[evil-keir:${countryId}] skipped (${brief.control.skipReason ?? "not-targeted"})`);
    return { configuredCountries };
  }

  const doctrine = doctrineForCountry(countryId, brief.preset);
  const statePath = path.join(options.stateDir, doctrine.stateFile);
  const state = await readState(statePath, countryId, doctrine.id);

  const llm = await callAntagonistLlm({
    countryId,
    messages: [
      { role: "system", content: doctrine.systemPrompt },
      {
        role: "user",
        content: JSON.stringify({
          doctrine: doctrine.id,
          policyGoals: state.policyGoals,
          recentMemory: state.recentMemory.slice(-5),
          lastPolicyGoals: state.lastPolicyGoals,
          brief,
        }),
      },
    ],
  });

  if (!llm.ok) {
    console.error(
      `[evil-keir:${countryId}] all models failed (${llm.attempts.map((a) => `${a.model}:${a.outcome}`).join(", ")})`
    );
    return { configuredCountries };
  }

  const action =
    llm.parsed.action && typeof llm.parsed.action === "object"
      ? llm.parsed.action
      : { type: "no_action" };
  const rationale =
    typeof llm.parsed.rationale === "string" && llm.parsed.rationale.trim().length > 0
      ? llm.parsed.rationale.trim()
      : "Strategic posture maintained.";
  const parsedGoals = parsePolicyGoals(llm.parsed.policyGoals);
  const policyGoals = parsedGoals.length > 0 ? parsedGoals : state.policyGoals;

  const actRes = await fetch(`${options.baseUrl}/api/internal/antagonist/${countryId}/act`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      action,
      rationale,
      ...(policyGoals.length > 0 ? { policyGoals } : {}),
      modelUsed: llm.modelUsed,
      fallbackUsed: llm.fallbackUsed,
      ...(options.shadow ? { dryRun: true } : {}),
    }),
  });

  const actBody = (await actRes.json().catch(() => ({}))) as {
    ok?: boolean;
    executed?: boolean;
    shadow?: boolean;
    note?: string;
    guardrailBlockReason?: string;
  };
  const actionType =
    typeof (action as Record<string, unknown>).type === "string"
      ? String((action as Record<string, unknown>).type)
      : "no_action";
  const currentTurn = typeof brief.currentTurn === "number" ? brief.currentTurn : 0;

  state.lastTurn = currentTurn;
  state.lastRunAt = new Date().toISOString();
  state.lastAction = actionType;
  state.lastModelUsed = llm.modelUsed;
  state.fallbackUsed = llm.fallbackUsed;
  state.policyGoals = policyGoals;
  state.lastPolicyGoals = policyGoals;
  state.recentMemory = [
    ...state.recentMemory.slice(-9),
    {
      turn: currentTurn,
      action: actionType,
      note: actBody.guardrailBlockReason ?? actBody.note ?? (actBody.shadow ? "shadow" : "ok"),
    },
  ];
  await saveState(statePath, state);

  console.log(
    `[evil-keir:${countryId}] turn=${currentTurn} action=${actionType} model=${llm.modelUsed} fallback=${llm.fallbackUsed} http=${actRes.status} executed=${actBody.executed === true}`
  );
  return { configuredCountries };
}

async function main(): Promise<void> {
  const token = process.env.ANTAGONIST_INTERNAL_TOKEN?.trim();
  if (!token) {
    console.error("[evil-keir] ANTAGONIST_INTERNAL_TOKEN is required.");
    process.exitCode = 1;
    return;
  }

  const options = parseCliArgs(process.argv.slice(2));
  const resolveInitialCountries = async (): Promise<SupportedCountry[]> => {
    if (!options.auto) return options.countries;
    const res = await fetch(`${options.baseUrl}/api/internal/antagonist/eligible`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      console.error(`[evil-keir] eligible discovery failed with HTTP ${res.status}`);
      return options.countries;
    }
    const data = (await res.json()) as { countries?: string[] };
    const discovered = (data.countries ?? []).filter((code): code is SupportedCountry =>
      isSupportedCountry(code)
    );
    return discovered.length > 0 ? discovered : options.countries;
  };
  const runPass = async () => {
    let queue: SupportedCountry[] = [...(await resolveInitialCountries())];
    const scheduled = new Set<SupportedCountry>(queue);
    for (let wave = 0; wave < 3 && queue.length > 0; wave += 1) {
      const batch = queue;
      queue = [];
      const results = await mapWithConcurrency(batch, options.concurrency, (countryId) =>
        runCountryOnce(countryId, token, options)
      );
      for (const result of results) {
        for (const configured of result.configuredCountries) {
          if (!scheduled.has(configured)) {
            scheduled.add(configured);
            queue.push(configured);
          }
        }
      }
    }
  };

  if (options.once) {
    await runPass();
    return;
  }

  while (true) {
    await runPass();
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs));
  }
}

void main();
