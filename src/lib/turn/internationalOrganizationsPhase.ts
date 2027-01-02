import { logger } from "@/lib/observability/logger";
import { withPendingOrganizationResolution } from "@/lib/internationalOrganizations/resolvePendingResolution";
import { afterCommit, unboundDb, withSessionDb } from "@/lib/db/sessionDb";
import type { OrganizationLegislation } from "@/lib/db/types/internationalOrganization";
import type { FederalBudget, OrganizationFund } from "@/lib/db/types";
import type { CountryHistoryEvent } from "@/lib/db/types/countryHistoryEvent";
import { captureServerGameEvent } from "@/lib/analytics/serverPosthog";
import {
  loadOrganizationCashContext,
  organizationFundCountry,
  type OrganizationCashContext,
} from "@/lib/internationalOrganizations/cashLedger";
import {
  ensureEuropeanIntegrationState,
  reconcileEuropeanTreatyLive,
} from "@/lib/internationalOrganizations/europeanIntegration/service";
import { withEuropeanInstitution } from "@/lib/internationalOrganizations/europeanIntegration/definition";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import {
  getOrganizationLeadershipCollection,
  getOrganizationLeadershipElectionsCollection,
  getOrganizationLegislationCollection,
  getOrganizationMembershipsCollection,
  getOrganizationProposalsCollection,
  getCountryHistoryCollection,
} from "@/lib/db/collections";
import {
  getMembers,
  loadOrganizationDef,
  loadOrganizationDefsById,
  recordOrgHistoryEvent,
} from "@/lib/internationalOrganizations/service";
import {
  playerVotingMembers,
  suspendedMembers,
} from "@/lib/internationalOrganizations/orgMembership";
import type { OrgComplianceDoc } from "@/lib/db/types/orgEnhancements";
import { orgComplianceCollection } from "@/lib/db/repositories/orgCompliance";
import { fillSilentBallots } from "@/lib/internationalOrganizations/closeTimeBallots";
import {
  chargeOrganizationTribute,
  quoteFundedOrganizationTribute,
} from "@/lib/internationalOrganizations/tribute";
import {
  DEFAULT_ORG_DUES_RATE_ANNUAL,
  orgTributeRateAnnual,
  GDP_MILLIONS_TO_USD,
  INTERNATIONAL_ORGANIZATIONS,
  INTERNATIONAL_ORGANIZATION_ORDER,
  MEMBER_SUSPENSION_TURNS,
  SANCTIONS_DURATION_TURNS,
  UN_SECURITY_COUNCIL_P5,
} from "@/lib/constants/internationalOrganizations";
import { getAllCountryAccess } from "@/lib/countryAccess";
import type { OrgMemberId, ProposalVoteRecord } from "@/lib/db/types/internationalOrganization";
import {
  dedupeOrganizationVotes,
  upsertPendingOrganizationVote,
} from "@/lib/internationalOrganizations/voteWrite";
import {
  ballotIsPlayerOnly,
  ballotPasses,
  resolutionPasses,
  type OrgBallotKind,
} from "@/lib/internationalOrganizations/resolutionRules";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import {
  chargeOrganizationDues,
  duesInTreasuryCurrency,
} from "@/lib/internationalOrganizations/organizationFund";
import {
  fundedContributionInserts,
  organizationContributionMove,
  organizationContributionPhase,
} from "@/lib/internationalOrganizations/contributionHelpers";
import { loadGdpUsdMillionsByEntity } from "@/lib/internationalOrganizations/entityGdp";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import { organizationFundsCollection } from "@/lib/db/repositories/organizationFunds";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { isDuplicateKeyError } from "@/lib/api/errors";
import { cashDeltaIsRepresented } from "@/lib/banking/rules/representedCashDelta";
import { AGENCY_FUNDING_DURATION_TURNS } from "@/lib/constants/orgAgencies";
import { loadUsdGdpByCountry } from "@/lib/internationalOrganizations/queries/worldOrganizations";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { loadOrgFoundingContext } from "@/lib/internationalOrganizations/founding";
import { getStartingYearForPreset } from "@/lib/constants/turnTime";
import { directiveDurationTurns } from "@/lib/constants/orgDirectives";
import { JOINT_STATEMENT_DURATION_TURNS } from "@/lib/internationalOrganizations/jointStatement";
import {
  admitMember,
  resolveJoinApplication,
} from "@/lib/internationalOrganizations/joinApplication";
import { nppGovernedMembers } from "@/lib/internationalOrganizations/ballotRoll";
import { castAutonomousOrgVotes } from "@/lib/nppAutonomy/autonomousOrgVoting";
import {
  backgroundMembersOf,
  castBackgroundOrgVotes,
} from "@/lib/internationalOrganizations/backgroundOrgVoting";
import { backgroundVotesOn } from "@/lib/internationalOrganizations/rules/backgroundOrgVote";
import { loadCountryTiers, type CountryTierSnapshot } from "@/lib/country/countryTier";
import { reconcileAutonomousWarEntryBills } from "@/lib/internationalOrganizations/reconcileAutonomousWarEntry";
import {
  loadOrganizationWarPlanningContext,
  type OrganizationWarPlanningContext,
} from "@/lib/internationalOrganizations/warDeclarationPlanning";
import {
  countryName,
  applyResolutionEffect,
  captureDiplomaticExpiry,
} from "./internationalOrganizationsEffects";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { withSettlementReadSnapshot } from "@/lib/banking/settlementReadSnapshot";
import { KeyedQueue, runInLanes } from "./settlementLanes";
import type { Document } from "mongodb";

type MembershipRow = { organizationId: string; countryId: OrgMemberId };
type MembershipSnapshot = {
  rows: MembershipRow[];
  byOrg: Map<string, OrgMemberId[]>;
  dirtyOrgs: Set<string>;
  hasRows: boolean;
  dirty: boolean;
};

async function loadMembershipsSnapshot(db: Db): Promise<MembershipSnapshot> {
  const col = await getOrganizationMembershipsCollection(db);
  const rows = (await col
    .find({}, { projection: { _id: 0, countryId: 1, organizationId: 1 } })
    .toArray()) as MembershipRow[];
  const byOrg = new Map<string, OrgMemberId[]>();
  for (const row of rows) {
    const list = byOrg.get(row.organizationId) ?? [];
    list.push(row.countryId);
    byOrg.set(row.organizationId, list);
  }
  return { rows, byOrg, dirtyOrgs: new Set(), hasRows: rows.length > 0, dirty: false };
}

async function getMembersCached(
  db: Db,
  organizationId: string,
  memberships?: MembershipSnapshot
): Promise<OrgMemberId[]> {
  if (!memberships?.hasRows) return getMembers(db, organizationId);
  if (memberships.byOrg.has(organizationId)) return memberships.byOrg.get(organizationId)!;
  if (!memberships.dirtyOrgs.has(organizationId)) return [];
  const members = await getMembers(db, organizationId);
  memberships.byOrg.set(organizationId, members);
  memberships.dirtyOrgs.delete(organizationId);
  return members;
}

