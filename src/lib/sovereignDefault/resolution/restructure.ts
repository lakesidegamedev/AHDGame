import { afterCommit, unboundDb, withSessionDb } from "@/lib/db/sessionDb";
/**
 * Restructure resolution path — Phase 6.
 *
 * Country applies haircut + extended maturity to active sovereign bonds,
 * takes moderate trust hit + FX shock, locks bond markets for 16 turns, and
 * stores GDP penalty intent for Phase 8. Cascade write-downs are Phase 7.
 */

import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { FederalBudget, SovereignCrisisState } from "@/lib/db/types/budget";
import type { SovereignCrisisDecision } from "@/lib/db/types/sovereignCrisisDecision";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import {
  sumOutstandingSovereignPrincipal,
  sovereignDebtTerms,
} from "@/lib/bonds/sovereignPrincipal";
import { applyCountryBondRestructure } from "../bondMutations/restructure";
import { applyCrossCountryTrustHit } from "../sideEffects/trustHit";
import { applyExchangeRateDepreciation } from "../sideEffects/fxDepreciation";
import { emitRestructuredNews } from "../crisisNews";
import { runCascade } from "../cascade/cascadeOrchestrator";
import { emitCascadeSummaryNews, emitMassCascadeAlert } from "../cascade/cascadeNews";
import { applyExecutivePoliticalImpact } from "../political/executivePoliticalImpact";
import { emitCivilUnrestEvents } from "../political/civilUnrestEvents";
import {
  RESTRUCTURE_HAIRCUT,
  RESTRUCTURE_MATURITY_EXTENSION_TURNS,
  RESTRUCTURE_TRUST_HIT,
  RESTRUCTURE_FX_DEPRECIATION,
  RESTRUCTURE_LOCKOUT_TURNS,
  RESTRUCTURE_CREDIT_RATING,
  RESTRUCTURE_GDP_PENALTY,
  RESTRUCTURE_GDP_PENALTY_TURNS,
} from "../constants";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { sovereignCrisisDecisionsCollection } from "@/lib/db/repositories/sovereignCrisisDecisions";

export interface RestructureResolutionInput {
  countryCode: CountryId;
  currentTurn: number;
  realtimeMs: number;
  decisionId: ObjectId;
  executiveCharacterId: ObjectId | null;
  /**
   * When true, the orchestrator skips updating the SovereignCrisisDecision row.
   * The legislative-turn processor is already authoritative for that row in
   * the ratification flow — calling its update first then having the
   * orchestrator overwrite would clobber `state` and
   * `executiveProposedAtRealtimeMs`.
   */
  skipDecisionUpdate?: boolean;
}

export interface RestructureResolutionResult {
  ok: boolean;
  reason?: "not-in-crisisPending" | "no-budget";
  bondsAffected?: number;
}

export async function applyRestructureResolution(
  db: Db,
  input: RestructureResolutionInput
): Promise<RestructureResolutionResult> {
  return withSessionDb(db, (db) => applyRestructureResolutionInTransaction(db, input));
}

