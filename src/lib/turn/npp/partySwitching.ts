import { ObjectId } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { withPartyTerritoryMutation } from "@/lib/parties/territoryMutation";
import { PartyTerritoryError } from "@/lib/parties/territoryErrors";
import { calculateRelocationCapacity } from "@/lib/npp/recruitment";
import { planPartySwitches } from "@/lib/npp/party/switchPlan";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { turnLockFenceActive, turnLockFenceFilter } from "@/lib/turn/turnLockHolder";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { slateCandidatesCollection } from "@/lib/db/repositories/slateCandidates";
import { caucusMembershipsCollection } from "@/lib/db/repositories/caucusMemberships";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionStatusBlocksFurtherEntry } from "@/lib/elections/activeCandidacy";
import type { NPPContext } from "./context";
import type { NPP } from "@/lib/db/types";

/** Runs under the turn lock before slate response and election entry. */
export async function processNppPartySwitches(
  ctx: NPPContext,
  currentTurn = ctx.currentTurn
): Promise<number> {
  const { db, now } = ctx;
  if (!turnLockFenceActive()) return 0;
  const parties = [...ctx.partyByCompositeKey.values()]
    .filter(
      (party) =>
        !party.isDefunct &&
        COUNTRY_CONFIGS[party.countryId]?.governmentType !== "onePartyState" &&
        (ctx.nppElectionEligiblePartyKeys?.has(`${party.countryId}:${party.sequentialId}`) ?? false)
    )
    .map((party) => ({
      id: String(party.sequentialId),
      countryId: party.countryId,
      economic: party.economicPosition,
      social: party.socialPosition,
    }));
  const orgs = new Set(
    [...ctx.statePartyOrgs.values()]
      .filter(
        (org) =>
          Number.isFinite(org.organization) && org.organization > 0 && org.hasPresence !== false
      )
      .map((org) => `${org.countryId}:${org.partyId}:${org.stateId}`)
  );
  const people = ctx.allNPPs
    .filter((npp) => !ctx.officialsByNPP.has(npp._id.toString()))
    .map((npp) => ({
      id: npp._id.toHexString(),
      countryId: npp.countryId ?? COUNTRY_CONFIGS.US.id,
      partyId: npp.party,
      homeState: npp.homeState,
      loyalty: npp.personality?.loyalty ?? NaN,
      economic: npp.policies?.economic ?? NaN,
      social: npp.policies?.social ?? NaN,
      lastSwitchTurn: npp.lastPartySwitchTurn,
    }));
  const plan = planPartySwitches(
    people,
    parties,
    (country, party, state) => orgs.has(`${country}:${party}:${state}`),
    currentTurn
  );
  // A replay reloads the committed NPP state into the context, so an empty
  // plan needs neither a turn write nor a completion receipt.
  if (plan.length === 0) return 0;
  const lockParties = plan.flatMap(({ person, destination }) => [
    { countryId: person.countryId as CountryId, partyId: person.partyId },
    { countryId: person.countryId as CountryId, partyId: destination.id },
  ]);
  let changed: { id: string; party: string }[];
  try {
    changed = await withPartyTerritoryMutation(db, lockParties, () =>
      withTurnValueSettlement(db, "npp-party-switch", currentTurn, async (tx) => {
        const fence = await gameStateCollection(tx).updateOne(
          {
            _id: "current",
            isProcessing: true,
            processingTargetTurn: currentTurn,
            ...turnLockFenceFilter(),
          },
          { $inc: { nppPartySwitchRevision: 1 } }
        );
        if (fence.matchedCount !== 1) throw new Error("NPP party switch lost its turn lock");
        const ids = plan.map(({ person }) => new ObjectId(person.id));
        const countries = [...new Set(plan.map(({ person }) => person.countryId as CountryId))];
        const currentNpps = await nppsCollection(tx)
          .find(
            { _id: { $in: ids } },
            {
              projection: {
                currentOffice: 1,
                retiredAt: 1,
                party: 1,
                countryId: 1,
                homeState: 1,
                "personality.loyalty": 1,
                "policies.economic": 1,
                "policies.social": 1,
                lastPartySwitchTurn: 1,
              },
            }
          )
          .toArray();
        const officials = await electedOfficialsCollection(tx)
          .find({ nppId: { $in: ids } })
          .toArray();
        const candidates = await electionCandidatesCollection(tx)
          .find({
            status: "active",
            $or: [{ nppId: { $in: ids } }, { characterId: { $in: ids }, isNPP: true }],
          })
          .toArray();
        const slates = await slateCandidatesCollection(tx)
          .find({
            candidateType: "npp",
            candidateId: { $in: ids },
            status: { $in: ["accepted", "filed"] },
          })
          .toArray();
        const relatedElectionIds = [
          ...candidates.map((c) => c.electionId),
          ...slates.map((s) => s.electionId),
        ];
        const elections = await electionsCollection(tx)
          .find({ _id: { $in: relatedElectionIds } })
          .toArray();
        const partyRows = await politicalPartiesCollection(tx)
          .find({ countryId: { $in: countries }, isDefunct: { $ne: true } })
          .toArray();
        const orgRows = await statePartyOrgCollection(tx)
          .find({ countryId: { $in: countries } })
          .toArray();
        const regionRows = await statesCollection(tx)
          .find({ countryId: { $in: countries } })
          .toArray();
        const roster = await nppsCollection(tx)
          .find({
            $or: [
              { countryId: { $in: countries } },
              ...(countries.includes(COUNTRY_CONFIGS.US.id)
                ? [{ countryId: { $exists: false } }]
                : []),
            ],
            retiredAt: null,
          })
          .project({ countryId: 1, party: 1, homeState: 1 })
          .toArray();
        const electionById = new Map(elections.map((e) => [String(e._id), e]));
        const blocked = new Set(officials.map((o) => String(o.nppId)));
        for (const candidate of candidates) {
          const election = electionById.get(String(candidate.electionId));
          if (!election || electionStatusBlocksFurtherEntry(election.status))
            blocked.add(String(candidate.nppId ?? candidate.characterId));
        }
        for (const row of slates) {
          const election = electionById.get(String(row.electionId));
          if (!election || electionStatusBlocksFurtherEntry(election.status))
            blocked.add(String(row.candidateId));
        }
        const updates: import("mongodb").AnyBulkWriteOperation<NPP>[] = [];
        const result: { id: string; party: string }[] = [];
        for (const { person, destination } of plan) {
          const npp = currentNpps.find((row) => String(row._id) === person.id);
          if (
            !npp ||
            blocked.has(person.id) ||
            npp.currentOffice ||
            npp.retiredAt ||
            npp.party !== person.partyId ||
            (npp.countryId ?? COUNTRY_CONFIGS.US.id) !== person.countryId ||
            npp.homeState !== person.homeState ||
            npp.personality?.loyalty !== person.loyalty ||
            npp.policies?.economic !== person.economic ||
            npp.policies?.social !== person.social ||
            (npp.lastPartySwitchTurn != null && currentTurn - npp.lastPartySwitchTurn < 48)
          )
            continue;
          const oldParty = partyRows.find(
            (row) =>
              row.countryId === person.countryId && String(row.sequentialId) === person.partyId
          );
          const newParty = partyRows.find(
            (row) =>
              row.countryId === person.countryId && String(row.sequentialId) === destination.id
          );
          const oldSnapshot = parties.find(
            (row) => row.countryId === person.countryId && row.id === person.partyId
          );
          const org = orgRows.find(
            (row) =>
              row.countryId === person.countryId &&
              row.partyId === destination.id &&
              row.stateId === person.homeState
          );
          if (
            !oldParty ||
            !oldSnapshot ||
            !newParty ||
            !org ||
            org.hasPresence === false ||
            !(org.organization > 0) ||
            oldParty.economicPosition !== oldSnapshot.economic ||
            oldParty.socialPosition !== oldSnapshot.social ||
            newParty.economicPosition !== destination.economic ||
            newParty.socialPosition !== destination.social
          )
            continue;
          const partyRoster = roster.filter(
            (row) =>
              (row.countryId ?? COUNTRY_CONFIGS.US.id) === person.countryId &&
              row.party === destination.id
          );
          const regionalCount = partyRoster.filter(
            (row) => row.homeState === person.homeState
          ).length;
          const regions = regionRows.filter((row) => row.countryId === person.countryId).length;
          if (
            regionalCount >=
            calculateRelocationCapacity(org.organization, partyRoster.length, regions)
          )
            continue;
          updates.push({
            updateOne: {
              filter: {
                _id: npp._id,
                party: person.partyId,
                ...(npp.countryId == null
                  ? {
                      $or: [
                        { countryId: { $exists: false } },
                        { countryId: { $type: "null" as const } },
                      ],
                    }
                  : { countryId: npp.countryId }),
                homeState: person.homeState,
                retiredAt: null,
                currentOffice: null,
                "personality.loyalty": person.loyalty,
                "policies.economic": person.economic,
                "policies.social": person.social,
              },
              update: {
                $set: {
                  party: destination.id,
                  factionId: null,
                  lastPartySwitchTurn: currentTurn,
                  updatedAt: now,
                },
                $inc: { partyAdmissionRevision: 1 },
              },
            },
          });
          result.push({ id: person.id, party: destination.id });
        }
        if (!result.length) return result;
        const write = await nppsCollection(tx).bulkWrite(updates);
        if (write.matchedCount !== result.length)
          throw new Error("NPP party switch admission changed");
        const changedIds = result.map((row) => new ObjectId(row.id));
        await caucusMembershipsCollection(tx).updateMany(
          {
            memberType: "npp",
            memberId: { $in: changedIds },
            status: { $in: ["active", "invited"] },
          },
          { $set: { status: "left", leftAt: now, updatedAt: now } }
        );
        await slateCandidatesCollection(tx).updateMany(
          {
            candidateType: "npp",
            candidateId: { $in: changedIds },
            status: { $in: ["invited", "considering"] },
          },
          { $set: { status: "withdrawn", refusalReason: "npp_unavailable", updatedAt: now } }
        );
        return result;
      })
    );
  } catch (error) {
    if (error instanceof PartyTerritoryError) return 0;
    throw error;
  }
  for (const row of changed) {
    const npp = ctx.nppMap.get(row.id);
    if (npp) {
      npp.party = row.party;
      npp.factionId = null;
      npp.lastPartySwitchTurn = currentTurn;
    }
  }
  return changed.length;
}
