// src/lib/turn/nppBehavior.ts
/**
 * Unified NPP Turn Behavior
 *
 * Consolidates all NPP turn-based behavior:
 * - Election entry (deterministic, priority-based)
 * - Bill voting (ideology + whip)
 * - Slate follow-through plus endorsement cleanup
 *
 * All data loaded upfront into shared context for consistency.
 */

import { logger } from "@/lib/observability/logger";
import { withNppAutonomySnapshot } from "@/lib/nppAutonomy/featureFlag";
import { withCountryAccessSnapshot } from "@/lib/countryAccess";
import { substepMarker } from "@/lib/observability/phaseSubsteps";
import { loadNPPContext } from "./npp/context";
import { getDb } from "@/lib/mongodb";
import { processNppMortality } from "@/lib/npp/mortality";
import { processNppPartySwitches } from "./npp/partySwitching";
import { processElectionEntry } from "./npp/electionEntry";
import { processNppEndorsements } from "./npp/endorsements";
import { processBillVoting } from "./npp/billVoting";
import { processStateBillVoting } from "./npp/stateBillVoting";
import { settleExpiredNppDeals } from "./npp/settleNppDeals";
import { processSlateResponses, syncPersistentSlateAssignments } from "./npp/slateResponses";
import { workerConfig } from "@/lib/config/worker";

// ─── Main Export ───────────────────────────────────────────────────────────────

async function runNppTurn(
  now: Date,
  options: {
    billDeadlineNow?: Date;
    currentTurn?: number;
    currentYear: number;
  }
): Promise<{
  entered: number;
  votescast: number;
  speakerVotes: number;
  slateResponses: number;
  deaths: number;
}> {
  logger.info("Turn", "NPP behavior processing started");

  // Env-gated sub-step timing (SIM_CORP_TIMING=1), matching
  // processCorporationTurn; zero-cost when off.
  const timingOn = workerConfig.simCorpTiming();
  const timings: Array<[string, number]> = [];
  let _tPrev = timingOn ? Date.now() : 0;
  // Always feeds the persisted phase sub-steps (#2689).
  const steps = substepMarker();
  const mark = (label: string): void => {
    steps.mark(label);
    if (!timingOn) return;
    const nowMs = Date.now();
    timings.push([label, nowMs - _tPrev]);
    _tPrev = nowMs;
  };

  const db = await getDb();

  // Mortality must run before loading the shared context. Successors and
  // withdrawn candidacies then appear in every downstream NPP phase this turn.
  const mortality = await processNppMortality(db, {
    now,
    year: options.currentYear,
    rng: Math.random,
    ...(options.currentTurn != null ? { turn: options.currentTurn } : {}),
  });
  mark("processNppMortality");

  if (mortality.replacements > 0 || mortality.birthYearsAssigned > 0) {
    logger.info(
      "Turn",
      `NPP mortality: ${mortality.deaths} deaths, ${mortality.retirements} retirements, ${mortality.replacements} successors seated, ${mortality.birthYearsAssigned} birth years assigned`,
      {
        deaths: mortality.deaths,
        retirements: mortality.retirements,
        replacements: mortality.replacements,
        birthYearsAssigned: mortality.birthYearsAssigned,
      }
    );
  }

  const ctx = await loadNPPContext(now, {
    db,
    billDeadlineNow: options.billDeadlineNow,
    currentTurn: options.currentTurn,
  });
  mark("loadNPPContext");

  await processNppPartySwitches(ctx, options.currentTurn ?? ctx.currentTurn);
  mark("processNppPartySwitches");

  const materialized = await syncPersistentSlateAssignments(ctx);
  mark("syncPersistentSlateAssignments");
  logger.info(
    "Turn",
    `Slate persistence sync: ${materialized} races hydrated from prior-cycle assignments`,
    { materialized }
  );

  // Run slate responses BEFORE election entry so accepted rows are ready for
  // the filing pass inside election entry. Incumbent defenders still file
  // first, but accepted slate challengers can then join the same primary.
  const slateSummary = await processSlateResponses(ctx);
  const slateResponses = slateSummary.accepted + slateSummary.declined;
  mark("processSlateResponses");
  logger.info(
    "Turn",
    `NPP slate responses: ${slateSummary.accepted} accepted, ${slateSummary.declined} declined`,
    { accepted: slateSummary.accepted, declined: slateSummary.declined }
  );

  const entered = await processElectionEntry(ctx);
  mark("processElectionEntry");
  logger.info("Turn", `NPP election entry: ${entered} NPPs entered primaries`, { entered });

  // Endorsements are now manual-only from the player-to-NPP panel. The turn
  // pass only withdraws stale or legacy endorsements so resolved campaigns do
  // not carry support forward into the next race.
  const endorsementSummary = await processNppEndorsements(ctx);
  mark("processNppEndorsements");
  logger.info(
    "Turn",
    `NPP endorsements: ${endorsementSummary.withdrawn} withdrawn, ${endorsementSummary.reevaluated} reviewed`,
    { withdrawn: endorsementSummary.withdrawn, reevaluated: endorsementSummary.reevaluated }
  );

  const federalVotesCast = await processBillVoting(ctx);
  mark("processBillVoting");
  const localVotesCast = await processStateBillVoting(ctx);
  mark("processStateBillVoting");
  await settleExpiredNppDeals(ctx);
  mark("settleExpiredNppDeals");
  const votescast = federalVotesCast + localVotesCast;
  logger.info(
    "Turn",
    `NPP bill voting: ${federalVotesCast} federal votes cast, ${localVotesCast} local votes cast`,
    { federalVotesCast, localVotesCast }
  );

  if (timingOn) {
    const total = timings.reduce((s, [, ms]) => s + ms, 0);
    logger.info("npp-timing", `total=${total}ms ${JSON.stringify(timings)}`, {
      totalMs: total,
      timings,
    });
  }

  // Kept for backward-compatible turn summaries after congressional
  // leadership voting became player-only for NPPs.
  const speakerVotes = 0;

  return { entered, votescast, speakerVotes, slateResponses, deaths: mortality.deaths };
}

/**
 * NPP behavior phase. Runs under per-phase snapshots of autonomy level and
 * country access so gates do not re-read documents on every call. Nothing in
 * this phase writes either, which makes the snapshots valid.
 */
export async function processNPPTurn(
  now: Date,
  options: Parameters<typeof runNppTurn>[1]
): ReturnType<typeof runNppTurn> {
  const db = await getDb();
  return withNppAutonomySnapshot(db, () =>
    withCountryAccessSnapshot(db, () => runNppTurn(now, options))
  );
}
