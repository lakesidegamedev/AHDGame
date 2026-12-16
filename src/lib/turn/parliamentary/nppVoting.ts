import type { Db, Document, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { RuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";

export type AutoVoteNpps = (
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  officeLayout: RuntimeCountryOffices
) => Promise<void>;

export async function loadNppWhipsForGovernmentVote(
  db: Db,
  voteId: ObjectId,
  targetType: "pmAppointmentVote" | "noConfidenceVote"
): Promise<Map<string, "for" | "against">> {
  const whips = await billWhipsCollection<Document>(db)
    .find<{ partyId: string; direction: "for" | "against" }>({
      targetType,
      targetId: voteId,
      // Character whips write player votes directly. Legacy whips target NPPs.
      $or: [{ audience: "npp" }, { audience: { $exists: false } }],
    })
    .toArray();
  return new Map(whips.map((whip) => [whip.partyId, whip.direction]));
}
