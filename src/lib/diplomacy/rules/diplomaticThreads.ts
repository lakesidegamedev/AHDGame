import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { DiplomaticThreadIntent, UltimatumConsequence } from "@/lib/db/types/diplomacy";
import { sanitizeDiplomaticText } from "@/lib/antagonist/rules/sanitizer";

export const ULTIMATUM_MIN_TURNS = 6;
export const ULTIMATUM_MAX_TURNS = 96;
export const ULTIMATUM_DEFAULT_TURNS = 24;
export const BILATERAL_PACT_DEFAULT_TURNS = 240;

export const HIGH_PROFILE_THREAD_INTENTS: ReadonlySet<DiplomaticThreadIntent> = new Set([
  "ultimatum",
  "protest",
  "non_aggression_pact",
  "bilateral_defense_pact",
  "ceasefire_proposal",
  "mediation_offer",
]);

export function canonicalPairKey(
  a: CountryId,
  b: CountryId
): {
  id: string;
  countryA: CountryId;
  countryB: CountryId;
} {
  return a < b
    ? { id: `${a}:${b}`, countryA: a, countryB: b }
    : { id: `${b}:${a}`, countryA: b, countryB: a };
}

export function clampStandingScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.max(-100, Math.min(100, Math.round(score)));
}

export function standingDeltaForIntent(intent: DiplomaticThreadIntent): number {
  switch (intent) {
    case "assurance":
      return 4;
    case "sanctions_relief_offer":
      return 3;
    case "ceasefire_proposal":
    case "mediation_offer":
      return 2;
    case "non_aggression_pact":
    case "bilateral_defense_pact":
      return 5;
    case "protest":
      return -8;
    case "ultimatum":
      return -15;
    case "note":
    default:
      return 0;
  }
}

export function standingDeltaForResponse(
  intent: DiplomaticThreadIntent,
  action: "accept" | "reject" | "ultimatum_fired" | "break_pact" | "lend_lease"
): number {
  if (action === "break_pact") return -35;
  if (action === "ultimatum_fired") return -20;
  if (action === "lend_lease") return 12;
  if (action === "accept") {
    if (intent === "bilateral_defense_pact") return 20;
    if (intent === "non_aggression_pact") return 15;
    if (intent === "ultimatum") return -5;
    return 8;
  }
  if (intent === "ultimatum") return -12;
  if (intent === "non_aggression_pact" || intent === "bilateral_defense_pact") return -5;
  return -2;
}

export interface ValidatedThreadInput {
  subject: string;
  body: string;
  deadlineTurn: number | null;
  ultimatumConsequence: UltimatumConsequence | null;
}

export function validateThreadPayload(params: {
  fromCountry: CountryId;
  toCountry: CountryId;
  intent: DiplomaticThreadIntent;
  subject: string;
  body: string;
  currentTurn: number;
  deadlineTurns?: number;
  ultimatumConsequence?: UltimatumConsequence | null;
}): { ok: true; value: ValidatedThreadInput } | { ok: false; error: string } {
  if (params.fromCountry === params.toCountry) {
    return { ok: false, error: "A country cannot open a diplomatic thread with itself." };
  }

  const subjectCheck = sanitizeDiplomaticText(params.subject, { minLength: 2, maxLength: 140 });
  if (!subjectCheck.ok) {
    return { ok: false, error: `Invalid subject (${subjectCheck.rejectedReason ?? "safety"}).` };
  }
  const bodyCheck = sanitizeDiplomaticText(params.body, { minLength: 2, maxLength: 1200 });
  if (!bodyCheck.ok) {
    return { ok: false, error: `Invalid message (${bodyCheck.rejectedReason ?? "safety"}).` };
  }

  let deadlineTurn: number | null = null;
  let ultimatumConsequence: UltimatumConsequence | null = null;

  if (params.intent === "ultimatum") {
    const rawTurns = params.deadlineTurns ?? ULTIMATUM_DEFAULT_TURNS;
    const bounded = Math.max(
      ULTIMATUM_MIN_TURNS,
      Math.min(ULTIMATUM_MAX_TURNS, Math.round(rawTurns))
    );
    deadlineTurn = params.currentTurn + bounded;
    if (!params.ultimatumConsequence) {
      return {
        ok: false,
        error: "Ultimatums require a declared consequence that auto-fires on expiry.",
      };
    }
    ultimatumConsequence = {
      kind: params.ultimatumConsequence.kind,
      ...(params.ultimatumConsequence.commodity
        ? { commodity: params.ultimatumConsequence.commodity }
        : {}),
      ...(params.ultimatumConsequence.durationTurns != null
        ? {
            durationTurns: Math.max(
              6,
              Math.min(120, Math.round(params.ultimatumConsequence.durationTurns))
            ),
          }
        : {}),
    };
  } else if (
    params.intent === "non_aggression_pact" ||
    params.intent === "bilateral_defense_pact" ||
    params.intent === "ceasefire_proposal" ||
    params.intent === "sanctions_relief_offer" ||
    params.intent === "mediation_offer"
  ) {
    const turns = Math.max(
      ULTIMATUM_MIN_TURNS,
      Math.min(ULTIMATUM_MAX_TURNS, Math.round(params.deadlineTurns ?? 48))
    );
    deadlineTurn = params.currentTurn + turns;
  }

  return {
    ok: true,
    value: {
      subject: subjectCheck.sanitized,
      body: bodyCheck.sanitized,
      deadlineTurn,
      ultimatumConsequence,
    },
  };
}
