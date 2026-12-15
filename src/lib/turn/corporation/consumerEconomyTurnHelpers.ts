/**
 * Turn-level helpers for the modular opt-in consumer economy stages:
 * loads equity/bond market pools and central bank deposit pools only when
 * requested, and applies state welfare, optional public-float income, native
 * tiered `HouseholdSpec` planning, and guarded household bank deposit moves.
 */
import type { Db } from "mongodb";
import type { CommodityType } from "@/lib/constants/commodities";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { currencyForCountry } from "@/lib/currency/sectorFxSpread";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { equityMarketPoolsCollection } from "@/lib/db/repositories/equityMarketPools";
import { incomeIndexByState } from "@/lib/market/rules/demandCurve";
import {
  householdDemandSpecs,
  type HouseholdSpec,
} from "@/lib/market/producerMarket/householdDemandRules";
import {
  applyMobilityWeightsToProducts,
  type MobilityHouseholdWeights,
} from "@/lib/market/producerMarket/rules/mobilityDemand";
import type { PurchaseOrder } from "@/lib/market/producerMarket/producerQuotes";
import { shadowBook } from "@/lib/market/producerMarket/shadowCarryRules";
import {
  buildTieredHouseholdOverlay,
  type ConsumerDemandOverlay,
  type MarketPoolSnapshot,
} from "./consumerEconomyDemand";
import type { CorporationLookups } from "./types";

