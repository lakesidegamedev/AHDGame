import { ObjectId, type Db } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import { z } from "zod";
import { COUNTRY_CONFIGS, type CountryId, type GovernmentType } from "@/lib/constants/countries";
import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";
import { withSessionDb } from "@/lib/db/sessionDb";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import type { EvilKeirConfig } from "@/lib/db/types/gameState";
import type { NPP } from "@/lib/db/types/npp";
import { PEACE_OFFER_DURATION_TURNS, type PeaceOfferDoc } from "@/lib/db/types/peaceOffer";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import { getConflict } from "@/lib/db/collections/conflicts";
import { findLiveOffer, getPeaceOffersCollection } from "@/lib/db/collections/peaceOffers";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { militaryUnitsCollection } from "@/lib/db/repositories/militaryUnits";
import { nppForeignPolicyDecisionsCollection } from "@/lib/db/repositories/nppForeignPolicyDecisions";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { nationalizeSector } from "@/lib/nationalization/ownershipTransition";
import {
  hasAntagonistPressure,
  resolveForeignNationalizationTarget,
  type ForeignNationalizationResolution,
} from "./foreignNationalization";
import {
  createShadowPlaceholderHead,
  inspectGovernmentHeadOwnership,
  resolveAntagonistHead,
} from "./resolveHead";
import { submitCrisisDecision } from "@/lib/crises/interactionEngine";
import { acceptPeace } from "@/lib/military/acceptPeace";
import {
  isOfferLive,
  loadPartySequentialIds,
  maxIndemnityForGdp,
  validatePeaceOffer,
} from "@/lib/military/peaceOffer";
import { loadRegionCessionGeography } from "@/lib/military/regionCessionGeography";
import { validateRegionCessionGeography } from "@/lib/military/rules/regionCession";
import { createSystemNewsPost } from "@/lib/news";
import { processAutonomousCyber } from "@/lib/nppAutonomy/autonomousCyber";
import { applyCoalitionAgendaDirective } from "@/lib/nppAutonomy/governingAgenda";
import { executeForeignPolicyChoice } from "@/lib/nppAutonomy/foreignPolicyActions";
import { foreignPolicyStageFrom } from "@/lib/nppAutonomy/foreignPolicyRollout";
import type {
  ForeignPolicyActionType,
  ForeignPolicyChoice,
  PersistedForeignPolicyDecision,
} from "@/lib/nppAutonomy/foreignPolicyShared";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { imposeEmbargo, liftEmbargo } from "@/lib/trade/commands/embargoCommands";
import { TRADE_EMBARGO_MAX_DURATION_TURNS } from "@/lib/trade/constants";
import {
  DIPLOMATIC_THREAD_INTENTS,
  ULTIMATUM_CONSEQUENCES,
  type DiplomaticThreadIntent,
  type UltimatumConsequence,
} from "@/lib/db/types/diplomacy";
import {
  respondDiplomaticThread,
  sendDiplomaticThread,
} from "@/lib/diplomacy/commands/diplomaticThreads";
import { executeLendLeaseTransfer } from "@/lib/diplomacy/commands/lendLease";
import { LEND_LEASE_PURPOSES, type LendLeasePurpose } from "@/lib/diplomacy/rules/lendLease";
import { ORG_ACTION_KINDS, type OrgActionKind } from "@/lib/db/types/orgEnhancements";
import {
  enactOrgEnforcementAction,
  hostOrgSummit,
  proposeOrgAmendment,
  recordOrgVoteSpeech,
} from "@/lib/internationalOrganizations/commands/orgEnhancements";
import { logWireEvent } from "@/lib/wireEvent";
import { saveAntagonistStrategicGoal, sendAntagonistDiplomaticNote } from "./diplomacy";
import { isEvilKeirTargetedCountry, resolveEvilKeirConfig } from "./rules/config";
import {
  DEFAULT_DIPLOMATIC_NOTE_TTL_TURNS,
  DIPLOMATIC_NOTE_KINDS,
  MAX_DIPLOMATIC_NOTE_TTL_TURNS,
  STRATEGIC_GOAL_KINDS,
  STRATEGIC_GOAL_STATUSES,
} from "./rules/diplomacy";
import {
  evaluateAntagonistGuardrails,
  type AntagonistActionKind,
  type AntagonistDecisionHistoryEntry,
} from "./rules/guardrails";
import { sanitizeDiplomaticText } from "./rules/sanitizer";

const countryCodeSchema = z
  .string()
  .trim()
  .min(2)
  .max(3)
  .transform((v) => v.toUpperCase());

const peaceTermInputSchema = z.object({
  termKind: z
    .enum(["white_peace", "indemnity", "demilitarisation", "region_cession", "regime_change"])
    .default("white_peace"),
  indemnityAmount: z.number().finite().positive().optional(),
  indemnityPayer: countryCodeSchema.optional(),
  demilitarisationTurns: z.number().int().min(1).max(240).optional(),
  regionId: z.string().trim().min(1).max(64).optional(),
  regionName: z.string().trim().min(1).max(120).optional(),
  cedingCountry: countryCodeSchema.optional(),
  receivingCountry: countryCodeSchema.optional(),
  targetSystem: z.enum(["parliamentaryRepublic", "presidential", "onePartyState"]).optional(),
  rulingPartyId: z.number().int().positive().optional(),
  justification: z.string().trim().min(1).max(1000).optional(),
});

