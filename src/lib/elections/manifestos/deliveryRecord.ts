import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { ManifestoDeliveryResult } from "@/lib/db/types/manifesto";
import { getManifesto } from "@/lib/db/collections/manifestos";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { getEnactedLevels } from "@/lib/politicalLegislation/enactedLevels";
import { getPledgeCatalogEntry } from "@/lib/countries/uk/manifesto/pledgeCatalog";
import {
  evaluateDelivery,
  type EnactedPolicyLookup,
} from "@/lib/countries/uk/manifesto/manifestoPopularity";
import { manifestoCampaignId } from "./campaignId";
import { manifestoElectionTypes, usesPublicCampaignManifestos } from "./campaigns";

export interface ManifestoDeliveryRecord {
  party: string;
  /** Turn the election these pledges were made for ended. */
  electedTurn: number;
  delivery: ManifestoDeliveryResult;
}

/**
 * How many of a party's pledges from the latest finished election are law today.
 * `throughTurn` bounds which election counts, so a campaign being settled is never
 * judged on the manifesto it is running on.
 */
export async function loadManifestoDelivery(
  db: Db,
  countryId: CountryId,
  party: string,
  throughTurn: number
): Promise<ManifestoDeliveryRecord | null> {
  if (!usesPublicCampaignManifestos(countryId)) return null;
  const election = await electionsCollection(db).findOne(
    {
      countryId,
      electionType: { $in: [...manifestoElectionTypes(countryId)] },
      status: { $in: ["completed", "resolved"] },
      endTurn: { $lte: throughTurn },
    },
    {
      projection: { _id: 1, electionType: 1, endTurn: 1, endTime: 1 },
      sort: { endTurn: -1, _id: -1 },
    }
  );
  if (!election || election.endTurn == null) return null;
  const campaignId = manifestoCampaignId(countryId, election);
  if (!campaignId) return null;
  const manifesto = await getManifesto(db, countryId, campaignId, party);
  if (!manifesto?.lockedAt) return null;
  const entries = (manifesto.pledges ?? []).flatMap(({ catalogEntryId }) => {
    const entry = getPledgeCatalogEntry(catalogEntryId);
    return entry?.countryId === countryId ? [{ catalogEntryId, ...entry }] : [];
  });
  if (!entries.length) return null;
  const levels = await getEnactedLevels(db, countryId);
  const lookup: EnactedPolicyLookup = Object.fromEntries(
    [...levels].map(([legislationTypeId, policyOptionIndex]) => [
      legislationTypeId,
      { policyOptionIndex },
    ])
  );
  return { party, electedTurn: election.endTurn, delivery: evaluateDelivery(entries, lookup) };
}

async function governingParty(db: Db, countryId: CountryId): Promise<string | null> {
  const approval = await governmentApprovalsCollection(db).findOne(
    { countryId },
    { projection: { headOfGovernmentKey: 1 } }
  );
  const key = approval?.headOfGovernmentKey;
  if (!key) return null;
  const isNpp = key.startsWith("npp:");
  const id = isNpp ? key.slice(4) : key;
  if (!ObjectId.isValid(id)) return null;
  const people = isNpp ? nppsCollection(db) : charactersCollection(db);
  const leader = await people.findOne(
    { _id: new ObjectId(id), countryId },
    { projection: { party: 1 } }
  );
  return leader?.party == null || leader.party === "independent" ? null : String(leader.party);
}

/** The record of the party in office. Opposition parties cannot be blamed for undelivered pledges. */
export async function loadGoverningManifestoRecord(
  db: Db,
  countryId: CountryId,
  throughTurn: number
): Promise<ManifestoDeliveryRecord | null> {
  if (!usesPublicCampaignManifestos(countryId)) return null;
  const party = await governingParty(db, countryId);
  return party ? loadManifestoDelivery(db, countryId, party, throughTurn) : null;
}

const cached = new WeakMap<
  Db,
  Map<string, { turn: number; record: Promise<ManifestoDeliveryRecord | null> }>
>();

/**
 * One read per country, cutoff and turn. A national election settles hundreds of
 * races from the same record.
 */
export function governingManifestoRecordForTurn(
  db: Db,
  countryId: CountryId,
  throughTurn: number,
  turn: number
): Promise<ManifestoDeliveryRecord | null> {
  let byCountry = cached.get(db);
  if (!byCountry) cached.set(db, (byCountry = new Map()));
  const key = `${countryId}:${throughTurn}`;
  const hit = byCountry.get(key);
  if (hit?.turn === turn) return hit.record;
  const record = loadGoverningManifestoRecord(db, countryId, throughTurn);
  byCountry.set(key, { turn, record });
  record.catch(() => byCountry.delete(key));
  return record;
}
