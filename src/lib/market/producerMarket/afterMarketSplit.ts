import { laneKeyOf } from "./laneKey";
import { cutShortCreditAccounts } from "./planningCreditClosure";
import type { bindPreparedProductionMarket } from "./rustPreparedMarket";
import type { ProducerOffer, PurchaseOrder } from "./rules";
import type { settleProducerMarketOnHost } from "./settleProducerMarketHost";
import { addStageTiming, type StageTimings } from "./stageTimings";
import { residualWideEconomyBuyers } from "./wideEconomyRules";

type PreparedSplit = Pick<
  ReturnType<typeof bindPreparedProductionMarket>,
  "settleUntilAfterMarket" | "patchAfterMarketOrders" | "finishAfterMarket"
>;
type MarketResult = ReturnType<typeof settleProducerMarketOnHost>;

export function indexById<T extends { id: string }>(rows: readonly T[]): Map<string, T> {
  const index = new Map<string, T>();
  for (const row of rows) index.set(row.id, row);
  return index;
}

/** Run Phases 0–4 once, patch after-market wide buyers, and finish Phases 5–8. */
export function runAfterMarketSplit(args: {
  splitReady: PreparedSplit;
  trackCountryBooks: boolean;
  baseConsumerOrders: PurchaseOrder[];
  buyerLines: readonly PurchaseOrder[];
  offers: readonly ProducerOffer[];
  skipWide?: (commodity: string) => boolean;
  hasInputCredit: boolean;
  finalCutCredit: Parameters<typeof cutShortCreditAccounts>[1];
  trialRuns: number;
  lap: (name: keyof StageTimings) => void;
  timings: StageTimings | undefined;
}): {
  ran: boolean;
  market?: MarketResult;
  consumerOrders: PurchaseOrder[];
  preparedBuyers?: PurchaseOrder[];
  trialRuns: number;
  creditCut: boolean;
} {
  let trialRuns = args.trialRuns;
  const trialsBeforeFinal = trialRuns;
  trialRuns++;
  const preview = args.splitReady.settleUntilAfterMarket({
    trackCountryBooks: args.trackCountryBooks,
    omitReceiptFills: false,
  });
  args.lap("finalClearingMs");
  addStageTiming(args.timings, "finalClearingTrialRuns", trialRuns - trialsBeforeFinal);
  const wideBuyers = residualWideEconomyBuyers({
    buyerLines: args.buyerLines,
    plantOffers: args.offers,
    offerResults: indexById(preview.offers),
    laneKey: laneKeyOf,
    ...(args.skipWide ? { skip: args.skipWide } : {}),
  });
  const trialsBeforeResidual = trialRuns;
  const patched = wideBuyers.length === 0 || args.splitReady.patchAfterMarketOrders(wideBuyers);
  if (!patched) {
    return { ran: false, consumerOrders: args.baseConsumerOrders, trialRuns, creditCut: false };
  }
  const consumerOrders =
    wideBuyers.length > 0 ? [...args.baseConsumerOrders, ...wideBuyers] : args.baseConsumerOrders;
  const splitMarket = args.splitReady.finishAfterMarket();
  const creditCut =
    args.hasInputCredit && cutShortCreditAccounts(splitMarket.accounts, args.finalCutCredit);
  if (creditCut) {
    return { ran: false, consumerOrders: args.baseConsumerOrders, trialRuns, creditCut: true };
  }
  args.lap("residualClearingMs");
  addStageTiming(args.timings, "residualTrialRuns", trialRuns - trialsBeforeResidual);
  return {
    ran: true,
    market: splitMarket,
    consumerOrders,
    preparedBuyers: wideBuyers.length > 0 ? consumerOrders : undefined,
    trialRuns,
    creditCut: false,
  };
}

type ResidualOfferResult =
  Parameters<typeof residualWideEconomyBuyers>[0]["offerResults"] extends ReadonlyMap<
    string,
    infer V
  >
    ? V & { id: string }
    : never;

export function resolveResidualWideBuyers(args: {
  willHaveResidual: boolean;
  buyerLines: readonly PurchaseOrder[];
  offers: readonly ProducerOffer[];
  offerResults: readonly ResidualOfferResult[];
  skipWide?: (commodity: string) => boolean;
}): PurchaseOrder[] {
  if (!args.willHaveResidual) return [];
  return residualWideEconomyBuyers({
    buyerLines: args.buyerLines,
    plantOffers: args.offers,
    offerResults: indexById(args.offerResults),
    laneKey: laneKeyOf,
    ...(args.skipWide ? { skip: args.skipWide } : {}),
  });
}
