import { afterCommit, withSessionDb } from "@/lib/db/sessionDb";
/**
 * Shared response votes select authored outcomes and claim their durable result.
 * resolveGlobalResponse freezes civilian mortality authorization in the outcome CAS;
 * demographic receipts apply and report its actual resident losses on a later turn.
 * Authored physical destruction becomes capital-stock obligations in the same resolution.
 */
import { ARAB_UPRISINGS_KEY } from "./rules/arabOrigins";
import { prepareConflictCivilianLossOrder } from "./civilianLoss";
import {
  applyConflictCapacityDestruction,
  loadRealizedCapacityFraction,
} from "./capacityDestruction";
import { realizedInfrastructurePoints } from "./rules/capacityDestruction";
import { resolveArabRegion, describeArabRegion } from "./rules/arabRegional";
import { projectArabRegion } from "./rules/arabProjection";
import { prepareFinancialFiscalResponse } from "@/lib/crises/financialCrisisFiscalResponse";
import { prepareFinancialCrisisBankResponse } from "@/lib/crises/financialCrisisBankResponse";
import { PANDEMIC_KEY, pandemicResponseOutcome } from "./rules/pandemic";
import {
  TERRORISM_KEY,
  terrorismOptionRefusal,
  terrorismOutcomeId,
  terrorismEmergencyPowers,
  terrorismAttackOutcome,
  terrorismInterventionCommitment,
} from "./rules/transnationalTerrorism";
import type { LivingConflictState } from "./types";
import { cfx } from "./effects";
import { applyCrisisTradeSanctions } from "./sanctions/apply";
import { russiaUkraineOutcome } from "./rules/russiaUkraineOutcome";
import type { Db, Filter, ObjectId } from "mongodb";
import type { FederalBudget } from "@/lib/db/types/budget";

import type { GovernmentApproval } from "@/lib/db/types/governmentApproval";
import type { MilitaryUnit } from "@/lib/db/types/militaryUnit";
import type {
  CampaignCapabilitySnapshot,
  CampaignCountryMemory,
  CampaignStage,
} from "@/lib/db/types/livingConflictCampaign";
import type {
  Crisis,
  CrisisDecisionNode,
  CrisisDecisionOption,
  CrisisInteraction,
  GlobalResponseOutcome,
  GlobalResponseRole,
  ResolvedGlobalResponse,
} from "@/lib/db/types/crisis";
import { badRequest } from "@/lib/api/errors";
import { spendFromTreasury } from "@/lib/budget/treasurySpend";
import { applyCrisisEffects } from "@/lib/crises/applyEffects";
import { getGameState } from "@/lib/gameState";
import { logWireEvent } from "@/lib/wireEvent";
import { applyTensionEvent, tensionFloor } from "@/lib/coldwar/tension";
import { readStandingPressureSnapshot } from "@/lib/coldwar/standingPressure";
import { EQUIPMENT_TRACK_MAX } from "@/lib/military/arsenal";
import {
  adjustIntensity,
  applyCommitment,
  applyConflictOutcome,
  relieveCommitment,
} from "./engine";
import { livingConflictDef } from "./registry";
import { loadConflictState, saveConflictState } from "./driver";
import {
  applyCampaignOutcome,
  assessCampaignOptions,
  assessCampaignRequirement,
  CAMPAIGN_STAGE_LABELS,
  consequenceBand,
  emptyCountryMemory,
  estimateCampaignIntelligence,
  normalizeCampaignState,
  recordCampaignCommitment,
  shouldExposeCovertResponse,
  type CampaignIntelligenceAssessment,
  type CampaignRequirementResult,
} from "./campaign";
import { loadCountryTiers } from "@/lib/country/countryTier";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { crisisInteractionsCollection } from "@/lib/db/repositories/crisisInteractions";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { militaryUnitsCollection } from "@/lib/db/repositories/militaryUnits";
import { livingConflictsCollection } from "@/lib/db/repositories/livingConflicts";

/**
 * The deep module for shared world-event responses. Callers only need to ask
 * which options a country sees, debit an authored response cost, or resolve the
 * window. Role lookup, tallying, threshold selection, country-scoped effects,
 * and persistent conflict trajectory changes stay behind this interface.
 */

export function globalResponseRoleFor(
  crisis: Pick<Crisis, "globalResponse">,
  countryId: string
): GlobalResponseRole | null {
  return crisis.globalResponse?.roleByCountry[countryId] ?? null;
}

export function optionsForGlobalResponder(
  crisis: Pick<Crisis, "globalResponse">,
  node: CrisisDecisionNode,
  countryId: string
): CrisisDecisionOption[] {
  const role = globalResponseRoleFor(crisis, countryId);
  if (!role) return [];
  return node.optionsByRole?.[role] ?? node.options ?? [];
}

