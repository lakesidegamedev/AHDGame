import type { Db } from "mongodb";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { GovernmentApproval } from "@/lib/db/types/governmentApproval";
import type { MilitaryUnit } from "@/lib/db/types/militaryUnit";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { macroCountriesCollection } from "@/lib/db/repositories/macroCountries";
import { militaryUnitsCollection } from "@/lib/db/repositories/militaryUnits";
import type { MacroCountryState } from "@/lib/world/macro/types";
import type { ConflictParticipants } from "./driver";
import { applyTrackDeltas } from "./engine";
import {
  evaluateWarEconomyCoupling,
  type BackerLiveStateSnapshot,
} from "./rules/warEconomyCoupling";
import type { LivingConflictDef, LivingConflictState } from "./types";

type BudgetProjection = Pick<
  FederalBudget,
  "gdp" | "gdpSmoothed" | "treasuryBalance" | "debtToGdpRatio" | "economicFactors"
>;
type UnitProjection = Pick<MilitaryUnit, "personnel" | "readiness">;
type ApprovalProjection = Pick<GovernmentApproval, "approvalRating">;
type MacroProjection = Pick<
  MacroCountryState,
  | "entityId"
  | "stability"
  | "fiscalCapacity"
  | "shockModifier"
  | "realizedOutputFactor"
  | "trendGrowth"
>;

const COUPLING_CADENCE_TURNS = 12;

/**
 * Load a live economic and military snapshot for the Russia-Ukraine conflict's
 * primary backer using projected reads only. Automatically falls back from
 * full-sim NPP collections to Tier-2 background macroCountries when absent.
 */
export async function loadBackerLiveEconomySnapshot(
  db: Db,
  backerId: string | undefined
): Promise<BackerLiveStateSnapshot> {
  if (!backerId) return { mode: "unavailable" };
  const [budget, approval, units] = await Promise.all([
    federalBudgetCollection(db).findOne(
      { countryId: backerId as FederalBudget["countryId"] },
      {
        projection: {
          gdp: 1,
          gdpSmoothed: 1,
          treasuryBalance: 1,
          debtToGdpRatio: 1,
          "economicFactors.gdpGrowth": 1,
          "economicFactors.inflationRate": 1,
        },
      }
    ) as Promise<BudgetProjection | null>,
    governmentApprovalsCollection(db).findOne(
      { _id: backerId as GovernmentApproval["_id"] },
      { projection: { approvalRating: 1 } }
    ) as Promise<ApprovalProjection | null>,
    militaryUnitsCollection(db)
      .find(
        { countryId: backerId as MilitaryUnit["countryId"] },
        { projection: { personnel: 1, readiness: 1 } }
      )
      .toArray() as Promise<UnitProjection[]>,
  ]);

  if (budget) {
    const gdp =
      budget.gdpSmoothed && budget.gdpSmoothed > 0 ? budget.gdpSmoothed : (budget.gdp ?? 0);
    const treasuryPctGdp = gdp > 0 ? (budget.treasuryBalance ?? 0) / gdp : 0;
    const totalPersonnel = units.reduce((sum, unit) => sum + Math.max(1, unit.personnel ?? 0), 0);
    const militaryReadiness =
      totalPersonnel > 0
        ? units.reduce(
            (sum, unit) =>
              sum +
              Math.max(0, Math.min(100, unit.readiness ?? 0)) * Math.max(1, unit.personnel ?? 0),
            0
          ) / totalPersonnel
        : undefined;
    return {
      mode: "npp",
      treasuryPctGdp: Math.max(-1, Math.min(1, treasuryPctGdp)),
      debtToGdpRatio: budget.debtToGdpRatio,
      gdpGrowthPct: budget.economicFactors?.gdpGrowth,
      inflationRatePct: budget.economicFactors?.inflationRate,
      ...(militaryReadiness !== undefined ? { militaryReadiness } : {}),
      ...(approval?.approvalRating !== undefined
        ? { domesticStability: approval.approvalRating }
        : {}),
    };
  }

  const macro = (await macroCountriesCollection<MacroCountryState>(db).findOne(
    { entityId: backerId as MacroCountryState["entityId"], retiredAt: null },
    {
      projection: {
        entityId: 1,
        stability: 1,
        fiscalCapacity: 1,
        shockModifier: 1,
        realizedOutputFactor: 1,
        trendGrowth: 1,
      },
    }
  )) as MacroProjection | null;
  if (!macro) return { mode: "unavailable" };

  return {
    mode: "background",
    domesticStability: (macro.stability ?? 0.55) * 100,
    macroOutputFactor: macro.realizedOutputFactor ?? macro.shockModifier ?? 1,
    gdpGrowthPct: (macro.trendGrowth ?? 0) * 100,
    treasuryPctGdp: macro.fiscalCapacity ?? 0.25,
  };
}

/**
 * Apply live backer economic coupling on a bounded 12-turn cadence while the
 * war is in broad_war or armistice_reconstruction. Off-cadence turns and
 * historical phases perform zero DB reads.
 */
export async function advanceRussiaUkraineCouplingTurn(
  db: Db,
  def: LivingConflictDef,
  state: LivingConflictState,
  participants: ConflictParticipants,
  turn: number
): Promise<LivingConflictState> {
  if (
    def.key !== "russia_ukraine_security" ||
    !state.hasOpened ||
    state.status === "closed" ||
    state.phaseLevel < 5 ||
    turn <= 0 ||
    turn % COUPLING_CADENCE_TURNS !== 0
  ) {
    return state;
  }
  const snapshot = await loadBackerLiveEconomySnapshot(db, participants.backerA);
  const result = evaluateWarEconomyCoupling(state, snapshot);
  if (Object.keys(result.trackDeltas).length === 0) return state;
  return applyTrackDeltas(def, state, result.trackDeltas);
}
