import type { Db } from "mongodb";
import { antitrustCourtCasesCollection } from "@/lib/db/repositories/antitrustCourtCases";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { logger } from "@/lib/observability/logger";
import { tallyAntitrustCourtVote } from "./rules/vote";
import type { AntitrustCourtCase } from "./types";

async function enforceAntitrustHolding(
  db: Db,
  order: AntitrustCourtCase,
  turn: number,
  now: Date,
  rates: ReadonlyMap<CurrencyCode, number>,
  forexEnabled: boolean
) {
  return withAtomicResult(db, async (tx) => {
    const cases = antitrustCourtCasesCollection(tx);
    if (!(await cases.findOne({ _id: order._id, status: "ordered" }))) return { ok: true };
    const corporations = corporationsCollection(tx);
    const respondent = await corporations.findOne({ _id: order.respondentId });
    const target = await corporations.findOne({ _id: order.targetId });
    let sharesDivested = 0;
    if (respondent && target) {
      const [{ cleanupShareMarketActivityForHolding }, { executeForcedDivestiture }] =
        await Promise.all([
          import("@/lib/corporations/cleanupShareMarketActivity"),
          import("@/lib/mechanicalLaws/forcedDivestiture"),
        ]);
      await cleanupShareMarketActivityForHolding(tx, respondent._id, target._id, now, forexEnabled);
      const sale = await executeForcedDivestiture(tx, {
        target,
        parent: respondent,
        exchangeRatesByCurrency: rates,
        turn,
        now,
        courtCaseId: order._id,
      });
      if (sale.status === "sold") sharesDivested = sale.shares;
      else if (sale.status !== "noControl") return { ok: false };
    }
    const saved = await cases.updateOne(
      { _id: order._id, status: "ordered" },
      { $set: { status: "enforced", enforcedTurn: turn, sharesDivested, updatedAt: now } }
    );
    if (saved.matchedCount !== 1) throw new Error("The antitrust order changed during settlement.");
    return { ok: true };
  });
}

/** Run after judicial tenure changes so only the current bench decides a case. */
export async function processAntitrustCourtCases(db: Db, turn: number, now: Date) {
  const cases = antitrustCourtCasesCollection(db);
  const due = await cases.find({ status: "pending", decideByTurn: { $lte: turn } }).toArray();
  if (due.length) {
    const seats = await supremeCourtSeatsCollection(db).find({ countryId: "US" }).toArray();
    const voters = seats
      .filter((seat) => seat.justiceMode != null)
      .map((seat) => ({
        seatNumber: seat.seatNumber,
        characterId: seat.justiceCharacterId?.toHexString(),
        tenureId: seat.seatedAt?.toISOString(),
        economicLean: seat.economicLean,
        automated: seat.justiceMode === "npp" || seat.justiceMode === "historical",
      }));
    await cases.bulkWrite(
      due.map((item) => {
        const ballots = Object.entries(item.votes).map(([seat, ballot]) => ({
          seatNumber: Number(seat),
          characterId: ballot.characterId.toHexString(),
          tenureId: ballot.tenureId,
          vote: ballot.vote,
        }));
        const { order, dismiss, outcome } = tallyAntitrustCourtVote(voters, ballots);
        return {
          updateOne: {
            filter: { _id: item._id, status: "pending" as const },
            update: {
              $set: {
                status: outcome === "order" ? ("ordered" as const) : ("dismissed" as const),
                decidedTurn: turn,
                updatedAt: now,
                tally: { order, dismiss },
              },
            },
          },
        };
      })
    );
  }
  const orders = await cases.find({ status: "ordered" }).sort({ decideByTurn: 1 }).toArray();
  if (!orders.length) return;
  const [{ loadFxRatesByCurrency }, { isForexEnabled }] = await Promise.all([
    import("@/lib/currency/corporationCapital"),
    import("@/lib/currency/featureFlag"),
  ]);
  const [rates, forexEnabled] = await Promise.all([loadFxRatesByCurrency(db), isForexEnabled()]);
  for (const order of orders) {
    try {
      await enforceAntitrustHolding(db, order, turn, now, rates, forexEnabled);
    } catch (error) {
      logger.error("scotusAntitrust", "Court divestiture will retry", error, {
        caseId: order._id.toHexString(),
      });
    }
  }
}
