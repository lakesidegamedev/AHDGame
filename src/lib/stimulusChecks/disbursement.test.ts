import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import type { InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { PRODUCER_ACCOUNTS } from "@/lib/market/producerMarket/liveFundingRules";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import { applyStimulusChecksProvision, checkStimulusChecksProposalEligibility } from "./enactment";
import { disburseActiveStimulusChecksForTurn, loadLegislativeStimulusDemand } from "./disbursement";
import { applyStimulusWalletCreditsToDemand } from "./producerTurnIntegration";
import type { StimulusCheckProgram } from "./rules";

vi.mock("@/lib/news", () => ({
  createSystemNewsPost: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/bonds/marketPool", async (original) => ({
  ...(await original<typeof import("@/lib/bonds/marketPool")>()),
  loadBondQuote: vi.fn().mockResolvedValue({ askPerUnit: 1000 }),
}));

const TURN = 750;

function seedFundedWorld(
  opts: {
    treasuryCash?: number;
    resetTreasury?: boolean;
    poolCash?: number;
    gdp?: number;
    treasuryCashLedgerEnabled?: boolean;
    fiscalScaleStage?: number;
    fiscalScale?: number;
  } = {}
): InMemoryDb {
  const { memory: db } = createTransactionalMemoryDb();
  const treasuryCash = opts.treasuryCash ?? 500_000;
  const gdp = opts.gdp ?? 6_000_000;
  const treasuryCashLedgerEnabled = opts.treasuryCashLedgerEnabled ?? true;

  db.seed("gameConfig", [
    {
      _id: "default",
      ledgerShadow: true,
      treasuryCashLedgerEnabled,
      fiscalScaleStage: opts.fiscalScaleStage ?? 0,
    },
  ]);
  db.seed("gameState", [
    {
      _id: "current",
      currentTurn: TURN,
      ...(opts.resetTreasury
        ? {
            preset: "2027-default",
            resetWorldId: "world-1",
            metricsSystemVersion: "v2",
            cabinetSystemVersion: "v2",
            resetVersionSeeds: {
              metrics: {
                worldId: "world-1",
                revision: RESET_V2_SEED_REVISION.metrics,
                countries: ["US"],
                sourceTurn: 1,
                completedAt: "2026-10-04T00:00:00.000Z",
                verificationHash: "met",
              },
              cabinet: {
                worldId: "world-1",
                revision: RESET_V2_SEED_REVISION.cabinet,
                countries: ["US"],
                sourceTurn: 1,
                completedAt: "2026-10-04T00:00:00.000Z",
                verificationHash: "cab",
              },
            },
          }
        : {}),
    },
  ]);
  db.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);
  db.seed("federalBudget", [
    {
      _id: "federal",
      countryId: "US",
      currencyCode: "USD",
      revenue: { total: 1_000_000 },
      spending: { total: 1_000_000, debtInterest: 0, byCategory: {}, stateGrants: 0 },
      debt: { principal: 0, interestRate: 0.05, ceiling: 100_000_000 },
      treasuryBalance: treasuryCash,
      treasuryCashLocal: opts.resetTreasury ? 0 : treasuryCash,
      ...(opts.fiscalScale !== undefined ? { fiscalScale: { scale: opts.fiscalScale } } : {}),
      surplus: 0,
      gdp,
      gdpSmoothed: gdp,
      creditRating: "AAA",
    },
  ]);
  if (opts.resetTreasury) {
    db.seed("resetNationalTreasuries", [
      { _id: "US", worldId: "world-1", countryId: "US", currencyCode: "USD", cash: treasuryCash },
    ]);
  }
  db.seed("centralBanks", [
    {
      _id: "US",
      countryId: "US",
      primeRate: 4,
      externalBroadMoney: 10_000_000,
      netMoneyCreatedLifetime: 0,
    },
  ]);
  db.seed("bondMarketPools", [
    { _id: "USD", cashLocal: opts.poolCash ?? 10_000_000, targetCashLocal: 0 },
  ]);
  db.seed(PRODUCER_ACCOUNTS, [
    { _id: "household:US:CA", kind: "household", countryId: "US", stateId: "CA", cash: 10_000 },
    { _id: "household:US:TX", kind: "household", countryId: "US", stateId: "TX", cash: 10_000 },
  ]);
  db.seed("financialCrisisFiscalActions", []);
  return db;
}

function assertBalancedLedgers(db: InMemoryDb) {
  for (const row of db.collection("ledgerEntries").docs) {
    const legs = row.legs as { anchorAmount: number }[];
    const sum = legs.reduce((acc, l) => acc + l.anchorAmount, 0);
    expect(sum).toBeCloseTo(0, 6);
  }
}

