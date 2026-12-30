import { unformGovernmentAndVacatePM } from "@/lib/turn/parliamentaryGovernment";
/**
 * Prepare a transferring region's political actors for their new country.
 *
 * TWO MODES, chosen by `relocateToRegionId`, and they are near-opposites.
 *
 * EVACUATE (`relocateToRegionId` is a region id — the source country SURVIVES).
 * The region joins the target as a clean slate and the target re-seeds its own
 * parties, NPPs and seats. NPP politicians relocate to the named region, staying
 * in the source country and dropping any office; player residents become
 * Independent and vacate every source-country office, because a foreign citizen
 * cannot hold one; the region's party orgs, officeholders and seats are deleted.
 * This is Northern Ireland leaving the United Kingdom.
 *
 * CARRY (`relocateToRegionId` is null — the source country is DISSOLVING).
 * There is no rest-of-country to retreat into and no source institutions worth
 * protecting, so the region takes its politics with it. NPPs cross with the
 * region; players keep their party, their seat and their cabinet post;
 * officeholders are remapped onto the absorbing country's equivalent offices and
 * their seat counts rescaled onto the chamber they are joining; the party
 * organisations are re-scoped rather than deleted, which is what carries each
 * party's treasury and registration ledger across. This is East Germany merging
 * into Germany.
 *
 * NO PARTY DOCUMENT MOVES HERE in either mode. On the carry path
 * `mergePartiesIntoCountry` has already moved and renumbered them, which is why
 * the `party` values these rows carry are correct by the time this runs.
 *
 * Runs BEFORE `rescopeRegionToCountry`: on the evacuate path NPPs are relocated
 * out first so they stay in the source country, leaving only player residents
 * for the rescope.
 */