export const antagonistActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.enum(["vote_org_yes", "vote_org_no"]),
    pendingItemId: z.string().trim().min(1),
    pendingKind: z.enum(["membership", "legislation", "leadership"]),
    organizationId: z.string().trim().min(1).optional(),
    targetCountryId: countryCodeSchema.optional(),
  }),
  z.object({
    type: z.enum([
      "propose_fta",
      "propose_sanctions",
      "propose_aid",
      "endorse_country",
      "condemn_country",
      "support_war",
      "join_war",
    ]),
    organizationId: z.string().trim().min(1),
    targetCountryId: countryCodeSchema,
    conflictId: z.string().trim().min(1).optional(),
    conflictSide: z.enum(["A", "B"]).optional(),
  }),
  z.object({
    type: z.enum(["raise_tariff", "lower_tariff"]),
    targetCountryId: countryCodeSchema,
  }),
  z.object({
    type: z.literal("impose_embargo"),
    targetCountryId: countryCodeSchema,
    commodity: z.string().trim().min(1).max(64).optional(),
    direction: z.enum(["export", "import", "both"]).optional(),
    durationTurns: z.number().int().min(1).max(TRADE_EMBARGO_MAX_DURATION_TURNS).optional(),
  }),
  z.object({
    type: z.literal("lift_embargo"),
    targetCountryId: countryCodeSchema,
  }),
  z.object({
    type: z.enum(["conduct_war", "seek_peace"]),
    conflictId: z.string().trim().min(1),
    targetCountryId: countryCodeSchema.optional(),
  }),
  z.object({
    type: z.literal("cyber_op"),
  }),
  z.object({
    type: z.literal("crisis_lever"),
    interactionId: z.string().trim().min(1),
    optionId: z.string().trim().min(1),
  }),
  peaceTermInputSchema.extend({
    type: z.literal("peace_offer_create"),
    conflictId: z.string().trim().min(1),
    targetCountryId: countryCodeSchema,
  }),
  z.object({
    type: z.literal("peace_offer_accept"),
    offerId: z.string().trim().min(1),
  }),
  z.object({
    type: z.literal("peace_offer_reject"),
    offerId: z.string().trim().min(1),
  }),
  peaceTermInputSchema.extend({
    type: z.literal("peace_offer_counter"),
    offerId: z.string().trim().min(1),
  }),
  z.object({
    type: z.literal("state_announcement"),
    title: z.string().trim().min(1).max(120),
    message: z.string().trim().min(1).max(1200),
  }),
  z.object({
    type: z.literal("wire_communique"),
    headline: z.string().trim().min(1).max(180),
    body: z.string().trim().min(1).max(1200).optional(),
  }),
  z.object({
    type: z.literal("nationalize_foreign_asset"),
    sectorId: z.string().trim().min(1).optional(),
    targetSectorId: z.string().trim().min(1).optional(),
    targetCorporationId: z.string().trim().min(1).optional(),
    corporationId: z.string().trim().min(1).optional(),
    targetCountryId: countryCodeSchema.optional(),
    compensationTier: z.enum(["fair", "discounted", "seizure"]).optional(),
  }),
  z.object({
    type: z.literal("send_diplomatic_thread"),
    targetCountryId: countryCodeSchema,
    intent: z.enum(DIPLOMATIC_THREAD_INTENTS),
    subject: z.string().trim().min(2).max(140),
    body: z.string().trim().min(2).max(1200),
    deadlineTurns: z.number().int().min(6).max(96).optional(),
    ultimatumConsequence: z
      .object({
        kind: z.enum(ULTIMATUM_CONSEQUENCES),
        commodity: z.string().trim().min(1).max(64).optional(),
        durationTurns: z.number().int().min(6).max(120).optional(),
      })
      .optional(),
  }),
  z.object({
    type: z.literal("respond_diplomatic_thread"),
    threadId: z.string().trim().min(1),
    responseAction: z.enum(["reply", "accept", "reject", "withdraw"]),
    body: z.string().trim().min(1).max(1200),
  }),
  z.object({
    type: z.literal("propose_lend_lease"),
    targetCountryId: countryCodeSchema,
    amountAnchor: z.number().finite().positive(),
    purpose: z.enum(LEND_LEASE_PURPOSES),
    note: z.string().trim().min(1).max(400),
    conflictId: z.string().trim().min(1).optional(),
  }),
  z.object({
    type: z.literal("impose_secondary_sanction"),
    targetCountryId: countryCodeSchema,
    commodity: z.string().trim().min(1).max(64).optional(),
    durationTurns: z.number().int().min(1).max(TRADE_EMBARGO_MAX_DURATION_TURNS).optional(),
  }),
  z.object({
    type: z.literal("attach_vote_speech"),
    organizationId: z.string().trim().min(1),
    ballotId: z.string().trim().min(1),
    stance: z.enum(["yes", "no", "abstain", "veto"]),
    speech: z.string().trim().min(2).max(600),
  }),
  z.object({
    type: z.literal("propose_org_amendment"),
    organizationId: z.string().trim().min(1),
    parentBallotId: z.string().trim().min(1),
    changeKind: z.enum([
      "narrow_scope",
      "adjust_duration",
      "soften_to_talks",
      "increase_enforcement",
    ]),
    summary: z.string().trim().min(4).max(400),
  }),
  z.object({
    type: z.literal("org_enforcement_action"),
    organizationId: z.string().trim().min(1),
    kind: z.enum(ORG_ACTION_KINDS),
    title: z.string().trim().min(3).max(140),
    rationale: z.string().trim().min(3).max(600),
    targetCountryId: countryCodeSchema.optional(),
    conflictId: z.string().trim().min(1).optional(),
    durationTurns: z.number().int().min(6).max(240).optional(),
  }),
  z.object({
    type: z.literal("host_org_summit"),
    organizationId: z.string().trim().min(1),
    theme: z.enum(["security", "trade", "climate_ai", "emergency_crisis"]),
    title: z.string().trim().min(3).max(140),
    communique: z.string().trim().min(4).max(1200),
    attendees: z.array(countryCodeSchema).max(20).optional(),
  }),
  z.object({
    type: z.literal("set_legislative_agenda"),
    items: z
      .array(
        z.object({
          domain: z.string().trim().min(1).max(48),
          direction: z.enum(["raise", "lower", "hold"]),
          priority: z.number().finite().min(0.1).max(1).optional(),
          target: z.number().finite().min(0).max(100).optional(),
        })
      )
      .min(1)
      .max(5),
    overrideAutoproposals: z.boolean().optional(),
    durationTurns: z.number().int().min(1).max(192).optional(),
  }),
  z.object({
    type: z.literal("set_strategic_goal"),
    targetCountryId: countryCodeSchema,
    kind: z.enum(STRATEGIC_GOAL_KINDS),
    priority: z.number().int().min(1).max(5).optional(),
    status: z.enum(STRATEGIC_GOAL_STATUSES).optional(),
    note: z.string().trim().min(1).max(400),
  }),
  z.object({
    type: z.literal("send_diplomatic_note"),
    targetCountryId: countryCodeSchema,
    kind: z.enum(DIPLOMATIC_NOTE_KINDS),
    subject: z.string().trim().min(1).max(120),
    message: z.string().trim().min(1).max(800),
    ttlTurns: z.number().int().min(1).max(MAX_DIPLOMATIC_NOTE_TTL_TURNS).optional(),
    organizationId: z.string().trim().min(1).optional(),
    conflictId: z.string().trim().min(1).optional(),
  }),
  z.object({
    type: z.literal("nuclear_strike"),
    targetCountryId: countryCodeSchema.optional(),
  }),
  z.object({
    type: z.literal("no_action"),
  }),
]);

export const antagonistActSchema = z.object({
  action: antagonistActionSchema,
  rationale: z.string().trim().min(1).max(1000),
  policyGoals: z
    .union([z.array(z.string().trim().min(1).max(120)).max(4), z.string().trim().min(1).max(400)])
    .optional(),
  modelUsed: z.string().trim().min(1).max(128).optional(),
  fallbackUsed: z.boolean().optional(),
  dryRun: z.boolean().optional(),
});

export type AntagonistActInput = z.infer<typeof antagonistActSchema>;

export interface AntagonistActOutcome {
  status: number;
  body: Record<string, unknown>;
}

const DOMAIN_FOREIGN_POLICY_ACTIONS: ReadonlySet<string> = new Set([
  "vote_org_yes",
  "vote_org_no",
  "propose_fta",
  "propose_sanctions",
  "propose_aid",
  "endorse_country",
  "condemn_country",
  "raise_tariff",
  "lower_tariff",
  "support_war",
  "join_war",
  "conduct_war",
  "seek_peace",
]);

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: number }).code === 11000
  );
}

function isValidCountry(code: string | undefined): code is CountryId {
  return typeof code === "string" && code in COUNTRY_CONFIGS;
}

function extractTargetFields(action: AntagonistActInput["action"]): {
  targetCountryId?: string;
  conflictId?: string;
  organizationId?: string;
} {
  const rec = action as Record<string, unknown>;
  return {
    targetCountryId: typeof rec.targetCountryId === "string" ? rec.targetCountryId : undefined,
    conflictId: typeof rec.conflictId === "string" ? rec.conflictId : undefined,
    organizationId: typeof rec.organizationId === "string" ? rec.organizationId : undefined,
  };
}

