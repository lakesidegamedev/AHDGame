import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getCampaignCurrency } from "@/lib/campaigns/rules/currency";
export { applyDecayToAllStates, processPlayerCanvassing } from "@/lib/parties/playerTurnout";
import type { RevenueContext } from "@/lib/parties/revenueFromDemographics";
import { calculatePartyRevenueFromContext } from "@/lib/parties/revenueFromDemographics";
/**
 * Party turnout and registration budgets spend treasury each turn.
 * processPartyGOTV applies funded turnout campaigns and registration drives;
 * registration drives reach only regions with live party presence.
 */

import { resolveCampaignPriceLevel } from "@/lib/campaigns/rules/priceLevel";
import { campaignGdpPerCapitaIndex } from "@/lib/campaigns/rules/gdpBaseline";
import { loadCampaignCurrencyRates } from "@/lib/campaigns/campaignCurrency";
import {
  getStateDemographicTurnoutCollection,
  getPartyBudgetCollection,
} from "@/lib/db/collections";
import type {
  StateDemographicTurnout,
  PartyBudget,
  Character,
  State,
  PoliticalParty,
  StatePartyOrg,
  StateRegistrationPool,
  OrgRegLedger,
  NPP,
} from "@/lib/db/types";
import { POOL_SENTINEL_PARTY_ID } from "@/lib/db/types";

import {
  calculateAlignmentMultiplier,
  DOLLARS_PER_TURNOUT_POINT,
} from "@/lib/utils/demographicAlignment";

import { getDb } from "@/lib/mongodb";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import {
  applyBoost,
  calculateGOTVSpend,
  calculateRegistrationDriveSpend,
  calculateSuppressionSpend,
  calculateNationalGOTVBoost,
  calculateStateGOTVBoost,
} from "./demographicTurnoutCalculations";
import { resolvePartyTurnoutTargetLean } from "@/lib/demographics/partyTurnoutTargetResolver";
import {
  calculateRegistrationDriveBoost,
  planRegistrationDriveSourcing,
} from "@/lib/parties/registrationDrive";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { DEFAULT_LEGACY_COUNTRY_ID, type CountryId } from "@/lib/constants/countries";
import { REG_LAG_BELOW_ORG_PCT_BY_COUNTRY } from "./partyOrg/pacingConstants";
import { loadTxThresholds, emitTxBulk } from "@/lib/financialTxLog/emit";
import {
  emitTreasuryTransactionsBulk,
  type BulkTreasuryTransactionArgs,
} from "@/lib/treasury/emit";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";
import { isPartyTreasuryNegative, resetPartyBudgetSpending } from "@/lib/partyBudgetGuards";
import { logger } from "../observability/logger";
import {
  buildRegistrationPresence,
  registrationPresenceKey,
} from "@/lib/parties/rules/registrationPresence";
import { getPoliticalPartiesCollection } from "@/lib/db/collections/politicalParties";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { partyBudgetCollection } from "@/lib/db/repositories/partyBudget";
import { stateRegistrationPoolCollection } from "@/lib/db/repositories/stateRegistrationPool";
import { orgRegLedgerCollection } from "@/lib/db/repositories/orgRegLedger";

type StoredPartyBudget = PartyBudget & { countryId?: CountryId };

// Re-export for backwards compatibility
export { LAYER1_DEMOGRAPHICS } from "@/lib/utils/demographicAlignment";

interface PartyPosition {
  economic: number;
  social: number;
}

interface ProcessGOTVResult {
  turnout: StateDemographicTurnout[];
  budgets: PartyBudget[];
}

interface BudgetCountryResolution {
  countryId: CountryId;
  canBackfill: boolean;
}

/**
 * Process party GOTV spending and boost demographics within 2 points of the
 * party position.
 *
 * `gotvBudgetPercent` (0-25) is the share of hourly revenue spent on GOTV.
 * Optional params are for testing or to skip DB lookups; when `budgets` are
 * passed without party overrides, the relevant treasury defaults to 0.
 */
export async function processPartyGOTV(
  budgets?: PartyBudget[],
  turnoutData?: StateDemographicTurnout[],
  partyPosition?: PartyPosition,
  revenueOverride?: number,
  preloadedStateMap?: Map<string, State>,
  statePartyOrgOverrides?: StatePartyOrg[],
  politicalPartyOverrides?: PoliticalParty[],
  turn?: number,
  providedDb?: Db
): Promise<ProcessGOTVResult> {
  if (budgets)
    return settlePartyGOTV(
      budgets,
      turnoutData,
      partyPosition,
      revenueOverride,
      preloadedStateMap,
      statePartyOrgOverrides,
      politicalPartyOverrides,
      turn
    );
  const db = providedDb ?? (await getDb());
  const processingTurn =
    turn ??
    (await gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }))
      ?.currentTurn;
  if (processingTurn === undefined)
    throw new Error("Party turnout spending requires a processing turn");
  return withTurnValueSettlement(db, "party-turnout-spending", processingTurn, (db) =>
    settlePartyGOTV(
      undefined,
      turnoutData,
      partyPosition,
      revenueOverride,
      preloadedStateMap,
      statePartyOrgOverrides,
      politicalPartyOverrides,
      processingTurn,
      db
    )
  );
}