import type { Db, Document, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { ParliamentaryGovernment } from "@/lib/db/types/parliamentaryGovernment";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { NPP } from "@/lib/db/types/npp";
import { officeRemapFor, remapOffice } from "@/lib/country/dissolvingOfficeRemap";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { seatsCollection } from "@/lib/db/repositories/seats";

/**
 * Region-scoped party collections.
 *
 * DELETED when the source country survives (the target re-seeds its own),
 * RE-SCOPED when the source is dissolving. See the `dissolving` branches below:
 * a surviving source keeps its national parties and the departing region is
 * cleared for the target to rebuild, while a dissolving one has no parties left
 * to protect and every organisation it built travels with it.
 */
export const REGION_PARTY_COLLECTIONS = [
  "statePartyOrg",
  "partyBudget",
  "partyPoliticalStrengthLedger",
  "orgRegLedger",
  "billWhips",
  "statePartyElections",
] as const;

export interface EvacuateRegionPoliticsArgs {
  regionId: string;
  fromCountryId: CountryId;
  toCountryId: CountryId;
  /**
   * Where evacuated NPPs (and their corporations) relocate, e.g. "LON".
   *
   * NULL when the source country is being DISSOLVED, not merely losing a
   * region. There is then no "rest of the country" to retreat into, so NPPs and
   * their corporations travel WITH the region into the target instead of being
   * relocated out of it. Passing a region id here when the source is dissolving
   * strands them in a country that is about to stop being simulated.
   */
  relocateToRegionId: string | null;
}

export interface EvacuateRegionPoliticsResult {
  nppsRelocated: number;
  corpsFollowedCeo: number;
  playersToIndependent: number;
  partyDocsDeleted: number;
  officialsDissolved: number;
  seatsDissolved: number;
  electionsDissolved: number;
  corpsToTarget: number;
  /** Officials carried into the absorbing country. Dissolving source only. */
  officialsRemapped: number;
  /** Officials whose office has no counterpart and ended with the country. */
  officialsRetired: number;
}

export async function evacuateRegionPolitics(
  db: Db,
  args: EvacuateRegionPoliticsArgs
): Promise<EvacuateRegionPoliticsResult> {
  const { regionId, fromCountryId, toCountryId, relocateToRegionId } = args;
  const now = new Date();

  // 1. Relocate NPP politicians OUT of the region (stay in the source country,
  //    drop any office). Capture ids first so their corporations can follow.
  const npps = await nppsCollection(db).find({ homeState: regionId }).project({ _id: 1 }).toArray();
  const nppIds = npps.map((n) => n._id);
  // A dissolving source has nowhere to retreat to: the NPPs stay in the region
  // and cross with it, becoming the target's.
  //
  // THE OFFICE IS DROPPED ONLY WHEN THE SOURCE SURVIVES. On that path the body
  // they sat in does not survive the transfer, so holding an office in it is
  // meaningless. On the dissolving path the body DOES survive -- remapped onto
  // the absorbing country's equivalent chamber below -- and most officeholders
  // here are NPPs rather than players, so nulling this would strip the office
  // from the majority of the seats the merge just carried, leaving their
  // `electedOfficials` row intact and the politician holding nothing.
  const dissolving = relocateToRegionId === null;
  if (nppIds.length) {
    await nppsCollection(db).updateMany(
      { _id: { $in: nppIds } },
      {
        $set: {
          homeState: dissolving ? regionId : relocateToRegionId,
          ...(dissolving ? { countryId: toCountryId } : { currentOffice: null }),
          updatedAt: now,
        },
      }
    );
  }

  if (nppIds.length && !dissolving) {
    const held = { countryId: fromCountryId, nppId: { $in: nppIds } };
    await electedOfficialsCollection<Document>(db).deleteMany(held);
    await cabinetMembersCollection<Document>(db).deleteMany(held);
    const departingGovernment = await governmentFormationsCollection<ParliamentaryGovernment>(
      db
    ).findOne({ _id: fromCountryId, pmNppId: { $in: nppIds } });
    if (departingGovernment)
      await unformGovernmentAndVacatePM(db, fromCountryId, now, { reason: "lost-seat" });
  }

  // 1b. A corporation an evacuated NPP CEOs follows them — for free — to the
  //     same destination. Where that is depends on whether the source survives:
  //     to another of its regions if so, into the target with the region if not.
  let corpsFollowedCeo = 0;
  if (nppIds.length) {
    const res = await corporationsCollection(db).updateMany(
      { ceoType: "npp", ceoId: { $in: nppIds } },
      {
        $set: {
          headquartersState: dissolving ? regionId : relocateToRegionId,
          countryId: dissolving ? toCountryId : fromCountryId,
          updatedAt: now,
        },
      }
    );
    corpsFollowedCeo = res?.modifiedCount ?? 0;
  }

  // 2. Player residents.
  //
  // A SURVIVING source strips them: a foreign citizen cannot hold national office
  // (cabinet, national seats, head-of-government), so they go Independent and
  // vacate everything. The resident rescope flips their countryId afterward.
  //
  // A DISSOLVING source keeps them whole. Their country is being absorbed, not
  // left behind, and stripping the winning side's players of the institutions
  // they just won is the opposite of what a merge should do. Their `party` value
  // is already correct because `mergePartiesIntoCountry` renumbered it before
  // this region moved.
  const playerDocs = await charactersCollection<Document>(db)
    .find({ homeState: regionId, userId: { $ne: null } })
    .project({ _id: 1 })
    .toArray();
  const playerIds = playerDocs.map((p) => p._id);
  let playersToIndependent = 0;
  if (playerIds.length > 0 && !dissolving) {
    const upd = await charactersCollection(db).updateMany(
      { _id: { $in: playerIds } },
      {
        $set: { party: "independent", updatedAt: now },
        $unset: { currentOffice: "", cabinetPosition: "" },
      }
    );
    playersToIndependent = upd?.modifiedCount ?? 0;
    const heldInSource = { countryId: fromCountryId, characterId: { $in: playerIds } };
    for (const col of ["cabinetMembers", "electedOfficials"] as const) {
      await db.collection(col).deleteMany(heldInSource);
    }
    const departingGovernment = await governmentFormationsCollection<ParliamentaryGovernment>(
      db
    ).findOne({ _id: fromCountryId, pmCharacterId: { $in: playerIds } });
    if (departingGovernment)
      await unformGovernmentAndVacatePM(db, fromCountryId, now, { reason: "lost-seat" });
  }
  // A dissolving source's CABINET is handled at country level, not here — see
  // `retireNationalRemnants`. Its seats are keyed by position id rather than by
  // region, and the two countries do not share that vocabulary: East Germany's
  // `minister_of_defence` has no counterpart in Germany's `defense_minister`, so
  // re-scoping the rows would seat ministers in portfolios the surviving country
  // does not define, alongside the ones it already has.

  // 3. The region's party organisations.
  //
  // Deleted when the source survives (the target re-seeds its own), RE-SCOPED when
  // it dissolves — this is what carries each party's treasury, its registration
  // ledger and its organisational strength across the border rather than
  // destroying them along with the state.
  if (!dissolving) {
    // The surviving parent party retains the cash of its dissolved organisation.
    const orgs = await statePartyOrgCollection(db)
      .find({ countryId: fromCountryId, stateId: regionId })
      .toArray();
    const cash = new Map<number, number>();
    for (const org of orgs) {
      if (org.treasury)
        cash.set(Number(org.partyId), (cash.get(Number(org.partyId)) ?? 0) + org.treasury);
    }
    if (cash.size) {
      const parties = await politicalPartiesCollection(db)
        .find({ countryId: fromCountryId, sequentialId: { $in: [...cash.keys()] } })
        .toArray();
      if (parties.length !== cash.size)
        throw new Error("Regional party cash has no surviving owner");
      await politicalPartiesCollection(db).bulkWrite(
        parties.map((party) => ({
          updateOne: {
            filter: { _id: party._id },
            update: { $inc: { treasury: cash.get(party.sequentialId)! } },
          },
        }))
      );
    }
  }
  let partyDocsDeleted = 0;
  for (const coll of REGION_PARTY_COLLECTIONS) {
    if (dissolving) {
      await db
        .collection(coll)
        .updateMany({ stateId: regionId }, { $set: { countryId: toCountryId, updatedAt: now } });
      continue;
    }
    const res = await db.collection(coll).deleteMany({ stateId: regionId });
    partyDocsDeleted += res?.deletedCount ?? 0;
  }

  // 4. Officeholders and seats.
  //
  // Dissolved and re-seeded when the source survives; REMAPPED when it does not.
  // An office with no counterpart in the absorbing country retires — see
  // `dissolvingOfficeRemap` for why that mapping is per-pair rather than generic.
  let officialsDissolved = 0;
  let seatsDissolved = 0;
  let officialsRemapped = 0;
  let officialsRetired = 0;

  if (dissolving) {
    ({ officialsRemapped, officialsRetired } = await carryOfficials(db, {
      regionId,
      fromCountryId,
      toCountryId,
      now,
    }));
  } else {
    const officials = await electedOfficialsCollection<Document>(db).deleteMany({
      countryId: fromCountryId,
      state: regionId,
    });
    officialsDissolved = officials?.deletedCount ?? 0;
    const seats = await seatsCollection<Document>(db).deleteMany({
      countryId: fromCountryId,
      state: regionId,
    });
    seatsDissolved = seats?.deletedCount ?? 0;
  }

  // 4b. Dissolve the region's source-country races + their candidates so they
  //     don't resolve into phantom source-country officeholders after it leaves;
  //     the target's election engine re-spawns the region's own races next turn.
  const regionElections = await electionsCollection<{ _id: ObjectId }>(db)
    .find({
      countryId: fromCountryId,
      state: regionId,
      status: { $in: ["active", "upcoming", "completed"] },
    })
    .project({ _id: 1 })
    .toArray();
  const electionIds = regionElections.map((e) => e._id);
  let electionsDissolved = 0;
  if (electionIds.length > 0) {
    await electionCandidatesCollection<Document>(db).deleteMany({
      electionId: { $in: electionIds },
    });
    const res = await electionsCollection<Document>(db).deleteMany({ _id: { $in: electionIds } });
    electionsDissolved = res?.deletedCount ?? 0;
  }

  // 5. Any corporations still HQ'd in the region (player- or vacant-CEO'd) follow
  //    it into the target country, as their region becomes the target's.
  const corpsToTarget = await corporationsCollection(db).updateMany(
    { headquartersState: regionId },
    { $set: { countryId: toCountryId, updatedAt: now } }
  );

  return {
    nppsRelocated: nppIds.length,
    corpsFollowedCeo,
    playersToIndependent,
    partyDocsDeleted,
    officialsDissolved,
    seatsDissolved,
    electionsDissolved,
    corpsToTarget: corpsToTarget?.modifiedCount ?? 0,
    officialsRemapped,
    officialsRetired,
  };
}

/** One official as the carry-across reads it. */
interface CarriedOfficial {
  _id: ObjectId;
  officeType: string;
  party?: string;
  seatsHeld?: number;
  characterId?: ObjectId | null;
  nppId?: ObjectId | null;
}

/**
 * Carry a dissolving country's officeholders into the country absorbing it.
 *
 * TWO THINGS HAPPEN HERE and they are separable only in principle: the office
 * changes name, and the chamber changes SIZE. East Germany's Volkskammer seats
 * 500 against the eastern Laender's 48 Bundestag seats, so an official carrying
 * `seatsHeld` unchanged would arrive holding more of the chamber than the chamber
 * has. Shares travel; counts do not.
 *
 * Extracted from `evacuateRegionPolitics` because that function is already a
 * five-step sequence and this is the only step with arithmetic in it.
 */
async function carryOfficials(
  db: Db,
  params: { regionId: string; fromCountryId: CountryId; toCountryId: CountryId; now: Date }
): Promise<{ officialsRemapped: number; officialsRetired: number }> {
  const { regionId, fromCountryId, toCountryId, now } = params;
  let officialsRemapped = 0;
  let officialsRetired = 0;

  // NO TABLE, NO CARRY. An unregistered country pair has no statement about how
  // one constitution's offices become another's, and guessing would seat people
  // in bodies nobody mapped. Those officials are dissolved exactly as they were
  // before this path existed — the same outcome, made deliberate rather than
  // emergent from `remapOffice` returning null for every office in turn.
  if (!officeRemapFor(fromCountryId, toCountryId)) {
    const dropped = await electedOfficialsCollection<Document>(db).deleteMany({
      countryId: fromCountryId,
      state: regionId,
    });
    return { officialsRemapped: 0, officialsRetired: dropped?.deletedCount ?? 0 };
  }

  const officials = await electedOfficialsCollection<Document>(db)
    .find<CarriedOfficial>({ countryId: fromCountryId, state: regionId })
    .toArray();

  // THE OFFICE ONLY, NOT THE SEAT COUNT. The chamber they are joining is sized
  // from the region's `houseDistricts` / `stateSenateSeats`, and this runs BEFORE
  // `convertRegionDoc` has written those for the new country -- the region still
  // carries its old country's numbers. `transferRegion` rescales the delegation
  // immediately afterwards, once the size is real.
  const deleteIds: ObjectId[] = [];
  const officialOps: Array<{
    updateOne: {
      filter: { _id: ObjectId };
      update: { $set: { countryId: CountryId; officeType: string; updatedAt: Date } };
    };
  }> = [];
  const charOps: Array<{
    updateOne: {
      filter: { _id: ObjectId };
      update: { $set: { "currentOffice.type": string; updatedAt: Date } };
    };
  }> = [];
  const nppOps: Array<{
    updateOne: {
      filter: { _id: ObjectId };
      update: { $set: { "currentOffice.type": string; updatedAt: Date } };
    };
  }> = [];
  for (const official of officials) {
    const targetOffice = remapOffice(fromCountryId, toCountryId, official.officeType);
    if (targetOffice === null) {
      deleteIds.push(official._id);
      officialsRetired++;
      continue;
    }

    officialOps.push({
      updateOne: {
        filter: { _id: official._id },
        update: { $set: { countryId: toCountryId, officeType: targetOffice, updatedAt: now } },
      },
    });

    // `currentOffice` is a STORED denormalisation on the politician, not a
    // derived one, and `actionRefresh` looks the office key up in the country's
    // config to award its bonus. Someone left holding `volkskammerDeputy` in
    // Germany matches nothing there: they would show a defunct title and
    // silently lose the bonus their seat is meant to carry. Most of these seats
    // are NPP-held rather than player-held, so both cases matter.
    if (official.characterId) {
      charOps.push({
        updateOne: {
          filter: { _id: official.characterId },
          update: { $set: { "currentOffice.type": targetOffice, updatedAt: now } },
        },
      });
    } else if (official.nppId) {
      nppOps.push({
        updateOne: {
          filter: { _id: official.nppId },
          update: { $set: { "currentOffice.type": targetOffice, updatedAt: now } },
        },
      });
    }
    officialsRemapped++;
  }
  if (deleteIds.length > 0) {
    await electedOfficialsCollection<Document>(db).deleteMany({ _id: { $in: deleteIds } });
  }
  if (officialOps.length > 0) {
    await electedOfficialsCollection<Document>(db).bulkWrite(officialOps);
  }
  if (charOps.length > 0) {
    await charactersCollection(db).bulkWrite(charOps);
  }
  if (nppOps.length > 0) {
    await nppsCollection<Document>(db).bulkWrite(nppOps);
  }

  return { officialsRemapped, officialsRetired };
}
