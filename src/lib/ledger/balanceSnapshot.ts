import { decodeCorporationSnapshots, decodeNppCashSnapshots } from "@/lib/db/sectorSnapshot";
import { loadResetTreasuryCashTargetsFromGameState } from "@/lib/resetFinance/treasuryTarget";
import type { ResetVersionState } from "@/lib/resetVersions/rules";
import { organizationFundCountry } from "@/lib/internationalOrganizations/cashLedger";
import type { CountryId } from "@/lib/constants/countries";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";
import * as Sentry from "@sentry/nextjs";
import { ObjectId, type Db } from "mongodb";
import {
  COUNTRY_CURRENCY_MAP,
  ZOD_CURRENCY_ENUM,
  eraRateForCurrency,
  type CurrencyCode,
} from "@/lib/constants/currencies";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { accountId } from "@/lib/ledger/accounts";
import type { BalanceSnapshot } from "@/lib/ledger/types";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { indexFundCommandsCollection } from "@/lib/db/repositories/indexFundCommands";
import { pensionSchemesCollection } from "@/lib/db/repositories/pensionSchemes";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { organizationFundsCollection } from "@/lib/db/repositories/organizationFunds";
import { customInternationalOrganizationsCollection } from "@/lib/db/repositories/customInternationalOrganizations";
import { balanceSnapshotCheckpointsCollection } from "@/lib/db/repositories/balanceSnapshotCheckpoints";
import { balanceSnapshotsCollection } from "@/lib/db/repositories/balanceSnapshots";

const BALANCE_BATCH_SIZE = 4096;

export const BALANCE_SNAPSHOTS_COLLECTION = "balanceSnapshots";
export const BALANCE_CHECKPOINTS_COLLECTION = "balanceSnapshotCheckpoints";

/**
 * Snapshot authoritative money balances into a per-turn account to ⱺ map,
 * for the stock-vs-flow reconciler to diff: an account that moved between
 * snapshots with no matching ledger legs is an uninstrumented write; legs that
 * move an account whose real balance did not are a wrong-currency bug.
 *
 * Balances are stored in ⱺ (anchor) units (local / FX rate) to match ledger
 * legs' `anchorAmount`; a missing rate is treated 1:1, mirroring the
 * financialTxLog emit fallback. Government treasury cash uses the receipt
 * valuation contract instead, with no fabricated rate for a missing active
 * currency.
 *
 * Covers every financialTxLog subject kind plus the fund cash its holders move
 * against: character personal and savings wallets, corporation liquidCapital,
 * party and state-party treasuries, government treasuryBalance, NPP investment
 * cash, pension scheme cash, and index-fund cash. Scheme unit value is a
 * mark-to-market valuation cache, not cash, so it is excluded. International-org
 * balances have no stored treasury field and remain uncovered.
 */

async function loadAnchorRates(db: Db): Promise<Map<string, number>> {
  const rates = await exchangeRatesCollection<{ currencyCode: string; rate: number }>(db)
    .find({}, { projection: { currencyCode: 1, rate: 1 } })
    .toArray();
  return new Map(rates.map((r) => [r.currencyCode, r.rate]));
}

function toAnchor(local: number, currency: string, rates: Map<string, number>): number {
  const rate = rates.get(currency);
  if (!rate || rate <= 0) return local;
  return local / rate;
}

/**
 * Like {@link toAnchor}, but a currency with no live row is valued at the
 * preset's authored rate. Producer settlement books its wallet legs at that
 * rate, so a household wallet held in a pre-euro code must be read the same way
 * or the stock check sees the local balance as anchor value.
 */
function toAnchorWithEraFallback(
  local: number,
  currency: CurrencyCode,
  rates: Map<string, number>,
  preset: string | undefined
): number {
  const live = rates.get(currency);
  if (live && live > 0) return local / live;
  const authored = eraRateForCurrency(currency, preset);
  return authored && authored > 0 ? local / authored : local;
}