function clamp(value: number, min = 0, max = 100): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value * 10) / 10));
}

/**
 * A nation's current capability snapshot. Country-scoped and independent of any
 * one crisis, so a caller answering several crises in a single request should
 * load it once and pass it back in rather than paying for the militaryUnits
 * read per crisis.
 */
export async function loadCampaignCapability(
  db: Db,
  countryId: string
): Promise<CampaignCapabilitySnapshot> {
  const [budget, approval, units] = await Promise.all([
    federalBudgetCollection(db).findOne({ countryId: countryId as FederalBudget["countryId"] }),
    governmentApprovalsCollection(db).findOne({ _id: countryId as GovernmentApproval["_id"] }),
    militaryUnitsCollection(db)
      .find({ countryId: countryId as MilitaryUnit["countryId"] })
      .project<Pick<MilitaryUnit, "personnel" | "readiness" | "equipment">>({
        personnel: 1,
        readiness: 1,
        equipment: 1,
      })
      .toArray(),
  ]);
  const totalPersonnel = units.reduce((sum, unit) => sum + Math.max(1, unit.personnel ?? 0), 0);
  const militaryReadiness =
    totalPersonnel > 0
      ? units.reduce(
          (sum, unit) => sum + clamp(unit.readiness) * Math.max(1, unit.personnel ?? 0),
          0
        ) / totalPersonnel
      : 20;
  const logistics =
    totalPersonnel > 0
      ? units.reduce(
          (sum, unit) =>
            sum +
            clamp(((unit.equipment?.support ?? 0) / EQUIPMENT_TRACK_MAX) * 100) *
              Math.max(1, unit.personnel ?? 0),
          0
        ) / totalPersonnel
      : 20;
  const gdp = budget?.gdpSmoothed && budget.gdpSmoothed > 0 ? budget.gdpSmoothed : budget?.gdp;
  const treasuryPctGdp = gdp && gdp > 0 ? (budget?.treasuryBalance ?? 0) / gdp : 0;
  return {
    treasuryPctGdp: Math.max(-1, Math.min(1, treasuryPctGdp)),
    militaryReadiness: clamp(militaryReadiness),
    logistics: clamp(logistics),
    domesticSupport: clamp(approval?.approvalRating ?? 50),
    intelligence: clamp(25 + militaryReadiness * 0.35 + logistics * 0.25),
    assessedAt: new Date(),
  };
}

/**
 * The two country-scoped inputs every eligibility question needs: which campaign
 * stage the conflict is in, and what the nation can currently bring to bear.
 */
async function responderContext(
  db: Db,
  definition: NonNullable<Crisis["globalResponse"]>,
  countryId: string,
  capability?: CampaignCapabilitySnapshot,
  conflictState?: LivingConflictState
): Promise<{
  stage: CampaignStage;
  capability: CampaignCapabilitySnapshot;
  state: LivingConflictState;
}> {
  const state = conflictState ?? (await loadConflictState(db, definition.conflictKey));
  const stage = definition.campaign?.stage ?? normalizeCampaignState(state.campaign).stage;
  return { stage, capability: capability ?? (await loadCampaignCapability(db, countryId)), state };
}

/**
 * Per-option eligibility for one country. The Actions-page card and the crisis
 * detail page both gate their buttons on this, so a player is never offered an
 * option the command path is bound to refuse. Null when the
 * country has no role in this response.
 */
export async function optionAvailabilityForGlobalResponder(
  db: Db,
  crisis: Pick<Crisis, "globalResponse">,
  countryId: string,
  options: CrisisDecisionOption[],
  capability?: CampaignCapabilitySnapshot,
  conflictState?: LivingConflictState
): Promise<Record<string, CampaignRequirementResult> | null> {
  const definition = crisis.globalResponse;
  if (!definition || !globalResponseRoleFor(crisis, countryId)) return null;
  const context = await responderContext(db, definition, countryId, capability, conflictState);
  return assessResponseOptions(
    definition.conflictKey,
    context.state,
    options,
    context.capability,
    context.stage
  );
}

function assessResponseOptions(
  key: string,
  state: LivingConflictState,
  options: CrisisDecisionOption[],
  capability: CampaignCapabilitySnapshot,
  stage: CampaignStage
) {
  const result = assessCampaignOptions(options, capability, stage);
  if (key === TERRORISM_KEY)
    for (const option of options) {
      const reason = terrorismOptionRefusal(state, option);
      if (reason)
        result[option.optionId] = {
          eligible: false,
          reasons: [...result[option.optionId].reasons, reason],
        };
    }
  return result;
}

