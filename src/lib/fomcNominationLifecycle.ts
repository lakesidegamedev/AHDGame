import { FEDERAL_RESERVE_COUNTRY } from "@/lib/constants/federalReserve";
import { isFedChairCountry } from "@/lib/centralBank/rules/fedChair";
import { eligibleFedChairNpp } from "@/lib/centralBank/fedChairNppEligibility";
import { sameChairAppointment } from "@/lib/centralBank/rules/fedChair";
import {
  chairAppointmentIdentity,
  sameObjectId,
  nomineeSeatedOnBoard,
} from "@/lib/centralBank/fedChairAdmission";
import { getExecutiveCharacterIds } from "@/lib/elections/executiveOffice";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { CHAIR_ACCEPTANCE_WINDOW_TURNS } from "@/lib/turn/centralBankChairSelection";
import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
/**
 * FOMC Nomination Lifecycle
 *
 * Mirrors the cabinet nomination lifecycle (`cabinetNominationLifecycle.ts`),
 * scoped to central-bank committee seats. Called each turn:
 *   A. NPP senators cast party-line votes on active FOMC nominations.
 *   B. Expired nominations resolve: a confirmed player Fed chair must accept;
 *      other confirmed nominees take the target seat. Rejections leave it untouched.
 *
 * Senate-only (no 25th-Amendment dual-chamber path). Reuses `nppCabinetVote`,
 * `computeCabinetNominationTally`, and `didPass` so confirmation behaves exactly
 * like a cabinet confirmation.
 */
import { getIncompatibleOfficeHolders } from "@/lib/cabinet/officeCompatibility";

import { requiresCabinetIndependence } from "@/lib/cabinet/rules/officeCompatibility";
import { getDb } from "@/lib/mongodb";
import { type AnyBulkWriteOperation, ObjectId } from "mongodb";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { didPass } from "@/lib/billLifecycleHelpers";
import { computeCabinetNominationTally } from "@/lib/congress/governmentVoteBreakdown";
import { getGameState } from "@/lib/gameState";
import { nppCabinetVote } from "@/lib/cabinetNominationLifecycle";
import type { CountryId } from "@/lib/constants/countries";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { FOMC_TERM_TURNS, type FomcNomination, type CentralBank } from "@/lib/db/types/centralBank";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { fomcNominationsCollection } from "@/lib/db/repositories/fomcNominations";

/** Resolve a player character's owning userId for notifications. */
async function nomineeUserId(
  db: Awaited<ReturnType<typeof getDb>>,
  characterId: ObjectId | null
): Promise<ObjectId | null> {
  if (!characterId) return null;
  const char = await charactersCollection(db).findOne(
    { _id: characterId },
    { projection: { userId: 1 } }
  );
  return char?.userId ?? null;
}

export interface FomcNominationLifecycleResult {
  nominationsProcessed: number;
  confirmed: number;
  rejected: number;
}

/** Cast catch-up NPP senator votes on one active nomination. */
async function castNppFomcVotes(
  db: Awaited<ReturnType<typeof getDb>>,
  nom: FomcNomination,
  nppOfficials: ElectedOfficial[],
  nppMap: Map<string, NPP>,
  presidentParty: string | undefined
): Promise<void> {
  const existingVotes = nom.votes ?? {};
  let incFor = 0;
  let incAgainst = 0;
  let incAbstain = 0;
  const voteUpdates: Record<string, "for" | "against" | "abstain"> = {};
  const seen = new Set<string>();

  for (const official of nppOfficials) {
    if (official.officeType !== "senate" || !official.nppId) continue;
    const idStr = official.nppId.toString();
    if (seen.has(idStr)) continue;
    seen.add(idStr);
    const key = `npp_${idStr}`;
    if (existingVotes[key]) continue;

    const nppParty = nppMap.get(idStr)?.party ?? official.party;
    const vote = nppCabinetVote(nppParty, nom.nomineeParty, presidentParty);
    const weight = official.seatsHeld ?? 1;
    voteUpdates[key] = vote;
    if (vote === "for") incFor += weight;
    else if (vote === "against") incAgainst += weight;
    else incAbstain += weight;
  }

  if (Object.keys(voteUpdates).length === 0) return;

  const setFields: Record<string, unknown> = { updatedAt: new Date() };
  for (const [k, v] of Object.entries(voteUpdates)) setFields[`votes.${k}`] = v;

  await fomcNominationsCollection(db).updateOne(
    { _id: nom._id },
    {
      $set: setFields,
      $inc: { votesFor: incFor, votesAgainst: incAgainst, votesAbstain: incAbstain },
    }
  );
}