function buildPeaceTerm(
  input: z.infer<typeof peaceTermInputSchema>,
  fallbackPayer: CountryId
): { ok: true; term: PeaceTerm } | { ok: false; error: string } {
  if (input.termKind === "white_peace") {
    return { ok: true, term: { kind: "white_peace" } };
  }
  if (input.termKind === "demilitarisation") {
    if (!input.demilitarisationTurns) {
      return { ok: false, error: "demilitarisationTurns is required for demilitarisation terms." };
    }
    return { ok: true, term: { kind: "demilitarisation", turns: input.demilitarisationTurns } };
  }
  if (input.termKind === "region_cession") {
    if (!input.regionId || !input.regionName) {
      return { ok: false, error: "regionId and regionName are required for region_cession terms." };
    }
    const ceding = input.cedingCountry ?? fallbackPayer;
    const receiving = input.receivingCountry;
    if (!isValidCountry(ceding) || !isValidCountry(receiving)) {
      return {
        ok: false,
        error: "Valid cedingCountry and receivingCountry codes are required for region_cession.",
      };
    }
    return {
      ok: true,
      term: {
        kind: "region_cession",
        regionId: input.regionId,
        regionName: input.regionName,
        cedingCountry: ceding,
        receivingCountry: receiving,
      },
    };
  }
  if (input.termKind === "regime_change") {
    if (!input.targetSystem) {
      return { ok: false, error: "targetSystem is required for regime_change terms." };
    }
    return {
      ok: true,
      term: {
        kind: "regime_change",
        targetSystem: input.targetSystem as GovernmentType,
        ...(input.rulingPartyId != null ? { rulingPartyId: input.rulingPartyId } : {}),
      },
    };
  }
  if (!input.indemnityAmount) {
    return { ok: false, error: "indemnityAmount is required for indemnity terms." };
  }
  const payer = input.indemnityPayer ?? fallbackPayer;
  if (!isValidCountry(payer)) {
    return { ok: false, error: "Invalid indemnity payer country." };
  }
  return { ok: true, term: { kind: "indemnity", payer, amount: input.indemnityAmount } };
}

async function loadPeaceTermValidationContext(
  db: Db,
  term: PeaceTerm,
  targetCountry: CountryId
): Promise<
  | {
      ok: true;
      maxAmount?: number;
      targetSystem?: GovernmentType;
      targetPartyIds?: number[] | null;
    }
  | { ok: false; error: string }
> {
  if (term.kind === "indemnity") {
    const payerBudget = await federalBudgetCollection<{ gdp?: number }>(db).findOne(
      { countryId: term.payer },
      { projection: { gdp: 1 } }
    );
    const cap = maxIndemnityForGdp(payerBudget?.gdp);
    if (cap === null) {
      return { ok: false, error: "Payer GDP is unavailable to bound indemnity." };
    }
    return { ok: true, maxAmount: cap };
  }
  if (term.kind === "region_cession") {
    const geo = await loadRegionCessionGeography(db, term.cedingCountry, term.receivingCountry);
    const geoCheck = validateRegionCessionGeography(
      {
        regionId: term.regionId,
        cedingCountry: term.cedingCountry,
        receivingCountry: term.receivingCountry,
      },
      {
        regions: geo.regions,
        capitalRegionId: geo.capitalRegionId,
        borderingRegionIds: [...(geo.borders.get(term.regionId) ?? [])],
      }
    );
    if (!geoCheck.ok) return { ok: false, error: geoCheck.error };
    return { ok: true };
  }
  if (term.kind === "regime_change") {
    const targetConfig = COUNTRY_CONFIGS[targetCountry];
    const targetPartyIds =
      term.rulingPartyId != null ? await loadPartySequentialIds(db, targetCountry) : null;
    return {
      ok: true,
      targetSystem: targetConfig?.governmentType,
      targetPartyIds,
    };
  }
  return { ok: true };
}

function buildForeignPolicyChoice(action: AntagonistActInput["action"]): ForeignPolicyChoice {
  const rec = action as Record<string, unknown>;
  return {
    type: action.type as ForeignPolicyActionType,
    score: 100,
    ...(isValidCountry(rec.targetCountryId as string | undefined)
      ? { targetCountryId: rec.targetCountryId as CountryId }
      : {}),
    ...(typeof rec.organizationId === "string" ? { organizationId: rec.organizationId } : {}),
    ...(typeof rec.conflictId === "string" ? { conflictId: rec.conflictId } : {}),
    ...(rec.conflictSide === "A" || rec.conflictSide === "B"
      ? { conflictSide: rec.conflictSide }
      : {}),
    ...(typeof rec.pendingItemId === "string" ? { pendingItemId: rec.pendingItemId } : {}),
    ...(rec.pendingKind === "membership" ||
    rec.pendingKind === "legislation" ||
    rec.pendingKind === "leadership"
      ? { pendingKind: rec.pendingKind }
      : {}),
    reasons: ["Project Evil Keir strategic action."],
  };
}

interface RecordAuditInput {
  db: Db;
  countryId: CountryId;
  turn: number;
  mode: EvilKeirConfig["mode"];
  stage: ReturnType<typeof foreignPolicyStageFrom>;
  head: Pick<NPP, "_id" | "name">;
  actionKind: AntagonistActionKind;
  selected: ForeignPolicyChoice | null;
  targetCountryId?: string;
  conflictId?: string;
  organizationId?: string;
  acted: boolean;
  executed: boolean;
  executionStatus: PersistedForeignPolicyDecision["executionStatus"];
  executionNote: string;
  modelUsed: string | null;
  fallbackUsed: boolean;
  rationale: string;
  guardrailBlockReason: string | null;
  now: Date;
}

async function recordEvilKeirDecision(input: RecordAuditInput): Promise<string> {
  const id = new ObjectId();
  const doc: PersistedForeignPolicyDecision = {
    _id: id,
    countryId: input.countryId,
    turn: input.turn,
    mode: input.mode,
    stage: input.stage,
    headNppId: input.head._id,
    headNppName: input.head.name,
    selected: input.selected,
    alternatives: [],
    acted: input.acted,
    executionStatus: input.executionStatus,
    executionNote: input.executionNote,
    source: "evil-keir",
    modelUsed: input.modelUsed,
    fallbackUsed: input.fallbackUsed,
    rationale: input.rationale,
    executed: input.executed,
    guardrailBlockReason: input.guardrailBlockReason,
    antagonistActionKind: input.actionKind,
    ...(isValidCountry(input.targetCountryId) ? { targetCountryId: input.targetCountryId } : {}),
    ...(input.conflictId ? { conflictId: input.conflictId } : {}),
    ...(input.organizationId ? { organizationId: input.organizationId } : {}),
    createdAt: input.now,
  };

  const decisions = nppForeignPolicyDecisionsCollection<PersistedForeignPolicyDecision>(input.db);
  try {
    await decisions.insertOne(doc);
    return id.toString();
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    await decisions.updateOne(
      { countryId: input.countryId, turn: input.turn },
      {
        $push: {
          evilKeirAuditTrail: {
            actionKind: input.actionKind,
            executed: input.executed,
            executionStatus: input.executionStatus,
            executionNote: input.executionNote,
            modelUsed: input.modelUsed,
            fallbackUsed: input.fallbackUsed,
            rationale: input.rationale,
            guardrailBlockReason: input.guardrailBlockReason,
            createdAt: input.now,
          },
        },
      }
    );
    return id.toString();
  }
}

