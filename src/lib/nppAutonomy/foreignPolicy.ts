import { ObjectId, type Db } from "mongodb";
import { embargoCooldownsCollection } from "@/lib/db/repositories/embargoCooldowns";
import type { TradeEmbargoCooldown } from "@/lib/db/types/tradeEmbargoCooldown";
import { ALIGNMENT_POLES, type AlignmentPoleId } from "@/lib/constants/alignmentEras";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { type OrganizationCategory } from "@/lib/constants/orgCategory";
import { NATIONAL_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";
import type { EvilKeirConfig, NppForeignPolicyStage } from "@/lib/db/types/gameState";
import {
  hasPlayerHeadOfGovernment,
  isEvilKeirActiveForCountry,
  isNppGovernedWithoutPlayerHead,
  resolveEvilKeirConfig,
} from "@/lib/antagonist/rules/config";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import type { BillStatus } from "@/lib/db/types/legislation";
import { loadOrganizationDefWithPowers } from "@/lib/internationalOrganizations/service";
import { buildActiveNationalBillFilter } from "@/lib/legislature/nationalBillScope";
import type { PersistedSphereMembership } from "@/lib/world/spheres/membershipStore";
import { isNppAutonomyActive } from "./featureFlag";
import { executeForeignPolicyChoice } from "./foreignPolicyActions";
import { processAutonomousCyber } from "./autonomousCyber";
import {
  foreignPolicyActionAllowed,
  foreignPolicyCyberAllowed,
  foreignPolicyModeFrom,
  foreignPolicyStageFrom,
} from "./foreignPolicyRollout";
import {
  MINIMUM_ACTION_SCORE,
  MAX_ALTERNATIVES,
  STANDARD_COOLDOWN_TURNS,
  TRADE_ESCALATION_COOLDOWN_TURNS,
  FOREIGN_POLICY_COUNTRIES,
  clamp,
  round,
  memberOrganizations,
  alignmentSimilarity,
  bilateralTradeDependence,
  conflictRelationship,
  activeEmbargo,
  type ForeignPolicyMode,
  type ForeignPolicyActionType,
  type ForeignPolicyChoice,
  type ForeignPolicyResult,
  type OpinionFactor,
  type CountryOpinion,
  type ForeignPolicyContext,
  type PersistedForeignPolicyDecision,
} from "./foreignPolicyShared";

export type {
  ForeignPolicyMode,
  ForeignPolicyActionType,
  ForeignPolicyChoice,
  ForeignPolicyResult,
} from "./foreignPolicyShared";
import { voteCandidates, bilateralCandidates, warCandidates } from "./foreignPolicyCandidates";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { billsCollection } from "@/lib/db/repositories/bills";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { militaryUnitsCollection } from "@/lib/db/repositories/militaryUnits";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";
import { tradeFlowSnapshotsCollection } from "@/lib/db/repositories/tradeFlowSnapshots";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { countryAlignmentsCollection } from "@/lib/db/repositories/countryAlignments";
import { organizationLegislationCollection } from "@/lib/db/repositories/organizationLegislation";
import { battleDeclarationsCollection } from "@/lib/db/repositories/battleDeclarations";
import { sphereMembershipsCollection } from "@/lib/db/repositories/sphereMemberships";
import { organizationMembershipProposalsCollection } from "@/lib/db/repositories/organizationMembershipProposals";
import { organizationLeadershipElectionsCollection } from "@/lib/db/repositories/organizationLeadershipElections";
import { peaceOffersCollection } from "@/lib/db/repositories/peaceOffers";
import { nppForeignPolicyDecisionsCollection } from "@/lib/db/repositories/nppForeignPolicyDecisions";
function buildOpinion(context: ForeignPolicyContext, targetCountryId: CountryId): CountryOpinion {
  const factors: OpinionFactor[] = [];
  const sourceAlignment = context.alignments.find(
    (alignment) => alignment.entityId === context.countryId
  );
  const targetAlignment = context.alignments.find(
    (alignment) => alignment.entityId === targetCountryId
  );
  const similarity = alignmentSimilarity(sourceAlignment, targetAlignment);
  if (similarity != null) {
    const value = (similarity * 2 - 1) * 24;
    factors.push({
      key: "alignment",
      value,
      reason: `Cold War alignment compatibility contributes ${round(value)}.`,
    });
  }

  const sourceSphere = context.spheres.find((sphere) => sphere.entityId === context.countryId);
  const targetSphere = context.spheres.find((sphere) => sphere.entityId === targetCountryId);
  if (
    sourceSphere?.primarySphereId &&
    sourceSphere.primarySphereId === targetSphere?.primarySphereId
  ) {
    factors.push({
      key: "shared-sphere",
      value: 18,
      reason: `Both countries share the ${sourceSphere.primarySphereId} sphere.`,
    });
  }
  const directSphere = sourceSphere?.relationships.find(
    (relationship) => relationship.sponsorId === targetCountryId
  );
  if (directSphere) {
    const value = 10 + directSphere.alignment * 12 + directSphere.integration * 8;
    factors.push({
      key: "sponsor-tie",
      value,
      reason: `Direct sphere alignment and integration contribute ${round(value)}.`,
    });
  }

  const sourceOrganizations = memberOrganizations(context.memberships, context.countryId);
  const targetOrganizations = memberOrganizations(context.memberships, targetCountryId);
  const sharedOrganizations = Array.from(sourceOrganizations).filter((orgId) =>
    targetOrganizations.has(orgId)
  );
  if (sharedOrganizations.length > 0) {
    const value = Math.min(18, sharedOrganizations.length * 6);
    factors.push({
      key: "shared-organizations",
      value,
      reason: `Shared membership in ${sharedOrganizations.join(", ")} contributes ${value}.`,
    });
  }

  const warRelationship = conflictRelationship(
    context.conflicts,
    context.countryId,
    targetCountryId
  );
  if (warRelationship === "same") {
    factors.push({ key: "same-war-side", value: 28, reason: "They fight on the same side." });
  } else if (warRelationship === "opposed") {
    factors.push({ key: "war-enemy", value: -75, reason: "They are opposing belligerents." });
  }

  const activeEmbargoes = context.embargoes.filter((row) =>
    activeEmbargo(row, context.currentTurn)
  );
  if (
    activeEmbargoes.some(
      (embargo) =>
        embargo.sourceCountry === context.countryId && embargo.targetCountry === targetCountryId
    )
  ) {
    factors.push({
      key: "outgoing-embargo",
      value: -28,
      reason: "The government currently embargoes this country.",
    });
  }
  if (
    activeEmbargoes.some(
      (embargo) =>
        embargo.sourceCountry === targetCountryId && embargo.targetCountry === context.countryId
    )
  ) {
    factors.push({
      key: "incoming-embargo",
      value: -36,
      reason: "This country currently embargoes the government.",
    });
  }

  for (const tariff of context.tariffs) {
    if (
      tariff.countryId === context.countryId &&
      tariff.scopeType === "origin_country" &&
      tariff.targetOriginCountryId === targetCountryId
    ) {
      const value = -Math.min(20, tariff.rate / 2);
      factors.push({
        key: "targeted-tariff",
        value,
        reason: `A targeted ${round(tariff.rate)}% tariff contributes ${round(value)}.`,
      });
    }
  }

  for (const resolution of context.activeResolutions) {
    if (
      resolution.type === "sanctions" &&
      resolution.sanctionsTargetCountryId === targetCountryId
    ) {
      factors.push({
        key: "org-sanctions",
        value: -32,
        reason: "An active organization sanctions them.",
      });
    }
    if (resolution.type === "aid_package" && resolution.aidRecipientCountryId === targetCountryId) {
      factors.push({
        key: "org-aid",
        value: 18,
        reason: "An active organization aid package supports them.",
      });
    }
    if (
      resolution.type === "joint_statement" &&
      resolution.jointStatementSubjectCountryId === targetCountryId
    ) {
      const endorse = resolution.jointStatementStance === "endorse";
      factors.push({
        key: "joint-statement",
        value: endorse ? 14 : -18,
        reason: `An active organization statement ${endorse ? "endorses" : "condemns"} them.`,
      });
    }
  }

  const tradeDependence = bilateralTradeDependence(
    context.tradeSnapshot,
    context.countryId,
    targetCountryId
  );
  if (tradeDependence > 0.01) {
    const value = tradeDependence * 14;
    factors.push({
      key: "trade-dependence",
      value,
      reason: `Bilateral trade dependence contributes ${round(value)}.`,
    });
  }

  return {
    targetCountryId,
    score: round(
      clamp(
        factors.reduce((sum, factor) => sum + factor.value, 0),
        -100,
        100
      )
    ),
    tradeDependence: round(tradeDependence, 4),
    factors,
  };
}

function rankChoices(context: ForeignPolicyContext): ForeignPolicyChoice[] {
  const opinions = FOREIGN_POLICY_COUNTRIES.filter(
    (countryId) => countryId !== context.countryId
  ).map((countryId) => buildOpinion(context, countryId));
  const opinionMap = new Map(opinions.map((opinion) => [opinion.targetCountryId, opinion]));
  return [
    ...voteCandidates(context, opinionMap),
    ...bilateralCandidates(context, opinions),
    ...warCandidates(context, opinionMap),
  ]
    .filter(
      (choice) =>
        context.mode !== "active" || foreignPolicyActionAllowed(choice.type, context.stage)
    )
    .filter((choice) => !choiceOnCooldown(context, choice))
    .sort((a, b) => b.score - a.score || a.type.localeCompare(b.type));
}

function cooldownFamily(type: ForeignPolicyActionType): string | null {
  if (type === "vote_org_yes" || type === "vote_org_no") return null;
  if (type === "raise_tariff" || type === "lower_tariff") return "tariff";
  if (type === "impose_embargo" || type === "lift_embargo") return "embargo";
  if (type === "propose_aid" || type === "support_war") return "aid";
  if (type === "endorse_country" || type === "condemn_country") return "statement";
  return type;
}

function cooldownTurns(family: string): number {
  if (family === "tariff" || family === "embargo") return TRADE_ESCALATION_COOLDOWN_TURNS;
  if (family === "conduct_war") return 6;
  return STANDARD_COOLDOWN_TURNS;
}

function choiceOnCooldown(context: ForeignPolicyContext, choice: ForeignPolicyChoice): boolean {
  const family = cooldownFamily(choice.type);
  if (!family) return false;
  const cooldown = cooldownTurns(family);
  return context.recentDecisions.some((decision) => {
    const previous = decision.selected;
    if (decision.source === "evil-keir") return false;
    if (!previous || decision.mode !== context.mode || decision.turn >= context.currentTurn) {
      return false;
    }
    if (
      context.currentTurn - decision.turn < 1 ||
      context.currentTurn - decision.turn >= cooldown
    ) {
      return false;
    }
    return (
      cooldownFamily(previous.type) === family &&
      previous.targetCountryId === choice.targetCountryId &&
      previous.organizationId === choice.organizationId &&
      previous.conflictId === choice.conflictId
    );
  });
}

export type SharedForeignPolicyWorldContext = Awaited<
  ReturnType<typeof loadSharedForeignPolicyWorldContext>
>;

/** Load world-wide foreign-policy collections once per turn for multi-country loops. */
export async function loadSharedForeignPolicyWorldContext(db: Db) {
  const [
    gameState,
    alignments,
    spheres,
    memberships,
    conflicts,
    embargoes,
    tariffs,
    activeResolutions,
    pendingMemberships,
    pendingLegislation,
    pendingLeadership,
    tradeSnapshot,
  ] = await Promise.all([
    gameStateCollection<{
      _id: string;
      nppForeignPolicyMode?: ForeignPolicyMode;
      nppForeignPolicyStage?: NppForeignPolicyStage;
      evilKeirConfig?: Partial<EvilKeirConfig>;
    }>(db).findOne(
      { _id: "current" },
      {
        projection: {
          nppForeignPolicyMode: 1,
          nppForeignPolicyStage: 1,
          evilKeirConfig: 1,
        },
      }
    ),
    countryAlignmentsCollection(db).find({}).toArray(),
    sphereMembershipsCollection<PersistedSphereMembership>(db).find({}).toArray(),
    organizationMembershipsCollection(db).find({}).toArray(),
    conflictsCollection(db)
      .find({ status: { $in: ["active", "escalating", "winding_down"] } })
      .toArray(),
    tradeEmbargoesCollection(db).find({}).toArray(),
    tariffsCollection(db).find({}).toArray(),
    organizationLegislationCollection(db).find({ status: "active" }).toArray(),
    organizationMembershipProposalsCollection(db).find({ status: "pending" }).toArray(),
    organizationLegislationCollection(db).find({ status: "pending" }).toArray(),
    organizationLeadershipElectionsCollection(db).find({ status: "pending" }).toArray(),
    tradeFlowSnapshotsCollection(db).findOne({}, { sort: { turn: -1 } }),
  ]);
  return {
    gameState,
    alignments,
    spheres,
    memberships,
    conflicts,
    embargoes,
    tariffs,
    activeResolutions,
    pendingMemberships,
    pendingLegislation,
    pendingLeadership,
    tradeSnapshot,
  };
}

async function loadContext(
  db: Db,
  countryId: CountryId,
  currentTurn: number,
  sharedWorldContext?: SharedForeignPolicyWorldContext
): Promise<ForeignPolicyContext | null> {
  const government = await governmentFormationsCollection(db).findOne({ _id: countryId });
  if (!government || government.status !== "formed") return null;
  const headNppId = government.presidentNppId ?? government.pmNppId ?? null;
  if (!headNppId) return null;
  const head = await nppsCollection(db).findOne(
    { _id: headNppId },
    {
      projection: {
        name: 1,
        personality: 1,
        "policies.economic": 1,
        "policies.domainPositions.trade": 1,
        "policies.domainPositions.defense": 1,
      },
    }
  );
  if (!head) return null;

  const [
    world,
    pendingTariffBills,
    budget,
    recentDecisions,
    militaryUnits,
    governmentApproval,
    pendingBattleDeclarations,
    pendingPeaceOffers,
    embargoCooldowns,
  ] = await Promise.all([
    sharedWorldContext
      ? Promise.resolve(sharedWorldContext)
      : loadSharedForeignPolicyWorldContext(db),
    billsCollection(db)
      .find({
        ...buildActiveNationalBillFilter(countryId, NATIONAL_TERMINAL_STATUSES as BillStatus[]),
        "provisions.type": "tariff",
        "provisions.scopeType": "origin_country",
      })
      .toArray(),
    federalBudgetCollection<{ countryId: CountryId; debtToGdpRatio?: number }>(db).findOne({
      countryId,
    }),
    nppForeignPolicyDecisionsCollection<PersistedForeignPolicyDecision>(db)
      .find({
        countryId,
        turn: { $gte: Math.max(0, currentTurn - TRADE_ESCALATION_COOLDOWN_TURNS) },
      })
      .sort({ turn: -1 })
      .limit(20)
      .toArray(),
    militaryUnitsCollection(db).find({ countryId }).toArray(),
    governmentApprovalsCollection(db).findOne({ _id: countryId }),
    battleDeclarationsCollection(db)
      .find({ declarerCountry: countryId, status: "pending" })
      .toArray(),
    peaceOffersCollection(db)
      .find({ fromCountry: countryId, status: "pending", expiresTurn: { $gt: currentTurn } })
      .toArray(),
    embargoCooldownsCollection<TradeEmbargoCooldown>(db)
      .find({ sourceCountry: countryId, cooldownUntilTurn: { $gt: currentTurn } })
      .toArray(),
  ]);
  const {
    gameState,
    alignments,
    spheres,
    memberships,
    conflicts,
    embargoes,
    tariffs,
    activeResolutions,
    pendingMemberships,
    pendingLegislation,
    pendingLeadership,
    tradeSnapshot,
  } = world;

  const organizationCategories = new Map<string, OrganizationCategory>();
  const poleLeaders = new Map<AlignmentPoleId, CountryId>();
  for (const pole of Object.values(ALIGNMENT_POLES)) {
    if (pole.leaderCountryId) poleLeaders.set(pole.id, pole.leaderCountryId);
  }
  const organizationIds = Array.from(
    new Set(memberships.map((membership) => membership.organizationId))
  );
  const organizationDefs = await Promise.all(
    organizationIds.map((organizationId) => loadOrganizationDefWithPowers(db, organizationId))
  );
  organizationDefs.forEach((definition, index) => {
    if (!definition) return;
    organizationCategories.set(organizationIds[index], definition.category);
    const founder = definition.foundingMembers[0];
    if (definition.alignment && founder && founder in COUNTRY_CONFIGS) {
      poleLeaders.set(definition.alignment.poleId, founder as CountryId);
    }
  });
  const pendingTariffTargets = new Set<CountryId>();
  for (const bill of pendingTariffBills) {
    for (const provision of bill.provisions ?? []) {
      if (
        provision.type === "tariff" &&
        provision.scopeType === "origin_country" &&
        provision.targetOriginCountryId
      ) {
        pendingTariffTargets.add(provision.targetOriginCountryId);
      }
    }
  }

  const readyReserveUnits = militaryUnits.filter(
    (unit) =>
      unit.theaterId === "reserve" &&
      unit.personnel > 0 &&
      unit.readiness >= 50 &&
      (unit.readyAtTurn == null || unit.readyAtTurn <= currentTurn)
  );
  const averageMilitaryReadiness =
    readyReserveUnits.length > 0
      ? readyReserveUnits.reduce((sum, unit) => sum + unit.readiness, 0) / readyReserveUnits.length
      : 0;

  const evilKeirConfig = resolveEvilKeirConfig(gameState?.evilKeirConfig);
  const hasPlayerHead = hasPlayerHeadOfGovernment(government);
  const isNppGoverned = isNppGovernedWithoutPlayerHead(government);
  let externalControllerActive = false;
  if (evilKeirConfig.enabled && evilKeirConfig.mode === "active" && !hasPlayerHead) {
    externalControllerActive = isEvilKeirActiveForCountry(evilKeirConfig, countryId, null, {
      hasPlayerHead,
      isNppGoverned,
    });
    if (!externalControllerActive) {
      const countryState = await countryGameStatesCollection(db).findOne(
        { _id: countryId },
        { projection: { externalForeignPolicyController: 1 } }
      );
      externalControllerActive = isEvilKeirActiveForCountry(
        evilKeirConfig,
        countryId,
        countryState?.externalForeignPolicyController,
        { hasPlayerHead, isNppGoverned }
      );
    }
  }

  return {
    countryId,
    currentTurn,
    mode: foreignPolicyModeFrom(gameState?.nppForeignPolicyMode),
    stage: foreignPolicyStageFrom(gameState?.nppForeignPolicyStage),
    playerLed: hasPlayerHead,
    externalControllerActive,
    head,
    alignments,
    spheres,
    memberships,
    organizationCategories,
    poleLeaders,
    conflicts,
    embargoes,
    tariffs,
    pendingTariffTargets,
    activeResolutions,
    pendingMemberships,
    pendingLegislation,
    pendingLeadership,
    tradeSnapshot,
    debtToGdpRatio: budget?.debtToGdpRatio ?? 0,
    recentDecisions,
    availableMilitaryUnits: readyReserveUnits.length,
    averageMilitaryReadiness,
    approvalRating: governmentApproval?.approvalRating ?? 0,
    militaryUnits,
    pendingBattleDeclarations,
    pendingPeaceOffers,
    embargoCooldownTargets: new Set(embargoCooldowns.map((row) => row.targetCountry)),
  };
}

/**
 * Plan one autonomous foreign-policy decision for a country.
 *
 * The module owns context loading, bilateral opinion, scoring, safety rails,
 * deterministic ranking, and audit persistence. Its interface deliberately
 * exposes none of those storage details. Shadow mode is the default and never
 * calls a gameplay command. Active mode claims the audit row before delegating
 * one choice to the existing domain commands.
 */
export async function processAutonomousForeignPolicy(
  db: Db,
  countryId: CountryId,
  currentTurn: number,
  now: Date,
  sharedWorldContext?: SharedForeignPolicyWorldContext
): Promise<ForeignPolicyResult> {
  if (!(await isNppAutonomyActive(db, countryId))) {
    return {
      ran: false,
      mode: "off",
      acted: false,
      decisionRecorded: false,
      choice: null,
      ballotsCast: 0,
      skipReason: "inactive",
    };
  }

  const context = await loadContext(db, countryId, currentTurn, sharedWorldContext);
  if (!context) {
    return {
      ran: false,
      mode: "shadow",
      acted: false,
      decisionRecorded: false,
      choice: null,
      ballotsCast: 0,
      skipReason: "no-government",
    };
  }
  if (context.mode === "off") {
    return {
      ran: false,
      mode: "off",
      acted: false,
      decisionRecorded: false,
      choice: null,
      ballotsCast: 0,
      skipReason: "off",
    };
  }
  if (context.playerLed) {
    return {
      ran: false,
      mode: context.mode,
      acted: false,
      decisionRecorded: false,
      choice: null,
      ballotsCast: 0,
      skipReason: "player-led",
    };
  }
  if (context.externalControllerActive) {
    return {
      ran: false,
      mode: context.mode,
      acted: false,
      decisionRecorded: false,
      choice: null,
      ballotsCast: 0,
      skipReason: "external-controller",
    };
  }

  // Ballots are separate from the country's one strategic action. A country
  // plans once every six turns and executes a single top-ranked choice; letting
  // ballots compete for that slot means each member loses votes under pressure,
  // and under unanimity a member losing every vote is a permanent veto. So every
  // eligible ballot is cast, and the ranked action is chosen from the rest.
  const ranked = rankChoices(context);
  const isBallot = (c: ForeignPolicyChoice) =>
    c.type === "vote_org_yes" || c.type === "vote_org_no";
  const ballots = ranked.filter(isBallot);
  const strategic = ranked.filter((c) => !isBallot(c));
  const topChoice = strategic[0];
  const choice = topChoice && topChoice.score >= MINIMUM_ACTION_SCORE ? topChoice : null;
  const decision: PersistedForeignPolicyDecision = {
    _id: new ObjectId(),
    countryId,
    turn: currentTurn,
    mode: context.mode,
    stage: context.stage,
    headNppId: context.head._id,
    headNppName: context.head.name,
    selected: choice,
    // Alternatives are the strategic field only: a ballot is not a road not
    // taken any more, it is cast, and `ballots` below is where it is recorded.
    alternatives: strategic.slice(0, MAX_ALTERNATIVES),
    ballots,
    acted: false,
    executionStatus: context.mode === "shadow" ? "planned" : choice ? "claimed" : "no_action",
    // The audit row is the only account of why a country did what it did, and a
    // flat "no action" on a turn that cast four ballots is how stayed
    // invisible for as long as it did. Say which of the two happened.
    executionNote:
      context.mode === "shadow"
        ? "Shadow mode records intent without changing world state."
        : choice
          ? "Active decision claimed before command execution."
          : ballots.length > 0
            ? `No choice cleared the action threshold; ${ballots.length} ballot(s) to cast.`
            : "No permitted choice cleared the action threshold.",
    source: "deterministic",
    deterministicKey: `${countryId}:${currentTurn}`,
    createdAt: now,
  };
  const decisions = nppForeignPolicyDecisionsCollection<PersistedForeignPolicyDecision>(db);
  const write = await decisions.updateOne(
    { countryId, turn: currentTurn },
    { $setOnInsert: decision },
    { upsert: true }
  );
  const decisionRecorded = write.upsertedCount > 0;

  let acted = false;
  let ballotsCast = 0;
  if (context.mode === "active" && decisionRecorded) {
    // Ballots first, and every one of them. `decisionRecorded` still gates the
    // write so a restarted worker replaying the turn cannot vote twice; the
    // per-item `alreadyVoted` filter in `voteCandidates` is the second guard.
    for (const ballot of ballots) {
      const cast = await executeForeignPolicyChoice(
        db,
        countryId,
        context.head,
        ballot,
        currentTurn,
        now
      );
      if (cast.acted) ballotsCast++;
    }
  }
  if (context.mode === "active" && choice && decisionRecorded) {
    const execution = await executeForeignPolicyChoice(
      db,
      countryId,
      context.head,
      choice,
      currentTurn,
      now
    );
    acted = execution.acted;
    await decisions.updateOne(
      { _id: decision._id, countryId, turn: currentTurn },
      {
        $set: {
          acted,
          executionStatus: acted ? "executed" : "rejected",
          executionNote: execution.note,
        },
      }
    );
  }
  // Cyber operations ride the same once-per-plan claim, so a replayed turn cannot repeat them.
  if (context.mode === "active" && decisionRecorded && foreignPolicyCyberAllowed(context.stage)) {
    await processAutonomousCyber(db, countryId, context.head, currentTurn);
  }
  if (ballotsCast > 0) {
    await decisions.updateOne(
      { _id: decision._id, countryId, turn: currentTurn },
      { $set: { ballotsCast } }
    );
  }

  return {
    ran: true,
    mode: context.mode,
    acted,
    decisionRecorded,
    choice,
    ballotsCast,
    ...(choice ? {} : { skipReason: "no-choice" as const }),
  };
}
