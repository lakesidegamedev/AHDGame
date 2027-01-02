/**
 * Law families that act directly on game rules as well as on public measures.
 *
 * Each lever is a plain number read by live turn phases and API commands.
 * Strength is measured from the law the world opened with, so a country or
 * state that never changed its law sits at neutral, and every lever walks to
 * its new setting over `LAW_LEVER_PHASE_TURNS` instead of jumping.
 * Pure: plain data in and out.
 */
import { minWageFloorMultiplier } from "@/lib/labour/laborCost";
import { LAW_POSITIONS } from "./familyMetricEffects";

/** One lever setting per country (or state), stored on its budget. */
export interface LawLevers {
  /** Cost multiplier on freight arriving from another country. */
  importFreight: number;
  /** Cost multiplier on freight leaving for another country. */
  exportFreight: number;
  /** Multiplier on the charge companies pay for holding a market. */
  monopolyCharge: number;
  /** Points added to the readiness every formation settles at. */
  readiness: number;
  /** Share of the median wage set as the lowest pay. 0 means no floor. */
  wageFloor: number;
  /** Percentage points added to new sovereign bond coupon yields. */
  bondSpreadPp: number;
  /** Operating margin points from permitting, licensing, and tort rules (+ lowers business cost). */
  regulatoryCostPp: number;
  /** Multiplier on new plant construction and expansion costs (<1 is cheaper). */
  capexBuildCostMult: number;
  /** Multiplier on industrial energy and utility costs (<1 is cheaper). */
  energyCostMult: number;
  /** Labor-relations bias (-40 right-to-work to +40 collective bargaining). */
  unionLawBias: number;
  /** Household consumer-goods demand propensity shift from wage and relief laws. */
  workerDemandBoost: number;
  /** Basis-point shift on sovereign borrowing rates (<0 lowers borrowing cost). */
  sovereignSpreadBps: number;
  /** Percentage-point shift to bank minimum and stress capital ratios. */
  bankCapitalOffsetPp: number;
  /** Multiplier on insured deposit coverage caps (>1 widens insurance). */
  depositInsuranceMult: number;
  /** Percentage-point shift to the upper bank lending-rate corridor (usury cap). */
  lendingCapOffsetPp: number;
  /** Multiplier on the central bank Taylor-rule inflation weight (>1 more hawkish). */
  cbInflationWeightMult: number;
  /** Extra turns of arrears grace before a borrower defaults (>0 debtor-friendly). */
  bankruptcyGraceTurns: number;
  /** Multiplier on creditor recovery and bond salvage ratios (>1 creditor-friendly). */
  defaultRecoveryMult: number;
  /** Percentage-point shift to hostile takeover buyout premiums (+ makes buyouts costlier). */
  takeoverPremiumOffsetPp: number;
  /** Foreign ownership restriction score (+2 strict cap/screening to -2 open capital). */
  foreignOwnershipStrictness: number;
  /** State-owned enterprise commercial efficiency points (+ raises SOE margin & remittance). */
  soeEfficiencyPp: number;
  /** Multiplier on per-turn extraction royalty receipts (>1 higher royalties). */
  extractionRoyaltyMult: number;
  /** Multiplier on resource prospecting costs (<1 cheaper prospecting). */
  prospectCostMult: number;
  /** Extra percentage points of rare-earth/critical-mineral recycling recovery. */
  criticalMineralRecoveryPp: number;
  /** Fractional dampening of upward commodity scarcity price spikes (0..0.30). */
  scarcitySpikeBuffer: number;
  /** Operating margin points applied to domestic agriculture sectors (+ farm support). */
  agricultureMarginPp: number;
  /** Cross-border freight multiplier on raw extractive exports (>1 keeps ore domestic). */
  rawExportFrictionMult: number;
  /** Corporate payroll multiplier from statutory workweek/overtime rules. */
  workweekLaborCostMult: number;
  /** Corporate output multiplier from statutory workweek/fatigue rules. */
  workweekProductivityMult: number;
  /** Fertility TFR shift from paid family leave rules. */
  familyLeaveFertilityBoost: number;
  /** Employer payroll percentage-point change from paid leave mandates. */
  payrollLeaveCostPp: number;
  /** Payroll multiplier on gig/high-hazard sectors (logistics, retail, construction, extraction, mfg). */
  gigPayrollCostMult: number;
  /** Extra percentage points of automated-plant crew retention. */
  automationRetentionPp: number;
  /** Multiplier on displaced-worker re-employment speed (>1 faster retraining). */
  automationAbsorptionMult: number;
  /** Multiplier on PAC per-race spend and sway funding caps. */
  pacSpendCapMult: number;
  /** Multiplier on PAC regulatory scrutiny gain per action. */
  pacScrutinyMult: number;
  /** Multiplier on legislative lobbying sway force and donor influence bonuses. */
  lobbySwayCapMult: number;
  /** Multiplier on redistricting efficiency-gap tolerance (<1 stricter fair-map cap). */
  gerrymanderToleranceMult: number;
  /** Offset to voter registration access score (-30 stricter to +30 easier). */
  registrationAccessOffset: number;
  /** Multiplier on partisan commercial media voter-lean pull (<1 less polarized). */
  mediaSlantPullMult: number;
  /** Operating margin points applied to private media sectors. */
  mediaMarginPp: number;
  /** Multiplier on national military replacement manpower ceiling and regen. */
  manpowerPoolMult: number;
  /** Multiplier on standing military unit upkeep costs. */
  unitUpkeepMult: number;
  /** Multiplier on military unit recruitment and upgrade procurement prices. */
  unitPurchaseCostMult: number;
  /** Operating margin points applied to defense contractors from arms export policy. */
  defenseExportMarginPp: number;
  /** Multiplier on sanctions-evasion reroute share (<1 tighter enforcement). */
  sanctionsEvasionClampMult: number;
  /** Change to simultaneous active trade embargo slots (-1 to +2). */
  embargoSlotDelta: number;
  /** Operating margin points applied to pharma and biotech sectors. */
  pharmaMarginPp: number;
  /** Multiplier on public healthcare spending burden (<1 lower medical cost). */
  healthSpendingScaleMult: number;
  /** Multiplier on public education spending per student. */
  educationSpendingScaleMult: number;
  /** Multiplier on legal excise tax base from regulated vice/substance licensing. */
  viceExciseBaseMult: number;
}