function invalidateMembershipsOrg(memberships: MembershipSnapshot | undefined, orgId: string) {
  if (!memberships) return;
  memberships.dirty = true;
  memberships.dirtyOrgs.add(orgId);
  memberships.byOrg.delete(orgId);
}

type AccessTable = Awaited<ReturnType<typeof getAllCountryAccess>>;

async function ballotVotingMembers(
  db: Db,
  organizationId: string,
  kind: OrgBallotKind,
  tiers?: CountryTierSnapshot,
  memberships?: MembershipSnapshot,
  access?: AccessTable,
  beforeGovernmentReads?: Promise<void>
): Promise<CountryId[]> {
  const [members, table, suspended] = await Promise.all([
    getMembersCached(db, organizationId, memberships),
    access ? Promise.resolve(access) : getAllCountryAccess(db),
    suspendedMembers(db, organizationId),
  ]);
  const players = playerVotingMembers(members, table).filter((id) => !suspended.has(id));
  if (ballotIsPlayerOnly(kind)) return players;
  const canVote = (id: CountryId) => !suspended.has(id);
  const legislating = (
    await legislatingMembers(
      db,
      organizationId,
      players,
      memberships,
      table,
      members,
      beforeGovernmentReads
    )
  ).filter(canVote);
  const background =
    !tiers || tiers.backgroundIds.length === 0 || !backgroundVotesOn(kind)
      ? []
      : backgroundMembersOf(members, tiers).filter(canVote);
  // A suspended party stays on a trade agreement's roll: it cannot vote, so the
  // agreement fails, rather than binding a country that never agreed to it.
  const silenced = kind === "free_trade_agreement" ? [...suspended] : [];
  return Array.from(new Set([...legislating, ...background, ...(silenced as CountryId[])]));
}

async function legislatingMembers(
  db: Db,
  organizationId: string,
  players?: CountryId[],
  memberships?: MembershipSnapshot,
  access?: AccessTable,
  preloadedMembers?: OrgMemberId[],
  beforeGovernmentReads?: Promise<void>
): Promise<CountryId[]> {
  const loadMembers = () =>
    preloadedMembers
      ? Promise.resolve(preloadedMembers)
      : getMembersCached(db, organizationId, memberships);
  const [enabled, governed] = await Promise.all([
    players
      ? Promise.resolve(players)
      : Promise.all([
          loadMembers(),
          access ? Promise.resolve(access) : getAllCountryAccess(db),
          suspendedMembers(db, organizationId),
        ]).then(([m, t, suspended]) =>
          playerVotingMembers(m, t).filter((id) => !suspended.has(id))
        ),
    nppGovernedMembers(db, loadMembers, beforeGovernmentReads),
  ]);
  return Array.from(new Set([...enabled, ...governed]));
}

/**
 * International-organizations turn phase.
 *
 * Three sub-resolvers run sequentially against the same DB so each sees the
 * membership changes the prior step committed (e.g. an EU admission enlarges
 * the voter pool for FTA unanimity). They do not run concurrently.
 *
 *   1. Resolve expired membership proposals (unanimous current members).
 *   2. Resolve expired legislation: FTAs activate when every named party
 *      voted yes; non-party org members are not bound and do not vote.
 *   3. Resolve expired leadership elections: simple majority; ties leave the
 *      seat unchanged.
 */
export async function processInternationalOrganizationsTurn(
  db: Db,
  currentTurn: number,
  options?: { beforeGovernmentReads?: Promise<void> }
): Promise<{
  organizationsFounded: number;
  proposalsResolved: number;
  legislationResolved: number;
  electionsResolved: number;
  sanctionsExpired: number;
  directivesExpired: number;
  jointStatementsExpired: number;
  agencyFundingExpired: number;
  duesCharged: number;
  tributeCharged: number;
  autonomousVotesCast: number;
  backgroundVotesCast: number;
  closeTimeBallotsCast?: number;
}> {
  return withSettlementReadSnapshot(() =>
    processOrganizations(db, currentTurn, options?.beforeGovernmentReads)
  );
}

async function processOrganizations(
  db: Db,
  currentTurn: number,
  beforeGovernmentReads?: Promise<void>
) {
  const openingWork = [
    reconcileEuropeanTreatyLive(db, currentTurn).then(() => foundDueOrganizations(db, currentTurn)),
    loadOrganizationCashContext(db, currentTurn),
    loadCountryTiers(db),
    loadMembershipsSnapshot(db),
    getAllCountryAccess(db),
  ] as const;
  const [organizationsFounded, cashContext, tiers, memberships, access] = await Promise.all(
    openingWork
  ).catch(async (error: unknown) => {
    await Promise.allSettled(openingWork);
    throw error;
  });
  const autonomousMembers = memberships.hasRows
    ? new Map(
        [...memberships.byOrg].map(([orgId, list]) => [
          orgId,
          list.filter((id): id is CountryId => id in COUNTRY_CONFIGS),
        ])
      )
    : undefined;
  const [autonomousVotesCast, backgroundVotesCast] = await Promise.all([
    castAutonomousOrgVotes(db, currentTurn, autonomousMembers),
    castBackgroundOrgVotes(
      db,
      currentTurn,
      tiers,
      memberships.hasRows ? memberships.rows : undefined
    ),
  ]);
  const proposalsResolved = await resolveExpiredMembershipProposals(
    db,
    currentTurn,
    memberships,
    access
  );
  const earlyPayers =
    !memberships.dirty && memberships.rows.length > 0
      ? [...new Set(memberships.rows.map((m) => m.countryId as CountryId))]
      : [];
  const earlyGdpPromise =
    earlyPayers.length > 0 && cashContext?.preset
      ? loadUsdGdpByCountry(
          db,
          earlyPayers,
          resolvePresetIdFromGameState({ preset: cashContext.preset })
        )
      : undefined;
  void earlyGdpPromise?.catch(() => undefined);
  const legislationResolved = await resolveExpiredOrganizationLegislation(
    db,
    currentTurn,
    cashContext,
    tiers,
    memberships,
    access,
    beforeGovernmentReads
  );
  await reconcileAutonomousWarEntryBills(db);
  const resolutions = [
    resolveExpiredLeadershipElections(
      db,
      currentTurn,
      tiers,
      memberships,
      access,
      beforeGovernmentReads
    ),
    expireActiveLegislation(db, currentTurn),
  ] as const;
  const [electionsResolved, expiries] = await Promise.all(resolutions).catch(
    async (error: unknown) => {
      await Promise.allSettled(resolutions);
      throw error;
    }
  );
  const { duesCharged, tributeCharged } = await chargeAllOrganizationContributions(
    db,
    cashContext,
    memberships,
    access,
    earlyGdpPromise
  );
  return {
    organizationsFounded,
    proposalsResolved,
    legislationResolved,
    electionsResolved,
    ...expiries,
    duesCharged,
    tributeCharged,
    autonomousVotesCast,
    backgroundVotesCast,
  };
}

