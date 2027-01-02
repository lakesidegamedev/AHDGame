import { z } from "zod";
import { OMNIBUS_TAX_TYPES } from "@/lib/appropriations/rules/fiscalPackage";
import { US_APPROPRIATIONS } from "@/lib/countries/us/appropriations";
import { containsBlockedName, containsSlur } from "@/lib/moderation";
import { ZOD_COUNTRY_ENUM } from "@/lib/constants/countries";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporations";
import { EUROPEAN_TREATY_IDS } from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import { TREATY_ACTIONS } from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import { COMMODITY_TYPES } from "@/lib/constants/commodities";
import { schemas } from "../validate";
import { BILL_CATEGORIES, MAX_PROVISIONS } from "@shared/constants/legislation";
import { VETO_MESSAGE_MIN_LENGTH, VETO_MESSAGE_MAX_LENGTH } from "@/lib/constants/governorOffice";
import { US_PRESIDENTIAL_AMENDMENT_METHODS } from "@/lib/countries/us/elections/presidentialAmendment";

export const speakerActionSchema = z
  .object({
    action: z.enum([
      "declare",
      "withdraw",
      "vote",
      "start_election",
      "reset_election",
      "force_end",
      "file_vacate_motion",
      "vote_vacate_motion",
    ]),
    nominationId: z.string().optional(),
    /** Ballot on a motion to vacate: "for" = vacate the Speaker, "against" = keep. */
    vacateVote: z.enum(["for", "against"]).optional(),
  })
  .refine((data) => data.action !== "vote" || (data.nominationId && data.nominationId.length > 0), {
    message: "nominationId required when action is vote",
    path: ["nominationId"],
  })
  .refine((data) => data.action !== "vote_vacate_motion" || data.vacateVote !== undefined, {
    message: "vacateVote required when action is vote_vacate_motion",
    path: ["vacateVote"],
  });

export const houseLeadershipActionSchema = z
  .object({
    action: z.enum([
      "start_election",
      "reset_election",
      "force_end",
      "declare",
      "withdraw",
      "vote",
    ]),
    role: z.enum(["majority_leader", "minority_leader", "majority_whip", "minority_whip"]),
    nominationId: z.string().optional(),
  })
  .refine((data) => data.action !== "vote" || (data.nominationId && data.nominationId.length > 0), {
    message: "nominationId required when action is vote",
    path: ["nominationId"],
  });

export const senateLeadershipActionSchema = z
  .object({
    action: z.enum([
      "start_election",
      "reset_election",
      "force_end",
      "declare",
      "withdraw",
      "vote",
    ]),
    role: z.enum([
      "pro_tempore",
      "majority_leader",
      "minority_leader",
      "majority_whip",
      "minority_whip",
    ]),
    nominationId: z.string().optional(),
  })
  .refine((data) => data.action !== "vote" || (data.nominationId && data.nominationId.length > 0), {
    message: "nominationId required when action is vote",
    path: ["nominationId"],
  });

const LEADERSHIP_ROLES = [
  "speaker_of_the_house",
  "majority_leader_house",
  "minority_leader_house",
  "majority_whip_house",
  "minority_whip_house",
  "president_pro_tempore",
  "majority_leader_senate",
  "minority_leader_senate",
  "majority_whip_senate",
  "minority_whip_senate",
] as const;

export const leadersAssignSchema = z.object({
  role: z.enum(LEADERSHIP_ROLES),
  characterId: z.union([schemas.objectId, z.literal(""), z.null()]).optional(),
});

const policyProvisionSchema = z.object({
  legislationTypeId: z.string().min(1),
  policyOptionId: z.string().optional(),
  effectDirection: z.number(),
  economic: z.number().optional(),
  social: z.number().optional(),
  // Tax-slider laws: the slider-chosen rate. Server-side
  // validation (bounds/grid/min-step vs the CURRENT rate) runs in the route.
  proposedRate: z.number().optional(),
});

