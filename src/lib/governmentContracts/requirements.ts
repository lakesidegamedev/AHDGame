import type { Db } from "mongodb";
import type { DefenceBoardPostingView } from "@/lib/cabinet/defenceBoardView";
import { listOpenBoardOffers } from "@/lib/db/collections/defenceBoardOffers";
import { BOARD_BASIS_TEXT } from "@/lib/db/types/defenceBoardOffer";
import { offerTurnsLeft } from "@/lib/military/procurementBoard/rules";

/**
 * The requirements a country's defence ministry is currently posting, most urgent first.
 *
 * Shared by the minister's own panel and the public contract board: both read the offers the
 * turn actually wrote, so neither can invent a posting the board is not making, and the clock
 * a supplier sees is the one the withdrawal job will enforce.
 */
export async function loadCountryRequirements(
  db: Db,
  countryId: string,
  currentTurn: number
): Promise<DefenceBoardPostingView[]> {
  return (
    (await listOpenBoardOffers(db, countryId))
      .map((offer) => ({
        _id: offer._id.toString(),
        name: offer.name,
        component: offer.component,
        grade: offer.grade,
        lots: offer.lots,
        pricePerLot: offer.pricePerLot,
        value: offer.pricePerLot * offer.lots,
        basisText: BOARD_BASIS_TEXT[offer.basis],
        urgency: offer.urgency ?? "standard",
        windowTurns: offer.windowTurns,
        note: offer.note,
        postedTurn: offer.postedTurn,
        expiresTurn: offer.expiresTurn,
        turnsLeft: offerTurnsLeft(offer.expiresTurn, currentTurn),
      }))
      // What is about to lapse leads: a posting nobody signed is the one fact on this list a
      // minister or a supplier may want to act on before it is gone.
      .sort((a, b) => a.turnsLeft - b.turnsLeft || b.value - a.value)
  );
}
