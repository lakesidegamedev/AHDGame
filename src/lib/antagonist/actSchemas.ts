import { EUROPEAN_TREATY_IDS } from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import { TREATY_ACTIONS } from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import { z } from "zod";
import { COUNTRY_CONFIGS, type CountryId, type GovernmentType } from "@/lib/constants/countries";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import type {
  ForeignPolicyActionType,
  ForeignPolicyChoice,
} from "@/lib/nppAutonomy/foreignPolicyShared";
import { TRADE_EMBARGO_MAX_DURATION_TURNS } from "@/lib/trade/constants";
import { DIPLOMATIC_THREAD_INTENTS, ULTIMATUM_CONSEQUENCES } from "@/lib/db/types/diplomacy";
import { LEND_LEASE_PURPOSES } from "@/lib/diplomacy/rules/lendLease";
import { ORG_ACTION_KINDS, ORG_VOTED_ACTION_KINDS } from "@/lib/db/types/orgEnhancements";
import {
  DIPLOMATIC_NOTE_KINDS,
  MAX_DIPLOMATIC_NOTE_TTL_TURNS,
  STRATEGIC_GOAL_KINDS,
  STRATEGIC_GOAL_STATUSES,
} from "./rules/diplomacy";

const countryCodeSchema = z
  .string()
  .trim()
  .min(2)
  .max(3)
  .transform((v) => v.toUpperCase());

export const peaceTermInputSchema = z.object({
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
    kind: z.enum([...ORG_ACTION_KINDS, ...ORG_VOTED_ACTION_KINDS]),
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
    type: z.literal("sponsor_european_treaty"),
    treaty: z.enum(EUROPEAN_TREATY_IDS),
    action: z.enum(TREATY_ACTIONS),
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

export const DOMAIN_FOREIGN_POLICY_ACTIONS: ReadonlySet<string> = new Set([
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

export function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: number }).code === 11000
  );
}

export function isValidCountry(code: string | undefined): code is CountryId {
  return typeof code === "string" && code in COUNTRY_CONFIGS;
}

export function extractTargetFields(action: AntagonistActInput["action"]): {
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

export function buildPeaceTerm(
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

export function buildForeignPolicyChoice(
  action: AntagonistActInput["action"]
): ForeignPolicyChoice {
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
