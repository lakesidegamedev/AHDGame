import { withSessionDb } from "@/lib/db/sessionDb";
/*
 * One-Party State Bill Lifecycle Processor
 *
 * Runs once per turn over every `governmentType: "onePartyState"` country.
 * Default is unicameral (CN): bills pass in the lower chamber only, no assent delay.
 * Bicameral configs (RU) require BOTH chambers to pass; a second-chamber
 * rejection kills the bill (no override).
 *
 * Also folds enacted bills into policy-alignment inputs and consumes pending
 * purge events.
 */
import {
  governmentLeaderReference,
  leaderStateId,
  type LeaderReference,
} from "@/lib/government/leaderReference";

import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getGameStateCore } from "@/lib/gameState";
import {
  COUNTRY_CONFIGS,
  getCountryConfig,
  type CountryConfig,
  type CountryId,
} from "@/lib/constants/countries";
import {
  type PurgeEvent,
  DEFAULT_POLICY_AXIS_EFFECTS,
} from "@/lib/onePartyState/rulingPartyPriorities";

import { processRulingPartyConfidenceTurn } from "@/lib/turn/rulingPartyConfidenceTurn";
import { ensureLeaderStateExists } from "@/lib/turn/rulingPartyConfidence";
import { processPopularLegitimacyTurn } from "@/lib/turn/popularLegitimacyTurn";
import { processRegimeEscalationTurn } from "@/lib/turn/regimeEscalationTurn";
// Side-effect import: registers all stage decision-event handlers with
// the central registry. Must run before resolveActiveDecision /
// expireDecisionsForTurn dispatch into the registry.
import "@/lib/onePartyState/decisionEvents";
import {
  collectEconomicSignalsForCountry,
  collectElectionCredibilitySignals,
  collectInternalRepressionSignals,
  mapPurgeEventsToInput,
  mapEnactedBillsToInput,
} from "@/lib/turn/popularLegitimacyDriverCollectors";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { getCountryLeaderStatesCollection } from "@/lib/db/collections/countryLeaderState";
import { INITIAL_POPULAR_LEGITIMACY } from "@/lib/turn/popularLegitimacy";
import { getCountryState } from "@/lib/countryState";
import { getCountryStateCollection } from "@/lib/db/collections/countryState";
import { runBillLifecycle } from "@/lib/turn/billLifecycle/engine";
import { buildOnePartyBillConfig } from "@/lib/turn/billLifecycle/configs/oneParty";
import { type Bg1991ConstitutionalProposal } from "@/lib/countries/bg/constitutionalProposals1991";
import { BG_CONTINUED_ASSEMBLY_DISSOLUTION_ID } from "@/lib/countries/bg/assemblyDissolution1991";
import {
  passesBgConstitution1991,
  passesBgContinuedAssemblyDissolution,
  bg1991ConstituentDisposition,
} from "@/lib/countries/bg/rules/constitutionalDecision1991";
import { buildConfiguredCountryBillLifecycle } from "@/lib/turn/billLifecycle/configs/configuredCountry";
import type { BillLifecycleRuntimeContext } from "@/lib/turn/billLifecycle/types";
import { type Ro1992ElectoralProposal } from "@/lib/countries/ro/electoralProposals1992";
import { passesRoElectoralAmendment } from "@/lib/countries/ro/rules/electoralDecision1992";
import { passesHuElectoralAmendment } from "@/lib/countries/hu/rules/electoralLaw";
import { type Hu1994ElectoralProposal } from "@/lib/countries/hu/electoralProposals1994";

import { type Hu2011ElectoralProposal } from "@/lib/countries/hu/electoralProposals2011";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { rulingPartyPurgeEventsCollection } from "@/lib/db/repositories/rulingPartyPurgeEvents";
import { ro1992ElectoralProposalsCollection } from "@/lib/db/repositories/ro1992ElectoralProposals";
import { bg1991ConstitutionalProposalsCollection } from "@/lib/db/repositories/bg1991ConstitutionalProposals";
import { hu2011ElectoralProposalsCollection } from "@/lib/db/repositories/hu2011ElectoralProposals";
import { hu1994ElectoralProposalsCollection } from "@/lib/db/repositories/hu1994ElectoralProposals";
import { logger } from "@/lib/observability/logger";

