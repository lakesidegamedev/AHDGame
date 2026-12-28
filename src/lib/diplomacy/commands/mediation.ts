import { ObjectId, type Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { DiplomaticMediationDoc } from "@/lib/db/types/diplomacy";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import { getConflict } from "@/lib/db/collections/conflicts";
import { diplomaticMediationsCollection } from "@/lib/db/repositories/diplomaticMediations";
import { sanitizeDiplomaticText } from "@/lib/antagonist/rules/sanitizer";
import { logWireEvent } from "@/lib/wireEvent";
import { validatePeaceTreatyBundle } from "../rules/peaceTreatyBundle";

/**
 * Open a neutral third-party mediation summit proposing a multi-clause peace
 * treaty package for both sides of an active war to accept or reject.
 */
export async function proposeMediationSummit(
  db: Db,
  params: {
    conflictId: string;
    mediatorCountry: CountryId;
    actorId: string;
    actorName: string;
    clauses: PeaceTerm[];
    summary: string;
    currentTurn: number;
    now?: Date;
  }
): Promise<{ ok: true; mediation: DiplomaticMediationDoc } | { ok: false; error: string }> {
  const conflict = await getConflict(db, params.conflictId);
  if (!conflict || conflict.status === "resolved") {
    return { ok: false, error: "Active conflict not found." };
  }

  const sideACountries = conflict.sideA?.countries ?? [];
  const sideBCountries = conflict.sideB?.countries ?? [];
  if (sideACountries.length === 0 || sideBCountries.length === 0) {
    return { ok: false, error: "Both sides must have sovereign governments to mediate." };
  }
  if (
    sideACountries.includes(params.mediatorCountry) ||
    sideBCountries.includes(params.mediatorCountry)
  ) {
    return { ok: false, error: "Mediator must be a neutral third party outside this war." };
  }

  const bundleCheck = validatePeaceTreatyBundle(params.clauses);
  if (!bundleCheck.ok) {
    return { ok: false, error: bundleCheck.error ?? "Invalid peace treaty bundle." };
  }
  const summaryCheck = sanitizeDiplomaticText(params.summary, { minLength: 4, maxLength: 600 });
  if (!summaryCheck.ok) {
    return { ok: false, error: `Invalid summary (${summaryCheck.rejectedReason ?? "safety"}).` };
  }

  const now = params.now ?? new Date();
  const mediation: DiplomaticMediationDoc = {
    _id: new ObjectId(),
    conflictId: conflict._id,
    mediatorCountry: params.mediatorCountry,
    proposedByActorId: params.actorId,
    proposedByName: params.actorName,
    sideACountry: sideACountries[0],
    sideBCountry: sideBCountries[0],
    clauses: params.clauses,
    summary: summaryCheck.sanitized,
    status: "pending",
    sideAAccepted: false,
    sideBAccepted: false,
    createdTurn: params.currentTurn,
    expiresTurn: params.currentTurn + 36,
    createdAt: now,
    updatedAt: now,
  };

  await diplomaticMediationsCollection<DiplomaticMediationDoc>(db).insertOne(mediation);
  const mediatorName = COUNTRY_CONFIGS[params.mediatorCountry]?.name ?? params.mediatorCountry;
  await logWireEvent(
    "country_brief",
    `${mediatorName} opened a mediation summit for ${conflict.name} (${params.clauses.length} clause${params.clauses.length === 1 ? "" : "s"}).`
  );

  return { ok: true, mediation };
}