async function settlePartyGOTV(
  budgets?: PartyBudget[],
  turnoutData?: StateDemographicTurnout[],
  partyPosition?: PartyPosition,
  revenueOverride?: number,
  preloadedStateMap?: Map<string, State>,
  statePartyOrgOverrides?: StatePartyOrg[],
  politicalPartyOverrides?: PoliticalParty[],
  turn?: number,
  providedDb?: Db
): Promise<ProcessGOTVResult> {
  let budgetCollection;
  let turnoutCollection;

  // For testing, accept arrays; otherwise fetch from DB
  let partyBudgets: StoredPartyBudget[];
  let stateTurnout: StateDemographicTurnout[];
  const dirtyTurnoutIds = new Set<string>();

  if (budgets) {
    partyBudgets = budgets;
  } else {
    try {
      budgetCollection = await getPartyBudgetCollection(providedDb);
      // Fetch all rows so country-scoped replacements can suppress legacy rows
      // that still carry old spending values during the compatibility window.
      partyBudgets = (await budgetCollection.find({}).toArray()) as StoredPartyBudget[];
    } catch (error) {
      logger.error("Demographic Turnout Turn", "Error fetching party budgets", error);
      throw error;
    }
  }

  if (turnoutData) {
    // Deep copy for testing to avoid mutation (JSON method preserves types correctly)
    stateTurnout = JSON.parse(JSON.stringify(turnoutData)) as StateDemographicTurnout[];
  } else {
    try {
      turnoutCollection = await getStateDemographicTurnoutCollection(providedDb);
      stateTurnout = await turnoutCollection.find({}).toArray();
    } catch (error) {
      logger.error("Demographic Turnout Turn", "Error fetching turnout data", error);
      throw error;
    }
  }

  // Load treasury sources: statePartyOrg for state budgets, politicalParty for national.
  const db = budgets ? null : (providedDb ?? (await getDb()));
  const now = new Date();
  const thresholdsRead = db
    ? Promise.allSettled([loadTxThresholds(db)]).then(([result]) => result)
    : Promise.resolve(null);
  const txGotvEntries: Omit<FinancialTxLogEntry, "_id" | "expiresAt" | "flagged">[] = [];
  const statePartyOrgMap = new Map<string, StatePartyOrg>();
  const nationalPartyMap = new Map<string, PoliticalParty>();
  const statePartyTreasuryDeductions = new Map<string, number>();
  const nationalPartyTreasuryDeductions = new Map<string, number>();
  const nationalPartyGotvDeductions = new Map<string, number>();
  const nationalPartySuppressionDeductions = new Map<string, number>();
  const nationalPartyRegistrationDeductions = new Map<string, number>();
  // Registration-drive (suggestion #81) staged writes, committed after the loop.
  const registrationPoolMap = new Map<string, StateRegistrationPool>(); // `${countryId}:${stateId}`
  const statePartyRowsByCountryParty = new Map<string, StatePartyOrg[]>(); // `${countryId}:${partyId}`
  const statePartyRowsByCountryState = new Map<string, StatePartyOrg[]>(); // `${countryId}:${stateId}`
  const registrationRegDeltas = new Map<string, number>(); // statePartyOrg._id -> +reg pp
  const registrationPoolUnregDrawn = new Map<string, number>(); // pool._id -> pp drawn from unregistered
  const registrationPoolIndepDrawn = new Map<string, number>(); // pool._id -> pp drawn from independent
  const registrationLedgerRows: Omit<OrgRegLedger, "_id">[] = [];
  let registrationPresence = new Set<string>();
  const budgetsToReset: PartyBudget[] = [];
  const budgetCountryBackfills = new Map<string, CountryId>();

  // Test mode: caller can inject treasury sources directly.
  if (statePartyOrgOverrides) {
    for (const spo of statePartyOrgOverrides) {
      statePartyOrgMap.set(spo._id, spo);
    }
  }
  if (politicalPartyOverrides) {
    for (const p of politicalPartyOverrides) {
      nationalPartyMap.set(`${p.countryId ?? "US"}:${p.sequentialId}`, p);
    }
  }

  // Pre-fetch all data needed for revenue calculation (avoids N+1 queries per budget)
  let revenueCtx: RevenueContext | null = null;
  const uniqueCountryByPartyId = new Map<string, CountryId | null>();

  if (db) {
    // Use pre-loaded states if available, otherwise fetch from DB
    const statesPromise = preloadedStateMap
      ? Promise.resolve<
          Array<{
            _id: string;
            countryId?: string;
            population: number;
            gdp?: number;
            votingEligiblePopulation?: number;
          }>
        >(
          [...preloadedStateMap.values()].map((s) => ({
            _id: s._id,
            countryId: s.countryId,
            population: s.population,
            gdp: s.gdp,
            votingEligiblePopulation: s.votingEligiblePopulation,
          }))
        )
      : statesCollection(db)
          .find(
            {},
            {
              projection: {
                _id: 1,
                countryId: 1,
                population: 1,
                gdp: 1,
                votingEligiblePopulation: 1,
              },
            }
          )
          .toArray();

    const [
      statePartyOrgs,
      parties,
      allCharacters,
      allNPPs,
      allStates,
      gameConfig,
      preset,
      campaignRates,
    ] = await Promise.all([
      statePartyOrgCollection(db)
        .find(
          {},
          {
            projection: {
              _id: 1,
              countryId: 1,
              partyId: 1,
              stateId: 1,
              treasury: 1,
              stateTaxRate: 1,
              organization: 1,
              registration: 1,
            },
          }
        )
        .toArray(),
      politicalPartiesCollection(db)
        .find(
          {},
          {
            projection: {
              _id: 1,
              countryId: 1,
              sequentialId: 1,
              treasury: 1,
              nationalTaxRate: 1,
              name: 1,
              economicPosition: 1,
              socialPosition: 1,
            },
          }
        )
        .toArray(),
      charactersCollection(db)
        .find(
          {},
          {
            projection: {
              party: 1,
              homeState: 1,
              donorBaseLevel: 1,
              currentOffice: 1,
              countryId: 1,
              politicalInfluence: 1,
            },
          }
        )
        .toArray(),
      nppsCollection(db)
        .find(
          { retiredAt: null },
          {
            projection: {
              party: 1,
              homeState: 1,
              currentOffice: 1,
              countryId: 1,
              funds: 1,
              donorBaseLevel: 1,
            },
          }
        )
        .toArray(),
      statesPromise,
      gameConfigCollection(db).findOne({ _id: "default" }),
      getGameStatePresetOrDefault(db),
      loadCampaignCurrencyRates(db),
    ]);
    const nppEconomyEnabled = gameConfig?.nppEconomyEnabled !== false;
    for (const spo of statePartyOrgs) {
      statePartyOrgMap.set(spo._id, spo);
    }
    // Use composite keys to avoid cross-country sequential ID collisions
    for (const p of parties) {
      nationalPartyMap.set(`${p.countryId ?? "US"}:${p.sequentialId}`, p);
      const partyId = String(p.sequentialId);
      const existingCountry = uniqueCountryByPartyId.get(partyId);
      if (existingCountry === undefined) {
        uniqueCountryByPartyId.set(partyId, p.countryId ?? DEFAULT_LEGACY_COUNTRY_ID);
      } else if (existingCountry !== (p.countryId ?? DEFAULT_LEGACY_COUNTRY_ID)) {
        uniqueCountryByPartyId.set(partyId, null);
      }
    }

    // Build grouped lookups for revenue calculation
    const charactersByParty = new Map<string, Character[]>();
    const charactersByPartyState = new Map<string, Character[]>();
    for (const c of allCharacters) {
      const countryKey = `${c.countryId ?? DEFAULT_LEGACY_COUNTRY_ID}:${c.party}`;
      const pList = charactersByParty.get(countryKey) ?? [];
      pList.push(c);
      charactersByParty.set(countryKey, pList);
      const psKey = `${c.countryId ?? DEFAULT_LEGACY_COUNTRY_ID}:${c.party}_${c.homeState}`;
      const psList = charactersByPartyState.get(psKey) ?? [];
      psList.push(c);
      charactersByPartyState.set(psKey, psList);
    }
    const nppsByParty = new Map<string, NPP[]>();
    const nppsByPartyState = new Map<string, NPP[]>();
    for (const n of allNPPs) {
      const countryKey = `${n.countryId ?? DEFAULT_LEGACY_COUNTRY_ID}:${n.party}`;
      const pList = nppsByParty.get(countryKey) ?? [];
      pList.push(n);
      nppsByParty.set(countryKey, pList);
      const psKey = `${n.countryId ?? DEFAULT_LEGACY_COUNTRY_ID}:${n.party}_${n.homeState}`;
      const psList = nppsByPartyState.get(psKey) ?? [];
      psList.push(n);
      nppsByPartyState.set(psKey, psList);
    }

    revenueCtx = {
      preset,
      priceLevel: resolveCampaignPriceLevel(gameConfig?.campaignEraPriceLevelEnabled, preset),
      campaignRates,
      partyMap: nationalPartyMap,
      statePartyOrgMap,
      // Both deposit phases scale generation with total state population, so
      // the revenue estimate uses the same base.
      statePopMap: new Map(allStates.map((s) => [s._id, s.population])),
      stateGdpMap: new Map(allStates.map((s) => [s._id, s.gdp])),
      nationalGdpIndex: campaignGdpPerCapitaIndex(allStates, {
        live: gameConfig?.campaignLiveGdpBasisEnabled === true,
        preset,
      }),
      nppEconomyEnabled,
      charactersByParty,
      charactersByPartyState,
      nppsByParty,
      nppsByPartyState,
    };

    const dedupedBudgets = new Map<string, StoredPartyBudget>();
    for (const budget of partyBudgets) {
      const budgetCountry = resolveBudgetCountry(budget, statePartyOrgMap, uniqueCountryByPartyId);
      const key =
        budget.scope === "state"
          ? `${budgetCountry.countryId}:${budget.partyId}:${budget.scope}:${budget.stateId}`
          : `${budgetCountry.countryId}:${budget.partyId}:${budget.scope}`;
      const existingBudget = dedupedBudgets.get(key);
      if (!existingBudget || (!existingBudget.countryId && !!budget.countryId)) {
        dedupedBudgets.set(key, budget);
      }
    }
    partyBudgets = [...dedupedBudgets.values()];

    // Registration-drive (suggestion #81): only pay for the extra pool read +
    // party→states index when at least one budget actually funds a drive. The
    // feature is opt-in (default 0%), so unused worlds keep the prior query set.
    const anyRegistrationBudget = partyBudgets.some((b) => (b.registrationBudgetPercent ?? 0) > 0);
    if (anyRegistrationBudget) {
      // Reuse the already loaded rosters. One projected officeholder read per
      // phase, not one presence query per party/region. Cached flags can be stale.
      const officials = await electedOfficialsCollection(db)
        .find({}, { projection: { countryId: 1, party: 1, state: 1 } })
        .toArray();
      registrationPresence = buildRegistrationPresence(
        statePartyOrgs,
        allCharacters,
        allNPPs,
        officials
      );
      const pools = await stateRegistrationPoolCollection(db).find({}).toArray();
      for (const pool of pools) {
        registrationPoolMap.set(`${pool.countryId}:${pool.stateId}`, pool);
      }
      for (const spo of statePartyOrgs) {
        const key = `${spo.countryId}:${spo.partyId}`;
        const list = statePartyRowsByCountryParty.get(key);
        if (list) list.push(spo);
        else statePartyRowsByCountryParty.set(key, [spo]);
        // Per-state index: surplus sourcing needs every party's standing in
        // the state, not just the buying party's.
        const stateKey = `${spo.countryId}:${spo.stateId}`;
        const stateList = statePartyRowsByCountryState.get(stateKey);
        if (stateList) stateList.push(spo);
        else statePartyRowsByCountryState.set(stateKey, [spo]);
      }
    }
  }

  const turnoutByCountry = new Map<CountryId, StateDemographicTurnout[]>();
  const turnoutById = new Map<string, StateDemographicTurnout>();
  for (const state of stateTurnout) {
    const countryId = state.countryId ?? DEFAULT_LEGACY_COUNTRY_ID;
    const countryStates = turnoutByCountry.get(countryId);
    if (countryStates) countryStates.push(state);
    else turnoutByCountry.set(countryId, [state]);
    if (!turnoutById.has(state._id)) turnoutById.set(state._id, state);
  }

  for (const budget of partyBudgets) {
    const budgetCountry = resolveBudgetCountry(budget, statePartyOrgMap, uniqueCountryByPartyId);
    const budgetCountryId = budgetCountry.countryId;
    if (
      (budget.gotvBudgetPercent ?? 0) <= 0 &&
      (budget.gotvBudgetPerTurn ?? 0) <= 0 &&
      (budget.suppressionBudgetPercent ?? 0) <= 0 &&
      (budget.registrationBudgetPercent ?? 0) <= 0
    ) {
      continue;
    }

    const revenue =
      revenueOverride ??
      (revenueCtx
        ? calculatePartyRevenueFromContext(
            budget.partyId,
            budget.scope,
            revenueCtx,
            budgetCountryId,
            budget.scope === "state" ? budget.stateId : undefined
          )
        : 0);

    // Get party position (use param for testing, otherwise use pre-fetched data)
    // PartyBudget has countryId post-migration
    const partyKey = `${budgetCountryId}:${budget.partyId}`;
    const position =
      partyPosition ??
      (revenueCtx
        ? getPartyPositionFromMap(partyKey, revenueCtx.partyMap)
        : await getPartyPosition(budget.partyId, budgetCountryId));

    if (!budget.countryId && budgetCountry.canBackfill) {
      budgetCountryBackfills.set(budget._id.toString(), budgetCountryId);
    }

    // Source of truth: statePartyOrg.treasury (state) or politicalParty.treasury (national).
    // National deductions must be keyed by `${countryId}:${partyId}` — bare partyId
    // collides across countries (e.g. US DEM seqId=1 and UK LAB seqId=1).
    let availableTreasury = 0;
    let treasuryKey = "";
    if (budget.scope === "state") {
      treasuryKey = `${budget.stateId}_${budget.partyId}`;
      const stateParty = statePartyOrgMap.get(treasuryKey);
      availableTreasury =
        (stateParty?.treasury ?? 0) - (statePartyTreasuryDeductions.get(treasuryKey) ?? 0);
    } else {
      treasuryKey = partyKey;
      const nationalParty = nationalPartyMap.get(partyKey);
      availableTreasury =
        (nationalParty?.treasury ?? 0) - (nationalPartyTreasuryDeductions.get(treasuryKey) ?? 0);
    }

    if (isPartyTreasuryNegative(availableTreasury)) {
      budget.gotvBudgetPerTurn = 0;
      budget.gotvBudgetPercent = 0;
      budget.suppressionBudgetPercent = 0;
      budget.orgBuildingPercent = 0;
      budget.registrationBudgetPercent = 0;
      budgetsToReset.push(budget);
      continue;
    }

    let totalSpend = 0;

    // ── GOTV (positive turnout boost) ──────────────────────────────────
    const gotvSpend = calculateGOTVSpend(
      revenue,
      budget.gotvBudgetPercent ?? 0,
      budget.gotvBudgetPerTurn
    );

    if (gotvSpend > 0 && availableTreasury >= gotvSpend) {
      const targetCategory = budget.gotvTargetCategory;
      const targetGroup = budget.gotvTargetGroup;

      if (targetCategory && targetGroup) {
        // Party targets are census buckets, the same catalog as the region
        // Demographics tab. A stale target resolves to null and is not charged.
        const lean = resolvePartyTurnoutTargetLean(
          budgetCountryId,
          targetCategory,
          targetGroup,
          revenueCtx?.preset
        );
        const alignMult = lean
          ? calculateAlignmentMultiplier(
              position.economic,
              position.social,
              lean.economicLean,
              lean.socialLean
            )
          : null;
        let applied = false;

        if (alignMult !== null && budget.scope === "national") {
          // National: divide spend across this country's regions only. The
          // collection holds every country's docs, so the unfiltered length
          // diluted non-US parties (UK: 12 regions split ~127 ways) and
          // leaked boosts into foreign countries (ticket #1265).
          const inScopeTurnout = turnoutByCountry.get(budgetCountryId) ?? [];
          const boost = calculateNationalGOTVBoost(
            gotvSpend,
            inScopeTurnout.length,
            DOLLARS_PER_TURNOUT_POINT,
            alignMult
          );
          for (const state of inScopeTurnout) {
            if (
              applyBoost(state, { category: targetCategory, group: targetGroup }, boost, boost, {
                initializeMissingCategory: true,
              })
            ) {
              state.lastUpdated = now;
              dirtyTurnoutIds.add(state._id);
              applied = true;
            }
          }
        } else if (alignMult !== null && budget.scope === "state") {
          // State: full spend in one state
          const state = turnoutById.get(budget.stateId);
          if (state) {
            const boost = calculateStateGOTVBoost(gotvSpend, DOLLARS_PER_TURNOUT_POINT, alignMult);
            applied = applyBoost(
              state,
              { category: targetCategory, group: targetGroup },
              boost,
              boost,
              { initializeMissingCategory: true }
            );
            if (applied) {
              state.lastUpdated = now;
              dirtyTurnoutIds.add(state._id);
            }
          }
        }
        // Invalid stale targets and scopes with no turnout document cannot
        // produce an effect, so they must not consume treasury.
        if (applied) {
          totalSpend += gotvSpend;
          availableTreasury -= gotvSpend;
          if (budget.scope === "national") {
            nationalPartyGotvDeductions.set(
              treasuryKey,
              (nationalPartyGotvDeductions.get(treasuryKey) ?? 0) + gotvSpend
            );
          }
        }
      }
      // If no target group selected, GOTV does nothing (group selection required)
    }

    // ── Voter Suppression (negative turnout modifier) ──────────────────
    const suppressionPercent = budget.suppressionBudgetPercent ?? 0;

    if (suppressionPercent > 0) {
      const suppressionSpend = calculateSuppressionSpend(revenue, suppressionPercent);
      const supCategory = budget.suppressionTargetCategory;
      const supGroup = budget.suppressionTargetGroup;

      if (
        suppressionSpend > 0 &&
        availableTreasury >= suppressionSpend &&
        supCategory &&
        supGroup
      ) {
        // Suppression targets a specific demographic with a negative boost
        // Alignment multiplier is inverted: further groups are EASIER to suppress
        const supLean = resolvePartyTurnoutTargetLean(
          budgetCountryId,
          supCategory,
          supGroup,
          revenueCtx?.preset
        );
        const alignMult = supLean
          ? calculateAlignmentMultiplier(
              position.economic,
              position.social,
              supLean.economicLean,
              supLean.socialLean
            )
          : null;
        let applied = false;

        if (alignMult !== null && budget.scope === "national") {
          const inScopeTurnout = turnoutByCountry.get(budgetCountryId) ?? [];
          const negBoost = calculateNationalGOTVBoost(
            suppressionSpend,
            inScopeTurnout.length,
            DOLLARS_PER_TURNOUT_POINT,
            alignMult
          );
          for (const state of inScopeTurnout) {
            if (
              applyBoost(state, { category: supCategory, group: supGroup }, -negBoost, -negBoost, {
                initializeMissingCategory: true,
              })
            ) {
              state.lastUpdated = now;
              dirtyTurnoutIds.add(state._id);
              applied = true;
            }
          }
        } else if (alignMult !== null && budget.scope === "state") {
          const state = turnoutById.get(budget.stateId);
          if (state) {
            const negBoost = calculateStateGOTVBoost(
              suppressionSpend,
              DOLLARS_PER_TURNOUT_POINT,
              alignMult
            );
            applied = applyBoost(
              state,
              { category: supCategory, group: supGroup },
              -negBoost,
              -negBoost,
              { initializeMissingCategory: true }
            );
            if (applied) {
              state.lastUpdated = now;
              dirtyTurnoutIds.add(state._id);
            }
          }
        }
        if (applied) {
          totalSpend += suppressionSpend;
          availableTreasury -= suppressionSpend;
          if (budget.scope === "national") {
            nationalPartySuppressionDeductions.set(
              treasuryKey,
              (nationalPartySuppressionDeductions.get(treasuryKey) ?? 0) + suppressionSpend
            );
          }
        }
      }
    }

    // ── Voter Registration Drive (suggestion #81) ─────────────────────
    // Converts a % of revenue into a small, bounded per-state registration
    // boost drawn from the state's non-party pool (unregistered → independent),
    // spending from treasury exactly like GOTV. Guarded on `db` because it needs
    // the pool rows; test-mode callers that inject budgets without a db skip it.
    const registrationPercent = budget.registrationBudgetPercent ?? 0;
    if (registrationPercent > 0 && db) {
      const registrationSpend = calculateRegistrationDriveSpend(revenue, registrationPercent);
      if (registrationSpend > 0 && availableTreasury >= registrationSpend) {
        // Resolve the target state-party rows (+ their pools) for this scope.
        const targets: { spo: StatePartyOrg; pool: StateRegistrationPool }[] = [];
        if (budget.scope === "national") {
          const rows =
            statePartyRowsByCountryParty.get(`${budgetCountryId}:${budget.partyId}`) ?? [];
          for (const spo of rows) {
            if (
              !registrationPresence.has(
                registrationPresenceKey(spo.countryId, spo.partyId, spo.stateId)
              )
            )
              continue;
            const pool = registrationPoolMap.get(`${spo.countryId}:${spo.stateId}`);
            if (pool) targets.push({ spo, pool });
          }
        } else {
          const spo = statePartyOrgMap.get(`${budget.stateId}_${budget.partyId}`);
          const pool = spo ? registrationPoolMap.get(`${spo.countryId}:${spo.stateId}`) : undefined;
          if (
            spo &&
            pool &&
            spo.countryId === budgetCountryId &&
            registrationPresence.has(
              registrationPresenceKey(spo.countryId, spo.partyId, spo.stateId)
            )
          )
            targets.push({ spo, pool });
        }

        if (targets.length > 0) {
          const perStateSpend =
            budget.scope === "national" ? registrationSpend / targets.length : registrationSpend;
          const desiredBoost = calculateRegistrationDriveBoost(
            perStateSpend,
            DOLLARS_PER_TURNOUT_POINT
          );
          let anyApplied = false;
          for (const { spo, pool } of targets) {
            const unregDrawn = registrationPoolUnregDrawn.get(pool._id) ?? 0;
            const indepDrawn = registrationPoolIndepDrawn.get(pool._id) ?? 0;
            // Pool first, then the shortfall from parties above their own Org
            // target. Reads each row's staged delta so several drives in the
            // same turn cannot double-spend one donor's surplus.
            //
            // Org here is one phase stale: `partyOrgTurn` applies org decay
            // between this phase and `regDriftDecay`. That decay only lowers
            // Org, which lowers each donor's target and therefore RAISES its
            // true surplus — so the staleness can only make this under-draw,
            // never push a donor below its target.
            const stateViews = (
              statePartyRowsByCountryState.get(`${spo.countryId}:${spo.stateId}`) ?? [spo]
            ).map((row) => ({
              rowId: row._id,
              partyId: row.partyId,
              orgPct: row.organization ?? 0,
              regPct: (row.registration ?? 0) + (registrationRegDeltas.get(row._id) ?? 0),
            }));
            const sourcing = planRegistrationDriveSourcing(
              desiredBoost,
              pool.unregistered - unregDrawn,
              pool.independent - indepDrawn,
              stateViews,
              spo.partyId,
              REG_LAG_BELOW_ORG_PCT_BY_COUNTRY[spo.countryId as CountryId] ?? 0
            );
            const draw = sourcing.pool;
            if (sourcing.applied <= 0) continue;
            anyApplied = true;

            const cumulativeReg = (registrationRegDeltas.get(spo._id) ?? 0) + sourcing.applied;
            registrationRegDeltas.set(spo._id, cumulativeReg);
            registrationPoolUnregDrawn.set(pool._id, unregDrawn + draw.fromUnregistered);
            registrationPoolIndepDrawn.set(pool._id, indepDrawn + draw.fromIndependent);

            // Donors give up surplus; stage their negative deltas and ledger
            // rows so the state's registration total is conserved.
            for (const donor of sourcing.surplus) {
              const donorCumulative = (registrationRegDeltas.get(donor.rowId) ?? 0) + donor.delta;
              registrationRegDeltas.set(donor.rowId, donorCumulative);
              const donorRow = statePartyOrgMap.get(donor.rowId);
              registrationLedgerRows.push({
                turn: turn ?? 0,
                countryId: budgetCountryId,
                stateId: spo.stateId,
                partyId: donor.partyId,
                metric: "reg",
                delta: donor.delta,
                value: (donorRow?.registration ?? 0) + donorCumulative,
                source: "passive",
                actorId: null,
                createdAt: now,
                note: "passive:registrationDrive",
              });
            }

            // Ledger: reg gain + matching pool draws (keeps the 100% invariant).
            registrationLedgerRows.push({
              turn: turn ?? 0,
              countryId: budgetCountryId,
              stateId: spo.stateId,
              partyId: budget.partyId,
              metric: "reg",
              delta: sourcing.applied,
              value: (spo.registration ?? 0) + cumulativeReg,
              source: "passive",
              actorId: null,
              createdAt: now,
              note: "passive:registrationDrive",
            });
            if (draw.fromUnregistered > 0) {
              registrationLedgerRows.push({
                turn: turn ?? 0,
                countryId: budgetCountryId,
                stateId: spo.stateId,
                partyId: POOL_SENTINEL_PARTY_ID,
                metric: "unregistered",
                delta: -draw.fromUnregistered,
                value: pool.unregistered - (unregDrawn + draw.fromUnregistered),
                source: "passive",
                actorId: null,
                createdAt: now,
                note: "passive:registrationDrive",
              });
            }
            if (draw.fromIndependent > 0) {
              registrationLedgerRows.push({
                turn: turn ?? 0,
                countryId: budgetCountryId,
                stateId: spo.stateId,
                partyId: POOL_SENTINEL_PARTY_ID,
                metric: "independent",
                delta: -draw.fromIndependent,
                value: pool.independent - (indepDrawn + draw.fromIndependent),
                source: "passive",
                actorId: null,
                createdAt: now,
                note: "passive:registrationDrive",
              });
            }
          }

          if (anyApplied) {
            totalSpend += registrationSpend;
            availableTreasury -= registrationSpend;
            if (budget.scope === "national") {
              nationalPartyRegistrationDeductions.set(
                treasuryKey,
                (nationalPartyRegistrationDeductions.get(treasuryKey) ?? 0) + registrationSpend
              );
            }
          }
        }
      }
    }

    // ── Organization Building — REMOVED ─────────────────────────────────
    // The legacy passive treasury-driven Org Building stream was retired
    // when the PS-driven `/build-org` route shipped. State chairs now
    // grow Org by spending Political Strength, not by setting a budget %.
    // The `orgBuildingPercent` field on `partyBudget` is no longer read
    // by the turn pipeline; existing rows are inert. (Field kept on the
    // type for backwards-compat with stored rows; eligible for removal
    // in a future schema cleanup.)

    // Track treasury deductions to apply at the end
    if (totalSpend > 0) {
      const partyName = nationalPartyMap.get(partyKey)?.name ?? `Party ${budget.partyId}`;
      txGotvEntries.push({
        type: "party_gotv_spend",
        turn: turn ?? 0,
        createdAt: now,
        subjectType: "party",
        subjectName: partyName,
        amount: -totalSpend,
        currencyCode: getCampaignCurrency(budgetCountryId, revenueCtx?.preset),
        meta: {
          scope: budget.scope,
          stateId: "stateId" in budget ? budget.stateId : null,
          countryId: budgetCountryId,
        },
      });
      if (budget.scope === "state") {
        statePartyTreasuryDeductions.set(
          treasuryKey,
          (statePartyTreasuryDeductions.get(treasuryKey) ?? 0) + totalSpend
        );
      } else {
        nationalPartyTreasuryDeductions.set(
          treasuryKey,
          (nationalPartyTreasuryDeductions.get(treasuryKey) ?? 0) + totalSpend
        );
      }
    }
  }

  // Apply treasury deductions to the correct collections. The matching
  // treasury transaction rows are collected in emission order and written with
  // one insertMany below instead of one insert per party.
  const treasuryEntries: BulkTreasuryTransactionArgs[] = [];
  if (db && (statePartyTreasuryDeductions.size > 0 || registrationRegDeltas.size > 0)) {
    const ops: AnyBulkWriteOperation<StatePartyOrg>[] = [
      ...statePartyTreasuryDeductions.entries(),
    ].map(([key, amount]) => {
      const registration = registrationRegDeltas.get(key);
      return {
        updateOne: {
          filter: { _id: key },
          update: {
            $inc: {
              treasury: -amount,
              ...(registration !== undefined ? { registration } : {}),
            },
            $set: { updatedAt: registration !== undefined ? now : new Date() },
          },
        },
      };
    });
    for (const [key, delta] of registrationRegDeltas) {
      if (statePartyTreasuryDeductions.has(key)) continue;
      ops.push({
        updateOne: {
          filter: { _id: key },
          update: { $inc: { registration: delta }, $set: { updatedAt: now } },
        },
      });
    }
    await statePartyOrgCollection(db).bulkWrite(ops);

    for (const [key, amount] of statePartyTreasuryDeductions.entries()) {
      const sp = statePartyOrgMap.get(key);
      if (!sp) continue;
      treasuryEntries.push({
        countryId: sp.countryId ?? "US",
        partyId: sp.partyId,
        holderType: "state_party",
        holderId: key,
        category: "gotv",
        direction: "debit",
        amount,
        memo: "GOTV operations",
        turn: turn ?? 0,
        now,
      });
    }
  }
  if (db && nationalPartyTreasuryDeductions.size > 0) {
    // Keys are `${countryId}:${sequentialId}` — split to address the right party.
    const ops = [...nationalPartyTreasuryDeductions.entries()].map(([key, amount]) => {
      const [countryId, seqStr] = key.split(":");
      return {
        updateOne: {
          filter: { countryId: countryId as CountryId, sequentialId: Number(seqStr) },
          update: { $inc: { treasury: -amount }, $set: { updatedAt: new Date() } },
        },
      };
    });
    await politicalPartiesCollection(db).bulkWrite(ops);

    for (const [key, amount] of nationalPartyGotvDeductions.entries()) {
      const [cidRaw, seqStr] = key.split(":");
      treasuryEntries.push({
        countryId: cidRaw as CountryId,
        partyId: seqStr,
        holderType: "party",
        holderId: seqStr,
        category: "gotv",
        direction: "debit",
        amount,
        memo: "GOTV operations",
        turn: turn ?? 0,
        now,
      });
    }

    for (const [key, amount] of nationalPartySuppressionDeductions.entries()) {
      const [cidRaw, seqStr] = key.split(":");
      treasuryEntries.push({
        countryId: cidRaw as CountryId,
        partyId: seqStr,
        holderType: "party",
        holderId: seqStr,
        category: "suppression",
        direction: "debit",
        amount,
        memo: "Suppression operations",
        turn: turn ?? 0,
        now,
      });
    }

    for (const [key, amount] of nationalPartyRegistrationDeductions.entries()) {
      const [cidRaw, seqStr] = key.split(":");
      treasuryEntries.push({
        countryId: cidRaw as CountryId,
        partyId: seqStr,
        holderType: "party",
        holderId: seqStr,
        category: "operations",
        direction: "debit",
        amount,
        memo: "Voter registration drive",
        turn: turn ?? 0,
        now,
      });
    }
  }

  if (db && treasuryEntries.length > 0) {
    await emitTreasuryTransactionsBulk(db, treasuryEntries);
  }

  if (db && budgetCountryBackfills.size > 0) {
    await partyBudgetCollection<StoredPartyBudget>(db).bulkWrite(
      [...budgetCountryBackfills.entries()].map(([budgetId, countryId]) => ({
        updateOne: {
          filter: { _id: new ObjectId(budgetId), countryId: { $exists: false } },
          update: { $set: { countryId, updatedAt: now } },
        },
      }))
    );
  }

  if (db && budgetsToReset.length > 0) {
    const uniqueBudgetRefs = new Map<string, PartyBudget>();
    for (const budget of budgetsToReset) {
      const budgetCountryId = resolveBudgetCountry(
        budget,
        statePartyOrgMap,
        uniqueCountryByPartyId
      ).countryId;
      const key =
        budget.scope === "state"
          ? `${budgetCountryId}:${budget.partyId}:${budget.scope}:${budget.stateId}`
          : `${budgetCountryId}:${budget.partyId}:${budget.scope}`;
      uniqueBudgetRefs.set(key, {
        ...budget,
        countryId: budgetCountryId,
      } as PartyBudget);
    }

    const resetBudgets = [...uniqueBudgetRefs.values()];
    const stateResetOps = resetBudgets
      .filter((budget) => budget.scope === "state")
      .map((budget) => ({
        updateMany: {
          filter: {
            partyId: budget.partyId,
            scope: "state" as const,
            stateId: budget.stateId,
            $or: [{ countryId: budget.countryId }, { countryId: { $exists: false } }],
          },
          update: {
            $set: {
              countryId: budget.countryId,
              gotvBudgetPerTurn: 0,
              gotvBudgetPercent: 0,
              suppressionBudgetPercent: 0,
              orgBuildingPercent: 0,
              registrationBudgetPercent: 0,
              updatedAt: now,
            },
          },
        },
      }));
    await Promise.all([
      stateResetOps.length > 0
        ? partyBudgetCollection(db).bulkWrite(stateResetOps, { ordered: false })
        : Promise.resolve(),
      ...resetBudgets
        .filter((budget) => budget.scope !== "state")
        .map((budget) =>
          resetPartyBudgetSpending(
            db,
            {
              countryId: budget.countryId,
              partyId: budget.partyId,
              scope: "national",
            },
            now
          )
        ),
    ]);
  }

  const thresholdsResult = await thresholdsRead;
  if (thresholdsResult?.status === "rejected") throw thresholdsResult.reason;
  if (db && thresholdsResult?.status === "fulfilled" && txGotvEntries.length > 0) {
    await emitTxBulk(db, txGotvEntries, thresholdsResult.value);
  }

  // Pool draws and audit rows complete the registration transfer.
  const tailWrites: Promise<unknown>[] = [];
  if (db && (registrationPoolUnregDrawn.size > 0 || registrationPoolIndepDrawn.size > 0)) {
    const poolIds = new Set<string>([
      ...registrationPoolUnregDrawn.keys(),
      ...registrationPoolIndepDrawn.keys(),
    ]);
    tailWrites.push(
      stateRegistrationPoolCollection(db).bulkWrite(
        [...poolIds].map((poolId) => ({
          updateOne: {
            filter: { _id: poolId },
            update: {
              $inc: {
                unregistered: -(registrationPoolUnregDrawn.get(poolId) ?? 0),
                independent: -(registrationPoolIndepDrawn.get(poolId) ?? 0),
              },
              $set: { lastUpdatedTurn: turn ?? 0, updatedAt: now },
            },
          },
        }))
      )
    );
  }
  if (db && registrationLedgerRows.length > 0) {
    tailWrites.push(
      orgRegLedgerCollection(db).insertMany(
        registrationLedgerRows.map((r) => ({ ...r }) as OrgRegLedger)
      )
    );
  }

  // (Legacy passive Org Building application block removed — Org growth
  // is now driven by the PS-spend `/build-org` route, applied per-click
  // at request time. Decay when not investing remains in `partyOrgTurn`.)

  // Save turnout changes
  if (!turnoutData && turnoutCollection && dirtyTurnoutIds.size > 0) {
    tailWrites.push(
      (async () => {
        try {
          const ops = stateTurnout
            .filter((state) => dirtyTurnoutIds.has(state._id))
            .map((state) => ({
              updateOne: {
                filter: { _id: state._id },
                update: {
                  $set: {
                    modifiers: state.modifiers,
                    ...(state.campaignModifiers
                      ? { campaignModifiers: state.campaignModifiers }
                      : {}),
                    ...(state.campaignContactModifiers
                      ? { campaignContactModifiers: state.campaignContactModifiers }
                      : {}),
                    lastUpdated: state.lastUpdated,
                  },
                },
              },
            }));
          await turnoutCollection.bulkWrite(ops);
        } catch (error) {
          logger.error("Demographic Turnout Turn", "Error updating turnout data", error);
          throw error;
        }
      })()
    );
  }

  await Promise.all(tailWrites);

  return { turnout: stateTurnout, budgets: partyBudgets as PartyBudget[] };
}

