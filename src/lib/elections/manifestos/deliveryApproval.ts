import { ObjectId, type Db } from "mongodb";
import type { ActiveModifier } from "@/lib/approval/activeModifier";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { getManifestosCollection } from "@/lib/db/collections/manifestos";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { getPledgeCatalogEntry } from "@/lib/countries/uk/manifesto/pledgeCatalog";
import {
  evaluateDelivery,
  type EnactedPolicyLookup,
} from "@/lib/countries/uk/manifesto/manifestoPopularity";
import { getEnactedLevelsByCountry } from "@/lib/politicalLegislation/enactedLevels";
import { manifestoCampaignId } from "./campaignId";
import { loadManifestoDelivery, type ManifestoDeliveryRecord } from "./deliveryRecord";
import { manifestoElectionTypes, usesPublicCampaignManifestos } from "./campaigns";

const DELIVERY_RAMP_TURNS = 96;
const MAX_DELIVERY_APPROVAL = 2.5;

export interface PreloadedManifestoDeliveryEntry {
  leaderKey: string | null;
  modifier: ActiveModifier | null;
}

/** Shared ramp and effect calculation for single-country and batched approval paths. */
export function computeManifestoDeliveryModifier(
  record: ManifestoDeliveryRecord | null,
  turn: number
): ActiveModifier | null {
  if (!record) return null;
  const { delivery, electedTurn } = record;
  const ramp = Math.max(0, Math.min(1, (turn - electedTurn) / DELIVERY_RAMP_TURNS));
  const effect = Math.round((delivery.meter * 2 - 1) * MAX_DELIVERY_APPROVAL * ramp * 10) / 10;
  if (!effect) return null;
  return {
    id: "manifesto_delivery",
    label: "Election pledge delivery",
    detail: `${delivery.kept} of ${delivery.total} manifesto pledges are in force.`,
    effect,
    marginEffect: 0,
    sinceTurn: electedTurn,
  };
}

/** Recompute a single approval adjustment from the incumbent party's electoral promises. */
export async function manifestoDeliveryApproval(
  db: Db,
  countryId: CountryId,
  turn: number,
  leaderKey: string | null
): Promise<ActiveModifier | null> {
  if (!usesPublicCampaignManifestos(countryId) || !leaderKey) return null;
  const isNpp = leaderKey.startsWith("npp:");
  const id = isNpp ? leaderKey.slice(4) : leaderKey;
  if (!ObjectId.isValid(id)) return null;

  const countryLeader = isNpp ? nppsCollection(db) : charactersCollection(db);
  const leaderParty = await countryLeader.findOne(
    { _id: new ObjectId(id), countryId },
    { projection: { party: 1 } }
  );
  const party = leaderParty?.party;
  if (party == null || party === "independent") return null;
  const record = await loadManifestoDelivery(db, countryId, String(party), turn);
  return computeManifestoDeliveryModifier(record, turn);
}

/**
 * Batch-load manifesto delivery approval modifiers across countries in a single
 * turn snapshot sweep, returning null modifiers when a country has no active
 * locked manifesto or no party-affiliated leader.
 */
