import { describe, expect, it, vi } from "vitest";
import { applyMoneyMove } from "@/lib/banking/moneyMove";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import {
  conservedHouseholdSpendingPowerMoves,
  floatPoolToHouseholdMoves,
  PRODUCER_ACCOUNTS,
} from "@/lib/market/producerMarket/liveFundingRules";
import {
  confirmedSpendingPowerTransfersAnchor,
  settleConservedSpendingPowerMoves,
} from "./demandScaleRampTurn";
import { recoverFloatPayoutMoves } from "./fundingRetryReconcile";
import { producerMoveApplier } from "./producerMoveApplier";

vi.mock("@/lib/db/transactionSupport", () => ({
  assertTransactionSupportAtBoot: vi.fn(async () => true),
}));

const world = "world";
const turn = 3;

const cases = [
  {
    label: "conserved spending power",
    collection: "centralBanks",
    id: "US",
    balance: "externalBroadMoney",
    options: { conservedSpendingPowerBatchWorldEpoch: world },
    quote: (member: string, walletId: string, amountLocal: number) =>
      conservedHouseholdSpendingPowerMoves(world, turn, [
        {
          countryId: member,
          centralBankId: "US",
          currencyCode: "USD",
          localPerAnchor: 1,
          centralBankCashLocal: 100,
          credits: [{ walletId, amountLocal }],
        },
      ])[0],
  },
  ...(["equity", "bond"] as const).map((poolKind) => ({
    label: `${poolKind} float payout`,
    collection: `${poolKind}MarketPools`,
    id: "USD",
    balance: "cashLocal",
    options: { floatPayoutBatchWorldEpoch: world },
    quote: (member: string, walletId: string, amountLocal: number) => {
      const [move] = floatPoolToHouseholdMoves(world, turn, [
        {
          poolKind,
          currencyCode: "USD",
          localPerAnchor: 1,
          totalDebitLocal: amountLocal,
          credits: [{ walletId, amountLocal }],
        },
      ]);
      return { ...move, key: `${move.key}:${member}` };
    },
  })),
];

function fixture(test: (typeof cases)[number], wallets = ["a", "b"]) {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed(test.collection, [{ _id: test.id, [test.balance]: 100 }]);
  memory.seed(
    PRODUCER_ACCOUNTS,
    wallets.map((_id) => ({ _id, cash: 0 }))
  );
  const balances = () => ({
    pool: memory.collection(test.collection).docs[0][test.balance],
    lifetime: memory.collection(test.collection).docs[0].lifetime,
    wallets: memory.collection(PRODUCER_ACCOUNTS).docs.map((row) => row.cash),
  });
  const journals = () => memory.collection("bankMoneyMoves").docs;
  const ledger = () => memory.collection("ledgerEntries").docs;
  return { db, memory, balances, journals, ledger };
}

describe.each(cases)("$label batches", (test) => {
  it("matches individual settlements and writes one balanced batch", async () => {
    const individual = fixture(test);
    const batched = fixture(test);
    const moves = [test.quote("US", "a", 12.25), test.quote("other", "b", 7.5)];
    for (const move of moves) {
      expect((await applyMoneyMove(individual.db, move)).status).toBe("applied");
    }
    const onApplied = vi.fn();
    const apply = producerMoveApplier(batched.db, turn);
    await apply([...moves].reverse(), { ...test.options, onApplied });

    expect(batched.balances()).toEqual(individual.balances());
    expect(onApplied.mock.calls.map(([move]) => move.key).sort()).toEqual(
      moves.map((move) => move.key).sort()
    );
    expect(batched.journals()).toEqual([
      expect.objectContaining({
        _id: expect.stringMatching(/:batch:[0-9a-f]{16}$/),
        status: "applied",
        producerBatchMoveKeys: moves.map((move) => move.key).sort((a, b) => a.localeCompare(b)),
        legs: expect.arrayContaining([
          expect.objectContaining({
            collection: test.collection,
            amount: 19.75,
            filter: { _id: test.id, [test.balance]: { $gte: 19.75 } },
          }),
        ]),
      }),
    ]);
    const reversed = fixture(test);
    await producerMoveApplier(reversed.db, turn)(moves, test.options);
    expect(reversed.journals()[0]._id).toBe(batched.journals()[0]._id);
    expect(batched.ledger()).toEqual([expect.objectContaining({ balanced: true })]);
  });

  it("bisects a repeated wallet into independent journaled moves", async () => {
    const { db, balances, journals } = fixture(test);
    const moves = [test.quote("a", "a", 10), test.quote("b", "a", 8)];
    await producerMoveApplier(db, turn)(moves, test.options);
    expect(balances()).toMatchObject({ pool: 82, wallets: [18, 0] });
    expect(journals().map((row) => row._id)).toEqual(moves.map((move) => move.key));
  });

  it("rolls back a refused batch before splitting it", async () => {
    const { db, balances, journals, ledger } = fixture(test);
    const moves = [test.quote("a", "a", 60), test.quote("b", "b", 60)];
    const onApplied = vi.fn();
    await producerMoveApplier(db, turn)(moves, {
      ...test.options,
      tolerateRejected: true,
      onApplied,
    });
    expect(balances()).toMatchObject({ pool: 40, wallets: [60, 0] });
    expect(onApplied).toHaveBeenCalledExactlyOnceWith(moves[0]);
    expect(journals().map((row) => [row._id, row.status])).toEqual([
      [moves[0].key, "applied"],
      [moves[1].key, "rejected"],
    ]);
    expect(ledger()).toHaveLength(1);
  });
});

