import { FEDERAL_RESERVE_COUNTRY } from "@/lib/constants/federalReserve";
import {
  chairSeatEligibleForConfirmedNomination,
  isFedChairCountry,
} from "@/lib/centralBank/rules/fedChair";
import {
  computeStaggeredSeatExpiry,
  shouldDeferSeatInstallation,
} from "@/lib/centralBank/rules/fomcSeatSchedule";
import { eligibleFedChairNpps } from "@/lib/centralBank/fedChairNppEligibility";
import {
  chairAppointmentIdentity,
  sameObjectId,
  nomineeSeatedOnBoard,
} from "@/lib/centralBank/fedChairAdmission";
import { getExecutiveCharacterIds } from "@/lib/elections/executiveOffice";
import { usersCollection } from "@/lib/db/repositories/users";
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
import { type AnyBulkWriteOperation } from "mongodb";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { didPass } from "@/lib/billLifecycleHelpers";
import {
  loadNominationTurnPreloads,
  loadNominationTurnTallies,
} from "@/lib/congress/nominationTurnPreload";
import { getGameStateCore } from "@/lib/gameState";
import { nppCabinetVote } from "@/lib/cabinetNominationLifecycle";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { FomcNomination, CentralBank } from "@/lib/db/types/centralBank";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { fomcNominationsCollection } from "@/lib/db/repositories/fomcNominations";

export interface FomcNominationLifecycleResult {
  nominationsProcessed: number;
  confirmed: number;
  rejected: number;
}

/** Cast catch-up NPP senator votes on one active nomination. */
function castNppFomcVotes(
  nom: FomcNomination,
  nppOfficials: ElectedOfficial[],
  nppMap: Map<string, NPP>,
  presidentParty: string | undefined
): AnyBulkWriteOperation<FomcNomination>[] {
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

  if (Object.keys(voteUpdates).length === 0) return [];

  const setFields: Record<string, unknown> = { updatedAt: new Date() };
  for (const [k, v] of Object.entries(voteUpdates)) setFields[`votes.${k}`] = v;

  return [
    {
      updateOne: {
        filter: { _id: nom._id },
        update: {
          $set: setFields,
          $inc: { votesFor: incFor, votesAgainst: incAgainst, votesAbstain: incAbstain },
        },
      },
    },
  ];
}