async function applyRestructureResolutionInTransaction(
  db: Db,
  input: RestructureResolutionInput
): Promise<RestructureResolutionResult> {
  const { countryCode, currentTurn, realtimeMs, decisionId } = input;

  const budgetId = getNationalBudgetId(countryCode);
  const budget = await federalBudgetCollection(db).findOne({ _id: budgetId });
  if (!budget) return { ok: false, reason: "no-budget" };

  const state: SovereignCrisisState = budget.sovereignCrisisState ?? "normal";
  if (state !== "crisisPending" && state !== "crisisResolving") {
    return { ok: false, reason: "not-in-crisisPending" };
  }

  const { bondsAffected } = await applyCountryBondRestructure(
    db,
    countryCode,
    RESTRUCTURE_HAIRCUT,
    RESTRUCTURE_MATURITY_EXTENSION_TURNS
  );
  await applyCrossCountryTrustHit(db, countryCode, RESTRUCTURE_TRUST_HIT);
  await applyExchangeRateDepreciation(db, countryCode, RESTRUCTURE_FX_DEPRECIATION);

  // Cascade: load the bonds we just restructured and write down their holders.
  // Restructure does not flip `defaulted: true`, so filter on the haircut field
  // we just stamped (the mutator stamps every bond with the same RESTRUCTURE_HAIRCUT).
  const justRestructuredBonds = await bondsCollection(db)
    .find({
      issuerType: "sovereign",
      countryId: countryCode,
      defaulted: false,
      matured: false,
      restructureHaircutPercent: RESTRUCTURE_HAIRCUT,
    })
    .toArray();
  const cascadeResult = await runCascade(db, {
    initialBonds: justRestructuredBonds,
    reason: "restructure",
    currentTurn,
    countryCode,
  });

  // Genuine sovereign-ledger write-down: the haircut stamped
  // on the bonds above IS the write-down, so the stored stock is re-pointed at
  // the post-haircut outstanding sum read back from the ledger. Treasury cash
  // is a separate position and is deliberately untouched: a haircut writes down
  // obligations, never cash. Reading the ledger back (rather than scaling the
  // pre-crisis stock) keeps this a pure function of bond state, so crash/retry
  // replay converges to the same value.
  const postHaircutBonds = await bondsCollection(db)
    .find(
      { issuerType: "sovereign", countryId: countryCode, matured: false, defaulted: false },
      // The outstanding helper re-checks the query-filtered fields, so they
      // must be projected: a doc arriving without `issuerType` reads as
      // non-sovereign and contributes 0, which would zero the stored stock.
      {
        projection: {
          issuerType: 1,
          matured: 1,
          defaulted: 1,
          totalIssued: 1,
          restructureHaircutPercent: 1,
        },
      }
    )
    .toArray();
  const writtenDownPrincipal = Math.round(sumOutstandingSovereignPrincipal(postHaircutBonds));
  const terms = sovereignDebtTerms(writtenDownPrincipal, {
    gdp: budget.gdp ?? 0,
    gdpSmoothed: budget.gdpSmoothed,
    investorConfidence: budget.investorConfidence,
    imfBailoutActive: budget.imfSovereignBailoutActive,
    sovereignRiskAnchor: budget.sovereignRiskAnchor,
  });

  const update: Partial<FederalBudget> = {
    crisisChoice: "restructure",
    crisisChoiceAt: { turn: currentTurn, realtimeMs },
    sovereignCrisisState: "recovering",
    recoveryStartedAt: { turn: currentTurn },
    lastDefaultTurn: currentTurn,
    recoveryFiscalDisciplineStreak: 0,
    marketAccessLockedUntilTurn: currentTurn + RESTRUCTURE_LOCKOUT_TURNS,
    recoveryGdpPenaltyPercent: RESTRUCTURE_GDP_PENALTY,
    recoveryGdpPenaltyTurnsRemaining: RESTRUCTURE_GDP_PENALTY_TURNS,
    creditRating: RESTRUCTURE_CREDIT_RATING,
    crisisAutoActionAt: null,
    crisisLegislativeDeadlineAt: null,
    debt: {
      ...budget.debt,
      principal: writtenDownPrincipal,
      interestRate: terms.interestRate,
    },
    debtToGdpRatio: terms.debtToGdpRatio,
  };

  await federalBudgetCollection(db).updateOne({ _id: budgetId }, { $set: update });

  if (!input.skipDecisionUpdate) {
    const decisionUpdate: Partial<SovereignCrisisDecision> = {
      state: "ratified",
      executiveChoice: "restructure",
      executiveProposedAtRealtimeMs: realtimeMs,
      resolvedAt: new Date(realtimeMs),
      resolvedReason: "Sovereign debt restructured (phase 6 auto-ratify)",
    };
    await sovereignCrisisDecisionsCollection(db).updateOne(
      { _id: decisionId },
      { $set: decisionUpdate }
    );
  }

  await afterCommit(db, () =>
    emitRestructuredNews(countryCode, currentTurn, RESTRUCTURE_HAIRCUT, bondsAffected)
  );
  await afterCommit(db, () => emitCascadeSummaryNews(countryCode, cascadeResult));
  await afterCommit(db, () =>
    emitMassCascadeAlert(unboundDb(db), countryCode, cascadeResult.totalCorpsInsolvent, currentTurn)
  );

  // Phase 11b: executive personal political impact.
  const decision = await sovereignCrisisDecisionsCollection(db).findOne({ _id: decisionId });
  await applyExecutivePoliticalImpact(db, decision?.proposingCharacterId ?? null, "restructure");

  // Phase 11b: civil-unrest event (1 for restructure path).
  await emitCivilUnrestEvents(db, countryCode, "restructure");

  return { ok: true, bondsAffected };
}
