#!/usr/bin/env tsx
/**
 * Standalone Project Evil Keir runner.
 *
 * Runs strictly outside processTurn with independent per-country state files
 * and bounded concurrency across any configured full-sim NPP country.
 *
 * Flow per country: GET /brief -> callAntagonistLlm -> POST /act.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { callAntagonistLlm } from "@/lib/antagonist/llm";
import {
  DEFAULT_ANTAGONIST_RUNNER_COUNTRIES,
  resolveDoctrineForCountry,
} from "@/lib/antagonist/rules/prompts";

interface RunnerState {
  doctrineId: string;
  countryId: CountryId;
  lastTurn: number | null;
  lastRunAt: string | null;
  lastAction: string | null;
  lastModelUsed: string | null;
  lastPolicyGoals: string[];
  fallbackUsed: boolean;
  recentMemory: Array<{ turn: number; action: string; note: string }>;
}

interface CliOptions {
  once: boolean;
  shadow: boolean;
  auto: boolean;
  countries: CountryId[];
  concurrency: number;
  stateDir: string;
  baseUrl: string;
  intervalMs: number;
}

function parseCountryList(raw: string): CountryId[] {
  const seen = new Set<CountryId>();
  for (const part of raw.split(",")) {
    const code = part.trim().toUpperCase();
    if (!code) continue;
    if (!(code in COUNTRY_CONFIGS)) {
      throw new Error(`Unsupported country code: ${code}.`);
    }
    seen.add(code as CountryId);
  }
  if (seen.size === 0) {
    throw new Error("At least one valid country code is required.");
  }
  return Array.from(seen);
}

function parseCliArgs(argv: string[]): CliOptions {
  let once = false;
  let shadow = false;
  let auto = process.env.EVIL_KEIR_AUTO === "true";
  const envCountries = process.env.EVIL_KEIR_COUNTRIES?.trim();
  let countries: CountryId[] = envCountries
    ? parseCountryList(envCountries)
    : [...DEFAULT_ANTAGONIST_RUNNER_COUNTRIES];
  let concurrency = 2;
  let stateDir = process.env.EVIL_KEIR_STATE_DIR?.trim() || "/var/lib/evil-keir";
  let baseUrl = process.env.EVIL_KEIR_BASE_URL?.trim() || "http://127.0.0.1:3000";
  let intervalMs = 300_000;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--once") {
      once = true;
    } else if (arg === "--shadow") {
      shadow = true;
    } else if (arg === "--auto") {
      auto = true;
    } else if (arg === "--country" && argv[i + 1]) {
      countries = parseCountryList(argv[i + 1]);
      i += 1;
    } else if (arg === "--countries" && argv[i + 1]) {
      countries = parseCountryList(argv[i + 1]);
      i += 1;
    } else if (arg === "--concurrency" && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed)) {
        concurrency = Math.min(8, Math.max(1, Math.round(parsed)));
      }
      i += 1;
    } else if (arg === "--state-dir" && argv[i + 1]) {
      stateDir = argv[i + 1].trim();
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
    auto,
    countries,
    concurrency,
    stateDir,
    baseUrl: baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl,
    intervalMs,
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
    lastPolicyGoals: [],
    fallbackUsed: false,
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
      lastPolicyGoals: Array.isArray(parsed.lastPolicyGoals)
        ? parsed.lastPolicyGoals.filter((g): g is string => typeof g === "string").slice(0, 5)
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
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim().slice(0, 160))
    .filter((entry) => entry.length > 0)
    .slice(0, 5);
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  const queue = [...items];
  const workerCount = Math.min(Math.max(1, limit), queue.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (next === undefined) return;
      await worker(next);
    }
  });
  await Promise.all(workers);
}

async function runCountryOnce(
  countryId: CountryId,
  token: string,
  options: CliOptions
): Promise<void> {
  const doctrine = resolveDoctrineForCountry(countryId);
  const statePath = path.join(options.stateDir, doctrine.stateFile);
  const state = await readState(statePath, countryId, doctrine.id);

  const briefRes = await fetch(`${options.baseUrl}/api/internal/antagonist/${countryId}/brief`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!briefRes.ok) {
    console.error(`[evil-keir:${countryId}] brief failed with HTTP ${briefRes.status}`);
    return;
  }
  const brief = (await briefRes.json()) as {
    currentTurn?: number;
    evilKeirConfig?: { enabled?: boolean; mode?: string };
    control?: { isTargeted?: boolean; skipReason?: string | null };
  };

  if (brief.control?.skipReason === "player-led") {
    console.log(`[evil-keir:${countryId}] skipped (player-led)`);
    return;
  }
  if (!options.shadow && brief.control?.isTargeted === false) {
    console.log(`[evil-keir:${countryId}] skipped (${brief.control.skipReason ?? "not-targeted"})`);
    return;
  }
  if (!options.shadow && (!brief.evilKeirConfig?.enabled || brief.evilKeirConfig?.mode === "off")) {
    console.log(`[evil-keir:${countryId}] skipped (config disabled or off)`);
    return;
  }

  const llm = await callAntagonistLlm({
    countryId,
    messages: [
      { role: "system", content: doctrine.systemPrompt },
      {
        role: "user",
        content: JSON.stringify({
          doctrine: doctrine.id,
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
    return;
  }

  const action =
    llm.parsed.action && typeof llm.parsed.action === "object"
      ? llm.parsed.action
      : { type: "no_action" };
  const rationale =
    typeof llm.parsed.rationale === "string" && llm.parsed.rationale.trim().length > 0
      ? llm.parsed.rationale.trim()
      : "Strategic posture maintained.";
  const policyGoals = parsePolicyGoals(llm.parsed.policyGoals);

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
  state.lastPolicyGoals = policyGoals;
  state.fallbackUsed = llm.fallbackUsed;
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
}

async function main(): Promise<void> {
  const token = process.env.ANTAGONIST_INTERNAL_TOKEN?.trim();
  if (!token) {
    console.error("[evil-keir] ANTAGONIST_INTERNAL_TOKEN is required.");
    process.exitCode = 1;
    return;
  }

  const options = parseCliArgs(process.argv.slice(2));
  const resolvePassCountries = async (): Promise<CountryId[]> => {
    if (!options.auto) return options.countries;
    const res = await fetch(`${options.baseUrl}/api/internal/antagonist/eligible`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      console.error(`[evil-keir] eligible discovery failed with HTTP ${res.status}`);
      return options.countries;
    }
    const data = (await res.json()) as { countries?: string[] };
    const discovered = (data.countries ?? []).filter(
      (code): code is CountryId => code in COUNTRY_CONFIGS
    );
    return discovered.length > 0 ? discovered : options.countries;
  };
  const runPass = async () => {
    const passCountries = await resolvePassCountries();
    await runWithConcurrency(passCountries, options.concurrency, (countryId) =>
      runCountryOnce(countryId, token, options)
    );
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
