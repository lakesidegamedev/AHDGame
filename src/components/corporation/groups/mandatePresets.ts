import type { CorpOperatorAction, CorpOperatorPermission } from "@/lib/db/types/corporation";
import type { GroupObjective } from "@/lib/corporations/groups/managementTypes";
import type { GroupManagementCommand } from "@/lib/corporations/groups/managementSchema";

export type MandatePresetKey =
  "growthEngine" | "groupSupply" | "cashCow" | "stabilize" | "fullAutonomy";

export type BulkPresetPayload = Omit<
  Extract<GroupManagementCommand, { action: "bulkMandate" }>,
  "action" | "memberIds"
>;

export const MANDATE_PRESET_KEYS: readonly MandatePresetKey[] = [
  "growthEngine",
  "groupSupply",
  "cashCow",
  "stabilize",
  "fullAutonomy",
];

export const MANDATE_PRESETS: Record<MandatePresetKey, BulkPresetPayload> = {
  growthEngine: {
    direction: {
      objective: "expansion",
      regions: [],
      allowInvestment: true,
      primaryIndustryOnly: false,
    },
    operatorPolicy: {
      compensationTier: "incentive",
      actions: {
        found: "allow",
        grow: "allow",
        borrow: "allow",
        retool: "allow",
        pricing: "allow",
        treasury: "allow",
        equity: "never",
      },
    },
    dividendFloorPct: 0,
  },
  groupSupply: {
    direction: {
      objective: "supply",
      regions: [],
      allowInvestment: true,
      primaryIndustryOnly: false,
    },
    operatorPolicy: {
      compensationTier: "market",
      actions: {
        found: "allow",
        grow: "allow",
        borrow: "allow",
        retool: "allow",
        pricing: "allow",
        treasury: "allow",
        equity: "never",
      },
    },
    dividendFloorPct: 0,
  },
  cashCow: {
    direction: {
      objective: "profit",
      regions: [],
      allowInvestment: false,
      primaryIndustryOnly: true,
    },
    operatorPolicy: {
      compensationTier: "market",
      actions: {
        found: "never",
        grow: "never",
        borrow: "never",
        dividends: "allow",
        pricing: "allow",
        treasury: "allow",
        equity: "never",
      },
    },
    dividendFloorPct: 50,
  },
  stabilize: {
    direction: {
      objective: "stability",
      regions: [],
      allowInvestment: false,
      primaryIndustryOnly: true,
    },
    operatorPolicy: {
      compensationTier: "austerity",
      actions: {
        found: "never",
        grow: "ask",
        divest: "allow",
        borrow: "never",
        pricing: "allow",
        treasury: "allow",
        equity: "never",
      },
    },
    dividendFloorPct: 0,
  },
  fullAutonomy: {
    clearDirection: true,
    operatorPolicy: null,
    dividendFloorPct: 0,
  },
};

export const OBJECTIVES: readonly GroupObjective[] = [
  "balanced",
  "profit",
  "capacity",
  "expansion",
  "regional",
  "stability",
  "supply",
];

export interface PermissionGroupDef {
  id: "footprint" | "capital" | "operations";
  actions: readonly CorpOperatorAction[];
}

export const PERMISSION_GROUPS: readonly PermissionGroupDef[] = [
  {
    id: "footprint",
    actions: ["found", "grow", "retool", "divest"],
  },
  {
    id: "capital",
    actions: ["borrow", "dividends", "treasury", "equity"],
  },
  {
    id: "operations",
    actions: ["pricing", "budgets", "research"],
  },
];

export const GATE_BUNDLES: Record<
  "allAllow" | "freezeGrowth" | "cashCowLock",
  Partial<Record<CorpOperatorAction, CorpOperatorPermission>>
> = {
  allAllow: {
    found: "allow",
    grow: "allow",
    divest: "allow",
    retool: "allow",
    borrow: "allow",
    budgets: "allow",
    dividends: "allow",
    research: "allow",
    pricing: "allow",
    treasury: "allow",
    equity: "allow",
  },
  freezeGrowth: {
    found: "never",
    grow: "never",
    borrow: "never",
    equity: "never",
    pricing: "allow",
    budgets: "allow",
    dividends: "allow",
    treasury: "allow",
  },
  cashCowLock: {
    found: "never",
    grow: "never",
    retool: "never",
    borrow: "never",
    equity: "never",
    dividends: "allow",
    pricing: "allow",
    treasury: "allow",
  },
};

export function formatCeoStyle(style: string): string {
  return style
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .replace(/^./, (ch) => ch.toUpperCase());
}

export function summarizeOperatorGates(
  actions: Partial<Record<CorpOperatorAction, CorpOperatorPermission>> | undefined
): { allow: number; ask: number; never: number; hasOverrides: boolean } {
  if (!actions) return { allow: 0, ask: 0, never: 0, hasOverrides: false };
  let allow = 0;
  let ask = 0;
  let never = 0;
  for (const perm of Object.values(actions)) {
    if (perm === "allow") allow += 1;
    else if (perm === "ask") ask += 1;
    else if (perm === "never") never += 1;
  }
  return { allow, ask, never, hasOverrides: allow + ask + never > 0 };
}
