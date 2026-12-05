import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { DefenseLineSource } from "@/lib/turn/defenseEnvelope";

/** A budget projection wide enough to price the board, not just to resolve the defence line. */
export type BoardBudget = DefenseLineSource & { militaryPriceBaselineGdp?: number | null };
import { resolveDefenseLineFrom } from "@/lib/turn/defenseEnvelope";
import { militaryPriceAnchor } from "@/lib/military/procurement";
import { lotPrice } from "@/lib/military/arsenal";
import { defenceContractLotCaps } from "@/lib/military/defenceContractLimits";
import {
  defenceBoardOffersCollection,
  expireBoardOffers,
  listOpenBoardOffersForCountries,
} from "@/lib/db/collections/defenceBoardOffers";
import { nationalArsenalsCollection } from "@/lib/db/collections/nationalArsenal";
import { defenceContractsCollection } from "@/lib/db/repositories/defenceContracts";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import type { NationalArsenal } from "@/lib/db/types/nationalArsenal";
import { EMPTY_ARSENAL_STOCK } from "@/lib/db/types/nationalArsenal";
import {
  BOARD_OFFER_LIFETIME_TURNS,
  arsenalReadiness,
  boardBasePrice,
  arsenalTargetLots,
  boardLateFee,
  emptyBoardArsenal,
  generateBoardOffers,
  lateTurns,
  perDomainTarget,
  type BoardLiquidity,
} from "@/lib/military/procurementBoard/rules";
import type { DefenceBoardOffer } from "@/lib/db/types/defenceBoardOffer";
import { applyMoneyMove } from "@/lib/banking/moneyMove";
import { getGameConfigCollection } from "@/lib/db/collections/gameConfig";

/**
 * Turn shell for the defence requirements board.
 *
 * Reads are batched across every country in the sweep: one arsenal read, one open-offer
 * read and one write, rather than three per country. Everything that decides WHAT is
 * posted lives in `rules.ts`; this module only loads, persists and prunes.
 */

/**
 * The anchored TENDER price a country's board is sized from.
 *
 * A posting quotes `BOARD_PRICE_SHARE` of it, so everything that turns the defence line into
 * lots (the reserve target, the procurement window) converts through `boardBasePrice` and
 * never through this figure.
 */
export function boardPricePerLot(budget: BoardBudget | null, countryId: string): number {
  const anchor = militaryPriceAnchor(budget?.gdp ?? null, budget?.militaryPriceBaselineGdp ?? null);
  return lotPrice(countryId, anchor) ?? 0;
}

export interface BoardRefreshResult {
  expired: number;
  posted: number;
}

/**
 * Collect late fees on posted orders that finished past their deadline.
 *
 * Charged once, after the fact, from the supplier to the appropriation it was paid from.
 * A fee the supplier cannot cover is written down as unpaid rather than retried forever:
 * the order is already closed, and an unfunded invoice would otherwise be rescanned every
 * turn for the rest of the world.
 */