describe("stimulus checks enactment and proposal eligibility", () => {
  it("allows proposing when clear, blocks duplicates/active programs/cooldown, and re-enables after cooldown", async () => {
    const db = seedFundedWorld();
    const mongoDb = db as unknown as Db;

    expect(await checkStimulusChecksProposalEligibility(mongoDb, "US", TURN)).toEqual({ ok: true });

    // Pending stimulus bill blocks a second proposal.
    const pendingId = new ObjectId();
    db.seed("bills", [
      {
        _id: pendingId,
        countryId: "US",
        status: "house_voting",
        provisions: [{ type: "stimulus_checks", gdpPercent: 1, durationTurns: 12 }],
      },
    ]);
    const dupPending = await checkStimulusChecksProposalEligibility(mongoDb, "US", TURN);
    expect(dupPending.ok).toBe(false);
    db.collection("bills").docs.length = 0;

    // Enact a 2% GDP package over 12 turns -> 120,000 total = 10,000/turn (turns 751..762), cooldown until 774.
    const billId = new ObjectId();
    const program = await applyStimulusChecksProvision(
      mongoDb,
      { type: "stimulus_checks", gdpPercent: 2, durationTurns: 12 },
      "US",
      TURN,
      billId,
      "American Household Relief Act"
    );
    expect(program).not.toBeNull();
    expect(program?.totalAuthorizedLocal).toBe(120_000);
    expect(program?.startTurn).toBe(751);
    expect(program?.endTurn).toBe(762);
    expect(program?.cooldownUntilTurn).toBe(774);

    // Idempotent on repeat enactment of same billId.
    const replay = await applyStimulusChecksProvision(
      mongoDb,
      { type: "stimulus_checks", gdpPercent: 2, durationTurns: 12 },
      "US",
      TURN,
      billId,
      "American Household Relief Act"
    );
    expect(replay?._id.toHexString()).toBe(program?._id.toHexString());
    expect(db.collection("stimulusCheckPrograms").docs).toHaveLength(1);

    // Blocked while active and during 12-turn cooldown after endTurn.
    const duringActive = await checkStimulusChecksProposalEligibility(mongoDb, "US", 755);
    expect(duringActive.ok).toBe(false);

    // Mark completed and check cooldown boundary.
    db.collection("stimulusCheckPrograms").docs[0].status = "completed";
    db.collection("stimulusCheckPrograms").docs[0].disbursedTurns = 12;
    expect((await checkStimulusChecksProposalEligibility(mongoDb, "US", 773)).ok).toBe(false);
    expect(await checkStimulusChecksProposalEligibility(mongoDb, "US", 774)).toEqual({ ok: true });
  });
});

