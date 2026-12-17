import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import type { BankLoan } from "@/lib/db/types/bank";
import { loadBankPassLocksAndDepositors } from "@/lib/turn/bankingPassLocks";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { loanServiceTransition } from "../rules/loanServicing";

it.skipIf(!REAL_MONGO_ENABLED)(
  "preserves named loan decisions and collateral under the servicing projection",
  async () => {
    const mongo = await startIsolatedMongod("ahd-loan-reads-");
    try {
      const { db } = mongo;
      const bank = new ObjectId();
      const base: BankLoan = {
        _id: new ObjectId(),
        bankCorporationId: bank,
        currency: "USD",
        borrowerType: "character",
        borrowerId: new ObjectId(),
        principal: 2000,
        outstanding: 1000,
        ratePercent: 6,
        originatedTurn: 10,
        termTurns: 10,
        lastProcessedTurn: 19,
        status: "current",
      };
      const collateral = {
        sectorId: new ObjectId(),
        claimId: "build",
        quotedCostLocal: 500,
        constructionCostLocal: 450,
      };
      const rows: BankLoan[] = [
        base,
        { ...base, _id: new ObjectId(), sbaLine: true, sbaDue: 5, charteredTurn: 9 },
        {
          ...base,
          _id: new ObjectId(),
          charteredTurn: 7,
          borrowerType: "corporation",
          borrowerId: new ObjectId(),
          status: "arrears",
          arrearsTurns: 6,
          unpaidInterest: 92,
          constructionCollateral: collateral,
          constructionSettlementOwner: "previous",
        },
      ];
      await db
        .collection("bankLoans")
        .insertMany(rows.map((loan) => ({ ...loan, settledKeys: ["old"] })));
      const input = await loadBankPassLocksAndDepositors(db, 20, [
        { corp: { _id: bank }, charter: { currency: "USD" } },
      ]);
      const loaded = input.namedLoansByBank.get(String(bank))!;
      expect(loaded).toHaveLength(rows.length);
      for (const loan of loaded) {
        const full = rows.find((row) => row._id.equals(loan._id))!;
        expect(loan).not.toHaveProperty("settledKeys");
        expect(loan.constructionSettlementOwner).toBe(full.constructionSettlementOwner);
        for (const borrowerAvailable of [0, 100, 3000]) {
          const decide = (row: BankLoan) =>
            loanServiceTransition({
              loan: row,
              turn: 20,
              borrowerAvailable,
              bankId: String(bank),
              creditTarget: {
                collection: "corporations",
                filter: { _id: bank },
                path: "liquidCapital",
                note: "payment",
              },
            });
          expect(decide(loan)).toStrictEqual(decide(full));
        }
      }
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  30000
);
