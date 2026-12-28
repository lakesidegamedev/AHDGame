import type { Db, ObjectId } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { CommodityType } from "@/lib/constants/commodities";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import type { Crisis, CrisisInteraction, GlobalResponseRole } from "@/lib/db/types/crisis";
import type { EvilKeirConfig, ExternalForeignPolicyController } from "@/lib/db/types/gameState";
import type { FederalBudget } from "@/lib/db/types/budget";
import type {
  OrganizationLeadershipElection,
  OrganizationLegislation,
  OrganizationMembership,
  OrganizationMembershipProposal,
  ProposalVoteRecord,
} from "@/lib/db/types/internationalOrganization";
import type { MilitaryUnit } from "@/lib/db/types/militaryUnit";
import type { NewsPost } from "@/lib/db/types/newsPost";
import type { PeaceOfferDoc } from "@/lib/db/types/peaceOffer";
import type { Tariff } from "@/lib/db/types/tariff";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import type { TradeFlowSnapshot } from "@/lib/db/types/tradeFlowSnapshot";
import type { LivingConflictState } from "@/lib/livingConflict/types";
import { loadCyberResilience } from "@/lib/cyber/resilience";
import type { GoverningAgenda } from "@/lib/nppAutonomy/governingAgenda";
import { NATIONAL_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";
import type { BillStatus } from "@/lib/db/types/legislation";
import { buildActiveNationalBillFilter } from "@/lib/legislature/nationalBillScope";
import type { PersistedForeignPolicyDecision } from "@/lib/nppAutonomy/foreignPolicyShared";
import { billsCollection } from "@/lib/db/repositories/bills";
import type { DiplomaticThreadDoc } from "@/lib/db/types/diplomacy";
import { diplomaticThreadsCollection } from "@/lib/db/repositories/diplomaticThreads";
import {
  detectSanctionsEvasionChannels,
  type SanctionsEvasionChannel,
} from "@/lib/diplomacy/rules/sanctionsEvasion";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { crisisInteractionsCollection } from "@/lib/db/repositories/crisisInteractions";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { livingConflictsCollection } from "@/lib/db/repositories/livingConflicts";
import { militaryUnitsCollection } from "@/lib/db/repositories/militaryUnits";
import { newsPostsCollection } from "@/lib/db/repositories/newsPosts";
import { nppForeignPolicyDecisionsCollection } from "@/lib/db/repositories/nppForeignPolicyDecisions";
import { organizationLeadershipElectionsCollection } from "@/lib/db/repositories/organizationLeadershipElections";
import { organizationLegislationCollection } from "@/lib/db/repositories/organizationLegislation";
import { organizationMembershipProposalsCollection } from "@/lib/db/repositories/organizationMembershipProposals";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { peaceOffersCollection } from "@/lib/db/repositories/peaceOffers";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { tradeFlowSnapshotsCollection } from "@/lib/db/repositories/tradeFlowSnapshots";
import { loadAntagonistDiplomacyBriefSlice } from "./diplomacy";
import { inspectGovernmentHeadOwnership, resolveAntagonistHead } from "./resolveHead";
import {
  isEvilKeirActiveForCountry,
  isEvilKeirTargetedCountry,
  resolveEvilKeirConfig,
} from "./rules/config";
import { loadEuropeanTreatyBrief, type EuropeanTreatyBrief } from "./europeanTreaties";
import {
  summarizeEmergingTheaters,
  type AiCoordinationSummary,
  type AntagonistStrategicGoal,
  type BilateralPostureSummary,
  type EmergingTheaterBrief,
  type PlayerAmbitionSummary,
} from "./rules/diplomacy";
import {
  ANTAGONIST_ROLLING_WINDOW_TURNS,
  countActionsInRollingWindow,
  effectiveDailyActionCap,
  type AntagonistDecisionHistoryEntry,
} from "./rules/guardrails";

const ENERGY_COMMODITIES: readonly CommodityType[] = ["oil", "natural_gas", "coal"];
const BRIEF_NEWS_LIMIT = 8;
const BRIEF_BILL_LIMIT = 10;

export interface AntagonistBrief {
  countryId: CountryId;
  countryName: string;
  currentTurn: number;
  currentYear: number;
  preset: string | null;
  evilKeirConfig: EvilKeirConfig;
  control: {
    isTargeted: boolean;
    isActiveForCountry: boolean;
    isNppGoverned: boolean;
    hasPlayerHead: boolean;
    skipReason: "player-led" | "not-targeted" | "disabled" | null;
    externalForeignPolicyController: ExternalForeignPolicyController | null;
  };
  government: {
    formed: boolean;
    headNppId: string | null;
    headNppName: string | null;
    approvalRating: number | null;
  };
  macro: {
    gdp: number | null;
    debt: number | null;
    debtToGdpRatio: number | null;
    surplus: number | null;
    revenue: number | null;
    spending: number | null;
    energyTrade: Record<string, { exports: number; imports: number; net: number }>;
  };
  military: {
    totalUnits: number;
    readyReserveUnits: number;
    deployedUnits: number;
    averageReadiness: number;
    totalBasePower: number;
  };
  activeWars: Array<{
    id: string;
    name: string;
    status: string;
    sideA: string[];
    sideB: string[];
    ourSide: "A" | "B" | null;
  }>;
  livingConflicts: Array<{
    defKey: string;
    status: string;
    phaseLevel: number;
    intensity: number;
    tracks: Record<string, number>;
  }>;
  openCrisisInteractions: Array<{
    interactionId: string;
    crisisId: string;
    crisisName: string | null;
    role: GlobalResponseRole | null;
    nodeId: string | null;
    options: Array<{ optionId: string; label: string }>;
  }>;
  tradeAndSanctions: {
    activeEmbargoes: Array<{
      id: string;
      sourceCountry: string;
      targetCountry: string;
      commodity: string;
      direction: string;
      expiresTurn: number | null;
    }>;
    activeTariffs: Array<{
      countryId: string;
      targetOriginCountryId: string | null;
      rate: number;
    }>;
    pendingBills: Array<{
      id: string;
      title: string;
      status: string;
      targetOriginCountryId: string | null;
    }>;
  };
  peaceOffers: {
    incoming: Array<{
      id: string;
      conflictId: string;
      fromCountry: string;
      toCountry: string;
      leaver: string;
      termKind: string;
      expiresTurn: number;
      justification: string | null;
    }>;
    outgoing: Array<{
      id: string;
      conflictId: string;
      fromCountry: string;
      toCountry: string;
      leaver: string;
      termKind: string;
      expiresTurn: number;
      justification: string | null;
    }>;
  };
  pendingOrganizationVotes: Array<{
    pendingItemId: string;
    pendingKind: "membership" | "legislation" | "leadership";
    organizationId: string;
    summary: string;
  }>;
  diplomaticInbox: Array<{
    id: string;
    title: string | null;
    category: string | null;
    excerpt: string;
    createdAt: string;
  }>;
  /** Structured bilateral threads addressed to this country (populated in Wave B). */
  pendingDiplomaticThreads: Array<{
    threadId: string;
    fromCountry: string;
    intent: string;
    subject: string | null;
    deadlineTurn: number | null;
  }>;
  /** Neutral transshipment channels around embargoes involving this country. */
  sanctionsEvasionChannels: SanctionsEvasionChannel[];
  coalitionAgenda: GoverningAgenda | null;
  /** European treaties and what this country may decide; null outside treaty worlds. */
  europeanTreaties: EuropeanTreatyBrief | null;
  strategicGoals: AntagonistStrategicGoal[];
  bilateralPostures: BilateralPostureSummary[];
  playerAmbitions: PlayerAmbitionSummary[];
  aiCoordination: AiCoordinationSummary;
  emergingTheaters: EmergingTheaterBrief[];
  cyberResilience: number | null;
  actionBudget: {
    dailyActionCap: number;
    effectiveCap: number;
    usedInWindow: number;
    remainingInWindow: number;
    rollingWindowTurns: number;
    nukeLockoutTurn: number;
  };
}

function hasVoted(votes: ProposalVoteRecord[] | undefined, countryId: CountryId): boolean {
  return (votes ?? []).some((vote) => vote.countryId === countryId);
}

function sumNumericRecord(record: Record<string, unknown> | undefined): number | null {
  if (!record || typeof record !== "object") return null;
  let total = 0;
  let sawNumber = false;
  for (const value of Object.values(record)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      total += value;
      sawNumber = true;
    }
  }
  return sawNumber ? total : null;
}