export interface GlobalResponseCampaignBrief {
  stage: CampaignStage;
  stageLabel: string;
  stageTurns: number;
  cycle: number;
  capability: CampaignCapabilitySnapshot;
  intelligence: CampaignIntelligenceAssessment;
  countryMemory: CampaignCountryMemory;
  consequenceBands: Record<string, ReturnType<typeof consequenceBand>>;
  optionAvailability: Record<string, CampaignRequirementResult>;
}

/** Country-specific campaign view. Exact aggregate risk stays behind fog of war. */
export async function campaignBriefForGlobalResponder(
  db: Db,
  crisis: Pick<Crisis, "globalResponse">,
  countryId: string,
  turn: number,
  options: CrisisDecisionOption[]
): Promise<GlobalResponseCampaignBrief | null> {
  const definition = crisis.globalResponse;
  const role = globalResponseRoleFor(crisis, countryId);
  if (!definition || !role) return null;
  const state = await loadConflictState(db, definition.conflictKey);
  const campaign = normalizeCampaignState(state.campaign);
  const stage = definition.campaign?.stage ?? campaign.stage;
  const capability = await loadCampaignCapability(db, countryId);
  return {
    stage,
    stageLabel: CAMPAIGN_STAGE_LABELS[stage],
    stageTurns: campaign.stageTurns,
    cycle: definition.campaign?.cycle ?? campaign.cycle,
    capability,
    intelligence: estimateCampaignIntelligence(campaign, capability, {
      conflictKey: definition.conflictKey,
      countryId,
      role,
      turn,
      intensity: state.intensity,
    }),
    countryMemory: campaign.countryMemory[countryId] ?? emptyCountryMemory(),
    consequenceBands: Object.fromEntries(
      Object.entries(campaign.consequences).map(([key, value]) => [key, consequenceBand(value)])
    ),
    optionAvailability: assessResponseOptions(
      definition.conflictKey,
      state,
      options,
      capability,
      stage
    ),
  };
}

export interface PreparedGlobalResponseOption {
  capability: CampaignCapabilitySnapshot;
  treasuryCashLedgerEnabled?: boolean;
}

/** Re-read and enforce campaign requirements at command time. */
export async function prepareGlobalResponseOption(
  db: Db,
  crisis: Pick<Crisis, "globalResponse">,
  countryId: string,
  option: CrisisDecisionOption
): Promise<PreparedGlobalResponseOption> {
  const definition = crisis.globalResponse;
  // A missing definition is a data fault, not a player error: leave it bare so
  // handleRouteError captures it.
  if (!definition) throw new Error("Global response definition missing");
  const { stage, capability, state } = await responderContext(db, definition, countryId);
  const refusal =
    definition.conflictKey === TERRORISM_KEY ? terrorismOptionRefusal(state, option) : null;
  if (refusal) throw badRequest(refusal);
  const assessment = assessCampaignRequirement(option.campaignRequirement, capability, stage);
  if (!assessment.eligible) {
    // A refusal the player can act on — the same reasons the crisis page lists
    // under the option. Typed so it reaches them as a 400, not a generic 500.
    throw badRequest(`National capacity is insufficient: ${assessment.reasons.join("; ")}`);
  }
  const cashLedgerAction =
    option.action?.kind === "financialCrisisResponse" &&
    ["recapitalize", "guarantee", "stimulus", "sovereign_support"].includes(option.action.response);
  const cashLedgerEnabled = cashLedgerAction
    ? (
        await gameConfigCollection(db).findOne(
          { _id: "default" },
          { projection: { treasuryCashLedgerEnabled: 1 } }
        )
      )?.treasuryCashLedgerEnabled === true
    : undefined;
  await prepareFinancialCrisisBankResponse(db, countryId, option, cashLedgerEnabled);
  await prepareFinancialFiscalResponse(db, countryId, option, cashLedgerEnabled);
  return {
    capability,
    ...(cashLedgerEnabled !== undefined ? { treasuryCashLedgerEnabled: cashLedgerEnabled } : {}),
  };
}