const DEMOCRATIC_1991_COUNTRIES: readonly CountryId[] = ["PL", "CS", "HU", "RO", "BG", "YU"];

/**
 * Process the registry's one-party countries and their authored democratic
 * 1991 counterparts. Democratic countries use their configured chamber graph
 * without one-party confidence or regime drift.
 *
 * Runtime gating: reads governmentType from the countryState collection,
 * not COUNTRY_CONFIGS, so a country that has been converted out of
 * onePartyState (Stage-4 collapse / convention ratification) keeps its existing
 * stop guard unless this is one of the six democratic 1991 configurations.
 */
export async function processOnePartyBillLifecycleForCountry(
  countryId: CountryId,
  now: Date,
  context?: BillLifecycleRuntimeContext
): Promise<{ enacted: number; failed: number }> {
  if (!COUNTRY_CONFIGS[countryId]) return { enacted: 0, failed: 0 };
  const db = context?.db ?? (await getDb());
  const runtime = await getCountryState(db, countryId);
  const gameState = context ? null : await getGameStateCore();
  const currentTurn = context?.currentTurn ?? gameState?.currentTurn ?? 1;
  const preset =
    context?.preset ?? (typeof gameState?.preset === "string" ? gameState.preset : undefined);
  if (runtime.governmentType !== "onePartyState") {
    // These registry entries also host the democratic 1991 institutions.
    // Other converted one-party countries keep their existing conversion guard.
    if (preset === "1991-default" && DEMOCRATIC_1991_COUNTRIES.includes(countryId)) {
      const state = await countryGameStatesCollection(db).findOne(
        { _id: countryId },
        { projection: { dissolvedTurn: 1 } }
      );
      if (state?.dissolvedTurn != null) return { enacted: 0, failed: 0 };
      const lifecycle = buildConfiguredCountryBillLifecycle(countryId, preset);
      if (countryHasFeature("huTurn", countryId)) {
        const proposals = await Promise.all([
          hu1994ElectoralProposalsCollection<Hu1994ElectoralProposal>(db).findOne(
            { _id: "1991-default:hu-electoral:threshold1994", status: "open" },
            { projection: { billId: 1, revision: 1 } }
          ),
          hu2011ElectoralProposalsCollection<Hu2011ElectoralProposal>(db).findOne(
            { _id: "1991-default:hu-electoral:system2011", status: "open" },
            { projection: { billId: 1, revision: 1 } }
          ),
        ]);
        for (const stage of lifecycle.stages) {
          if (stage.kind !== "chamberVote") continue;
          stage.passCheck = (bill, totals) => {
            const mandate = bill.hungarianElectoralMandate;
            if (!mandate) return undefined;
            const proposal = proposals[mandate.kind === "threshold1994" ? 0 : 1];
            return Boolean(
              proposal &&
              proposal.billId.equals(bill._id) &&
              mandate.proposalId === proposal._id &&
              mandate.revision === proposal.revision &&
              (mandate.kind === "threshold1994" || mandate.kind === "system2011") &&
              passesHuElectoralAmendment(totals, 386)
            );
          };
        }
      }
      if (countryHasFeature("bgTurn", countryId)) {
        const proposals =
          await bg1991ConstitutionalProposalsCollection<Bg1991ConstitutionalProposal>(db)
            .find(
              {
                _id: {
                  $in: [
                    "1991-default:bg-constitutional:constitution1991",
                    BG_CONTINUED_ASSEMBLY_DISSOLUTION_ID,
                  ],
                },
                status: "open",
              },
              { projection: { billId: 1, revision: 1, capacity: 1, disposition: 1 } }
            )
            .toArray();
        for (const stage of lifecycle.stages)
          if (stage.kind === "chamberVote")
            stage.passCheck = (bill, totals) => {
              const mandate = bill.bulgarianConstitutionalMandate;
              if (!mandate) return undefined;
              const proposal = proposals.find((row) => row._id === mandate.proposalId);
              if (
                !proposal ||
                proposal.capacity !== 400 ||
                !proposal.billId.equals(bill._id) ||
                mandate.revision !== proposal.revision ||
                bg1991ConstituentDisposition(mandate.disposition) !==
                  bg1991ConstituentDisposition(proposal.disposition)
              )
                return false;
              return mandate.kind === "dissolution1991"
                ? proposal._id === BG_CONTINUED_ASSEMBLY_DISSOLUTION_ID &&
                    passesBgContinuedAssemblyDissolution(totals, 400)
                : mandate.kind === "constitution1991" &&
                    proposal._id === "1991-default:bg-constitutional:constitution1991" &&
                    passesBgConstitution1991(totals, 400);
            };
      }
      if (countryHasFeature("roTurn", countryId)) {
        const proposal = await ro1992ElectoralProposalsCollection<Ro1992ElectoralProposal>(
          db
        ).findOne(
          { _id: "1991-default:ro-electoral:parliament1992", status: "open" },
          { projection: { billId: 1, revision: 1, capacities: 1 } }
        );
        for (const stage of lifecycle.stages)
          if (stage.kind === "chamberVote") {
            stage.passCheck = (bill, totals) => {
              const mandate = bill.romanianElectoralMandate;
              if (!mandate) return undefined;
              return Boolean(
                proposal &&
                proposal.billId.equals(bill._id) &&
                mandate.proposalId === proposal._id &&
                mandate.revision === proposal.revision &&
                mandate.kind === "parliament1992" &&
                passesRoElectoralAmendment(
                  totals,
                  stage.officeTypeFor(bill) === "senator"
                    ? proposal.capacities.senate
                    : proposal.capacities.deputies
                )
              );
            };
          }
      }
      const result = await runBillLifecycle(db, lifecycle, now, currentTurn, preset, context?.rng);
      return {
        enacted: result.transitionedTo.signed ?? 0,
        failed: result.transitionedTo.failed ?? 0,
      };
    }
    const state = await countryGameStatesCollection(db).findOne(
      { _id: countryId },
      { projection: { dissolvedTurn: 1 } }
    );
    if (state?.dissolvedTurn != null) return { enacted: 0, failed: 0 };
    const { runBillLifecycleForConfiguredCountry } =
      await import("@/lib/turn/billLifecycle/dispatch");
    return runBillLifecycleForConfiguredCountry(countryId, now, {
      ...context,
      db,
      currentTurn,
      preset,
    });
  }
  // Era-resolved, not the flat table: legislature SHAPE is preset-dependent, and this
  // config decides `upperKey` - and therefore `originChambers`, which every stage's
  // expired-filter scopes on.
  const config = getCountryConfig(countryId, preset);
  return processCountryBills(db, config, now, currentTurn, preset, context?.rng);
}

