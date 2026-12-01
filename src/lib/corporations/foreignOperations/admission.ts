import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import { boundSession } from "@/lib/db/sessionDb";
import { loadForeignOperationsControllers } from "../foreignOperationsControlLoader";
import {
  blocksForeignOperation,
  type ForeignOperationChange,
} from "../rules/foreignOperationsRestrictions";
import { activeForeignOperationsRestrictions } from "./store";

/** Call after acquiring the economic turn fence, in the mutation's transaction. */
export async function foreignOperationBlocked(
  db: Db,
  input: {
    corporationId: ObjectId;
    hostCountryId: CountryId;
    sectorType: OperatingSectorType;
    currentTurn: number;
    change: ForeignOperationChange;
  }
): Promise<boolean> {
  if (input.change === "existing_site") return false;
  if (!boundSession(db))
    throw new Error("Foreign operation admission requires a fenced transaction");
  const rows = await activeForeignOperationsRestrictions(db, input);
  if (rows.length === 0) return false;
  const controllers = await loadForeignOperationsControllers(db, [input.corporationId]);
  return blocksForeignOperation({
    hostCountryId: input.hostCountryId,
    sectorType: input.sectorType,
    change: input.change,
    controlledByCorporationIds: controllers.get(input.corporationId.toString())!,
    restrictions: rows.map((row) => ({
      hostCountryId: row.hostCountryId,
      sectorType: row.sectorType,
      corporationId: row.corporationId.toString(),
    })),
  });
}
