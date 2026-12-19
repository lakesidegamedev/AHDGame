import { z } from "zod";
import { GROUP_SUPPLY_MAX_DISCOUNT } from "./rules/discounts";
import { kpiTargetBounds } from "@/lib/corporations/rules/subsidiaryGovernance";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";

const objectIdHex = z.string().regex(/^[a-f0-9]{24}$/i);
const objectiveEnum = z.enum([
  "balanced",
  "profit",
  "capacity",
  "expansion",
  "regional",
  "stability",
  "supply",
]);
const permissionEnum = z.enum(["allow", "ask", "never"]);
const compensationTierEnum = z.enum(["austerity", "market", "incentive"]);
const kpiKindEnum = z.enum(["margin", "growth", "dividends", "stability"]);
const sectorTypeEnum = z.enum([...OPERATING_SECTOR_TYPES] as [string, ...string[]]);

const mandateKpiInputSchema = z
  .object({
    kind: kpiKindEnum,
    targetValue: z.number().finite().min(0).max(500),
    durationTurns: z.union([z.literal(24), z.literal(48)]).optional(),
    bonusSharePct: z.number().finite().min(0).max(5).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const bounds = kpiTargetBounds(v.kind);
    if (v.targetValue < bounds.min || v.targetValue > bounds.max) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetValue"],
        message: `Target must be between ${bounds.min} and ${bounds.max} for ${v.kind} KPI`,
      });
    }
  });

const directionPayloadSchema = z
  .object({
    objective: objectiveEnum,
    regions: z.array(z.string().trim().min(1).max(80)).max(8),
    allowInvestment: z.boolean(),
    primaryIndustryOnly: z.boolean().optional(),
    kpi: mandateKpiInputSchema.nullable().optional(),
  })
  .strict()
  .refine((v) => v.objective !== "regional" || v.regions.length > 0, {
    message: "Choose a target region",
  });

const operatorPolicyPayloadSchema = z
  .object({
    actions: z
      .object({
        found: permissionEnum.optional(),
        grow: permissionEnum.optional(),
        divest: permissionEnum.optional(),
        retool: permissionEnum.optional(),
        borrow: permissionEnum.optional(),
        budgets: permissionEnum.optional(),
        dividends: permissionEnum.optional(),
        research: permissionEnum.optional(),
        pricing: permissionEnum.optional(),
        treasury: permissionEnum.optional(),
        equity: permissionEnum.optional(),
      })
      .strict()
      .optional(),
    sectorTypes: z.array(sectorTypeEnum).max(20).nullable().optional(),
    countryIds: z.array(z.string().trim().min(2).max(16)).max(20).nullable().optional(),
    ceoPayAutoAcceptShare: z.number().finite().min(0).max(0.5).nullable().optional(),
    compensationTier: compensationTierEnum.optional(),
  })
  .strict();

export const groupManagementSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("identity"), name: z.string().trim().min(2).max(60) }).strict(),
  z.object({ action: z.literal("policy"), policy: z.enum(["independent", "members"]) }).strict(),
  z
    .object({
      action: z.literal("discount"),
      discount: z.number().finite().min(0).max(GROUP_SUPPLY_MAX_DISCOUNT),
    })
    .strict(),
  z.object({ action: z.literal("participation"), enabled: z.boolean() }).strict(),
  z
    .object({
      action: z.literal("direction"),
      memberId: objectIdHex,
      objective: objectiveEnum,
      regions: z.array(z.string().trim().min(1).max(80)).max(8),
      allowInvestment: z.boolean(),
      primaryIndustryOnly: z.boolean().optional(),
      kpi: mandateKpiInputSchema.nullable().optional(),
    })
    .strict()
    .refine((v) => v.objective !== "regional" || v.regions.length > 0, {
      message: "Choose a target region",
    }),
  z
    .object({
      action: z.literal("mandate"),
      memberId: objectIdHex,
      clearDirection: z.boolean().optional(),
      direction: directionPayloadSchema.optional(),
      operatorPolicy: operatorPolicyPayloadSchema.nullable().optional(),
      dividendFloorPct: z.number().finite().min(0).max(100).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("bulkMandate"),
      memberIds: z.array(objectIdHex).min(1).max(50),
      clearDirection: z.boolean().optional(),
      direction: directionPayloadSchema.optional(),
      operatorPolicy: operatorPolicyPayloadSchema.nullable().optional(),
      dividendFloorPct: z.number().finite().min(0).max(100).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("ceoPayRespond"),
      memberId: objectIdHex,
      decision: z.enum(["accept", "counter", "replace"]),
      counterSalary: z.number().finite().min(0).optional(),
      forcedNppId: objectIdHex.optional(),
      preserveDirection: z.boolean().optional(),
    })
    .strict()
    .refine((v) => v.decision !== "counter" || v.counterSalary != null, {
      message: "Counter offer salary is required",
    }),
  z
    .object({
      action: z.literal("respond"),
      response: z.enum(["acknowledged", "declined"]),
      revision: z.string().uuid(),
    })
    .strict(),
]);
export type GroupManagementCommand = z.infer<typeof groupManagementSchema>;