/** Validates, guardrail-checks, audits, and dispatches one Project Evil Keir action. */
export async function executeAntagonistAction(
  db: Db,
  countryId: CountryId,
  input: AntagonistActInput,
  now = new Date()
): Promise<AntagonistActOutcome> {
  const [gameState, countryState, government, budget, approval, units] = await Promise.all([
    gameStateCollection<{
      _id: string;
      currentTurn?: number;
      preset?: string;
      resetWorldId?: string;
      metricsSystemVersion?: GameState["metricsSystemVersion"];
      legislationSystemVersion?: GameState["legislationSystemVersion"];
      resetVersionSeeds?: GameState["resetVersionSeeds"];
      nppForeignPolicyStage?: string;
      evilKeirConfig?: Partial<EvilKeirConfig>;
    }>(db).findOne(
      { _id: "current" },
      {
        projection: {
          currentTurn: 1,
          preset: 1,
          resetWorldId: 1,
          metricsSystemVersion: 1,
          legislationSystemVersion: 1,
          resetVersionSeeds: 1,
          nppForeignPolicyStage: 1,
          evilKeirConfig: 1,
        },
      }
    ),
    countryGameStatesCollection(db).findOne(
      { _id: countryId },
      { projection: { externalForeignPolicyController: 1 } }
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
    federalBudgetCollection<{ debtToGdpRatio?: number }>(db).findOne(
      { countryId },
      { projection: { debtToGdpRatio: 1 } }
    ),
    governmentApprovalsCollection(db).findOne(
      { _id: countryId },
      { projection: { approvalRating: 1 } }
    ),
    militaryUnitsCollection(db)
      .find(
        { countryId },
        { projection: { theaterId: 1, personnel: 1, readiness: 1, readyAtTurn: 1 } }
      )
      .toArray(),
  ]);

  const config = resolveEvilKeirConfig(gameState?.evilKeirConfig);
  const currentTurn = gameState?.currentTurn ?? 0;
  const stage = foreignPolicyStageFrom(gameState?.nppForeignPolicyStage);
  const modelUsed = input.modelUsed ?? null;
  const fallbackUsed = input.fallbackUsed === true;

  if (!config.enabled || config.mode === "off") {
    return {
      status: 409,
      body: { ok: false, error: "Evil Keir is disabled.", mode: config.mode },
    };
  }
  const headOwnership = await inspectGovernmentHeadOwnership(
    db,
    countryId,
    government,
    gameState?.preset
  );
  if (headOwnership.hasPlayerHead) {
    return {
      status: 409,
      body: {
        ok: false,
        error: "Evil Keir stands down while a human player leads this country.",
        skipReason: "player-led",
      },
    };
  }
  if (
    !isEvilKeirTargetedCountry(
      config,
      countryId,
      countryState?.externalForeignPolicyController,
      headOwnership
    )
  ) {
    return {
      status: 403,
      body: { ok: false, error: "Country is not under Evil Keir control." },
    };
  }

  const isShadowRun = config.mode === "shadow" || input.dryRun === true;
  const resolvedHead = await resolveAntagonistHead(db, countryId, government, {
    preset: gameState?.preset,
    requireFormedForFormationHead: true,
  });
  if (!resolvedHead && !isShadowRun) {
    return {
      status: 409,
      body: { ok: false, error: "Country has no formed government head NPP." },
    };
  }
  const auditHead: Pick<NPP, "_id" | "name"> =
    resolvedHead?.npp ?? createShadowPlaceholderHead(countryId);

  const recentDecisions = await nppForeignPolicyDecisionsCollection<PersistedForeignPolicyDecision>(
    db
  )
    .find(
      {
        countryId,
        source: "evil-keir",
        turn: { $gte: Math.max(0, currentTurn - 48) },
      },
      {
        projection: {
          turn: 1,
          source: 1,
          acted: 1,
          antagonistActionKind: 1,
          targetCountryId: 1,
          conflictId: 1,
          organizationId: 1,
          selected: 1,
        },
      }
    )
    .sort({ turn: -1 })
    .limit(100)
    .toArray();

  const history: AntagonistDecisionHistoryEntry[] = recentDecisions.map((d) => ({
    turn: d.turn,
    actionKind: d.antagonistActionKind ?? d.selected?.type ?? "no_action",
    targetCountryId: d.targetCountryId ?? d.selected?.targetCountryId,
    conflictId: d.conflictId ?? d.selected?.conflictId,
    organizationId: d.organizationId ?? d.selected?.organizationId,
    acted: d.acted,
    source: d.source,
  }));

  const rationaleCheck = sanitizeDiplomaticText(input.rationale, {
    minLength: 1,
    maxLength: 1000,
    truncate: true,
  });
  if (!rationaleCheck.ok) {
    const reason = `text_safety:${rationaleCheck.rejectedReason ?? "invalid"}`;
    const decisionId = await recordEvilKeirDecision({
      db,
      countryId,
      turn: currentTurn,
      mode: config.mode,
      stage,
      head: auditHead,
      actionKind: input.action.type,
      selected: null,
      acted: false,
      executed: false,
      executionStatus: "rejected",
      executionNote: `Blocked by text safety check (${reason}).`,
      modelUsed,
      fallbackUsed,
      rationale: "[rejected]",
      guardrailBlockReason: reason,
      now,
    });
    return {
      status: 200,
      body: {
        ok: true,
        executed: false,
        mode: config.mode,
        guardrailBlockReason: reason,
        decisionId,
      },
    };
  }

  let sanitizedTitle = "";
  let sanitizedMessage = "";
  let sanitizedHeadline = "";
  let sanitizedBody = "";
  let sanitizedSubject = "";
  let sanitizedNote = "";
  let sanitizedJustification: string | undefined;

  if (input.action.type === "state_announcement") {
    const titleRes = sanitizeDiplomaticText(input.action.title, { maxLength: 120 });
    const msgRes = sanitizeDiplomaticText(input.action.message, { maxLength: 1200 });
    if (!titleRes.ok || !msgRes.ok) {
      const reason = `text_safety:${(!titleRes.ok ? titleRes.rejectedReason : msgRes.rejectedReason) ?? "invalid"}`;
      const decisionId = await recordEvilKeirDecision({
        db,
        countryId,
        turn: currentTurn,
        mode: config.mode,
        stage,
        head: auditHead,
        actionKind: input.action.type,
        selected: null,
        acted: false,
        executed: false,
        executionStatus: "rejected",
        executionNote: `Blocked diplomatic announcement (${reason}).`,
        modelUsed,
        fallbackUsed,
        rationale: rationaleCheck.sanitized,
        guardrailBlockReason: reason,
        now,
      });
      return {
        status: 200,
        body: {
          ok: true,
          executed: false,
          mode: config.mode,
          guardrailBlockReason: reason,
          decisionId,
        },
      };
    }
    sanitizedTitle = titleRes.sanitized;
    sanitizedMessage = msgRes.sanitized;
  } else if (input.action.type === "wire_communique") {
    const headlineRes = sanitizeDiplomaticText(input.action.headline, { maxLength: 180 });
    const bodyRes = input.action.body
      ? sanitizeDiplomaticText(input.action.body, { maxLength: 1200 })
      : { ok: true, sanitized: "" };
    if (!headlineRes.ok || !bodyRes.ok) {
      const reason = `text_safety:${(!headlineRes.ok ? headlineRes.rejectedReason : bodyRes.rejectedReason) ?? "invalid"}`;
      const decisionId = await recordEvilKeirDecision({
        db,
        countryId,
        turn: currentTurn,
        mode: config.mode,
        stage,
        head: auditHead,
        actionKind: input.action.type,
        selected: null,
        acted: false,
        executed: false,
        executionStatus: "rejected",
        executionNote: `Blocked wire communique (${reason}).`,
        modelUsed,
        fallbackUsed,
        rationale: rationaleCheck.sanitized,
        guardrailBlockReason: reason,
        now,
      });
      return {
        status: 200,
        body: {
          ok: true,
          executed: false,
          mode: config.mode,
          guardrailBlockReason: reason,
          decisionId,
        },
      };
    }
    sanitizedHeadline = headlineRes.sanitized;
    sanitizedBody = bodyRes.sanitized;
  } else if (input.action.type === "set_strategic_goal") {
    const noteRes = sanitizeDiplomaticText(input.action.note, { maxLength: 400 });
    if (!noteRes.ok) {
      const reason = `text_safety:${noteRes.rejectedReason ?? "invalid"}`;
      const decisionId = await recordEvilKeirDecision({
        db,
        countryId,
        turn: currentTurn,
        mode: config.mode,
        stage,
        head: auditHead,
        actionKind: input.action.type,
        selected: null,
        acted: false,
        executed: false,
        executionStatus: "rejected",
        executionNote: `Blocked strategic goal note (${reason}).`,
        modelUsed,
        fallbackUsed,
        rationale: rationaleCheck.sanitized,
        guardrailBlockReason: reason,
        now,
      });
      return {
        status: 200,
        body: {
          ok: true,
          executed: false,
          mode: config.mode,
          guardrailBlockReason: reason,
          decisionId,
        },
      };
    }
    sanitizedNote = noteRes.sanitized;
  } else if (input.action.type === "send_diplomatic_note") {
    const subjectRes = sanitizeDiplomaticText(input.action.subject, { maxLength: 120 });
    const msgRes = sanitizeDiplomaticText(input.action.message, { maxLength: 800 });
    if (!subjectRes.ok || !msgRes.ok) {
      const reason = `text_safety:${(!subjectRes.ok ? subjectRes.rejectedReason : msgRes.rejectedReason) ?? "invalid"}`;
      const decisionId = await recordEvilKeirDecision({
        db,
        countryId,
        turn: currentTurn,
        mode: config.mode,
        stage,
        head: auditHead,
        actionKind: input.action.type,
        selected: null,
        acted: false,
        executed: false,
        executionStatus: "rejected",
        executionNote: `Blocked diplomatic note (${reason}).`,
        modelUsed,
        fallbackUsed,
        rationale: rationaleCheck.sanitized,
        guardrailBlockReason: reason,
        now,
      });
      return {
        status: 200,
        body: {
          ok: true,
          executed: false,
          mode: config.mode,
          guardrailBlockReason: reason,
          decisionId,
        },
      };
    }
    sanitizedSubject = subjectRes.sanitized;
    sanitizedMessage = msgRes.sanitized;
  } else if (
    input.action.type === "peace_offer_create" ||
    input.action.type === "peace_offer_counter"
  ) {
    if (input.action.justification) {
      const justRes = sanitizeDiplomaticText(input.action.justification, { maxLength: 1000 });
      if (!justRes.ok) {
        const reason = `text_safety:${justRes.rejectedReason ?? "invalid"}`;
        const decisionId = await recordEvilKeirDecision({
          db,
          countryId,
          turn: currentTurn,
          mode: config.mode,
          stage,
          head: auditHead,
          actionKind: input.action.type,
          selected: null,
          acted: false,
          executed: false,
          executionStatus: "rejected",
          executionNote: `Blocked peace offer justification (${reason}).`,
          modelUsed,
          fallbackUsed,
          rationale: rationaleCheck.sanitized,
          guardrailBlockReason: reason,
          now,
        });
        return {
          status: 200,
          body: {
            ok: true,
            executed: false,
            mode: config.mode,
            guardrailBlockReason: reason,
            decisionId,
          },
        };
      }
      sanitizedJustification = justRes.sanitized;
    }
  }

  const readyReserves = units.filter(
    (unit) =>
      unit.theaterId === "reserve" &&
      unit.personnel > 0 &&
      (unit.readyAtTurn == null || unit.readyAtTurn <= currentTurn)
  );
  const militaryReadiness =
    readyReserves.length > 0
      ? readyReserves.reduce((sum, u) => sum + u.readiness, 0) / readyReserves.length
      : undefined;

  const targets = extractTargetFields(input.action);
  let resolvedNationalization: ForeignNationalizationResolution | null = null;
  if (input.action.type === "nationalize_foreign_asset") {
    resolvedNationalization = await resolveForeignNationalizationTarget(
      db,
      countryId,
      input.action
    );
    if (resolvedNationalization.ok) {
      targets.targetCountryId = resolvedNationalization.target.ownerCountryId;
    }
  }
  const pressureActive =
    input.action.type === "nationalize_foreign_asset"
      ? await hasAntagonistPressure(db, countryId, currentTurn)
      : false;
  const guardrail = evaluateAntagonistGuardrails({
    config,
    currentTurn,
    actionKind: input.action.type,
    targetCountryId: targets.targetCountryId,
    conflictId: targets.conflictId,
    organizationId: targets.organizationId,
    recentDecisions: history,
    militaryReadiness,
    debtToGdpRatio: budget?.debtToGdpRatio,
    approvalRating: approval?.approvalRating,
    isNuclearAction: input.action.type === "nuclear_strike",
    pressureActive,
  });

  const selectedChoice = DOMAIN_FOREIGN_POLICY_ACTIONS.has(input.action.type)
    ? buildForeignPolicyChoice(input.action)
    : null;

  if (!guardrail.allowed) {
    const decisionId = await recordEvilKeirDecision({
      db,
      countryId,
      turn: currentTurn,
      mode: config.mode,
      stage,
      head: auditHead,
      actionKind: input.action.type,
      selected: selectedChoice,
      acted: false,
      executed: false,
      executionStatus: "rejected",
      executionNote: `Blocked by Evil Keir guardrail: ${guardrail.reason}.`,
      modelUsed,
      fallbackUsed,
      rationale: rationaleCheck.sanitized,
      guardrailBlockReason: guardrail.reason ?? "guardrail_blocked",
      now,
    });
    return {
      status: 200,
      body: {
        ok: true,
        executed: false,
        mode: config.mode,
        guardrailBlockReason: guardrail.reason,
        decisionId,
      },
    };
  }

  if (isShadowRun) {
    const decisionId = await recordEvilKeirDecision({
      db,
      countryId,
      turn: currentTurn,
      mode: "shadow",
      stage,
      head: auditHead,
      actionKind: input.action.type,
      selected: selectedChoice,
      acted: false,
      executed: false,
      executionStatus: "planned",
      executionNote: "Shadow mode recorded Evil Keir intent without changing world state.",
      modelUsed,
      fallbackUsed,
      rationale: rationaleCheck.sanitized,
      guardrailBlockReason: null,
      now,
    });
    return {
      status: 200,
      body: {
        ok: true,
        executed: false,
        shadow: true,
        mode: config.mode,
        decisionId,
      },
    };
  }

  const head = resolvedHead?.npp;
  if (!head) {
    return {
      status: 409,
      body: { ok: false, error: "Country has no formed government head NPP." },
    };
  }

  if (input.action.type !== "no_action") {
    const refusal = await rejectDuringTurn(db);
    if (refusal) {
      const errBody = (await refusal.json().catch(() => null)) as { error?: string } | null;
      return {
        status: refusal.status,
        body: { ok: false, error: errBody?.error ?? "Turn is currently processing." },
      };
    }
  }

  const countryName = COUNTRY_CONFIGS[countryId]?.name ?? countryId;
  let acted = false;
  let note = "No action taken.";
  let executionStatus: PersistedForeignPolicyDecision["executionStatus"] = "no_action";
  let agendaFallback = false;

  const isLegislationV2 =
    resetSystemVersionsForCountry(
      {
        preset: gameState?.preset,
        resetWorldId: gameState?.resetWorldId,
        metricsSystemVersion: gameState?.metricsSystemVersion,
        legislationSystemVersion: gameState?.legislationSystemVersion,
        resetVersionSeeds: gameState?.resetVersionSeeds,
      } satisfies Partial<GameState>,
      RESET_V2_READY,
      countryId
    ).legislation === "v2";

  const action = input.action;
  if (action.type === "no_action") {
    acted = false;
    executionStatus = "no_action";
    note = "Evil Keir elected to hold position this turn.";
  } else if (
    (action.type === "raise_tariff" || action.type === "lower_tariff") &&
    isLegislationV2
  ) {
    if (!isValidCountry(action.targetCountryId)) {
      note = "Invalid tariff target country.";
      executionStatus = "rejected";
    } else if (!government) {
      note =
        "Legislation v2 blocks autonomous legacy tariff bills and no government formation exists to record a trade directive.";
      executionStatus = "rejected";
    } else {
      const direction = action.type === "raise_tariff" ? "raise" : "lower";
      const targetName = COUNTRY_CONFIGS[action.targetCountryId]?.name ?? action.targetCountryId;
      const nextAgenda = applyCoalitionAgendaDirective({
        existing: government.governingAgenda,
        items: [
          {
            domain: "trade",
            direction,
            priority: 1,
            target: direction === "raise" ? 75 : 40,
          },
        ],
        overrideAutoproposals: true,
        currentTurn,
        expiresTurn: currentTurn + 48,
        rationale: `${action.type} directive toward ${targetName} (legislation v2).`,
      });
      await governmentFormationsCollection(db).updateOne(
        { _id: countryId },
        { $set: { governingAgenda: nextAgenda, updatedAt: now } }
      );
      acted = true;
      agendaFallback = true;
      executionStatus = "executed";
      note = `Legislation v2 disables autonomous legacy tariff bills; persisted coalition trade agenda directive (${action.type} target=${action.targetCountryId}) without creating a legacy bill.`;
    }
  } else if (DOMAIN_FOREIGN_POLICY_ACTIONS.has(action.type) && selectedChoice) {
    const result = await executeForeignPolicyChoice(
      db,
      countryId,
      head,
      selectedChoice,
      currentTurn,
      now
    );
    acted = result.acted;
    note = result.note;
    executionStatus = acted ? "executed" : "rejected";
  } else if (action.type === "impose_embargo") {
    const commodity = action.commodity ?? "all";
    if (!isValidCountry(action.targetCountryId)) {
      note = "Invalid embargo target country.";
      executionStatus = "rejected";
    } else if (
      commodity !== "all" &&
      !Object.prototype.hasOwnProperty.call(COMMODITY_BASE_PRICES, commodity)
    ) {
      note = "Invalid embargo commodity.";
      executionStatus = "rejected";
    } else {
      const result = await imposeEmbargo(db, {
        sourceCountry: countryId,
        targetCountry: action.targetCountryId,
        commodity: commodity as CommodityType | "all",
        direction: action.direction ?? "both",
        mode: "block",
        durationTurns: action.durationTurns ?? 24,
        currentTurn,
        createdBy: head._id,
      });
      acted = result.ok;
      note = result.ok ? `Imposed embargo ${result.embargoId.toString()}.` : result.error;
      executionStatus = acted ? "executed" : "rejected";
    }
  } else if (action.type === "lift_embargo") {
    if (!isValidCountry(action.targetCountryId)) {
      note = "Invalid embargo target country.";
      executionStatus = "rejected";
    } else {
      const existing = await tradeEmbargoesCollection<TradeEmbargo>(db).findOne({
        sourceCountry: countryId,
        targetCountry: action.targetCountryId,
        $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: currentTurn } }],
      });
      if (!existing) {
        note = "No active embargo found for this country pair.";
        executionStatus = "rejected";
      } else {
        const result = await liftEmbargo(db, existing._id, countryId);
        acted = result.ok;
        note = result.ok ? `Lifted embargo ${existing._id.toString()}.` : result.error;
        executionStatus = acted ? "executed" : "rejected";
      }
    }
  } else if (action.type === "cyber_op") {
    const cyberResult = await processAutonomousCyber(db, countryId, head, currentTurn);
    acted = cyberResult !== "none";
    note = `Cyber operation outcome: ${cyberResult}.`;
    executionStatus = acted ? "executed" : "no_action";
  } else if (action.type === "crisis_lever") {
    if (!ObjectId.isValid(action.interactionId)) {
      note = "Invalid crisis interaction id.";
      executionStatus = "rejected";
    } else {
      try {
        await submitCrisisDecision(
          db,
          new ObjectId(action.interactionId),
          action.optionId,
          head._id,
          countryId,
          ["headOfState", "cabinet", "any"]
        );
        acted = true;
        note = `Submitted crisis lever option ${action.optionId}.`;
        executionStatus = "executed";
      } catch (err) {
        note = err instanceof Error ? err.message : String(err);
        executionStatus = "rejected";
      }
    }
  } else if (action.type === "peace_offer_create") {
    if (!isValidCountry(action.targetCountryId)) {
      note = "Invalid peace offer target country.";
      executionStatus = "rejected";
    } else {
      const conflict = await getConflict(db, action.conflictId);
      const termResult = buildPeaceTerm(action, action.targetCountryId);
      if (!conflict) {
        note = "Referenced conflict does not exist.";
        executionStatus = "rejected";
      } else if (!termResult.ok) {
        note = termResult.error;
        executionStatus = "rejected";
      } else {
        const validationCtx = await loadPeaceTermValidationContext(
          db,
          termResult.term,
          action.targetCountryId
        );
        const leaver: CountryId =
          termResult.term.kind === "region_cession" ? termResult.term.cedingCountry : countryId;
        const check = !validationCtx.ok
          ? { ok: false as const, error: validationCtx.error }
          : validatePeaceOffer(
              conflict,
              countryId,
              action.targetCountryId,
              termResult.term,
              leaver,
              validationCtx.maxAmount,
              validationCtx.targetSystem,
              validationCtx.targetPartyIds
            );
        if (!check.ok) {
          note = check.error;
          executionStatus = "rejected";
        } else if (
          await findLiveOffer(db, conflict._id, countryId, action.targetCountryId, currentTurn)
        ) {
          note = "A live peace offer already exists for this pair and conflict.";
          executionStatus = "rejected";
        } else {
          const offer: Omit<PeaceOfferDoc, "_id"> = {
            conflictId: conflict._id,
            fromCountry: countryId,
            toCountry: action.targetCountryId,
            leaver,
            term: termResult.term,
            ...(sanitizedJustification ? { justification: sanitizedJustification } : {}),
            status: "pending",
            offeredTurn: currentTurn,
            expiresTurn: currentTurn + PEACE_OFFER_DURATION_TURNS,
            offeredBy: head._id.toString(),
          };
          const inserted = await getPeaceOffersCollection(db).insertOne(offer as PeaceOfferDoc);
          acted = true;
          note = `Opened peace offer ${inserted.insertedId.toString()}.`;
          executionStatus = "executed";
        }
      }
    }
  } else if (action.type === "peace_offer_accept") {
    if (!ObjectId.isValid(action.offerId)) {
      note = "Invalid peace offer id.";
      executionStatus = "rejected";
    } else {
      const offer = await getPeaceOffersCollection(db).findOne({
        _id: new ObjectId(action.offerId),
      });
      if (!offer || !isOfferLive(offer, currentTurn) || offer.toCountry !== countryId) {
        note = "Peace offer is not open for this country to accept.";
        executionStatus = "rejected";
      } else {
        const conflict = await getConflict(db, offer.conflictId);
        if (!conflict) {
          note = "Referenced conflict does not exist.";
          executionStatus = "rejected";
        } else {
          const res = await acceptPeace(db, offer, conflict, currentTurn, head._id.toString());
          acted = res.applied;
          note = res.applied
            ? `Accepted peace offer ${offer._id.toString()}.`
            : "Peace offer could not be applied.";
          executionStatus = acted ? "executed" : "rejected";
        }
      }
    }
  } else if (action.type === "peace_offer_reject") {
    if (!ObjectId.isValid(action.offerId)) {
      note = "Invalid peace offer id.";
      executionStatus = "rejected";
    } else {
      const updated = await getPeaceOffersCollection(db).updateOne(
        { _id: new ObjectId(action.offerId), toCountry: countryId, status: "pending" },
        { $set: { status: "rejected", resolvedBy: head._id.toString(), resolvedTurn: currentTurn } }
      );
      acted = updated.modifiedCount > 0;
      note = acted
        ? `Rejected peace offer ${action.offerId}.`
        : "No pending peace offer matched this country.";
      executionStatus = acted ? "executed" : "rejected";
    }
  } else if (action.type === "peace_offer_counter") {
    if (!ObjectId.isValid(action.offerId)) {
      note = "Invalid peace offer id.";
      executionStatus = "rejected";
    } else {
      const existing = await getPeaceOffersCollection(db).findOne({
        _id: new ObjectId(action.offerId),
        toCountry: countryId,
        status: "pending",
      });
      if (!existing || !isOfferLive(existing, currentTurn)) {
        note = "No live peace offer matched this country to counter.";
        executionStatus = "rejected";
      } else {
        const conflict = await getConflict(db, existing.conflictId);
        const termResult = buildPeaceTerm(action, existing.fromCountry);
        if (!conflict) {
          note = "Referenced conflict does not exist.";
          executionStatus = "rejected";
        } else if (!termResult.ok) {
          note = termResult.error;
          executionStatus = "rejected";
        } else {
          const validationCtx = await loadPeaceTermValidationContext(
            db,
            termResult.term,
            existing.fromCountry
          );
          const leaver: CountryId =
            termResult.term.kind === "region_cession" ? termResult.term.cedingCountry : countryId;
          const check = !validationCtx.ok
            ? { ok: false as const, error: validationCtx.error }
            : validatePeaceOffer(
                conflict,
                countryId,
                existing.fromCountry,
                termResult.term,
                leaver,
                validationCtx.maxAmount,
                validationCtx.targetSystem,
                validationCtx.targetPartyIds
              );
          if (!check.ok) {
            note = check.error;
            executionStatus = "rejected";
          } else {
            const counterResult = await withSessionDb(db, async (txDb) => {
              const updated = await getPeaceOffersCollection(txDb).updateOne(
                { _id: existing._id, status: "pending" },
                {
                  $set: {
                    status: "rejected",
                    resolvedBy: head._id.toString(),
                    resolvedTurn: currentTurn,
                  },
                }
              );
              if (updated.modifiedCount !== 1) return null;
              const counterOffer: Omit<PeaceOfferDoc, "_id"> = {
                conflictId: conflict._id,
                fromCountry: countryId,
                toCountry: existing.fromCountry,
                leaver,
                term: termResult.term,
                ...(sanitizedJustification ? { justification: sanitizedJustification } : {}),
                status: "pending",
                offeredTurn: currentTurn,
                expiresTurn: currentTurn + PEACE_OFFER_DURATION_TURNS,
                offeredBy: head._id.toString(),
              };
              const inserted = await getPeaceOffersCollection(txDb).insertOne(
                counterOffer as PeaceOfferDoc
              );
              return inserted.insertedId.toString();
            });
            if (!counterResult) {
              acted = false;
              note = "Peace offer was already resolved before the counter could be placed.";
              executionStatus = "rejected";
            } else {
              acted = true;
              note = `Countered peace offer ${existing._id.toString()} with ${counterResult}.`;
              executionStatus = "executed";
            }
          }
        }
      }
    }
  } else if (action.type === "state_announcement") {
    const title = `${countryName} Official Statement: ${sanitizedTitle}`;
    await createSystemNewsPost(sanitizedMessage, "executive", { title, db });
    await logWireEvent("country_brief", `${countryName}: ${sanitizedTitle}`);
    acted = true;
    note = "Published official state announcement.";
    executionStatus = "executed";
  } else if (action.type === "wire_communique") {
    await logWireEvent("country_brief", `${countryName}: ${sanitizedHeadline}`);
    if (sanitizedBody) {
      await createSystemNewsPost(sanitizedBody, "executive", {
        title: `${countryName}: ${sanitizedHeadline}`,
        db,
      });
    }
    acted = true;
    note = "Published diplomatic wire communique.";
    executionStatus = "executed";
  } else if (action.type === "send_diplomatic_thread") {
    if (!isValidCountry(action.targetCountryId)) {
      note = "Invalid diplomatic target country.";
      executionStatus = "rejected";
    } else {
      const res = await sendDiplomaticThread(db, {
        fromCountry: countryId,
        toCountry: action.targetCountryId,
        actorId: head._id.toString(),
        actorName: head.name,
        intent: action.intent as DiplomaticThreadIntent,
        subject: action.subject,
        body: action.body,
        currentTurn,
        deadlineTurns: action.deadlineTurns,
        ultimatumConsequence: (action.ultimatumConsequence ?? null) as UltimatumConsequence | null,
        now,
      });
      acted = res.ok;
      note = res.ok ? `Opened diplomatic thread ${res.thread._id.toString()}.` : res.error;
      executionStatus = acted ? "executed" : "rejected";
    }
  } else if (action.type === "respond_diplomatic_thread") {
    const res = await respondDiplomaticThread(db, {
      threadId: action.threadId,
      responderCountry: countryId,
      actorId: head._id.toString(),
      actorName: head.name,
      action: action.responseAction,
      body: action.body,
      currentTurn,
      now,
    });
    acted = res.ok;
    note = res.ok ? res.note : res.error;
    executionStatus = acted ? "executed" : "rejected";
  } else if (action.type === "propose_lend_lease") {
    if (!isValidCountry(action.targetCountryId)) {
      note = "Invalid Lend-Lease target country.";
      executionStatus = "rejected";
    } else {
      const res = await executeLendLeaseTransfer(db, {
        fromCountry: countryId,
        toCountry: action.targetCountryId,
        amountAnchor: action.amountAnchor,
        purpose: action.purpose as LendLeasePurpose,
        note: action.note,
        actorId: head._id.toString(),
        actorName: head.name,
        currentTurn,
        conflictId: action.conflictId,
        now,
      });
      acted = res.ok;
      note = res.ok ? `Issued Lend-Lease transfer ${res.transfer._id.toString()}.` : res.error;
      executionStatus = acted ? "executed" : "rejected";
    }
  } else if (action.type === "impose_secondary_sanction") {
    const commodity = action.commodity ?? "all";
    if (!isValidCountry(action.targetCountryId)) {
      note = "Invalid secondary sanction target country.";
      executionStatus = "rejected";
    } else if (
      commodity !== "all" &&
      !Object.prototype.hasOwnProperty.call(COMMODITY_BASE_PRICES, commodity)
    ) {
      note = "Invalid secondary sanction commodity.";
      executionStatus = "rejected";
    } else {
      const res = await imposeEmbargo(db, {
        sourceCountry: countryId,
        targetCountry: action.targetCountryId,
        commodity: commodity as CommodityType | "all",
        direction: "both",
        mode: "block",
        durationTurns: action.durationTurns ?? 24,
        currentTurn,
        createdBy: head._id,
      });
      acted = res.ok;
      note = res.ok ? `Imposed secondary sanction embargo ${res.embargoId.toString()}.` : res.error;
      executionStatus = acted ? "executed" : "rejected";
    }
  } else if (action.type === "attach_vote_speech") {
    const res = await recordOrgVoteSpeech(db, {
      organizationId: action.organizationId,
      ballotId: action.ballotId,
      countryId,
      actorId: head._id.toString(),
      actorName: head.name,
      stance: action.stance,
      speech: action.speech,
      currentTurn,
      now,
    });
    acted = res.ok;
    note = res.ok
      ? `${res.record.isHardVeto ? "Hard veto" : "Vote speech"} recorded on ${action.ballotId}.`
      : res.error;
    executionStatus = acted ? "executed" : "rejected";
  } else if (action.type === "propose_org_amendment") {
    const res = await proposeOrgAmendment(db, {
      organizationId: action.organizationId,
      parentBallotId: action.parentBallotId,
      countryId,
      actorId: head._id.toString(),
      actorName: head.name,
      changeKind: action.changeKind,
      summary: action.summary,
      currentTurn,
      now,
    });
    acted = res.ok;
    note = res.ok ? `Tabled amendment ${res.amendment._id.toString()}.` : res.error;
    executionStatus = acted ? "executed" : "rejected";
  } else if (action.type === "org_enforcement_action") {
    const targetCountryId = isValidCountry(action.targetCountryId)
      ? action.targetCountryId
      : undefined;
    const res = await enactOrgEnforcementAction(db, {
      organizationId: action.organizationId,
      kind: action.kind as OrgActionKind,
      proposedByCountry: countryId,
      targetCountryId,
      conflictId: action.conflictId,
      title: action.title,
      rationale: action.rationale,
      durationTurns: action.durationTurns,
      actorId: head._id.toString(),
      actorName: head.name,
      currentTurn,
      now,
    });
    acted = res.ok;
    note = res.ok ? `Enacted ${action.kind} (${res.action._id.toString()}).` : res.error;
    executionStatus = acted ? "executed" : "rejected";
  } else if (action.type === "host_org_summit") {
    const attendees = (action.attendees ?? []).filter((c): c is CountryId => isValidCountry(c));
    const res = await hostOrgSummit(db, {
      organizationId: action.organizationId,
      hostCountry: countryId,
      theme: action.theme,
      title: action.title,
      communique: action.communique,
      attendees,
      actorId: head._id.toString(),
      actorName: head.name,
      currentTurn,
      now,
    });
    acted = res.ok;
    note = res.ok ? `Hosted summit ${res.summit._id.toString()}.` : res.error;
    executionStatus = acted ? "executed" : "rejected";
  } else if (action.type === "nationalize_foreign_asset") {
    if (!resolvedNationalization || !resolvedNationalization.ok) {
      note =
        resolvedNationalization && !resolvedNationalization.ok
          ? resolvedNationalization.error
          : "No foreign-owned target sector found.";
      executionStatus = "rejected";
    } else {
      const target = resolvedNationalization.target;
      try {
        await nationalizeSector(db, {
          countryId,
          sectorId: target.sectorId,
          tier: action.compensationTier ?? "seizure",
          consequence: {
            method: "executive",
            triggers: ["strategic"],
            turn: currentTurn,
          },
        });
        acted = true;
        note = `Seized ${target.sectorType} assets from ${target.donorName} (${target.ownerCountryId}).`;
        executionStatus = "executed";
        try {
          await logWireEvent(
            "country_brief",
            `${countryName} seized foreign-owned ${target.sectorType} assets from ${target.donorName}`
          );
        } catch {
          // The transfer already landed; a wire failure must not reject it.
        }
      } catch (err) {
        note = err instanceof Error ? err.message : String(err);
        executionStatus = "rejected";
      }
    }
  } else if (action.type === "set_legislative_agenda") {
    if (!government) {
      note = "No government formation exists for this country to hold a coalition agenda.";
      executionStatus = "rejected";
    } else {
      const overrideAutoproposals = action.overrideAutoproposals ?? true;
      const durationTurns = action.durationTurns ?? 48;
      const nextAgenda = applyCoalitionAgendaDirective({
        existing: government.governingAgenda,
        items: action.items,
        overrideAutoproposals,
        currentTurn,
        expiresTurn: currentTurn + durationTurns,
        rationale: rationaleCheck.sanitized,
      });
      await governmentFormationsCollection(db).updateOne(
        { _id: countryId },
        { $set: { governingAgenda: nextAgenda, updatedAt: now } }
      );
      acted = true;
      executionStatus = "executed";
      const summary = nextAgenda.items.map((item) => `${item.domain}:${item.direction}`).join(", ");
      note = `Updated coalition governingAgenda (${summary}; overrideAutoproposals=${overrideAutoproposals}).`;
    }
  } else if (action.type === "set_strategic_goal") {
    if (!isValidCountry(action.targetCountryId)) {
      note = "Invalid strategic goal target country.";
      executionStatus = "rejected";
    } else {
      const res = await saveAntagonistStrategicGoal(
        db,
        countryId,
        {
          targetCountryId: action.targetCountryId,
          kind: action.kind,
          priority: action.priority ?? 3,
          status: action.status ?? "active",
          note: sanitizedNote,
        },
        currentTurn
      );
      acted = res.ok;
      executionStatus = res.ok ? "executed" : "rejected";
      note = res.ok
        ? `${res.replaced ? "Updated" : "Recorded"} strategic goal ${res.saved.kind} toward ${res.saved.targetCountryId} (status=${res.saved.status}, priority=${res.saved.priority}).`
        : res.error;
    }
  } else if (action.type === "send_diplomatic_note") {
    if (!isValidCountry(action.targetCountryId)) {
      note = "Invalid diplomatic note recipient country.";
      executionStatus = "rejected";
    } else {
      const res = await sendAntagonistDiplomaticNote(
        db,
        countryId,
        {
          toCountryId: action.targetCountryId,
          kind: action.kind,
          subject: sanitizedSubject,
          message: sanitizedMessage,
          ttlTurns: action.ttlTurns ?? DEFAULT_DIPLOMATIC_NOTE_TTL_TURNS,
          relatedOrganizationId: action.organizationId,
          relatedConflictId: action.conflictId,
        },
        currentTurn
      );
      acted = res.ok;
      executionStatus = res.ok ? "executed" : "rejected";
      note = res.ok
        ? `Delivered ${res.note.kind} note ${res.note.id} to ${res.note.toCountryId}.`
        : res.error;
    }
  }

  const decisionId = await recordEvilKeirDecision({
    db,
    countryId,
    turn: currentTurn,
    mode: config.mode,
    stage,
    head,
    actionKind: action.type,
    selected: selectedChoice,
    targetCountryId: targets.targetCountryId,
    conflictId: targets.conflictId,
    organizationId: targets.organizationId,
    acted,
    executed: acted,
    executionStatus,
    executionNote: note,
    modelUsed,
    fallbackUsed,
    rationale: rationaleCheck.sanitized,
    guardrailBlockReason: null,
    now,
  });

  return {
    status: 200,
    body: {
      ok: true,
      executed: acted,
      mode: config.mode,
      executionStatus,
      note,
      decisionId,
      ...(agendaFallback ? { agendaFallback: true } : {}),
    },
  };
}