export async function preloadManifestoDeliveryModifiers(
  db: Db,
  entries: ReadonlyArray<{ countryId: CountryId; leaderKey: string | null }>,
  turn: number
): Promise<Map<CountryId, PreloadedManifestoDeliveryEntry>> {
  const result = new Map<CountryId, PreloadedManifestoDeliveryEntry>();
  const charTargets: Array<{ countryId: CountryId; leaderKey: string; id: ObjectId }> = [];
  const nppTargets: Array<{ countryId: CountryId; leaderKey: string; id: ObjectId }> = [];

  for (const { countryId, leaderKey } of entries) {
    if (!usesPublicCampaignManifestos(countryId) || !leaderKey) {
      result.set(countryId, { leaderKey, modifier: null });
      continue;
    }
    const isNpp = leaderKey.startsWith("npp:");
    const rawId = isNpp ? leaderKey.slice(4) : leaderKey;
    if (!ObjectId.isValid(rawId)) {
      result.set(countryId, { leaderKey, modifier: null });
      continue;
    }
    const target = { countryId, leaderKey, id: new ObjectId(rawId) };
    if (isNpp) nppTargets.push(target);
    else charTargets.push(target);
  }

  if (charTargets.length === 0 && nppTargets.length === 0) return result;

  const [charRows, nppRows] = await Promise.all([
    charTargets.length
      ? charactersCollection(db)
          .find(
            { _id: { $in: charTargets.map((target) => target.id) } },
            { projection: { _id: 1, countryId: 1, party: 1 } }
          )
          .toArray()
      : Promise.resolve([]),
    nppTargets.length
      ? nppsCollection(db)
          .find(
            { _id: { $in: nppTargets.map((target) => target.id) } },
            { projection: { _id: 1, countryId: 1, party: 1 } }
          )
          .toArray()
      : Promise.resolve([]),
  ]);

  const charByKey = new Map(charRows.map((row) => [`${row.countryId}:${row._id}`, row.party]));
  const nppByKey = new Map(nppRows.map((row) => [`${row.countryId}:${row._id}`, row.party]));
  const partyByCountry = new Map<CountryId, { leaderKey: string; party: string }>();

  for (const target of charTargets) {
    const party = charByKey.get(`${target.countryId}:${target.id}`);
    if (party == null || party === "independent") {
      result.set(target.countryId, { leaderKey: target.leaderKey, modifier: null });
    } else {
      partyByCountry.set(target.countryId, {
        leaderKey: target.leaderKey,
        party: String(party),
      });
    }
  }
  for (const target of nppTargets) {
    const party = nppByKey.get(`${target.countryId}:${target.id}`);
    if (party == null || party === "independent") {
      result.set(target.countryId, { leaderKey: target.leaderKey, modifier: null });
    } else {
      partyByCountry.set(target.countryId, {
        leaderKey: target.leaderKey,
        party: String(party),
      });
    }
  }

  if (partyByCountry.size === 0) return result;

  const electionTypes = [
    ...new Set(
      [...partyByCountry.keys()].flatMap((countryId) => manifestoElectionTypes(countryId))
    ),
  ];
  const elections = await electionsCollection(db)
    .find(
      {
        countryId: { $in: [...partyByCountry.keys()] },
        electionType: { $in: electionTypes },
        status: { $in: ["completed", "resolved"] },
        endTurn: { $lte: turn },
      },
      {
        projection: { _id: 1, countryId: 1, electionType: 1, endTurn: 1, endTime: 1 },
        sort: { endTurn: -1, _id: -1 },
      }
    )
    .toArray();

  const latestElectionByCountry = new Map<
    CountryId,
    {
      campaignId: ObjectId;
      electedTurn: number;
      party: string;
      leaderKey: string;
    }
  >();
  for (const election of elections) {
    const countryId = election.countryId as CountryId | undefined;
    if (!countryId || latestElectionByCountry.has(countryId)) continue;
    if (!manifestoElectionTypes(countryId).includes(election.electionType)) continue;
    if (election.endTurn == null) continue;
    const target = partyByCountry.get(countryId);
    if (!target) continue;
    const campaignId = manifestoCampaignId(countryId, election);
    if (!campaignId) continue;
    latestElectionByCountry.set(countryId, {
      campaignId,
      electedTurn: election.endTurn,
      party: target.party,
      leaderKey: target.leaderKey,
    });
  }

  for (const [countryId, target] of partyByCountry) {
    if (!latestElectionByCountry.has(countryId)) {
      result.set(countryId, { leaderKey: target.leaderKey, modifier: null });
    }
  }

  if (latestElectionByCountry.size === 0) return result;

  const manifestoDocs = await getManifestosCollection(db)
    .find({
      $or: [...latestElectionByCountry.entries()].map(([countryId, info]) => ({
        countryId,
        electionId: info.campaignId,
        party: info.party,
      })),
    })
    .toArray();

  const manifestoByKey = new Map(
    manifestoDocs.map((doc) => [`${doc.countryId}:${doc.electionId}:${doc.party}`, doc])
  );
  const pledgeEntriesByCountry = new Map<
    CountryId,
    {
      electedTurn: number;
      party: string;
      leaderKey: string;
      entries: Array<
        { catalogEntryId: string } & NonNullable<ReturnType<typeof getPledgeCatalogEntry>>
      >;
    }
  >();

  for (const [countryId, info] of latestElectionByCountry) {
    const manifesto = manifestoByKey.get(`${countryId}:${info.campaignId}:${info.party}`);
    if (!manifesto?.lockedAt) {
      result.set(countryId, { leaderKey: info.leaderKey, modifier: null });
      continue;
    }
    const pledgeEntries = (manifesto.pledges ?? []).flatMap(({ catalogEntryId }) => {
      const entry = getPledgeCatalogEntry(catalogEntryId);
      return entry?.countryId === countryId ? [{ catalogEntryId, ...entry }] : [];
    });
    if (pledgeEntries.length === 0) {
      result.set(countryId, { leaderKey: info.leaderKey, modifier: null });
      continue;
    }
    pledgeEntriesByCountry.set(countryId, {
      electedTurn: info.electedTurn,
      party: info.party,
      leaderKey: info.leaderKey,
      entries: pledgeEntries,
    });
  }

  if (pledgeEntriesByCountry.size === 0) return result;

  const enactedByCountry = await getEnactedLevelsByCountry(db, [...pledgeEntriesByCountry.keys()]);
  for (const [countryId, info] of pledgeEntriesByCountry) {
    const levels = enactedByCountry.get(countryId) ?? new Map<string, number>();
    const lookup: EnactedPolicyLookup = Object.fromEntries(
      [...levels].map(([legislationTypeId, policyOptionIndex]) => [
        legislationTypeId,
        { policyOptionIndex },
      ])
    );
    const record: ManifestoDeliveryRecord = {
      party: info.party,
      electedTurn: info.electedTurn,
      delivery: evaluateDelivery(info.entries, lookup),
    };
    result.set(countryId, {
      leaderKey: info.leaderKey,
      modifier: computeManifestoDeliveryModifier(record, turn),
    });
  }

  return result;
}
