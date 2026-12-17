/**
 * Prime minister vacancy. unformGovernmentAndVacatePM clears the incumbent,
 * cancels any no-confidence motion, and starts the vacancy deadline.
 */
import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import type { Db, Document } from "mongodb";
import {
  getGovernmentFormationsCollection,
  getNoConfidenceVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import { type CountryId, COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { PM_VACANCY_DEADLINE_TURNS } from "@/lib/constants/turnTime";
import { clearCabinetOnTransition } from "@/lib/cabinetTransition";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { getNppsCollection } from "@/lib/db/collections/npps";
import { openCaretaker } from "@/lib/elections/rules/caretaker";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { ukCabinetCooldownsCollection } from "@/lib/db/repositories/ukCabinetCooldowns";
import { restoreParliamentarySeats } from "@/lib/parliament/restoreParliamentarySeats";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { currentPrimeMinisterMandate } from "@/lib/legislature/primeMinisterSuccessionLaw";

/**
 * Clears the PM for this country and restarts the 96-turn vacancy clock.
 * If no formation exists, there is nothing to vacate. Post-election vacancies
 * clear `collapsedAt`; other reasons set it to `now` unless explicitly overridden.
 *
 * The election reset owns the cycle, seat totals, governing party, majority
 * threshold, and no-confidence cooldown.
 */
export async function unformGovernmentAndVacatePM(
  db: Db,
  countryId: CountryId,
  now: Date,
  opts?: {
    reason?: "snap" | "no-confidence" | "post-election" | "confidence-motion-failed" | "lost-seat";
    collapsedAt?: Date | null;
  }
): Promise<void> {
  return withSessionDb(db, (tx) =>
    unformGovernmentAndVacatePMInTransaction(tx, countryId, now, opts)
  );
}

async function unformGovernmentAndVacatePMInTransaction(
  db: Db,
  countryId: CountryId,
  now: Date,
  opts?: {
    reason?: "snap" | "no-confidence" | "post-election" | "confidence-motion-failed" | "lost-seat";
    collapsedAt?: Date | null;
  }
): Promise<void> {
  const govCol = getGovernmentFormationsCollection(db);
  const existing = await govCol.findOne({ _id: countryId });
  if (!existing) return;
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const execKeyVacate = offices.headOfGovernmentOfficeKey;
  if (!execKeyVacate) throw new Error("The active constitution has no head-of-government office");

  const gs = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
    _id: "current",
  });
  const currentTurn = gs?.currentTurn ?? 0;

  const reason = opts?.reason ?? "snap";
  const collapsedAt =
    opts?.collapsedAt !== undefined ? opts.collapsedAt : reason === "post-election" ? null : now;

  const isJapan = countryId === (COUNTRY_CONFIGS.JP?.id ?? "JP");
  const keepCaretakerCabinet = reason === "snap" || isJapan;
  const mandate = currentPrimeMinisterMandate(countryId, existing);
  await govCol.updateOne(
    { _id: countryId },
    {
      $set: {
        status: "pending",
        pmCharacterId: null,
        pmNppId: null,
        pmName: null,
        formationType: null,
        lostMajority: false,
        coalitionId: null,
        coalitionPartyIds: null,
        confidenceAbstentionPartyIds: [],
        activeVoteId: null,
        collapsedAt,
        formedAt: null,
        formedTurn: null,
        updatedAt: now,
        // Always re-arm on vacate. Anchor-preserving semantics would break
        // the auto-snap loop (expired clock never re-armed → watcher fires
        // every turn). Matches existing NC-pass and reset-else-branch behavior.
        pmVacancyDeadlineTurn: currentTurn + PM_VACANCY_DEADLINE_TURNS,
        ...(mandate ? { primeMinisterMandate: mandate } : {}),
        ...(keepCaretakerCabinet
          ? { caretaker: openCaretaker(currentTurn, existing.pmName ?? null) }
          : {}),
      },
      ...(keepCaretakerCabinet ? {} : { $unset: { caretaker: "" } }),
    }
  );

  // A motion of no confidence names a specific PM. Once the seat is vacant the
  // motion has no subject, so cancel it here — the single choke point for every
  // departure (snap, resignation, lost confidence, lost seat). Leaving it
  // active lets it resolve later against a departed PM and cancel replacement
  // appointment votes filed during the vacancy.
  await cancelActiveNoConfidenceVotes(db, countryId, now);

  // Japan's outgoing cabinet stays in post as a caretaker until a new PM is
  // confirmed (seatNewPrimeMinister calls clearCabinetOnTransition then).
  if (!isJapan) {
    // Restore former cabinet holders before the broad cleanup. The restore pass
    // reads cabinetMembers to find their character ids; running the safety-net
    // delete concurrently can erase those rows first and strand a player with a
    // null currentOffice despite a live electedOfficials seat.
    await clearCabinetOnTransition(db, countryId);
    await Promise.all([
      ukCabinetCooldownsCollection<Document>(db).deleteMany({ countryId }),
      // Extra sweep catches any position not in the country's position map.
      cabinetMembersCollection<Document>(db).deleteMany({ countryId }),
    ]);
  }

  const departingNpps = countryHasFeature("pmRequiresLowerSeat", countryId)
    ? await (
        await getNppsCollection(db)
      )
        .find({ countryId, "currentOffice.type": execKeyVacate }, { projection: { _id: 1 } })
        .toArray()
    : [];
  const clearPM = { $set: { currentOffice: null, updatedAt: now } };
  const departingPlayers = await (
    await getCharactersCollection(db)
  )
    .find(
      { countryId, "currentOffice.type": execKeyVacate },
      { projection: { party: 1, careerHistory: 1 } }
    )
    .toArray()
    .catch(() => []);
  await Promise.all([
    (await getCharactersCollection(db)).updateMany(
      { "currentOffice.type": execKeyVacate, countryId },
      clearPM
    ),
    (await getNppsCollection(db)).updateMany(
      { "currentOffice.type": execKeyVacate, countryId },
      clearPM
    ),
  ]);
  await restoreParliamentarySeats(
    db,
    countryId,
    departingPlayers.map((player) => player._id),
    departingNpps.map((npp) => npp._id),
    now
  );
  await Promise.all(
    departingPlayers.map((player) =>
      afterCommit(db, () =>
        captureOfficeTransition({
          db: unboundDb(db),
          officeType: execKeyVacate,
          transitionType: "lost",
          partyId: player.party,
          selectionMethod:
            reason === "post-election" || reason === "lost-seat" ? "election" : "removal",
          tenureTurns:
            existing.formedTurn != null
              ? Math.max(0, currentTurn - existing.formedTurn)
              : undefined,
          careerStage: player.careerHistory?.length ?? 0,
          nationId: countryId,
          turn: currentTurn,
        })
      )
    )
  );
}

/**
 * Cancels every active VONC for the given country. Safe to call on countries
 * that never create VONC docs (e.g. US) — naturally no-ops. Returns count.
 */
export async function cancelActiveNoConfidenceVotes(
  db: Db,
  countryId: CountryId,
  now: Date
): Promise<number> {
  const result = await getNoConfidenceVotesCollection(db).updateMany(
    { countryId, status: "active" },
    { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
  );
  return result.modifiedCount;
}