export async function settleBoardLateFees(db: Db, turn: number): Promise<number> {
  const contracts = await defenceContractsCollection(db)
    .find({
      status: "complete",
      boardOfferId: { $exists: true },
      dueTurn: { $exists: true },
      completedTurn: { $exists: true },
      lateFeeSettled: { $ne: true },
    })
    .toArray();
  if (contracts.length === 0) return 0;

  const corpIds = [...new Set(contracts.map((c) => c.corporationId.toString()))];
  const corps = await corporationsCollection<{ _id: ObjectId; name?: string }>(db)
    .find({ _id: { $in: corpIds.map((id) => new ObjectId(id)) } }, { projection: { name: 1 } })
    .toArray();
  const corpById = new Map(corps.map((c) => [c._id.toString(), c]));

  let charged = 0;
  // Every contract's settlement is collected and written once. The money move below is
  // necessarily per contract (each has its own replay key), but the bookkeeping is not.
  const settlements: Array<{
    updateOne: {
      filter: { _id: ObjectId };
      update: { $set: Record<string, unknown> };
    };
  }> = [];
  for (const contract of contracts) {
    const late = lateTurns(contract.completedTurn ?? 0, contract.dueTurn ?? 0);
    const fee = boardLateFee(contract.lotsOrdered * contract.pricePerLot, late);
    if (fee <= 0) {
      settlements.push({
        updateOne: { filter: { _id: contract._id }, update: { $set: { lateFeeSettled: true } } },
      });
      continue;
    }

    const corp = corpById.get(contract.corporationId.toString());
    const move = corp
      ? await applyMoneyMove(db, {
          key: `defence-board-late:${contract._id.toString()}`,
          kind: "defence_board_late_fee",
          turn,
          legs: [
            {
              kind: "debit" as const,
              amount: fee,
              collection: "corporations",
              filter: { _id: corp._id },
              path: "liquidCapital",
              note: "supplier pays the late fee on a missed defence delivery deadline",
            },
            {
              kind: "credit" as const,
              amount: fee,
              collection: "federalBudget",
              filter: { countryId: contract.countryId },
              path: "defenseAppropriation.balance",
              note: `${contract.countryId} recovers a late defence delivery fee`,
            },
          ],
        }).catch(() => null)
      : null;

    const paid = move?.status === "applied" || move?.status === "replayed";
    if (paid) charged++;
    settlements.push({
      updateOne: {
        filter: { _id: contract._id },
        update: { $set: { lateFee: fee, lateFeePaid: paid, lateFeeSettled: true } },
      },
    });
  }
  if (settlements.length > 0) {
    await defenceContractsCollection(db).bulkWrite(settlements, { ordered: false });
  }
  return charged;
}

/** What the unmet reserve costs one country's army. */
export interface BoardReadiness {
  suppression: number;
  missingLots: number;
  targetLots: number;
}

/**
 * The rollout gate.
 *
 * Absent means on: the board is a standing procurement rule, and a world that never chose a
 * value is one seeded before the key existed, so it would otherwise never get a board at
 * all. An operator silences it with an explicit 0.
 */
export async function defenceBoardEnabled(db: Db): Promise<boolean> {
  const config = await (
    await getGameConfigCollection(db)
  ).findOne({ _id: "default" }, { projection: { defenceBoardStage: 1 } });
  return (config?.defenceBoardStage ?? 1) >= 1;
}

/**
 * Every listed country's store in ONE read.
 *
 * Both the board postings and the readiness debuff price the same arsenal, so the turn
 * reads it once and hands the map to both. Absent documents read as an empty store.
 */
export async function loadBoardArsenals(
  db: Db,
  countryIds: readonly string[]
): Promise<Map<string, NationalArsenal>> {
  const map = new Map<string, NationalArsenal>();
  if (countryIds.length === 0) return map;
  const stored = await nationalArsenalsCollection(db)
    .find({ countryId: { $in: countryIds as CountryId[] } })
    .toArray();
  for (const doc of stored) {
    map.set(doc.countryId, {
      ...doc,
      stock: { ...EMPTY_ARSENAL_STOCK, ...doc.stock },
      grade: { ...EMPTY_ARSENAL_STOCK, ...doc.grade },
    });
  }
  return map;
}

/**
 * What each country's shortfall costs its army, measured against the same reserve target
 * the board buys toward. Pure arithmetic over data the phase already holds.
 */
export function boardReadinessFor(input: {
  countryIds: readonly string[];
  budgetByCountry: ReadonlyMap<string, BoardBudget>;
  arsenalByCountry: ReadonlyMap<string, NationalArsenal>;
  eraMaxGrade: number;
  liquidityByCountry?: ReadonlyMap<string, BoardLiquidity>;
}): Map<string, BoardReadiness> {
  const out = new Map<string, BoardReadiness>();
  for (const countryId of input.countryIds) {
    const budget = input.budgetByCountry.get(countryId) ?? null;
    const pricePerLot = boardBasePrice(
      boardPricePerLot(budget, countryId),
      input.liquidityByCountry?.get(countryId) ?? null
    );
    if (!(pricePerLot > 0)) continue;
    const target = perDomainTarget(arsenalTargetLots(resolveDefenseLineFrom(budget), pricePerLot));
    const readiness = arsenalReadiness({
      arsenal: input.arsenalByCountry.get(countryId) ?? emptyBoardArsenal(),
      targetPerDomain: target,
      eraMaxGrade: input.eraMaxGrade,
    });
    out.set(countryId, {
      suppression: readiness.suppression,
      missingLots: readiness.missingLots,
      targetLots: readiness.targetLots,
    });
  }
  return out;
}