/**
 * Auto-found built-in orgs whose foundedYear has been reached in a game that
 * started BEFORE that year (orgs with foundedYear <= preset start were seeded
 * at reset). The vacant leadership row is the "already founded" marker, so
 * this is idempotent. Orgs found EMPTY - membership is never automatic; the
 * first applicants use the empty-org accession waiver (orgVoteExempt).
 * Broadcasts a founding news event to every player-enabled country.
 */
export async function foundDueOrganizations(db: Db, currentTurn: number): Promise<number> {
  const { liveYear, preset, europeanIntegration } = await loadOrgFoundingContext(db);
  if (liveYear == null) return 0; // era-awareness unavailable (legacy rows)
  const startingYear = getStartingYearForPreset(preset);
  const leadershipCol = await getOrganizationLeadershipCollection(db);
  const european =
    europeanIntegration ??
    (await ensureEuropeanIntegrationState(
      db,
      preset,
      (await organizationMembershipsCollection<Document>(db).countDocuments({
        organizationId: "EU",
      })) > 0
    ));

  const due = INTERNATIONAL_ORGANIZATION_ORDER.map((id) =>
    withEuropeanInstitution(INTERNATIONAL_ORGANIZATIONS[id], european)
  ).filter(
    (def) =>
      def.foundedYear != null &&
      def.foundedYear > startingYear &&
      liveYear >= def.foundedYear &&
      (def.dissolvedYear == null || liveYear < def.dissolvedYear)
  );
  if (due.length === 0) return 0;
  const existing = await leadershipCol
    .find(
      { organizationId: { $in: due.map((def) => def.id) } },
      { projection: { organizationId: 1 } }
    )
    .toArray();
  const alreadyFounded = new Set(existing.map((row) => row.organizationId));
  const missing = due.filter((def) => !alreadyFounded.has(def.id));
  if (missing.length === 0) return 0;
  const countries = await countryGameStatesCollection<{ _id: CountryId }>(db)
    .find({ enabledForPlayers: true }, { projection: { _id: 1 } })
    .toArray();
  await leadershipCol.insertMany(
    missing.map((def) => ({
      _id: new ObjectId(),
      organizationId: def.id,
      holderCharacterId: null,
      holderCharacterName: null,
      holderCountryId: null,
      electedAt: null,
      electedOnTurn: null,
      termEndsOnTurn: null,
      updatedAt: new Date(),
    }))
  );
  const foundingHistory: AnyBulkWriteOperation<CountryHistoryEvent>[] = [];

  for (const def of missing) {
    const id = def.id;
    for (const c of countries) {
      foundingHistory.push({
        insertOne: {
          document: {
            _id: new ObjectId(),
            countryId: c._id,
            turn: currentTurn,
            timestamp: new Date(),
            eventType: "international_relations",
            title: `${def.name} has been founded. Countries may now apply for membership.`,
            details: { organizationId: id, foundedYear: def.foundedYear },
          },
        },
      });
    }
  }
  if (foundingHistory.length > 0) {
    const historyCol = await getCountryHistoryCollection(db);
    await historyCol.bulkWrite(foundingHistory);
  }
  return missing.length;
}

type ContributionCohort = {
  organizationId: string;
  duesPayers: CountryId[];
  tributePayers: OrgMemberId[];
  tributeRate: number;
};

type ContributionTarget = {
  pendingMoneyMoveReceipt?: unknown;
  pendingSettlementProjection?: unknown;
};

interface ContributionBatchResult {
  settledCountries: CountryId[];
  duesOrgs: string[];
  tributeOrgs: string[];
}

class ContributionBatchConflict extends Error {}

