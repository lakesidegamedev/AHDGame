import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { ClientSession, Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getMilitaryUnitsCollection } from "@/lib/db/collections/militaryUnits";
import { getNationalManpower, setNationalManpower } from "@/lib/db/collections/nationalManpower";
import {
  clampManpowerLawMult,
  manpowerCeiling,
  reinforceUnit,
  RESERVE_LAW_BY_COUNTRY,
  resolveConscriptionStance,
  stanceForReserveLevel,
  type ConscriptionStance,
} from "@/lib/military/manpower";
import { lawLever, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import type { NationalManpower } from "@/lib/db/types/nationalManpower";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { getLaw } from "@/lib/politicalLegislation/catalog";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { resolveConscriptionStanceFor } from "@/lib/military/conscriptionLaw";
import { ATTRITION } from "@/lib/military/config";
import type { MilitaryUnit } from "@/lib/db/types/militaryUnit";
import { boundSession } from "@/lib/db/sessionDb";
import { allocateReinforcements } from "@/lib/military/rules/reinforcementAllocation";
import { statesCollection } from "@/lib/db/repositories/states";

/**
 * Per-turn replacement flow: regenerate the nation's manpower pool from its population
 * and conscription stance, then top up under-strength units and decrement the pool.
 *
 * Runs for EVERY country, including those with no defense seat - simulated nations must
 * sustain their forces too. That is why this is not folded into applyMilitaryForceEffects,
 * whose first act is to return early when there is no defense position.
 */
export async function applyReinforcement(
  db: Db,
  countryId: string,
  _knownUnits?: MilitaryUnit[],
  currentTurn?: number,
  preloaded?: {
    population: number;
    hasEligibleWork: boolean;
    expectedWorldId?: string;
    lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
  },
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
): Promise<{ regenerated: number; reinforced: number; drawn: number }> {
  if (preloaded?.hasEligibleWork === false) return { regenerated: 0, reinforced: 0, drawn: 0 };
  const turn =
    currentTurn ??
    (await gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }))
      ?.currentTurn ??
    0;
  const resolvedLevers = lawLeversByCountry ?? preloaded?.lawLeversByCountry;
  const lawManpowerMult = lawLever(resolvedLevers?.get(countryId), "manpowerPoolMult");
  return withTurnValueSettlement(
    db,
    "military-reinforcement",
    turn,
    (db) => reinforceInTransaction(db, countryId, preloaded?.population, lawManpowerMult),
    { sourceKey: `${countryId}:${turn}`, expectedWorldId: preloaded?.expectedWorldId }
  );
}

async function reinforceInTransaction(
  db: Db,
  countryId: string,
  knownPopulation?: number,
  lawManpowerMult = 1
): Promise<{ regenerated: number; reinforced: number; drawn: number }> {
  const stance = await resolveConscriptionStanceFor(db, countryId);

  const population =
    knownPopulation ??
    (
      await statesCollection<{ population?: number }>(db)
        .find({ countryId: countryId as CountryId }, { projection: { population: 1 } })
        .toArray()
    ).reduce((a, s) => a + (s.population ?? 0), 0);

  // The roster and pool share one snapshot so replacements account for recent losses.
  const apply = async (session?: ClientSession) => {
    const { pool, mode } = await getNationalManpower(db, countryId, session);
    let available = availableManpower(population, stance, pool, lawManpowerMult);
    const regenerated = Math.max(0, available - pool);

    if (mode === "off") {
      if (regenerated > 0) {
        await setNationalManpower(db, countryId, { pool: available }, session);
      }
      return { regenerated, reinforced: 0, drawn: 0 };
    }

    // A nation whose stance forbids conscription reinforces with trained men instead.
    const effectiveMode = mode === "conscript" && !stance.conscriptAllowed ? "trained" : mode;
    const unitsCol = getMilitaryUnitsCollection(db);
    const units = await unitsCol
      .find({ countryId: countryId as CountryId }, { session })
      .sort({ _id: 1 })
      .toArray();
    const demands = units.map((unit) => ({
      id: String(unit._id),
      desired: reinforceUnit(unit, effectiveMode, Number.MAX_SAFE_INTEGER).drawn,
    }));
    const allocation = allocateReinforcements(demands, available);
    const ops = [];
    let drawn = 0;
    for (const u of units) {
      const r = reinforceUnit(u, effectiveMode, allocation.get(String(u._id)) ?? 0);
      if (r.drawn === 0) continue;
      available -= r.drawn;
      drawn += r.drawn;
      ops.push({
        updateOne: {
          filter: { _id: u._id },
          update: { $set: { personnel: r.personnel, vet: r.vet, xp: r.xp } },
        },
      });
    }
    if (ops.length) await unitsCol.bulkWrite(ops, session ? { session } : undefined);
    await setNationalManpower(db, countryId, { pool: available }, session);
    return { regenerated, reinforced: ops.length, drawn };
  };
  return apply(boundSession(db));
}

