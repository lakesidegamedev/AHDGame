/**
 * NPP Autonomous Bill Sponsorship (SP2)
 *
 * Runs before nppBehavior so NPPs can vote in the same turn on bills they just introduced.
 *
 * For each country where isNppAutonomyActive is true, the governing party runs a
 * sponsorship pass (party-scoped throttle → deterministic majority-party sponsor →
 * agenda/fiscal-biased selection → propose). Under a formed NPP government at v1,
 * the largest opposition party runs a second, independently-throttled pass that
 * advances its own counter-agenda (V1.7 rival bills).
 */
import { logger } from "@/lib/observability/logger";
import { readIntegrationLadder } from "@/lib/internationalOrganizations/europeanIntegration/ladderService";
import type { IntegrationLadder } from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import { selectPartyTreatyAction } from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import { loadEuropeanTreatyContext } from "@/lib/internationalOrganizations/europeanIntegration/service";
import { selectNationalEuropeanDecision } from "@/lib/internationalOrganizations/europeanIntegration/rules/nationalDecisions";
import { euroConsentedCountries } from "@/lib/currency/euro/rules";
import { proposeNppEuropeanBill } from "@/lib/nppAutonomy/proposeNppEuropeanBill";
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { ElectedOfficial, LegislationType, StatePolicy } from "@/lib/db/types";
import {
  canonicalizeLegislationTypeId,
  getEquivalentLegislationTypeIds,
} from "@/lib/legislationTypeAliases";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { GameState } from "@/lib/db/types/gameState";
import type { NPPContext } from "./context";
import {
  getNppAutonomyLevel,
  isNppAutonomyActive,
  nppAutonomyAtLeast,
  nppAutonomyLevelAtLeast,
} from "@/lib/nppAutonomy/featureFlag";
import { nppSponsorLimitsForCountry } from "@/lib/nppAutonomy/playerImpactBudget";
import { isCountryEnabledForPlayers } from "@/lib/countryAccess";
import { careerArchetypeModifiers } from "@/lib/nppAutonomy/v3/careerArchetype";
import { identifyOppositionParty } from "@/lib/nppAutonomy/oppositionBehavior";
import { computeGoverningAgenda } from "@/lib/nppAutonomy/governingAgenda";
import { committedGoalDomains } from "@/lib/nppAutonomy/v5/rules/governingGoals";
import { loadNppBehaviorPolicy } from "@/lib/singleplayerDifficulty/loadBehaviorPolicy";
import type { NppBehaviorPolicy } from "@/lib/singleplayerDifficulty/rules/behavior";
// The cap/cooldown pair now comes from nppSponsorLimitsForCountry, which selects
// between the non-player constants and the tighter player-country ones.
import {
  NPP_BILL_VOTING_DURATION_HOURS,
  NPP_SPONSOR_TYPE_REPEAT_COOLDOWN_TURNS,
} from "@/lib/nppAutonomy/constants";
import {
  selectNppBill,
  buildConditionsSignal,
  activeProposalKey,
  type ConditionsSignal,
} from "@/lib/nppAutonomy/selectNppBill";
import { loadPoliticalConditionsDomains } from "@/lib/politicalLegislation/conditionsSignal";
import { isPoliticalApprovalCountry } from "@/lib/politicalLegislation/politicalApprovalProvider";
import { isUnseededEraLaw } from "@/lib/politicalLegislation/catalog";
import type { PoliticalMetricsCountryId } from "@/lib/politicalMetrics/types";
import { proposeNppNationalBill } from "@/lib/nppAutonomy/proposeNppNationalBill";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { isLegislationFrozen } from "@/lib/government/legislationFreeze";
import { tallySeatsByParty } from "@/lib/turn/parliamentaryGovernment";
import type { GoverningAgendaItem } from "@/lib/nppAutonomy/governingAgenda";
import type { PersistedFiscalStance } from "@/lib/nppAutonomy/fiscalStance";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { MARKETIZATION_SCHEDULE } from "@/lib/constants/marketizationSchedule";
import { isPlannedEconomy } from "@/lib/economy/rules/commandEconomy";
import { loadLiveMarketizationLevels } from "@/lib/economy/queries/privateEnterpriseGate";
import { proposeNppPrivatizationBill } from "@/lib/nppAutonomy/proposeNppPrivatizationBill";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { buildActiveNationalBillFilter } from "@/lib/legislature/nationalBillScope";
import { NATIONAL_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";
import { isPolicyProvision, type BillStatus } from "@/lib/db/types/legislation";
import {
  getLowerChamberOfficeType,
  getUpperChamberOfficeType,
} from "@/lib/legislature/chamberOfficeType";
import { getEraContext } from "@/lib/era/context";
import { NPP_ENGINE_6_LEVEL, NPP_ENGINE_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import {
  hasTheVotes,
  projectChamberVote,
  WHIP_COUNT_MAX_CANDIDATES,
  type WhipCountInput,
} from "@/lib/nppAutonomy/v6/rules/whipCount";
import { projectBicameralPassage } from "@/lib/nppAutonomy/v7/rules/bicameralWhipCount";
import { nppGovernmentWhipFor } from "@/lib/nppAutonomy/v6/rules/governmentWhip";
import { oppositionBlocWorthwhile } from "@/lib/nppAutonomy/v6/rules/oppositionBattles";
import { isLegislationTypeFileable } from "@/lib/era/legislationCatalog";
import { getMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { isMediaOwnershipBillAvailable } from "@/lib/mediaRegulation/rules";
import { loadUSMediaOutletDelivery } from "@/lib/mediaRegulation/turnData";
import type { Bill } from "@/lib/db/types";
import type { NPP } from "@/lib/db/types";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { billsCollection } from "@/lib/db/repositories/bills";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";

/**
 * Conservative catalog of legislation types that are clearly market-liberalizing
 * / privatization / price-deregulation scenario levers (SU economic system,
 * eastern-bloc price controls, CN SOE mixed-ownership, kolkhoz breakup). Used
 * only when `isPlannedEconomy` so planned NPP govs do not sponsor shock-therapy
 * bills. Market countries never hit this filter.
 */
export function isMarketLiberalLegislationType(lt: { _id: string; subCategory?: string }): boolean {
  const id = lt._id.toLowerCase();
  if (id.endsWith("_economic_system")) return true;
  if (id.endsWith("_price_controls")) return true;
  if (id.endsWith("_state_enterprises")) return true;
  // SU / eastern-bloc farm decollectivization lever.
  if ((lt.subCategory ?? "").toLowerCase() === "farm organization") return true;
  return false;
}

// ── Throttle helpers ──────────────────────────────────────────────────────────

/**
 * Count active (non-terminal) nppSponsored bills in the country. When
 * `sponsorParty` is given, counts only that party's bills — so the governing
 * party and the opposition (V1.7 rival bills) get independent active-bill caps.
 * Party-scoped is behavior-preserving for v0 (only the majority party sponsors).
 */
async function countActiveNppSponsoredBills(
  db: Db,
  countryId: CountryId,
  sponsorParty?: string
): Promise<number> {
  const TERMINAL_STATUSES: Bill["status"][] = [
    "failed",
    "withdrawn",
    "signed",
    "override_failed",
    "floor_denied",
  ];
  const count = await billsCollection(db).countDocuments({
    countryId,
    nppSponsored: true,
    // Foreign-policy calls use their own diplomatic cadence. Counting them
    // against the domestic agenda cap lets one war-entry bill shut ordinary
    // legislative business down for its entire voting window.
    category: { $ne: "foreign policy" },
    status: { $nin: TERMINAL_STATUSES },
    ...(sponsorParty ? { sponsorParty } : {}),
  });
  return count;
}

/**
 * Find the turn on which the most recent nppSponsored bill (any status) was
 * introduced in this country. With `sponsorParty`, scoped to that party so the
 * opposition's cooldown is independent of the governing party's. Returns null if
 * no such bill exists.
 */
async function lastNppSponsoredBillTurn(
  db: Db,
  countryId: CountryId,
  sponsorParty?: string
): Promise<number | null> {
  const doc = await billsCollection(db).findOne(
    {
      countryId,
      nppSponsored: true,
      category: { $ne: "foreign policy" },
      ...(sponsorParty ? { sponsorParty } : {}),
    },
    {
      sort: { votingEndsOnTurn: -1 },
      projection: { votingEndsOnTurn: 1, votingStartedAt: 1 },
    }
  );
  if (!doc) return null;

  // votingEndsOnTurn = proposalTurn + NPP_BILL_VOTING_DURATION_HOURS, so
  // proposalTurn = ends - NPP_BILL_VOTING_DURATION_HOURS. Shared constant with the
  // proposer guarantees the two derivations can't drift if the window changes.
  if (typeof doc.votingEndsOnTurn === "number") {
    return doc.votingEndsOnTurn - NPP_BILL_VOTING_DURATION_HOURS;
  }
  return null;
}

/** Legislation types this party introduced recently, including failed bills. */
async function recentNppSponsoredLegislationTypeIds(
  db: Db,
  countryId: CountryId,
  sponsorParty: string,
  currentTurn: number
): Promise<Set<string>> {
  const earliestVotingEnd =
    currentTurn - NPP_SPONSOR_TYPE_REPEAT_COOLDOWN_TURNS + NPP_BILL_VOTING_DURATION_HOURS;
  const recent = await billsCollection(db)
    .find(
      {
        countryId,
        nppSponsored: true,
        sponsorParty,
        legislationTypeId: { $exists: true },
        votingEndsOnTurn: { $gte: earliestVotingEnd },
      },
      { projection: { legislationTypeId: 1 } }
    )
    .toArray();

  return new Set(
    recent
      .map((bill) => bill.legislationTypeId)
      .filter((id): id is string => typeof id === "string")
  );
}

/**
 * Normalized type/option combos already proposed by active national bills in
 * this country (any sponsor, including players — the duplicate-provision guard
 * rejects those too). One projected query per country per turn, passed into
 * selection so no per-candidate query is needed.
 */
async function loadActiveProposalKeys(db: Db, countryId: CountryId): Promise<Set<string>> {
  const filter = buildActiveNationalBillFilter(
    countryId,
    NATIONAL_TERMINAL_STATUSES as BillStatus[]
  );
  const bills = await billsCollection(db)
    .find(filter as import("mongodb").Filter<Bill>, { projection: { provisions: 1 } })
    .toArray();
  const keys = new Set<string>();
  for (const bill of bills) {
    for (const provision of bill.provisions ?? []) {
      // Mirror checkDuplicateProvisions: only policy provisions collide.
      if (!isPolicyProvision(provision)) continue;
      if (provision.legislationTypeId && provision.policyOptionId) {
        keys.add(activeProposalKey(provision.legislationTypeId, provision.policyOptionId));
      }
    }
  }
  return keys;
}

// ── Sponsor selection ─────────────────────────────────────────────────────────

/**
 * Determine the majority party among seated lower-chamber NPP officials.
 * `officials` should already be filtered to the country + lower-chamber office type.
 * Returns null if there are no officials or no party assignments.
 */
function resolveMajorityParty(officials: ElectedOfficial[]): string | null {
  if (officials.length === 0) return null;

  const seatsByParty = new Map<string, number>();
  for (const o of officials) {
    if (!o.party) continue;
    const seats = o.seatsHeld ?? 1;
    seatsByParty.set(o.party, (seatsByParty.get(o.party) ?? 0) + seats);
  }

  let majorityParty: string | null = null;
  let maxSeats = 0;
  for (const [party, seats] of seatsByParty) {
    // Tie-break: lower party string wins (deterministic)
    if (
      seats > maxSeats ||
      (seats === maxSeats && majorityParty !== null && party < majorityParty)
    ) {
      maxSeats = seats;
      majorityParty = party;
    }
  }
  return majorityParty;
}

/**
 * Pick the deterministic sponsor: majority-party lower-chamber NPP official with the
 * lowest sequentialId (stable tie-break even across turns).
 */
function pickSponsorOfficial(
  officials: ElectedOfficial[],
  nppMap: NPPContext["nppMap"],
  countryId: CountryId,
  lowerChamberOfficeType: string,
  majorityParty: string
): { official: ElectedOfficial; npp: NPP } | null {
  const candidates = officials.filter(
    (o) =>
      o.countryId === countryId &&
      o.officeType === lowerChamberOfficeType &&
      o.party === majorityParty &&
      o.nppId != null
  );
  if (candidates.length === 0) return null;

  // Sort by NPP sequentialId (lowest = most deterministic pick). Fall back to
  // nppId.toString() if sequentialId is missing.
  candidates.sort((a, b) => {
    const nppA = a.nppId ? nppMap.get(a.nppId.toString()) : undefined;
    const nppB = b.nppId ? nppMap.get(b.nppId.toString()) : undefined;
    const seqA = nppA?.sequentialId ?? Infinity;
    const seqB = nppB?.sequentialId ?? Infinity;
    if (seqA !== seqB) return seqA - seqB;
    return (a.nppId?.toString() ?? "") < (b.nppId?.toString() ?? "") ? -1 : 1;
  });

  const official = candidates[0];
  const npp = official.nppId ? nppMap.get(official.nppId.toString()) : undefined;
  if (!npp) return null;
  return { official, npp };
}

// ── Conditions signal loader ─────────────────────────────────────────────────

/**
 * Load the national conditions signal (weak metrics + inflation) for a country.
 * Exported so the V1 governing-agenda phase reads conditions from the exact same
 * source as bill sponsorship, keeping the two views of "what's urgent" in sync.
 */
export async function loadConditionsSignal(
  db: Db,
  countryId: CountryId
): Promise<ConditionsSignal> {
  const nationalDocId = getNationalDocId(countryId);
  // Board countries derive weakDomains from the nine political category scores
  // (lowercased pipeline vocabulary). The per-metric scan below is what is left
  // for the handful that have no board.
  const political = isPoliticalApprovalCountry(countryId);

  const [budgetDoc, stateMetricsDoc, politicalDomains] = await Promise.all([
    // inflationRate lives on federalBudget.economicFactors.inflationRate for US/UK/etc.
    // For other countries we use the same field (budget docs share the shape).
    federalBudgetCollection(db).findOne(
      { countryId },
      { projection: { "economicFactors.inflationRate": 1 } }
    ),
    nationalDocId && !political
      ? // A country with no board (SCO/WAL, latent until the independence
        // process activates them) has only the economic half to scan. The
        // political half of this read is gone with the store it came from, so
        // their weak-domain signal is economic-only rather than partly stale.
        macroMetricsCollection<{ _id: string; economic?: Record<string, unknown> }>(db).findOne(
          { _id: nationalDocId },
          { projection: { economic: 1 } }
        )
      : Promise.resolve(null),
    political
      ? loadPoliticalConditionsDomains(db, countryId as PoliticalMetricsCountryId)
      : Promise.resolve(null),
  ]);

  const inflationRate =
    typeof budgetDoc?.economicFactors?.inflationRate === "number"
      ? budgetDoc.economicFactors.inflationRate
      : undefined;

  if (political) {
    // Unseeded playable world → no weakness/comfort signal (never the legacy scan).
    return {
      inflationRate,
      weakDomains: politicalDomains?.weak ?? {},
      strongDomains: politicalDomains?.strong ?? {},
    };
  }

  return buildConditionsSignal({
    inflationRate,
    stateMetrics: stateMetricsDoc as Record<string, unknown> | null,
  });
}

/** France's directly seated president is its NPP executive even when this
 * semi-presidential world has no parliamentary GovernmentFormation row. A
 * player-held presidency never triggers autonomous treaty sponsorship. */
export async function loadFrenchEuropeanExecutiveParty(db: Db): Promise<string | undefined> {
  const presidents = await electedOfficialsCollection(db)
    .find(
      { countryId: "FR", officeType: "president" },
      { projection: { characterId: 1, nppId: 1, party: 1 } }
    )
    .toArray();
  if (presidents.length !== 1 || presidents[0].characterId || !presidents[0].nppId)
    return undefined;
  const npp = await nppsCollection(db).findOne(
    { _id: presidents[0].nppId },
    { projection: { party: 1 } }
  );
  if (!npp?.party || (presidents[0].party && presidents[0].party !== npp.party)) return undefined;
  return npp.party;
}

/**
 * Load the governing party's policy agenda (V1.5) + fiscal posture (V1.6) for
 * agenda-driven sponsorship, plus the formation's party makeup so the opposition
 * (V1.7 rival bills) can be identified. Agenda/stance are undefined unless a
 * formed NPP government has computed them, so sponsorship falls back to reactive
 * scoring.
 */
async function loadGovernmentDirectives(
  db: Db,
  countryId: CountryId
): Promise<{
  agenda?: GoverningAgendaItem[];
  fiscalStance?: PersistedFiscalStance;
  governingPartyId?: string | null;
  europeanGovernmentParty?: string;
  seatsByParty?: Record<string, number>;
  /** V5: the domains the government currently holds a persistent goal on. */
  goalDomains?: ReadonlySet<string>;
  /** The head of government is an NPP and no player holds the post. */
  nppLed?: boolean;
  coalitionPartyIds?: string[];
}> {
  const gov = await getGovernmentFormationsCollection(db).findOne(
    { _id: countryId },
    {
      projection: {
        status: 1,
        governingAgenda: 1,
        fiscalStance: 1,
        governingPartyId: 1,
        coalitionPartyIds: 1,
        pmNppId: 1,
        pmCharacterId: 1,
        presidentNppId: 1,
        governingGoals: 1,
      },
    }
  );
  if (!gov)
    return countryHasFeature("frTurn", countryId)
      ? { europeanGovernmentParty: await loadFrenchEuropeanExecutiveParty(db) }
      : {};
  if (gov.status !== "formed") return {};
  const items = gov.governingAgenda?.items;
  // Tallied live from electedOfficials rather than the (removed-from-
  // projection) `gov.seatsByParty` — a write-triggered cache refreshed only
  // on specific turn events that can drift arbitrarily far from the real
  // chamber between them (measured: BR/NG summed to 0 against real totals of
  // 513/360). A stale zero here would silently suppress the opposition's
  // rival-bill sponsorship (V1.7) every turn.
  const seatsByParty = await tallySeatsByParty(db, countryId);
  // Absent below v5 (nothing writes it there), so the goal bias is inert.
  const goals = gov.governingGoals?.goals;
  const goalDomains = goals && goals.length > 0 ? committedGoalDomains(goals) : undefined;
  return {
    agenda: items && items.length > 0 ? items : undefined,
    fiscalStance: gov.fiscalStance ?? undefined,
    governingPartyId: gov.governingPartyId,
    europeanGovernmentParty:
      gov.governingPartyId && !gov.pmCharacterId && (gov.pmNppId || gov.presidentNppId)
        ? gov.governingPartyId
        : undefined,
    seatsByParty,
    goalDomains: goalDomains && goalDomains.size > 0 ? goalDomains : undefined,
    nppLed: !gov.pmCharacterId && !!(gov.pmNppId || gov.presidentNppId),
    coalitionPartyIds: gov.coalitionPartyIds ?? [],
  };
}

// ── Legislation-type catalog loader ─────────────────────────────────────────

/**
 * Load national-scope legislation types for a country that have policyOptions.
 * Mirrors the query used by /api/game/legislation-types?scope=national&country=XX.
 */
async function loadNationalLegislationTypes(
  db: Db,
  countryId: CountryId
): Promise<LegislationType[]> {
  const countryScope = countryId.toLowerCase() as LegislationType["countryScope"];

  // Build country-scope filter matching the route's logic.
  // US is the default: catches legacy types missing countryScope.
  const countryScopeFilter =
    countryId === COUNTRY_CONFIGS.US.id
      ? { $or: [{ countryScope: "us" }, { countryScope: { $exists: false } }] }
      : { countryScope };

  // National scope: allowedScope is national/both/undefined (types without nationalOnly:true)
  const nationalScopeFilter = {
    $or: [
      { allowedScope: "national" },
      { allowedScope: "both" },
      { allowedScope: { $exists: false } },
    ],
  };

  const query = {
    $and: [
      countryScopeFilter,
      nationalScopeFilter,
      // Retain historical types for old bills, but sponsor separate tier provisions.
      { "taxSlider.taxType": { $ne: "incomeTax" } },
      { "taxRateChange.taxType": { $ne: "incomeTax" } },
    ],
    // Must have policy options for us to score/select
    "policyOptions.0": { $exists: true },
  };

  return legislationTypesCollection(db)
    .find(query as import("mongodb").Filter<LegislationType>, {
      projection: {
        _id: 1,
        name: 1,
        subCategory: 1,
        policyDomain: 1,
        taxSlider: 1,
        "policyOptions.id": 1,
        "policyOptions.name": 1,
        "policyOptions.stance": 1,
        "policyOptions.effectDirection": 1,
        "policyOptions.economic": 1,
        "policyOptions.social": 1,
        "policyOptions.gdpCostFraction": 1,
        "policyOptions.annualCostPerCapita": 1,
        "policyOptions.gdpPerCapitaMultiplier": 1,
      },
    })
    .toArray();
}

// ── Per-party sponsorship attempt ────────────────────────────────────────────

interface PartySponsorshipAttempt {
  europeanContext?: Awaited<ReturnType<typeof loadEuropeanTreatyContext>>;
  integrationLadder?: IntegrationLadder | null;
  europeanGovernmentParty?: string;
  euroState?: GameState | null;
  parties?: NPPContext["partyByCompositeKey"];

  db: Db;
  countryId: CountryId;
  officials: ElectedOfficial[];
  nppMap: NPPContext["nppMap"];
  lowerChamberOfficeType: string;
  currentTurn: number;
  now: Date;
  /** The party whose seated NPPs sponsor the bill (governing or opposition). */
  party: string;
  legTypes: LegislationType[];
  signal: ConditionsSignal;
  /** Enacted national policy rung per legislation type (fiscal-restraint ceiling). */
  currentPolicyOptionIds: ReadonlyMap<string, string>;
  /** Type/option combos already carried by active bills (excluded in selection). */
  activeProposalKeys: ReadonlySet<string>;
  agenda?: GoverningAgendaItem[];
  fiscalStance?: PersistedFiscalStance;
  /** V5: domains carrying a standing government goal; biases selection toward them. */
  goalDomains?: ReadonlySet<string>;
  /**
   * Difficulty behavior policy. `normal` (and every hosted/multiplayer world)
   * resolves to the shipped selection: every candidate evaluated, no minimum score.
   */
  policy: NppBehaviorPolicy;
  /** Log tag distinguishing the governing pass from the opposition pass. */
  tag: string;
  /**
   * Engine 6.5 (v6): the chamber the sponsor counts votes in. Absent below v6,
   * where the highest-scoring bill is filed without a count.
   */
  whipCount?: Omit<WhipCountInput, "bill" | "legislationType" | "sponsorParty">;
  /**
   * Engine 7 (v7): upper-chamber voters and executive lean so sponsors project
   * bicameral passage and veto viability before filing (zero extra DB reads).
   */
  bicameralWhip?: {
    upperVoters: { npp: NPP; seats: number }[];
    executiveEconomic?: number | null;
    executiveSocial?: number | null;
    executivePartyId?: string | null;
  };
  /**
   * v3 full-agency: when true, the deterministic sponsor's own
   * legislativeActivityMult scales their personal cooldown (higher activity →
   * shorter cooldown → sponsors more often). Below v3, cooldown is the fixed
   * NPP_SPONSOR_COOLDOWN_TURNS, byte-identical to pre-v3 behavior.
   */
  v3Active: boolean;
  /**
   * True when this country is player-enabled — reachable only at v4, where NPP
   * sponsorship stops being scoped to NPP-only countries. Selects the tighter
   * cap/cooldown pair, because in a player country every NPP bill is something a
   * human has to read and vote on rather than the only legislative activity there is.
   */
  isPlayerCountry: boolean;
  /**
   * Live marketization level for a planned (or formerly planned) country,
   * undefined elsewhere. When set, the governing party may sponsor a
   * privatization bill instead of an ordinary policy bill.
   */
  marketizationLevel?: number;
}

/**
 * Run one party's sponsorship attempt: active-bill cap → deterministic
 * sponsor → per-sponsor cooldown (v3: scaled by legislativeActivityMult) →
 * agenda-biased bill selection → propose. Returns 1 if a bill was introduced,
 * else 0. The cap/cooldown are scoped to the party so the governing and
 * opposition (V1.7 rival-bill) passes are independent of each other.
 */
async function attemptPartySponsorship(a: PartySponsorshipAttempt): Promise<number> {
  const { db, countryId, currentTurn, party, tag } = a;

  const limits = nppSponsorLimitsForCountry(a.isPlayerCountry);

  const activeCount = await countActiveNppSponsoredBills(db, countryId, party);
  if (activeCount >= limits.activeCap) {
    logger.info(
      "nppBillSponsorship",
      `${countryId} (${tag}): throttled - ${activeCount} active >= cap ${limits.activeCap}`
    );
    return 0;
  }

  // Sponsor is picked before the cooldown check (rather than after, as in the
  // pre-v3 ordering) because v3 scales the cooldown by THIS sponsor's own
  // legislativeActivityMult — the cooldown threshold depends on who the
  // sponsor is, so the sponsor must be known first.
  const sponsorPair = pickSponsorOfficial(
    a.officials,
    a.nppMap,
    countryId,
    a.lowerChamberOfficeType,
    party
  );
  if (!sponsorPair) {
    logger.info("nppBillSponsorship", `${countryId} (${tag}): no suitable sponsor found`);
    return 0;
  }
  const { official: sponsorOfficial, npp } = sponsorPair;

  const effectiveCooldown = a.v3Active
    ? Math.round(
        limits.cooldownTurns / careerArchetypeModifiers(npp.personality).legislativeActivityMult
      )
    : limits.cooldownTurns;

  const lastTurn = await lastNppSponsoredBillTurn(db, countryId, party);
  if (lastTurn !== null && currentTurn - lastTurn < effectiveCooldown) {
    logger.info(
      "nppBillSponsorship",
      `${countryId} (${tag}): throttled - cooldown not elapsed (${currentTurn - lastTurn} < ${effectiveCooldown})`
    );
    return 0;
  }

  if (tag === "gov" && party === a.europeanGovernmentParty && a.integrationLadder) {
    const platform = a.parties?.get(`${countryId}:${party}`);
    const treatyDecision = selectPartyTreatyAction({
      ladder: a.integrationLadder,
      countryId,
      policy: {
        economic: platform?.economicPosition ?? npp.policies?.economic ?? 0,
        social: platform?.socialPosition ?? npp.policies?.social ?? 0,
      },
      turn: currentTurn,
    });
    if (
      treatyDecision &&
      (await proposeNppEuropeanBill(
        db,
        countryId,
        npp,
        sponsorOfficial,
        treatyDecision,
        currentTurn,
        a.now
      ))
    )
      return 1;
  }

  if (tag === "gov" && party === a.europeanGovernmentParty && a.europeanContext && a.euroState) {
    const context = a.europeanContext;
    const platform = a.parties?.get(`${countryId}:${party}`);
    const decision = selectNationalEuropeanDecision({
      countryId,
      date: context.date,
      members: context.members,
      membershipId: context.membershipIds[countryId],
      state: context.state,
      policy: {
        economic: platform?.economicPosition ?? npp.policies?.economic ?? 0,
        social: platform?.socialPosition ?? npp.policies?.social ?? 0,
      },
      inflationRate: a.signal.inflationRate,
      euro: {
        countryId,
        year: Number(context.date.slice(0, 4)),
        europeanMembers: context.members,
        europeanStage: context.state.stage,
        consentedCountries: euroConsentedCountries(a.euroState),
        union: a.euroState.euroMonetaryUnion,
      },
    });
    if (
      decision &&
      (await proposeNppEuropeanBill(
        db,
        countryId,
        npp,
        sponsorOfficial,
        decision,
        currentTurn,
        a.now
      ))
    )
      return 1;
  }

  // Planned / formerly planned economies past the command ceiling sell state
  // holdings through ordinary privatization bills. Takes this attempt's slot
  // when its own cadence allows; otherwise the ordinary selection runs.
  if (tag === "gov" && a.marketizationLevel !== undefined) {
    const privatization = await proposeNppPrivatizationBill(db, {
      countryId,
      npp,
      official: sponsorOfficial,
      marketizationLevel: a.marketizationLevel,
      currentTurn,
      now: a.now,
    });
    if (privatization.ok) {
      logger.info(
        "nppBillSponsorship",
        `${countryId} (${tag}): introduced privatization bill ${privatization.billId} (${privatization.sectors} sectors, NPP: ${npp.name})`
      );
      return 1;
    }
  }

  const recentLegislationTypeIds = await recentNppSponsoredLegislationTypeIds(
    db,
    countryId,
    party,
    currentTurn
  );
  // Engine 6.5 (v6): a bill that does not have the votes is set aside and the
  // next-best type is tried, up to WHIP_COUNT_MAX_CANDIDATES. Below v6 the
  // first selection is filed, as before.
  const excludedTypeIds = new Set(recentLegislationTypeIds);
  const attempts = a.whipCount ? WHIP_COUNT_MAX_CANDIDATES : 1;
  let selection: ReturnType<typeof selectNppBill> = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const candidate = selectNppBill(
      a.legTypes,
      npp,
      a.signal,
      a.agenda,
      a.fiscalStance,
      a.currentPolicyOptionIds,
      excludedTypeIds,
      {
        goalDomains: a.goalDomains,
        policy: a.policy,
        // Country + party + turn: one slate per decision, a different one next
        // decision, and identical on a replay of the same turn.
        slateSalt: `${countryId}:${party}:${currentTurn}`,
        activeProposalKeys: a.activeProposalKeys,
      }
    );
    if (!candidate) break;
    // Tax-slider bills carry only a direction until propose time resolves the
    // rate, so there is no option vector to count against; they are filed.
    if (!a.whipCount || candidate.taxSliderDirection) {
      selection = candidate;
      break;
    }
    const lowerInput: WhipCountInput = {
      ...a.whipCount,
      bill: {
        provisions: [
          {
            legislationTypeId: candidate.legType._id,
            policyOptionId: candidate.option.id,
            effectDirection: candidate.option.effectDirection,
            economic: candidate.option.economic,
            social: candidate.option.social,
          },
        ],
      },
      legislationType: candidate.legType,
      sponsorParty: party,
    };
    if (a.bicameralWhip) {
      const bicameral = projectBicameralPassage({
        lowerInput,
        upperVoters: a.bicameralWhip.upperVoters,
        executiveEconomic: a.bicameralWhip.executiveEconomic,
        executiveSocial: a.bicameralWhip.executiveSocial,
        executivePartyId: a.bicameralWhip.executivePartyId,
      });
      if (bicameral.canPass) {
        selection = candidate;
        break;
      }
      logger.info(
        "nppBillSponsorship",
        `${countryId} (${tag}): set aside "${candidate.legType.name}" (v7 bicameral lower ${bicameral.lowerFor}-${bicameral.lowerAgainst}, upper ${bicameral.upperFor}-${bicameral.upperAgainst}, veto=${bicameral.likelyVetoed})`
      );
      excludedTypeIds.add(candidate.legType._id);
      continue;
    }
    const count = projectChamberVote(lowerInput);
    if (hasTheVotes(count)) {
      selection = candidate;
      break;
    }
    logger.info(
      "nppBillSponsorship",
      `${countryId} (${tag}): set aside "${candidate.legType.name}" (projected ${count.forSeats} for, ${count.againstSeats} against)`
    );
    excludedTypeIds.add(candidate.legType._id);
  }
  if (!selection) {
    logger.info("nppBillSponsorship", `${countryId} (${tag}): no bill selected`);
    return 0;
  }

  const result = await proposeNppNationalBill(
    db,
    countryId,
    npp,
    sponsorOfficial,
    selection,
    currentTurn,
    a.now
  );
  if (result.ok) {
    logger.info(
      "nppBillSponsorship",
      `${countryId} (${tag}): introduced bill ${result.billId} - "${selection.legType.name}" / "${selection.option.name}" (NPP: ${npp.name})`
    );
    return 1;
  }
  logger.info("nppBillSponsorship", `${countryId} (${tag}): proposal rejected - ${result.reason}`);
  return 0;
}

// ── Main phase function ──────────────────────────────────────────────────────

/**
 * Process NPP autonomous bill sponsorship for all eligible countries.
 * Returns the number of bills successfully introduced.
 */
export async function processNppBillSponsorship(ctx: NPPContext): Promise<number> {
  const { db, nppOfficials, nppMap, currentTurn, now } = ctx;

  // Era gate — a pre-window type cannot be sponsored. Null year (flag off) ⇒
  // every type active, byte-identical legacy.
  const { year: eraYear } = await getEraContext(db);

  // Command-economy regime (default OFF). When on, planned-economy NPP govs
  // drop market-liberalization / privatization levers from the candidate set.
  // Fail-safe: flag off → isPlannedEconomy is false → filter is a no-op.
  const [cmdConfig, cmdGameState] = await Promise.all([
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { commandEconomyEnabled: 1, mediaRegulationEnabled: 1, marketSystemMode: 1 } }
    ),
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          currentYear: 1,
          preset: 1,
          europeanIntegration: 1,
          europeanLadder: 1,
          eurozoneEnabled: 1,
          euroAdoptedCountries: 1,
          euroMonetaryUnion: 1,
        },
      }
    ),
  ]);
  const commandEconomyEnabled = cmdConfig?.commandEconomyEnabled === true;
  const mediaRegulationEnabled =
    cmdConfig?.mediaRegulationEnabled === true &&
    marketAtLeast(await getMarketSystemMode(cmdConfig), "clearing");
  const currentYear = cmdGameState?.currentYear;
  const mediaOwnershipBillAvailable = mediaRegulationEnabled
    ? isMediaOwnershipBillAvailable(
        await loadUSMediaOutletDelivery(db, {
          // This phase runs before the current turn's corporation clearing.
          // The latest completed audience snapshot is from the prior turn.
          currentTurn: Math.max(0, currentTurn - 1),
          currentYear,
          commandEconomyEnabled,
          includeSettledPolitical: true,
        })
      )
    : true;
  const integrationLadder = readIntegrationLadder(cmdGameState);
  const europeanContext =
    cmdGameState?.europeanIntegration && !integrationLadder
      ? await loadEuropeanTreatyContext(db, currentTurn)
      : null;

  // v3+: scale the deterministic sponsor's cooldown by their own
  // legislativeActivityMult (see PartySponsorshipAttempt.v3Active). Below v3,
  // cooldown stays the fixed NPP_SPONSOR_COOLDOWN_TURNS. Use at-least-v3, not
  // equality, so raising the level keeps the archetype-scaled cooldown.
  const autonomyLevel = await getNppAutonomyLevel(db);
  const v3Active = nppAutonomyLevelAtLeast(autonomyLevel, "v3");

  // Difficulty behavior policy — one read for the whole phase, not one per
  // country. Hosted/multiplayer worlds have no singleplayerConfig and resolve to
  // `normal`, which is the shipped selection behavior.
  const behaviorPolicy = await loadNppBehaviorPolicy(db);

  // Live marketization dial, read once and only if a scheduled (planned or
  // formerly planned) country reaches the sponsorship attempt. World data, not
  // the commandEconomyEnabled flag, matching the private-enterprise gate. A
  // failed read disables privatization for the turn rather than the phase.
  let marketizationLevelsPromise: Promise<Map<CountryId, number>> | null = null;
  const liveMarketizationLevel = async (countryId: CountryId): Promise<number | undefined> => {
    if (!MARKETIZATION_SCHEDULE[countryId]) return undefined;
    marketizationLevelsPromise ??= loadLiveMarketizationLevels(db).catch((err) => {
      logger.error("nppBillSponsorship", "marketization level read failed:", err);
      return new Map<CountryId, number>();
    });
    return (await marketizationLevelsPromise).get(countryId);
  };

  // Group nppOfficials by countryId
  const officialsByCountry = new Map<CountryId, ElectedOfficial[]>();
  for (const official of nppOfficials) {
    if (!official.countryId) continue;
    const list = officialsByCountry.get(official.countryId as CountryId) ?? [];
    list.push(official);
    officialsByCountry.set(official.countryId as CountryId, list);
  }

  // Countries do not share sponsorship state: every throttle, proposal key,
  // government directive and write is country-scoped. Run those independent
  // pipelines concurrently so local BSON decoding and remote round trips do
  // not serialize sixteen countries behind one another.
  const proposedByCountry = await Promise.all(
    [...officialsByCountry].map(async ([countryId, officials]) => {
      let countryBillsProposed = 0;
      // COUNTRY_CONFIGS check — skip unknown countries. Must run before
      // isNppAutonomyActive: that call resolves country access from the same
      // config map and throws "Invalid country ID" instead of returning false,
      // so an unrecognized countryId (e.g. stale pre-rename data) has to be
      // filtered out here first, not after.
      if (!COUNTRY_CONFIGS[countryId]) return 0;

      // Safety rail: only run in countries where autonomy is active.
      //
      // v0–v3 use the legacy strict rail (autonomy on AND the country is not
      // player-enabled). At v4 that rail is what stood between "full agency,
      // globally" and reality: bill sponsorship is the defining NPP legislative
      // behaviour, and leaving it non-player-only made v4 functionally identical
      // to v3 for the system that matters most. v4 therefore honours the ordinary
      // per-country gate instead — but only in the same breath as the tighter
      // player-country cap/cooldown below, because lifting the rail without the
      // throttle would just double the volume of bills a player has to sit through.
      const isPlayerCountry = await isCountryEnabledForPlayers(db, countryId);
      const active = nppAutonomyLevelAtLeast(autonomyLevel, "v4")
        ? await nppAutonomyAtLeast(db, countryId, "v4")
        : await isNppAutonomyActive(db, countryId);
      if (!active) return 0;

      // Legislation freeze (S#17): while this country's government is still
      // forming, a player's proposal is rejected at the route by
      // checkLegislationFreeze. NPPs read the same rule here so the two paths
      // carry the same restriction — otherwise an NPP files bills through a
      // window in which no human in that country can (reported in DD, whose
      // onePartyState government counts as parliamentary for the freeze).
      //
      // Ordering: this phase runs well before parliamentaryGovernmentFormation
      // and nppGovernmentPhases seat a PM, so on the turn a government is
      // finally formed the status read here is still "pending" and sponsorship
      // resumes the following turn. That one-turn lag is deliberate — erring
      // toward the stricter side keeps NPPs from legislating in a window the
      // players they share a chamber with cannot.
      if (await isLegislationFrozen(db, countryId)) {
        logger.info(
          "nppBillSponsorship",
          `${countryId}: skipped - government in formation, legislation frozen`
        );
        return 0;
      }

      const lowerChamberOfficeType = getLowerChamberOfficeType(countryId, cmdGameState?.preset);

      // ── Sponsor pool ─────────────────────────────────────────────────────────

      const lowerOfficials = officials.filter(
        (o) => o.countryId === countryId && o.officeType === lowerChamberOfficeType
      );
      if (lowerOfficials.length === 0) {
        logger.info("nppBillSponsorship", `${countryId}: no lower-chamber NPP officials`);
        return 0;
      }

      const majorityParty = resolveMajorityParty(lowerOfficials);
      if (!majorityParty) {
        logger.info("nppBillSponsorship", `${countryId}: could not determine majority party`);
        return 0;
      }

      // Shared per-country loads (catalog, conditions, government directives,
      // enacted national policy rungs for the fiscal-restraint ceiling).
      const nationalPolicyStoreId =
        getNationalDocId(countryId) ?? `${countryId.toLowerCase()}_national`;
      const [legTypesRaw, signal, directives, nationalPolicies, activeProposalKeys] =
        await Promise.all([
          loadNationalLegislationTypes(db, countryId),
          loadConditionsSignal(db, countryId),
          loadGovernmentDirectives(db, countryId),
          statePoliciesCollection(db)
            .find(
              { stateId: nationalPolicyStoreId },
              { projection: { legislationTypeId: 1, policyOptionId: 1 } }
            )
            .toArray(),
          loadActiveProposalKeys(db, countryId),
        ]);
      // Keyed by every equivalent legislation-type id so selectNppBill can look
      // up by whichever alias the catalog row carries.
      const currentPolicyOptionIds = new Map<string, string>();
      for (const policy of nationalPolicies) {
        const canonicalId = canonicalizeLegislationTypeId(policy.legislationTypeId);
        for (const id of canonicalId
          ? getEquivalentLegislationTypeIds(canonicalId)
          : [policy.legislationTypeId]) {
          if (!currentPolicyOptionIds.has(id) || policy.legislationTypeId === canonicalId) {
            currentPolicyOptionIds.set(id, policy.policyOptionId);
          }
        }
      }
      // Drop pre-window types so NPPs never sponsor legislation that cannot exist yet.
      // Planned economies also drop clearly market-liberalizing scenario levers.
      const planned = isPlannedEconomy(countryId, currentYear, commandEconomyEnabled);
      const legTypes = legTypesRaw.filter((lt) => {
        if (!isLegislationTypeFileable(lt._id, eraYear)) return false;
        if (
          countryId === COUNTRY_CONFIGS.US.id &&
          lt._id === "us_media_communications" &&
          !mediaOwnershipBillAvailable
        ) {
          return false;
        }
        if (planned && isMarketLiberalLegislationType(lt)) return false;
        return true;
      });
      // A later-era law has no seeded row until its first bill; it sits at level
      // 0, so an NPP must not sponsor "no statute" for it.
      for (const lt of legTypes) {
        if (!currentPolicyOptionIds.has(lt._id) && isUnseededEraLaw(lt._id)) {
          currentPolicyOptionIds.set(lt._id, "l0");
        }
      }

      // Engine 6.5 (v6): who votes in the lower chamber, for the sponsor's count.
      // Player seats are the live chamber tally (directives) less NPP seats; with
      // no formed government there is no tally and players count as zero.
      let whipCount: PartySponsorshipAttempt["whipCount"];
      let bicameralWhip: PartySponsorshipAttempt["bicameralWhip"];
      if (await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_6_LEVEL)) {
        const voters: { npp: NPP; seats: number }[] = [];
        const nppSeatsByParty: Record<string, number> = {};
        for (const official of lowerOfficials) {
          const voter = official.nppId ? nppMap.get(official.nppId.toString()) : undefined;
          if (!voter) continue;
          const seats = official.seatsHeld ?? 1;
          voters.push({ npp: voter, seats });
          nppSeatsByParty[voter.party] = (nppSeatsByParty[voter.party] ?? 0) + seats;
        }
        const playerSeatsByParty: Record<string, number> = {};
        for (const [partyId, seats] of Object.entries(directives.seatsByParty ?? {})) {
          const playerSeats = seats - (nppSeatsByParty[partyId] ?? 0);
          if (playerSeats > 0) playerSeatsByParty[partyId] = playerSeats;
        }
        // Engine 6.11: the count applies the opposition bloc only where voting
        // will (no bloc against a commanding government).
        const opposition =
          directives.governingPartyId &&
          directives.seatsByParty &&
          oppositionBlocWorthwhile(directives.seatsByParty, [
            directives.governingPartyId,
            ...(directives.coalitionPartyIds ?? []),
          ])
            ? identifyOppositionParty(directives.seatsByParty, directives.governingPartyId)
            : null;
        const governingParty = directives.governingPartyId
          ? ctx.partyByCompositeKey.get(`${countryId}:${directives.governingPartyId}`)
          : undefined;
        whipCount = {
          voters,
          playerSeatsByParty,
          demographicsByState: ctx.stateDemographicsMap,
          preset: ctx.preset,
          districtPressureEnabled: ctx.districtPressureEnabled,
          opposition:
            opposition && directives.governingPartyId
              ? {
                  governingPartyId: directives.governingPartyId,
                  oppositionPartyId: opposition.partyId,
                }
              : null,
          oppositionCoordination: behaviorPolicy.oppositionCoordination,
          governmentWhip: nppGovernmentWhipFor({
            governingPartyId: directives.governingPartyId,
            nppLed: directives.nppLed === true,
            partyPlayerLed: !!(governingParty?.chairId || governingParty?.viceChairId),
            goalDomains: directives.goalDomains,
          }),
        };
        if (await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_LEVEL)) {
          const upperOfficeType = getUpperChamberOfficeType(countryId);
          const upperVoters: { npp: NPP; seats: number }[] = [];
          if (upperOfficeType) {
            for (const official of officials) {
              if (official.countryId !== countryId || official.officeType !== upperOfficeType) {
                continue;
              }
              const voter = official.nppId ? nppMap.get(official.nppId.toString()) : undefined;
              if (!voter) continue;
              upperVoters.push({ npp: voter, seats: official.seatsHeld ?? 1 });
            }
          }
          const execOfficial = officials.find(
            (o) => o.countryId === countryId && o.officeType === "president" && o.nppId
          );
          const execNpp = execOfficial?.nppId
            ? nppMap.get(execOfficial.nppId.toString())
            : undefined;
          bicameralWhip = {
            upperVoters,
            executiveEconomic: execNpp?.policies?.economic ?? null,
            executiveSocial: execNpp?.policies?.social ?? null,
            executivePartyId: execNpp?.party ?? null,
          };
        }
      }

      const shared = {
        whipCount,
        bicameralWhip,
        europeanContext,
        integrationLadder,
        europeanGovernmentParty: directives.europeanGovernmentParty,
        euroState: cmdGameState,
        parties: ctx.partyByCompositeKey,
        db,
        countryId,
        officials,
        nppMap,
        lowerChamberOfficeType,
        currentTurn,
        now,
        legTypes,
        signal,
        currentPolicyOptionIds,
        activeProposalKeys,
        v3Active,
        isPlayerCountry,
        policy: behaviorPolicy,
      };

      // Governing party (V1.5 agenda + V1.6 fiscal posture). The party-scoped
      // throttle is behavior-preserving for v0, where the majority party is the
      // only sponsor. Planned economies persist a plan stance (same shape) on
      // fiscalStance, so the market fiscal bias in selectNppBill naturally
      // consumes shortage/overhang-driven direction instead of inflation/debt.
      countryBillsProposed += await attemptPartySponsorship({
        ...shared,
        party: directives.europeanGovernmentParty ?? majorityParty,
        agenda: directives.agenda,
        fiscalStance: directives.fiscalStance,
        goalDomains: directives.goalDomains,
        tag: "gov",
        marketizationLevel: await liveMarketizationLevel(countryId),
      });

      // Opposition rival bills (V1.7): the largest non-governing party sponsors
      // bills advancing its own counter-agenda, with an independent throttle so the
      // government's cooldown never blocks it. Only for a formed NPP government at v1.
      if (
        directives.governingPartyId &&
        directives.seatsByParty &&
        (await nppAutonomyAtLeast(db, countryId, "v1"))
      ) {
        const opposition = identifyOppositionParty(
          directives.seatsByParty,
          directives.governingPartyId
        );
        if (opposition && opposition.partyId !== majorityParty) {
          const oppSponsor = pickSponsorOfficial(
            officials,
            nppMap,
            countryId,
            lowerChamberOfficeType,
            opposition.partyId
          );
          if (oppSponsor) {
            // Counter-agenda: the opposition pursues its own platform, computed
            // from its sponsor's ideology — distinct from the government's agenda.
            const counterAgenda = computeGoverningAgenda({
              conditions: signal,
              ideology: {
                economic: oppSponsor.npp.policies?.economic ?? 0,
                social: oppSponsor.npp.policies?.social ?? 0,
              },
              personality: oppSponsor.npp.personality,
              currentTurn,
            }).items;
            countryBillsProposed += await attemptPartySponsorship({
              ...shared,
              party: opposition.partyId,
              agenda: counterAgenda,
              tag: "opp",
            });
          }
        }
      }

      return countryBillsProposed;
    })
  );

  return proposedByCountry.reduce((total, proposed) => total + proposed, 0);
}