async function settleFundedContributionBatch(
  db: Db,
  context: OrganizationCashContext,
  cohorts: readonly ContributionCohort[],
  gdpByCountry: ReadonlyMap<CountryId, number>,
  tributeGdp: ReadonlyMap<OrgMemberId, number>
): Promise<ContributionBatchResult> {
  const empty: ContributionBatchResult = { settledCountries: [], duesOrgs: [], tributeOrgs: [] };
  const now = new Date();
  const orgIds = cohorts.map(({ organizationId }) => organizationId);
  const payerIds = [
    ...new Set(
      cohorts.flatMap(({ duesPayers, tributePayers }) => [...duesPayers, ...tributePayers])
    ),
  ] as CountryId[];
  const attempt = () =>
    withSessionDb(db, async (db) => {
      const state = await gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { resetWorldId: 1, worldEpochId: 1 } }
      );
      const worldId = String(state?.resetWorldId ?? state?.worldEpochId ?? "legacy");
      const proofKey = `turn-value:${worldId}:organization-contributions:${context.turn}`;
      const receipts = bankMoneyMovesCollection<{
        _id: string;
        status?: string;
        result?: ContributionBatchResult;
      }>(db);
      const receiptKeys = (kind: "dues" | "tribute", org: string) => [
        `organization-${kind}:${context.turn}:${org}:batch`,
        `turn-value:${worldId}:${organizationContributionPhase(kind, org)}:${context.turn}`,
      ];
      const memberKey = (kind: "dues" | "tribute", org: string, payer: string) =>
        `organization-${kind}:${context.turn}:${org}:${payer}`;
      const keys = cohorts.flatMap(({ organizationId, duesPayers, tributePayers }) => [
        ...receiptKeys("dues", organizationId),
        ...receiptKeys("tribute", organizationId),
        ...duesPayers.map((payer) => memberKey("dues", organizationId, payer)),
        ...tributePayers.map((payer) => memberKey("tribute", organizationId, payer)),
      ]);
      const prior = new Map(
        (
          await receipts
            .find({ _id: { $in: [proofKey, ...keys] } }, { projection: { status: 1, result: 1 } })
            .toArray()
        ).map((row) => [row._id, row])
      );
      const proof = prior.get(proofKey);
      if (proof) {
        if (proof.status !== "applied" || !proof.result)
          throw new Error("Organization contribution proof requires reconciliation");
        return proof.result;
      }

      const budgets = await federalBudgetCollection<FederalBudget & ContributionTarget>(db)
        .find(
          { countryId: { $in: payerIds } },
          {
            projection: {
              countryId: 1,
              treasuryCashLocal: 1,
              pendingMoneyMoveReceipt: 1,
              pendingSettlementProjection: 1,
            },
          }
        )
        .toArray();
      const resetTargets = context.resetTreasuryTargets;
      const resetTreasuryIds = resetTargets
        ? payerIds.filter((countryId) => resetTargets.has(countryId))
        : [];
      const resetTreasuries =
        resetTreasuryIds.length > 0 && resetTargets
          ? await resetNationalTreasuriesCollection<
              ResetNationalTreasurySnapshot & ContributionTarget
            >(db)
              .find(
                {
                  worldId: resetTargets.get(resetTreasuryIds[0]!)!.worldId,
                  _id: { $in: resetTreasuryIds as ResetNationalTreasurySnapshot["_id"][] },
                },
                {
                  projection: {
                    _id: 1,
                    worldId: 1,
                    countryId: 1,
                    cash: 1,
                    pendingMoneyMoveReceipt: 1,
                    pendingSettlementProjection: 1,
                  },
                }
              )
              .toArray()
          : [];
      const resetTreasuryByCountry = new Map(
        resetTreasuries.map((row) => [row.countryId ?? row._id, row])
      );
      const funds = await organizationFundsCollection<OrganizationFund & ContributionTarget>(db)
        .find(
          { organizationId: { $in: orgIds } },
          {
            projection: {
              organizationId: 1,
              balanceLocal: 1,
              duesRateAnnual: 1,
              currencyCountryId: 1,
              pendingMoneyMoveReceipt: 1,
              pendingSettlementProjection: 1,
            },
          }
        )
        .toArray();
      const budgetByCountry = new Map(budgets.map((row) => [row.countryId, row]));
      const fundByOrg = new Map(funds.map((fund) => [fund.organizationId, fund]));
      const missingCurrency = orgIds.filter((org) => !fundByOrg.get(org)?.currencyCountryId);
      const definitions = await loadOrganizationDefsById(db, missingCurrency);
      const founders = new Map(
        [...definitions].flatMap(([org, definition]) => {
          const founder = definition.foundingMembers[0] as CountryId | undefined;
          return founder ? [[org, founder] as const] : [];
        })
      );
      const fundTerms = new Map(
        orgIds.map((org) => {
          const fund = fundByOrg.get(org);
          return [
            org,
            {
              duesRateAnnual: fund?.duesRateAnnual ?? DEFAULT_ORG_DUES_RATE_ANNUAL,
              currencyCountryId: organizationFundCountry(org, fund?.currencyCountryId, founders),
            },
          ];
        })
      );
      const excluded = new Set<string>();
      for (const { organizationId, duesPayers, tributePayers } of cohorts) {
        // An aggregate receipt can own any member of its cohort.
        if (
          [...receiptKeys("dues", organizationId), ...receiptKeys("tribute", organizationId)].some(
            (key) => prior.has(key)
          ) ||
          fundByOrg.get(organizationId)?.pendingMoneyMoveReceipt ||
          fundByOrg.get(organizationId)?.pendingSettlementProjection
        ) {
          for (const payer of [...duesPayers, ...tributePayers]) excluded.add(payer);
        }
        for (const payer of duesPayers)
          if (prior.has(memberKey("dues", organizationId, payer))) excluded.add(payer);
        for (const payer of tributePayers)
          if (prior.has(memberKey("tribute", organizationId, payer))) excluded.add(payer);
      }
      const quoted = cohorts.flatMap(
        ({ organizationId, duesPayers, tributePayers, tributeRate }) => {
          const { duesRateAnnual, currencyCountryId } = fundTerms.get(organizationId)!;
          return [
            ...duesPayers.flatMap((countryId) => {
              if (excluded.has(countryId) || !budgetByCountry.has(countryId)) return [];
              const due = duesInTreasuryCurrency(
                { countryId, gdpUsd: (gdpByCountry.get(countryId) ?? 0) * GDP_MILLIONS_TO_USD },
                duesRateAnnual,
                context.preset
              );
              return due > 0
                ? [
                    {
                      organizationId,
                      countryId,
                      kind: "dues" as const,
                      move: organizationContributionMove(
                        context,
                        "dues",
                        organizationId,
                        countryId,
                        currencyCountryId,
                        due
                      ),
                    },
                  ]
                : [];
            }),
            ...tributePayers.flatMap((payer) => {
              const countryId = payer as CountryId;
              if (excluded.has(countryId) || !budgetByCountry.has(countryId)) return [];
              const move = quoteFundedOrganizationTribute(
                context,
                organizationId,
                countryId,
                currencyCountryId,
                tributeGdp.get(payer) ?? 0,
                tributeRate
              );
              return move ? [{ organizationId, countryId, kind: "tribute" as const, move }] : [];
            }),
          ];
        }
      );
      const debitByCountry = new Map<CountryId, number>();
      for (const { countryId, move } of quoted) {
        debitByCountry.set(countryId, (debitByCountry.get(countryId) ?? 0) + move.source.amount);
      }
      const affordable = new Set(
        [...debitByCountry].flatMap(([countryId, amount]) => {
          const row = budgetByCountry.get(countryId)!;
          const resetRow = resetTreasuryByCountry.get(countryId as never);
          const cash = resetRow ? resetRow.cash : (row.treasuryCashLocal ?? 0);
          const cashPending = resetRow
            ? resetRow.pendingMoneyMoveReceipt || resetRow.pendingSettlementProjection
            : row.pendingMoneyMoveReceipt || row.pendingSettlementProjection;
          return cash >= amount && cashDeltaIsRepresented(cash, -amount) && !cashPending
            ? [countryId]
            : [];
        })
      );
      const settled = quoted.filter(({ countryId }) => affordable.has(countryId));
      const settledCountries = payerIds.filter(
        (countryId) =>
          affordable.has(countryId) || (!excluded.has(countryId) && !debitByCountry.has(countryId))
      );
      if (!settled.length) return { ...empty, settledCountries };
      const creditByOrg = new Map<string, number>();
      const duesByOrg = new Map<string, number>();
      const tributeOrgs = new Set<string>();
      for (const { organizationId, kind, move } of settled) {
        const amount = move.destination.amount;
        if (!(amount > 0) || !Number.isFinite(amount))
          throw new ContributionBatchConflict(
            "Organization cash credit is outside the supported range"
          );
        if (kind === "dues")
          duesByOrg.set(organizationId, (duesByOrg.get(organizationId) ?? 0) + amount);
        else tributeOrgs.add(organizationId);
        creditByOrg.set(organizationId, (creditByOrg.get(organizationId) ?? 0) + amount);
      }
      const duesOrgs = [...duesByOrg].flatMap(([organizationId, total]) =>
        Math.round(total * 100) > 0 ? [organizationId] : []
      );
      for (const [organizationId, amount] of creditByOrg) {
        if (!cashDeltaIsRepresented(fundByOrg.get(organizationId)?.balanceLocal ?? 0, amount))
          throw new ContributionBatchConflict(
            "Organization cash credit is outside the supported range"
          );
      }
      const pendingGuards = {
        pendingMoneyMoveReceipt: { $exists: false },
        pendingSettlementProjection: { $exists: false },
      } as const;
      const resetDebitOps: AnyBulkWriteOperation<ResetNationalTreasurySnapshot>[] = [];
      const budgetDebitOps: AnyBulkWriteOperation<FederalBudget>[] = [];
      for (const countryId of affordable) {
        const amount = debitByCountry.get(countryId)!;
        const resetTarget = resetTargets?.get(countryId);
        if (resetTarget) {
          resetDebitOps.push({
            updateOne: {
              filter: {
                _id: resetTarget.filter._id as ResetNationalTreasurySnapshot["_id"],
                worldId: resetTarget.worldId,
                cash: { $gte: amount },
                ...pendingGuards,
              },
              update: {
                $inc: { cash: -amount, moneyMoveRevision: 1 },
              },
            },
          });
        } else {
          budgetDebitOps.push({
            updateOne: {
              filter: {
                _id: budgetByCountry.get(countryId)!._id,
                treasuryCashLocal: { $gte: amount },
                ...pendingGuards,
              },
              update: {
                $inc: {
                  treasuryCashLocal: -amount,
                  treasuryBalance: -amount,
                  moneyMoveRevision: 1,
                },
                $set: { updatedAt: now },
              },
            },
          });
        }
      }
      if (resetDebitOps.length) {
        const resetDebits = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(
          db
        ).bulkWrite(resetDebitOps, { ordered: false });
        if (resetDebits.matchedCount !== resetDebitOps.length)
          throw new ContributionBatchConflict("Organization reset treasuries changed");
      }
      if (budgetDebitOps.length) {
        const debits = await federalBudgetCollection(db).bulkWrite(budgetDebitOps, {
          ordered: false,
        });
        if (debits.matchedCount !== budgetDebitOps.length)
          throw new ContributionBatchConflict("Organization treasuries changed");
      }
      const credits = await organizationFundsCollection(db).bulkWrite(
        [...creditByOrg].map(([organizationId, amount]) => {
          const fund = fundByOrg.get(organizationId);
          return {
            updateOne: {
              filter: {
                organizationId,
                ...(fund ? { _id: fund._id, ...pendingGuards } : {}),
              },
              update: {
                $inc: { balanceLocal: amount, moneyMoveRevision: 1 },
                $set: { updatedAt: now },
                $setOnInsert: fundTerms.get(organizationId)!,
              },
              upsert: !fund,
            },
          };
        }),
        { ordered: false }
      );
      if (credits.matchedCount + credits.upsertedCount !== creditByOrg.size)
        throw new ContributionBatchConflict("Organization funds changed");

      const moves = settled.map(({ move }) => move);
      const inserts = fundedContributionInserts(moves, context);
      if (inserts.length) await ledgerEntriesCollection<Document>(db).insertMany(inserts);
      const result = { settledCountries, duesOrgs, tributeOrgs: [...tributeOrgs] };
      const aliases = moves.map((move) => ({
        _id: move.key,
        kind: move.kind,
        transitionKind: move.kind,
        turn: context.turn,
        status: "applied",
        currency: move.source.currencyCode,
        createdAt: now,
        completedAt: now,
        projectionsCompletedAt: now,
        legs: (
          [
            ["debit", move.source],
            ["credit", move.destination],
          ] as const
        ).map(([kind, leg]) => ({
          kind,
          collection: leg.collection,
          filter: leg.filter,
          path: leg.path,
          amount: leg.amount,
          valuation: { currencyCode: leg.currencyCode, localPerAnchor: leg.localPerAnchor },
          note: "Settled atomically with the organization contribution batch",
          applied: true,
        })),
        projections: [],
        event: { kind: "monetary.executed", command: move.command, amount: move.source.amount },
      }));
      await bankMoneyMovesCollection<Document & { _id: string }>(db).insertMany([
        ...aliases,
        {
          _id: proofKey,
          kind: "turn-value-settlement",
          phase: "organization-contributions",
          status: "applied",
          turn: context.turn,
          worldId,
          result,
          currency: "MULTI",
          legs: [],
          projections: [],
          createdAt: now,
        },
      ]);
      return result;
    });
  try {
    return await attempt();
  } catch (error) {
    if (error instanceof ContributionBatchConflict) return empty;
    if (!isDuplicateKeyError(error)) throw error;
    // Reload once so a concurrent commit can supply its proof or exclude its claims.
    try {
      return await attempt();
    } catch (retryError) {
      if (retryError instanceof ContributionBatchConflict) return empty;
      throw retryError;
    }
  }
}

