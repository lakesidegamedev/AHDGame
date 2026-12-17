/**
 * Parliamentary government after an election. resetParliamentaryGovernmentAfterElection
 * refreshes seats and keeps a sitting PM who still qualifies to hold the office.
 * openConfidenceMotionForIncumbent lets the new chamber vote on the incumbent.
 */
import { afterCommit } from "@/lib/db/sessionDb";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import {
  getGovernmentFormationsCollection,
  getPMAppointmentVotesCollection,
  getNoConfidenceVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import type { CountryId } from "@/lib/constants/countries";
import {
  getFormationChamberSeats,
  lowerChamberMajorityThreshold,
} from "@/lib/legislature/lowerChamberSeats";
import { PM_VACANCY_DEADLINE_TURNS } from "@/lib/constants/turnTime";
import { PM_VOTE_DURATION_HOURS } from "@/lib/constants/governmentFormation";
import { sendCountryGameEvent, DISCORD_COLORS } from "@/lib/discordWebhooks";
import { createNotifications } from "@/lib/notifications";
import { canCollapseGovernment } from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";
import { hasRequiredPrimeMinisterSeat } from "@/lib/countries/uk/pmSeatEligibility";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { loadGovernmentSupportSeats, tallySeatsByParty } from "./seats";
import { getLargestParty, hasLostGoverningMajority } from "./rules/seats";
import { unformGovernmentAndVacatePM } from "./primeMinisterVacancy";
import {
  currentPrimeMinisterMandate,
  supportsPrimeMinisterSuccessionLaw,
} from "@/lib/legislature/primeMinisterSuccessionLaw";

/**
 * Reset parliamentary government after a lower chamber election completes.
 * Cancels in-flight votes, increments cycle, recalculates seats.
 * If a PM is sitting and retains support, they survive. Otherwise full reset.
 */
export async function resetParliamentaryGovernmentAfterElection(
  db: Db,
  countryId: CountryId,
  now: Date
): Promise<void> {
  const govCol = getGovernmentFormationsCollection(db);

  const [existing, seatsByParty, gameStateDoc] = await Promise.all([
    govCol.findOne({ _id: countryId }),
    tallySeatsByParty(db, countryId),
    gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({ _id: "current" }),
  ]);
  const totalSeats = await getFormationChamberSeats(db, countryId, seatsByParty);
  const majorityThreshold = lowerChamberMajorityThreshold(totalSeats);

  const cycle = (existing?.cycle ?? 0) + 1;
  const currentTurn = gameStateDoc?.currentTurn ?? 0;
  const mandate = existing ? currentPrimeMinisterMandate(countryId, existing) : undefined;

  // Cancel any in-flight votes
  await Promise.all([
    getPMAppointmentVotesCollection(db).updateMany(
      { countryId, status: "active" },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    ),
    getNoConfidenceVotesCollection(db).updateMany(
      { countryId, status: "active" },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    ),
  ]);

  const hasSittingPM =
    existing?.status === "formed" &&
    (existing.pmCharacterId || existing.pmNppId) &&
    (await hasRequiredPrimeMinisterSeat(db, countryId, existing.pmCharacterId, existing.pmNppId));

  if (hasSittingPM) {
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
          cycle,
          seatsByParty,
          totalSeatsSupporting,
          lostMajority,
          activeVoteId: null,
          noConfidenceCooldown: null,
          updatedAt: now,
          ...(mandate ? { primeMinisterMandate: mandate } : {}),
        },
        ...(supportsPrimeMinisterSuccessionLaw(countryId)
          ? { $unset: { pmSuccessionElectionRequired: "" } }
          : {}),
      }
    );
  } else {
    const governingPartyId = getLargestParty(seatsByParty);

    // Helper handles status/pm fields, cabinet clear, currentOffice clear, and
    // re-arms the vacancy clock. collapsedAt: null (post-election semantics:
    // fresh cycle clears collapse context). No-op when the formation record
    // is missing; the upsert below covers first-time creation.
    await unformGovernmentAndVacatePM(db, countryId, now, { reason: "post-election" });

    // Cycle-specific fields (not owned by the vacate helper). Upsert ensures
    // first-run creation for countries seeded without a formation record.
    // Duplicates helper fields so the upsert branch produces a complete
    // document; on the non-upsert path, these writes are idempotent.
    await govCol.updateOne(
      { _id: countryId },
      {
        $set: {
          _id: countryId,
          countryId,
          cycle,
          status: "pending",
          formationType: null,
          lostMajority: false,
          pmCharacterId: null,
          pmName: null,
          governingPartyId,
          coalitionId: null,
          coalitionPartyIds: null,
          totalSeatsSupporting: governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0,
          majorityThreshold,
          seatsByParty,
          totalSeats,
          activeVoteId: null,
          noConfidenceCooldown: null,
          formedAt: null,
          formedTurn: null,
          collapsedAt: null,
          pmVacancyDeadlineTurn: currentTurn + PM_VACANCY_DEADLINE_TURNS,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        },
        ...(supportsPrimeMinisterSuccessionLaw(countryId)
          ? { $unset: { pmSuccessionElectionRequired: "" } }
          : {}),
      },
      { upsert: true }
    );
  }
}

/**
 * Increments cycle, recalculates seatsByParty / governingPartyId from
 * current electedOfficials for the country's lower chamber. Does NOT touch
 * `pmCharacterId`, `status`, `cabinet`, vacancy clock, or cancel any
 * active votes. This keeps the PM seated while a post-election confidence
 * motion is pending.
 *
 * No-op if no governmentFormations record exists.
 */
