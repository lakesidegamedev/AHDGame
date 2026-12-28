/**
 * Refuge offered by a country outside a war. The order sits on the conflict and
 * is carried out by the demographics phase through the same planner as crisis
 * reception, so people are moved rather than created and services are billed on
 * the arrivals that actually happen.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import type { State } from "@/lib/db/types/state";
import { getConflict } from "@/lib/db/collections/conflicts";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { ensureDemographicWorldEpoch } from "@/lib/demographics/worldEpoch";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";
import { loadRefugeeAdmissionAuthorization } from "./refugeeAdmission";
import type { RefugeeReceptionOrder } from "./rules/refugeeReception";
import {
  WAR_REFUGE_SCALES,
  WAR_REFUGE_SERVICE_GDP_SHARE,
  WAR_REFUGE_SERVICE_TURNS,
  WAR_REFUGE_WINDOW_TURNS,
  type WarRefugeScale,
} from "./rules/warRefuge";

export async function openWarRefuge(
  db: Db,
  params: { conflictId: string; hostCountry: CountryId; scale: WarRefugeScale }
): Promise<{ ok: true; order: RefugeeReceptionOrder } | { ok: false; error: string }> {
  const { hostCountry } = params;
  const conflict = await getConflict(db, params.conflictId);
  if (!conflict || isConflictConcluded(conflict.status))
    return { ok: false, error: "That war is already over." };
  if ([...conflict.sideA.countries, ...conflict.sideB.countries].includes(hostCountry))
    return { ok: false, error: "A country fighting this war cannot offer refuge from it." };
  const origin = conflict.hostCountry as CountryId;
  if (!COUNTRY_CONFIGS[origin] || origin === hostCountry)
    return { ok: false, error: "Nobody from this war can be moved to your country." };

  const [world, states, budget, authorization] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: { worldEpochId: 1, currentTurn: 1, isProcessing: 1, processingTargetTurn: 1 },
      }
    ),
    statesCollection(db)
      .find(
        { countryId: { $in: [hostCountry, origin] as State["countryId"][] } },
        { projection: { _id: 1, countryId: 1, population: 1 } }
      )
      .toArray(),
    federalBudgetCollection(db).findOne(
      { countryId: hostCountry },
      { projection: { gdp: 1, gdpSmoothed: 1 } }
    ),
    loadRefugeeAdmissionAuthorization(db, hostCountry),
  ]);
  if (!world || !Number.isSafeInteger(world.currentTurn) || world.currentTurn < 1)
    return { ok: false, error: "The game clock is not running." };
  const peopleOf = (countryId: CountryId) =>
    states
      .filter((s) => s.countryId === countryId && !NATIONAL_SCOPE_IDS.has(s._id))
      .reduce((sum, s) => sum + (s.population ?? 0), 0);
  const residents = peopleOf(hostCountry);
  const gdp = budget?.gdpSmoothed && budget.gdpSmoothed > 0 ? budget.gdpSmoothed : budget?.gdp;
  if (!(residents > 0) || !(peopleOf(origin) > 0) || !gdp || !(gdp > 0))
    return { ok: false, error: "Nobody from this war can be moved to your country." };
  if (!(authorization.admissionMultiplier > 0))
    return {
      ok: false,
      error: "Your asylum law is closed. Change the law before offering refuge.",
    };

  const epochId = await ensureDemographicWorldEpoch(db, world);
  const effectiveTurn = Math.max(
    world.currentTurn + 1,
    world.isProcessing === true ? (world.processingTargetTurn ?? world.currentTurn) + 1 : 1
  );
  authorization.displacementActive = true;
  const id = `${epochId}:${conflict._id}:${effectiveTurn}:${hostCountry}:war-refuge`;
  const order: RefugeeReceptionOrder = {
    _id: id,
    worldEpochId: epochId,
    origin: "war",
    interactionId: conflict._id,
    crisisId: conflict._id,
    nodeId: "war-refuge",
    optionId: params.scale,
    originCountryId: origin,
    destinationCountryId: hostCountry,
    effectiveTurn,
    expiresTurn: effectiveTurn + WAR_REFUGE_WINDOW_TURNS,
    requestedPeople: residents * WAR_REFUGE_SCALES[params.scale],
    annualServiceCostPerPerson: (gdp / residents) * WAR_REFUGE_SERVICE_GDP_SHARE,
    serviceDurationTurns: WAR_REFUGE_SERVICE_TURNS,
    authorization,
    status: "pending",
  };
  const written = await conflictsCollection(db).updateOne(
    {
      _id: conflict._id,
      refugeOrders: {
        $not: {
          $elemMatch: {
            destinationCountryId: hostCountry,
            worldEpochId: epochId,
            effectiveTurn: { $gt: effectiveTurn - WAR_REFUGE_WINDOW_TURNS },
          },
        },
      },
    },
    { $push: { refugeOrders: order }, $set: { refugeOrdersPending: true } }
  );
  if (written.modifiedCount !== 1)
    return {
      ok: false,
      error: `Your country opened its doors recently. It can do so again every ${WAR_REFUGE_WINDOW_TURNS} turns.`,
    };
  return { ok: true, order };
}

/** Orders whose turn has come, including those from a war that ended since. */
export async function loadPendingWarRefuge(
  db: Db,
  worldEpochId: string,
  turn: number
): Promise<RefugeeReceptionOrder[]> {
  const rows = await conflictsCollection(db)
    .find({ refugeOrdersPending: true }, { projection: { refugeOrders: 1 } })
    .toArray();
  return rows.flatMap((row) =>
    (row.refugeOrders ?? []).filter(
      (order) =>
        order.status === "pending" &&
        order.worldEpochId === worldEpochId &&
        order.effectiveTurn <= turn
    )
  );
}

export async function completeWarRefuge(
  db: Db,
  done: readonly { _id: string; crisisId: string }[]
): Promise<void> {
  if (done.length === 0) return;
  const conflicts = conflictsCollection(db);
  await conflicts.bulkWrite(
    done.map((order): AnyBulkWriteOperation<ConflictDoc> => ({
      updateOne: {
        filter: { _id: order.crisisId, "refugeOrders._id": order._id },
        update: { $set: { "refugeOrders.$.status": "complete" } },
      },
    })),
    { ordered: true }
  );
  await conflicts.updateMany(
    {
      _id: { $in: [...new Set(done.map((order) => order.crisisId))] },
      refugeOrders: { $not: { $elemMatch: { status: "pending" } } },
    },
    { $set: { refugeOrdersPending: false } }
  );
}
