/**
 * Funded corporate restructuring advisory purchases (`financial_services`).
 *
 * When a parent initiates a merger, timed sector transfer, focus switch, or
 * spin-off, 80% of the upfront fee funds per-turn `financial_services` buy
 * orders on the parent's country market over the transition window, keeping
 * money conserved inside the producer economy (identical to `investmentBuyer`).
 */
import type { PublicPurchaseLine } from "./publicBuyerRules";

export interface GroupAdvisoryScheduleInput {
  countryId: string;
  startTurn: number;
  endTurn: number;
  perTurnAnchor: number;
}

export interface CountryFundingRow {
  countryId: string;
  fundingLocal: number;
  lines: PublicPurchaseLine[];
}

/**
 * Builds per-country `financial_services` lines due on `turn`.
 *
 * Inside the producer clearing engine (`producerTurnDemand.ts`), every buyer
 * account (`investmentBuyerFunding` in `capitalSpendRules.ts`, `stateTransportFunding`,
 * and `refPrice`) is denominated in anchor despite `PublicPurchaseLine.amountLocal`
 * keeping its legacy name. Keeping `perTurnAnchor` in anchor matches
 * `investmentBuyerFunding` (`costPaidAnchor * weight`) and avoids double FX conversion.
 */
export function groupAdvisoryBuyerFunding(
  corporations: ReadonlyArray<{
    groupAdvisorySchedules?: readonly GroupAdvisoryScheduleInput[];
  }>,
  turn: number
): CountryFundingRow[] {
  const byCountry = new Map<string, number>();
  for (const corp of corporations) {
    const schedules = corp.groupAdvisorySchedules;
    if (!schedules || schedules.length === 0) continue;
    for (const s of schedules) {
      if (!s.countryId) continue;
      if (turn < s.startTurn || turn > s.endTurn) continue;
      if (!Number.isFinite(s.perTurnAnchor) || !(s.perTurnAnchor > 0)) continue;
      byCountry.set(s.countryId, (byCountry.get(s.countryId) ?? 0) + s.perTurnAnchor);
    }
  }
  return [...byCountry]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([countryId, amount]) => ({
      countryId,
      fundingLocal: amount,
      lines: [{ commodity: "financial_services", book: "world", amountLocal: amount }],
    }));
}

/** Merges additional per-country purchase lines (such as advisory demand) into investmentFunding. */
export function mergeCountryFundingRows(
  base: readonly CountryFundingRow[],
  extra: readonly CountryFundingRow[]
): CountryFundingRow[] {
  if (extra.length === 0) return [...base];
  const byCountry = new Map<string, Map<string, PublicPurchaseLine>>();
  const addRow = (row: CountryFundingRow) => {
    const map = byCountry.get(row.countryId) ?? new Map<string, PublicPurchaseLine>();
    for (const line of row.lines) {
      if (!(line.amountLocal > 0)) continue;
      const key = `${line.commodity}|${line.book}|${line.stateId ?? ""}`;
      const existing = map.get(key);
      if (existing) existing.amountLocal += line.amountLocal;
      else map.set(key, { ...line });
    }
    byCountry.set(row.countryId, map);
  };
  for (const row of base) addRow(row);
  for (const row of extra) addRow(row);
  return [...byCountry]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([countryId, map]) => {
      const lines = [...map.values()].sort((a, b) =>
        `${a.commodity}|${a.book}`.localeCompare(`${b.commodity}|${b.book}`)
      );
      return {
        countryId,
        fundingLocal: lines.reduce((sum, l) => sum + l.amountLocal, 0),
        lines,
      };
    });
}
