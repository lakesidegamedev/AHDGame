#!/usr/bin/env tsx
/**
 * Standalone Project Evil Keir runner.
 *
 * Runs strictly outside processTurn as two independent state brains:
 *   - RU -> moscow-doctrine.json
 *   - CN -> beijing-doctrine.json
 *
 * Flow per country: GET /brief -> callAntagonistLlm -> POST /act.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CountryId } from "@/lib/constants/countries";
import { callAntagonistLlm } from "@/lib/antagonist/llm";

type SupportedCountry = "RU" | "CN";

interface DoctrineSpec {
  id: string;
  stateFile: string;
  systemPrompt: string;
}

const DOCTRINE_BY_COUNTRY: Record<SupportedCountry, DoctrineSpec> = {
  RU: {
    id: "moscow-doctrine",
    stateFile: "moscow-doctrine.json",
    systemPrompt: [
      "You are the strategic foreign-policy planner for Russia (moscow-doctrine) in a geopolitical simulation game.",
      "Act as an independent realist state: protect core security interests, manage sanctions and energy leverage, handle the Ukraine theater pragmatically, and engage Washington and Beijing opportunistically.",
      "Avoid em dashes and en dashes in all text. Respond strictly with one JSON object containing keys: action (object with type and required fields) and rationale (concise string under 400 chars).",
      "Choose no_action when holding position is strategically optimal or remaining action budget is zero.",
    ].join(" "),
  },
  CN: {
    id: "beijing-doctrine",
    stateFile: "beijing-doctrine.json",
    systemPrompt: [
      "You are the strategic foreign-policy planner for China (beijing-doctrine) in a geopolitical simulation game.",
      "Act as an independent long-horizon state: safeguard Pacific Strait interests, manage trade and supply-chain leverage, calibrate relations with Moscow without subordination, and issue measured diplomatic communiques.",
      "Avoid em dashes and en dashes in all text. Respond strictly with one JSON object containing keys: action (object with type and required fields) and rationale (concise string under 400 chars).",
      "Choose no_action when holding position is strategically optimal or remaining action budget is zero.",
    ].join(" "),
  },
};

interface RunnerState {
  doctrineId: string;
  countryId: SupportedCountry;
  lastTurn: number | null;
  lastRunAt: string | null;
  lastAction: string | null;
  lastModelUsed: string | null;
  fallbackUsed: boolean;
  recentMemory: Array<{ turn: number; action: string; note: string }>;
}

interface CliOptions {
  once: boolean;
  shadow: boolean;
  countries: SupportedCountry[];
  stateDir: string;
  baseUrl: string;
  intervalMs: number;
}

function parseCliArgs(argv: string[]): CliOptions {
  let once = false;
  let shadow = false;
  let countries: SupportedCountry[] = ["RU", "CN"];
  let stateDir = process.env.EVIL_KEIR_STATE_DIR?.trim() || "/var/lib/evil-keir";
  let baseUrl = process.env.EVIL_KEIR_BASE_URL?.trim() || "http://127.0.0.1:3000";
  let intervalMs = 300_000;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--once") {
      once = true;
    } else if (arg === "--shadow") {
      shadow = true;
    } else if (arg === "--country" && argv[i + 1]) {
      const value = argv[i + 1].trim().toUpperCase();
      if (value !== "RU" && value !== "CN") {
        throw new Error(`Unsupported --country value: ${value}. Use RU or CN.`);
      }
      countries = [value];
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
    countries,
    stateDir,
    baseUrl: baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl,
    intervalMs,
  };
}

function emptyState(countryId: SupportedCountry, doctrineId: string): RunnerState {
  return {
    doctrineId,
    countryId,
    lastTurn: null,
    lastRunAt: null,
    lastAction: null,
    lastModelUsed: null,
    fallbackUsed: false,
    recentMemory: [],
  };
}

async function readState(
  filePath: string,
  countryId: SupportedCountry,
  doctrineId: string
): Promise<RunnerState> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<RunnerState>;
    return {
      ...emptyState(countryId, doctrineId),
      ...parsed,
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

async function runCountryOnce(
  countryId: SupportedCountry,
  token: string,
  options: CliOptions
): Promise<void> {
  const doctrine = DOCTRINE_BY_COUNTRY[countryId];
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
  };

  if (!options.shadow && (!brief.evilKeirConfig?.enabled || brief.evilKeirConfig?.mode === "off")) {
    console.log(`[evil-keir:${countryId}] skipped (config disabled or off)`);
    return;
  }

  const llm = await callAntagonistLlm({
    countryId: countryId as CountryId,
    messages: [
      { role: "system", content: doctrine.systemPrompt },
      {
        role: "user",
        content: JSON.stringify({
          doctrine: doctrine.id,
          recentMemory: state.recentMemory.slice(-5),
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

  const actRes = await fetch(`${options.baseUrl}/api/internal/antagonist/${countryId}/act`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      action,
      rationale,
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
  const runPass = async () => {
    for (const countryId of options.countries) {
      await runCountryOnce(countryId, token, options);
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
