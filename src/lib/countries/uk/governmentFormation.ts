/**
 * UK Government Formation — seat update phase
 *
 * Thin wrapper around the shared parliamentary government system.
 * Delegates to parliamentaryGovernment.ts with countryId: "UK".
 *
 * The only UK-specific logic is seedGovernmentFormation(), which reads
 * from legacy ukGovernment / parliamentaryGovernments collections.
 * That function runs once (on first update when no doc exists) and is
 * not part of the shared extraction.
 */

import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { UKGovernment } from "@/lib/countries/uk/db/governmentTypes";

import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { getTotalUkCommonsSeats } from "@/lib/constants/states";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { lowerChamberMajorityThreshold } from "@/lib/legislature/lowerChamberSeats";
import {
  getUkConfidenceErosionScale,
  tickConfidenceForGov,
} from "@/lib/countries/uk/confidence/confidenceGaugeStore";

import { loadUkBrokenPromiseMeter } from "@/lib/countries/uk/manifesto/deliveryMeter";
import { tickNhsFromBudget } from "@/lib/countries/uk/nhs/nhsStore";
import { triggerSnapElection } from "@/lib/elections/resolution/snapElection";
import { canDissolveOnConfidence } from "@/lib/turn/rules/snapElection";
import { getGameStateCore } from "@/lib/gameState";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { calculateFiscalYear } from "@/lib/budget/fiscalYear";
import {
  tallySeatsByParty,
  getLargestParty as sharedGetLargestParty,
  updateParliamentaryGovernmentSeats,
  resetParliamentaryGovernmentAfterElection,
} from "@/lib/turn/parliamentaryGovernment";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { parliamentaryGovernmentsCollection } from "@/lib/db/repositories/parliamentaryGovernments";
import { ukGovernmentCollection } from "@/lib/db/repositories/ukGovernment";
import { logger } from "@/lib/observability/logger";

// ---------------------------------------------------------------------------
// Exported helpers — delegate to shared system, maintain original signatures
// ---------------------------------------------------------------------------

/**
 * Sum seats held by each party from UK Commons officials.
 * Delegates to the shared tallySeatsByParty with countryId: "UK".
 */
export async function tallyCommonsSeatsByParty(db: Db): Promise<Record<string, number>> {
  return tallySeatsByParty(db, "UK");
}

/**
 * Return the party key with the most seats, or null when empty.
 * Re-export of the shared helper.
 */
export function getLargestParty(seatsByParty: Record<string, number>): string | null {
  return sharedGetLargestParty(seatsByParty);
}

// ---------------------------------------------------------------------------
// Per-turn update — delegates to shared system (with seed fallback)
// ---------------------------------------------------------------------------

/**
 * Recalculate UK Commons seat distribution. Seeds the governmentFormations
 * document from legacy collections on first run if it doesn't exist.
 */
export async function updateGovernmentSeats(currentTurn?: number): Promise<void> {
  const db = await getDb();
  const govCol = getGovernmentFormationsCollection(db);

  const existing = await govCol.findOne({ _id: "UK" });
  if (!existing) {
    // One-time seed from legacy collections — UK-specific
    await seedGovernmentFormation(db);
  } else {
    // Delegate to shared system
    await updateParliamentaryGovernmentSeats(db, "UK");
  }

  // Per-turn gauges run on EVERY turn, independent of the one-time seed.
  await tickUkGovernmentGauges(db, new Date(), currentTurn);
}

/**
 * Confidence gauge and NHS quality per-turn drift. Dissolves Parliament via the shared snap-election path (House withdrawing confidence, not the PM's snap) when the gauge bottoms out and UK_CONFIDENCE_GAUGE_DISSOLUTION=1; the gauge persists through the election. Off by default but still accrues and is observable.
 */