/** Install a confirmed nominee into the target seat on the bank's board. */
export async function installConfirmedSeat(
  db: Awaited<ReturnType<typeof getDb>>,
  nom: FomcNomination,
  now: Date,
  currentTurn: number,
  cabinetHolders: ReadonlySet<string>,
  onBankUpdated?: (bank: CentralBank, set: Record<string, unknown>) => void
): Promise<boolean> {
  const bank = await centralBanksCollection(db).findOne({ _id: nom.bankId });
  const targetSeat = bank?.fomcBoard?.find((seat) => seat.seatId === nom.seatId);
  if (!bank?.fomcBoard || !targetSeat) return false;
  if (
    nom.nomineeCharacterId &&
    cabinetHolders.has(nom.nomineeCharacterId.toString()) &&
    requiresCabinetIndependence(
      bank.countryId ?? nom.countryId,
      nom.makeChair || targetSeat.isChair
    )
  )
    return false;

  // A fresh term is load-bearing: keeping the outgoing seat's (often already
  // expired) term made `refreshExpiredSeats` replace the confirmed nominee
  // with a technocrat on the same turn, which looked like endless appointment.
  const termExpiresAtTurn = currentTurn + FOMC_TERM_TURNS;

  const board = bank.fomcBoard.map((seat) => {
    if (seat.seatId !== nom.seatId) {
      // A new chair vacates the chair flag everywhere else.
      return nom.makeChair ? { ...seat, isChair: false } : seat;
    }
    return {
      ...seat,
      occupantType: nom.occupantType,
      characterId: nom.nomineeCharacterId,
      characterName: nom.occupantType === "player" ? nom.nomineeName : nom.nomineeName,
      nppId: nom.occupantType === "npp" ? nom.nomineeNppId : null,
      alignment: nom.alignment,
      isChair: nom.makeChair ? true : seat.isChair,
      appointedByPresidentId: nom.proposedByPresidentId,
      appointedAtTurn: currentTurn,
      termExpiresAtTurn,
    };
  });

  const set: Record<string, unknown> = { fomcBoard: board, updatedAt: now };
  // Keep the single-chair mirror fields coherent when the chair seat changes.
  if (nom.makeChair) {
    set.chairAlignment = nom.alignment;
    set.chairAppointedAt = now;
    set.chairAppointedBy = nom.proposedByPresidentId;
    set.chairTermExpiresAtTurn = termExpiresAtTurn;
    set.vacancyAwaitingAutomaticSelection = false;
    if (nom.occupantType === "player") {
      set.chairMode = "character";
      set.chairCharacterId = nom.nomineeCharacterId;
      set.chairCharacterName = nom.nomineeName;
      set.chairNppId = null;
    } else {
      set.chairMode = "npp";
      set.chairCharacterId = null;
      set.chairCharacterName = null;
      set.chairNppId = nom.nomineeNppId;
    }
  }

  await centralBanksCollection(db).updateOne({ _id: nom.bankId }, { $set: set });
  onBankUpdated?.(bank, set);
  return true;
}

export async function processFomcNominationLifecycle(
  now: Date
): Promise<FomcNominationLifecycleResult> {
  const db = await getDb();
  return withSessionDb(db, (tx) => processFomcNominationsInTransaction(tx, now));
}