/**
 * Charge every organisation's per-turn contributions into its fund.
 *
 * The roll splits in two. Voting members pay the dues rate they themselves
 * voted; everyone else pays fixed tribute. The two sets are complements of one
 * predicate, so no member is billed twice and none escapes both.
 *
 * The access table is loaded once and passed down: both predicates read it, and
 * resolving it per organisation would fan out to two round-trips per org every
 * turn.
 */
async function chargeAllOrganizationContributions(
  db: Db,
  cashContext: OrganizationCashContext | null,
  preloadedMemberships?: MembershipSnapshot,
  preloadedAccess?: AccessTable,
  preloadedGdp?: Promise<Map<CountryId, number>>
): Promise<{ duesCharged: number; tributeCharged: number }> {
  const [memberships, access] = await Promise.all([
    preloadedMemberships && !preloadedMemberships.dirty
      ? Promise.resolve(preloadedMemberships.rows)
      : (await getOrganizationMembershipsCollection(db))
          .find({}, { projection: { _id: 0, countryId: 1, organizationId: 1 } })
          .toArray(),
    preloadedAccess ? Promise.resolve(preloadedAccess) : getAllCountryAccess(db),
  ]);
  if (memberships.length === 0) return { duesCharged: 0, tributeCharged: 0 };
  const orgIds = new Set<string>();
  const votersByOrg = new Map<string, CountryId[]>();
  const nonVotersByOrg = new Map<string, OrgMemberId[]>();
  const allPayers = new Set<CountryId>();
  for (const m of memberships) {
    orgIds.add(m.organizationId);
    if (access[m.countryId as CountryId]?.enabledForPlayers === true) {
      const list = votersByOrg.get(m.organizationId) ?? [];
      list.push(m.countryId as CountryId);
      votersByOrg.set(m.organizationId, list);
    } else {
      const list = nonVotersByOrg.get(m.organizationId) ?? [];
      list.push(m.countryId);
      nonVotersByOrg.set(m.organizationId, list);
    }
    allPayers.add(m.countryId as CountryId);
  }

  const preset = cashContext?.preset ?? (await loadWorldPreset(db));
  const gdpByCountryPromise =
    preloadedGdp ??
    loadUsdGdpByCountry(db, [...allPayers], resolvePresetIdFromGameState({ preset }));
  const cohorts = [...orgIds].map((organizationId): ContributionCohort => {
    const tributeRate = orgTributeRateAnnual(organizationId, preset);
    const voters = votersByOrg.get(organizationId) ?? [];
    const others = nonVotersByOrg.get(organizationId) ?? [];
    return {
      organizationId,
      duesPayers: tributeRate > 0 ? voters : [...voters, ...(others as CountryId[])],
      tributePayers: tributeRate > 0 ? others : [],
      tributeRate,
    };
  });
  const funded = cashContext?.treasuryCashLedgerEnabled === true;
  const gdpByCountry = await gdpByCountryPromise;
  const tributePayers = [...new Set(cohorts.flatMap((cohort) => cohort.tributePayers))];
  const tributeGdp = funded
    ? await loadGdpUsdMillionsByEntity(db, tributePayers, preset, gdpByCountry)
    : new Map<OrgMemberId, number>();
  const batch = funded
    ? await settleFundedContributionBatch(db, cashContext, cohorts, gdpByCountry, tributeGdp)
    : { settledCountries: [], duesOrgs: [], tributeOrgs: [] };
  const settledCountries = new Set<string>(batch.settledCountries);
  const duesOrgs = new Set(batch.duesOrgs);
  const tributeOrgs = new Set(batch.tributeOrgs);
  const budgetQueue = new KeyedQueue();
  await runInLanes(
    cohorts,
    4,
    async ({ organizationId, duesPayers, tributePayers, tributeRate }) => {
      const dues = duesPayers.filter((payer) => !settledCountries.has(payer));
      const tribute = tributePayers.filter((payer) => !settledCountries.has(payer));
      if (!dues.length && !tribute.length) return;
      const budgetKeys = [...dues, ...tribute].map((payer) => `federalBudget:${payer}`);
      await budgetQueue.run(budgetKeys, async () => {
        if (dues.length) {
          const paid = await chargeOrganizationDues(
            db,
            organizationId,
            dues.map((countryId) => ({
              countryId,
              gdpUsd: (gdpByCountry.get(countryId) ?? 0) * GDP_MILLIONS_TO_USD,
            })),
            { context: cashContext }
          );
          if (paid > 0) duesOrgs.add(organizationId);
        }
        if (tributeRate > 0 && tribute.length) {
          const paid = await chargeOrganizationTribute(db, organizationId, access, {
            context: cashContext,
            ...(funded ? { payers: tribute, gdpByEntity: tributeGdp } : {}),
          });
          if (paid.collectedLocal > 0) tributeOrgs.add(organizationId);
        }
      });
    }
  );
  return { duesCharged: duesOrgs.size, tributeCharged: tributeOrgs.size };
}

