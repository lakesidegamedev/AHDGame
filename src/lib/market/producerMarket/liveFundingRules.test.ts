import { describe, expect, it } from "vitest";
import { legsNet } from "@/lib/banking/moneyMove";
import { cashDeltaIsRepresented } from "@/lib/banking/rules/representedCashDelta";
import {
  batchProducerMoves,
  closeTransferMoves,
  fiscalTaxMove,
  floatPoolToHouseholdMoves,
  householdBankDepositMoves,
  householdOpeningMoves,
  householdTransferMoves,
  investmentFundingMoves,
  investmentReturnMoves,
  newHouseholdIncomeMoves,
  publicFundingMoves,
  producerMoveLedgerLegs,
  publicReturnMoves,
  transitionSupportMoves,
} from "./liveFundingRules";

const wallet = { walletId: "pub-us", amountLocal: 50, currencyCode: "USD", localPerAnchor: 1 };

describe("live producer money flows", () => {
  it("mints growth income and the spending power top-up under separate kinds and keys", () => {
    const moves = newHouseholdIncomeMoves("w", 9, [
      { ...wallet, source: "growth" },
      { ...wallet, source: "spendingPower" },
    ]);
    expect(moves.map((m) => m.kind)).toEqual([
      "producer_household_new_income",
      "producer_household_spending_power",
    ]);
    expect(new Set(moves.map((m) => m.key)).size).toBe(2);
    for (const m of moves) expect(m.legs.map((l) => l.kind)).toEqual(["mint", "credit"]);
  });

  it("keys every move by world, turn and party and skips zero amounts", () => {
    const moves = publicFundingMoves("w", 7, [
      { ...wallet, countryId: "us" },
      { ...wallet, countryId: "gb", amountLocal: 0 },
    ]);
    expect(moves.map((m) => m.key)).toEqual(["producer-public-funding:w:7:us"]);
    expect(moves[0].legs.map((l) => l.kind)).toEqual(["mint", "credit"]);
    expect(
      publicReturnMoves("w", 7, [{ ...wallet, countryId: "us" }])[0].legs.map((l) => l.kind)
    ).toEqual(["debit", "burn"]);
  });

  it("keys construction funding apart from public funding for the same country", () => {
    const funding = investmentFundingMoves("w", 7, [
      { ...wallet, walletId: "inv-us", countryId: "us" },
    ]);
    const back = investmentReturnMoves("w", 7, [
      { ...wallet, walletId: "inv-us", countryId: "us", amountLocal: 20 },
    ]);
    expect(funding.map((m) => m.key)).toEqual(["producer-investment-funding:w:7:us"]);
    expect(back.map((m) => m.key)).toEqual(["producer-investment-return:w:7:us"]);
    expect(funding[0].legs.map((l) => l.kind)).toEqual(["mint", "credit"]);
    expect(back[0].legs.map((l) => l.kind)).toEqual(["debit", "burn"]);
    expect(
      investmentFundingMoves("w", 7, [{ ...wallet, countryId: "us", amountLocal: 0 }])
    ).toEqual([]);
  });

  it("seeds households once per world and requires an approval reference", () => {
    const [move] = householdOpeningMoves("w", "owner 2026-10-18", [{ ...wallet, walletId: "hh" }]);
    expect(move.key).toBe("producer-household-opening:w:hh");
    expect(move.turn).toBeUndefined();
    expect(() => householdOpeningMoves("w", " ", [wallet])).toThrow(/approval/);
  });

  it("books each side of a cross-currency close transfer in its own currency", () => {
    const [move] = closeTransferMoves("w", 7, [
      {
        reason: "ai_dividend",
        amountAnchor: 10,
        from: {
          collection: "corporations",
          filter: { _id: "c" },
          path: "liquidCapital",
          id: "c",
          currencyCode: "GBP",
          localPerAnchor: 0.8,
        },
        to: {
          collection: "producerEconomyAccounts",
          filter: { _id: "hh" },
          path: "cash",
          id: "hh",
          currencyCode: "USD",
          localPerAnchor: 1,
        },
      },
    ]);
    expect(move.key).toBe("producer-close:w:7:ai_dividend:c");
    expect(move.legs.map((l) => [l.kind, l.amount])).toEqual([
      ["debit", 8],
      ["credit", 10],
    ]);
    expect(Math.abs(legsNet(move.legs))).toBeLessThan(1e-9);
  });
});

