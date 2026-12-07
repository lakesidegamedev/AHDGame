export type RustProducerMarketMode = "off" | "shadow" | "on";

export function rustProducerMarketMode(): RustProducerMarketMode {
  const raw = process.env.AHD_RUST_PRODUCER_MARKET?.trim().toLowerCase();
  if (raw === "off" || raw === "shadow" || raw === "on") return raw;
  return "on";
}

export function rustProducerNativeEnabled(): boolean {
  return process.env.AHD_RUST_PRODUCER_NATIVE?.trim().toLowerCase() !== "off";
}
