import { ObjectId, type Db } from "mongodb";
import type { ActiveModifier } from "@/lib/approval/activeModifier";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { getManifesto } from "@/lib/db/collections/manifestos";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { getEnactedLevels } from "@/lib/politicalLegislation/enactedLevels";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { getPledgeCatalogEntry } from "@/lib/countries/uk/manifesto/pledgeCatalog";
import {
  evaluateDelivery,
  type EnactedPolicyLookup,
} from "@/lib/countries/uk/manifesto/manifestoPopularity";
import { manifestoCampaignId } from "./campaignId";
import { usesPublicCampaignManifestos, manifestoElectionTypes } from "./campaigns";

const DELIVERY_RAMP_TURNS = 96;
const MAX_DELIVERY_APPROVAL = 2.5;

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
  const election = await electionsCollection(db).findOne(
    {
      countryId,
      electionType: { $in: [...manifestoElectionTypes(countryId)] },
      status: { $in: ["completed", "resolved"] },
      endTurn: { $lte: turn },
    },
    {
      projection: { _id: 1, electionType: 1, endTurn: 1, endTime: 1 },
      sort: { endTurn: -1, _id: -1 },
    }
  );
  if (!election || election.endTurn == null) return null;
  const campaignId = manifestoCampaignId(countryId, election);
  if (!campaignId) return null;
  const manifesto = await getManifesto(db, countryId, campaignId, String(party));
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
  const delivery = evaluateDelivery(entries, lookup);
  const ramp = Math.max(0, Math.min(1, (turn - election.endTurn) / DELIVERY_RAMP_TURNS));
  const effect = Math.round((delivery.meter * 2 - 1) * MAX_DELIVERY_APPROVAL * ramp * 10) / 10;
  if (!effect) return null;
  return {
    id: "manifesto_delivery",
    label: "Election pledge delivery",
    detail: `${delivery.kept} of ${delivery.total} manifesto pledges are in force.`,
    effect,
    marginEffect: 0,
    sinceTurn: election.endTurn,
  };
}