describe("transition support moves", () => {
  it("moves unspent public funding to the sector owner, keyed per sector and turn", () => {
    const side = (id: string, currencyCode: string, localPerAnchor: number) => ({
      collection: "c",
      filter: { _id: id },
      path: "cash",
      id,
      currencyCode,
      localPerAnchor,
    });
    const [move] = transitionSupportMoves("w", 9, [
      {
        payeeKey: "s1",
        amountAnchor: 5,
        from: side("pub", "USD", 1),
        to: side("corp", "GBP", 0.8),
      },
      {
        payeeKey: "s2",
        amountAnchor: 0,
        from: side("pub", "USD", 1),
        to: side("corp", "GBP", 0.8),
      },
    ]);
    expect(move.key).toBe("producer-transition:w:9:s1");
    expect(move.legs.map((l) => [l.kind, l.amount])).toEqual([
      ["debit", 5],
      ["credit", 4],
    ]);
    expect(Math.abs(legsNet(move.legs))).toBeLessThan(1e-9);
  });
});

describe("ledger witness for producer moves", () => {
  it("balances a mint against a named mint account and names wallet and company legs", () => {
    const [mint] = publicFundingMoves("w", 7, [{ ...wallet, countryId: "us" }]);
    const legs = producerMoveLedgerLegs(mint)!;
    expect(legs.map((l) => l.account)).toEqual([
      "mint:producer_public_funding:USD",
      "economy_wallet:pub-us:USD",
    ]);
    expect(legs.reduce((sum, l) => sum + l.anchorAmount, 0)).toBeCloseTo(0);
    const [burn] = publicReturnMoves("w", 7, [{ ...wallet, countryId: "us" }]);
    const burnLegs = producerMoveLedgerLegs(burn)!;
    expect(burnLegs.map((l) => l.account)).toEqual([
      "economy_wallet:pub-us:USD",
      "sink:producer_public_return:USD",
    ]);
    expect(burnLegs.reduce((sum, l) => sum + l.anchorAmount, 0)).toBeCloseTo(0);
  });

  it("batches one kind of per-country move into one deterministic move with the same legs", () => {
    const rows = [
      { ...wallet, countryId: "us" },
      { ...wallet, walletId: "pub-gb", countryId: "gb", currencyCode: "GBP", localPerAnchor: 0.6 },
      { ...wallet, walletId: "pub-jp", countryId: "jp", currencyCode: "JPY", localPerAnchor: 125 },
    ];
    const single = publicFundingMoves("w", 7, rows);
    const [batch] = batchProducerMoves("w", 7, single);
    expect(batchProducerMoves("w", 7, single)[0].key).toBe(batch.key);
    expect(batch.key).toBe("producer_public_funding-batch:w:7");
    expect(batch.record).toEqual({ batchIndependentDebits: true });
    expect(batch.legs).toEqual(single.flatMap((m) => m.legs));
    expect(legsNet(batch.legs)).toBeCloseTo(
      single.reduce((n, m) => n + legsNet(m.legs), 0),
      9
    );
    const witness = producerMoveLedgerLegs(batch)!;
    const singleWitness = single.flatMap((m) => producerMoveLedgerLegs(m)!);
    expect(witness.reduce((n, l) => n + l.anchorAmount, 0)).toBeCloseTo(0, 9);
    expect(witness.map((l) => [l.account, l.amount]).sort()).toEqual(
      singleWitness.map((l) => [l.account, l.amount]).sort()
    );
  });

  it("refuses a batch that repeats an account, mixes kinds or turns, and skips empty input", () => {
    expect(batchProducerMoves("w", 7, [])).toEqual([]);
    const dup = publicReturnMoves("w", 7, [
      { ...wallet, countryId: "us" },
      { ...wallet, countryId: "gb" },
    ]);
    expect(() => batchProducerMoves("w", 7, dup)).toThrow(/repeats account/);
    const mixed = [
      ...publicFundingMoves("w", 7, [{ ...wallet, countryId: "us" }]),
      ...investmentFundingMoves("w", 7, [{ ...wallet, walletId: "inv-us", countryId: "us" }]),
    ];
    expect(() => batchProducerMoves("w", 7, mixed)).toThrow(/Cannot batch/);
    expect(() =>
      batchProducerMoves("w", 8, publicFundingMoves("w", 7, [{ ...wallet, countryId: "us" }]))
    ).toThrow(/turn 7/);
  });
});