function toHistoryEntry(decision: PersistedForeignPolicyDecision): AntagonistDecisionHistoryEntry {
  return {
    turn: decision.turn,
    actionKind: decision.antagonistActionKind ?? decision.selected?.type ?? "no_action",
    targetCountryId: decision.selected?.targetCountryId,
    conflictId: decision.selected?.conflictId,
    organizationId: decision.selected?.organizationId,
    acted: decision.acted,
    source: decision.source,
  };
}

function summarizePeaceOffer(offer: PeaceOfferDoc) {
  return {
    id: offer._id.toString(),
    conflictId: offer.conflictId,
    fromCountry: offer.fromCountry,
    toCountry: offer.toCountry,
    leaver: offer.leaver,
    termKind: offer.term.kind,
    expiresTurn: offer.expiresTurn,
    justification: offer.justification ?? null,
  };
}

function extractConflictName(conflict: ConflictDoc & { name?: string; title?: string }): string {
  if (typeof conflict.name === "string" && conflict.name.trim().length > 0) return conflict.name;
  if (typeof conflict.title === "string" && conflict.title.trim().length > 0) return conflict.title;
  return conflict._id;
}

export type BriefCrisisContext = Pick<Crisis, "_id" | "name" | "countryIds" | "globalResponse">;

/**
 * Scope open crisis interactions strictly to ones where `countryId` actually
 * holds an eligible decision role and has not already responded.
 */