/**
 * Process expired one-party-state lower-chamber bills across every
 * runtime one-party country in a single call. Useful for one-shot admin
 * tools and tests; production routes through the per-country registry
 * above to stay symmetric with UK/JP/DE.
 *
 * Queries the countryState collection (not COUNTRY_CONFIGS) so a
 * mid-game system conversion immediately removes a country from the
 * iteration set.
 */
export async function processOnePartyBillLifecycle(now: Date): Promise<{
  enacted: number;
  failed: number;
}> {
  const db = await getDb();
  const gameState = await getGameStateCore();
  const currentTurn = gameState?.currentTurn ?? 1;

  const onePartyStates = await getCountryStateCollection(db)
    .find({ governmentType: "onePartyState" })
    .toArray();
  // Era-resolved per country: legislature shape is preset-dependent, and the config
  // decides `upperKey` and therefore `originChambers`.
  const preset = typeof gameState?.preset === "string" ? gameState.preset : undefined;
  const onePartyCountries = onePartyStates
    .map((s) => (COUNTRY_CONFIGS[s.countryId] ? getCountryConfig(s.countryId, preset) : undefined))
    .filter((c): c is CountryConfig => !!c);

  let totalEnacted = 0;
  let totalFailed = 0;

  for (const config of onePartyCountries) {
    const result = await processCountryBills(db, config, now, currentTurn, preset);
    totalEnacted += result.enacted;
    totalFailed += result.failed;
  }

  return { enacted: totalEnacted, failed: totalFailed };
}

