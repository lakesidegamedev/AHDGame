import { ObjectId, type Db } from "mongodb";
import type { ActiveModifier } from "@/lib/approval/activeModifier";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { loadManifestoDelivery } from "./deliveryRecord";
import { usesPublicCampaignManifestos } from "./campaigns";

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
  const record = await loadManifestoDelivery(db, countryId, String(party), turn);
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
