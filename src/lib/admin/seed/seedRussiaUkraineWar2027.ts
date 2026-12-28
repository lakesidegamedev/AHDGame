import type { Db } from "mongodb";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import { getConflictsCollection } from "@/lib/db/collections/conflicts";
import { getMilitaryUnitsCollection } from "@/lib/db/collections/militaryUnits";
import { statesCollection } from "@/lib/db/repositories/states";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { buildConflict, deployOpeningForces } from "@/lib/military/createConflict";

export const RUSSIA_UKRAINE_WAR_2027_ID = "ru_ukr_war_2027";

/**
 * Seeds a real active RU vs UKR interstate war for `2027-default` bootstrap so
 * combat, attrition, war weariness, aid, and peace negotiations operate on live
 * ConflictDoc + deployed military units from turn 1.
 *
 * Strictly idempotent and gated to `2027-default` when both RU and UKR have
 * seeded states.
 */
export async function seedRussiaUkraineWar2027(
  db: Db,
  log: (msg: string) => void,
  preset: string
): Promise<ConflictDoc | null> {
  if (preset !== "2027-default") return null;

  const [ruStates, ukrStates] = await Promise.all([
    statesCollection(db).countDocuments({ countryId: "RU" }),
    statesCollection(db).countDocuments({ countryId: "UKR" }),
  ]);
  if (ruStates === 0 || ukrStates === 0) {
    log("Skipping RU-UKR 2027 active war seed: RU or UKR states absent");
    return null;
  }

  const conflicts = getConflictsCollection(db);
  const existing = await conflicts.findOne({
    $or: [
      { _id: RUSSIA_UKRAINE_WAR_2027_ID },
      {
        status: { $ne: "resolved" },
        $and: [
          { $or: [{ "sideA.countries": "RU" }, { "sideB.countries": "RU" }] },
          { $or: [{ "sideA.countries": "UKR" }, { "sideB.countries": "UKR" }] },
        ],
      },
    ],
  });

  if (existing) {
    const deployed = await getMilitaryUnitsCollection(db).countDocuments({
      theaterId: existing._id,
    });
    if (deployed === 0) {
      await deployOpeningForces(db, existing);
      log(`Deployed opening forces to existing RU-UKR war (${existing._id})`);
    } else {
      log(`RU-UKR 2027 war already active (${existing._id}, ${deployed} units deployed)`);
    }
    return existing;
  }

  const conflictId = await getNextSequentialId(db, "conflict");
  const base = buildConflict({
    id: RUSSIA_UKRAINE_WAR_2027_ID,
    conflictId,
    name: "Russo-Ukrainian War",
    hostCountry: "UKR",
    type: "interstate",
    sideA: { label: "Russian Federation", countries: ["RU"], kind: "state" },
    sideB: { label: "Ukraine", countries: ["UKR"], kind: "state" },
    startTurn: 1,
    createdBy: "seed",
    seaAccess: true,
  });

  // Ongoing 2027 war opening calibration aligned with `russia_ukraine_security`:
  // Ukraine (sideB) holds ~82% of its sovereign territory (~18% occupied),
  // measured from the 100% pre-invasion baseline.
  const doc: ConflictDoc = {
    ...base,
    control: 82,
    controlStart: 100,
    intensity: 75,
    severity: "HIGH",
    status: "active",
  };

  await conflicts.insertOne(doc);
  await deployOpeningForces(db, doc);
  const deployed = await getMilitaryUnitsCollection(db).countDocuments({ theaterId: doc._id });
  log(
    `Seeded active RU-UKR 2027 war (${doc._id}, control=${doc.control}, intensity=${doc.intensity}, ${deployed} units deployed)`
  );
  return doc;
}
