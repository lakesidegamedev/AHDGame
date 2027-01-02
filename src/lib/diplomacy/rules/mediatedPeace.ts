import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import { DEMILITARISATION_MAX_TURNS } from "@/lib/military/peaceTerm";
import { validatePeaceTreatyBundle } from "./peaceTreatyBundle";

/** Turns both governments have to answer a mediated package. */
export const MEDIATION_DURATION_TURNS = 36;
/** Turns a mediator waits after a refusal before trying the same war again. */
export const MEDIATION_COOLDOWN_TURNS = 12;
/** Willingness at which a computer-run government signs. */
export const MEDIATION_ACCEPT_THRESHOLD = 50;

export interface MediatedPackage {
  sideACountry: CountryId;
  sideBCountry: CountryId;
  clauses: readonly PeaceTerm[];
  demilitarises?: CountryId;
}

export interface MediatedSettlement {
  /** The term the peace machinery settles the war with. */
  term: Extract<PeaceTerm, { kind: "white_peace" | "indemnity" }>;
  /** Signs the offer and withdraws. A payer withdraws; nobody wins a white peace. */
  leaver: CountryId;
  other: CountryId;
  /** Applied beside the main term when the package limits one army. */
  limit: { countryId: CountryId; turns: number } | null;
}

/** Turn a package into the single settlement the war can be closed with. */
export function mediatedSettlement(
  pack: MediatedPackage
): { ok: true; settlement: MediatedSettlement } | { ok: false; error: string } {
  const bundle = validatePeaceTreatyBundle(pack.clauses);
  if (!bundle.ok) return { ok: false, error: bundle.error ?? "Invalid peace package." };
  const principals = [pack.sideACountry, pack.sideBCountry];
  let term: MediatedSettlement["term"] = { kind: "white_peace" };
  let limit: MediatedSettlement["limit"] = null;
  for (const clause of pack.clauses) {
    if (clause.kind === "white_peace") continue;
    if (clause.kind === "indemnity") {
      if (!principals.includes(clause.payer))
        return { ok: false, error: "Only the two countries leading this war can pay reparations." };
      if (!Number.isFinite(clause.amount) || clause.amount <= 0)
        return { ok: false, error: "Reparations must be more than zero." };
      term = clause;
      continue;
    }
    if (clause.kind === "demilitarisation") {
      if (!pack.demilitarises || !principals.includes(pack.demilitarises))
        return { ok: false, error: "Name which of the two countries must stop buying arms." };
      if (
        !Number.isInteger(clause.turns) ||
        clause.turns < 1 ||
        clause.turns > DEMILITARISATION_MAX_TURNS
      )
        return {
          ok: false,
          error: `An arms limit can last up to ${DEMILITARISATION_MAX_TURNS} turns.`,
        };
      limit = { countryId: pack.demilitarises, turns: clause.turns };
      continue;
    }
    return { ok: false, error: "A mediator cannot propose that term." };
  }
  const leaver = term.kind === "indemnity" ? term.payer : pack.sideACountry;
  return {
    ok: true,
    settlement: {
      term,
      leaver,
      other: leaver === pack.sideACountry ? pack.sideBCountry : pack.sideACountry,
      limit,
    },
  };
}

export interface PeaceWillingnessInput {
  /** War exhaustion as stored on government approval: 0 is fresh, negative is tired. */
  exhaustion: number;
  /** How far the front has moved this country's way, 0 to 1. */
  ownProgress: number;
  /** How far it has moved the enemy's way, 0 to 1. */
  enemyProgress: number;
  turnsAtWar: number;
  /** Reparations this country pays, as a share of its GDP. */
  paysGdpShare: number;
  receivesReparations: boolean;
  /** This country is the one that must stop buying arms. */
  isLimited: boolean;
  enemyIsLimited: boolean;
  /** Nuclear deterrence score of each side's leading country, 0 to 100. */
  ownDeterrence?: number;
  enemyDeterrence?: number;
}

/**
 * How ready a computer-run government is to sign, 0 to 100. Tired and losing
 * governments settle; a government that is winning holds out for more, and one
 * facing a stronger nuclear arsenal than its own is readier to stop.
 */
export function peaceWillingness(input: PeaceWillingnessInput): number {
  const score =
    30 +
    Math.max(0, -input.exhaustion) * 3 +
    Math.min(15, input.turnsAtWar / 16) +
    input.enemyProgress * 40 -
    input.ownProgress * 40 -
    Math.min(45, input.paysGdpShare * 300) +
    (input.receivesReparations ? 20 : 0) -
    (input.isLimited ? 20 : 0) +
    (input.enemyIsLimited ? 15 : 0) +
    Math.max(0, (input.enemyDeterrence ?? 0) - (input.ownDeterrence ?? 0)) * 0.15;
  return Math.round(Math.max(0, Math.min(100, score)));
}
