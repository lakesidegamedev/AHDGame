/**
 * Pull banned / unrecognised-party candidates out of live OPS races.
 *
 * Filing gates refuse new entries, but already-filed candidates stay
 * `status: "active"`, and parties banned at creation never run
 * `processBanPartyEffects`, so no one-shot cleanup withdraws their
 * in-flight candidacies.
 *
 * Runs each turn before primary resolution / vote accumulation so a
 * banned-party NPP cannot keep collecting votes. Independents are treated
 * the same as banned.
 */
import type { Db } from "mongodb";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { CountryId } from "@/lib/constants/countries";
import { getCountryState } from "@/lib/countryState";
import {
  canFieldExecutiveCandidate,
  canFieldLegislativeCandidate,
} from "@/lib/turn/onePartyConstraints";
import { removeWithdrawnCandidateFromTally } from "@/lib/elections/engine/tallyCleaner";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";

export async function withdrawOpsIneligibleCandidacies(
  db: Db,
  now: Date
): Promise<{ withdrawn: number }> {
  const liveElections = await electionsCollection(db)
    .find({ status: { $in: ["upcoming", "active", "completed"] } })
    .toArray();
  if (liveElections.length === 0) return { withdrawn: 0 };

  const electionById = new Map(
    liveElections.map((election) => [election._id.toString(), election])
  );
  const candidates = await electionCandidatesCollection(db)
    .find({
      electionId: { $in: liveElections.map((election) => election._id) },
      status: "active",
    })
    .toArray();
  if (candidates.length === 0) return { withdrawn: 0 };

  const countryIds = [
    ...new Set(liveElections.map((election) => (election.countryId ?? "US") as CountryId)),
  ];
  const opsConfigByCountry = new Map<CountryId, { governmentType: "onePartyState" }>();
  for (const countryId of countryIds) {
    const runtime = await getCountryState(db, countryId);
    if (runtime.governmentType === "onePartyState") {
      opsConfigByCountry.set(countryId, { governmentType: "onePartyState" });
    }
  }
  if (opsConfigByCountry.size === 0) return { withdrawn: 0 };

  const parties = await politicalPartiesCollection(db)
    .find({ countryId: { $in: [...opsConfigByCountry.keys()] } })
    .toArray();
  const partyByKey = new Map<string, Pick<PoliticalParty, "regimeStatus">>();
  for (const party of parties) {
    partyByKey.set(`${party.countryId ?? "US"}:${String(party.sequentialId)}`, party);
  }

  const toWithdraw: ElectionCandidate[] = [];
  for (const candidate of candidates) {
    const election = electionById.get(candidate.electionId.toString());
    if (!election) continue;
    const countryId = (election.countryId ?? candidate.countryId ?? "US") as CountryId;
    const config = opsConfigByCountry.get(countryId);
    if (!config) continue;

    const partyKey = `${countryId}:${candidate.party ?? ""}`;
    const party =
      candidate.party && candidate.party !== "independent"
        ? (partyByKey.get(partyKey) ?? null)
        : null;
    if (
      canFieldLegislativeCandidate(config, party) &&
      canFieldExecutiveCandidate(config, party, election.electionType)
    ) {
      continue;
    }
    toWithdraw.push(candidate);
  }

  if (toWithdraw.length === 0) return { withdrawn: 0 };

  const result = await electionCandidatesCollection(db).updateMany(
    { _id: { $in: toWithdraw.map((candidate) => candidate._id) } },
    { $set: { status: "withdrawn", withdrawnAt: now } }
  );

  for (const candidate of toWithdraw) {
    await removeWithdrawnCandidateFromTally(db, candidate.electionId, candidate._id.toString());
  }

  return { withdrawn: result.modifiedCount };
}