async function expireActiveLegislation(db: Db, currentTurn: number) {
  const col = await getOrganizationLegislationCollection(db);
  const due = { $lte: currentTurn };
  const expired = await col
    .find({
      status: "active",
      $or: [
        { type: "sanctions", sanctionsExpiresOnTurn: due },
        { type: "directive", directiveExpiresOnTurn: due },
        { type: "joint_statement", jointStatementExpiresOnTurn: due },
        { type: "fund_agency", agencyExpiresOnTurn: due },
        { type: "suspend_member", suspensionExpiresOnTurn: due },
      ],
    })
    .toArray();
  const sanctions = expired.filter((resolution) => resolution.type === "sanctions");
  if (sanctions.length) {
    await tradeEmbargoesCollection(db).deleteMany({
      origin: "organization",
      sourceResolutionId: { $in: sanctions.map((resolution) => resolution._id) },
    });
  }
  const suspensions = expired.filter((resolution) => resolution.type === "suspend_member");
  if (suspensions.length) {
    await orgComplianceCollection<OrgComplianceDoc>(db).deleteMany({
      _id: {
        $in: suspensions.map((item) => `${item.organizationId}:${item.suspendedCountryId}`),
      },
    });
  }
  if (expired.length) {
    const terminatedAt = new Date();
    await col.bulkWrite([
      {
        updateMany: {
          filter: { _id: { $in: expired.map((resolution) => resolution._id) }, status: "active" },
          update: { $set: { status: "terminated", terminatedAt } },
        },
      },
    ]);
    for (const resolution of expired) await captureDiplomaticExpiry(db, currentTurn, resolution);
  }
  return {
    sanctionsExpired: sanctions.length,
    directivesExpired: expired.filter((resolution) => resolution.type === "directive").length,
    jointStatementsExpired: expired.filter((resolution) => resolution.type === "joint_statement")
      .length,
    agencyFundingExpired: expired.filter((resolution) => resolution.type === "fund_agency").length,
  };
}

async function resolveExpiredMembershipProposals(
  db: Db,
  currentTurn: number,
  memberships?: MembershipSnapshot,
  preloadedAccess?: AccessTable
): Promise<number> {
  const col = await getOrganizationProposalsCollection(db);
  const expired = await col
    .find({ status: "pending", closesOnTurn: { $lte: currentTurn } })
    .toArray();

  let access = preloadedAccess;
  let resolved = 0;
  const now = new Date();
  const proposalQueue = new KeyedQueue();

  await runInLanes(expired, 4, async (proposal) => {
    await proposalQueue.run(
      [`organization:${proposal.organizationId}`, `country:${proposal.proposingCountryId}`],
      async () => {
        try {
          const proposingCountryId = proposal.proposingCountryId as CountryId;

          if (proposal.orgVoteExempt) {
            await resolveJoinApplication(db, proposal._id, currentTurn);
            invalidateMembershipsOrg(memberships, proposal.organizationId);
            resolved++;
            return;
          }

          const members = await getMembersCached(db, proposal.organizationId, memberships);
          access ??= await getAllCountryAccess(db);
          const suspended = await suspendedMembers(db, proposal.organizationId);
          const voters = playerVotingMembers(members, access).filter(
            (id) => id !== proposingCountryId && !suspended.has(id)
          );

          await fillSilentBallots(
            db,
            [proposal],
            () => voters,
            () => proposingCountryId,
            async (item, vote) => upsertPendingOrganizationVote(col, item._id, vote),
            currentTurn
          );
          const uniqueVotes = dedupeOrganizationVotes(proposal.votes as ProposalVoteRecord[]);

          let approved = false;
          if (voters.length === 0) {
            approved = members.includes(proposingCountryId);
          } else {
            const yesVoters = new Set<string>(
              uniqueVotes
                .filter((v: ProposalVoteRecord) => v.vote === "yes")
                .map((v: ProposalVoteRecord) => v.countryId)
            );
            const yes = voters.filter((c: string) => yesVoters.has(c)).length;
            approved = ballotPasses("membership_proposal", voters.length, yes);
          }

          if (proposal.domesticBillId) {
            await col.updateOne({ _id: proposal._id }, { $set: { orgApproved: approved } });
            await resolveJoinApplication(db, proposal._id, currentTurn);
            invalidateMembershipsOrg(memberships, proposal.organizationId);
            resolved++;
            return;
          }

          if (approved) {
            await admitMember(db, proposal.organizationId, proposingCountryId, currentTurn);
            invalidateMembershipsOrg(memberships, proposal.organizationId);
            await col.updateOne(
              { _id: proposal._id },
              {
                $set: {
                  status: "approved",
                  resolvedAt: now,
                  resolvedOnTurn: currentTurn,
                },
              }
            );
            await recordOrgHistoryEvent(
              db,
              proposingCountryId,
              currentTurn,
              `${countryName(proposingCountryId)} admitted to ${proposal.organizationId}.`,
              { organizationId: proposal.organizationId }
            );
          } else {
            await col.updateOne(
              { _id: proposal._id },
              {
                $set: {
                  status: voters.length === 0 ? "expired" : "rejected",
                  resolvedAt: now,
                  resolvedOnTurn: currentTurn,
                },
              }
            );
            await recordOrgHistoryEvent(
              db,
              proposingCountryId,
              currentTurn,
              `${countryName(proposingCountryId)}'s application to ${proposal.organizationId} was rejected.`,
              { organizationId: proposal.organizationId }
            );
          }
          resolved++;
        } catch (error) {
          logger.error("internationalOrganizationsPhase", "Membership proposal failed", error, {
            proposalId: String(proposal._id),
          });
        }
      }
    );
  });

  // Poll still-pending parallel joins so a linked Join-bill pass/fail is acted on.
  const pendingJoins = await col
    .find({ status: "pending", domesticBillId: { $exists: true } })
    .toArray();
  const joinQueue = new KeyedQueue();
  await runInLanes(pendingJoins, 4, async (proposal) => {
    if (!proposal.domesticBillId) return;
    await joinQueue.run(
      [`organization:${proposal.organizationId}`, `bill:${proposal.domesticBillId}`],
      async () => {
        try {
          await resolveJoinApplication(db, proposal._id, currentTurn);
          invalidateMembershipsOrg(memberships, proposal.organizationId);
        } catch (error) {
          logger.error("internationalOrganizationsPhase", "Join application failed", error, {
            proposalId: String(proposal._id),
          });
        }
      }
    );
  });

  return resolved;
}