export type LawLeverId = keyof LawLevers;

/** Turns a full swing from one end of a lever to the other takes: one game half-year. */
export const LAW_LEVER_PHASE_TURNS = 24;

export const NEUTRAL_LAW_LEVERS: Readonly<LawLevers> = {
  importFreight: 1,
  exportFreight: 1,
  monopolyCharge: 1,
  readiness: 0,
  wageFloor: 0,
  bondSpreadPp: 0,
  regulatoryCostPp: 0,
  capexBuildCostMult: 1,
  energyCostMult: 1,
  unionLawBias: 0,
  workerDemandBoost: 0,
  sovereignSpreadBps: 0,
  bankCapitalOffsetPp: 0,
  depositInsuranceMult: 1,
  lendingCapOffsetPp: 0,
  cbInflationWeightMult: 1,
  bankruptcyGraceTurns: 0,
  defaultRecoveryMult: 1,
  takeoverPremiumOffsetPp: 0,
  foreignOwnershipStrictness: 0,
  soeEfficiencyPp: 0,
  extractionRoyaltyMult: 1,
  prospectCostMult: 1,
  criticalMineralRecoveryPp: 0,
  scarcitySpikeBuffer: 0,
  agricultureMarginPp: 0,
  rawExportFrictionMult: 1,
  workweekLaborCostMult: 1,
  workweekProductivityMult: 1,
  familyLeaveFertilityBoost: 0,
  payrollLeaveCostPp: 0,
  gigPayrollCostMult: 1,
  automationRetentionPp: 0,
  automationAbsorptionMult: 1,
  pacSpendCapMult: 1,
  pacScrutinyMult: 1,
  lobbySwayCapMult: 1,
  gerrymanderToleranceMult: 1,
  registrationAccessOffset: 0,
  mediaSlantPullMult: 1,
  mediaMarginPp: 0,
  manpowerPoolMult: 1,
  unitUpkeepMult: 1,
  unitPurchaseCostMult: 1,
  defenseExportMarginPp: 0,
  sanctionsEvasionClampMult: 1,
  embargoSlotDelta: 0,
  pharmaMarginPp: 0,
  healthSpendingScaleMult: 1,
  educationSpendingScaleMult: 1,
  viceExciseBaseMult: 1,
};

/**
 * No industry pays less than this share of the median, and a country with no
 * floor is not the same as one with a tiny floor. A new floor starts here.
 */
const LOWEST_WAGE_FLOOR = 0.25;

export interface LawLeverRule {
  lever: LawLeverId;
  /** Setting per choice, far left to far right. */
  levels: readonly number[];
  basis: "ratio-to-opening" | "points-from-opening" | "only-when-enacted";
}