const tariffProvisionSchema = z.object({
  type: z.literal("tariff"),
  scopeType: z.enum(["economy_wide", "sector", "origin_country", "corporation"]),
  targetSectorType: z.string().optional(),
  targetOriginCountryId: z.enum(ZOD_COUNTRY_ENUM).optional(),
  targetCorporationId: z.string().optional(),
  rate: z.number().min(0).max(100),
});

export const subsidyProvisionSchema = z.object({
  type: z.literal("subsidy"),
  scopeType: z.enum(["economy_wide", "sector"]),
  targetSectorType: z.string().optional(),
  targetStrategyId: z.string().optional(),
  domesticOnly: z.boolean(),
});

export const endSubsidyProvisionSchema = z.object({
  type: z.literal("end_subsidy"),
  scopeType: z.enum(["economy_wide", "sector"]),
  targetSectorType: z.string().optional(),
  targetStrategyId: z.string().optional(),
});

const nationalizeProvisionSchema = z
  .object({
    type: z.literal("nationalize"),
    targetCorporationId: z.string().length(24).optional(),
    /** Industry-wide sector target (XOR `targetCorporationId`). */
    targetSectorType: z.enum(OPERATING_SECTOR_TYPES).optional(),
    /** Carve fraction for a sector taking (0 < f ≤ 1); defaults to 1. */
    sectorCarveFraction: z.number().gt(0).max(1).optional(),
    /** Which pools the sector taking sweeps; defaults to "all". */
    sectorScope: z.enum(["all", "corporations", "unowned", "npp_unowned"]).optional(),
  })
  .refine((d) => !!d.targetCorporationId !== !!d.targetSectorType, {
    message: "Provide exactly one of targetCorporationId or targetSectorType",
  });

const privatizeProvisionSchema = z.object({
  type: z.literal("privatize"),
  sourceNationalCorporationId: z.string().length(24),
  selections: z
    .array(z.object({ sectorId: z.string().length(24), carveFraction: z.number() }))
    .min(1)
    .max(10),
  newCorpName: z.string().trim().min(2).max(60),
  goldenSharePercent: z.number().min(0).max(1).default(0),
  method: z.enum(["ipo", "auction"]).default("ipo"),
  reservePrice: z.number().positive().optional(),
});

const designateStrategicSectorProvisionSchema = z.object({
  type: z.literal("designate_strategic_sector"),
  sectorType: z.string().min(1),
});

const embargoCommoditySchema = z.union([z.enum(COMMODITY_TYPES), z.literal("all")]);

const embargoProvisionSchema = z.object({
  type: z.literal("embargo"),
  targetCountry: z.enum(ZOD_COUNTRY_ENUM),
  commodity: embargoCommoditySchema,
  direction: z.enum(["export", "import", "both"]),
  mode: z.enum(["block", "cap"]),
  cap: z.number().min(0).optional(),
});

const endEmbargoProvisionSchema = z.object({
  type: z.literal("end_embargo"),
  targetCountry: z.enum(ZOD_COUNTRY_ENUM),
  commodity: embargoCommoditySchema,
  direction: z.enum(["export", "import", "both"]),
});

const corporateOperatingLimitProvisionSchema = z.object({
  type: z.literal("corporate_operating_limit"),
  targetCorporationId: z.string().length(24),
  sectorType: z.enum(OPERATING_SECTOR_TYPES).optional(),
});

const resetLawSelectionSchema = z
  .object({
    type: z.literal("reset_law"),
    familyId: z.string().regex(/^L\d{2}$/),
    scope: z.enum(["national", "regional"]),
    regionId: z.string().min(1).max(24).optional(),
    choice: z.enum([
      "far_left",
      "center_left",
      "center",
      "center_right",
      "far_right",
      "leave_to_states",
    ]),
  })
  .refine((selection) => (selection.scope === "regional") === Boolean(selection.regionId), {
    message: "Regional law selections require a regionId",
  });

