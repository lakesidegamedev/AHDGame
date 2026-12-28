import { z } from "zod";
import { MAX_BUILD_UNITS_PER_ORDER } from "@/lib/constants/capacityEconomy";

/** Request body schema for single-sector capacity build, cancel, top-up, and lifecycle actions. */
export const buildCapacitySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("build"),
    units: z.number().int().min(1).max(MAX_BUILD_UNITS_PER_ORDER),
    preview: z.boolean().optional(),
    newSite: z
      .object({
        strategyId: z.string().min(1).max(80),
        requestId: z.string().uuid(),
        maximumCostAnchor: z.number().finite().positive().optional(),
      })
      .optional(),
    overrideOperatingReserve: z.literal(true).optional(),
    financing: z
      .object({
        bankId: z.string().regex(/^[0-9a-fA-F]{24}$/),
        requestId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
        principal: z.number().finite().positive(),
        termTurns: z.number().int().min(4).max(120),
        maximumCostLocal: z.number().finite().positive(),
        maximumRatePercent: z.number().finite().min(0).max(100),
        pledgeConsent: z.literal(true),
      })
      .optional(),
  }),
  z.object({
    action: z.literal("cancel"),
    orderIndex: z.number().int().min(0).max(1000),
    constructionClaimId: z.string().min(1).max(120).optional(),
  }),
  z.object({
    action: z.literal("topUp"),
    orderIndex: z.number().int().min(0).max(1000),
    amountLocal: z.number().finite().positive().max(1e15),
  }),
  z.object({ action: z.literal("withdraw_financing"), claimId: z.string().min(1).max(120) }),
  z.object({
    action: z.literal("retire"),
    plants: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    snapshot: z.string().min(1).max(240),
  }),
  z.object({ action: z.literal("resize"), activePercent: z.number().int().min(1).max(100) }),
  z.object({ action: z.literal("mothball") }),
  z.object({ action: z.literal("reactivate") }),
]);

export type BuildCapacityBody = z.infer<typeof buildCapacitySchema>;
