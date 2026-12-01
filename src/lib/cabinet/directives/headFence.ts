import type { Db, ObjectId } from "mongodb";
import { getHeadOfGovernmentCharacterId } from "@/lib/api/headOfGovernment";
import { getCountryState } from "@/lib/countryState";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import {
  getCountryConfig,
  getExecutiveOfficeKey,
  getHeadOfGovernmentOfficeKey,
  type CountryId,
} from "@/lib/constants/countries";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { parliamentaryGovernmentsCollection } from "@/lib/db/repositories/parliamentaryGovernments";
import { boundSession } from "@/lib/db/sessionDb";

/** Stable identity of the government, including a new term by the same person. */
export interface DirectiveHeadIdentity {
  source: "president" | "formation" | "legacy";
  officeId: string;
  cycle?: number;
  seatedAt?: Date | null;
}

/** Write the actual holder row to serialize with replacement while inside the command transaction. */
export async function fenceDirectiveHead(
  db: Db,
  countryId: CountryId,
  characterId: ObjectId,
  writeFence = true
): Promise<DirectiveHeadIdentity | null> {
  if (writeFence && !boundSession(db))
    throw new Error("Directive head fence requires a transaction");
  const headId = await getHeadOfGovernmentCharacterId(db, countryId);
  if (!headId?.equals(characterId)) return null;
  const runtime = await getCountryState(db, countryId);
  const preset = await getGameStatePreset(db);
  const config = getCountryConfig(countryId, preset);
  const separatePm =
    config.electionSystems.headOfGovernment === "parliamentary" &&
    getHeadOfGovernmentOfficeKey(countryId, preset) !== getExecutiveOfficeKey(countryId, preset);
  if (runtime.governmentType === "presidential" && !separatePm) {
    const col = electedOfficialsCollection(db);
    const row = await col.findOne({ countryId, officeType: "president", characterId });
    if (!row) return null;
    if (!writeFence)
      return { source: "president", officeId: row._id.toString(), seatedAt: row.electedAt ?? null };
    const result = await col.updateOne(
      { _id: row._id, characterId },
      { $inc: { directiveRevision: 1 } }
    );
    return result.matchedCount
      ? { source: "president", officeId: row._id.toString(), seatedAt: row.electedAt ?? null }
      : null;
  }
  const formations = getGovernmentFormationsCollection(db);
  const formation = await formations.findOne({ _id: countryId });
  if (formation) {
    if (!formation.pmCharacterId?.equals(characterId)) return null;
    if (!writeFence)
      return {
        source: "formation",
        officeId: countryId,
        cycle: formation.cycle,
        seatedAt: formation.formedAt ?? null,
      };
    const result = await formations.updateOne(
      { _id: countryId, pmCharacterId: characterId, cycle: formation.cycle },
      { $inc: { directiveRevision: 1 } }
    );
    return result.matchedCount
      ? {
          source: "formation",
          officeId: countryId,
          cycle: formation.cycle,
          seatedAt: formation.formedAt ?? null,
        }
      : null;
  }
  if (separatePm && runtime.governmentType === "presidential") return null;
  const legacy = parliamentaryGovernmentsCollection(db);
  const row = await legacy.findOne({ _id: countryId, pmCharacterId: characterId });
  if (!row) return null;
  if (!writeFence)
    return {
      source: "legacy",
      officeId: countryId,
      cycle: row.cycle,
      seatedAt: row.formedAt ?? null,
    };
  const result = await legacy.updateOne(
    { _id: countryId, pmCharacterId: characterId, cycle: row.cycle },
    { $inc: { directiveRevision: 1 } }
  );
  return result.matchedCount
    ? { source: "legacy", officeId: countryId, cycle: row.cycle, seatedAt: row.formedAt ?? null }
    : null;
}