function add(balances: Record<string, number>, account: string, anchor: number): void {
  if (!Number.isFinite(anchor) || anchor === 0) return;
  balances[account] = (balances[account] ?? 0) + anchor;
}

export async function collectBalances(
  db: Db,
  opts: { treasuryCashLedgerEnabled?: boolean } = {}
): Promise<Record<string, number>> {
  return (await collectBalanceState(db, opts.treasuryCashLedgerEnabled === true)).balances;
}

async function collectBalanceState(
  db: Db,
  treasuryCashLedgerEnabled = false
): Promise<{
  balances: Record<string, number>;
  anchorRates: Record<string, number>;
  accountValuations: NonNullable<BalanceSnapshot["accountValuations"]>;
}> {
  const [rates, gameState] = await Promise.all([
    loadAnchorRates(db),
    gameStateCollection<
      ResetVersionState & {
        _id: string;
        preset?: string;
        worldEpochId?: string;
      }
    >(db).findOne(
      { _id: "current" },
      {
        projection: {
          preset: 1,
          worldEpochId: 1,
          resetWorldId: 1,
          resetVersionSeeds: 1,
          cabinetSystemVersion: 1,
          metricsSystemVersion: 1,
        },
      }
    ),
  ]);
  const preset = gameState?.preset ?? DEFAULT_SEED_PRESET;
  const balances: Record<string, number> = {};

  // Bond pools hold the funded buyer side of sovereign primary placements.
  const pools = bondMarketPoolsCollection<{
    _id: CurrencyCode;
    cashLocal?: number;
    cashRemainderLocal?: number;
  }>(db);
  const poolBalances = pools.find({}, { projection: { cashLocal: 1, cashRemainderLocal: 1 } });
  for await (const pool of poolBalances) {
    add(
      balances,
      accountId("bond_pool", pool._id, pool._id),
      toAnchor((pool.cashLocal ?? 0) + (pool.cashRemainderLocal ?? 0), pool._id, rates)
    );
  }

  // --- Characters: personal + savings wallets --------------------------------
  const characters = charactersCollection<{
    _id: ObjectId;
    countryId?: string;
    cashOnHand?: number;
    currencyBalances?: {
      personal?: Partial<Record<CurrencyCode, number>>;
      savings?: Partial<Record<CurrencyCode, number>>;
      campaign?: number;
    };
  }>(db);
  // Drain the large, narrow projections one collection at a time. Keep
  // account insertion order without yielding for each wallet in a batch.
  const charCursor = characters.find(
    {},
    {
      batchSize: BALANCE_BATCH_SIZE,
      projection: {
        countryId: 1,
        cashOnHand: 1,
        "currencyBalances.personal": 1,
        "currencyBalances.savings": 1,
        "currencyBalances.campaign": 1,
      },
    }
  );
  for (const c of await charCursor.toArray()) {
    const id = c._id.toString();
    const personal = c.currencyBalances?.personal;
    if (personal) {
      for (const [cur, amt] of Object.entries(personal)) {
        if (typeof amt === "number") {
          add(balances, accountId("character", id, cur as CurrencyCode), toAnchor(amt, cur, rates));
        }
      }
    } else if (typeof c.cashOnHand === "number") {
      const cur = mapCurrency(c.countryId, preset);
      add(
        balances,
        accountId("character", id, cur),
        toAnchorWithEraFallback(c.cashOnHand, cur, rates, preset)
      );
    }
    // The campaign wallet is denominated in the character's active home currency.
    const campaign = c.currencyBalances?.campaign;
    if (typeof campaign === "number") {
      const cur = mapCurrency(c.countryId, preset);
      add(
        balances,
        accountId("character_campaign", id, cur),
        toAnchorWithEraFallback(campaign, cur, rates, preset)
      );
    }
    const savings = c.currencyBalances?.savings;
    if (savings) {
      for (const [cur, amt] of Object.entries(savings)) {
        if (typeof amt === "number") {
          add(
            balances,
            accountId("character_savings", id, cur as CurrencyCode),
            toAnchor(amt, cur, rates)
          );
        }
      }
    }
  }

  // Organization funds use balanceLocal, the same authoritative native cash
  // field as M2. balanceUsd remains a legacy UI fallback, never copied/minted here.
  const customFounders = new Map(
    (
      await customInternationalOrganizationsCollection<{
        id: string;
        foundingMembers?: CountryId[];
      }>(db)
        .find({}, { projection: { id: 1, foundingMembers: 1 } })
        .toArray()
    ).map((row) => [row.id, row.foundingMembers?.[0] ?? "US"])
  );
  const organizationFunds = organizationFundsCollection<{
    organizationId: string;
    currencyCountryId?: CountryId;
    balanceLocal?: number;
  }>(db);
  for await (const fund of organizationFunds.find(
    {},
    { projection: { organizationId: 1, currencyCountryId: 1, balanceLocal: 1 } }
  )) {
    if (typeof fund.balanceLocal !== "number") continue;
    const country = organizationFundCountry(
      fund.organizationId,
      fund.currencyCountryId,
      customFounders
    );
    const currency = countryCurrency(country, preset);
    add(
      balances,
      accountId("org", fund.organizationId, currency),
      toAnchor(fund.balanceLocal, currency, rates)
    );
  }

  // --- Corporations: liquidCapital -------------------------------------------
  const corps = corporationsCollection<{
    _id: ObjectId;
    countryId?: string;
    liquidCapital?: number;
    pendingOperatingCash?: number;
    operatingReserveBalance?: number;
    liquidCurrencyCode?: CurrencyCode;
  }>(db);
  const corpCursor = corps.find<Buffer>(
    {},
    {
      raw: true,
      batchSize: BALANCE_BATCH_SIZE,
      projection: {
        countryId: 1,
        liquidCapital: 1,
        pendingOperatingCash: 1,
        operatingReserveBalance: 1,
        liquidCurrencyCode: 1,
      },
    }
  );
  for (const corp of decodeCorporationSnapshots(await corpCursor.toArray())) {
    if (typeof corp.liquidCapital !== "number") continue;
    const cur = snapshotCorporationCurrency(corp, preset);
    add(
      balances,
      accountId("corporation", corp._id.toString(), cur),
      toAnchor(
        corp.liquidCapital + (corp.pendingOperatingCash ?? 0) + (corp.operatingReserveBalance ?? 0),
        cur,
        rates
      )
    );
  }

  // --- Parties: treasury (home currency of the party's country) --------------
  // Collection is `politicalParties` (there is no `parties` collection) - the
  // party `subjectId` on financialTxLog rows is the politicalParties `_id`, so
  // this is the balance the party primary legs reconcile against.
  const parties = politicalPartiesCollection<{
    _id: ObjectId;
    treasury?: number;
    countryId?: string;
  }>(db);
  const partyCursor = parties.find({}, { projection: { treasury: 1, countryId: 1 } });
  for await (const p of partyCursor) {
    if (typeof p.treasury !== "number") continue;
    const cur = countryCurrency(p.countryId, preset);
    add(balances, accountId("party", p._id.toString(), cur), toAnchor(p.treasury, cur, rates));
  }

  // --- Governments: federalBudget treasuryBalance ----------------------------
  const producerWalletCursor = producerEconomyAccountsCollection(db).find(
    { worldEpoch: gameState?.worldEpochId ?? "" },
    { batchSize: BALANCE_BATCH_SIZE, projection: { currency: 1, cash: 1 } }
  );
  // A wallet in a currency with no live rate is valued at the authored era rate
  // its settlement legs use, and at 1:1 only when none exists, so one legacy
  // wallet cannot abort the whole snapshot. A wallet whose currency is not a
  // ledger currency has no legs to reconcile and is skipped rather than thrown.
  for (const wallet of await producerWalletCursor.toArray()) {
    const currency = ZOD_CURRENCY_ENUM.find((code) => code === wallet.currency);
    if (!currency || !Number.isFinite(wallet.cash)) continue;
    add(
      balances,
      accountId("economy_wallet", wallet._id, currency),
      toAnchorWithEraFallback(
        wallet.cash,
        currency,
        rates,
        gameState?.preset ?? DEFAULT_SEED_PRESET
      )
    );
  }
  const accountValuations: NonNullable<BalanceSnapshot["accountValuations"]> = {};
  const budgets = federalBudgetCollection<{
    countryId?: string;
    treasuryBalance?: number;
    treasuryCashLocal?: number;
    currencyCode?: CurrencyCode;
  }>(db);
  const targets = treasuryCashLedgerEnabled
    ? await loadResetTreasuryCashTargetsFromGameState(db, gameState)
    : undefined;
  const budgetCursor = budgets.find(
    {},
    {
      projection: {
        countryId: 1,
        treasuryBalance: 1,
        currencyCode: 1,
        ...(treasuryCashLedgerEnabled ? { treasuryCashLocal: 1 } : {}),
      },
    }
  );
  for await (const b of budgetCursor) {
    if (typeof b.treasuryBalance !== "number" || !b.countryId) continue;
    const cur = snapshotTreasuryCurrency(b, preset);
    const account = accountId("government", b.countryId, cur);
    const valuation = treasuryAnchorValuation({
      countryId: b.countryId,
      currencyCode: cur,
      preset: gameState?.preset ?? DEFAULT_SEED_PRESET,
      observedRate: rates.get(cur),
    });
    // Match the actual treasury receipt denominator. Keep this account-specific:
    // a budget-only authored valuation is not an exchangeRates trading quote.
    accountValuations[account] = valuation;
    add(balances, account, b.treasuryBalance / valuation.anchorRate);
    const spendable = targets?.get(b.countryId)?.cashLocal ?? b.treasuryCashLocal;
    if (treasuryCashLedgerEnabled && typeof spendable === "number") {
      add(
        balances,
        accountId("government_cash", b.countryId, cur),
        spendable / valuation.anchorRate
      );
      accountValuations[accountId("government_cash", b.countryId, cur)] = valuation;
    }
  }

  // --- NPP investment cash (anchor-backed) -------------------------------
  // NPP investment cash is authoritative in nppInvestmentCashAnchor rather
  // than a local wallet. The account suffix is the NPP home currency so it
  // matches financialTxLog subject rows; the stored balance is already in ₳.
  // NPP is included in REAL_ACCOUNT_KINDS so uncovered investment writers
  // surface as amber stock-vs-flow findings instead of being hidden.
  const npps = nppsCollection<{
    _id: ObjectId;
    countryId?: string;
    nppInvestmentCashAnchor?: number;
  }>(db);
  const nppCursor = npps.find<Buffer>(
    {},
    {
      raw: true,
      batchSize: BALANCE_BATCH_SIZE,
      projection: { countryId: 1, nppInvestmentCashAnchor: 1 },
    }
  );
  for (const npp of decodeNppCashSnapshots(await nppCursor.toArray())) {
    if (typeof npp.nppInvestmentCashAnchor !== "number") continue;
    add(
      balances,
      accountId("npp", npp._id.toString(), countryCurrency(npp.countryId, preset)),
      npp.nppInvestmentCashAnchor
    );
  }

  // --- Index funds: cashAnchor (already ₳, like NPP cash) -------------------
  // The cash leg every holder↔fund movement settles against. Holdings, bond
  // allocations and queued redemptions are asset/liability accounts the shadow
  // ledger does not carry; only the cash leg is a money balance. Every fund
  // cash write carries a fund-subject ledger row against this key, so those
  // flows do not read as divergences.
  const funds = indexFundsCollection<{
    _id: ObjectId;
    anchorCurrencyCode?: CurrencyCode;
    cashAnchor?: number;
  }>(db);
  const fundCursor = funds.find({}, { projection: { anchorCurrencyCode: 1, cashAnchor: 1 } });
  for await (const fund of fundCursor) {
    if (typeof fund.cashAnchor !== "number") continue;
    add(
      balances,
      accountId("fund", fund._id.toString(), fund.anchorCurrencyCode ?? "USD"),
      fund.cashAnchor
    );
  }

  // Pending cash belongs to the subscriber and stays outside fund NAV and bank capital.
  const subscriptions = indexFundCommandsCollection<{
    _id: string;
    subscription: { amountAnchor: number; currency: CurrencyCode };
  }>(db);
  const subscriptionCursor = subscriptions.find(
    { "subscription.status": "queued" },
    { projection: { "subscription.amountAnchor": 1, "subscription.currency": 1 } }
  );
  for await (const order of subscriptionCursor) {
    add(
      balances,
      accountId("fund_subscription_escrow", order._id, order.subscription.currency),
      order.subscription.amountAnchor
    );
  }

  // --- Pension schemes: cash paid in and not yet invested (₳) --------------
  // `assetsAnchor` is the cash balance the contribution/benefit/subscribe rows
  // move. `investedValueAnchor` is deliberately excluded: it is a
  // marked-to-market cache of the scheme's fund units that reprices without
  // any flow, so snapshotting it would alarm on valuation drift.
  const schemes = pensionSchemesCollection<{
    _id: ObjectId;
    countryId?: string;
    assetsAnchor?: number;
  }>(db);
  const schemeCursor = schemes.find({}, { projection: { countryId: 1, assetsAnchor: 1 } });
  for await (const scheme of schemeCursor) {
    if (typeof scheme.assetsAnchor !== "number") continue;
    // Same source as the emit side (schemeInvesting/pensionBenefits use
    // COUNTRY_CURRENCY_MAP) so leg and snapshot keys match by construction.
    add(
      balances,
      accountId("pension_scheme", scheme._id.toString(), mapCurrency(scheme.countryId)),
      scheme.assetsAnchor
    );
  }

  // --- State parties: treasury (native, converted to ₳) --------------------
  // `_id` is the composite `${stateId}_${partySequentialId}` key the dues and
  // transfer rows carry in `meta.statePartyKey`, so it is the account ref.
  const stateParties = statePartyOrgCollection<{
    _id: string;
    countryId?: string;
    treasury?: number;
  }>(db);
  const statePartyCursor = stateParties.find(
    {},
    { batchSize: BALANCE_BATCH_SIZE, projection: { countryId: 1, treasury: 1 } }
  );
  for (const sp of await statePartyCursor.toArray()) {
    if (typeof sp.treasury !== "number") continue;
    const cur = mapCurrency(sp.countryId, preset);
    add(balances, accountId("state_party", String(sp._id), cur), toAnchor(sp.treasury, cur, rates));
  }

  return { balances, anchorRates: Object.fromEntries(rates), accountValuations };
}

