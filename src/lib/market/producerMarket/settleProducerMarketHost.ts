import { settleProducerMarket } from "./rules";
import {
  diffProducerMarketResults,
  runRustSettleProducerMarket,
  rustProducerMarketMode,
} from "./rustBridge";

export function settleProducerMarketOnHost(input: Parameters<typeof settleProducerMarket>[0]) {
  const mode = rustProducerMarketMode();
  if (mode === "on") {
    const rustResult = runRustSettleProducerMarket(input);
    if (rustResult) return rustResult;
  }

  const tsResult = settleProducerMarket(input);
  if (mode === "shadow") {
    const rustResult = runRustSettleProducerMarket(input);
    if (rustResult) diffProducerMarketResults(tsResult, rustResult);
  }
  return tsResult;
}