export function filterOpenCrisisInteractionsForCountry(
  interactions: readonly CrisisInteraction[],
  crisesById: ReadonlyMap<string, BriefCrisisContext>,
  countryId: CountryId
): AntagonistBrief["openCrisisInteractions"] {
  const out: AntagonistBrief["openCrisisInteractions"] = [];
  for (const interaction of interactions) {
    const crisis = crisesById.get(interaction.crisisId.toString());
    if (!crisis) continue;
    const node = interaction.decisionTree.find((n) => n.nodeId === interaction.currentNodeId);
    if (!node) continue;

    const alreadyAnswered = (interaction.leaderResponses ?? []).some(
      (resp) => resp.countryId === countryId
    );
    if (alreadyAnswered) continue;

    const roleByCountry = crisis.globalResponse?.roleByCountry;
    const role: GlobalResponseRole | null = roleByCountry?.[countryId] ?? null;

    if (roleByCountry && Object.keys(roleByCountry).length > 0) {
      if (!role) continue;
    } else if (node.requiredCountryIds && node.requiredCountryIds.length > 0) {
      if (!node.requiredCountryIds.includes(countryId)) continue;
    } else if (!crisis.countryIds.includes(countryId)) {
      continue;
    }

    const menuOptions = (role && node.optionsByRole?.[role]) ?? node.options ?? [];
    out.push({
      interactionId: interaction._id.toString(),
      crisisId: interaction.crisisId.toString(),
      crisisName: crisis.name ?? null,
      role,
      nodeId: interaction.currentNodeId,
      options: menuOptions.map((opt) => ({
        optionId: opt.optionId,
        label: opt.label,
      })),
    });
  }
  return out;
}