/**
 * Emit-side currency for scheme/state-party balances. The tx rows for these
 * accounts are denominated via COUNTRY_CURRENCY_MAP (see schemeInvesting.ts,
 * pensionBenefits.ts, nppFundGeneration.ts), so the snapshot must use the same
 * map or leg and snapshot keys diverge by currency segment.
 */
/** Currency of a `state_party:` account, backed by statePartyOrg.treasury. */
export function snapshotStatePartyCurrency(countryId?: string, preset?: string): CurrencyCode {
  return mapCurrency(countryId, preset);
}

/** Currency of a national `party:` account, backed by politicalParties.treasury. */
export function snapshotPartyCurrency(countryId?: string, preset?: string): CurrencyCode {
  return countryCurrency(countryId, preset);
}

function mapCurrency(countryId?: string, preset?: string): CurrencyCode {
  if (countryId && countryId in COUNTRY_CURRENCY_MAP) {
    if (preset && String(preset).trim() !== "") {
      return getSeedCurrencyCode(countryId as CountryId, preset);
    }
    return (COUNTRY_CURRENCY_MAP as Record<string, CurrencyCode>)[countryId];
  }
  return "USD";
}

/** Currency of a corporation's `corporation:` account; writers witnessing liquidCapital must match. */
export function snapshotCorporationCurrency(
  corp: {
    countryId?: string;
    liquidCurrencyCode?: CurrencyCode;
  },
  preset?: string
): CurrencyCode {
  return corp.liquidCurrencyCode ?? mapCurrency(corp.countryId, preset);
}

