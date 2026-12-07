import type { Db } from "mongodb";
import { runTensionTurn, type ColdWarTensionState } from "@/lib/coldwar/tension";
import {
  buildStandingPressureSnapshot,
  conflictWarPressureInput,
  syncLimitedWarPressureClocksFromRows,
  type StandingPressureSnapshot,
} from "@/lib/coldwar/standingPressure";
import { livingVietnamAsLegacyState } from "@/lib/livingConflict/vietnamCompat";
import { listNuclearPrograms } from "@/lib/db/collections/nuclearPrograms";
import { getConflictsCollection } from "@/lib/db/collections/conflicts";
import { WAR_ACCLIMATION_HOT_INTENSITY } from "@/lib/coldwar/tension";
import { crisesCollection } from "@/lib/db/repositories/crises";
import type { Document } from "mongodb";
import {
  BLOC_TENSION_FIRST_YEAR,
  blocDyadFloors,
  blocOfAlignment,
  type BlocPairId,
} from "@/lib/coldwar/rules/blocTension";
import type { CountryAlignment } from "@/lib/db/types/countryAlignment";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { countryAlignmentsCollection } from "@/lib/db/repositories/countryAlignments";

/**
 * Turn phase for global cold-war tension: read the world's standing pressure
 * and relax the shared tension value toward the floor it implies.
 *
 * The pressures mirror what the dials layer reads. The Vietnam rung comes off
 * the same legacy/living-conflict selection `getColdWarDials` makes, so the
 * phase and the console can never disagree about which ladder is live. Active
 * crises, the world's total stockpile, and the wars on the Conflicts board
 * round out the floor: an armed, embroiled world never reads calm, however
 * long nobody tests anything. A war between nuclear-armed coalitions reads
 * CRISIS at minimum, not "elevated".
 */
export async function processColdWarTensionTurn(
  db: Db,
  turn: number,
  gameState: { currentYear?: number }
): Promise<ColdWarTensionState | null> {
  const [vietnam, activeCrises, programs, conflicts, alignments, embargoes] = await Promise.all([
    livingVietnamAsLegacyState(db),
    crisesCollection<Document>(db).countDocuments({ status: "active" }),
    listNuclearPrograms(db),
    getConflictsCollection(db)
      .find(
        { status: { $ne: "resolved" } },
        { projection: { _id: 1, sideA: 1, sideB: 1, intensity: 1, limitedWarSinceTurn: 1 } }
      )
      .toArray(),
    countryAlignmentsCollection(db)
      .find({}, { projection: { entityId: 1, shares: 1, nonAligned: 1 } })
      .toArray(),
    tradeEmbargoesCollection(db)
      .find(
        {
          $or: [
            { expiresTurn: { $exists: false } },
            { expiresTurn: null },
            { expiresTurn: { $gte: turn } },
          ],
        } as never,
        { projection: { sourceCountry: 1, targetCountry: 1 } }
      )
      .toArray(),
  ]);
  await syncLimitedWarPressureClocksFromRows(db, turn, conflicts);
  const snapshot = buildStandingPressureSnapshot({
    escalationLevel: vietnam.level,
    activeCrises,
    programs,
    conflicts: conflicts.map((conflict) => {
      const pressure = conflictWarPressureInput(conflict);
      return {
        ...pressure,
        limitedWarSinceTurn:
          (conflict.intensity ?? 0) >= WAR_ACCLIMATION_HOT_INTENSITY
            ? undefined
            : (conflict.limitedWarSinceTurn ?? turn),
      };
    }),
    currentTurn: turn,
  });
  if ((gameState.currentYear ?? 0) < BLOC_TENSION_FIRST_YEAR) {
    return runTensionTurn(db, turn, snapshot.pressures);
  }
  return runTensionTurn(
    db,
    turn,
    snapshot.pressures,
    blocFloorsFromRows(snapshot, alignments, embargoes)
  );
}

/**
 * The 2027 multipolar floors (#5695): two projected reads, alignment rows for
 * who sits in which bloc and the embargoes in force, joined with the wars the
 * standing-pressure snapshot already read.
 */
export async function loadBlocDyadFloors(
  db: Db,
  turn: number,
  snapshot: Pick<StandingPressureSnapshot, "wars" | "nuclearCountries">
): Promise<Record<BlocPairId, number>> {
  const [alignments, embargoes] = await Promise.all([
    countryAlignmentsCollection(db)
      .find({}, { projection: { entityId: 1, shares: 1, nonAligned: 1 } })
      .toArray(),
    tradeEmbargoesCollection(db)
      .find(
        {
          $or: [
            { expiresTurn: { $exists: false } },
            { expiresTurn: null },
            { expiresTurn: { $gte: turn } },
          ],
        } as never,
        { projection: { sourceCountry: 1, targetCountry: 1 } }
      )
      .toArray(),
  ]);
  return blocFloorsFromRows(snapshot, alignments, embargoes);
}

function blocFloorsFromRows(
  snapshot: Pick<StandingPressureSnapshot, "wars" | "nuclearCountries">,
  alignments: CountryAlignment[],
  embargoes: TradeEmbargo[]
): Record<BlocPairId, number> {
  const rows = new Map(alignments.map((row) => [String(row.entityId), row]));
  // One embargo per country pair: a pair embargoed on five commodities is one
  // act of hostility, not five.
  const pairs = new Map<string, { sourceCountry: string; targetCountry: string }>();
  for (const e of embargoes) {
    pairs.set(`${e.sourceCountry}:${e.targetCountry}`, {
      sourceCountry: e.sourceCountry,
      targetCountry: e.targetCountry,
    });
  }
  return blocDyadFloors({
    blocOf: (countryId) => blocOfAlignment(countryId, rows.get(countryId)),
    wars: snapshot.wars,
    embargoes: [...pairs.values()],
    nuclearCountries: snapshot.nuclearCountries,
  });
}