/** Builds a compact, strictly projected Situation Brief for an antagonist country. */
export async function buildAntagonistBrief(db: Db, countryId: CountryId): Promise<AntagonistBrief> {
  const gameState = await gameStateCollection<{
    _id: string;
    currentTurn?: number;
    currentYear?: number;
    preset?: string;
    evilKeirConfig?: Partial<EvilKeirConfig>;
  }>(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1, currentYear: 1, preset: 1, evilKeirConfig: 1 } }
  );

  const currentTurn = gameState?.currentTurn ?? 0;
  const currentYear = gameState?.currentYear ?? 2027;
  const evilKeirConfig = resolveEvilKeirConfig(gameState?.evilKeirConfig);
  const windowStart = Math.max(0, currentTurn - ANTAGONIST_ROLLING_WINDOW_TURNS + 1);

  const [
    countryState,
    government,
    approval,
    budget,
    units,
    activeWars,
    livingConflicts,
    interactions,
    embargoes,
    tariffs,
    pendingBills,
    peaceOffers,
    memberships,
    pendingLegislation,
    pendingMemberships,
    pendingLeadership,
    tradeSnapshot,
    recentNews,
    recentDecisions,
    incomingThreads,
  ] = await Promise.all([
    countryGameStatesCollection(db).findOne(
      { _id: countryId },
      {
        projection: {
          externalForeignPolicyController: 1,
          antagonistStrategicGoals: 1,
          antagonistDiplomaticInbox: 1,
          antagonistDiplomaticOutbox: 1,
        },
      }
    ),
    governmentFormationsCollection(db).findOne(
      { _id: countryId },
      {
        projection: {
          status: 1,
          presidentNppId: 1,
          pmNppId: 1,
          hosNppId: 1,
          pmCharacterId: 1,
          presidentCharacterId: 1,
          hosCharacterId: 1,
          governingAgenda: 1,
        },
      }
    ),
    governmentApprovalsCollection(db).findOne(
      { _id: countryId },
      { projection: { approvalRating: 1 } }
    ),
    federalBudgetCollection<Partial<FederalBudget>>(db).findOne(
      { countryId },
      {
        projection: {
          gdp: 1,
          debtToGdpRatio: 1,
          surplus: 1,
          "debt.total": 1,
          "debt.totalDebt": 1,
          revenue: 1,
          spending: 1,
        },
      }
    ),
    militaryUnitsCollection<
      Pick<MilitaryUnit, "theaterId" | "personnel" | "readiness" | "readyAtTurn" | "basePower">
    >(db)
      .find(
        { countryId },
        { projection: { theaterId: 1, personnel: 1, readiness: 1, readyAtTurn: 1, basePower: 1 } }
      )
      .toArray(),
    conflictsCollection<ConflictDoc>(db)
      .find({ status: { $in: ["active", "escalating", "winding_down"] } })
      .toArray(),
    livingConflictsCollection<LivingConflictState>(db)
      .find(
        { status: { $in: ["active", "ceasefire", "negotiating"] } },
        { projection: { defKey: 1, status: 1, phaseLevel: 1, intensity: 1, tracks: 1 } }
      )
      .toArray(),
    crisisInteractionsCollection<CrisisInteraction>(db)
      .find(
        { resolvedAt: { $exists: false } },
        {
          projection: {
            _id: 1,
            crisisId: 1,
            currentNodeId: 1,
            decisionTree: 1,
            leaderResponses: 1,
          },
        }
      )
      .limit(50)
      .toArray(),
    tradeEmbargoesCollection<TradeEmbargo>(db)
      .find({
        $and: [
          { $or: [{ sourceCountry: countryId }, { targetCountry: countryId }] },
          { $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: currentTurn } }] },
        ],
      })
      .toArray(),
    tariffsCollection<Tariff>(db)
      .find({
        $or: [{ countryId }, { targetOriginCountryId: countryId }],
      })
      .limit(20)
      .toArray(),
    billsCollection<{
      _id: ObjectId;
      title?: string;
      status?: string;
      provisions?: Array<{ type?: string; targetOriginCountryId?: string }>;
    }>(db)
      .find(buildActiveNationalBillFilter(countryId, NATIONAL_TERMINAL_STATUSES as BillStatus[]), {
        projection: { title: 1, status: 1, provisions: 1 },
      })
      .limit(BRIEF_BILL_LIMIT)
      .toArray(),
    peaceOffersCollection<PeaceOfferDoc>(db)
      .find({
        status: "pending",
        expiresTurn: { $gt: currentTurn },
        $or: [{ fromCountry: countryId }, { toCountry: countryId }],
      })
      .toArray(),
    organizationMembershipsCollection<OrganizationMembership>(db)
      .find({ countryId }, { projection: { organizationId: 1 } })
      .toArray(),
    organizationLegislationCollection<OrganizationLegislation>(db)
      .find({ status: "pending" })
      .toArray(),
    organizationMembershipProposalsCollection<OrganizationMembershipProposal>(db)
      .find({ status: "pending" })
      .toArray(),
    organizationLeadershipElectionsCollection<OrganizationLeadershipElection>(db)
      .find({ status: "pending" })
      .toArray(),
    tradeFlowSnapshotsCollection<TradeFlowSnapshot>(db).findOne(
      {},
      { sort: { turn: -1 }, projection: { commodities: 1 } }
    ),
    newsPostsCollection<Pick<NewsPost, "_id" | "title" | "content" | "category" | "createdAt">>(db)
      .find({ isSystem: true }, { projection: { title: 1, content: 1, category: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(BRIEF_NEWS_LIMIT)
      .toArray(),
    nppForeignPolicyDecisionsCollection<PersistedForeignPolicyDecision>(db)
      .find(
        { countryId, source: "evil-keir", turn: { $gte: windowStart } },
        {
          projection: {
            turn: 1,
            source: 1,
            acted: 1,
            antagonistActionKind: 1,
            selected: 1,
          },
        }
      )
      .sort({ turn: -1 })
      .limit(50)
      .toArray(),
    diplomaticThreadsCollection<DiplomaticThreadDoc>(db)
      .find({ toCountry: countryId, status: "open" })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray(),
  ]);

  const crisisIds = [...new Set(interactions.map((i) => i.crisisId))];
  const crisisDocs =
    crisisIds.length > 0
      ? await crisesCollection<BriefCrisisContext>(db)
          .find(
            { _id: { $in: crisisIds } },
            { projection: { _id: 1, name: 1, countryIds: 1, globalResponse: 1 } }
          )
          .toArray()
      : [];
  const crisesById = new Map(crisisDocs.map((doc) => [doc._id.toString(), doc]));
  const openCrisisInteractions = filterOpenCrisisInteractionsForCountry(
    interactions,
    crisesById,
    countryId
  );

  const [resolvedHead, headOwnership] = await Promise.all([
    resolveAntagonistHead(db, countryId, government, {
      preset: gameState?.preset,
      requireFormedForFormationHead: false,
    }),
    inspectGovernmentHeadOwnership(db, countryId, government, gameState?.preset),
  ]);

  const normalizedActiveWars = activeWars.map((conflict) => {
    const sideA = conflict.sideA?.countries ?? [];
    const sideB = conflict.sideB?.countries ?? [];
    const ourSide = sideA.includes(countryId) ? "A" : sideB.includes(countryId) ? "B" : null;
    return {
      id: conflict._id,
      name: extractConflictName(conflict),
      status: conflict.status,
      sideA,
      sideB,
      ourSide: ourSide as "A" | "B" | null,
    };
  });

  const [diplomacySlice, cyberReadings, europeanTreaties] = await Promise.all([
    loadAntagonistDiplomacyBriefSlice(db, countryId, currentTurn, {
      ownStrategicGoals: countryState?.antagonistStrategicGoals ?? [],
      ownInboundNotes: countryState?.antagonistDiplomaticInbox ?? [],
      ownOutboundNotes: countryState?.antagonistDiplomaticOutbox ?? [],
      embargoes,
      tariffs,
      activeWars: normalizedActiveWars,
      pendingLegislation,
    }),
    loadCyberResilience(db, [countryId]).catch(() => []),
    loadEuropeanTreatyBrief(db, countryId),
  ]);
  const cyberResilience = cyberReadings[0]?.resilience ?? null;
  const emergingTheaters = summarizeEmergingTheaters(livingConflicts);

  const externalController = countryState?.externalForeignPolicyController ?? null;
  const readyReserves = units.filter(
    (unit) =>
      unit.theaterId === "reserve" &&
      unit.personnel > 0 &&
      unit.readiness >= 50 &&
      (unit.readyAtTurn == null || unit.readyAtTurn <= currentTurn)
  );
  const deployedUnits = units.filter((unit) => unit.theaterId !== "reserve" && unit.personnel > 0);
  const averageReadiness =
    units.length > 0
      ? Math.round((units.reduce((sum, u) => sum + u.readiness, 0) / units.length) * 100) / 100
      : 0;
  const totalBasePower = units.reduce((sum, u) => sum + Math.max(0, u.basePower ?? 0), 0);

  const memberOrgIds = new Set(memberships.map((m) => m.organizationId));
  const pendingOrganizationVotes: AntagonistBrief["pendingOrganizationVotes"] = [];
  for (const item of pendingLegislation) {
    if (!memberOrgIds.has(item.organizationId) || hasVoted(item.votes, countryId)) continue;
    pendingOrganizationVotes.push({
      pendingItemId: item._id.toString(),
      pendingKind: "legislation",
      organizationId: item.organizationId,
      summary: item.type,
    });
  }
  for (const item of pendingMemberships) {
    if (!memberOrgIds.has(item.organizationId) || hasVoted(item.votes, countryId)) continue;
    pendingOrganizationVotes.push({
      pendingItemId: item._id.toString(),
      pendingKind: "membership",
      organizationId: item.organizationId,
      summary: `membership:${item.proposingCountryId}`,
    });
  }
  for (const item of pendingLeadership) {
    if (!memberOrgIds.has(item.organizationId) || hasVoted(item.votes, countryId)) continue;
    pendingOrganizationVotes.push({
      pendingItemId: item._id.toString(),
      pendingKind: "leadership",
      organizationId: item.organizationId,
      summary: "leadership_election",
    });
  }

  const energyTrade: Record<string, { exports: number; imports: number; net: number }> = {};
  for (const commodity of ENERGY_COMMODITIES) {
    const entry = tradeSnapshot?.commodities?.[commodity]?.perCountry?.[countryId];
    if (entry) {
      energyTrade[commodity] = {
        exports: entry.exports,
        imports: entry.imports,
        net: entry.net,
      };
    }
  }

  const debtRecord = budget?.debt as Record<string, unknown> | undefined;
  const rawDebt =
    typeof debtRecord?.totalDebt === "number"
      ? debtRecord.totalDebt
      : typeof debtRecord?.total === "number"
        ? debtRecord.total
        : null;

  const history = recentDecisions.map(toHistoryEntry);
  const effectiveCap = effectiveDailyActionCap(evilKeirConfig);
  const usedInWindow = countActionsInRollingWindow(history, currentTurn);

  const isTargeted = isEvilKeirTargetedCountry(
    evilKeirConfig,
    countryId,
    externalController,
    headOwnership
  );
  const isActiveForCountry = isEvilKeirActiveForCountry(
    evilKeirConfig,
    countryId,
    externalController,
    headOwnership
  );
  const controlSkipReason: AntagonistBrief["control"]["skipReason"] = headOwnership.hasPlayerHead
    ? "player-led"
    : !evilKeirConfig.enabled || evilKeirConfig.mode === "off"
      ? "disabled"
      : !isTargeted
        ? "not-targeted"
        : null;

  return {
    countryId,
    countryName: COUNTRY_CONFIGS[countryId]?.name ?? countryId,
    currentTurn,
    currentYear,
    preset: gameState?.preset ?? null,
    evilKeirConfig,
    control: {
      isTargeted,
      isActiveForCountry,
      isNppGoverned: headOwnership.isNppGoverned,
      hasPlayerHead: headOwnership.hasPlayerHead,
      skipReason: controlSkipReason,
      externalForeignPolicyController: externalController,
    },
    government: {
      formed: government?.status === "formed",
      headNppId: resolvedHead ? resolvedHead.npp._id.toString() : null,
      headNppName: resolvedHead?.npp.name ?? null,
      approvalRating: approval?.approvalRating ?? null,
    },
    macro: {
      gdp: typeof budget?.gdp === "number" ? budget.gdp : null,
      debt: rawDebt,
      debtToGdpRatio: typeof budget?.debtToGdpRatio === "number" ? budget.debtToGdpRatio : null,
      surplus: typeof budget?.surplus === "number" ? budget.surplus : null,
      revenue: sumNumericRecord(budget?.revenue as Record<string, unknown> | undefined),
      spending: sumNumericRecord(budget?.spending as Record<string, unknown> | undefined),
      energyTrade,
    },
    military: {
      totalUnits: units.length,
      readyReserveUnits: readyReserves.length,
      deployedUnits: deployedUnits.length,
      averageReadiness,
      totalBasePower,
    },
    activeWars: normalizedActiveWars,
    livingConflicts: livingConflicts.map((lc) => ({
      defKey: lc.defKey,
      status: lc.status ?? "active",
      phaseLevel: lc.phaseLevel,
      intensity: lc.intensity,
      tracks: lc.tracks ?? {},
    })),
    openCrisisInteractions,
    tradeAndSanctions: {
      activeEmbargoes: embargoes.map((embargo) => ({
        id: embargo._id.toString(),
        sourceCountry: embargo.sourceCountry,
        targetCountry: embargo.targetCountry,
        commodity: embargo.commodity,
        direction: embargo.direction,
        expiresTurn: embargo.expiresTurn ?? null,
      })),
      activeTariffs: tariffs.map((tariff) => ({
        countryId: tariff.countryId,
        targetOriginCountryId: tariff.targetOriginCountryId ?? null,
        rate: tariff.rate,
      })),
      pendingBills: pendingBills.map((bill) => {
        const target = bill.provisions?.find((p) => p.type === "tariff")?.targetOriginCountryId;
        return {
          id: bill._id.toString(),
          title: bill.title ?? "Untitled Bill",
          status: bill.status ?? "unknown",
          targetOriginCountryId: target ?? null,
        };
      }),
    },
    peaceOffers: {
      incoming: peaceOffers.filter((o) => o.toCountry === countryId).map(summarizePeaceOffer),
      outgoing: peaceOffers.filter((o) => o.fromCountry === countryId).map(summarizePeaceOffer),
    },
    pendingOrganizationVotes,
    diplomaticInbox: recentNews.map((post) => ({
      id: post._id.toString(),
      title: post.title ?? null,
      category: post.category ?? null,
      excerpt: (post.content ?? "").slice(0, 240),
      createdAt: post.createdAt.toISOString(),
    })),
    pendingDiplomaticThreads: incomingThreads.map((t) => ({
      threadId: t._id.toString(),
      fromCountry: t.fromCountry,
      intent: t.intent,
      subject: t.subject,
      deadlineTurn: t.deadlineTurn,
    })),
    sanctionsEvasionChannels: detectSanctionsEvasionChannels({
      embargoes: embargoes.map((e) => ({
        sourceCountry: e.sourceCountry,
        targetCountry: e.targetCountry,
        commodity: e.commodity,
        mode: e.mode,
        expiresTurn: e.expiresTurn,
      })),
      candidateCountries: Object.keys(COUNTRY_CONFIGS),
      currentTurn,
    }).filter((c) => c.enforcerCountry === countryId || c.intermediaryCountry === countryId),
    coalitionAgenda: government?.governingAgenda ?? null,
    europeanTreaties,
    strategicGoals: diplomacySlice.strategicGoals,
    bilateralPostures: diplomacySlice.bilateralPostures,
    playerAmbitions: diplomacySlice.playerAmbitions,
    aiCoordination: diplomacySlice.aiCoordination,
    emergingTheaters,
    cyberResilience,
    actionBudget: {
      dailyActionCap: evilKeirConfig.dailyActionCap,
      effectiveCap,
      usedInWindow,
      remainingInWindow: Math.max(0, effectiveCap - usedInWindow),
      rollingWindowTurns: ANTAGONIST_ROLLING_WINDOW_TURNS,
      nukeLockoutTurn: evilKeirConfig.nukeLockoutTurn,
    },
  };
}