async function processFomcNominationsInTransaction(
  db: Awaited<ReturnType<typeof getDb>>,
  now: Date
): Promise<FomcNominationLifecycleResult> {
  const gameState = await getGameState();
  const currentTurn = gameState?.currentTurn ?? 1;
  const result: FomcNominationLifecycleResult = {
    nominationsProcessed: 0,
    confirmed: 0,
    rejected: 0,
  };

  // Per-country NPP-senator/president scope, cached so multiple nominations for
  // one country don't refetch the chamber within a single turn.
  interface CountryScope {
    officials: ElectedOfficial[];
    nppMap: Map<string, NPP>;
    presidentParty: string | undefined;
  }
  const scopeCache = new Map<CountryId, CountryScope>();
  async function scopeFor(countryId: CountryId): Promise<CountryScope> {
    const cached = scopeCache.get(countryId);
    if (cached) return cached;
    const officials = await electedOfficialsCollection(db)
      .find({ countryId, officeType: "senate", isNPP: true, nppId: { $exists: true } })
      .toArray();
    const ids = officials
      .map((o) => o.nppId)
      .filter((id): id is ObjectId => id instanceof ObjectId);
    const rows = ids.length
      ? await nppsCollection(db)
          .find({ _id: { $in: ids } })
          .toArray()
      : [];
    const pres = await electedOfficialsCollection(db).findOne({
      countryId,
      officeType: "president",
      characterId: { $ne: null },
    });
    const scope: CountryScope = {
      officials,
      nppMap: new Map(rows.map((n) => [n._id.toString(), n])),
      presidentParty: pres?.party,
    };
    scopeCache.set(countryId, scope);
    return scope;
  }

  // ── A. Catch-up votes on active nominations ────────────────────────────────
  const active = await fomcNominationsCollection(db)
    .find({ status: "active", votingEndsOnTurn: { $gt: currentTurn } })
    .toArray();
  for (const nom of active) {
    const scope = await scopeFor(nom.countryId);
    await castNppFomcVotes(db, nom, scope.officials, scope.nppMap, scope.presidentParty);
  }

  // ── B. Resolve expired nominations ─────────────────────────────────────────
  const expired = await fomcNominationsCollection(db)
    .find({ status: "active", votingEndsOnTurn: { $lte: currentTurn } })
    .toArray();

  const cabinetHolders = await getIncompatibleOfficeHolders(
    db,
    "bank",
    expired.flatMap((n) => (n.nomineeCharacterId ? [n.nomineeCharacterId] : []))
  );
  const fedRows = expired.filter((nom) => isFedChairCountry(nom.countryId));
  const bankIds = [...new Set(fedRows.map((nom) => nom.bankId))];
  const fedBanks = bankIds.length
    ? await centralBanksCollection(db)
        .find({ _id: { $in: bankIds } })
        .toArray()
    : [];
  const bankById = new Map(fedBanks.map((bank) => [bank._id, bank]));
  const candidateIds = fedRows.flatMap((nom) => {
    const bank = bankById.get(nom.bankId);
    const isChair =
      nom.makeChair ||
      nom.chairAppointment != null ||
      bank?.fomcBoard?.some((seat) => seat.seatId === nom.seatId && seat.isChair);
    return isChair && nom.nomineeCharacterId ? [nom.nomineeCharacterId] : [];
  });
  const [fedCandidates, fedExecutives] = await Promise.all([
    candidateIds.length
      ? charactersCollection(db)
          .find({ _id: { $in: candidateIds } }, { projection: { userId: 1, countryId: 1 } })
          .toArray()
      : [],
    candidateIds.length
      ? getExecutiveCharacterIds(db, [FEDERAL_RESERVE_COUNTRY])
      : new Set<string>(),
  ]);
  const candidateById = new Map(
    fedCandidates.map((candidate) => [candidate._id.toString(), candidate])
  );
  const bankWrites: AnyBulkWriteOperation<CentralBank>[] = [];
  const rememberBank = (bank: CentralBank, set: Record<string, unknown>) => {
    const cached = bankById.get(bank._id);
    if (cached) Object.assign(cached, set);
  };
  const statusWrites: AnyBulkWriteOperation<FomcNomination>[] = [];
  const notifications: NotificationInput[] = [];

  for (const nom of expired) {
    result.nominationsProcessed++;
    const reTally = await computeCabinetNominationTally(db, nom.countryId, nom.votes);
    let passed = didPass(reTally.votesFor, reTally.votesAgainst);
    let awaitingChoice = false;
    const targetBank = isFedChairCountry(nom.countryId) ? bankById.get(nom.bankId) : null;
    const isFedChair =
      isFedChairCountry(nom.countryId) &&
      (nom.makeChair ||
        nom.chairAppointment != null ||
        targetBank?.fomcBoard?.some((seat) => seat.seatId === nom.seatId && seat.isChair));
    if (isFedChair) {
      const bank = targetBank;
      const seat = bank?.fomcBoard?.find((row) => row.isChair);
      passed = Boolean(
        passed &&
        bank &&
        seat &&
        nom.chairAppointment &&
        sameObjectId(bank.chairNominationId, nom._id) &&
        !nomineeSeatedOnBoard(bank.fomcBoard, nom.nomineeCharacterId, nom.nomineeNppId) &&
        sameChairAppointment(nom.chairAppointment, chairAppointmentIdentity(seat))
      );
      if (passed && nom.nomineeCharacterId) {
        const candidate = candidateById.get(nom.nomineeCharacterId.toString());
        const active = candidate?.userId ? await getCharacterByUserId(db, candidate.userId) : null;
        passed =
          !!candidate?.userId &&
          isFedChairCountry(candidate.countryId) &&
          !!active?._id.equals(candidate._id) &&
          !fedExecutives.has(candidate._id.toString()) &&
          !cabinetHolders.has(candidate._id.toString());
      } else if (passed && nom.nomineeNppId) {
        passed = await eligibleFedChairNpp(db, nom.nomineeNppId);
      } else if (passed) passed = false;
      if (passed && nom.occupantType === "player" && nom.nomineeCharacterId) {
        bankWrites.push({
          updateOne: {
            filter: { _id: nom.bankId, chairNominationId: nom._id },
            update: {
              $set: {
                chairSelectionPending: {
                  characterId: nom.nomineeCharacterId,
                  characterName: nom.nomineeName,
                  pool: "political",
                  proposedAt: now,
                  proposedAtTurn: currentTurn,
                  appointedByExecutiveId: nom.proposedByPresidentId,
                  declinedCharacterIds: [],
                  fomcNominationId: nom._id,
                },
                updatedAt: now,
              },
            },
          },
        });
        awaitingChoice = true;
      } else if (passed) {
        passed = await installConfirmedSeat(
          db,
          nom,
          now,
          currentTurn,
          cabinetHolders,
          rememberBank
        );
      }
      if (!awaitingChoice && sameObjectId(bank?.chairNominationId, nom._id))
        bankWrites.push({
          updateOne: {
            filter: { _id: nom.bankId, chairNominationId: nom._id },
            update: { $set: { chairNominationId: null } },
          },
        });
    } else if (passed)
      passed = await installConfirmedSeat(db, nom, now, currentTurn, cabinetHolders, rememberBank);
    const seatLabel = nom.makeChair ? "Fed Chair" : `FOMC seat ${nom.seatId}`;

    if (passed) {
      statusWrites.push({
        updateOne: {
          filter: { _id: nom._id, status: "active" },
          update: {
            $set: {
              status: awaitingChoice ? "awaiting_choice" : "confirmed",
              confirmedAt: now,
              updatedAt: now,
            },
          },
        },
      });
      result.confirmed++;
      if (nom.occupantType === "player") {
        const userId = await nomineeUserId(db, nom.nomineeCharacterId);
        if (userId) {
          notifications.push({
            userId,
            type: "leadership_appointed",
            title: "Confirmed to the FOMC",
            message: awaitingChoice
              ? `The Senate confirmed you as ${seatLabel}. Visit the central bank to accept or decline within ${CHAIR_ACCEPTANCE_WINDOW_TURNS} turns.`
              : `You were confirmed as ${seatLabel}.`,
          });
        }
      }
    } else {
      statusWrites.push({
        updateOne: {
          filter: { _id: nom._id, status: "active" },
          update: { $set: { status: "rejected", rejectedAt: now, updatedAt: now } },
        },
      });
      result.rejected++;
      const rejectedNomineeUserId =
        nom.occupantType === "player" ? await nomineeUserId(db, nom.nomineeCharacterId) : null;
      if (rejectedNomineeUserId) {
        notifications.push({
          userId: rejectedNomineeUserId,
          type: "system",
          title: "FOMC nomination rejected",
          message: `The Senate did not confirm you as ${seatLabel}.`,
        });
      }
      // The seat stays vacant and only the proposer can refill it, so a silent
      // rejection deadlocks the board again: tell the president
      // their pick failed and that they may nominate again.
      const proposerId = await nomineeUserId(db, nom.proposedByPresidentId);
      if (
        proposerId &&
        (rejectedNomineeUserId === null || !proposerId.equals(rejectedNomineeUserId))
      ) {
        notifications.push({
          userId: proposerId,
          type: "system",
          title: "FOMC nomination rejected",
          message: `The Senate did not confirm ${nom.nomineeName} as ${seatLabel}. The seat remains vacant; you may put forward another nominee.`,
        });
      }
    }
  }

  if (bankWrites.length > 0) {
    const updated = await centralBanksCollection(db).bulkWrite(bankWrites);
    if (updated.matchedCount !== bankWrites.length)
      throw new Error("Fed chair nomination changed during confirmation");
  }
  if (statusWrites.length > 0) {
    const closed = await fomcNominationsCollection(db).bulkWrite(statusWrites);
    if (closed.matchedCount !== statusWrites.length)
      throw new Error("FOMC nomination changed during resolution");
  }
  if (notifications.length > 0) await afterCommit(db, () => createNotifications(notifications));
  return result;
}
