import type { AnyBulkWriteOperation, Db } from "mongodb";
import { ZOD_CURRENCY_ENUM, type CurrencyCode } from "@/lib/constants/currencies";
import { authoritativeCurrencyRates } from "@/lib/currency/rules/authoritativeCurrencyRates";
import { withAuthoredEraRates } from "@/lib/currency/corporationCapital";
import { logger } from "@/lib/observability/logger";
import type { CountryId } from "@/lib/constants/countries";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { MoneySupplySnapshot } from "@/lib/db/types/moneySupply";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import {
  M2_GROWTH_LOOKBACK_TURNS,
  MIN_MONEY_GROWTH_BASE_TURNS,
  MONEY_ACCOUNTING_VERSION,
} from "./rules/calculate";
import {
  policyMoneyGrowth,
  policyMoneyStock,
  policyStockHistory,
  POLICY_STOCK_VERSIONS,
  SMOOTHING_TURNS,
  type PolicyMoneyObservation,
} from "./rules/policyGrowth";
import { seedMoneySupplyBaselines } from "./seed";
import { isMoneySupplyEnabledFromConfig } from "./featureFlag";
import {
  addCentralBankMoney,
  addFundedBankCash,
  addComponent,
  addHouseholdMoneyFromDemography,
  aggregatesForCurrency,
  emptyComponents,
  governmentLiquidFromTreasury,
  governmentLiquidFromSpendableCash,
  homeCurrency,
  PERSONS_PER_HOUSEHOLD,
  HOUSEHOLD_LIQUID_RATIO,
  HOUSEHOLD_SAVINGS_RATIO,
  type MutableComponents,
} from "@/lib/moneySupply/rules/assemble";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import type { Document } from "mongodb";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { organizationFundsCollection } from "@/lib/db/repositories/organizationFunds";
import { equityMarketPoolsCollection } from "@/lib/db/repositories/equityMarketPools";
import { productAdvertisingClearingCollection } from "@/lib/db/repositories/productAdvertisingClearing";
import { moneySupplySnapshotsCollection } from "@/lib/db/repositories/moneySupplySnapshots";
import { loadResetTreasuryCashTargetsFromGameState } from "@/lib/resetFinance/treasuryTarget";
import { householdMintedByCurrency } from "./newHouseholdIncomeMinted";

export { PERSONS_PER_HOUSEHOLD, HOUSEHOLD_LIQUID_RATIO, HOUSEHOLD_SAVINGS_RATIO };

export const MONEY_SUPPLY_SNAPSHOTS_COLLECTION = "moneySupplySnapshots";

type SnapshotMoneySupplyConfig = GameConfig & {
  privateBankingEnabled?: boolean;
  bankConstructionFinanceEnabled?: boolean;
};

