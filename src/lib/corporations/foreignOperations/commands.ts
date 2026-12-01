import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import { boundSession } from "@/lib/db/sessionDb";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { foreignOperationsRestrictionsCollection } from "@/lib/db/repositories/foreignOperationsRestrictions";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { foreignOperationsRestrictionId } from "./store";

export type ForeignOperationPolicyResult =
  { ok: true; changed: boolean } | { ok: false; status: number; error: string };

/** The authorized shell must run this and its ministerial charge in one transaction. */
export async function setForeignOperationPolicy(
  db: Db,
  input: {
    hostCountryId: CountryId;
    corporationId: ObjectId;
    sectorType: OperatingSectorType;
    actorId: ObjectId;
    enabled: boolean;
    durationTurns?: number;
  }
): Promise<ForeignOperationPolicyResult> {
  if (!boundSession(db)) throw new Error("Foreign operation policy requires a transaction");
  const fence = await fenceEconomicTurn(db);
  if (fence) return fence;
  const id = foreignOperationsRestrictionId(
    input.hostCountryId,
    input.sectorType,
    input.corporationId
  );
  const policies = foreignOperationsRestrictionsCollection(db);
  if (!input.enabled) {
    const result = await policies.deleteOne({ _id: id });
    return { ok: true, changed: result.deletedCount > 0 };
  }
  const [corporation, clock, existing] = await Promise.all([
    corporationsCollection(db).findOne(
      { _id: input.corporationId },
      { projection: { countryId: 1 } }
    ),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
    policies.findOne({ _id: id }),
  ]);
  if (!corporation) return { ok: false, status: 404, error: "Corporation not found." };
  if (!corporation.countryId || corporation.countryId === input.hostCountryId)
    return { ok: false, status: 400, error: "Choose a corporation based in another country." };
  if (!clock || !Number.isSafeInteger(clock.currentTurn) || clock.currentTurn < 0)
    return { ok: false, status: 409, error: "The current turn is unavailable." };
  if (
    input.durationTurns != null &&
    (!Number.isSafeInteger(input.durationTurns) || input.durationTurns < 1)
  )
    return { ok: false, status: 400, error: "Invalid restriction duration." };
  const currentTurn = clock.currentTurn;
  if (existing && (existing.expiresTurn == null || existing.expiresTurn > currentTurn))
    return { ok: true, changed: false };
  const expiresTurn = input.durationTurns == null ? undefined : currentTurn + input.durationTurns;
  if (expiresTurn != null && !Number.isSafeInteger(expiresTurn))
    return { ok: false, status: 400, error: "Invalid restriction duration." };
  await policies.replaceOne(
    { _id: id },
    {
      _id: id,
      hostCountryId: input.hostCountryId,
      corporationId: input.corporationId,
      sectorType: input.sectorType,
      createdBy: input.actorId,
      createdTurn: currentTurn,
      ...(expiresTurn == null ? {} : { expiresTurn }),
    },
    { upsert: true }
  );
  return { ok: true, changed: true };
}