/** Primary lever per law family (used by lawEffectProof and picker summaries). */
export const LAW_LEVER_RULES: Readonly<Record<string, LawLeverRule>> = {
  L01: {
    lever: "workerDemandBoost",
    levels: [0.035, 0.02, 0.008, -0.005, -0.015],
    basis: "points-from-opening",
  },
  L03: {
    lever: "capexBuildCostMult",
    levels: [1.05, 1.02, 1, 0.94, 0.88],
    basis: "ratio-to-opening",
  },
  L04: {
    lever: "wageFloor",
    levels: [0.65, 0.58, 0.52, 0.4, 0],
    basis: "only-when-enacted",
  },
  L05: {
    lever: "monopolyCharge",
    levels: [1.5, 1.25, 1, 0.85, 0.7],
    basis: "ratio-to-opening",
  },
  L07: {
    lever: "importFreight",
    levels: [1.2, 1.1, 1, 0.9, 0.8],
    basis: "ratio-to-opening",
  },
  L08: {
    lever: "bondSpreadPp",
    levels: [0.4, 0.2, 0, -0.2, -0.4],
    basis: "points-from-opening",
  },
  L30: {
    lever: "energyCostMult",
    levels: [1.1, 1.05, 1, 0.95, 0.9],
    basis: "ratio-to-opening",
  },
  L48: {
    lever: "readiness",
    levels: [-6, -3, 0, 3, 6],
    basis: "points-from-opening",
  },
  L54: {
    lever: "exportFreight",
    levels: [0.92, 0.96, 1, 1.04, 1.08],
    basis: "ratio-to-opening",
  },
  L56: {
    lever: "exportFreight",
    levels: [1.1, 1.05, 1, 0.9, 0.8],
    basis: "ratio-to-opening",
  },
  L58: {
    lever: "unionLawBias",
    levels: [35, 18, 0, -18, -35],
    basis: "points-from-opening",
  },
  L59: {
    lever: "capexBuildCostMult",
    levels: [1.12, 1.06, 1, 0.93, 0.86],
    basis: "ratio-to-opening",
  },
  L60: {
    lever: "regulatoryCostPp",
    levels: [-1.2, -0.6, 0, 0.6, 1.2],
    basis: "points-from-opening",
  },
  L61: {
    lever: "regulatoryCostPp",
    levels: [-1.0, -0.5, 0, 0.5, 1.1],
    basis: "points-from-opening",
  },
  L62: {
    lever: "regulatoryCostPp",
    levels: [-0.8, -0.4, 0, 0.4, 0.8],
    basis: "points-from-opening",
  },
  L63: {
    lever: "energyCostMult",
    levels: [1.08, 1.04, 1, 0.95, 0.9],
    basis: "ratio-to-opening",
  },
  L64: {
    lever: "capexBuildCostMult",
    levels: [1.08, 1.04, 1, 0.95, 0.9],
    basis: "ratio-to-opening",
  },
  L65: {
    lever: "regulatoryCostPp",
    levels: [-0.9, -0.45, 0, 0.45, 0.9],
    basis: "points-from-opening",
  },
  L66: {
    lever: "capexBuildCostMult",
    levels: [1.04, 1.02, 1, 0.96, 0.92],
    basis: "ratio-to-opening",
  },
  L67: {
    lever: "sovereignSpreadBps",
    levels: [18, 9, 0, -10, -20],
    basis: "points-from-opening",
  },
  L68: {
    lever: "bankCapitalOffsetPp",
    levels: [3, 1.5, 0, -1, -2],
    basis: "points-from-opening",
  },
  L69: {
    lever: "depositInsuranceMult",
    levels: [1.5, 1.25, 1, 0.75, 0.5],
    basis: "ratio-to-opening",
  },
  L70: {
    lever: "cbInflationWeightMult",
    levels: [0.65, 0.82, 1, 1.2, 1.45],
    basis: "ratio-to-opening",
  },
  L71: {
    lever: "bankruptcyGraceTurns",
    levels: [4, 2, 0, -2, -3],
    basis: "points-from-opening",
  },
  L72: {
    lever: "takeoverPremiumOffsetPp",
    levels: [15, 8, 0, -5, -10],
    basis: "points-from-opening",
  },
  L73: {
    lever: "foreignOwnershipStrictness",
    levels: [2, 1, 0, -1, -2],
    basis: "points-from-opening",
  },
  L74: {
    lever: "soeEfficiencyPp",
    levels: [-3, -1.5, 0, 2, 4],
    basis: "points-from-opening",
  },
  L75: {
    lever: "extractionRoyaltyMult",
    levels: [1.45, 1.2, 1, 0.82, 0.65],
    basis: "ratio-to-opening",
  },
  L76: {
    lever: "criticalMineralRecoveryPp",
    levels: [16, 12, 8, 4, 0],
    basis: "points-from-opening",
  },
  L77: {
    lever: "agricultureMarginPp",
    levels: [3, 1.6, 0, -0.8, -1.6],
    basis: "points-from-opening",
  },
  L78: {
    lever: "rawExportFrictionMult",
    levels: [1.3, 1.15, 1, 0.9, 0.82],
    basis: "ratio-to-opening",
  },
  L79: {
    lever: "workweekLaborCostMult",
    levels: [1.08, 1.04, 1, 0.97, 0.94],
    basis: "ratio-to-opening",
  },
  L80: {
    lever: "familyLeaveFertilityBoost",
    levels: [0.16, 0.09, 0.02, -0.02, -0.06],
    basis: "points-from-opening",
  },
  L81: {
    lever: "gigPayrollCostMult",
    levels: [1.06, 1.03, 1, 0.97, 0.94],
    basis: "ratio-to-opening",
  },
  L82: {
    lever: "automationRetentionPp",
    levels: [20, 14, 8, 3, 0],
    basis: "points-from-opening",
  },
  L83: {
    lever: "pacSpendCapMult",
    levels: [0.4, 0.7, 1, 1.45, 2.0],
    basis: "ratio-to-opening",
  },
  L84: {
    lever: "lobbySwayCapMult",
    levels: [0.45, 0.7, 1, 1.25, 1.5],
    basis: "ratio-to-opening",
  },
  L85: {
    lever: "gerrymanderToleranceMult",
    levels: [0.55, 0.75, 1, 1.25, 1.5],
    basis: "ratio-to-opening",
  },
  L86: {
    lever: "mediaSlantPullMult",
    levels: [0.55, 0.78, 1, 1.22, 1.45],
    basis: "ratio-to-opening",
  },
  L87: {
    lever: "manpowerPoolMult",
    levels: [0.7, 0.85, 1, 1.3, 1.65],
    basis: "ratio-to-opening",
  },
  L88: {
    lever: "unitPurchaseCostMult",
    levels: [1.12, 1.06, 1, 0.94, 0.88],
    basis: "ratio-to-opening",
  },
  L89: {
    lever: "sanctionsEvasionClampMult",
    levels: [1.25, 1.12, 1, 0.8, 0.6],
    basis: "ratio-to-opening",
  },
  L90: {
    lever: "pharmaMarginPp",
    levels: [-3.5, -1.8, 0, 1.5, 3.0],
    basis: "points-from-opening",
  },
  L91: {
    lever: "educationSpendingScaleMult",
    levels: [1.1, 1.05, 1, 0.95, 0.9],
    basis: "ratio-to-opening",
  },
  L92: {
    lever: "viceExciseBaseMult",
    levels: [1.35, 1.18, 1, 0.88, 0.75],
    basis: "ratio-to-opening",
  },
};