export async function tickUkGovernmentGauges(
  db: Db,
  now: Date,
  currentTurn?: number
): Promise<void> {
  const nhsGameState = await getGameStateCore(db);
  const processingTurn = currentTurn ?? nhsGameState?.currentTurn;
  const [approvalDoc, brokenPromiseMeter] = await Promise.all([
    governmentApprovalsCollection(db).findOne({ _id: "UK" }),
    loadUkBrokenPromiseMeter(db),
  ]);
  if (approvalDoc) {
    const erosionScale = getUkConfidenceErosionScale(
      approvalDoc.headOfGovernmentSinceTurn,
      processingTurn,
      nhsGameState?.preset
    );
    const gauge = await tickConfidenceForGov(db, {
      approval: approvalDoc.approvalRating,
      // Broken manifesto pledges bleed confidence every turn. Omitted when the
      // government has no judgeable manifesto, so silence is not read as total
      // failure.
      brokenPromiseMeter,
      erosionScale,
      now,
      turn: processingTurn,
    });
    const government = gauge.dissolutionEnabled
      ? await getGovernmentFormationsCollection(db).findOne(
          { _id: "UK" },
          { projection: { status: 1, pmCharacterId: 1, pmNppId: 1 } }
        )
      : null;
    if (
      gauge.dissolutionEnabled &&
      canDissolveOnConfidence(
        government?.status,
        !!(government?.pmCharacterId || government?.pmNppId)
      )
    ) {
      try {
        await triggerSnapElection(db, "UK", now, {
          reason: "auto-snap",
          bypassLimits: true,
          actorName: "House of Commons",
        });
      } catch (err) {
        // A snap already in flight (or no sitting government) is not fatal to
        // the turn; the gauge stays at the floor and re-tries next turn.
        logger.warn("ukGovernmentFormation", "confidence dissolution did not fire", { error: err });
      }
    }
  }

  const nhsCurrentTurn = processingTurn ?? 1;
  const nhsStartingYear = nhsGameState?.startingYear ?? STARTING_YEAR;
  const nhsCurrentYear =
    nhsGameState?.currentYear ??
    nhsStartingYear + Math.floor((nhsCurrentTurn - 1) / TURNS_PER_YEAR);
  await tickNhsFromBudget(db, {
    fiscalYear: calculateFiscalYear(nhsCurrentYear, nhsCurrentTurn),
    currentTurn: nhsCurrentTurn,
    now,
  });
}

// ---------------------------------------------------------------------------
// One-time seed from legacy collections (UK-specific — not shared)
// ---------------------------------------------------------------------------

async function seedGovernmentFormation(db: Db): Promise<void> {
  const govCol = getGovernmentFormationsCollection(db);
  const seatsByParty = await tallyCommonsSeatsByParty(db);
  const now = new Date();
  const totalSeats = getTotalUkCommonsSeats(await getGameStatePreset(db));
  const majorityThreshold = lowerChamberMajorityThreshold(totalSeats);

  const ukGov = await ukGovernmentCollection<UKGovernment>(db).findOne({ _id: "current" });
  const parlGov = await parliamentaryGovernmentsCollection(db).findOne({ _id: "UK" });
  const legacyPmId = ukGov?.pmCharacterId ?? parlGov?.pmCharacterId ?? null;

  const pmChar = legacyPmId ? await charactersCollection(db).findOne({ _id: legacyPmId }) : null;

  if (legacyPmId && pmChar) {
    const pmParty =
      pmChar?.party != null
        ? await politicalPartiesCollection(db).findOne({
            sequentialId:
              typeof pmChar.party === "number" ? pmChar.party : parseInt(String(pmChar.party), 10),
            countryId: "UK",
          })
        : null;

    const governingPartyId = pmParty?.sequentialId?.toString() ?? null;
    const partySeats = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;
    const formationType = partySeats >= majorityThreshold ? "majority" : "minority";

    await govCol.updateOne(
      { _id: "UK" },
      {
        $set: {
          _id: "UK",
          countryId: "UK",
          cycle: 1,
          status: "formed",
          formationType,
          lostMajority: false,
          pmCharacterId: legacyPmId,
          pmName: pmChar?.name ?? null,
          governingPartyId,
          coalitionId: null,
          coalitionPartyIds: null,
          totalSeatsSupporting: partySeats,
          majorityThreshold,
          seatsByParty,
          totalSeats,
          activeVoteId: null,
          noConfidenceCooldown: null,
          formedAt: now,
          formedTurn: null,
          collapsedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      },
      { upsert: true }
    );
  } else {
    const governingPartyId = sharedGetLargestParty(seatsByParty);

    await govCol.updateOne(
      { _id: "UK" },
      {
        $set: {
          _id: "UK",
          countryId: "UK",
          cycle: 1,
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
          createdAt: now,
          updatedAt: now,
        },
      },
      { upsert: true }
    );
  }

  // Per-turn gauges (confidence, NHS) are ticked by the caller,
  // `updateGovernmentSeats`, on every turn including this seed turn.
}

// ---------------------------------------------------------------------------
// Post-election refresh — delegates to shared system
// ---------------------------------------------------------------------------

/**
 * Refresh UK government after a Commons election completes.
 * Delegates to shared resetParliamentaryGovernmentAfterElection.
 */
export async function resetGovernmentAfterElection(now: Date): Promise<void> {
  const db = await getDb();
  await resetParliamentaryGovernmentAfterElection(db, "UK", now);
  // Confidence persists through the election and caretaker interval. A modest
  // formation bonus is applied only after the new Prime Minister is confirmed.
}