async function processCountryBills(
  db: Db,
  config: CountryConfig,
  now: Date,
  currentTurn: number,
  preset?: string,
  rng?: () => number
): Promise<{ enacted: number; failed: number }> {
  const countryId = config.id;

  // Resolve expired lower-chamber bills via the unified engine and
  // return enacted categories for regime drift.
  const engineResult = await runBillLifecycle(
    db,
    buildOnePartyBillConfig(config, preset),
    now,
    currentTurn,
    preset,
    rng
  );
  const enacted = engineResult.transitionedTo.signed ?? 0;
  const failed = engineResult.transitionedTo.failed ?? 0;
  const enactedCategories = engineResult.enactedCategories;

  const [gov, pendingPurges, economic, election, internalRepression] = await Promise.all([
    getGovernmentFormationsCollection(db).findOne({ _id: countryId }),
    rulingPartyPurgeEventsCollection<PurgeEvent>(db)
      .find({ countryId, processed: false })
      .toArray(),
    collectEconomicSignalsForCountry(db, countryId),
    collectElectionCredibilitySignals(db, countryId, currentTurn, {
      opsMultiplier: null,
      isElectionTurn: false,
    }),
    collectInternalRepressionSignals(db, countryId),
  ]);
  const leader = governmentLeaderReference(gov);
  if (leader) {
    await ensureLeaderStateExists(db, countryId, leader, currentTurn).catch((err) =>
      logger.warn(
        "onePartyBillLifecycle",
        `${countryId} leader-state self-heal on per-turn tick failed`,
        { error: err }
      )
    );
  }
  await applyCountryBillEffects(db, countryId, currentTurn, [
    [
      "popular",
      async (tx) => {
        if (!leader) return;
        await processPopularLegitimacyTurn({
          db: tx,
          countryId,
          leaderCharacterId: leader,
          currentTurn,
          economic,
          purges: mapPurgeEventsToInput(pendingPurges),
          enactedBills: mapEnactedBillsToInput(
            enactedCategories,
            config.policyAxisEffects ?? DEFAULT_POLICY_AXIS_EFFECTS
          ),
          election,
          internalRepression,
        });
      },
    ],
    [
      "confidence",
      (tx) =>
        processCountryConfidenceDrift(tx, countryId, currentTurn, enactedCategories, pendingPurges),
    ],
    ["escalation", (tx) => processCountryEscalation(tx, countryId, currentTurn, leader)],
  ]);

  return { enacted, failed };
}

/**
 * Per-turn regime-escalation tick. Reads the leader's post-drift
 * popularLegitimacy + partyConfidence from the leader-state collection
 * and feeds them to the escalation state machine.
 *
 * No-op when no leader is installed yet (escalation starts at stable
 * once the first leader takes office).
 */
async function processCountryEscalation(
  db: Db,
  countryId: CountryId,
  currentTurn: number,
  leader: LeaderReference | null
): Promise<void> {
  if (!leader) return;

  const leaderState = await getCountryLeaderStatesCollection(db).findOne({
    _id: leaderStateId(countryId, leader),
  });
  if (!leaderState) return;

  await processRegimeEscalationTurn({
    db,
    countryId,
    popularLegitimacy: leaderState.popularLegitimacy ?? INITIAL_POPULAR_LEGITIMACY,
    partyConfidence: leaderState.partyConfidence,
    rulingLeaderCharacterId: leader,
    currentTurn,
  });
}

