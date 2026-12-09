import type { AnyBulkWriteOperation, Db } from "mongodb";
import { getRegisteredCountryIds } from "@/lib/country/registeredCountries";
import type { PoliticalParty } from "@/lib/db/types/party";
import { getUKPartyConferencesCollection } from "@/lib/countries/uk/db/ukPartyConferences";
import {
  applyConferencePayoff,
  conferencePayoffNeedsSettle,
  conferenceResolutionNeedsHeal,
  nppPlatformProposalOperation,
  postConferenceNews,
  resolveConference,
} from "@/lib/countries/uk/conference/conferenceCommands";
import {
  conferenceDocId,
  conferenceHistoryEntry,
  conferenceSeedOperation,
} from "@/lib/countries/uk/conference/conferenceStore";
import {
  CONFERENCE_HISTORY_CAP,
  conferenceOpensAtTurn,
  conferenceVotingClosesTurn,
  conferenceYearForTurn,
} from "@/lib/countries/uk/conference/rules";
import type { UKPartyConference } from "@/lib/countries/uk/conference/types";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

export interface UkPartyConferenceTurnResult {
  scheduled: number;
  opened: number;
  completed: number;
  ratified: number;
  expired: number;
  payoffs: number;
}

const EMPTY: UkPartyConferenceTurnResult = {
  scheduled: 0,
  opened: 0,
  completed: 0,
  ratified: 0,
  expired: 0,
  payoffs: 0,
};

/**
 * UK party-conference turn: per-party annual lifecycle, all idempotent.
 * Seeds, opens, proposes, closes/resolves, pays out, and expires rows.
 * UK-gated: cheap no-op on worlds without a registered UK.
 */
export async function processUkPartyConferenceTurn(
  db: Db,
  currentTurn: number,
  now: Date
): Promise<UkPartyConferenceTurnResult> {
  const registered = new Set(await getRegisteredCountryIds(db));
  if (!registered.has("UK")) return { ...EMPTY };
  const result: UkPartyConferenceTurnResult = { ...EMPTY };

  const parties = await politicalPartiesCollection(db)
    .find({ countryId: "UK" })
    .project<PoliticalParty>({
      sequentialId: 1,
      name: 1,
      chairId: 1,
      economicPosition: 1,
      socialPosition: 1,
      countryId: 1,
      abbreviation: 1,
      committeeIds: 1,
      viceChairId: 1,
      treasurerId: 1,
      tier: 1,
      isDefault: 1,
      politicalStrength: 1,
      psCapEarnedRegions: 1,
    })
    .toArray();
  if (parties.length === 0) return result;
  const conferences = getUKPartyConferencesCollection(db);
  const year = conferenceYearForTurn(currentTurn);
  const opensAt = conferenceOpensAtTurn(year);
  const closesAt = conferenceVotingClosesTurn(opensAt);
  const ids = parties.map((party) => conferenceDocId("UK", String(party.sequentialId), year));
  const partyByConference = new Map(ids.map((id, i) => [id, parties[i]]));
  const currentFilter = { _id: { $in: ids } };
  let current = await conferences.find(currentFilter).toArray();
  const existing = new Set(current.map((doc) => doc._id));
  const seeds = parties.flatMap((party, i) =>
    existing.has(ids[i])
      ? []
      : [
          {
            updateOne: conferenceSeedOperation(
              "UK",
              party,
              year,
              opensAt,
              closesAt,
              now,
              currentTurn
            ),
          },
        ]
  );
  if (seeds.length) {
    result.scheduled = (await conferences.bulkWrite(seeds, { ordered: false })).upsertedCount;
    current = await conferences.find(currentFilter).toArray();
  }
  const openOps: AnyBulkWriteOperation<UKPartyConference>[] = current.flatMap((doc) => {
    if (doc.status !== "scheduled" || currentTurn < doc.opensAtTurn) return [];
    const party = partyByConference.get(doc._id)!;
    return [
      {
        updateOne: {
          filter: { _id: doc._id, status: "scheduled", opensAtTurn: { $lte: currentTurn } },
          update: {
            $set: { status: "open", openedAtTurn: currentTurn, updatedAt: now },
            $push: {
              history: {
                $each: [
                  conferenceHistoryEntry(
                    currentTurn,
                    "opened",
                    `${party.name} conference ${year} opened (voting closes turn ${doc.votingClosesTurn})`
                  ),
                ],
                $slice: -CONFERENCE_HISTORY_CAP,
              },
            },
          },
        },
      },
    ];
  });
  if (openOps.length)
    result.opened = (await conferences.bulkWrite(openOps, { ordered: false })).modifiedCount;

  const staleFilter = {
    countryId: "UK" as const,
    partyId: { $in: parties.map((party) => String(party.sequentialId)) },
    status: { $in: ["scheduled", "open"] as ("scheduled" | "open")[] },
    conferenceYear: { $lt: year },
    votingClosesTurn: { $lte: currentTurn },
  };
  const stale = await conferences
    .find(staleFilter)
    .project<Pick<UKPartyConference, "_id" | "conferenceYear">>({ _id: 1, conferenceYear: 1 })
    .toArray();
  if (stale.length) {
    const expiry = await conferences.bulkWrite(
      stale.map((doc) => ({
        updateOne: {
          filter: { ...staleFilter, _id: doc._id },
          update: {
            $set: { status: "expired", outcome: "missed", updatedAt: now },
            $push: {
              history: {
                $each: [
                  conferenceHistoryEntry(
                    currentTurn,
                    "expired",
                    `Conference ${doc.conferenceYear} missed its window and expired with no platform`
                  ),
                ],
                $slice: -CONFERENCE_HISTORY_CAP,
              },
            },
          },
        },
      })),
      { ordered: false }
    );
    result.expired = expiry.modifiedCount;
  }

  let rows = openOps.length ? await conferences.find(currentFilter).toArray() : current;
  const proposalOps = rows.flatMap((doc) => {
    const party = partyByConference.get(doc._id);
    if (!party || party.chairId || doc.status !== "open") return [];
    const updateOne = nppPlatformProposalOperation("UK", party, doc, currentTurn, now);
    return updateOne ? [{ updateOne }] : [];
  });
  if (proposalOps.length) {
    await conferences.bulkWrite(proposalOps, { ordered: false });
    rows = await conferences.find(currentFilter).toArray();
  }

  const byId = new Map(rows.map((doc) => [doc._id, doc]));
  for (const id of ids) {
    const doc = byId.get(id);
    if (!doc) continue;
    const party = partyByConference.get(id)!;
    const needsResolution =
      (doc.status === "open" && currentTurn >= doc.votingClosesTurn) ||
      (doc.status === "completed" && (doc.outcome == null || conferenceResolutionNeedsHeal(doc)));
    if (needsResolution) {
      const resolution = await resolveConference(db, "UK", party, doc, currentTurn, now);
      if (resolution.completed) {
        result.completed++;
        if (resolution.ratified) result.ratified++;
        try {
          await postConferenceNews(party.name, doc.conferenceYear, resolution.ratified);
        } catch {
          // News is decorative; the resolution is already persisted.
        }
      }
    }

    // Payoff reads the resolved row before claiming any effects.
    if (needsResolution || (doc.status === "completed" && conferencePayoffNeedsSettle(doc))) {
      const payoff = await applyConferencePayoff(db, "UK", party, doc, currentTurn, now);
      if (payoff.applied) result.payoffs++;
    }
  }

  return result;
}
