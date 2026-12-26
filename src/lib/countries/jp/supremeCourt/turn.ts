import type { AnyBulkWriteOperation, Db } from "mongodb";
import { getFullSimulationCountryIds } from "@/lib/country/countryTier";
import { syncFederalBudgetSpending } from "@/lib/budget/spending";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { japanSupremeCourtCollection } from "@/lib/db/repositories/japanSupremeCourt";
import { ministerialOrdersCollection } from "@/lib/db/repositories/ministerialOrders";
import { withSessionDb } from "@/lib/db/sessionDb";
import { seededRoll } from "@/lib/events/substrate/rng";
import { resolveMinisterialOrderExpiresTurn } from "@/lib/cabinet/ministerialOrderLifecycle";
import {
  JAPAN_COURT_COUNTRY,
  japanCourtBench,
  japanReviewableLaws,
  japanReviewableOrders,
} from "./commands";
import { JAPAN_JUSTICE_SEATS, japanCourtVerdict } from "./rules";
import type { JapanCourtCase } from "./types";

export async function resolveJapanCourtTurn(db: Db, currentTurn: number, now: Date) {
  const pending = { kind: "case", status: "open", closesTurn: { $lte: currentTurn } } as const;
  if (
    !(await japanSupremeCourtCollection<JapanCourtCase>(db).findOne(pending, {
      projection: { _id: 1 },
    }))
  )
    return 0;
  if (!(await getFullSimulationCountryIds(db)).includes(JAPAN_COURT_COUNTRY)) return 0;

  return withSessionDb(db, async (db) => {
    const cases = japanSupremeCourtCollection<JapanCourtCase>(db);
    const [due, bench] = await Promise.all([cases.find(pending).toArray(), japanCourtBench(db)]);
    const judges = Object.values(bench?.members ?? {}).map(({ characterId }) => characterId);
    const [eligible, activeLaws, activeOrders] = await Promise.all([
      charactersCollection(db)
        .find(
          { _id: { $in: judges }, countryId: JAPAN_COURT_COUNTRY, currentOffice: null },
          { projection: { _id: 1 } }
        )
        .toArray(),
      enactedLawsCollection(db)
        .find(
          {
            ...japanReviewableLaws,
            _id: { $in: due.filter((row) => row.targetKind === "law").map((row) => row.targetId) },
          },
          { projection: { _id: 1 } }
        )
        .toArray(),
      ministerialOrdersCollection(db)
        .find(
          {
            ...japanReviewableOrders,
            _id: {
              $in: due.filter((row) => row.targetKind === "order").map((row) => row.targetId),
            },
          },
          { projection: { _id: 1, active: 1, expiresTurn: 1, issuedTurn: 1, duration: 1 } }
        )
        .toArray(),
    ]);
    const eligibleJudges = new Set(eligible.map(({ _id }) => _id.toHexString()));
    const laws = new Set(activeLaws.map(({ _id }) => _id.toHexString()));
    const orders = new Map(activeOrders.map((row) => [row._id.toHexString(), row]));
    const vacatedLaws = [];
    const vacatedOrders = [];
    const rulings: AnyBulkWriteOperation<JapanCourtCase>[] = [];
    for (const appeal of due) {
      const target = appeal.targetId.toHexString();
      const order = orders.get(target);
      const reviewable =
        appeal.targetKind === "law"
          ? laws.has(target)
          : order !== undefined && resolveMinisterialOrderExpiresTurn(order) > currentTurn;
      let judgment: NonNullable<JapanCourtCase["result"]> = { judgment: "moot" };
      if (reviewable) {
        const votes = Array.from({ length: JAPAN_JUSTICE_SEATS }, (_, index) => {
          const seat = String(index + 1);
          const judge = bench?.members[seat];
          if (!judge || !eligibleJudges.has(judge.characterId.toHexString())) {
            return seededRoll(appeal._id, 0, "japan-court", seat) < 40 ? "vacate" : "uphold";
          }
          if (judge.characterId.equals(appeal.filedBy)) return null;
          const voted = appeal.votes?.[seat];
          return voted?.characterId.equals(judge.characterId) ? voted.vote : null;
        });
        judgment = japanCourtVerdict(votes);
        if (judgment.judgment === "vacated") {
          if (appeal.targetKind === "law") vacatedLaws.push(appeal.targetId);
          else vacatedOrders.push(appeal.targetId);
        }
      }
      rulings.push({
        updateOne: {
          filter: { _id: appeal._id, status: "open" },
          update: {
            $set: { status: "decided", result: judgment, decidedTurn: currentTurn },
          },
        },
      });
    }
    if (vacatedLaws.length) {
      await enactedLawsCollection(db).updateMany(
        { ...japanReviewableLaws, _id: { $in: vacatedLaws } },
        { $set: { repealedAt: now } }
      );
      await syncFederalBudgetSpending(db, JAPAN_COURT_COUNTRY);
    }
    if (vacatedOrders.length)
      await ministerialOrdersCollection(db).updateMany(
        { ...japanReviewableOrders, _id: { $in: vacatedOrders } },
        { $set: { active: false } }
      );
    if (rulings.length) await cases.bulkWrite(rulings);
    return rulings.length;
  });
}