async function resolveExpiredOrganizationLegislation(
  db: Db,
  currentTurn: number,
  cashContext: OrganizationCashContext | null,
  tiers?: CountryTierSnapshot,
  memberships?: MembershipSnapshot,
  access?: AccessTable,
  beforeGovernmentReads?: Promise<void>
): Promise<number> {
  const col = await getOrganizationLegislationCollection(db);
  const expired = await col
    .find({ status: "pending", closesOnTurn: { $lte: currentTurn } })
    .toArray();
  if (expired.length === 0) return 0;
  const foundingContext = expired.some((row) => row.organizationId === "EU")
    ? await loadOrgFoundingContext(db)
    : {};

  let resolved = 0;
  const now = new Date();
  let organizationWarPlanningContext: Promise<OrganizationWarPlanningContext> | undefined;
  const ballotRosters = new Map<string, CountryId[]>();

  for (const item of expired) {
    try {
      const resolveItem = async (db: Db, item: OrganizationLegislation): Promise<void> => {
        const col = await getOrganizationLegislationCollection(db);
        const parties = (item.parties as OrgMemberId[] | undefined) ?? [];
        // War/join-conflict votes seat player-enabled members only (silence would veto);
        // other resolutions also seat the modelled NPP bloc. Only the ballot is narrowed.
        const rosterKind = ballotIsPlayerOnly(item.type)
          ? "player"
          : backgroundVotesOn(item.type)
            ? "background"
            : "legislating";
        const rosterKey = `${item.organizationId}:${rosterKind}`;
        let members = ballotRosters.get(rosterKey);
        if (!members) {
          members = await ballotVotingMembers(
            db,
            item.organizationId,
            item.type,
            tiers,
            memberships,
            access,
            beforeGovernmentReads
          );
          ballotRosters.set(rosterKey, members);
        }
        const voterSet = new Set<string>(members);
        const votingParties = parties.filter((p): p is CountryId => voterSet.has(p));
        // Close-time ballots (active mode): fill a silent autonomy-active voter
        // before the tally. An FTA is voted by its parties, any other resolution by
        // the whole voting roll - the same split resolutionPasses applies.
        await fillSilentBallots(
          db,
          [item],
          () => (item.type === "free_trade_agreement" ? votingParties : members),
          () => null,
          async (doc, vote) => upsertPendingOrganizationVote(col, doc._id, vote),
          currentTurn
        );
        const uniqueVotes = dedupeOrganizationVotes(item.votes as ProposalVoteRecord[]);
        // Real P5 Security Council permanent members (human and full-sim AI/NPP alike)
        // hold binding hard vetoes on UN resolutions.
        const permanentMembers = item.organizationId === "UN" ? [...UN_SECURITY_COUNCIL_P5] : [];
        const approved = resolutionPasses({
          type: item.type,
          members,
          parties: votingParties,
          votes: uniqueVotes,
          permanentMembers,
        });

        if (approved) {
          const sanctionsExpiresOnTurn =
            item.type === "sanctions" ? currentTurn + SANCTIONS_DURATION_TURNS : undefined;
          const directiveExpiresOnTurn =
            item.type === "directive"
              ? currentTurn + directiveDurationTurns(item.directiveKey)
              : undefined;
          const jointStatementExpiresOnTurn =
            item.type === "joint_statement"
              ? currentTurn + JOINT_STATEMENT_DURATION_TURNS
              : undefined;
          const agencyExpiresOnTurn =
            item.type === "fund_agency" ? currentTurn + AGENCY_FUNDING_DURATION_TURNS : undefined;
          const suspensionExpiresOnTurn =
            item.type === "suspend_member" ? currentTurn + MEMBER_SUSPENSION_TURNS : undefined;
          const activation = {
            status: "active" as const,
            enactedAt: now,
            enactedOnTurn: currentTurn,
            ...(sanctionsExpiresOnTurn !== undefined ? { sanctionsExpiresOnTurn } : {}),
            ...(directiveExpiresOnTurn !== undefined ? { directiveExpiresOnTurn } : {}),
            ...(jointStatementExpiresOnTurn !== undefined ? { jointStatementExpiresOnTurn } : {}),
            ...(agencyExpiresOnTurn !== undefined ? { agencyExpiresOnTurn } : {}),
            ...(suspensionExpiresOnTurn !== undefined ? { suspensionExpiresOnTurn } : {}),
          };
          // War declarations retain their resumable fan-out; other effects commit with activation.
          if (item.type !== "declare_war") {
            await col.updateOne({ _id: item._id }, { $set: activation });
          }
          // Resolution effects land on countries the game models; a macro-tier
          // member has no economy or metrics for a sanction or an aid package to
          // touch.
          // Effects land on every member the game models, voting or not - a client
          // state is still bound by its bloc's sanctions.
          const effectMembers = (
            await getMembersCached(db, item.organizationId, memberships)
          ).filter((m): m is CountryId => m in COUNTRY_CONFIGS);
          const legislating =
            item.type === "join_conflict"
              ? await legislatingMembers(
                  db,
                  item.organizationId,
                  undefined,
                  memberships,
                  access,
                  undefined,
                  beforeGovernmentReads
                )
              : members;
          const warPlanningContext =
            item.type === "declare_war"
              ? await (organizationWarPlanningContext ??= loadOrganizationWarPlanningContext(
                  db,
                  currentTurn
                ))
              : undefined;
          const effectApplied = await applyResolutionEffect(
            db,
            item,
            effectMembers,
            currentTurn,
            sanctionsExpiresOnTurn,
            legislating,
            foundingContext,
            cashContext,
            warPlanningContext,
            beforeGovernmentReads
          );
          if (item.type === "declare_war") {
            await col.updateOne(
              { _id: item._id, status: "pending" },
              effectApplied === false
                ? { $set: { status: "expired" } }
                : {
                    $set: {
                      ...activation,
                      status: "terminated",
                      terminatedAt: now,
                    },
                  }
            );
          }
          if (item.type === "free_trade_agreement") {
            const partyNames = parties
              .map((p: string) => COUNTRY_CONFIGS[p as CountryId]?.name ?? p)
              .join(", ");
            // Country history is a player-facing timeline, so it only takes ids the
            // game renders a country page for; a macro party is still bound, it
            // simply has no page to log the ratification on.
            for (const partyCountry of parties.filter(
              (p): p is CountryId => p in COUNTRY_CONFIGS
            )) {
              await recordOrgHistoryEvent(
                db,
                partyCountry,
                currentTurn,
                `${item.organizationId} ratified a free-trade agreement: ${partyNames}.`,
                { organizationId: item.organizationId, legislationId: item._id.toString() }
              );
            }
          }
        } else {
          await col.updateOne(
            { _id: item._id },
            {
              $set: {
                status: "rejected",
                enactedAt: undefined,
                enactedOnTurn: undefined,
              },
            }
          );
          await afterCommit(db, () =>
            captureServerGameEvent({
              db: unboundDb(db),
              turn: currentTurn,
              event: "diplomacy_resolved",
              distinctId: "system:turn-processor",
              insertId: `diplomacy_resolved:${item._id}:${currentTurn}`,
              nationId: item.proposingCountryId,
              properties: {
                proposal_id: item._id.toString(),
                organization_id: item.organizationId,
                action_type: item.type,
                outcome: "rejected",
              },
            }).catch((error) => {
              logger.error(
                "InternationalOrganizations",
                "Organization resolution analytics failed",
                error
              );
            })
          );
          // A resolution that fails leaves the pending list without explanation
          // otherwise, and under a roll-based threshold failing is ordinary. The
          // proposer is the one country guaranteed to have a page to log it on.
          if (item.proposingCountryId in COUNTRY_CONFIGS) {
            await recordOrgHistoryEvent(
              db,
              item.proposingCountryId,
              currentTurn,
              `${item.organizationId} rejected ${item.title}.`,
              { organizationId: item.organizationId, legislationId: item._id.toString() }
            );
          }
        }
      };
      if (item.type === "declare_war") {
        await resolveItem(db, item);
        resolved++;
      } else if (await withPendingOrganizationResolution(db, item, resolveItem)) {
        resolved++;
      }
    } catch (error) {
      logger.error("internationalOrganizationsPhase", "Organization legislation failed", error, {
        legislationId: String(item._id),
      });
    }
  }
  return resolved;
}

