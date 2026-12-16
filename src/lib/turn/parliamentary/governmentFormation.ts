/**
 * Parliamentary government formation. updateParliamentaryGovernmentSeats
 * refreshes lower-chamber seats and checks whether a government lost its majority.
 */
import { withSessionDb } from "@/lib/db/sessionDb";
import type { Db, Document } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import {
  getGovernmentFormationsCollection,
  getPMAppointmentVotesCollection,
  getNoConfidenceVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import {
  type CountryId,
  COUNTRY_CONFIGS,
  getCountryConfig,
  getExecutiveOfficeKey,
  getHeadOfGovernmentOfficeKey,
  isParliamentarySystem,
} from "@/lib/constants/countries";
import {
  getFormationChamberSeats,
  lowerChamberMajorityThreshold,
} from "@/lib/legislature/lowerChamberSeats";
import { PM_VACANCY_DEADLINE_TURNS } from "@/lib/constants/turnTime";
import { clearCabinetOnTransition } from "@/lib/cabinetTransition";
import { canCollapseGovernment } from "@/lib/turn/onePartyConstraints";
import { getCountryState, updateCountryState } from "@/lib/countryState";
import { hasRequiredPrimeMinisterSeat } from "@/lib/countries/uk/pmSeatEligibility";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { ukCabinetCooldownsCollection } from "@/lib/db/repositories/ukCabinetCooldowns";
import { loadGovernmentSupportSeats, tallySeatsByParty } from "./seats";
import { getLargestParty, hasLostGoverningMajority } from "./rules/seats";
import { unformGovernmentAndVacatePM } from "./primeMinisterVacancy";

/*
 * Ensure a `governmentFormations` document exists for a parliamentary country.
 *
 * When the admin seed step was skipped or the document was wiped, no `pending`
 * status exists, so the executive hub cannot gate and no chair can nominate a
 * head of government. This self-heals by creating a fresh `pending` document
 * from country config plus a live seat tally. No-op if a document already
 * exists; never clobbers a formed or pending government.
 *
 * Returns the created document, or null when one already existed.
 */
export async function ensureParliamentaryGovernmentFormation(
  db: Db,
  countryId: CountryId,
  preset?: string
): Promise<GovernmentFormation | null> {
  const govCol = getGovernmentFormationsCollection(db);
  const existing = await govCol.findOne({ _id: countryId });
  if (existing) return null;

  const seatsByParty = await tallySeatsByParty(db, countryId, preset);
  const totalSeats = await getFormationChamberSeats(db, countryId, seatsByParty, preset);
  const now = new Date();

  const doc: GovernmentFormation = {
    _id: countryId,
    countryId,
    cycle: 1,
    status: "pending",
    formationType: null,
    lostMajority: false,
    pmCharacterId: null,
    pmName: null,
    governingPartyId: getLargestParty(seatsByParty),
    coalitionId: null,
    coalitionPartyIds: null,
    totalSeatsSupporting: 0,
    majorityThreshold: lowerChamberMajorityThreshold(totalSeats),
    seatsByParty,
    totalSeats,
    activeVoteId: null,
    formedAt: null,
    formedTurn: null,
    collapsedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  // Upsert (rather than insert) so a concurrent seed loses the race cleanly
  // instead of throwing on a duplicate _id.
  await govCol.updateOne({ _id: countryId }, { $set: doc }, { upsert: true });
  return doc;
}

/**
 * Recalculate current lower chamber seat distribution and persist it to the
 * governmentFormations document for the given country.
 *
 * For coalition governments the supporting-seat total is derived from the
 * live coalition membership. Sets lostMajority when a formed majority/coalition
 * drops below the country's coalition threshold.
 */
export async function updateParliamentaryGovernmentSeats(
  db: Db,
  countryId: CountryId,
  preset?: string
): Promise<void> {
  return withSessionDb(db, (tx) =>
    updateParliamentaryGovernmentSeatsInTransaction(tx, countryId, preset)
  );
}

async function updateParliamentaryGovernmentSeatsInTransaction(
  db: Db,
  countryId: CountryId,
  preset?: string
): Promise<void> {
  const govCol = getGovernmentFormationsCollection(db);

  const existing = await govCol.findOne({ _id: countryId });
  if (!existing) {
    // No document yet — self-heal by seeding a fresh pending formation from
    // config so the appointment flow becomes available. The seeded doc already
    // carries the live seat snapshot, so there is no same-turn delta to apply.
    await ensureParliamentaryGovernmentFormation(db, countryId, preset);
    return;
  }

  const seatsByParty = await tallySeatsByParty(db, countryId, preset);
  const totalSeats = await getFormationChamberSeats(db, countryId, seatsByParty, preset);
  const majorityThreshold = lowerChamberMajorityThreshold(totalSeats);
  const now = new Date();

  if (
    existing.status === "formed" &&
    (existing.pmCharacterId || existing.pmNppId) &&
    !(await hasRequiredPrimeMinisterSeat(db, countryId, existing.pmCharacterId, existing.pmNppId))
  ) {
    await unformGovernmentAndVacatePM(db, countryId, now, { reason: "lost-seat" });
    await Promise.all([
      govCol.updateOne(
        { _id: countryId },
        {
          $set: {
            seatsByParty,
            governingPartyId: getLargestParty(seatsByParty),
            totalSeatsSupporting: 0,
            majorityThreshold,
            totalSeats,
            updatedAt: now,
          },
        }
      ),
      getPMAppointmentVotesCollection(db).updateMany(
        { countryId, status: "active" },
        { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
      ),
      getNoConfidenceVotesCollection(db).updateMany(
        { countryId, status: "active" },
        { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
      ),
    ]);
    return;
  }

  // Safety net: if government is "formed" but PM is vacant, collapse to "pending"
  if (existing.status === "formed" && existing.pmCharacterId) {
    const pmStillExists = await (
      await getCharactersCollection(db)
    ).findOne({ _id: existing.pmCharacterId }, { projection: { _id: 1 } });
    if (!pmStillExists) {
      const governingPartyId = getLargestParty(seatsByParty);
      const gs = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
        _id: "current",
      });
      const currentTurn = gs?.currentTurn ?? 0;
      await govCol.updateOne(
        { _id: countryId },
        {
          $set: {
            status: "pending",
            formationType: null,
            lostMajority: false,
            pmCharacterId: null,
            pmName: null,
            governingPartyId,
            activeVoteId: null,
            seatsByParty,
            // Start the 96-turn vacancy clock for the orphaned-PM safety net.
            pmVacancyDeadlineTurn: currentTurn + PM_VACANCY_DEADLINE_TURNS,
            updatedAt: now,
          },
        }
      );
      // Japan keeps its outgoing cabinet in post as a caretaker until a new PM is
      // confirmed (seatNewPrimeMinister clears the outgoing cabinet then).
      if (countryId !== (COUNTRY_CONFIGS.JP?.id ?? "JP")) {
        // Restore former cabinet holders before the broad cleanup. The restore
        // pass reads cabinetMembers to find their character ids; running the
        // safety-net delete concurrently can erase those rows first and strand a
        // player with a null currentOffice despite a live electedOfficials seat.
        await clearCabinetOnTransition(db, countryId);
        await Promise.all([
          ukCabinetCooldownsCollection<Document>(db).deleteMany({ countryId }),
          cabinetMembersCollection<Document>(db).deleteMany({ countryId }),
        ]);
      }
      return;
    }
  }

  const totalSeatsSupporting = await loadGovernmentSupportSeats(
    db,
    countryId,
    existing,
    seatsByParty
  );

  // The active regime controls whether a government can collapse.
  const collapseRuntime = await getCountryState(db, countryId);
  const lostMajority = hasLostGoverningMajority({
    canCollapse: canCollapseGovernment({ governmentType: collapseRuntime.governmentType }),
    status: existing.status,
    formationType: existing.formationType,
    totalSeatsSupporting,
    majorityThreshold,
  });

  await govCol.updateOne(
    { _id: countryId },
    {
      $set: {
        seatsByParty,
        totalSeatsSupporting,
        lostMajority,
        // Refresh the stored chamber size + threshold so a runtime change in
        // region count (a region transfer) is reflected in the majority math.
        totalSeats,
        majorityThreshold,
        updatedAt: now,
      },
    }
  );
}

/**
 * Mirror a formed government's numeric party ID to countryState when it changes.
 * In one-party states, leadership flows own the authoritative ruling party ID.
 * Running this every turn repairs existing world records.
 */
export async function syncRulingPartyIdFromFormedGovernment(
  db: Db,
  countryId: CountryId
): Promise<void> {
  const runtime = await getCountryState(db, countryId);
  if (runtime.governmentType === "onePartyState") return;
  const gov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (!gov || gov.status !== "formed") return;
  const seqId = Number(gov.governingPartyId);
  if (!Number.isInteger(seqId)) return; // skip "independent"/non-numeric
  if (runtime.rulingPartyId === seqId) return;
  await updateCountryState(db, countryId, { rulingPartyId: seqId });
}

/** Returns all active/beta/coming-soon parliamentary country IDs. */
export function getParliamentaryCountryIds(preset?: string): CountryId[] {
  return (Object.keys(COUNTRY_CONFIGS) as CountryId[]).filter((id) => {
    const config = getCountryConfig(id, preset);
    return (
      isParliamentarySystem(config) ||
      (config.governmentType === "presidential" &&
        config.electionSystems.headOfGovernment === "parliamentary" &&
        getHeadOfGovernmentOfficeKey(id, preset) !== getExecutiveOfficeKey(id, preset))
    );
  });
}
