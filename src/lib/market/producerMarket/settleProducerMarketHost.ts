import { settleProducerMarket } from "./rules";
import {
  diffProducerMarketResults,
  runRustSettleProducerMarket,
  rustProducerMarketMode,
} from "./rustBridge";

/**
 * Tariffs must not drop the market off the Rust kernel: the landed-price gate
 * (eligibleOfferIds) is applied in JS before packing, and the pure-JS clearing
 * is far too slow for a live turn.
 */
export function settleProducerMarketOnHost(input: Parameters<typeof settleProducerMarket>[0]) {
  const hasTariffs = input.importTariffs != null && Object.keys(input.importTariffs).length > 0;
  const mode = rustProducerMarketMode();
  if (mode === "on") {
    const rustResult = runRustSettleProducerMarket(input);
    if (rustResult) return rustResult;
  }

  const tsResult = settleProducerMarket(input);
  if (mode === "shadow" && !hasTariffs) {
    const rustResult = runRustSettleProducerMarket(input);
    if (rustResult) diffProducerMarketResults(tsResult, rustResult);
  }
  return tsResult;
}