describe("stimulus checks per-turn disbursement", () => {
  const walletsByCountry = new Map([
    [
      "US",
      [
        { accountId: "household:US:CA", stateId: "CA", countryId: "US" },
        { accountId: "household:US:TX", stateId: "TX", countryId: "US" },
      ],
    ],
  ]);
  const stateWeightsByCountry = new Map([
    [
      "US",
      new Map([
        ["CA", 60],
        ["TX", 40],
      ]),
    ],
  ]);

  it("pays entirely from Treasury cash when cash covers the tranche (zero bonds issued)", async () => {
    const db = seedFundedWorld({ treasuryCash: 50_000, resetTreasury: true, gdp: 6_000_000 });
    const mongoDb = db as unknown as Db;

    await applyStimulusChecksProvision(
      mongoDb,
      { type: "stimulus_checks", gdpPercent: 2, durationTurns: 12 },
      "US",
      TURN,
      new ObjectId(),
      "Cash-Funded Stimulus"
    );

    // Tranche on turn 751 = 120,000 / 12 = 10,000. Treasury has 50,000 cash.
    const res = await disburseActiveStimulusChecksForTurn(mongoDb, {
      turn: 751,
      walletsByCountry,
      stateWeightsByCountry,
      plantShareByCountry: new Map([["US", 0.5]]),
      rateByCurrency: new Map([["USD", 1]]),
    });

    expect(res.programsSettled).toBe(1);
    expect(res.walletCreditsAnchor.get("household:US:CA")).toBeCloseTo(3_000, 6);
    expect(res.walletCreditsAnchor.get("household:US:TX")).toBeCloseTo(2_000, 6);

    // Treasury debited 10,000; 0 bonds issued; pool untouched; wallets received 5,000 (50% plantShare).
    expect(db.collection("resetNationalTreasuries").docs[0].cash).toBeCloseTo(40_000, 6);
    expect(db.collection("bonds").docs).toHaveLength(0);
    expect(db.collection("bondMarketPools").docs[0].cashLocal).toBe(10_000_000);
    const wallets = db.collection(PRODUCER_ACCOUNTS).docs;
    expect(wallets.find((w) => w._id === "household:US:CA")?.cash).toBeCloseTo(13_000, 6);
    expect(wallets.find((w) => w._id === "household:US:TX")?.cash).toBeCloseTo(12_000, 6);

    // Zero collision with crisis fiscal actions.
    expect(db.collection("financialCrisisFiscalActions").docs).toHaveLength(0);
    assertBalancedLedgers(db);

    // Crash-retry replay on the same turn: zero double debit, replays exact walletCreditsAnchor.
    const retry = await disburseActiveStimulusChecksForTurn(mongoDb, {
      turn: 751,
      walletsByCountry,
      stateWeightsByCountry,
      plantShareByCountry: new Map([["US", 0.5]]),
      rateByCurrency: new Map([["USD", 1]]),
    });
    expect(retry.programsSettled).toBe(0);
    expect(retry.walletCreditsAnchor.get("household:US:CA")).toBeCloseTo(3_000, 6);
    expect(retry.walletCreditsAnchor.get("household:US:TX")).toBeCloseTo(2_000, 6);
    expect(db.collection("resetNationalTreasuries").docs[0].cash).toBeCloseTo(40_000, 6);
    expect(wallets.find((w) => w._id === "household:US:CA")?.cash).toBeCloseTo(13_000, 6);
  });

  it("spends available Treasury cash first and issues sovereign bonds only for the shortfall", async () => {
    const db = seedFundedWorld({
      treasuryCash: 3_500,
      resetTreasury: true,
      poolCash: 5_000_000,
      gdp: 6_000_000,
    });
    const mongoDb = db as unknown as Db;

    await applyStimulusChecksProvision(
      mongoDb,
      { type: "stimulus_checks", gdpPercent: 2, durationTurns: 12 },
      "US",
      TURN,
      new ObjectId(),
      "Mixed Cash & Bond Stimulus"
    );

    // Tranche = 10,000; cash = 3,500 -> shortfall = 6,500 -> issues 7,000 face of sovereign bonds.
    const res = await disburseActiveStimulusChecksForTurn(mongoDb, {
      turn: 751,
      walletsByCountry,
      stateWeightsByCountry,
      plantShareByCountry: new Map([["US", 1]]),
      rateByCurrency: new Map([["USD", 1]]),
    });

    expect(res.programsSettled).toBe(1);
    expect(db.collection("bonds").docs).toHaveLength(1);
    const issuedBond = db.collection("bonds").docs[0];
    expect(issuedBond.totalIssued).toBe(7_000);
    expect(issuedBond.issuerType).toBe("sovereign");
    expect(issuedBond.countryId).toBe("US");

    // Treasury started 3,500 + 7,000 bond proceeds - 10,000 stimulus = 500 cash left.
    expect(db.collection("resetNationalTreasuries").docs[0].cash).toBeCloseTo(500, 6);
    expect(db.collection("bondMarketPools").docs[0].cashLocal).toBeCloseTo(5_000_000 - 7_000, 6);

    // Wallets received the full 10,000 (6,000 CA / 4,000 TX).
    expect(res.walletCreditsAnchor.get("household:US:CA")).toBeCloseTo(6_000, 6);
    expect(res.walletCreditsAnchor.get("household:US:TX")).toBeCloseTo(4_000, 6);

    const savedProgram = db.collection("stimulusCheckPrograms")
      .docs[0] as unknown as StimulusCheckProgram<ObjectId>;
    expect(savedProgram.disbursements).toHaveLength(1);
    expect(savedProgram.disbursements[0].fromCashLocal).toBeCloseTo(3_500, 6);
    expect(savedProgram.disbursements[0].fromBondsLocal).toBeCloseTo(6_500, 6);
    expect(savedProgram.disbursements[0].bondFaceIssuedLocal).toBe(7_000);

    // Commodity demand multiplier reads from legislative stimulus programs independently.
    const demandMults = await loadLegislativeStimulusDemand(mongoDb, 751, [
      { countryId: "US", gdp: 6_000_000, gdpSmoothed: 6_000_000 },
    ]);
    // 10,000 / 6,000,000 * 48 turns/year = 0.08 -> 1.08x
    expect(demandMults.get("US")).toBeCloseTo(1.08, 6);
    assertBalancedLedgers(db);
  });

  it("completes cleanly after its final turn and stops disbursing afterward", async () => {
    const db = seedFundedWorld({ treasuryCash: 200_000, resetTreasury: false, gdp: 6_000_000 });
    const mongoDb = db as unknown as Db;

    await applyStimulusChecksProvision(
      mongoDb,
      { type: "stimulus_checks", gdpPercent: 0.5, durationTurns: 2 },
      "US",
      TURN,
      new ObjectId(),
      "Two-Turn Relief"
    );

    const t1 = await disburseActiveStimulusChecksForTurn(mongoDb, {
      turn: 751,
      walletsByCountry,
      plantShareByCountry: new Map([["US", 1]]),
    });
    expect(t1.programsSettled).toBe(1);
    expect(db.collection("stimulusCheckPrograms").docs[0].status).toBe("active");

    const t2 = await disburseActiveStimulusChecksForTurn(mongoDb, {
      turn: 752,
      walletsByCountry,
      plantShareByCountry: new Map([["US", 1]]),
    });
    expect(t2.programsSettled).toBe(1);
    expect(db.collection("stimulusCheckPrograms").docs[0].status).toBe("completed");
    expect(db.collection("stimulusCheckPrograms").docs[0].totalDisbursedLocal).toBe(30_000);

    const t3 = await disburseActiveStimulusChecksForTurn(mongoDb, {
      turn: 753,
      walletsByCountry,
      plantShareByCountry: new Map([["US", 1]]),
    });
    expect(t3.programsSettled).toBe(0);
    expect(t3.walletCreditsAnchor.size).toBe(0);
    assertBalancedLedgers(db);
  });

  it("applies stimulus wallet credits onto preFlowOpening without double-counting state welfare or bank moves", () => {
    const preFlowOpening = new Map([["household:US:CA", 10_000]]);
    const demand = {
      households: [],
      householdBankTransfers: [
        {
          walletId: "household:US:CA",
          stateId: "CA",
          countryId: "US",
          currencyCode: "USD" as const,
          netDepositAnchor: 500,
        },
      ],
      householdBankDepositsAnchor: 500,
      householdBankWithdrawalsAnchor: 0,
      nextHouseholdBankDepositByState: { CA: 500 },
      accounts: [{ id: "household:US:CA", cash: 10_500 }], // 10_000 + 1_000 state welfare - 500 bank deposit
      openingById: new Map([["household:US:CA", 10_500]]),
    };
    const seenExtra: Array<{ walletId: string; countryId: string; amount: number }> = [];
    const applied = applyStimulusWalletCreditsToDemand({
      creditsAnchor: new Map([["household:US:CA", 2_000]]),
      householdWallets: new Map([
        ["household:US:CA", { accountId: "household:US:CA", stateId: "CA", countryId: "US" }],
      ]),
      preFlowOpening,
      newIncomeByWallet: new Map(),
      runHouseholdFlows: (opening, _inc, _bm, extraTransfers) => {
        if (extraTransfers) seenExtra.push(...extraTransfers);
        // Simulate state welfare (+1_000) and bank deposit (-700) applied once to opening.
        opening.set("household:US:CA", (opening.get("household:US:CA") ?? 0) + 1_000 - 700);
        return {
          householdTransfers: [],
          householdTransferTotal: 0,
          floatPoolTransfers: [],
          floatPoolHouseholdIncomeAnchor: 0,
          tieredHouseholdSpecs: [],
          householdBankTransfers: [
            {
              walletId: "household:US:CA",
              stateId: "CA",
              countryId: "US",
              currencyCode: "USD" as const,
              netDepositAnchor: 700,
            },
          ],
          householdBankDepositsAnchor: 700,
          householdBankWithdrawalsAnchor: 0,
          nextHouseholdBankDepositByState: { CA: 700 },
        };
      },
      publicTransitOn: false,
      demand,
    });
    expect(applied).toBe(true);
    expect(seenExtra).toEqual([{ walletId: "household:US:CA", countryId: "US", amount: 2_000 }]);
    // 10_000 preFlow + 2_000 stimulus + 1_000 state welfare (once!) - 700 bank deposit = 12_300.
    expect(demand.accounts[0].cash).toBe(12_300);
    expect(demand.openingById.get("household:US:CA")).toBe(12_300);
    expect(demand.householdBankDepositsAnchor).toBe(700);
  });
});