function availableManpower(
  population: number,
  stance: ConscriptionStance,
  pool: number,
  lawManpowerMult = 1
): number {
  const mult = clampManpowerLawMult(lawManpowerMult);
  const cap = manpowerCeiling(population, stance.poolMult, mult);
  const regen = Math.floor(population * ATTRITION.manpowerRegenFraction * stance.poolMult * mult);
  return Math.min(cap, pool + regen);
}

export async function loadReinforcementStances(
  db: Db,
  countries: readonly string[]
): Promise<Map<string, ConscriptionStance>> {
  const lawIds = Object.values(RESERVE_LAW_BY_COUNTRY);
  const [policies, carriedLaws] = await Promise.all([
    statePoliciesCollection(db)
      .find(
        { scope: "national", legislationTypeId: { $in: lawIds } },
        { projection: { legislationTypeId: 1, policyOptionIndex: 1 } }
      )
      .toArray(),
    legislationTypesCollection<{ _id: string; countryScope?: string }>(db)
      .find({ _id: { $in: lawIds } }, { projection: { _id: 1, countryScope: 1 } })
      .toArray(),
  ]);
  const recorded = new Map<string, number>();
  for (const policy of policies) {
    if (!recorded.has(policy.legislationTypeId)) {
      recorded.set(policy.legislationTypeId, policy.policyOptionIndex);
    }
  }
  const carriedByScope = new Map<string, string>();
  for (const law of carriedLaws) {
    if (law.countryScope && !carriedByScope.has(law.countryScope)) {
      carriedByScope.set(law.countryScope, law._id);
    }
  }
  return new Map(
    countries.map((countryId) => {
      const lawId =
        RESERVE_LAW_BY_COUNTRY[countryId] ?? carriedByScope.get(countryId.toLowerCase());
      if (!lawId) return [countryId, resolveConscriptionStance(countryId)];
      const law = getLaw(lawId);
      const level = recorded.get(lawId);
      const baseline =
        law && law.kind !== "tax" && law.allowedScope !== "regional" ? (law.baselineLevel ?? 0) : 0;
      return [countryId, stanceForReserveLevel(typeof level === "number" ? level : baseline)];
    })
  );
}

export function hasReinforcementWork(
  population: number,
  stance: ConscriptionStance,
  manpower: Pick<NationalManpower, "pool" | "mode"> | undefined,
  units: Pick<MilitaryUnit, "domain" | "type" | "personnel" | "vet" | "xp">[],
  lawManpowerMult = 1
): boolean {
  const { pool, mode } = manpower ?? { pool: 0, mode: "trained" };
  const available = availableManpower(population, stance, pool, lawManpowerMult);
  if (mode === "off") return available > pool;
  const effectiveMode = mode === "conscript" && !stance.conscriptAllowed ? "trained" : mode;
  return (
    available !== pool ||
    units.some((unit) => reinforceUnit(unit, effectiveMode, available).drawn > 0)
  );
}
