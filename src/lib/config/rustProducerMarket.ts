export type RustProducerMarketMode = "off" | "shadow" | "on";

export function rustProducerMarketMode(): RustProducerMarketMode {
  const raw = process.env.AHD_RUST_PRODUCER_MARKET?.trim().toLowerCase();
  if (raw === "on" || raw === "shadow") return raw;
  return "off";
}

export function nativeProducerMarketEnabled(): boolean {
  return process.env.AHD_NATIVE_PRODUCER_MARKET === "on";
}
