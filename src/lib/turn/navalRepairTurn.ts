import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { getCurrentTurn } from "./currentTurn";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { MilitaryUnit } from "@/lib/db/types/militaryUnit";
import { getMilitaryUnitsCollection } from "@/lib/db/collections/militaryUnits";
import { getUnitArchetype } from "@/lib/constants/military";
import { getNationalArsenal, drawLots } from "@/lib/db/collections/nationalArsenal";
import { lotsRequired, lotsToRepair, repairOrder } from "@/lib/military/arsenal";
import { FREE_REPAIR_CEILING } from "@/lib/navair/repair";

export interface NavalRepairResult {
  unitsRepaired: number;
  lotsUsed: number;
}

/**
 * Repair naval and air formations that have reached or fallen below the
 * free repair ceiling. Spend stock on the worst damage first because it
 * restores the most fighting strength per lot. Allocate repairs before refits
 * so equipment top-ups cannot exhaust the stock needed to restore service.
 */
async function applyNavalRepairInTransaction(
  db: Db,
  countryId: string
): Promise<NavalRepairResult> {
  const unitsCol = getMilitaryUnitsCollection(db);
  const units = await unitsCol
    .find(
      { countryId: countryId as CountryId, domain: { $in: ["naval", "air"] } },
      {
        projection: { _id: 1, countryId: 1, domain: 1, type: 1, equipment: 1, integrity: 1 },
      }
    )
    .toArray();
  if (units.length === 0) return { unitsRepaired: 0, lotsUsed: 0 };

  const arsenal = await getNationalArsenal(db, countryId);
  // Nothing in either store anywhere - skip before touching a single unit.
  if (!(arsenal.stock.naval > 0 || arsenal.stock.air > 0)) {
    return { unitsRepaired: 0, lotsUsed: 0 };
  }

  const ops: AnyBulkWriteOperation<MilitaryUnit>[] = [];
  let lotsUsed = 0;
  // Allocate against the transaction snapshot, then draw each domain once.
  const drawnByDomain = new Map<string, number>();

  // Grouped by domain because each draws from its own store: a full aircraft store does
  // not help a wrecked fleet, which is the whole point of a per-domain arsenal.
  const byDomain = new Map<string, MilitaryUnit[]>();
  for (const u of units) {
    if (!byDomain.has(u.domain)) byDomain.set(u.domain, []);
    byDomain.get(u.domain)!.push(u);
  }

  for (const [domain, domainUnits] of byDomain) {
    if ((arsenal.stock[domain as keyof typeof arsenal.stock] ?? 0) <= 0) continue;

    for (const unit of repairOrder(domainUnits)) {
      const archetype = getUnitArchetype(unit.domain, unit.type);
      // An unrecognised archetype has no known materiel requirement; leave it alone rather
      // than guessing one.
      if (!archetype) continue;

      const integrity = unit.integrity ?? 100;

      // Materiel is only spent where free repair cannot finish the job. Well above the
      // station ceiling a lot buys a single point of condition against a hundred at the
      // bottom, so an unconditional sweep would drain the store on scratches and starve
      // refit, which runs immediately after this.
      //
      // At the ceiling EXACTLY is the important case, and the reason this is `>` and not
      // `>=`. Free repair parks every forward-deployed hull on precisely this number and
      // then stops. A `>=` gate therefore excluded the one formation the paid tier exists
      // for: a fleet that mended itself as far as it could while the arsenal was empty
      // could never spend the materiel once it finally arrived, and would sit at the
      // ceiling for ever.
      if (integrity > FREE_REPAIR_CEILING.station) continue;

      const needed = lotsToRepair(unit, lotsRequired(archetype));
      if (needed <= 0) continue;

      const drawn = Math.min(
        needed,
        Math.max(0, arsenal.stock[unit.domain] - (drawnByDomain.get(unit.domain) ?? 0))
      );
      if (drawn <= 0) break; // this domain's store is exhausted

      // Proportional to what was actually drawn, never the full restore. Awarding full
      // condition for a partial draw is the same bug `applyEquipmentLots` exists to avoid
      // on the equipment side: materiel a nation paid for must buy exactly what it bought.
      const restored = ((100 - integrity) * drawn) / needed;

      ops.push({
        updateOne: {
          filter: { _id: unit._id },
          update: { $set: { integrity: Math.min(100, integrity + restored) } },
        },
      });
      lotsUsed += drawn;
      drawnByDomain.set(unit.domain, (drawnByDomain.get(unit.domain) ?? 0) + drawn);
    }
  }

  for (const [domain, lots] of drawnByDomain) {
    const drawn = await drawLots(db, countryId, domain as MilitaryUnit["domain"], lots);
    if (drawn !== lots) throw new Error("Arsenal changed during equipment allocation");
  }
  if (ops.length > 0) {
    const result = await unitsCol.bulkWrite(ops);
    if (result.matchedCount !== ops.length)
      throw new Error("Military formations changed during equipment delivery");
  }
  return { unitsRepaired: ops.length, lotsUsed };
}

/** A country receipt binds consumed lots to their delivered equipment for this turn. */
export async function applyNavalRepair(
  db: Db,
  countryId: string,
  _knownUnits?: MilitaryUnit[],
  turn?: number,
  preloaded?: { hasEligibleWork: boolean; expectedWorldId?: string }
): Promise<NavalRepairResult> {
  if (preloaded?.hasEligibleWork === false) return { unitsRepaired: 0, lotsUsed: 0 };
  const settledTurn = turn ?? (await getCurrentTurn(db));
  return withTurnValueSettlement(
    db,
    "naval-repair",
    settledTurn,
    (db) => applyNavalRepairInTransaction(db, countryId),
    { sourceKey: `${countryId}:${settledTurn}`, expectedWorldId: preloaded?.expectedWorldId }
  );
}