describe("household transfer moves", () => {
  it("mint into one wallet each, balance in the ledger, and batch into one move", () => {
    const rows = [
      { walletId: "hh-a", amountLocal: 30, currencyCode: "USD", localPerAnchor: 1 },
      { walletId: "hh-b", amountLocal: 0, currencyCode: "USD", localPerAnchor: 1 },
      { walletId: "hh-c", amountLocal: 20, currencyCode: "USD", localPerAnchor: 1 },
    ];
    const moves = householdTransferMoves("w", 7, rows);
    expect(moves.map((m) => m.key)).toEqual([
      "producer-household-transfer:w:7:hh-a",
      "producer-household-transfer:w:7:hh-c",
    ]);
    for (const move of moves) {
      expect(legsNet(move.legs)).toBeCloseTo(0, 12);
      const ledger = producerMoveLedgerLegs(move)!;
      expect(ledger.reduce((sum, leg) => sum + leg.anchorAmount, 0)).toBeCloseTo(0, 12);
    }
    const batch = batchProducerMoves("w", 7, moves);
    expect(batch).toHaveLength(1);
    expect(batch[0].kind).toBe("producer_household_transfer");
  });
});

describe("fiscal scale tax move", () => {
  it("keeps retries idempotent without colliding when a world resets its turn counter", () => {
    const input = {
      turn: 9,
      countryId: "US",
      budgetId: "budget-us",
      currencyCode: "USD",
      localPerAnchor: 1,
      byPayer: [{ id: "households", amount: 4 }],
    };
    const original = fiscalTaxMove({ ...input, worldEpoch: "world-a" })!;
    const replay = fiscalTaxMove({ ...input, worldEpoch: "world-a" })!;
    const reset = fiscalTaxMove({ ...input, worldEpoch: "world-b" })!;
    expect(replay.key).toBe(original.key);
    expect(reset.key).not.toBe(original.key);
  });
  it("debits each wallet once into the Treasury and lands the debits as one batch", () => {
    const move = fiscalTaxMove({
      worldEpoch: "world-a",
      turn: 9,
      countryId: "US",
      budgetId: "budget-us",
      currencyCode: "USD",
      localPerAnchor: 1,
      byPayer: [
        { id: "hh-1", amount: 4 },
        { id: "hh-2", amount: 0 },
        { id: "hh-3", amount: 6 },
      ],
    })!;
    expect(move.record).toEqual({ batchIndependentDebits: true });
    expect(move.legs.map((leg) => [leg.kind, leg.filter?._id, leg.amount])).toEqual([
      ["debit", "hh-1", 4],
      ["debit", "hh-3", 6],
      ["credit", "budget-us", 10],
    ]);
    expect(legsNet(move.legs)).toBeCloseTo(0);
  });

  it("transfers public-float bond coupons and equity dividends with guarded pool debits and balanced ledger legs", () => {
    const moves = floatPoolToHouseholdMoves("w", 12, [
      {
        poolKind: "bond",
        currencyCode: "USD",
        localPerAnchor: 1,
        totalDebitLocal: 100,
        credits: [
          { walletId: "hh-ca", amountLocal: 60 },
          { walletId: "hh-tx", amountLocal: 40 },
        ],
      },
      {
        poolKind: "equity",
        currencyCode: "USD",
        localPerAnchor: 1,
        totalDebitLocal: 50,
        credits: [{ walletId: "hh-ca", amountLocal: 50 }],
      },
    ]);
    expect(moves).toHaveLength(2);
    const [bondMove, equityMove] = moves;
    expect(legsNet(bondMove!.legs)).toBeCloseTo(0);
    expect(bondMove!.legs[0]).toMatchObject({
      kind: "debit",
      collection: "bondMarketPools",
      filter: { _id: "USD", cashLocal: { $gte: 100 } },
      path: "cashLocal",
      inc: { "lifetime.householdPayoutOut": 100 },
    });
    const bondLedger = producerMoveLedgerLegs(bondMove!);
    expect(bondLedger?.map((l) => [l.account, l.amount])).toEqual([
      ["bond_pool:USD:USD", -100],
      ["economy_wallet:hh-ca:USD", 60],
      ["economy_wallet:hh-tx:USD", 40],
    ]);

    expect(legsNet(equityMove!.legs)).toBeCloseTo(0);
    expect(equityMove!.legs[0]).toMatchObject({
      kind: "debit",
      collection: "equityMarketPools",
      filter: { _id: "USD", cashLocal: { $gte: 50 } },
      path: "cashLocal",
      inc: { "lifetime.householdPayoutOut": 50 },
    });
    const equityLedger = producerMoveLedgerLegs(equityMove!);
    expect(equityLedger).toHaveLength(2);
    expect(equityLedger?.[1]?.account).toBe("economy_wallet:hh-ca:USD");
    expect(equityLedger?.[1]?.amount).toBe(50);
  });

  it.each([-1, 1])(
    "quotes household bank transfers against the pool precision, direction=%s",
    (direction) => {
      const pool = 750_000_000_000_000;
      const [move] = householdBankDepositMoves("w", 15, [
        {
          walletId: "hh-ca",
          stateId: "US_CA",
          centralBankId: "US",
          currencyCode: "USD",
          localPerAnchor: 1,
          netDepositLocal: direction * 6_437.49,
          centralBankCashLocal: pool,
        },
      ]);
      expect(move).toBeDefined();
      const bankLeg = move?.legs.find((leg) => leg.collection === "centralBanks");
      expect(bankLeg?.amount).toBe(6_437.25);
      expect(cashDeltaIsRepresented(pool, direction * Number(bankLeg?.amount))).toBe(true);
      expect(legsNet(move!.legs)).toBe(0);
    }
  );

  it("creates guarded double-entry bank deposit and withdrawal moves between household wallets and centralBanks.externalBroadMoney", () => {
    const moves = householdBankDepositMoves("w", 15, [
      {
        walletId: "hh-ca",
        stateId: "US_CA",
        centralBankId: "cb-US",
        currencyCode: "USD",
        localPerAnchor: 1,
        netDepositLocal: 120,
      },
      {
        walletId: "hh-tx",
        stateId: "US_TX",
        centralBankId: "cb-US",
        currencyCode: "USD",
        localPerAnchor: 1,
        netDepositLocal: -45,
      },
    ]);
    expect(moves).toHaveLength(2);
    const [dep, wdr] = moves;
    expect(legsNet(dep!.legs)).toBeCloseTo(0);
    expect(dep!.legs[0]).toMatchObject({
      kind: "debit",
      collection: "producerEconomyAccounts",
      filter: { _id: "hh-ca", cash: { $gte: 120 } },
    });
    expect(dep!.legs[1]).toMatchObject({
      kind: "credit",
      collection: "centralBanks",
      filter: { _id: "cb-US" },
      path: "externalBroadMoney",
    });
    expect(producerMoveLedgerLegs(dep!)?.map((l) => [l.account, l.amount])).toEqual([
      ["economy_wallet:hh-ca:USD", -120],
      ["external_deposits:cb-US:USD", 120],
    ]);

    expect(legsNet(wdr!.legs)).toBeCloseTo(0);
    expect(wdr!.legs[0]).toMatchObject({
      kind: "debit",
      collection: "centralBanks",
      filter: { _id: "cb-US", externalBroadMoney: { $gte: 45 } },
      path: "externalBroadMoney",
    });
    expect(producerMoveLedgerLegs(wdr!)?.map((l) => [l.account, l.amount])).toEqual([
      ["external_deposits:cb-US:USD", -45],
      ["economy_wallet:hh-tx:USD", 45],
    ]);
  });
});