/**
 * Refresh every listed country's board: withdraw stale postings, then post this turn's
 * requirements against each country's arsenal.
 *
 * The budgets, the store and the rollout gate are all read once by the caller: this runs
 * for every country in one turn, so anything re-read here is an N+1. Re-reading them
 * would be one identical query per country per turn.
 */
export async function refreshDefenceBoards(
  db: Db,
  input: {
    countryIds: readonly string[];
    turn: number;
    year: number;
    eraMaxGrade: number;
    budgetByCountry: ReadonlyMap<string, BoardBudget>;
    /** False leaves a running world's procurement byte-for-byte unchanged. */
    enabled: boolean;
    arsenalByCountry: ReadonlyMap<string, NationalArsenal>;
    liquidityByCountry?: ReadonlyMap<string, BoardLiquidity>;
  }
): Promise<BoardRefreshResult> {
  if (input.countryIds.length === 0 || !input.enabled) return { expired: 0, posted: 0 };

  const expired = await expireBoardOffers(db, input.turn);
  const open = await listOpenBoardOffersForCountries(db, input.countryIds);

  const openByCountry = new Map<string, DefenceBoardOffer[]>();
  for (const offer of open) {
    const list = openByCountry.get(offer.countryId) ?? [];
    list.push(offer);
    openByCountry.set(offer.countryId, list);
  }

  const docs: DefenceBoardOffer[] = [];
  input.countryIds.forEach((countryId) => {
    const budget = input.budgetByCountry.get(countryId) ?? null;
    const pricePerLot = boardPricePerLot(budget, countryId);
    if (!(pricePerLot > 0)) return;

    const defenceLine = resolveDefenseLineFrom(budget);
    const liquidity = input.liquidityByCountry?.get(countryId) ?? null;
    const boardPrice = boardBasePrice(pricePerLot, liquidity);
    if (!(boardPrice > 0)) return;
    const target = perDomainTarget(arsenalTargetLots(defenceLine, boardPrice));
    if (target <= 0) return;

    const existing = openByCountry.get(countryId) ?? [];
    const windowLots = defenceContractLotCaps(defenceLine, boardPrice).countryLots;
    const outstandingLots = existing.reduce((sum, o) => sum + o.lots, 0);

    const drafts = generateBoardOffers({
      countryId,
      turn: input.turn,
      year: input.year,
      eraMaxGrade: input.eraMaxGrade,
      anchorPrice: pricePerLot,
      liquidity,
      defenceLine,
      arsenal: input.arsenalByCountry.get(countryId) ?? emptyBoardArsenal(),
      openCount: existing.length,
      outstandingLots,
      windowLots,
    });

    for (const draft of drafts) {
      docs.push({
        _id: new ObjectId(),
        countryId: countryId as CountryId,
        programmeId: draft.programmeId,
        name: draft.name,
        component: draft.component,
        grade: draft.grade,
        lots: draft.lots,
        pricePerLot: draft.pricePerLot,
        windowTurns: draft.windowTurns,
        minStanding: draft.minStanding,
        basis: draft.basis,
        urgency: draft.urgency,
        note: draft.note,
        postedTurn: input.turn,
        expiresTurn: input.turn + BOARD_OFFER_LIFETIME_TURNS,
        status: "open",
      });
    }
  });

  if (docs.length > 0) {
    // One write regardless of how many countries and postings.
    await defenceBoardOffersCollection(db).insertMany(docs, { ordered: false });
  }
  return { expired, posted: docs.length };
}