it("reconciles conserved batch members from the frozen journal", async () => {
  const test = cases[0];
  const { db, balances, journals, ledger } = fixture(test);
  const moves = [test.quote("US", "a", 12), test.quote("other", "b", 8)];
  const apply = producerMoveApplier(db, turn);
  await apply(moves, test.options);
  const cash = new Map([["US", 80]]);
  const reconciled = await settleConservedSpendingPowerMoves(db, {
    worldEpoch: world,
    turn,
    transfers: [{ countryId: "US", walletId: "a", amount: 30 }],
    countryCurrency: new Map([["US", "USD"]]),
    rateOf: () => 1,
    centralBankCashLocalById: cash,
    apply,
  });
  expect(reconciled).toEqual({
    confirmedCreditAnchorByWallet: new Map([
      ["a", 12],
      ["b", 8],
    ]),
    remainingBroadMoneyAnchorByCountry: cash,
    hadRejectedMove: false,
  });
  expect(cash.get("US")).toBe(80);
  expect(await confirmedSpendingPowerTransfersAnchor(db, world, turn)).toBe(20);
  expect(balances()).toMatchObject({ pool: 80, wallets: [12, 8] });
  expect(journals()).toHaveLength(1);
  expect(ledger()).toHaveLength(1);
});

it("resumes a partial float payout separately from fresh payouts for the same pool", async () => {
  const test = cases[1];
  const { db, memory, balances, journals } = fixture(test, ["a", "b"]);
  const partial = test.quote("a", "partial", 12);
  expect((await applyMoneyMove(db, partial)).status).toBe("partial");
  expect(balances()).toMatchObject({ pool: 88, wallets: [0, 0] });
  memory.collection(PRODUCER_ACCOUNTS).docs.push({ _id: "partial", cash: 0 });

  const freshMoves = [test.quote("b", "a", 6), test.quote("c", "b", 4)];
  const plan = [test.quote("a", "partial", 20), ...freshMoves];
  const apply = producerMoveApplier(db, turn);
  const { resumed, fresh } = await recoverFloatPayoutMoves(db, world, turn, plan);
  expect(resumed.map((move) => move.key)).toEqual([partial.key]);
  expect(fresh).toEqual(freshMoves);
  await apply(resumed);
  await apply(fresh, test.options);

  const retry = await recoverFloatPayoutMoves(db, world, turn, plan);
  expect(retry.fresh).toEqual([]);
  expect(retry.resumed).toHaveLength(2);
  await apply(retry.resumed);
  expect(journals()).toHaveLength(2);
  expect(balances()).toEqual({
    pool: 78,
    lifetime: { householdPayoutOut: 22 },
    wallets: [6, 4, 12],
  });
});

it("resumes a conserved payout with a confirmed debit before funding another bank", async () => {
  const test = cases[0];
  const { db, memory, journals } = fixture(test, ["a", "b"]);
  memory.seed("centralBanks", [{ _id: "JP", externalBroadMoney: 50 }]);
  const partial = test.quote("US", "partial", 12);
  expect((await applyMoneyMove(db, partial)).status).toBe("partial");
  memory.seed(PRODUCER_ACCOUNTS, [{ _id: "partial", cash: 0 }]);

  const apply = vi.fn(producerMoveApplier(db, turn));
  const result = await settleConservedSpendingPowerMoves(db, {
    worldEpoch: world,
    turn,
    transfers: [
      { countryId: "US", walletId: "partial", amount: 20 },
      { countryId: "JP", walletId: "b", amount: 4 },
    ],
    countryCurrency: new Map([
      ["US", "USD"],
      ["JP", "JPY"],
    ]),
    rateOf: () => 1,
    centralBankCashLocalById: new Map([
      ["US", 88],
      ["JP", 50],
    ]),
    apply,
  });
  expect(apply).toHaveBeenNthCalledWith(1, [expect.objectContaining({ key: partial.key })], {
    tolerateRejected: true,
    onApplied: expect.any(Function),
  });
  expect(apply).toHaveBeenNthCalledWith(
    2,
    [expect.objectContaining({ key: expect.stringMatching(/:JP$/) })],
    expect.objectContaining({ conservedSpendingPowerBatchWorldEpoch: world })
  );
  expect(result.confirmedCreditAnchorByWallet).toEqual(
    new Map([
      ["partial", 12],
      ["b", 4],
    ])
  );
  expect(result.remainingBroadMoneyAnchorByCountry).toEqual(
    new Map([
      ["US", 88],
      ["JP", 46],
    ])
  );
  expect(journals().map((row) => row.status)).toEqual(["applied", "applied"]);
});

it("refuses a stale batch that includes a member of an already committed batch", async () => {
  const test = cases[1];
  const { db, balances, journals } = fixture(test, ["a", "b", "c"]);
  const apply = producerMoveApplier(db, turn);
  const a = test.quote("a", "a", 12);
  await apply([a, test.quote("b", "b", 8)], test.options);
  await expect(apply([a, test.quote("c", "c", 6)], test.options)).rejects.toThrow(
    "Producer cash batch member already claimed"
  );
  expect(balances()).toMatchObject({ pool: 80, wallets: [12, 8, 0] });
  expect(journals()).toHaveLength(1);
});