/**
 * Strict policy-provision schema for SUB-NATIONAL (state/regional) bills.
 * Unlike the permissive national `policyProvisionSchema`, this requires a
 * non-empty legislationTypeId and an explicit effectDirection so arbitrary
 * payloads cannot flow into enactment (audit S6).
 */
const stateBillPolicyProvisionSchema = z.object({
  type: z.literal("policy").optional(),
  legislationTypeId: z.string().min(1),
  policyOptionId: z.string().optional(),
  effectDirection: z.number(),
  economic: z.number().optional(),
  social: z.number().optional(),
  proposedRate: z.number().optional(),
});

/**
 * The complete set of provision types supported by sub-national bills
 * (see StateBillProvision in db/types/stateBill.ts). National-only provisions
 * (tariff, nationalize, privatize, embargo, international_organization, …)
 * are deliberately NOT accepted here — they execute direct treasury writes
 * and must never enter through a regional queue (audit S6).
 */
export const stateBillProvisionSchema = z.union([
  subsidyProvisionSchema,
  endSubsidyProvisionSchema,
  resetLawSelectionSchema,
  stateBillPolicyProvisionSchema,
]);

/**
 * Electoral law: franchise and registration access. Both fields optional, but
 * `validateElectoralLawProvision` rejects a provision that sets neither — the
 * schema cannot express "at least one of" cleanly enough to be worth it here,
 * and the shared validator is the single gate both proposal paths run through.
 */
const electoralLawProvisionSchema = z.object({
  type: z.literal("electoral_law"),
  votingAge: z.number().int().min(16).max(25).optional(),
  registrationAccess: z.number().min(-50).max(50).optional(),
  japanShugiinReform: z.literal(true).optional(),
});

/**
 * Central bank independence: `grant` hands rate-setting to the bank, `revoke`
 * returns it to the head of government and the finance seat. The economy-only
 * category rule and the shared-bank (ECB) refusal live in
 * `validateBillProvisions`, the single gate both proposal paths run through;
 * this schema only lets the provision through the door.
 */
const centralBankIndependenceProvisionSchema = z.object({
  type: z.literal("central_bank_independence"),
  action: z.enum(["grant", "revoke"]),
});

const economicSystemReformProvisionSchema = z.object({
  type: z.literal("economic_system_reform"),
  target: z.enum(["dual_track", "market", "command"]),
});

const constitutionalReformProvisionSchema = z.object({
  type: z.literal("constitutional_reform"),
  targetGovernmentType: z.enum([
    "parliamentaryRepublic",
    "parliamentaryMonarchy",
    "semiConstitutionalMonarchy",
    "absoluteMonarchy",
    "presidential",
    "semiPresidential",
  ]),
});

const upperChamberReformConfigSchema = z.object({
  electoralSystem: z.enum(["fptp", "proportional"]),
  seatAllocation: z.enum(["equal_per_region", "population"]),
  termYears: z.number().int().min(2).max(8),
  classCount: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  classGrouping: z.enum(["by_region", "by_region_group"]),
  classElectionIntervalTurns: z.number().int().min(12).max(96),
  deadlockMode: z.enum(["lower_house_override", "suspensive_veto"]),
  suspensiveVetoTurns: z.number().int().min(4).max(48),
});

const upperChamberReformProvisionSchema = z.object({
  type: z.literal("upper_chamber_reform"),
  config: upperChamberReformConfigSchema,
});

const stimulusChecksProvisionSchema = z.object({
  type: z.literal("stimulus_checks"),
  gdpPercent: z.number().min(0.25).max(2),
  durationTurns: z.number().int().min(1).max(12).default(12),
});

