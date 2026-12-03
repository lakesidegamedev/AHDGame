export function electricityComparisonEnabled(): boolean {
  return process.env.AHD_ELECTRICITY_COMPARISON === "on";
}