/** Currency of a country's `government:` account, backed by federalBudget.treasuryBalance. */
export function snapshotTreasuryCurrency(
  budget: {
    countryId?: string;
    currencyCode?: CurrencyCode;
  },
  preset?: string
): CurrencyCode {
  return budget.currencyCode ?? countryCurrency(budget.countryId, preset);
}

function countryCurrency(countryId?: string, preset?: string): CurrencyCode {
  if (countryId && countryId in COUNTRY_CURRENCY_MAP && preset && String(preset).trim() !== "") {
    return getSeedCurrencyCode(countryId as CountryId, preset);
  }
  if (countryId && countryId in COUNTRY_CONFIGS) {
    return COUNTRY_CONFIGS[countryId as keyof typeof COUNTRY_CONFIGS].currencyCode;
  }
  return "USD";
}

/**
 * Write the per-turn balance snapshot. Fire-and-forget; never throws (the
 * shadow ledger must not fail turn processing).
 */
export async function writeBalanceSnapshot(
  db: Db,
  turn: number,
  opts: { rebaselined?: boolean; treasuryCashLedgerEnabled?: boolean } = {}
): Promise<number> {
  try {
    const { balances, anchorRates, accountValuations } = await collectBalanceState(
      db,
      opts.treasuryCashLedgerEnabled === true
    );
    const now = new Date();
    // Keep the stored identity on replay. A replacement carrying a new _id is
    // rejected by Mongo as an immutable-field change.
    await balanceSnapshotsCollection<BalanceSnapshot>(db).updateOne(
      { turn },
      {
        $set: {
          createdAt: now,
          balances,
          anchorRates,
          accountValuations,
          ...(opts.rebaselined ? { rebaselined: true } : {}),
        },
        ...(opts.rebaselined ? {} : { $unset: { rebaselined: "" } }),
        $setOnInsert: { _id: new ObjectId() },
      },
      { upsert: true }
    );
    return Object.keys(balances).length;
  } catch (err) {
    Sentry.captureException(err, { extra: { phase: "writeBalanceSnapshot", turn } });
    return 0;
  }
}