/** Install a confirmed nominee into the target seat on the bank's board. */
export async function installConfirmedSeat(
  db: Awaited<ReturnType<typeof getDb>>,
  nom: FomcNomination,
  now: Date,
  currentTurn: number,
  cabinetHolders: ReadonlySet<string>,
  onBankUpdated?: (bank: CentralBank, set: Record<string, unknown>) => void,
  batch?: { banks: Map<string, CentralBank>; writes: AnyBulkWriteOperation<CentralBank>[] },
  options?: { baseTermExpiry?: number | null }
): Promise<boolean> {
  const bank = batch
    ? batch.banks.get(nom.bankId)
    : await centralBanksCollection(db).findOne({ _id: nom.bankId });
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

  // Assign a staggered expiry so filling multiple seats together never causes
  // the entire board to expire on the same turn.
  const termExpiresAtTurn = computeStaggeredSeatExpiry({
    seatId: nom.seatId,
    board: bank.fomcBoard,
    currentTurn,
    baseTermExpiry: options?.baseTermExpiry ?? null,
  });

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

  if (batch)
    batch.writes.push({ updateOne: { filter: { _id: nom.bankId }, update: { $set: set } } });
  else await centralBanksCollection(db).updateOne({ _id: nom.bankId }, { $set: set });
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
  const gameState = await getGameStateCore();
  const currentTurn = gameState?.currentTurn ?? 1;
  const result: FomcNominationLifecycleResult = {
    nominationsProcessed: 0,
    confirmed: 0,
    rejected: 0,
  };

  // ── A. Catch-up votes on active nominations ────────────────────────────────
  const active = await fomcNominationsCollection(db)
    .find({ status: "active", votingEndsOnTurn: { $gt: currentTurn } })
    .toArray();
  const preloads = await loadNominationTurnPreloads(
    db,
    active.map((nom) => nom.countryId)
  );
  const voteOps = active.flatMap((nom) => {
    const scope = preloads.get(nom.countryId)!;
    return castNppFomcVotes(nom, scope.nppOfficials, scope.nppMap, scope.presidentParty);
  });
  if (voteOps.length > 0) await fomcNominationsCollection(db).bulkWrite(voteOps);

  // ── B. Resolve expired ballots & promote queued pre-expiry successors ─────
  // Query both active closed votes and confirmed_pending_term handoffs in one
  // round trip (confirmed_pending_term rows always have votingEndsOnTurn <= currentTurn).
  const dueRows = await fomcNominationsCollection(db)
    .find({
      status: { $in: ["active", "confirmed_pending_term"] },
      votingEndsOnTurn: { $lte: currentTurn },
    })
    .toArray();
  const pendingTerm = dueRows.filter((nom) => nom.status === "confirmed_pending_term");
  const expired = dueRows.filter((nom) => nom.status !== "confirmed_pending_term");

  const cabinetHolders = await getIncompatibleOfficeHolders(
    db,
    "bank",
    dueRows.flatMap((n) => (n.nomineeCharacterId ? [n.nomineeCharacterId] : []))
  );
  const fedRows = dueRows.filter((nom) => isFedChairCountry(nom.countryId));
  const bankIds = [...new Set(dueRows.map((nom) => nom.bankId))];
  const fedBanks = bankIds.length
    ? await centralBanksCollection(db)
        .find({ _id: { $in: bankIds } })
        .toArray()
    : [];
  const bankById = new Map(fedBanks.map((bank) => [bank._id, bank]));
  const fedChairRows = fedRows.filter((nom) => {
    const bank = bankById.get(nom.bankId);
    return (
      nom.makeChair ||
      nom.chairAppointment != null ||
      bank?.fomcBoard?.some((seat) => seat.seatId === nom.seatId && seat.isChair)
    );
  });
  const candidateIds = fedChairRows.flatMap((nom) =>
    nom.nomineeCharacterId ? [nom.nomineeCharacterId] : []
  );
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
  const candidateUserIds = fedCandidates.flatMap((candidate) =>
    candidate.userId ? [candidate.userId] : []
  );
  const users = candidateUserIds.length
    ? await usersCollection(db)
        .find({ _id: { $in: candidateUserIds } }, { projection: { activeCharacterId: 1 } })
        .toArray()
    : [];
  const activeCharacterByUser = new Map(
    users.map((user) => [user._id.toString(), user.activeCharacterId])
  );
  const fallbackUserIds = candidateUserIds.filter(
    (id) => !activeCharacterByUser.get(id.toString())
  );
  const fallbackCharacters = fallbackUserIds.length
    ? await charactersCollection(db)
        .find({ userId: { $in: fallbackUserIds } }, { projection: { userId: 1 } })
        .toArray()
    : [];
  for (const character of fallbackCharacters) {
    if (!activeCharacterByUser.get(character.userId.toString()))
      activeCharacterByUser.set(character.userId.toString(), character._id);
  }
  const eligibleNpps = await eligibleFedChairNpps(
    db,
    fedChairRows.flatMap((nom) => (nom.nomineeNppId ? [nom.nomineeNppId] : []))
  );
  const bankWrites: AnyBulkWriteOperation<CentralBank>[] = [];
  const rememberBank = (bank: CentralBank, set: Record<string, unknown>) => {
    const cached = bankById.get(bank._id);
    if (cached) Object.assign(cached, set);
  };
  const batch = { banks: bankById, writes: bankWrites };
  const participantIds = dueRows.flatMap((nom) => [
    ...(nom.nomineeCharacterId ? [nom.nomineeCharacterId] : []),
    ...(nom.proposedByPresidentId ? [nom.proposedByPresidentId] : []),
  ]);
  const participants = participantIds.length
    ? await charactersCollection(db)
        .find({ _id: { $in: participantIds } }, { projection: { userId: 1 } })
        .toArray()
    : [];
  const userByCharacter = new Map(
    participants.map((character) => [character._id.toString(), character.userId])
  );
  const tallies = await loadNominationTurnTallies(db, expired);
  const statusWrites: AnyBulkWriteOperation<FomcNomination>[] = [];
  const notifications: NotificationInput[] = [];

  // Promote confirmed pre-expiry successors whose effective turn arrived (or whose seat opened early).
  for (const nom of pendingTerm) {
    const bank = bankById.get(nom.bankId);
    const seat = bank?.fomcBoard?.find((row) => row.seatId === nom.seatId);
    const dueByTurn = typeof nom.effectiveTurn !== "number" || currentTurn >= nom.effectiveTurn;
    const openedEarly = seat != null && seat.occupantType !== "player";
    if (!dueByTurn && !openedEarly) continue;

    const isFedChair =
      isFedChairCountry(nom.countryId) &&
      (nom.makeChair ||
        nom.chairAppointment != null ||
        bank?.fomcBoard?.some((row) => row.seatId === nom.seatId && row.isChair));

    let eligible = Boolean(bank && seat);
    if (eligible && isFedChair) {
      if (
        nomineeSeatedOnBoard(bank?.fomcBoard, nom.nomineeCharacterId, nom.nomineeNppId, nom.seatId)
      ) {
        eligible = false;
      } else if (nom.nomineeCharacterId) {
        const candidate = candidateById.get(nom.nomineeCharacterId.toString());
        const activeId = candidate?.userId
          ? activeCharacterByUser.get(candidate.userId.toString())
          : null;
        eligible =
          !!candidate?.userId &&
          isFedChairCountry(candidate.countryId) &&
          !!activeId?.equals(candidate._id) &&
          !fedExecutives.has(candidate._id.toString()) &&
          !cabinetHolders.has(candidate._id.toString());
      } else if (nom.nomineeNppId) {
        eligible = eligibleNpps.has(nom.nomineeNppId.toString());
      } else {
        eligible = false;
      }
    }

    const installed = eligible
      ? await installConfirmedSeat(db, nom, now, currentTurn, cabinetHolders, rememberBank, batch, {
          baseTermExpiry: nom.effectiveTurn ?? null,
        })
      : false;

    statusWrites.push({
      updateOne: {
        filter: { _id: nom._id, status: "confirmed_pending_term" },
        update: { $set: { status: installed ? "confirmed" : "withdrawn", updatedAt: now } },
      },
    });
    const seatLabel = nom.makeChair ? "Fed Chair" : `FOMC seat ${nom.seatId}`;
    if (installed && nom.occupantType === "player") {
      const userId = userByCharacter.get(nom.nomineeCharacterId?.toString() ?? "") ?? null;
      if (userId) {
        notifications.push({
          userId,
          type: "leadership_appointed",
          title: "FOMC term begun",
          message: `Your term as ${seatLabel} has begun.`,
        });
      }
    } else if (!installed) {
      const nomineeUserId =
        nom.occupantType === "player"
          ? (userByCharacter.get(nom.nomineeCharacterId?.toString() ?? "") ?? null)
          : null;
      if (nomineeUserId) {
        notifications.push({
          userId: nomineeUserId,
          type: "system",
          title: "FOMC appointment withdrawn",
          message: `Your scheduled appointment as ${seatLabel} was withdrawn because you are no longer eligible to take the seat.`,
        });
      }
      const proposerId = userByCharacter.get(nom.proposedByPresidentId?.toString() ?? "") ?? null;
      if (proposerId && (nomineeUserId === null || !proposerId.equals(nomineeUserId))) {
        notifications.push({
          userId: proposerId,
          type: "system",
          title: "FOMC appointment withdrawn",
          message: `${nom.nomineeName} could not take office as ${seatLabel} because they are no longer eligible. The seat is open for a new nomination.`,
        });
      }
    }
  }

  for (const nom of expired) {
    result.nominationsProcessed++;
    const reTally = tallies.get(nom._id.toString())!;
    let passed = didPass(reTally.votesFor, reTally.votesAgainst);
    let awaitingChoice = false;
    let deferredEffectiveTurn: number | null = null;
    const bank = bankById.get(nom.bankId) ?? null;
    const targetSeat = bank?.fomcBoard?.find((row) => row.seatId === nom.seatId) ?? null;
    const isFedChair =
      isFedChairCountry(nom.countryId) &&
      (nom.makeChair ||
        nom.chairAppointment != null ||
        bank?.fomcBoard?.some((seat) => seat.seatId === nom.seatId && seat.isChair));
    if (isFedChair) {
      const seat = bank?.fomcBoard?.find((row) => row.isChair);
      passed = Boolean(
        passed &&
        bank &&
        seat &&
        nom.chairAppointment &&
        sameObjectId(bank.chairNominationId, nom._id) &&
        !nomineeSeatedOnBoard(
          bank.fomcBoard,
          nom.nomineeCharacterId,
          nom.nomineeNppId,
          seat.seatId
        ) &&
        chairSeatEligibleForConfirmedNomination(
          nom.chairAppointment,
          chairAppointmentIdentity(seat)
        )
      );
      if (passed && nom.nomineeCharacterId) {
        const candidate = candidateById.get(nom.nomineeCharacterId.toString());
        const activeId = candidate?.userId
          ? activeCharacterByUser.get(candidate.userId.toString())
          : null;
        passed =
          !!candidate?.userId &&
          isFedChairCountry(candidate.countryId) &&
          !!activeId?.equals(candidate._id) &&
          !fedExecutives.has(candidate._id.toString()) &&
          !cabinetHolders.has(candidate._id.toString());
      } else if (passed && nom.nomineeNppId) {
        passed = eligibleNpps.has(nom.nomineeNppId.toString());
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
      } else if (passed && seat) {
        const schedule = shouldDeferSeatInstallation(seat, currentTurn);
        if (schedule.defer) {
          deferredEffectiveTurn = schedule.effectiveTurn;
        } else {
          passed = await installConfirmedSeat(
            db,
            nom,
            now,
            currentTurn,
            cabinetHolders,
            rememberBank,
            batch
          );
        }
      }
      if (!awaitingChoice && sameObjectId(bank?.chairNominationId, nom._id))
        bankWrites.push({
          updateOne: {
            filter: { _id: nom.bankId, chairNominationId: nom._id },
            update: { $set: { chairNominationId: null } },
          },
        });
    } else if (passed) {
      const schedule = targetSeat
        ? shouldDeferSeatInstallation(targetSeat, currentTurn)
        : { defer: false as const };
      if (schedule.defer) {
        const blockedByCabinet =
          nom.nomineeCharacterId != null &&
          cabinetHolders.has(nom.nomineeCharacterId.toString()) &&
          requiresCabinetIndependence(
            bank?.countryId ?? nom.countryId,
            nom.makeChair || targetSeat?.isChair === true
          );
        if (blockedByCabinet) {
          passed = false;
        } else {
          deferredEffectiveTurn = schedule.effectiveTurn;
        }
      } else {
        passed = await installConfirmedSeat(
          db,
          nom,
          now,
          currentTurn,
          cabinetHolders,
          rememberBank,
          batch
        );
      }
    }
    const seatLabel = nom.makeChair ? "Fed Chair" : `FOMC seat ${nom.seatId}`;

    if (passed) {
      const nextStatus = awaitingChoice
        ? "awaiting_choice"
        : deferredEffectiveTurn != null
          ? "confirmed_pending_term"
          : "confirmed";
      statusWrites.push({
        updateOne: {
          filter: { _id: nom._id, status: "active" },
          update: {
            $set: {
              status: nextStatus,
              ...(deferredEffectiveTurn != null ? { effectiveTurn: deferredEffectiveTurn } : {}),
              confirmedAt: now,
              updatedAt: now,
            },
          },
        },
      });
      result.confirmed++;
      if (nom.occupantType === "player") {
        const userId = userByCharacter.get(nom.nomineeCharacterId?.toString() ?? "") ?? null;
        if (userId) {
          notifications.push({
            userId,
            type: "leadership_appointed",
            title: "Confirmed to the FOMC",
            message: awaitingChoice
              ? `The Senate confirmed you as ${seatLabel}. Visit the central bank to accept or decline within ${CHAIR_ACCEPTANCE_WINDOW_TURNS} turns.`
              : deferredEffectiveTurn != null
                ? `The Senate confirmed you as ${seatLabel}. Your term begins on turn ${deferredEffectiveTurn} when the current term ends.`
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
        nom.occupantType === "player"
          ? (userByCharacter.get(nom.nomineeCharacterId?.toString() ?? "") ?? null)
          : null;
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
      const proposerId = userByCharacter.get(nom.proposedByPresidentId?.toString() ?? "") ?? null;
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