/** Additional lever effects from multi-effect families (combined with LAW_LEVER_RULES). */
export const SECONDARY_LAW_LEVER_RULES: Readonly<Record<string, readonly LawLeverRule[]>> = {
  L04: [
    {
      lever: "workerDemandBoost",
      levels: [0.025, 0.015, 0.006, 0, -0.01],
      basis: "points-from-opening",
    },
    {
      lever: "regulatoryCostPp",
      levels: [-0.6, -0.3, 0, 0.3, 0.6],
      basis: "points-from-opening",
    },
  ],
  L59: [
    {
      lever: "regulatoryCostPp",
      levels: [-1.0, -0.5, 0, 0.6, 1.2],
      basis: "points-from-opening",
    },
  ],
  L69: [
    {
      lever: "lendingCapOffsetPp",
      levels: [-2.5, -1.2, 0, 1.2, 2.5],
      basis: "points-from-opening",
    },
  ],
  L70: [
    {
      lever: "sovereignSpreadBps",
      levels: [12, 6, 0, -8, -15],
      basis: "points-from-opening",
    },
  ],
  L71: [
    {
      lever: "defaultRecoveryMult",
      levels: [0.82, 0.91, 1, 1.12, 1.25],
      basis: "ratio-to-opening",
    },
  ],
  L72: [
    {
      lever: "monopolyCharge",
      levels: [1.2, 1.1, 1, 0.92, 0.85],
      basis: "ratio-to-opening",
    },
  ],
  L75: [
    {
      lever: "prospectCostMult",
      levels: [1.25, 1.12, 1, 0.88, 0.75],
      basis: "ratio-to-opening",
    },
  ],
  L76: [
    {
      lever: "scarcitySpikeBuffer",
      levels: [0.2, 0.14, 0.08, 0.03, 0],
      basis: "points-from-opening",
    },
  ],
  L79: [
    {
      lever: "workweekProductivityMult",
      levels: [1.04, 1.02, 1, 0.985, 0.97],
      basis: "ratio-to-opening",
    },
  ],
  L80: [
    {
      lever: "payrollLeaveCostPp",
      levels: [2.2, 1.2, 0.3, -0.3, -0.8],
      basis: "points-from-opening",
    },
  ],
  L82: [
    {
      lever: "automationAbsorptionMult",
      levels: [1.3, 1.15, 1, 0.9, 0.82],
      basis: "ratio-to-opening",
    },
  ],
  L83: [
    {
      lever: "pacScrutinyMult",
      levels: [1.6, 1.25, 1, 0.8, 0.6],
      basis: "ratio-to-opening",
    },
  ],
  L85: [
    {
      lever: "registrationAccessOffset",
      levels: [20, 10, 0, -10, -20],
      basis: "points-from-opening",
    },
  ],
  L86: [
    {
      lever: "mediaMarginPp",
      levels: [-1.5, -0.7, 0, 1.0, 2.0],
      basis: "points-from-opening",
    },
  ],
  L87: [
    {
      lever: "unitUpkeepMult",
      levels: [1.12, 1.06, 1, 0.92, 0.85],
      basis: "ratio-to-opening",
    },
  ],
  L88: [
    {
      lever: "defenseExportMarginPp",
      levels: [-1.5, -0.7, 0, 1.0, 2.0],
      basis: "points-from-opening",
    },
  ],
  L89: [
    {
      lever: "embargoSlotDelta",
      levels: [-1, 0, 0, 1, 2],
      basis: "points-from-opening",
    },
  ],
  L90: [
    {
      lever: "healthSpendingScaleMult",
      levels: [0.9, 0.95, 1, 1.04, 1.08],
      basis: "ratio-to-opening",
    },
  ],
};

export const LAW_LEVER_FAMILY_IDS: readonly string[] = Object.keys(LAW_LEVER_RULES);