/**
 * Capture balances immediately before the one phase that reprices every
 * currency. Reconciliation uses this checkpoint to separate cash movement
 * from the valuation change caused by forexTurn.
 */
export async function writePreForexBalanceCheckpoint(
  db: Db,
  turn: number,
  opts: { treasuryCashLedgerEnabled?: boolean } = {}
): Promise<number> {
  try {
    const { balances, anchorRates, accountValuations } = await collectBalanceState(
      db,
      opts.treasuryCashLedgerEnabled === true
    );
    const now = new Date();
    await balanceSnapshotCheckpointsCollection<BalanceSnapshot>(db).updateOne(
      { turn },
      {
        $set: { createdAt: now, balances, anchorRates, accountValuations },
        $setOnInsert: { _id: new ObjectId() },
      },
      { upsert: true }
    );
    return Object.keys(balances).length;
  } catch (err) {
    Sentry.captureException(err, { extra: { phase: "writePreForexBalanceCheckpoint", turn } });
    return 0;
  }
}

export async function loadBalanceSnapshot(db: Db, turn: number): Promise<BalanceSnapshot | null> {
  return balanceSnapshotsCollection<BalanceSnapshot>(db).findOne({ turn });
}

export async function loadPreForexBalanceCheckpoint(
  db: Db,
  turn: number
): Promise<BalanceSnapshot | null> {
  return balanceSnapshotCheckpointsCollection<BalanceSnapshot>(db).findOne({ turn });
}