export async function recordGlobalResponseCommitment(
  db: Db,
  crisis: Pick<Crisis, "globalResponse" | "livingConflictEventId">,
  countryId: string,
  turn: number,
  option: CrisisDecisionOption
): Promise<void> {
  const definition = crisis.globalResponse;
  if (!definition || !option.campaignCommitment) return;
  const collection = livingConflictsCollection<LivingConflictState>(db);
  const responseId = `${crisis.livingConflictEventId ?? definition.eventKey}:${countryId}`;
  const powersKey = `emergencyPowers:${countryId}`;
  const powersPath = `tracks.${powersKey}`;
  // Different countries can submit together. Compare the raw stored campaign,
  // then retry against the winner so shared consequences accumulate once. Only
  // these fields change; a response must never replace the entire conflict.
  for (let attempt = 0; attempt < 64; attempt++) {
    const stored = await collection.findOne(
      { defKey: definition.conflictKey },
      { projection: { campaign: 1, [powersPath]: 1 } }
    );
    if (!stored) throw new Error(`Missing living conflict: ${definition.conflictKey}`);
    if (stored.campaign?.countryMemory?.[countryId]?.lastResponseId === responseId) return;
    const campaign = recordCampaignCommitment(
      stored.campaign,
      countryId,
      responseId,
      turn,
      option.campaignCommitment
    );
    const filter: Filter<LivingConflictState> = {
      defKey: definition.conflictKey,
      campaign: stored.campaign ?? { $exists: false },
    };
    const fields: Record<string, unknown> = { campaign, updatedAt: new Date() };
    if (definition.conflictKey === TERRORISM_KEY) {
      const previousPowers = stored.tracks?.[powersKey];
      filter[powersPath] = previousPowers ?? { $exists: false };
      fields[powersPath] = terrorismEmergencyPowers(previousPowers ?? 0, option.optionId);
    }
    const result = await collection.updateOne(filter, { $set: fields });
    if (result.matchedCount > 0) return;
  }
  throw new Error(`Concurrent campaign responses did not settle: ${definition.conflictKey}`);
}

/** Redact covert choices from every country except the author until exposure. */
export function visibleGlobalResponses(
  responses: NonNullable<CrisisInteraction["leaderResponses"]>,
  viewerCountryId: string
): NonNullable<CrisisInteraction["leaderResponses"]> {
  return responses.map((response) => {
    if (
      response.visibility !== "covert" ||
      response.countryId === viewerCountryId ||
      response.revealedAt
    ) {
      return response;
    }
    return {
      ...response,
      optionId: "undisclosed",
      optionLabel: "Undisclosed action",
      effects: [],
      responseScores: undefined,
      campaignCommitment: undefined,
      capabilitySnapshot: undefined,
      refugeeReceptionOrder: undefined,
      refugeeReceptionResult: undefined,
    };
  });
}

export interface GlobalResponseScoreOptions {
  weightsByCountry?: ReadonlyMap<string, number>;
  defaultWeight?: number;
}

const DEFAULT_FALLBACK_WEIGHT = 0.15;

export function responseWeightForRole(role: GlobalResponseRole, isPlayerCountry: boolean): number {
  if (isPlayerCountry) {
    if (role === "belligerent" || role === "backer_a" || role === "backer_b") return 4;
    if (role === "strategic_partner") return 3.5;
    if (role === "neighbor" || role === "bloc") return 2.5;
    return 1.5;
  }
  if (role === "belligerent" || role === "backer_a" || role === "backer_b") return 1;
  if (role === "strategic_partner") return 1;
  if (role === "neighbor" || role === "bloc") return 0.4;
  return 0.2;
}

export async function buildGlobalResponseWeights(
  db: Db,
  roleByCountry: Record<string, GlobalResponseRole>
): Promise<Map<string, number>> {
  const weights = new Map<string, number>();
  try {
    const tiers = await loadCountryTiers(db);
    for (const [countryId, role] of Object.entries(roleByCountry)) {
      const isPlayer = tiers.tierOf(countryId) === "player";
      weights.set(countryId, responseWeightForRole(role, isPlayer));
    }
  } catch {
    for (const [countryId, role] of Object.entries(roleByCountry)) {
      weights.set(countryId, responseWeightForRole(role, false));
    }
  }
  return weights;
}

export function scoresForResponses(
  responses: NonNullable<CrisisInteraction["leaderResponses"]>,
  options?: GlobalResponseScoreOptions
): Record<string, number> {
  const scores: Record<string, number> = {};
  for (const response of responses) {
    const weight = options?.weightsByCountry?.get(response.countryId) ?? 1;
    for (const [axis, value] of Object.entries(response.responseScores ?? {})) {
      if (!Number.isFinite(value)) continue;
      scores[axis] = Math.round(((scores[axis] ?? 0) + value * weight) * 100) / 100;
    }
  }
  return scores;
}