const LEVER_BOUNDS: Readonly<Record<LawLeverId, readonly [number, number]>> = {
  importFreight: [0.7, 1.4],
  exportFreight: [0.7, 1.4],
  monopolyCharge: [0.5, 2.0],
  readiness: [-12, 12],
  wageFloor: [0, 0.85],
  bondSpreadPp: [-1, 1],
  regulatoryCostPp: [-2.5, 2.5],
  capexBuildCostMult: [0.82, 1.18],
  energyCostMult: [0.88, 1.15],
  unionLawBias: [-40, 40],
  workerDemandBoost: [-0.04, 0.06],
  sovereignSpreadBps: [-40, 40],
  bankCapitalOffsetPp: [-3, 5],
  depositInsuranceMult: [0.4, 2.0],
  lendingCapOffsetPp: [-3.5, 3.5],
  cbInflationWeightMult: [0.5, 1.6],
  bankruptcyGraceTurns: [-4, 6],
  defaultRecoveryMult: [0.7, 1.4],
  takeoverPremiumOffsetPp: [-15, 25],
  foreignOwnershipStrictness: [-2, 2],
  soeEfficiencyPp: [-6, 6],
  extractionRoyaltyMult: [0.5, 1.8],
  prospectCostMult: [0.6, 1.6],
  criticalMineralRecoveryPp: [0, 25],
  scarcitySpikeBuffer: [0, 0.3],
  agricultureMarginPp: [-3, 4],
  rawExportFrictionMult: [0.75, 1.45],
  workweekLaborCostMult: [0.9, 1.15],
  workweekProductivityMult: [0.94, 1.07],
  familyLeaveFertilityBoost: [-0.1, 0.25],
  payrollLeaveCostPp: [-1.5, 3.5],
  gigPayrollCostMult: [0.9, 1.1],
  automationRetentionPp: [0, 30],
  automationAbsorptionMult: [0.7, 1.5],
  pacSpendCapMult: [0.25, 2.5],
  pacScrutinyMult: [0.4, 2.0],
  lobbySwayCapMult: [0.3, 1.8],
  gerrymanderToleranceMult: [0.4, 1.8],
  registrationAccessOffset: [-30, 30],
  mediaSlantPullMult: [0.4, 1.6],
  mediaMarginPp: [-2.5, 3.0],
  manpowerPoolMult: [0.5, 2.0],
  unitUpkeepMult: [0.75, 1.25],
  unitPurchaseCostMult: [0.8, 1.2],
  defenseExportMarginPp: [-2.5, 3.0],
  sanctionsEvasionClampMult: [0.4, 1.5],
  embargoSlotDelta: [-1, 2],
  pharmaMarginPp: [-5, 4],
  healthSpendingScaleMult: [0.82, 1.18],
  educationSpendingScaleMult: [0.85, 1.15],
  viceExciseBaseMult: [0.6, 1.5],
};

const LEVER_SPAN: Readonly<Record<LawLeverId, number>> = {
  importFreight: 0.4,
  exportFreight: 0.3,
  monopolyCharge: 0.8,
  readiness: 12,
  wageFloor: 0.65,
  bondSpreadPp: 0.8,
  regulatoryCostPp: 5.0,
  capexBuildCostMult: 0.36,
  energyCostMult: 0.27,
  unionLawBias: 80,
  workerDemandBoost: 0.1,
  sovereignSpreadBps: 80,
  bankCapitalOffsetPp: 5,
  depositInsuranceMult: 1.0,
  lendingCapOffsetPp: 5.0,
  cbInflationWeightMult: 0.8,
  bankruptcyGraceTurns: 7,
  defaultRecoveryMult: 0.43,
  takeoverPremiumOffsetPp: 25,
  foreignOwnershipStrictness: 4,
  soeEfficiencyPp: 7,
  extractionRoyaltyMult: 0.8,
  prospectCostMult: 0.5,
  criticalMineralRecoveryPp: 16,
  scarcitySpikeBuffer: 0.2,
  agricultureMarginPp: 4.6,
  rawExportFrictionMult: 0.48,
  workweekLaborCostMult: 0.14,
  workweekProductivityMult: 0.07,
  familyLeaveFertilityBoost: 0.22,
  payrollLeaveCostPp: 3.0,
  gigPayrollCostMult: 0.12,
  automationRetentionPp: 20,
  automationAbsorptionMult: 0.48,
  pacSpendCapMult: 1.6,
  pacScrutinyMult: 1.0,
  lobbySwayCapMult: 1.05,
  gerrymanderToleranceMult: 0.95,
  registrationAccessOffset: 40,
  mediaSlantPullMult: 0.9,
  mediaMarginPp: 3.5,
  manpowerPoolMult: 0.95,
  unitUpkeepMult: 0.27,
  unitPurchaseCostMult: 0.24,
  defenseExportMarginPp: 3.5,
  sanctionsEvasionClampMult: 0.65,
  embargoSlotDelta: 3,
  pharmaMarginPp: 6.5,
  healthSpendingScaleMult: 0.18,
  educationSpendingScaleMult: 0.2,
  viceExciseBaseMult: 0.6,
};

const clampLever = (lever: LawLeverId, value: number): number => {
  const [min, max] = LEVER_BOUNDS[lever];
  return Math.max(min, Math.min(max, value));
};

const levelAt = (rule: LawLeverRule, choice: string | undefined): number | undefined =>
  rule.levels[(LAW_POSITIONS as readonly string[]).indexOf(choice ?? "")];

function applyRule(
  targets: LawLevers,
  rule: LawLeverRule,
  enactedChoice: string | undefined,
  openingChoice: string | undefined
): void {
  const now = levelAt(rule, enactedChoice);
  if (now === undefined) return;
  if (rule.basis === "only-when-enacted") {
    targets[rule.lever] = Math.max(targets[rule.lever], now);
    return;
  }
  const opening = levelAt(rule, openingChoice ?? "center");
  if (opening === undefined) return;
  if (rule.basis === "ratio-to-opening") {
    targets[rule.lever] = targets[rule.lever] * (now / opening);
  } else {
    targets[rule.lever] = targets[rule.lever] + (now - opening);
  }
}

