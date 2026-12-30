import type { Db, ObjectId } from "mongodb";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ContingentElectionResult } from "@/lib/elections/contingentElection";
import {
  isNppContingentId,
  toCharacterObjectId,
  toNppObjectId,
} from "@/lib/elections/resolution/contingentPersonIds";
import { nppsCollection } from "@/lib/db/repositories/npps";

function hasVicePresident(countryId: CountryId): boolean {
  return getCountryConfig(countryId).officeTypes.some((office) => office.key === "vicePresident");
}

/**
 * Who takes office beside the winner: the contingent ballot's choice, then the
 * running mate. An NPP winner without one gets their party's most influential
 * politician, because NPP tickets are entered without a running mate.
 */
export async function resolveVpIds(
  db: Db,
  election: Pick<Election, "countryId">,
  winnerCandidate: ElectionCandidate,
  contingentResult?: ContingentElectionResult
): Promise<{ vpCharId?: ObjectId; vpNppId?: ObjectId }> {
  // Only countries with the office get one. Seating a deputy elsewhere would pull
  // a politician out of their real seat for a post that does not exist.
  if (!hasVicePresident((election.countryId ?? "US") as CountryId)) return {};

  let vpCharId: ObjectId | undefined;
  let vpNppId: ObjectId | undefined;

  if (contingentResult?.vicePresidentWinnerId) {
    const contingentVpId = contingentResult.vicePresidentWinnerId;
    if (isNppContingentId(contingentVpId)) {
      vpNppId = toNppObjectId(contingentVpId);
    } else {
      vpCharId = toCharacterObjectId(contingentVpId);
    }
  } else {
    vpCharId = winnerCandidate.runningMateId;
  }

  if (winnerCandidate.isNPP && winnerCandidate.nppId && !vpCharId && !vpNppId) {
    const vpNppCandidates = await nppsCollection(db)
      .find(
        {
          party: winnerCandidate.party,
          countryId: election.countryId,
          _id: { $ne: winnerCandidate.nppId },
          retiredAt: null,
        },
        { projection: { _id: 1 } }
      )
      .sort({ politicalInfluence: -1 })
      .limit(1)
      .toArray();
    if (vpNppCandidates.length > 0) vpNppId = vpNppCandidates[0]._id;
  }

  return { vpCharId, vpNppId };
}
