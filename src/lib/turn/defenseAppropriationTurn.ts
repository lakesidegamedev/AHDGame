import type { AnyBulkWriteOperation, Db } from "mongodb";
import { lawLever } from "@/lib/resetLegislation/rules/lawLevers";
import type { CabinetSetting, FederalBudget } from "@/lib/db/types";
import type { CountryId } from "@/lib/constants/countries";
import { getMilitaryUnitsCollection } from "@/lib/db/collections/militaryUnits";
import { getCabinetSettingsCollection } from "@/lib/db/collections/cabinetSettings";
import { aggregateForce, DEFENSE_POSITION_BY_COUNTRY } from "@/lib/constants/military";
import {
  accrualPerTurn,
  upkeepPerTurn,
  overdraftFloor,
  settleAppropriation,
  type AppropriationSettlement,
} from "@/lib/military/appropriation";
import { resolveSeedRosterUpkeep } from "@/lib/military/seedRosterUpkeepPin";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { fiscalSupply } from "@/lib/appropriations/rules/programFunding";
import { fundedDefenseAccrualBase } from "@/lib/appropriations/rules/defenseAccrual";
import { resolveDefenseLineFrom } from "./defenseEnvelope";
import type { MilitaryUnit } from "@/lib/db/types/militaryUnit";
import {
  getDefenseAppropriation,
  isSeededAppropriation,
  applyAppropriationSettlementWithOverdraft,
} from "@/lib/db/collections/defenseAppropriation";
import { applyReadinessDrift, planReadinessDrift } from "./militaryForceEffects";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

interface DefenseAppropriationPreload {
  settings?: Pick<CabinetSetting, "tierSetting"> | null;
  budget?: Pick<
    FederalBudget,
    | "defenseAppropriation"
    | "treasuryBalance"
    | "spending"
    | "baselineSpendingByCategory"
    | "gdp"
    | "legislativeSupply"
    | "lawLevers"
  > | null;
  seedRosterUpkeep?: number;
  readinessOps?: AnyBulkWriteOperation<MilitaryUnit>[];
}

export class DefenseAppropriationContentionError extends Error {
  readonly retryable = true;

  constructor(countryId: string, turn: number) {
    super(`Defense appropriation contention for ${countryId} at turn ${turn}; retry required`);
    this.name = "DefenseAppropriationContentionError";
  }
}

/**
 * Per-turn defence account sweep: accrue this turn's slice of the enacted defence line,
 * fund upkeep as balance and overdraft allow, draw overdraft as national debt, and
 * persist the arrears ratio that suppresses readiness.
 *
 * Runs for EVERY country with units, seat or not, to match `applyReinforcement`.
 * Readiness drift lives here so seatless nations are charged and drifted consistently,
 * and the consumer reads the ratio this step just computed.
 *
 * Returns null when there is nothing to do (no units, or already accrued this turn).
 */
export async function applyDefenseAppropriation(
  db: Db,
  countryId: string,
  turn: number,
  preset: string,
  knownUnits?: MilitaryUnit[],
  /** What the country's unmet materiel reserve costs its readiness, 0..1. */
  arsenalSuppression = 0,
  preloaded?: DefenseAppropriationPreload
): Promise<AppropriationSettlement | null> {
  const units =
    knownUnits ??
    (await getMilitaryUnitsCollection(db)
      .find({ countryId: countryId as CountryId })
      .toArray());
  if (units.length === 0) return null;

  // The force tier scales upkeep AND the readiness baseline the drift below walks toward.
  // Countries with no defence seat have no cabinet setting and fall back to "standard",
  // which is what their force actually runs at.
  const positionId = DEFENSE_POSITION_BY_COUNTRY[countryId as CountryId];
  const setting =
    preloaded?.settings !== undefined
      ? preloaded.settings
      : positionId
        ? await getCabinetSettingsCollection(db).findOne({ _id: `${countryId}_${positionId}` })
        : null;
  const tier = setting?.tierSetting ?? "standard";

  const { totalUpkeep } = aggregateForce(units, countryId, tier);
  // Retry the complete read/calculation after a CAS miss. Reusing a settlement
  // computed from a stale appropriation balance would silently overwrite a
  // concurrent player debit in the accounting result.
  let settlement: AppropriationSettlement | null = null;
  let settled = false;
  let lawShift = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const budget =
      attempt === 0 && preloaded?.budget !== undefined
        ? preloaded.budget
        : await federalBudgetCollection(db).findOne({ countryId });
    if (!budget) return null;
    // An unmigrated budget must be seeded before settling. The seed is idempotent;
    // reload so the CAS includes the persisted pot value.
    if (!isSeededAppropriation(budget.defenseAppropriation)) {
      await getDefenseAppropriation(db, countryId);
      continue;
    }
    const pot = budget.defenseAppropriation;
    lawShift = lawLever(budget.lawLevers, "readiness");
    const lawUpkeepMult = lawLever(budget.lawLevers, "unitUpkeepMult");
    if (pot.accruedThroughTurn >= turn) return null;
    const line = resolveDefenseLineFrom(budget);
    const supply = fiscalSupply(
      countryId,
      budget.legislativeSupply,
      turn,
      appropriationsStartTurn(),
      "national"
    );
    const accrualBase = fundedDefenseAccrualBase(line, budget.spending?.supplyPrograms, supply);
    settlement = settleAppropriation(
      pot.balance,
      accrualPerTurn(accrualBase),
      upkeepPerTurn(
        totalUpkeep,
        preloaded?.seedRosterUpkeep ?? (await resolveSeedRosterUpkeep(db, preset, countryId)),
        line
      ) * lawUpkeepMult,
      overdraftFloor(line)
    );
    settled = await applyAppropriationSettlementWithOverdraft(
      db,
      countryId,
      turn,
      settlement,
      budget.treasuryBalance ?? 0,
      pot.balance
    );
    if (settled) break;
  }
  if (!settlement) return null;
  if (!settled) throw new DefenseAppropriationContentionError(countryId, turn);
  // Only drift on the run that actually booked the turn. If the guarded write lost to a
  // concurrent turn pass, that pass has already drifted these units and doing it twice would
  // move readiness two steps in one turn.
  if (preloaded?.readinessOps) {
    const drift = planReadinessDrift(
      units,
      settlement.arrearsRatio,
      tier,
      arsenalSuppression,
      lawShift
    );
    preloaded.readinessOps.push(...drift.ops);
    drift.apply();
  } else {
    await applyReadinessDrift(
      db,
      units,
      settlement.arrearsRatio,
      tier,
      arsenalSuppression,
      lawShift
    );
  }
  return settlement;
}
