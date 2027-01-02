import { BG_DEPUTIES_2027 } from "@/lib/countries/bg/data/historicalSeats2027";
import { buildOpeningOrgByPartyName } from "./openingOrgFromSeats";
import { ObjectId, type Db } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { resolveSeedPartyTier } from "@/lib/seeds/defaultPartyTiers";
import {
  selectPartyRosterForPreset,
  prunePresetMismatchedDefaultParties,
} from "@/lib/seeds/ensureDefaultParties";
import { bgRegions2027 } from "@/lib/countries/bg/data/bgRegions2027";
import { bgParties } from "@/lib/countries/bg/data/bgParties";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";

/** Political, demographic and regional metric substrate. Demographics use the
 * modern BG Layer-1 model; metrics are authored 2027 gameplay estimates
 * (see bgStateMetrics2027). The fiscal budget is seeded separately. */
export async function seedBG2027(
  db: Db,
  reset: boolean,
  log: (message: string) => void,
  preset: string
): Promise<void> {
  if (preset !== "2027-default") return;
  if (reset) {
    await statesCollection<Document>(db).deleteMany({ countryId: "BG" });
    await statePartyOrgCollection<Document>(db).deleteMany({ countryId: "BG" });
    await stateDemographicsCollection<Document>(db).deleteMany({ countryId: "BG" });
    await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId: "BG" });
    await macroMetricsCollection<Document>(db).deleteMany({ countryId: "BG" });
    await stateBaselinesCollection<Document>(db).deleteMany({
      _id: {
        $in: ["BG_SOF", "BG_NOR", "BG_COA", "BG_THR", "BG_SW", ...bgRegions2027.map((r) => r._id)],
      } as never,
    });
  }
  const ops = bgRegions2027.map(({ _id, ...data }) => ({
    updateOne: { filter: { _id }, update: { $set: data }, upsert: true },
  }));
  await statesCollection(db).bulkWrite(ops, { ordered: false });
  await prunePresetMismatchedDefaultParties(db, bgParties, preset);
  const seeds = selectPartyRosterForPreset(bgParties, preset);
  const now = new Date();
  for (const seed of seeds) {
    const { seedOrder: _order, validForPresets: _presets, ...data } = seed;
    void _order;
    void _presets;
    const collection = politicalPartiesCollection(db);
    const existing = await collection.findOne({ name: seed.name, countryId: "BG" });
    if (existing)
      await collection.updateOne({ _id: existing._id }, { $set: { ...data, updatedAt: now } });
    else
      await collection.insertOne({
        _id: new ObjectId(),
        sequentialId: await getNextSequentialId(db, "party", "BG"),
        ...data,
        tier: resolveSeedPartyTier(seed, preset),
        transactionApprovalMode: "double",
        createdAt: now,
        updatedAt: now,
      } as PoliticalParty);
  }
  const parties = await politicalPartiesCollection(db)
    .find({ countryId: "BG", isDefault: true })
    .toArray();
  const openingOrg = buildOpeningOrgByPartyName(BG_DEPUTIES_2027);
  for (const region of bgRegions2027)
    for (const party of parties) {
      const partyId = String(party.sequentialId);
      const _id = `${region._id}_${partyId}`;
      const data: Omit<StatePartyOrg, "_id" | "createdAt" | "updatedAt"> = {
        countryId: "BG",
        stateId: region._id,
        partyId,
        organization: openingOrg.get(party.name) ?? 10,
        registration: openingOrg.get(party.name) ?? 10,
        chairId: null,
        viceChairId: null,
        treasurerId: null,
        treasury: 0,
        stateTaxRate: 0,
        politicalStrength: 0,
        hasPresence: true,
        consecutiveLosses: 0,
      };
      await statePartyOrgCollection(db).updateOne(
        { _id },
        { $set: { ...data, updatedAt: now }, $setOnInsert: { createdAt: now } },
        { upsert: true }
      );
    }
  const formation: Omit<GovernmentFormation, "createdAt" | "updatedAt"> = {
    _id: "BG",
    countryId: "BG",
    cycle: 1,
    status: "pending",
    formationType: null,
    lostMajority: false,
    pmCharacterId: null,
    pmNppId: null,
    pmName: null,
    governingPartyId: null,
    coalitionId: null,
    coalitionPartyIds: null,
    totalSeatsSupporting: 0,
    majorityThreshold: 121,
    seatsByParty: {},
    totalSeats: 240,
    activeVoteId: null,
    formedAt: null,
    formedTurn: null,
    collapsedAt: null,
  };
  await governmentFormationsCollection(db).updateOne(
    { _id: "BG" },
    { $set: { ...formation, updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true }
  );
  const {
    seedModernTransitionDemographics,
    seedModernTransitionStateMetrics,
    seedModernTransitionBaselines,
  } = await import("./seedModernTransitionCountries");
  await seedModernTransitionDemographics(db, reset, log, preset, "BG");
  await seedModernTransitionStateMetrics(db, reset, log, preset, "BG");
  await seedModernTransitionBaselines(db, reset, log, preset, "BG");
  log(
    `Seeded BG 2027 political substrate: ${bgRegions2027.length} regions, ${seeds.length} parties, ${parties.length * bgRegions2027.length} orgs`
  );
}
