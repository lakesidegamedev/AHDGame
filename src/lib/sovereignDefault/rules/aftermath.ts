/**
 * Sovereign default aftermath. Repudiation and restructuring cut real output
 * over the first turns and leave longer credit and government approval penalties.
 * The recorded resolution turn anchors all three effects.
 */
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { CreditRating, FederalBudget } from "@/lib/db/types/budget";
import {
  REPUDIATE_GDP_PENALTY,
  REPUDIATE_GDP_PENALTY_TURNS,
  RESTRUCTURE_GDP_PENALTY,
  RESTRUCTURE_GDP_PENALTY_TURNS,
} from "../constants";

export type SovereignDefaultHistory = Pick<FederalBudget, "lastDefaultTurn" | "crisisChoice">;

const AFTERMATH = {
  repudiate: {
    gdpLoss: REPUDIATE_GDP_PENALTY,
    gdpTurns: REPUDIATE_GDP_PENALTY_TURNS,
    approvalLoss: 12,
    creditSteps: [
      [2, "B"],
      [5, "BB"],
      [8, "BBB"],
      [10, "A"],
      [12, "AA"],
    ],
  },
  restructure: {
    gdpLoss: RESTRUCTURE_GDP_PENALTY,
    gdpTurns: RESTRUCTURE_GDP_PENALTY_TURNS,
    approvalLoss: 8,
    creditSteps: [
      [2, "BB"],
      [4, "BBB"],
      [8, "A"],
      [10, "AA"],
    ],
  },
} as const satisfies Record<
  "repudiate" | "restructure",
  {
    gdpLoss: number;
    gdpTurns: number;
    approvalLoss: number;
    creditSteps: readonly (readonly [years: number, ceiling: CreditRating])[];
  }
>;

function defaultTerms(history: SovereignDefaultHistory, turn: number) {
  const { lastDefaultTurn, crisisChoice } = history;
  if (
    typeof lastDefaultTurn !== "number" ||
    !Number.isSafeInteger(lastDefaultTurn) ||
    lastDefaultTurn < 0 ||
    !Number.isSafeInteger(turn) ||
    lastDefaultTurn > turn ||
    (crisisChoice !== "repudiate" && crisisChoice !== "restructure")
  ) {
    return null;
  }
  return { start: lastDefaultTurn, age: turn - lastDefaultTurn, terms: AFTERMATH[crisisChoice] };
}

export function projectSovereignDefaultAftermath(history: SovereignDefaultHistory, turn: number) {
  const event = defaultTerms(history, turn);
  if (!event) return null;
  const { age, start, terms } = event;
  const finalStep = terms.creditSteps.at(-1)!;
  const duration = finalStep[0] * TURNS_PER_YEAR;
  const step = terms.creditSteps.find(([years]) => age < years * TURNS_PER_YEAR);
  if (!step) return null;
  return {
    defaultTurn: start,
    creditCeiling: step[1],
    nextCreditStepTurn: start + step[0] * TURNS_PER_YEAR,
    expiresTurn: start + duration,
    approvalPoints: -terms.approvalLoss * ((duration - age) / duration),
    gdpTurnsRemaining: Math.max(0, terms.gdpTurns - age),
    gdpInstallmentLoss: 1 - (1 - terms.gdpLoss) ** (1 / terms.gdpTurns),
  };
}

/** Apply one installment on each turn after resolution. */
export function sovereignDefaultGdpRetention(history: SovereignDefaultHistory, turn: number) {
  const event = defaultTerms(history, turn);
  if (!event || event.age === 0 || event.age > event.terms.gdpTurns) return 1;
  const { gdpLoss, gdpTurns } = event.terms;
  return (1 - gdpLoss) ** (1 / gdpTurns);
}

/** Preview a verified skipped output shock in 96 future installments. */
export function historicDefaultGdpCatchup(history: SovereignDefaultHistory, turn: number) {
  const event = defaultTerms(history, turn);
  if (!event || event.age < event.terms.gdpTurns) return null;
  const turns = 2 * TURNS_PER_YEAR;
  return {
    turns,
    totalLoss: event.terms.gdpLoss,
    retentionPerTurn: (1 - event.terms.gdpLoss) ** (1 / turns),
  };
}