function resolveBudgetCountry(
  budget: StoredPartyBudget,
  statePartyOrgMap: Map<string, StatePartyOrg>,
  uniqueCountryByPartyId: Map<string, CountryId | null>
): BudgetCountryResolution {
  if (budget.countryId) {
    return { countryId: budget.countryId, canBackfill: false };
  }

  if (budget.scope === "state") {
    const statePartyCountryId = statePartyOrgMap.get(
      `${budget.stateId}_${budget.partyId}`
    )?.countryId;
    if (statePartyCountryId) {
      return { countryId: statePartyCountryId, canBackfill: true };
    }
  }

  const uniqueCountryId = uniqueCountryByPartyId.get(budget.partyId);
  if (uniqueCountryId) {
    return { countryId: uniqueCountryId, canBackfill: true };
  }

  return { countryId: DEFAULT_LEGACY_COUNTRY_ID, canBackfill: false };
}

/**
 * Get party position from database.
 * Reads economicPosition / socialPosition from the politicalParties collection.
 * StatePartyOrg does not store its own positions, so national party positions always apply.
 */
async function getPartyPosition(
  partyId: string,
  countryId: CountryId = DEFAULT_LEGACY_COUNTRY_ID
): Promise<PartyPosition> {
  const db = await getDb();
  // Parties are uniquely identified by (countryId, sequentialId).
  const party = await (
    await getPoliticalPartiesCollection(db)
  ).findOne({ sequentialId: Number(partyId), countryId });
  if (!party) return { economic: 0, social: 0 };
  return { economic: party.economicPosition, social: party.socialPosition };
}

/** Get party position from pre-fetched party map (no DB query) */
function getPartyPositionFromMap(
  partyId: string,
  partyMap: Map<string, PoliticalParty>
): PartyPosition {
  const party = partyMap.get(partyId);
  if (!party) return { economic: 0, social: 0 };
  return { economic: party.economicPosition, social: party.socialPosition };
}