/** Where each lever settles. `enacted` holds only families with a law passed in this world. */
export function lawLeverTargets(input: {
  enacted: Readonly<Record<string, string | undefined>>;
  opening: Readonly<Record<string, string | undefined>>;
}): LawLevers {
  const targets: LawLevers = { ...NEUTRAL_LAW_LEVERS };
  for (const [familyId, rule] of Object.entries(LAW_LEVER_RULES)) {
    applyRule(targets, rule, input.enacted[familyId], input.opening[familyId]);
    for (const extra of SECONDARY_LAW_LEVER_RULES[familyId] ?? []) {
      applyRule(targets, extra, input.enacted[familyId], input.opening[familyId]);
    }
  }
  // Clamp once after accumulating all families so combination is order-independent.
  for (const lever of Object.keys(NEUTRAL_LAW_LEVERS) as LawLeverId[]) {
    targets[lever] = clampLever(lever, targets[lever]);
  }
  return targets;
}

/** One turn's walk toward the targets. */
export function stepLawLevers(current: Partial<LawLevers>, targets: LawLevers): LawLevers {
  const next = { ...NEUTRAL_LAW_LEVERS };
  for (const lever of Object.keys(NEUTRAL_LAW_LEVERS) as LawLeverId[]) {
    const target = targets[lever];
    const stored = current[lever];
    let from = stored !== undefined && Number.isFinite(stored) ? stored : NEUTRAL_LAW_LEVERS[lever];
    if (lever === "wageFloor" && from === 0 && target > 0)
      from = Math.min(target, LOWEST_WAGE_FLOOR);
    const step = LEVER_SPAN[lever] / LAW_LEVER_PHASE_TURNS;
    const moved = from + Math.max(-step, Math.min(step, target - from));
    next[lever] = Math.abs(target - moved) < 1e-9 ? target : Number(moved.toFixed(6));
    if (lever === "wageFloor" && target === 0 && next[lever] < LOWEST_WAGE_FLOOR) next[lever] = 0;
  }
  return next;
}

/** A stored lever, or its neutral setting when the country has none. */
export function lawLever(levers: Partial<LawLevers> | null | undefined, lever: LawLeverId): number {
  const value = levers?.[lever];
  return value !== undefined && Number.isFinite(value) ? value : NEUTRAL_LAW_LEVERS[lever];
}

/** Freight cost multiplier on a route, from the customs and export laws at its two ends. */
export function crossBorderFreightCost(
  leversByCountry: ReadonlyMap<string, Partial<LawLevers>> | undefined,
  origin: string | undefined,
  destination: string | undefined
): number {
  if (!origin || !destination || origin === destination) return 1;
  return (
    lawLever(leversByCountry?.get(origin), "exportFreight") *
    lawLever(leversByCountry?.get(destination), "importFreight")
  );
}

const LOWEST_PAID_SECTORS = ["agriculture", "retail"];

const comparedWithNow = (ratio: number, turns: number): string => {
  const change = Math.round((ratio - 1) * 100);
  if (change === 0) return "same as now.";
  return `${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than now, within ${turns} ${turns === 1 ? "turn" : "turns"}.`;
};

const signedPct = (ratio: number, label: string): string => {
  const change = Math.round((ratio - 1) * 100);
  if (change === 0) return `${label}: same as now.`;
  return `${label}: ${change > 0 ? "+" : ""}${change}%.`;
};

const signedPp = (delta: number, label: string): string => {
  if (Math.abs(delta) < 0.05) return `${label}: same as now.`;
  return `${label}: ${delta > 0 ? "+" : "-"}${Math.abs(delta).toFixed(1)}pp.`;
};

export interface LawLeverNoteOptions {
  minimumWageLawActive?: boolean;
  monopolyChargeActive?: boolean;
  openingChoice?: string;
}

function rulePhaseTurns(
  rule: LawLeverRule,
  choice: string,
  currentChoice: string,
  openingChoice = "center"
): number {
  if (levelAt(rule, choice) === undefined) return 0;
  const fromTargets: LawLevers = { ...NEUTRAL_LAW_LEVERS };
  const toTargets: LawLevers = { ...NEUTRAL_LAW_LEVERS };
  applyRule(fromTargets, rule, currentChoice, openingChoice);
  applyRule(toTargets, rule, choice, openingChoice);
  let from = clampLever(rule.lever, fromTargets[rule.lever]);
  const to = clampLever(rule.lever, toTargets[rule.lever]);
  if (rule.lever === "wageFloor" && from === 0 && to > 0) {
    from = Math.min(to, LOWEST_WAGE_FLOOR);
  }
  if (Math.abs(to - from) < 1e-9) return 0;
  const step = LEVER_SPAN[rule.lever] / LAW_LEVER_PHASE_TURNS;
  return Math.max(1, Math.ceil((Math.abs(to - from) - 1e-9) / step));
}

/** Turns required for a lever to move from currentChoice to choice, matching stepLawLevers. */
export function leverPhaseTurns(
  familyId: string,
  choice: string,
  currentChoice: string,
  openingChoice = "center"
): number {
  const rule = LAW_LEVER_RULES[familyId];
  if (!rule) return 0;
  return rulePhaseTurns(rule, choice, currentChoice, openingChoice);
}