export async function updateSeatCountsOnly(db: Db, countryId: CountryId, now: Date): Promise<void> {
  const govCol = getGovernmentFormationsCollection(db);
  const existing = await govCol.findOne({ _id: countryId });
  if (!existing) return;

  const seatsByParty = await tallySeatsByParty(db, countryId);
  const governingPartyId =
    existing.status === "formed" && (existing.pmCharacterId || existing.pmNppId)
      ? (existing.governingPartyId ?? getLargestParty(seatsByParty))
      : getLargestParty(seatsByParty);
  const cycle = (existing.cycle ?? 0) + 1;
  const mandate = currentPrimeMinisterMandate(countryId, existing);

  await govCol.updateOne(
    { _id: countryId },
    {
      $set: {
        cycle,
        seatsByParty,
        governingPartyId,
        updatedAt: now,
        ...(mandate ? { primeMinisterMandate: mandate } : {}),
      },
      ...(supportsPrimeMinisterSuccessionLaw(countryId)
        ? { $unset: { pmSuccessionElectionRequired: "" } }
        : {}),
    }
  );
}

/**
 * Auto-file a Confidence Motion for the incumbent PM after a lower-chamber
 * election resolves. Creates a pmAppointmentVotes doc with
 * `isConfidenceMotion: true`, nominee = current PM, 24h duration.
 *
 * Returns { opened: false, reason } and performs no mutation when:
 *  - No gov record exists or no sitting PM (reason: "no-incumbent")
 *  - Gov is not in "formed" status (reason: "gov-not-formed")
 *  - Incumbent is no longer a sitting MP of the lower chamber
 *    (reason: "incumbent-lost-seat")
 */
export async function openConfidenceMotionForIncumbent(
  db: Db,
  countryId: CountryId,
  now: Date
): Promise<{ opened: boolean; reason?: string; voteId?: ObjectId }> {
  const govCol = getGovernmentFormationsCollection(db);
  const gov = await govCol.findOne({ _id: countryId });

  if (!gov || !(gov.pmCharacterId || gov.pmNppId)) {
    return { opened: false, reason: "no-incumbent" };
  }
  if (gov.status !== "formed") {
    return { opened: false, reason: "gov-not-formed" };
  }

  const existingMotion = await getPMAppointmentVotesCollection(db).findOne({
    countryId,
    status: "active",
    isConfidenceMotion: true,
  });
  if (existingMotion) {
    return { opened: false, reason: "already-active" };
  }

  const offices = await loadRuntimeCountryOffices(db, countryId);
  const lowerOfficeType = offices.lowerOfficeType;

  // Verify incumbent retained a seat in the newly-elected lower chamber.
  const official = await (
    await getElectedOfficialsCollection(db)
  ).findOne({
    ...(gov.pmCharacterId ? { characterId: gov.pmCharacterId } : { nppId: gov.pmNppId }),
    officeType: lowerOfficeType,
    countryId,
  });
  if (!official) {
    return { opened: false, reason: "incumbent-lost-seat" };
  }

  const closesAt = new Date(now.getTime() + PM_VOTE_DURATION_HOURS * 3_600_000);
  const gsForTurn = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
    _id: "current",
  });
  const closesOnTurn = (gsForTurn?.currentTurn ?? 0) + PM_VOTE_DURATION_HOURS;
  const voteId = new ObjectId();

  const voteDoc = {
    _id: voteId,
    countryId,
    nomineeCharacterId: gov.pmCharacterId,
    nomineeNppId: gov.pmNppId ?? null,
    nomineeMode: gov.pmCharacterId ? ("character" as const) : ("npp" as const),
    nomineeName: gov.pmName ?? "",
    nomineePartyId: official.party ?? gov.governingPartyId ?? "",
    nominatedByCharacterId: gov.pmCharacterId,
    formationType: gov.formationType ?? "majority",
    coalitionId: gov.coalitionId ?? null,
    coalitionPartyIds: gov.coalitionPartyIds ?? null,
    confidenceAbstentionPartyIds: gov.confidenceAbstentionPartyIds ?? [],
    votesFor: 0,
    votesAgainst: 0,
    votes: {} as Record<string, "aye" | "nay">,
    isConfidenceMotion: true,
    status: "active" as const,
    openedAt: now,
    closesAt,
    closesOnTurn,
    closedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  await getPMAppointmentVotesCollection(db).insertOne(voteDoc);

  const config = offices.config;
  const chamberName = config.legislature.lowerChamber.shortName;
  const pmChar = gov.pmCharacterId
    ? await (await getCharactersCollection(db)).findOne({ _id: gov.pmCharacterId })
    : null;
  if (pmChar?.userId) {
    await afterCommit(db, () =>
      createNotifications([
        {
          userId: pmChar.userId,
          title: `${config.executiveTitle} Confidence Motion`,
          message: `A post-election confidence motion has opened. ${chamberName} members will vote over the next ${PM_VOTE_DURATION_HOURS} hours on whether you remain ${config.executiveTitle}.`,
          type: "system",
          metadata: { recipientCharacterId: gov.pmCharacterId?.toString() },
        },
      ])
    );
  }
  afterCommit(db, () =>
    sendCountryGameEvent(countryId, {
      title: `${config.executiveTitle} Confidence Motion Opened`,
      description: `A post-election confidence motion is underway for **${gov.pmName}**. ${chamberName} members have ${PM_VOTE_DURATION_HOURS} hours to vote.`,
      color: DISCORD_COLORS.govFormed,
      footer: { text: "A House Divided" },
      timestamp: now.toISOString(),
    })
  ).catch(() => {});

  return { opened: true, voteId };
}