async function processCountryConfidenceDrift(
  db: Db,
  countryId: CountryId,
  currentTurn: number,
  policyCategories: string[],
  pendingPurges: PurgeEvent[]
): Promise<void> {
  const purgeColl = rulingPartyPurgeEventsCollection<PurgeEvent>(db);

  const result = await processRulingPartyConfidenceTurn(
    db,
    countryId,
    currentTurn,
    policyCategories,
    pendingPurges
  );

  // Only mark purges processed if the drift actually applied. If no leader
  // is installed yet, leave them queued so the first PM's mandate inherits
  // the backlog.
  if (result && pendingPurges.length > 0) {
    const ids = pendingPurges.map((p) => p._id).filter((id): id is string => !!id);
    if (ids.length > 0) {
      await purgeColl.updateMany({ _id: { $in: ids } }, { $set: { processed: true } });
    }
  }
}

/**
 * Legacy alias for the pre-rename function name. Bound to CN so the
 * per-country registry entry stays single-country.
 *
 * @deprecated Use `processOnePartyBillLifecycleForCountry("CN", now)` instead.
 */
export const processCNBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("CN", now, context);

/** Compatibility export; the Russian shell selects its active constitution. */
export { processRUBillLifecycle } from "../countries/ru/billLifecycle";

/**
 * DD registry binding - the GDR Volkskammer one-party lifecycle (unicameral,
 * CN pattern; no upper-chamber crossover). Bound to DD so the per-country
 * registry entry stays single-country.
 */
export const processDDBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("DD", now, context);

/** Eastern-bloc unicameral one-party lifecycle bindings (DD/CN pattern). */
export const processPLBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("PL", now, context);
export const processCSBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("CS", now, context);
export const processHUBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("HU", now, context);
export const processROBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("RO", now, context);
export const processBGBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("BG", now, context);
export const processYUBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("YU", now, context);

/**
 * Union-republic Supreme Soviet bindings. Unicameral like the satellites: the
 * Presidium is a standing organ of the same chamber, not a second house, so
 * there is no D8/D9 crossover branch the way RU's own bicameral Supreme Soviet
 * has one.
 */
export const processUKRBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("UKR", now, context);
export const processBLRBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("BLR", now, context);
export const processBALBillLifecycle = (now: Date, context?: BillLifecycleRuntimeContext) =>
  processOnePartyBillLifecycleForCountry("BAL", now, context);

type CountryBillEffect = "popular" | "confidence" | "escalation";

export async function applyCountryBillEffect(
  db: Db,
  countryId: CountryId,
  turn: number,
  effect: CountryBillEffect,
  work: (tx: Db) => Promise<void>
): Promise<void> {
  return applyCountryBillEffects(db, countryId, turn, [[effect, work]]);
}

async function applyCountryBillEffects(
  db: Db,
  countryId: CountryId,
  turn: number,
  effects: readonly (readonly [CountryBillEffect, (tx: Db) => Promise<void>])[]
): Promise<void> {
  await withSessionDb(db, async (tx) => {
    const states = countryGameStatesCollection(tx);
    const state = await states.findOne(
      { _id: countryId },
      { projection: { billPoliticalEffectTurns: 1 } }
    );
    const settled: Record<string, number> = {};
    for (const [effect, work] of effects) {
      if ((state?.billPoliticalEffectTurns?.[effect] ?? -1) >= turn) continue;
      await work(tx);
      settled[`billPoliticalEffectTurns.${effect}`] = turn;
    }
    if (Object.keys(settled).length) {
      await states.updateOne({ _id: countryId }, { $set: settled }, { upsert: true });
    }
  });
}