export function scoresForGlobalResponse(
  crisis: Pick<Crisis, "globalResponse">,
  interaction: Pick<CrisisInteraction, "leaderResponses" | "decisionTree" | "currentNodeId">,
  options?: GlobalResponseScoreOptions
): Record<string, number> {
  const scores = scoresForResponses(interaction.leaderResponses ?? [], options);
  const responded = new Set(
    (interaction.leaderResponses ?? []).map((response) => response.countryId)
  );
  const node = interaction.decisionTree.find(
    (candidate) => candidate.nodeId === interaction.currentNodeId
  );
  if (!node || !crisis.globalResponse) return scores;

  const fallbackWeight = options?.defaultWeight ?? 1;
  for (const [countryId, role] of Object.entries(crisis.globalResponse.roleByCountry)) {
    if (responded.has(countryId)) continue;
    const defaultId = crisis.globalResponse.defaultOptionIdByRole[role];
    const option = (node.optionsByRole?.[role] ?? node.options ?? []).find(
      (candidate) => candidate.optionId === defaultId
    );
    for (const [axis, value] of Object.entries(option?.responseScores ?? {})) {
      if (Number.isFinite(value)) {
        scores[axis] = Math.round(((scores[axis] ?? 0) + value * fallbackWeight) * 100) / 100;
      }
    }
  }
  return scores;
}

function outcomeMatches(outcome: GlobalResponseOutcome, scores: Record<string, number>): boolean {
  return outcome.conditions.every((condition) => {
    const value = scores[condition.axis] ?? 0;
    if (condition.min !== undefined && value < condition.min) return false;
    if (condition.max !== undefined && value > condition.max) return false;
    return true;
  });
}

export function selectGlobalResponseOutcome(
  outcomes: GlobalResponseOutcome[],
  defaultOutcomeId: string,
  scores: Record<string, number>
): GlobalResponseOutcome {
  const ordered = [...outcomes].sort((a, b) => b.priority - a.priority);
  return (
    ordered.find((outcome) => outcomeMatches(outcome, scores)) ??
    outcomes.find((outcome) => outcome.outcomeId === defaultOutcomeId) ??
    ordered[ordered.length - 1]
  );
}

/** Debit a response's real fiscal cost, sized against the live national GDP. */
export async function spendGlobalResponseCost(
  db: Db,
  countryId: string,
  option: CrisisDecisionOption,
  receiptKey?: string
): Promise<number> {
  // The financial rescue journal owns both funding and recipient cash.
  if (option.action?.kind === "financialCrisisResponse") return 0;
  const pct = option.treasuryCostPctGdp ?? 0;
  if (!(pct > 0)) return 0;
  const budget = await federalBudgetCollection(db).findOne({
    countryId: countryId as FederalBudget["countryId"],
  });
  const gdp =
    budget?.gdpSmoothed && budget.gdpSmoothed > 0 ? budget.gdpSmoothed : (budget?.gdp ?? 0);
  const amount = Math.max(0, Math.round(gdp * pct));
  if (amount > 0) {
    await spendFromTreasury(db, countryId, amount, {
      resyncDerived: true,
      witness: {
        flow: "crisis_response",
        key: receiptKey ?? `global-response:${countryId}:${option.optionId}`,
        site: "livingConflict/globalResponse",
      },
    });
  }
  return amount;
}

async function applyEffectsForCountry(
  db: Db,
  countryId: string,
  effects: CrisisDecisionOption["effects"]
): Promise<void> {
  if (effects.length === 0) return;
  const states = await statesCollection<{ _id: string }>(db)
    .find({ countryId }, { projection: { _id: 1 } })
    .toArray();
  const characters = effects.some((effect) => effect.targetType === "stat")
    ? await charactersCollection<{ _id: ObjectId }>(db)
        .find({ countryId }, { projection: { _id: 1 } })
        .toArray()
    : [];
  await applyCrisisEffects(
    db,
    effects,
    states.map((state) => state._id),
    [countryId],
    characters.map((character) => character._id)
  );
}

async function applyOutcomeTension(
  db: Db,
  crisis: Crisis,
  outcome: GlobalResponseOutcome,
  resolutionId: string,
  knownWorld?: Awaited<ReturnType<typeof getGameState>>
): Promise<void> {
  if (!outcome.tensionDelta) return;
  const world = knownWorld === undefined ? await getGameState(db) : knownWorld;
  const minimumValue =
    outcome.tensionDelta < 0
      ? tensionFloor(
          (await readStandingPressureSnapshot(db, world?.currentTurn ?? crisis.startTurn)).pressures
        )
      : undefined;
  await applyTensionEvent(
    db,
    world?.currentTurn ?? crisis.startTurn,
    outcome.tensionDelta > 0 ? "escalation" : "detente",
    outcome.label,
    outcome.tensionDelta,
    {
      minimumValue,
      ...(crisis.globalResponse?.conflictKey === "yugoslav_dissolution"
        ? { eventId: `yugoslav:${resolutionId}` }
        : {}),
    }
  );
}

