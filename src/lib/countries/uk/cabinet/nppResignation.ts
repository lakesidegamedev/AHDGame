/**
 * NPP caretaker-minister resignation shell.
 *
 * Decision logic is pure in `./rules/nppResignation.ts`; this module loads the
 * seat, vacates it, and records the flat `ministerResigned` confidence hit:
 * heavier for a Great Office of State, matching the player-resignation flow.
 * UK-only: the confidence gauge persists on the `ukGovernment` singleton.
 */

import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { GovernmentApproval } from "@/lib/db/types/governmentApproval";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { GREAT_OFFICE_POSITION_IDS } from "@/lib/countries/uk/confidence/confidenceGauge";
import { applyConfidenceEventToGov } from "@/lib/countries/uk/confidence/confidenceGaugeStore";
import {
  shouldNppMinisterResign,
  type NppResignationInput,
} from "@/lib/countries/uk/cabinet/rules/nppResignation";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";

export interface NppCaretakerResignationArgs {
  countryId: CountryId;
  /** The caretaker seat's cabinetMembers _id. */
  memberId: ObjectId;
  positionId: string;
  /** Resignation decision inputs (approval + tenure come from the caller). */
  input: NppResignationInput;
  rng: () => number;
  now: Date;
}

export interface NppCaretakerResignationResult {
  resigned: boolean;
}

/**
 * Vacate an NPP caretaker seat when the NPP AI chooses to resign. Guarded by
 * `isNPP` + `_id` so a concurrent dismissal/appointment wins the race and
 * this becomes a no-op rather than a double vacate. The seat is left vacant
 * for the head to re-appoint, mirroring `dismissCaretakerMinister`.
 */
export async function resignNppCaretakerMinister(
  db: Db,
  args: NppCaretakerResignationArgs
): Promise<NppCaretakerResignationResult> {
  const { countryId, memberId, positionId, input, rng, now } = args;
  if (!shouldNppMinisterResign(input, rng)) return { resigned: false };

  const removed = await getCabinetMembersCollection(db).deleteOne({
    _id: memberId,
    countryId,
    isNPP: true,
  });
  if (removed.deletedCount === 0) return { resigned: false };

  // eslint-disable-next-line local/no-country-literals -- the confidence gauge and Great Offices are UK-specific structures (ukGovernment singleton)
  if (countryId === "UK") {
    const greatOffice = GREAT_OFFICE_POSITION_IDS.has(positionId);
    await applyConfidenceEventToGov(db, { kind: "ministerResigned", greatOffice }, now);
  }
  return { resigned: true };
}

/** Read the latest aggregate approval for the resignation rule (UK hook). */
export async function readApprovalForResignation(db: Db, countryId: CountryId): Promise<number> {
  const doc = await governmentApprovalsCollection(db).findOne({ _id: countryId });
  return typeof doc?.approvalRating === "number" ? doc.approvalRating : 50;
}