function formatRuleNote(
  rule: LawLeverRule,
  choice: string,
  currentChoice: string,
  options?: LawLeverNoteOptions
): string | null {
  const proposed = levelAt(rule, choice);
  if (proposed === undefined) return null;
  if (options?.minimumWageLawActive === false && rule.lever === "wageFloor") return null;
  if (options?.monopolyChargeActive === false && rule.lever === "monopolyCharge") return null;
  const current = levelAt(rule, currentChoice);
  const ratio = proposed / (current ?? 1);
  const delta = proposed - (current ?? 0);
  const turns = rulePhaseTurns(rule, choice, currentChoice, options?.openingChoice);
  switch (rule.lever) {
    case "wageFloor":
      if (proposed === 0) return "No national wage floor from this law.";
      return LOWEST_PAID_SECTORS.some((sector) => minWageFloorMultiplier(sector, proposed) > 1)
        ? `Wage floor: ${Math.round(proposed * 100)}% of median pay (raises low wages and retail demand).`
        : `Wage floor: ${Math.round(proposed * 100)}% of median pay (every industry already pays above this).`;
    case "monopolyCharge":
      return `Monopoly charge on dominant companies: ${comparedWithNow(ratio, turns)}`;
    case "importFreight":
      return `Shipping cost on imports: ${comparedWithNow(ratio, turns)}`;
    case "exportFreight":
      return `Shipping cost on exports: ${comparedWithNow(ratio, turns)}`;
    case "readiness":
      if (delta === 0) return "Army readiness settles where it does now.";
      return `Army readiness settles ${Math.abs(delta)} points ${delta > 0 ? "higher" : "lower"} than now, within ${turns} ${turns === 1 ? "turn" : "turns"}.`;
    case "bondSpreadPp": {
      const change = Number(delta.toFixed(2));
      if (Math.abs(change) < 1e-6) return "Sovereign borrowing rates stay where they are now.";
      return `New sovereign bond yields: ${Math.abs(change).toFixed(2)} percentage points ${change > 0 ? "higher" : "lower"} than now, within ${turns} ${turns === 1 ? "turn" : "turns"}.`;
    }
    case "regulatoryCostPp":
      return Math.abs(delta) < 0.05
        ? "Compliance cost: same as now."
        : `Business margins: ${delta > 0 ? "+" : "-"}${Math.abs(delta).toFixed(1)}pp (compliance).`;
    case "capexBuildCostMult":
      return `Plant build cost: ${comparedWithNow(ratio, turns)}`;
    case "energyCostMult":
      return `Energy cost: ${comparedWithNow(ratio, turns)}`;
    case "unionLawBias":
      if (Math.abs(delta) < 1) return "Union rules: same as now.";
      return delta > 0
        ? `Pro-union rules (+${Math.round(delta)} union bias).`
        : `Right-to-work rules (${Math.round(delta)} union bias).`;
    case "workerDemandBoost": {
      const pct = Math.round(delta * 1000) / 10;
      return Math.abs(pct) < 0.1
        ? "Household goods demand: same as now."
        : `Household goods demand: ${pct > 0 ? "+" : ""}${pct}%.`;
    }
    case "sovereignSpreadBps": {
      const bps = Math.round(delta);
      if (bps === 0) return "Bond borrowing rate: same as now.";
      return `Bond borrowing rate: ${bps < 0 ? "-" : "+"}${(Math.abs(bps) / 100).toFixed(2)}%.`;
    }
    case "bankCapitalOffsetPp":
      return signedPp(delta, "Bank min capital ratio");
    case "depositInsuranceMult":
      return signedPct(ratio, "Deposit insurance cap");
    case "lendingCapOffsetPp":
      return signedPp(delta, "Max bank lending rate");
    case "cbInflationWeightMult":
      return signedPct(ratio, "Central bank inflation weight");
    case "bankruptcyGraceTurns": {
      const graceTurns = Math.round(delta);
      return graceTurns === 0
        ? "Loan default grace: same as now."
        : `Loan default grace: ${graceTurns > 0 ? "+" : ""}${graceTurns} turns.`;
    }
    case "defaultRecoveryMult":
      return signedPct(ratio, "Creditor default recovery");
    case "takeoverPremiumOffsetPp":
      return signedPp(delta, "Hostile takeover premium");
    case "foreignOwnershipStrictness": {
      const step = Math.round(delta);
      if (step === 0) return "Foreign ownership rules: same as now.";
      return step > 0
        ? "Tighter foreign ownership screening and caps."
        : "Easier foreign ownership and plant investment.";
    }
    case "soeEfficiencyPp":
      return signedPp(delta, "State enterprise margin");
    case "extractionRoyaltyMult":
      return signedPct(ratio, "Resource royalty receipts");
    case "prospectCostMult":
      return signedPct(ratio, "Resource prospecting cost");
    case "criticalMineralRecoveryPp":
      return signedPp(delta, "Rare-earth recycling share");
    case "scarcitySpikeBuffer": {
      const pct = Math.round(delta * 100);
      return pct === 0
        ? "Commodity spike buffer: same as now."
        : `Commodity spike buffer: ${pct > 0 ? "+" : ""}${pct}%.`;
    }
    case "agricultureMarginPp":
      return signedPp(delta, "Domestic farm margins");
    case "rawExportFrictionMult":
      return signedPct(ratio, "Raw-material export cost");
    case "workweekLaborCostMult":
      return signedPct(ratio, "Workweek payroll cost");
    case "workweekProductivityMult":
      return signedPct(ratio, "Worker output per hour");
    case "familyLeaveFertilityBoost": {
      const tfr = Math.round(delta * 100) / 100;
      return Math.abs(tfr) < 0.01
        ? "Birth rate shift: same as now."
        : `Birth rate shift: ${tfr > 0 ? "+" : ""}${tfr.toFixed(2)} TFR.`;
    }
    case "payrollLeaveCostPp":
      return signedPp(delta, "Employer leave payroll cost");
    case "gigPayrollCostMult":
      return signedPct(ratio, "Gig & logistics payroll cost");
    case "automationRetentionPp":
      return signedPp(delta, "Automated plant crew retention");
    case "automationAbsorptionMult":
      return signedPct(ratio, "Displaced-worker retraining speed");
    case "pacSpendCapMult":
      return signedPct(ratio, "PAC spending cap");
    case "pacScrutinyMult":
      return signedPct(ratio, "PAC audit scrutiny");
    case "lobbySwayCapMult":
      return signedPct(ratio, "Lobbying bill sway");
    case "gerrymanderToleranceMult":
      return signedPct(ratio, "Redistricting gap ceiling");
    case "registrationAccessOffset": {
      const pts = Math.round(delta);
      return pts === 0
        ? "Voter registration access: same as now."
        : `Voter registration access: ${pts > 0 ? "+" : ""}${pts} pts.`;
    }
    case "mediaSlantPullMult":
      return signedPct(ratio, "Partisan media voter pull");
    case "mediaMarginPp":
      return signedPp(delta, "Private media margins");
    case "manpowerPoolMult":
      return signedPct(ratio, "Military manpower pool");
    case "unitUpkeepMult":
      return signedPct(ratio, "Military unit upkeep");
    case "unitPurchaseCostMult":
      return signedPct(ratio, "Military recruitment cost");
    case "defenseExportMarginPp":
      return signedPp(delta, "Defense contractor margins");
    case "sanctionsEvasionClampMult":
      return signedPct(ratio, "Sanctions evasion leakage");
    case "embargoSlotDelta": {
      const slots = Math.round(delta);
      return slots === 0
        ? "Active embargo slots: same as now."
        : `Active embargo slots: ${slots > 0 ? "+" : ""}${slots}.`;
    }
    case "pharmaMarginPp":
      return signedPp(delta, "Pharma & biotech margins");
    case "healthSpendingScaleMult":
      return signedPct(ratio, "Public health spending cost");
    case "educationSpendingScaleMult":
      return signedPct(ratio, "Public education spending cost");
    case "viceExciseBaseMult":
      return signedPct(ratio, "Legal excise tax base");
  }
}