async function applyOutcomeTrajectory(
  db: Db,
  crisis: Crisis,
  outcome: GlobalResponseOutcome,
  resolutionId: string
): Promise<{ previousStage: CampaignStage; nextStage: CampaignStage; applied: boolean } | null> {
  const definition = crisis.globalResponse;
  if (!definition) return null;
  const def = livingConflictDef(definition.conflictKey);
  if (!def) return null;

  let state = await loadConflictState(db, def.key);
  const infrastructureBefore = state.tracks?.infrastructureDamage;
  if (
    def.key === "yugoslav_dissolution" &&
    state.appliedResponseOutcomeIds?.includes(resolutionId)
  ) {
    await applyOutcomeTension(db, crisis, outcome, resolutionId);
    const stage = normalizeCampaignState(state.campaign).stage;
    return { previousStage: stage, nextStage: stage, applied: false };
  }
  if (def.key === ARAB_UPRISINGS_KEY && state.arabRegional?.resolutionIds.includes(resolutionId)) {
    const stage = normalizeCampaignState(state.campaign).stage;
    return { previousStage: stage, nextStage: stage, applied: false };
  }
  const campaignResult = applyCampaignOutcome(state.campaign, {
    resolutionId,
    outcomeId: outcome.outcomeId,
    delta: outcome.campaignDelta,
    nextStage: outcome.nextCampaignStage,
  });
  // Yugoslav trajectory and its applied identity share one livingConflicts write.
  // Retry a claimed outcome after a crash, without repeating track/intensity deltas.
  if (def.key === "yugoslav_dissolution" && !campaignResult.applied) {
    await applyOutcomeTension(db, crisis, outcome, resolutionId);
    return { ...campaignResult, nextStage: state.campaign?.stage ?? campaignResult.nextStage };
  }
  state.campaign = campaignResult.state;
  if (outcome.intensityDelta) {
    state = adjustIntensity(state, outcome.intensityDelta);
  }
  const gameState = await getGameState(db);
  for (const [side, amount] of Object.entries(outcome.pressureDelta ?? {})) {
    if (!amount) continue;
    state =
      amount > 0
        ? applyCommitment(def, state, side, amount, gameState?.currentYear)
        : relieveCommitment(def, state, side, Math.abs(amount));
  }
  if (def.key === ARAB_UPRISINGS_KEY && state.arabRegional) {
    const interaction = await crisisInteractionsCollection(db).findOne(
      { crisisId: crisis._id },
      { projection: { leaderResponses: 1 } }
    );
    state = projectArabRegion({
      ...state,
      arabRegional: resolveArabRegion(
        state.arabRegional,
        interaction?.leaderResponses ?? [],
        resolutionId
      ),
    });
  } else {
    state = applyConflictOutcome(def, state, outcome);
  }
  if (outcome.capacityDestruction) {
    // Track points that became real capital destruction are not charged again
    // through the potential-growth proxy.
    const fraction = await loadRealizedCapacityFraction(db, def.key, resolutionId);
    state.realizedInfrastructureDamage =
      (state.realizedInfrastructureDamage ?? 0) +
      realizedInfrastructurePoints(
        infrastructureBefore,
        state.tracks?.infrastructureDamage,
        fraction
      );
  }
  if (def.key === TERRORISM_KEY) {
    state.tracks = {
      ...state.tracks,
      interventionCommitment: terrorismInterventionCommitment(state),
    };
  }
  if (def.key === "yugoslav_dissolution") {
    const previousIds = state.appliedResponseOutcomeIds ?? [];
    if (previousIds.length >= 10_000)
      throw new Error("Yugoslav outcome replay ledger exceeds the safe limit");
    state.appliedResponseOutcomeIds = [...previousIds, resolutionId];
  }
  await saveConflictState(db, state);
  if (campaignResult.applied)
    await applyOutcomeTension(db, crisis, outcome, resolutionId, gameState);
  return { ...campaignResult, nextStage: state.campaign?.stage ?? campaignResult.nextStage };
}

/**
 * Resolve a shared response exactly once. The interaction document is claimed
 * before effects are applied, so replayed turns cannot double-charge an outcome.
 */
export async function resolveGlobalResponse(
  db: Db,
  crisisId: ObjectId
): Promise<ResolvedGlobalResponse | null> {
  return withSessionDb(db, (db) => resolveGlobalResponseInTransaction(db, crisisId));
}