/** Reads only the collections required by the active opt-in stages. */
export async function loadConsumerEconomyPoolsAndBanks(
  db: Db,
  countryCurrency: ReadonlyMap<string, CurrencyCode>,
  rateOf: (code: string | null | undefined) => number,
  options: { loadPools: boolean; loadBanks: boolean } = { loadPools: true, loadBanks: true }
): Promise<{
  equityPools: MarketPoolSnapshot[];
  bondPools: MarketPoolSnapshot[];
  centralBankExternalBroadMoneyByCountry: Map<string, number>;
  centralBankCashLocalById: Map<string, number>;
}> {
  const [rawEquityPools, rawBondPools, rawCentralBanks] = await Promise.all([
    options.loadPools
      ? equityMarketPoolsCollection<{
          _id: string;
          cashLocal?: number;
          targetCashLocal?: number;
          lifetime?: { dividendsIn?: number };
        }>(db)
          .find(
            {},
            { projection: { _id: 1, cashLocal: 1, targetCashLocal: 1, "lifetime.dividendsIn": 1 } }
          )
          .toArray()
      : Promise.resolve([]),
    options.loadPools
      ? bondMarketPoolsCollection<{
          _id: string;
          cashLocal?: number;
          targetCashLocal?: number;
          lifetime?: { couponsIn?: number };
        }>(db)
          .find(
            {},
            { projection: { _id: 1, cashLocal: 1, targetCashLocal: 1, "lifetime.couponsIn": 1 } }
          )
          .toArray()
      : Promise.resolve([]),
    options.loadBanks
      ? centralBanksCollection<{
          _id: string;
          countryId?: string;
          externalBroadMoney?: number;
        }>(db)
          .find({}, { projection: { _id: 1, countryId: 1, externalBroadMoney: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);

  const centralBankExternalBroadMoneyByCountry = new Map<string, number>();
  const centralBankCashLocalById = new Map<string, number>();
  for (const cb of rawCentralBanks) {
    const local = Math.max(0, cb.externalBroadMoney ?? 0);
    centralBankCashLocalById.set(String(cb._id), local);
    if (!cb.countryId) continue;
    const rate = rateOf(countryCurrency.get(cb.countryId));
    if (local > 0) centralBankExternalBroadMoneyByCountry.set(cb.countryId, local / rate);
  }
  const equityPools = rawEquityPools.map((p) => ({
    currencyCode: String(p._id),
    cashLocal: Math.max(0, p.cashLocal ?? 0),
    targetCashLocal: Math.max(0, p.targetCashLocal ?? 0),
    lifetimeYieldInLocal: Math.max(0, p.lifetime?.dividendsIn ?? 0),
  }));
  const bondPools = rawBondPools.map((p) => ({
    currencyCode: String(p._id),
    cashLocal: Math.max(0, p.cashLocal ?? 0),
    targetCashLocal: Math.max(0, p.targetCashLocal ?? 0),
    lifetimeYieldInLocal: Math.max(0, p.lifetime?.couponsIn ?? 0),
  }));
  return {
    equityPools,
    bondPools,
    centralBankExternalBroadMoneyByCountry,
    centralBankCashLocalById,
  };
}

/** Applies state welfare, optional float income, native tiered specs, and guarded bank deposit moves. */
export function applyConsumerEconomyHouseholdFlows(input: {
  enableBankDeposits: boolean;
  enableIncomeTiers: boolean;
  wholeUnits: boolean;
  priceHeadroom: number;
  useDemandCurve: boolean;
  incomeIndexByState?: ReadonlyMap<string, number>;
  tagCountry: (countryId: string | undefined) => { countryId?: string };
  basket: Readonly<Partial<Record<CommodityType, number>>>;
  mobilityWeightsByState?: ReadonlyMap<string, MobilityHouseholdWeights>;
  consumerOverlay: ConsumerDemandOverlay | null;
  pensionTransfers?: readonly { walletId: string; countryId: string; amount: number }[];
  federalHouseholdTransfers: readonly { walletId: string; countryId: string; amount: number }[];
  newIncomeByWallet?: ReadonlyMap<string, number>;
  householdOpening: Map<string, number>;
  lookups: CorporationLookups;
  householdWallets: ReadonlyMap<string, { accountId: string; stateId: string; countryId: string }>;
  wageBillByWallet: ReadonlyMap<string, number>;
  priorHouseholdBankDepositByState?: Readonly<Record<string, number>>;
  centralBankExternalBroadMoneyByCountry?: ReadonlyMap<string, number>;
  refPrice: (commodity: CommodityType, stateId: string) => number | null;
}) {
  const { consumerOverlay, householdOpening } = input;
  const stateWelfareTransfers = consumerOverlay?.stateWelfareTransfers ?? [];
  const transferByWallet = new Map<
    string,
    { walletId: string; countryId: string; amount: number; privatePensionAnchor?: number }
  >();
  for (const t of [
    ...input.federalHouseholdTransfers,
    ...(input.pensionTransfers ?? []),
    ...stateWelfareTransfers,
  ]) {
    const prev = transferByWallet.get(t.walletId);
    if (prev) prev.amount += t.amount;
    else
      transferByWallet.set(t.walletId, {
        walletId: t.walletId,
        countryId: t.countryId,
        amount: t.amount,
      });
  }
  for (const t of input.pensionTransfers ?? []) {
    const row = transferByWallet.get(t.walletId)!;
    row.privatePensionAnchor = (row.privatePensionAnchor ?? 0) + t.amount;
  }
  const householdTransfers = [...transferByWallet.values()].sort((a, b) =>
    a.walletId < b.walletId ? -1 : 1
  );
  const householdTransferTotal = householdTransfers.reduce((sum, t) => sum + t.amount, 0);
  // Federal and private pension transfers already entered opening cash before spending support.
  // credit enacted state welfare transfers here so they add on top of baseline spending power.
  for (const t of stateWelfareTransfers) {
    householdOpening.set(t.walletId, (householdOpening.get(t.walletId) ?? 0) + t.amount);
  }
  const floatPoolTransfers = consumerOverlay?.floatPoolTransfers ?? [];
  const floatPoolHouseholdIncomeAnchor = consumerOverlay?.floatPoolHouseholdIncomeAnchor ?? 0;
  for (const [walletId, amountAnchor] of consumerOverlay?.floatPoolAnchorByWallet ?? []) {
    if (amountAnchor > 0) {
      householdOpening.set(walletId, (householdOpening.get(walletId) ?? 0) + amountAnchor);
    }
  }
  const welfareByWallet = new Map<string, number>();
  for (const t of householdTransfers) {
    welfareByWallet.set(t.walletId, (welfareByWallet.get(t.walletId) ?? 0) + t.amount);
  }
  const capitalAndTopUpByWallet = new Map<string, number>(
    consumerOverlay?.floatPoolAnchorByWallet ?? []
  );
  for (const [walletId, amount] of input.newIncomeByWallet ?? []) {
    if (amount > 0) {
      capitalAndTopUpByWallet.set(walletId, (capitalAndTopUpByWallet.get(walletId) ?? 0) + amount);
    }
  }
  const tieredOverlay =
    input.enableBankDeposits || input.enableIncomeTiers
      ? buildTieredHouseholdOverlay({
          lookups: input.lookups,
          householdWallets: input.householdWallets,
          preWageCashByWallet: householdOpening,
          wageIncomeByWallet: input.wageBillByWallet,
          welfareIncomeByWallet: welfareByWallet,
          capitalIncomeByWallet: capitalAndTopUpByWallet,
          privateHealthcareAccessByState: consumerOverlay?.privateHealthcareAccessByState,
          mobilityWeightsByState: input.mobilityWeightsByState,
          priorHouseholdBankDepositByState: input.priorHouseholdBankDepositByState,
          centralBankExternalBroadMoneyByCountry: input.centralBankExternalBroadMoneyByCountry,
          referencePrice: input.refPrice,
          basket: input.basket,
          priceHeadroom: input.priceHeadroom,
          useDemandCurve: input.useDemandCurve,
          incomeIndexByState: input.incomeIndexByState,
          tagCountry: input.tagCountry,
          enableIncomeTiers: input.enableIncomeTiers,
          enableBankDeposits: input.enableBankDeposits,
          wholeUnits: input.wholeUnits,
        })
      : null;
  const householdBankTransfers = tieredOverlay?.householdBankTransfers ?? [];
  for (const bt of householdBankTransfers) {
    householdOpening.set(
      bt.walletId,
      Math.max(0, (householdOpening.get(bt.walletId) ?? 0) - bt.netDepositAnchor)
    );
  }
  return {
    householdTransfers,
    householdTransferTotal,
    floatPoolTransfers,
    floatPoolHouseholdIncomeAnchor,
    tieredHouseholdSpecs: tieredOverlay?.tieredHouseholdSpecs ?? ([] as HouseholdSpec[]),
    householdBankTransfers,
    householdBankDepositsAnchor: tieredOverlay?.householdBankDepositsAnchor ?? 0,
    householdBankWithdrawalsAnchor: tieredOverlay?.householdBankWithdrawalsAnchor ?? 0,
    nextHouseholdBankDepositByState:
      tieredOverlay?.nextHouseholdBankDepositByState ??
      consumerOverlay?.nextHouseholdBankDepositByState ??
      {},
  };
}

/** Builds live household demand-curve inputs (`incomeIndexByState` and `primeRatePctByState`). */
export function buildHouseholdDemandCurveInput(
  enabled: boolean | undefined,
  lookups: CorporationLookups,
  householdWallets: ReadonlyMap<string, { accountId: string; stateId: string; countryId: string }>
) {
  if (!enabled) return undefined;
  const walletStateCountry = new Map(
    [...householdWallets.values()].map((w) => [w.stateId, w.countryId] as const)
  );
  return {
    incomeIndexByState: incomeIndexByState(
      [...walletStateCountry].map(([stateId, country]) => {
        const local = lookups.stateMetricsByState?.get(stateId)?.economic?.medianIncome?.value;
        const code = currencyForCountry(country);
        const rate = (code && lookups.exchangeRatesByCurrency.get(code)) || 1;
        return { stateId, income: typeof local === "number" ? local / rate : NaN };
      })
    ),
    primeRatePctByState: new Map(
      [...walletStateCountry].flatMap(([stateId, country]) => {
        const rate = lookups.primeRateByCountry.get(country);
        return typeof rate === "number" ? [[stateId, rate] as const] : [];
      })
    ),
  };
}

/** Blends opt-in external national consumer orders with legacy wideEconomy orders. */
export function blendConsumerWideEconomyOrders(
  externalConsumerOn: boolean,
  blendShare: number,
  legacyWideEconomyOrders: readonly PurchaseOrder[],
  externalConsumerOrders: readonly PurchaseOrder[]
): PurchaseOrder[] {
  if (!externalConsumerOn || !(blendShare > 0)) return [...legacyWideEconomyOrders];
  return [
    ...(blendShare < 1
      ? legacyWideEconomyOrders.map((o) => ({
          ...o,
          units: o.units * (1 - blendShare),
          ...(o.maximumSpend != null ? { maximumSpend: o.maximumSpend * (1 - blendShare) } : {}),
        }))
      : []),
    ...externalConsumerOrders,
  ];
}

/** Builds standard non-tiered `HouseholdSpec` rows with climate, healthcare, and opt-in mobility weights. */
export function buildStandardHouseholdSpecs(input: {
  wallets: readonly { accountId: string; stateId: string; countryId: string }[];
  walletCountry: ReadonlyMap<string, string>;
  lookups: CorporationLookups;
  privateHealthcareAccessByState?: ReadonlyMap<string, number>;
  mobilityWeightsByState?: ReadonlyMap<string, MobilityHouseholdWeights>;
  activeBasket?: Readonly<Partial<Record<CommodityType, number>>>;
  demandCurve?: Parameters<typeof householdDemandSpecs>[0]["demandCurve"];
  tagCountry: (countryId: string | undefined) => { countryId?: string };
  wholeUnits: boolean;
  refPrice: (commodity: CommodityType, stateId: string) => number | null;
  priceHeadroom: number;
}): HouseholdSpec[] {
  return householdDemandSpecs({
    wallets: input.wallets,
    referencePrice: input.refPrice,
    priceHeadroom: input.priceHeadroom,
    ...(input.activeBasket ? { basket: input.activeBasket } : {}),
    ...(input.demandCurve ? { demandCurve: input.demandCurve } : {}),
  }).map((h) => {
    const energyDemand =
      (h.stateId ? input.lookups.climateEnergyDemandByState?.get(h.stateId) : undefined) || 1;
    const healthcareAccess =
      (h.stateId ? input.privateHealthcareAccessByState?.get(h.stateId) : undefined) ?? 1;
    const mobilityWeights = h.stateId ? input.mobilityWeightsByState?.get(h.stateId) : undefined;
    const countryId = input.walletCountry.get(h.accountId) ?? "";
    const baseProducts = h.products.map((p) => {
      const weightFactor =
        p.commodity === "energy"
          ? energyDemand
          : p.commodity === "healthcare_services"
            ? healthcareAccess
            : 1;
      return {
        ...p,
        ...(weightFactor !== 1 && typeof p.weight === "number"
          ? { weight: p.weight * weightFactor }
          : {}),
        book: shadowBook(p.book, p.commodity, countryId),
      };
    });
    return {
      ...h,
      ...input.tagCountry(input.walletCountry.get(h.accountId)),
      ...(input.wholeUnits ? { wholeUnits: true } : {}),
      products:
        mobilityWeights && h.stateId
          ? applyMobilityWeightsToProducts({
              products: baseProducts,
              mobilityWeights,
              stateId: h.stateId,
              countryId,
              referencePrice: input.refPrice,
              priceHeadroom: input.priceHeadroom,
            })
          : baseProducts,
    };
  });
}