const pacContributionLawProvisionSchema = z.object({
  type: z.literal("pac_contribution_law"),
  minContributionAnchor: z.number().int().min(10).max(5_000_000).optional(),
  maxContributionAnchor: z.number().int().min(10).max(5_000_000).optional(),
  perCycleContributionCapAnchor: z.number().int().min(10).max(5_000_000).nullable().optional(),
  allowPersonalPacContributions: z.boolean().optional(),
  allowCampaignFundPacContributions: z.boolean().optional(),
  allowCorporatePacContributions: z.boolean().optional(),
});

const euroAdoptionProvisionSchema = z.object({
  type: z.literal("euro_adoption"),
});

const unionLawProvisionSchema = z.object({
  type: z.literal("union_law"),
  bias: z.number().min(-50).max(50),
  // Union ban: when present the provision is a
  // ban/repeal action instead of a bias law — see UnionLawProvision.
  banAction: z.enum(["ban", "repeal_ban"]).optional(),
});

/**
 * Bill titles become public page titles (bill pages, system wire posts, news
 * permalinks), so they get the stricter name-level filter. Summaries and full
 * text are body copy and follow the news-content policy: slurs only.
 */
export function moderatedBillTitle(base: z.ZodString = z.string().min(1, "Title required")) {
  return base.refine((value) => !containsBlockedName(value), {
    message: "Bill title contains prohibited language",
  });
}

export function moderatedBillText(base: z.ZodString) {
  return base.refine((value) => !containsSlur(value), {
    message: "Text contains prohibited language",
  });
}

const europeanTreatyProvisionSchema = z.object({
  type: z.literal("european_treaty"),
  treaty: z.enum(["maastricht", ...EUROPEAN_TREATY_IDS]),
  action: z.enum(TREATY_ACTIONS),
});

const supplyEscalationSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("none") }),
  z.strictObject({ mode: z.literal("economic") }),
  z.strictObject({ mode: z.literal("preset"), annualPercent: z.number().int().min(1).max(25) }),
]);

const supplyLineSchema = z.strictObject({
  programId: z.string().min(1),
  percent: z.number().int().min(0).max(200),
});

const omnibusTaxChangeSchema = z.strictObject({
  taxType: z.enum(OMNIBUS_TAX_TYPES),
  rate: z.number().min(0).max(100),
});

const omnibusProgramStartSchema = z.strictObject({
  programId: z.string().min(1),
  level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  percent: z.number().int().min(0).max(200).optional(),
});

const omnibusSubsidyChangeSchema = z
  .strictObject({
    scopeType: z.enum(["economy_wide", "sector"]),
    targetSectorType: z.enum(OPERATING_SECTOR_TYPES).optional(),
    domesticOnly: z.boolean(),
    percent: z.number().int().min(0).max(200),
  })
  .refine((entry) => entry.scopeType === "economy_wide" || entry.targetSectorType !== undefined, {
    message: "Sector subsidies require targetSectorType.",
  });

export const supplyPlanSchema = z.strictObject({
  packageId: z.enum(US_APPROPRIATIONS.map((bill) => bill.id)).optional(),
  periodStart: z.number().int().positive(),
  kind: z.enum(["annual", "continuation", "omnibus"]),
  durationYears: z.number().int().min(1).max(7).optional(),
  escalation: supplyEscalationSchema.optional(),
  lines: z.array(supplyLineSchema),
  taxChanges: z.array(omnibusTaxChangeSchema).max(OMNIBUS_TAX_TYPES.length).optional(),
  cancelledPrograms: z.array(z.string().min(1)).max(150).optional(),
  startedPrograms: z.array(omnibusProgramStartSchema).max(60).optional(),
  subsidyChanges: z.array(omnibusSubsidyChangeSchema).max(32).optional(),
});