async function resolveGlobalResponseInTransaction(
  db: Db,
  crisisId: ObjectId
): Promise<ResolvedGlobalResponse | null> {
  const crisis = await crisesCollection(db).findOne({ _id: crisisId });
  if (!crisis?.globalResponse) return null;
  const interaction = await crisisInteractionsCollection(db).findOne({ crisisId });
  if (!interaction) return null;
  if (interaction.globalResponseOutcome) {
    const prior = crisis.globalResponse.outcomes.find(
      (candidate) => candidate.outcomeId === interaction.globalResponseOutcome?.outcomeId
    );
    if (prior) {
      await applyCrisisTradeSanctions(db, crisis, interaction, prior);
      const resolutionId = crisis.livingConflictEventId ?? crisisId.toString();
      // A crash between the claim and the destruction write is finished here;
      // once the readout is stored the destruction is settled and never re-planned.
      if (prior.capacityDestruction && !interaction.globalResponseOutcome.capacityDestruction) {
        const summary = await applyConflictCapacityDestruction(db, crisis, prior, resolutionId);
        if (summary)
          await crisisInteractionsCollection(db).updateOne(
            { _id: interaction._id },
            {
              $set: {
                "globalResponseOutcome.capacityDestruction": summary,
                updatedAt: new Date(),
              },
            }
          );
      }
      if (
        crisis.globalResponse.conflictKey === ARAB_UPRISINGS_KEY ||
        (crisis.globalResponse.conflictKey === "yugoslav_dissolution" &&
          (interaction.globalResponseOutcome.civilianLossOrder || prior.capacityDestruction))
      )
        await applyOutcomeTrajectory(
          db,
          crisis,
          prior,
          crisis.livingConflictEventId ?? crisisId.toString()
        );
    }
    return interaction.globalResponseOutcome;
  }

  const weightsByCountry = await buildGlobalResponseWeights(
    db,
    crisis.globalResponse.roleByCountry
  );
  const scoreOptions: GlobalResponseScoreOptions = {
    weightsByCountry,
    defaultWeight: DEFAULT_FALLBACK_WEIGHT,
  };
  const scores =
    crisis.globalResponse.conflictKey === PANDEMIC_KEY
      ? scoresForResponses(interaction.leaderResponses ?? [], scoreOptions)
      : scoresForGlobalResponse(crisis, interaction, scoreOptions);
  let outcome = selectGlobalResponseOutcome(
    crisis.globalResponse.outcomes,
    crisis.globalResponse.defaultOutcomeId,
    scores
  );
  if (crisis.globalResponse.conflictKey === ARAB_UPRISINGS_KEY) {
    const state = await loadConflictState(db, ARAB_UPRISINGS_KEY);
    if (state.arabRegional) {
      const predicted = resolveArabRegion(
        state.arabRegional,
        interaction.leaderResponses ?? [],
        crisis.livingConflictEventId ?? crisisId.toString()
      );
      const trajectories = Object.values(predicted.origins).map((origin) => origin?.trajectory);
      const outcomeId = trajectories.includes("civil_war")
        ? "civil_war"
        : trajectories.includes("transition")
          ? "negotiated_transition"
          : trajectories.includes("authoritarian")
            ? "authoritarian_survival"
            : trajectories.includes("reform")
              ? "successful_reform"
              : "fragmented_response";
      outcome =
        crisis.globalResponse.outcomes.find((candidate) => candidate.outcomeId === outcomeId) ??
        outcome;
      const regionalDescription = describeArabRegion(predicted);
      outcome = {
        ...outcome,
        description: regionalDescription,
        wireMessage: `Regional uprising outcomes: ${regionalDescription}`,
      };
    }
  }
  if (crisis.globalResponse.conflictKey === "russia_ukraine_security") {
    outcome = russiaUkraineOutcome(
      await loadConflictState(db, "russia_ukraine_security"),
      outcome,
      crisis.globalResponse.outcomes,
      scores
    );
  }
  let attackTarget: string | null = null;
  if (crisis.globalResponse.conflictKey === TERRORISM_KEY) {
    const state = await loadConflictState(db, TERRORISM_KEY);
    const id = terrorismOutcomeId(state, scores);
    outcome =
      crisis.globalResponse.outcomes.find((candidate) => candidate.outcomeId === id) ?? outcome;
    const preparedness = Object.fromEntries(
      (interaction.leaderResponses ?? []).map((response) => [
        response.countryId,
        (response.responseScores?.intelligence ?? 0) + (response.responseScores?.policing ?? 0),
      ])
    );
    attackTarget = terrorismAttackOutcome(
      outcome,
      Object.keys(crisis.globalResponse.roleByCountry),
      preparedness
    ).target;
  }
  if (!outcome) return null;
  if (crisis.globalResponse.conflictKey === PANDEMIC_KEY) {
    outcome = pandemicResponseOutcome(
      await loadConflictState(db, PANDEMIC_KEY),
      scores,
      Object.keys(crisis.globalResponse.roleByCountry).length,
      outcome,
      interaction.leaderResponses ?? []
    );
  }

  const civilianLossOrder = await prepareConflictCivilianLossOrder(
    db,
    crisis,
    interaction,
    outcome
  );
  const now = new Date();
  const resolved: ResolvedGlobalResponse = {
    outcomeId: outcome.outcomeId,
    label: outcome.label,
    description: attackTarget
      ? `${outcome.description} Affected country: ${attackTarget}.`
      : outcome.description,
    scores,
    respondedCountries: interaction.leaderResponses?.length ?? 0,
    eligibleCountries: Object.keys(crisis.globalResponse.roleByCountry).length,
    ...(civilianLossOrder ? { civilianLossOrder } : {}),
    resolvedAt: now,
  };
  const responsesWithExposure = (interaction.leaderResponses ?? []).map((response) => {
    const risk = response.campaignCommitment?.covertExposureRisk ?? 0;
    if (
      response.visibility === "covert" &&
      shouldExposeCovertResponse(crisisId.toString(), response.countryId, risk)
    ) {
      return { ...response, revealedAt: now };
    }
    return response;
  });

  // Materialize before claiming resolution so a failed write can retry. The
  // deterministic embargo identity makes concurrent/repeated resolution safe.
  await applyCrisisTradeSanctions(db, crisis, interaction, outcome);

  const claimed = await crisisInteractionsCollection(db).updateOne(
    {
      _id: interaction._id,
      globalResponseOutcome: { $exists: false },
      ...(interaction.leaderResponses
        ? { leaderResponses: interaction.leaderResponses }
        : { $or: [{ leaderResponses: { $exists: false } }, { leaderResponses: [] }] }),
    },
    {
      $set: {
        globalResponseOutcome: resolved,
        ...(civilianLossOrder
          ? { civilianLossEpochId: civilianLossOrder.worldEpochId, civilianLossPending: true }
          : {}),
        leaderResponses: responsesWithExposure,
        currentNodeId: null,
        decisionDeadline: null,
        resolvedAt: now,
        resolutionOutcome: "completed",
        updatedAt: now,
      },
    }
  );
  if (claimed.modifiedCount === 0) {
    const latest = await crisisInteractionsCollection(db).findOne({ _id: interaction._id });
    if (latest?.globalResponseOutcome) return latest.globalResponseOutcome;
    throw new Error("Global response changed during resolution; retry from current responses");
  }

  for (const [countryId, role] of Object.entries(crisis.globalResponse.roleByCountry)) {
    const effects = outcome.effectsByRole?.[role] ?? [];
    if (effects.length > 0) await applyEffectsForCountry(db, countryId, effects);
  }
  if (attackTarget) {
    const severity = outcome.outcomeId === "limited_attack" ? 0.005 : 0.025;
    await applyEffectsForCountry(db, attackTarget, [
      cfx("flat", "approval", "", "", -severity, "Attack security failure"),
      cfx("flat", "metric", "publicSafety", "crimeRate", severity, "Attack insecurity"),
      cfx("flat", "metric", "infrastructure", "roadCondition", -severity, "Attack damage"),
    ]);
  }
  const capacitySummary = await applyConflictCapacityDestruction(
    db,
    crisis,
    outcome,
    crisis.livingConflictEventId ?? crisisId.toString()
  );
  if (capacitySummary) {
    resolved.capacityDestruction = capacitySummary;
    await crisisInteractionsCollection(db).updateOne(
      { _id: interaction._id },
      {
        $set: {
          "globalResponseOutcome.capacityDestruction": capacitySummary,
          updatedAt: new Date(),
        },
      }
    );
  }
  const campaignResult = await applyOutcomeTrajectory(
    db,
    crisis,
    outcome,
    crisis.livingConflictEventId ?? crisisId.toString()
  );
  if (campaignResult) {
    resolved.campaignStageBefore = campaignResult.previousStage;
    resolved.campaignStageAfter = campaignResult.nextStage;
    await crisisInteractionsCollection(db).updateOne(
      { _id: interaction._id },
      {
        $set: {
          "globalResponseOutcome.campaignStageBefore": campaignResult.previousStage,
          "globalResponseOutcome.campaignStageAfter": campaignResult.nextStage,
          updatedAt: new Date(),
        },
      }
    );
  }
  await afterCommit(db, () =>
    logWireEvent("crisis_outcome", outcome.wireMessage, {
      href: `/world/crises/${crisisId.toString()}`,
    })
  );
  return resolved;
}