export async function snapshotMoneySupply(db: Db, turn: number): Promise<number> {
  const [config, gameState] = await Promise.all([
    gameConfigCollection<SnapshotMoneySupplyConfig>(db).findOne(
      { _id: "default" },
      {
        projection: {
          moneySupplyEnabled: 1,
          treasuryCashLedgerEnabled: 1,
          privateBankingEnabled: 1,
          bankConstructionFinanceEnabled: 1,
        },
      }
    ),
    gameStateCollection<{
      _id: string;
      preset?: string;
      worldEpochId?: string;
      resetWorldId?: string;
      metricsSystemVersion?: string;
      cabinetSystemVersion?: string;
      resetVersionSeeds?: Record<string, Record<string, string>>;
    }>(db).findOne(
      { _id: "current" },
      {
        projection: {
          preset: 1,
          worldEpochId: 1,
          resetWorldId: 1,
          metricsSystemVersion: 1,
          cabinetSystemVersion: 1,
          resetVersionSeeds: 1,
        },
      }
    ),
  ]);
  if (!isMoneySupplyEnabledFromConfig(config)) return 0;
  const treasuryCashLedgerEnabled = config?.treasuryCashLedgerEnabled === true;
  const constructionCashEnabled =
    treasuryCashLedgerEnabled &&
    config?.privateBankingEnabled === true &&
    config?.bankConstructionFinanceEnabled === true;

  const preset = gameState?.preset ?? DEFAULT_SEED_PRESET;
  const currencyFor = (countryId: CountryId) => homeCurrency(countryId, preset);
  const bankProjection = {
    countryId: 1,
    externalBroadMoney: 1,
    reserveBalance: 1,
    forexRevenue: 1,
    spreadFeeReserveBalances: 1,
    netMoneyCreatedLifetime: 1,
    overnightRepoBalance: 1,
  };
  const banksRead = centralBanksCollection(db).find({}, { projection: bankProjection }).toArray();
  const resetTargetsRead = treasuryCashLedgerEnabled
    ? loadResetTreasuryCashTargetsFromGameState(db, gameState)
    : Promise.resolve(undefined);
  const loadedSeed = await Promise.all([banksRead, resetTargetsRead]);
  let banks = loadedSeed[0];
  const resetTreasuryTargets = loadedSeed[1] ?? new Map();
  if (banks.some((bank) => bank.externalBroadMoney == null)) {
    await seedMoneySupplyBaselines(db, preset);
    banks = await centralBanksCollection(db).find({}, { projection: bankProjection }).toArray();
  }
  const constructionEscrowsRead = constructionCashEnabled
    ? corporateSectorsCollection<{
        constructionFinancing?: { currency?: CurrencyCode; escrowLocal?: number };
      }>(db)
        .find(
          { "constructionFinancing.escrowLocal": { $gt: 0 } },
          {
            projection: {
              "constructionFinancing.currency": 1,
              "constructionFinancing.escrowLocal": 1,
            },
          }
        )
        .toArray()
    : Promise.resolve([]);
  const advertisingClearingPoolsRead = productAdvertisingClearingCollection<{
    currencyCode?: string;
    cashLocal?: number;
  }>(db)
    .find({}, { projection: { currencyCode: 1, cashLocal: 1 } })
    .toArray();
  const [
    characters,
    npps,
    corporations,
    parties,
    budgets,
    organizationFunds,
    bonds,
    states,
    medianIncomeDocs,
    indexFunds,
    exchangeRateRows,
    bondPools,
    equityPools,
    producerAccounts,
    mintedByCurrency,
    constructionEscrows,
    advertisingClearingPools,
  ] = await Promise.all([
    charactersCollection(db)
      .find(
        {},
        {
          batchSize: 4000,
          projection: {
            _id: 0,
            countryId: 1,
            currencyBalances: 1,
            funds: 1,
            cashOnHand: 1,
            savingsOnHand: 1,
            lineOfCredit: 1,
          },
        }
      )
      .toArray(),
    nppsCollection<Document>(db)
      .find(
        {},
        {
          batchSize: 10000,
          projection: {
            _id: 0,
            countryId: 1,
            funds: 1,
            currencyBalances: 1,
            nppInvestmentCashAnchor: 1,
          },
        }
      )
      .toArray(),
    // Corp-level liquidCapital is the SSOT insolvency keys on and sectorTurn
    // $inc's every turn. CorporateSector has no liquidCapital field.
    corporationsCollection(db)
      .find(
        {},
        {
          batchSize: 4000,
          projection: {
            _id: 0,
            countryId: 1,
            liquidCurrencyCode: 1,
            liquidCapital: 1,
            pendingOperatingCash: 1,
            operatingReserveBalance: 1,
            "bankCharter.status": 1,
            "bankCharter.currency": 1,
            "bankCharter.npcDeposits": 1,
            "bankCharter.totalLoans": 1,
            ...(treasuryCashLedgerEnabled
              ? {
                  "bankCharter.cashReserves": 1,
                  bankTreasuryEscrows: 1,
                  bankSovereignEscrows: 1,
                  bankPropForexFee: 1,
                }
              : {}),
          },
        }
      )
      .toArray(),
    politicalPartiesCollection<Document>(db)
      .find({}, { projection: { countryId: 1, treasury: 1 } })
      .toArray(),
    federalBudgetCollection(db)
      .find(
        {},
        {
          projection: {
            countryId: 1,
            currencyCode: 1,
            ...(treasuryCashLedgerEnabled ? { treasuryCashLocal: 1 } : { treasuryBalance: 1 }),
          },
        }
      )
      .toArray(),
    organizationFundsCollection(db)
      .find({}, { projection: { currencyCountryId: 1, balanceLocal: 1 } })
      .toArray(),
    bondsCollection(db)
      .find(
        { issuerType: "sovereign", matured: false, defaulted: false },
        {
          batchSize: 8000,
          projection: {
            _id: 0,
            countryId: 1,
            currencyCode: 1,
            totalIssued: 1,
            centralBankHoldings: 1,
          },
        }
      )
      .toArray(),
    statesCollection<{ _id: string; countryId?: string; population?: number }>(db)
      .find({}, { batchSize: 1000, projection: { countryId: 1, population: 1 } })
      .toArray(),
    // State-level + national-scope rows. Restricting to NATIONAL_SCOPE alone
    // left FR/IT/ES/SE/TR (and every other country without a national doc) at
    // householdLiquid = 0 even after the demography derivation landed.
    macroMetricsCollection<{ _id: string; economic?: { medianIncome?: { value?: number } } }>(db)
      .find({}, { batchSize: 1000, projection: { "economic.medianIncome": 1 } })
      .toArray(),
    // Fund cash is ₳ (every fund leg is, since the currency SSOT fix), so it
    // converts into a native figure with the same rate table everything else
    // uses. That was the blocker on counting it at all.
    indexFundsCollection<{ _id: unknown; cashAnchor?: number; anchorCurrencyCode?: string }>(db)
      .find({}, { projection: { cashAnchor: 1, anchorCurrencyCode: 1 } })
      .toArray(),
    exchangeRatesCollection<{ _id?: string; currencyCode: string; rate: number }>(db)
      .find({}, { projection: { currencyCode: 1, rate: 1 } })
      .toArray(),
    bondMarketPoolsCollection<{
      _id: string;
      cashLocal?: number;
      lifetime?: {
        qeIn?: number;
        qtOut?: number;
        openingAllocationIn?: number;
        depositAllocationIn?: number;
        depositReturnOut?: number;
      };
    }>(db)
      .find({}, { projection: { cashLocal: 1, lifetime: 1 } })
      .toArray(),
    equityMarketPoolsCollection<{ _id: string; cashLocal?: number }>(db)
      .find({}, { projection: { cashLocal: 1 } })
      .toArray(),
    producerEconomyAccountsCollection(db)
      .find(
        { worldEpoch: gameState?.worldEpochId ?? "" },
        { batchSize: 4000, projection: { _id: 0, kind: 1, currency: 1, cash: 1 } }
      )
      .toArray(),
    // The two mint totals depend on the applied ledger alone. Read them
    // with the other stocks after central bank baselines are in place.
    householdMintedByCurrency(db, turn),
    constructionEscrowsRead,
    advertisingClearingPoolsRead,
  ]);
  const { newHouseholdIncome, spendingPower } = mintedByCurrency;
  const byCurrency = new Map<CurrencyCode, MutableComponents>();

  for (const wallet of producerAccounts) {
    const currency = ZOD_CURRENCY_ENUM.find((code) => code === wallet.currency);
    if (!currency || !Number.isFinite(wallet.cash))
      throw new Error("Invalid producer wallet monetary stock");
    const component =
      wallet.kind === "households"
        ? "householdLiquid"
        : wallet.kind === "publicBuyer"
          ? "governmentLiquid"
          : "corporateLiquid";
    addComponent(byCurrency, currency, component, wallet.cash);
  }

  addCentralBankMoney(byCurrency, banks, preset);
  addHouseholdMoneyFromDemography(byCurrency, states, medianIncomeDocs, preset);

  for (const character of characters) {
    const country = character.countryId as CountryId;
    const currency = currencyFor(country);
    const balances = character.currencyBalances;
    if (balances) {
      addComponent(byCurrency, currency, "campaignLiquid", balances.campaign);
      for (const [code, amount] of Object.entries(balances.personal ?? {}))
        addComponent(byCurrency, code as CurrencyCode, "householdLiquid", amount);
      for (const [code, amount] of Object.entries(balances.savings ?? {}))
        addComponent(byCurrency, code as CurrencyCode, "householdSavings", amount);
    } else {
      addComponent(byCurrency, currency, "campaignLiquid", character.funds);
      addComponent(byCurrency, currency, "householdLiquid", character.cashOnHand);
      addComponent(byCurrency, currency, "householdSavings", character.savingsOnHand);
    }
    // Player LOC book only. No economy-wide private-credit stock exists in the
    // engine today — leave the component at 0 for NPP-run worlds rather than
    // inventing one. A real source would be a per-currency loan ledger.
    for (const [code, amount] of Object.entries(character.lineOfCredit?.balances ?? {}))
      addComponent(byCurrency, code as CurrencyCode, "creditOutstanding", amount);
    for (const [code, amount] of Object.entries(character.lineOfCredit?.arrears ?? {}))
      addComponent(byCurrency, code as CurrencyCode, "creditOutstanding", amount);
  }
  for (const npp of npps) {
    const currency = currencyFor(npp.countryId as CountryId);
    addComponent(byCurrency, currency, "nppLiquid", npp.funds);
    for (const [code, amount] of Object.entries(npp.currencyBalances?.personal ?? {}))
      addComponent(byCurrency, code as CurrencyCode, "nppLiquid", amount);
    for (const [code, amount] of Object.entries(npp.currencyBalances?.savings ?? {}))
      addComponent(byCurrency, code as CurrencyCode, "householdSavings", amount);
    addComponent(byCurrency, "USD", "nppLiquid", npp.nppInvestmentCashAnchor);
  }
  for (const corp of corporations)
    addComponent(
      byCurrency,
      (corp.liquidCurrencyCode ?? currencyFor(corp.countryId as CountryId)) as CurrencyCode,
      "corporateLiquid",
      corp.liquidCapital + (corp.pendingOperatingCash ?? 0) + (corp.operatingReserveBalance ?? 0)
    );
  for (const sector of constructionEscrows) {
    const escrow = sector.constructionFinancing;
    if (escrow?.currency && Number.isFinite(escrow.escrowLocal) && escrow.escrowLocal! > 0)
      addComponent(byCurrency, escrow.currency, "corporateLiquid", escrow.escrowLocal);
  }
  if (treasuryCashLedgerEnabled) addFundedBankCash(byCurrency, corporations);
  for (const party of parties)
    addComponent(
      byCurrency,
      currencyFor(party.countryId as CountryId),
      "partyLiquid",
      party.treasury
    );
  for (const budget of budgets) {
    const country = budget.countryId as CountryId;
    const resetTarget = treasuryCashLedgerEnabled ? resetTreasuryTargets.get(country) : undefined;
    addComponent(
      byCurrency,
      (budget.currencyCode ?? currencyFor(country)) as CurrencyCode,
      "governmentLiquid",
      treasuryCashLedgerEnabled
        ? governmentLiquidFromSpendableCash(
            resetTarget ? resetTarget.cashLocal : budget.treasuryCashLocal
          )
        : governmentLiquidFromTreasury(budget.treasuryBalance)
    );
  }
  // Fund cash is ₳ and the rate table is local-per-₳, so cashAnchor × rate is
  // the native figure. Fill missing quotes from authoritative/era rates instead
  // of silently falling back 1:1.
  const rateByCurrency = authoritativeCurrencyRates(
    exchangeRateRows.map((r) => ({
      _id: r._id ?? r.currencyCode,
      currencyCode: r.currencyCode,
      rate: r.rate,
    }))
  );
  withAuthoredEraRates(rateByCurrency, preset);
  for (const fund of indexFunds) {
    const currency = (fund.anchorCurrencyCode ?? "USD") as CurrencyCode;
    const cashAnchor = fund.cashAnchor ?? 0;
    if (cashAnchor === 0) continue;
    const rate = rateByCurrency.get(currency);
    if (rate == null || !Number.isFinite(rate) || rate <= 0) {
      throw new Error(`Missing valid FX rate for index fund currency ${currency}`);
    }
    addComponent(byCurrency, currency, "fundLiquid", cashAnchor * rate);
  }

  // Private-bank books. Capturing an NPC deposit debits externalBroadMoney and
  // credits the bank, so counting only the debit made measured M2 shrink as
  // private banking grew. Loans join the credit stock for the same reason: the
  // component was player LOC only.
  for (const bank of corporations.filter((corp) => corp.bankCharter?.status === "active")) {
    const charter = bank.bankCharter;
    if (!charter?.currency) continue;
    const currency = charter.currency as CurrencyCode;
    // Player/NPP savings are already counted from their balances above.
    // totalDeposits includes those same balances as well as the NPC book.
    addComponent(byCurrency, currency, "bankDeposits", charter.npcDeposits ?? 0);
    addComponent(byCurrency, currency, "creditOutstanding", charter.totalLoans ?? 0);
  }

  // organizationFunds.balanceLocal IS native — include it.
  for (const fund of organizationFunds)
    addComponent(
      byCurrency,
      currencyFor(fund.currencyCountryId),
      "organizationLiquid",
      fund.balanceLocal
    );
  // Count deposit-funded opening liquidity and net QE cash in observed M2.
  // Other settlement inventory stays outside the measure.
  for (const pool of bondPools) {
    addComponent(byCurrency, pool._id as CurrencyCode, "bondPoolCash", pool.cashLocal ?? 0);
    addComponent(byCurrency, pool._id as CurrencyCode, "bondPoolQeIn", pool.lifetime?.qeIn ?? 0);
    addComponent(byCurrency, pool._id as CurrencyCode, "bondPoolQeOut", pool.lifetime?.qtOut ?? 0);
    addComponent(
      byCurrency,
      pool._id as CurrencyCode,
      "bondPoolOpeningAllocationIn",
      pool.lifetime?.openingAllocationIn ?? 0
    );
    addComponent(
      byCurrency,
      pool._id as CurrencyCode,
      "bondPoolDepositAllocationIn",
      pool.lifetime?.depositAllocationIn ?? 0
    );
    addComponent(
      byCurrency,
      pool._id as CurrencyCode,
      "bondPoolDepositReturnOut",
      pool.lifetime?.depositReturnOut ?? 0
    );
  }
  for (const pool of equityPools)
    addComponent(byCurrency, pool._id as CurrencyCode, "equityPoolCash", pool.cashLocal ?? 0);
  // Funded advertising orders owed to sellers sit in the clearing pool between
  // the buyer debit and the seller credit. It is corporate cash in transit,
  // normally zero at turn end, counted so an in-flight clearing is not missing money.
  for (const pool of advertisingClearingPools)
    if (pool.currencyCode)
      addComponent(
        byCurrency,
        pool.currencyCode as CurrencyCode,
        "corporateLiquid",
        pool.cashLocal ?? 0
      );
  for (const bond of bonds) {
    const currency = (bond.currencyCode ?? currencyFor(bond.countryId!)) as CurrencyCode;
    addComponent(byCurrency, currency, "sovereignBondsOutstanding", bond.totalIssued);
    addComponent(
      byCurrency,
      currency,
      "centralBankBondHoldings",
      (bond.centralBankHoldings ?? 0) * BOND_UNIT_FACE_VALUE
    );
  }

  const now = new Date();
  const snapshots = moneySupplySnapshotsCollection<MoneySupplySnapshot>(db);
  const queued: Array<{
    countryId: CountryId;
    bankId: string;
    netMoneyCreatedLifetime: number;
    overnightRepoBalance: number;
  }> = [];
  const queueSnapshot = (
    countryId: CountryId,
    bankId: string,
    netMoneyCreatedLifetime: number,
    overnightRepoBalance: number
  ) => {
    queued.push({ countryId, bankId, netMoneyCreatedLifetime, overnightRepoBalance });
  };
  // Every currency shares one component total, including countries without a central bank.
  function buildSnapshot(
    countryId: CountryId,
    bankId: string,
    netMoneyCreatedLifetime: number,
    overnightRepoBalance: number,
    history: ReadonlyMap<CurrencyCode, PolicyMoneyObservation[]>
  ): MoneySupplySnapshot {
    const currencyCode = currencyFor(countryId);
    const aggregates = aggregatesForCurrency(byCurrency, currencyCode);
    const stocks = policyStockHistory(history.get(currencyCode) ?? []);
    stocks.set(turn, policyMoneyStock({ ...aggregates, overnightRepoBalance }));
    const doc: MoneySupplySnapshot = {
      _id: `${turn}:${currencyCode}`,
      turn,
      accountingVersion: MONEY_ACCOUNTING_VERSION,
      countryId,
      bankId,
      currencyCode,
      ...aggregates,
      annualizedM2GrowthPct: policyMoneyGrowth(stocks, turn),
      netMoneyCreatedLifetime,
      newHouseholdIncomeTurn: newHouseholdIncome.get(currencyCode)?.turn ?? 0,
      newHouseholdIncomeLifetime: newHouseholdIncome.get(currencyCode)?.lifetime ?? 0,
      householdSpendingPowerTurn: spendingPower.get(currencyCode)?.turn ?? 0,
      householdSpendingPowerLifetime: spendingPower.get(currencyCode)?.lifetime ?? 0,
      overnightRepoBalance,
      createdAt: now,
    };
    return doc;
  }

  const repoByCurrency = new Map<CurrencyCode, number>();
  for (const bank of banks) {
    const code = currencyFor(bank.countryId);
    const repo =
      typeof bank.overnightRepoBalance === "number" &&
      Number.isFinite(bank.overnightRepoBalance) &&
      bank.overnightRepoBalance > 0
        ? bank.overnightRepoBalance
        : 0;
    repoByCurrency.set(code, (repoByCurrency.get(code) ?? 0) + repo);
  }

  for (const bank of banks)
    queueSnapshot(
      bank.countryId,
      bank._id,
      bank.netMoneyCreatedLifetime ?? 0,
      repoByCurrency.get(currencyFor(bank.countryId)) ?? 0
    );

  // Countries with no central bank still accumulate real money-supply
  // components above, keyed by their own currency. The loop below writes a
  // snapshot for each unbanked currency once, with the country's own id as a
  // synthetic bankId and netMoneyCreatedLifetime: 0, since no CB operations
  // ledger exists. Currencies already covered by a bank are skipped: UKR/BLR/BAL
  // are on the Soviet ruble, so RU's central bank writes the SUR aggregate.
  // No central bank must not mean no money-supply record.
  const bankedCountryIds = new Set(banks.map((bank) => bank.countryId));
  const writtenCurrencies = new Set(banks.map((bank) => currencyFor(bank.countryId)));
  for (const budget of budgets) {
    const countryId = budget.countryId as CountryId | undefined;
    if (!countryId || bankedCountryIds.has(countryId)) continue;
    const currencyCode = currencyFor(countryId);
    if (writtenCurrencies.has(currencyCode)) continue;
    writtenCurrencies.add(currencyCode);
    queueSnapshot(countryId, countryId, 0, 0);
  }

  if (queued.length === 0) return 0;
  const turns = [0, MIN_MONEY_GROWTH_BASE_TURNS, M2_GROWTH_LOOKBACK_TURNS]
    .flatMap((span) => Array.from({ length: SMOOTHING_TURNS }, (_, i) => turn - span - i))
    .filter((t) => t >= 0 && t < turn);
  const rows = await snapshots
    .aggregate<PolicyMoneyObservation & { currencyCode: CurrencyCode }>(
      [
        {
          $match: {
            currencyCode: { $in: [...new Set(queued.map((row) => currencyFor(row.countryId)))] },
            accountingVersion: { $in: POLICY_STOCK_VERSIONS },
            turn: { $in: turns },
          },
        },
        {
          $project: {
            _id: 0,
            currencyCode: 1,
            turn: 1,
            m2: 1,
            governmentLiquid: 1,
            organizationLiquid: 1,
            overnightRepoBalance: 1,
            accountingVersion: 1,
          },
        },
      ],
      { batchSize: 512 }
    )
    .toArray();
  const history = new Map<CurrencyCode, PolicyMoneyObservation[]>();
  for (const row of rows) {
    const series = history.get(row.currencyCode) ?? [];
    series.push(row);
    history.set(row.currencyCode, series);
  }
  const ops: AnyBulkWriteOperation<MoneySupplySnapshot>[] = queued.map((row) => {
    const doc = buildSnapshot(
      row.countryId,
      row.bankId,
      row.netMoneyCreatedLifetime,
      row.overnightRepoBalance,
      history
    );
    return { replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true } };
  });
  // Shared-currency banks replace the same row in bank order.
  await snapshots.bulkWrite(ops, { ordered: true });
  const unmappedProducerCurrencies = new Set<string>();
  for (const wallet of producerAccounts) {
    if (!writtenCurrencies.has(wallet.currency as CurrencyCode) && wallet.cash !== 0) {
      unmappedProducerCurrencies.add(wallet.currency);
    }
  }
  if (unmappedProducerCurrencies.size > 0) {
    logger.warn(
      "moneySupply/snapshot",
      "Producer wallets held in currencies without an active snapshot",
      {
        turn,
        currencies: [...unmappedProducerCurrencies].sort(),
      }
    );
  }
  return queued.length;
}

/** @internal test helper — empty component row */
export { emptyComponents };