/** Plain sentence for the law picker, compared with the law in force. Null when there is nothing to add. */
export function lawLeverNote(
  familyId: string,
  choice: string,
  currentChoice: string,
  options?: LawLeverNoteOptions
): string | null {
  const rule = LAW_LEVER_RULES[familyId];
  if (!rule) return null;
  return formatRuleNote(rule, choice, currentChoice, options);
}

/** Every mechanical lever note for a family option (primary + secondary effects). */
export function lawLeverNotes(
  familyId: string,
  choice: string,
  currentChoice: string,
  options?: LawLeverNoteOptions
): string[] {
  const primary = LAW_LEVER_RULES[familyId];
  if (!primary) return [];
  const rules = [primary, ...(SECONDARY_LAW_LEVER_RULES[familyId] ?? [])];
  return rules
    .map((rule) => formatRuleNote(rule, choice, currentChoice, options))
    .filter((note): note is string => Boolean(note));
}

/** Plain sentence for an enacted standing law, compared with the opening law baseline. */
export function standingLawLeverNote(
  familyId: string,
  choice: string,
  options?: LawLeverNoteOptions
): string | null {
  const rule = LAW_LEVER_RULES[familyId];
  const proposed = rule && levelAt(rule, choice);
  if (!rule || proposed === undefined) return null;
  if (options?.minimumWageLawActive === false && rule.lever === "wageFloor") return null;
  if (options?.monopolyChargeActive === false && rule.lever === "monopolyCharge") return null;
  const openingChoice = options?.openingChoice ?? "center";
  const opening = levelAt(rule, openingChoice);
  switch (rule.lever) {
    case "wageFloor":
      if (proposed === 0) return "No national wage floor from this law.";
      return `National wage floor at ${Math.round(proposed * 100)}% of median pay.`;
    case "monopolyCharge": {
      const change = Math.round((proposed / (opening ?? 1) - 1) * 100);
      if (change === 0) return null;
      return `Monopoly charge on dominant companies: ${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    case "importFreight": {
      const change = Math.round((proposed / (opening ?? 1) - 1) * 100);
      if (change === 0) return null;
      return `Import shipping cost: ${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    case "exportFreight": {
      const change = Math.round((proposed / (opening ?? 1) - 1) * 100);
      if (change === 0) return null;
      return `Export shipping cost: ${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    case "readiness": {
      const change = proposed - (opening ?? 0);
      if (change === 0) return null;
      return `Army readiness settles ${Math.abs(change)} points ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    case "bondSpreadPp": {
      const change = Number((proposed - (opening ?? 0)).toFixed(2));
      if (Math.abs(change) < 1e-6) return null;
      return `New sovereign bond yields: ${Math.abs(change).toFixed(2)} percentage points ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    case "capexBuildCostMult": {
      const change = Math.round((proposed / (opening ?? 1) - 1) * 100);
      if (change === 0) return null;
      return `Plant build cost: ${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    case "energyCostMult": {
      const change = Math.round((proposed / (opening ?? 1) - 1) * 100);
      if (change === 0) return null;
      return `Energy cost: ${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    default: {
      if (Math.abs(proposed - (opening ?? 0)) < 1e-6) return null;
      return formatRuleNote(rule, choice, openingChoice, options);
    }
  }
}