export const proposeBillSchema = z
  .object({
    usPresidentialAmendmentMethod: z.enum(US_PRESIDENTIAL_AMENDMENT_METHODS).optional(),
    title: moderatedBillTitle(),
    summary: moderatedBillText(z.string().min(1, "Summary required")),
    // Country legislature chamber keys come from country config. Keep the
    // shared body schema country-neutral; each route validates the key against
    // its configured legislature after parsing.
    chamber: z.string().min(1, "Chamber required"),
    category: z.union([z.enum(BILL_CATEGORIES), z.literal("appropriations")]),
    supplyPlan: supplyPlanSchema.optional(),
    fullText: moderatedBillText(z.string()).optional(),
    provisions: z
      .array(
        z.union([
          tariffProvisionSchema,
          subsidyProvisionSchema,
          endSubsidyProvisionSchema,
          nationalizeProvisionSchema,
          privatizeProvisionSchema,
          designateStrategicSectorProvisionSchema,
          embargoProvisionSchema,
          endEmbargoProvisionSchema,
          corporateOperatingLimitProvisionSchema,
          unionLawProvisionSchema,
          electoralLawProvisionSchema,
          centralBankIndependenceProvisionSchema,
          economicSystemReformProvisionSchema,
          constitutionalReformProvisionSchema,
          upperChamberReformProvisionSchema,
          stimulusChecksProvisionSchema,
          pacContributionLawProvisionSchema,
          euroAdoptionProvisionSchema,
          europeanTreatyProvisionSchema,
          resetLawSelectionSchema,
          policyProvisionSchema,
        ])
      )
      .max(MAX_PROVISIONS, `At most ${MAX_PROVISIONS} provisions`),
    confirmElectionRisk: z.boolean().optional(),
    proposeViaPartyNpp: z.boolean().optional(),
  })
  .refine((data) => (data.category === "appropriations") === (data.supplyPlan !== undefined), {
    message: "Only an appropriations bill can carry a funding plan, and it must include one.",
    path: ["supplyPlan"],
  })
  .refine(
    (data) =>
      data.category === "appropriations"
        ? data.provisions.length === 0
        : data.category === "custom" || data.provisions.length >= 1,
    {
      message:
        "Appropriations use funding lines only. Other substantive bills require a provision.",
      path: ["provisions"],
    }
  );

export const billActionSchema = z.union([
  z.object({ action: z.literal("designate_confidence") }),
  z.object({ action: z.literal("open_floor_vote") }),
  z.object({ action: z.literal("decline_floor_vote") }),
  z.object({ action: z.literal("vote"), vote: z.enum(["for", "against", "abstain"]) }),
  z.object({ action: z.literal("cosponsor") }),
  z.object({ action: z.literal("uncosponsor") }),
  z.object({ action: z.literal("withdraw") }),
  z
    .object({
      action: z.literal("presidential_action"),
      decision: z.enum(["sign", "veto"]),
      vetoMessage: z.string().min(VETO_MESSAGE_MIN_LENGTH).max(VETO_MESSAGE_MAX_LENGTH).optional(),
    })
    .refine(
      (data) =>
        data.decision !== "veto" ||
        (data.vetoMessage?.trim().length ?? 0) >= VETO_MESSAGE_MIN_LENGTH,
      {
        message: `A veto requires a public message of at least ${VETO_MESSAGE_MIN_LENGTH} characters.`,
      }
    ),
  z.object({ action: z.literal("veto_override_vote"), vote: z.enum(["for", "against"]) }),
  z.object({ action: z.literal("filibuster") }),
  z.strictObject({
    action: z.literal("amend_omnibus"),
    lines: z.array(supplyLineSchema),
    escalation: supplyEscalationSchema.optional(),
    taxChanges: z.array(omnibusTaxChangeSchema).max(OMNIBUS_TAX_TYPES.length).optional(),
    cancelledPrograms: z.array(z.string().min(1)).max(150).optional(),
    startedPrograms: z.array(omnibusProgramStartSchema).max(60).optional(),
    subsidyChanges: z.array(omnibusSubsidyChangeSchema).max(32).optional(),
    note: moderatedBillText(z.string().max(280)).optional(),
  }),
]);