async function resolveExpiredLeadershipElections(
  db: Db,
  currentTurn: number,
  tiers?: CountryTierSnapshot,
  memberships?: MembershipSnapshot,
  access?: AccessTable,
  beforeGovernmentReads?: Promise<void>
): Promise<number> {
  const electionsCol = await getOrganizationLeadershipElectionsCollection(db);
  const leadershipCol = await getOrganizationLeadershipCollection(db);
  const expired = await electionsCol
    .find({ status: "pending", closesOnTurn: { $lte: currentTurn } })
    .toArray();
  if (expired.length === 0) return 0;
  const foundingContext = expired.some((row) => row.organizationId === "EU")
    ? await loadOrgFoundingContext(db)
    : {};

  let resolved = 0;
  const now = new Date();

  const membersByOrganization = new Map<string, CountryId[]>();
  const definitions = new Map<string, Awaited<ReturnType<typeof loadOrganizationDef>>>();
  const definitionFor = async (id: string) => {
    if (!definitions.has(id))
      definitions.set(id, await loadOrganizationDef(db, id, foundingContext));
    return definitions.get(id);
  };
  const electionQueue = new KeyedQueue();
  await runInLanes(expired, 4, async (election) => {
    await electionQueue.run([`organization:${election.organizationId}`], async () => {
      try {
        let members = membersByOrganization.get(election.organizationId);
        if (!members) {
          members = await ballotVotingMembers(
            db,
            election.organizationId,
            "leadership_election",
            tiers,
            memberships,
            access,
            beforeGovernmentReads
          );
          membersByOrganization.set(election.organizationId, members);
        }
        await fillSilentBallots(
          db,
          [election],
          () => members,
          (doc) => doc.candidateCountryId,
          async (doc, vote) => upsertPendingOrganizationVote(electionsCol, doc._id, vote),
          currentTurn
        );
        const uniqueVotes = dedupeOrganizationVotes(election.votes as ProposalVoteRecord[]);
        let yes = 0;
        for (const v of uniqueVotes) {
          if (!members.includes(v.countryId)) continue;
          if (v.vote === "yes") yes++;
        }
        const elected = ballotPasses("leadership_election", members.length, yes);

        if (elected) {
          const orgDef = await definitionFor(election.organizationId);
          const termTurns = orgDef?.leadership.termTurns ?? 96;
          await leadershipCol.updateOne(
            { organizationId: election.organizationId },
            {
              $set: {
                holderCharacterId: election.candidateCharacterId,
                holderCharacterName: election.candidateCharacterName,
                holderCountryId: election.candidateCountryId,
                electedAt: now,
                electedOnTurn: currentTurn,
                termEndsOnTurn: currentTurn + termTurns,
                updatedAt: now,
              },
            },
            { upsert: true }
          );
          await electionsCol.updateOne(
            { _id: election._id },
            {
              $set: {
                status: "elected",
                resolvedAt: now,
                resolvedOnTurn: currentTurn,
              },
            }
          );
          await recordOrgHistoryEvent(
            db,
            election.candidateCountryId as CountryId,
            currentTurn,
            `${election.candidateCharacterName} elected ${orgDef?.leadership.title ?? "leader"} of ${election.organizationId}.`,
            { organizationId: election.organizationId, electionId: election._id.toString() }
          );
        } else {
          await electionsCol.updateOne(
            { _id: election._id },
            {
              $set: {
                status: "rejected",
                resolvedAt: now,
                resolvedOnTurn: currentTurn,
              },
            }
          );
          const orgDef = await definitionFor(election.organizationId);
          if (election.candidateCountryId in COUNTRY_CONFIGS) {
            await recordOrgHistoryEvent(
              db,
              election.candidateCountryId as CountryId,
              currentTurn,
              `${election.candidateCharacterName} was not elected ${orgDef?.leadership.title ?? "leader"} of ${election.organizationId}.`,
              { organizationId: election.organizationId, electionId: election._id.toString() }
            );
          }
        }
        resolved++;
      } catch (error) {
        logger.error("internationalOrganizationsPhase", "Leadership election failed", error, {
          electionId: String(election._id),
        });
      }
    });
  });
  return resolved;
}
