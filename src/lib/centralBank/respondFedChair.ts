import { isFedChairCountry } from "@/lib/centralBank/rules/fedChair";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { type Db, type ObjectId } from "mongodb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { fomcNominationsCollection } from "@/lib/db/repositories/fomcNominations";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getExecutiveCharacterIds } from "@/lib/elections/executiveOffice";
import { getIncompatibleOfficeHolders } from "@/lib/cabinet/officeCompatibility";
import { installConfirmedSeat } from "@/lib/fomcNominationLifecycle";
import { CHAIR_ACCEPTANCE_WINDOW_TURNS } from "@/lib/turn/centralBankChairSelection";
import {
  chairAppointmentIdentity,
  fenceFedChairTurn,
  sameObjectId,
  nomineeSeatedOnBoard,
} from "./fedChairAdmission";
import { sameChairAppointment } from "./rules/fedChair";

export async function respondFedChair(
  db: Db,
  characterId: ObjectId,
  accept: boolean,
  now: Date,
  currentTurn: number
): Promise<{ ok: boolean; error?: string; vacancy?: boolean }> {
  return withSessionDb(db, async (tx) => {
    if (!(await fenceFedChairTurn(tx, now)))
      return { ok: false, error: "Please try after the turn completes" };
    const banks = centralBanksCollection(tx);
    const bank = await banks.findOne({ _id: "US" });
    const pending = bank?.chairSelectionPending;
    if (
      accept &&
      !pending &&
      bank?.chairCharacterId?.equals(characterId) &&
      bank.fomcBoard?.some((seat) => seat.isChair && seat.characterId?.equals(characterId))
    ) {
      const completed = await fomcNominationsCollection(tx).findOne({
        countryId: "US",
        nomineeCharacterId: characterId,
        status: "confirmed",
        makeChair: true,
      });
      if (completed) return { ok: true };
    }
    if (
      !pending?.fomcNominationId ||
      !pending.characterId.equals(characterId) ||
      !sameObjectId(bank?.chairNominationId, pending.fomcNominationId)
    )
      return { ok: false, error: "No confirmed chair appointment" };
    const state = await gameStateCollection(tx).findOne({ _id: "current" });
    const effectiveTurn = state?.currentTurn ?? currentTurn;
    if (effectiveTurn >= pending.proposedAtTurn + CHAIR_ACCEPTANCE_WINDOW_TURNS)
      return { ok: false, error: "The appointment has expired" };
    const noms = fomcNominationsCollection(tx);
    const nom = await noms.findOne({
      _id: pending.fomcNominationId,
      countryId: "US",
      status: "awaiting_choice",
      nomineeCharacterId: characterId,
    });
    const chair = bank?.fomcBoard?.find((seat) => seat.isChair);
    if (
      !nom?.chairAppointment ||
      !chair ||
      nomineeSeatedOnBoard(bank?.fomcBoard, nom.nomineeCharacterId, nom.nomineeNppId) ||
      !sameChairAppointment(nom.chairAppointment, chairAppointmentIdentity(chair))
    )
      return { ok: false, error: "The chair appointment has changed" };
    if (accept) {
      const character = await charactersCollection(tx).findOne({ _id: characterId });
      const active = character?.userId ? await getCharacterByUserId(tx, character.userId) : null;
      const executives = await getExecutiveCharacterIds(tx, ["US"]);
      const incompatible = await getIncompatibleOfficeHolders(tx, "bank", [characterId]);
      if (
        !character?.userId ||
        !isFedChairCountry(character.countryId) ||
        !active?._id.equals(characterId) ||
        executives.has(characterId.toString()) ||
        incompatible.has(characterId.toString())
      )
        return { ok: false, error: "You are no longer eligible for this appointment" };
      if (!(await installConfirmedSeat(tx, nom, now, effectiveTurn, incompatible)))
        throw new Error("Fed chair installation failed");
    }
    const closed = await noms.updateOne(
      { _id: nom._id, status: "awaiting_choice" },
      { $set: { status: accept ? "confirmed" : "withdrawn", updatedAt: now } }
    );
    if (closed.matchedCount !== 1) throw new Error("Fed chair nomination changed during response");
    const cleared = await banks.updateOne(
      { _id: "US", chairNominationId: nom._id, "chairSelectionPending.fomcNominationId": nom._id },
      { $set: { chairNominationId: null, chairSelectionPending: null, updatedAt: now } }
    );
    if (cleared.matchedCount !== 1)
      throw new Error("Fed chair appointment changed during response");
    return { ok: true, vacancy: !accept };
  });
}
