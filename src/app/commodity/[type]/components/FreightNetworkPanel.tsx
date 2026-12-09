import type { CommodityDetail } from "../types";
import type { CountryId } from "@/lib/constants/countries";
import { getStateDisplayName } from "@/lib/commodity-map/commodityRegionMappings";
import { formatUnits } from "../lib/helpers";
import { useTranslations } from "next-intl";

export default function FreightNetworkPanel({ data }: { data: CommodityDetail }) {
  const t = useTranslations("corporations.freightNetwork");
  const network = data.freightNetwork;
  if (!network) return null;

  const rows = Object.entries(network.states)
    .map(([stateId, freight]) => ({
      stateId,
      countryId: (data.stateCountryMap?.[stateId] ?? "US") as CountryId,
      ...freight,
    }))
    .sort((a, b) => (b.fullCapacityOneHopEstimate ?? -1) - (a.fullCapacityOneHopEstimate ?? -1));

  const totals = rows.reduce(
    (sum, row) => ({
      estimate: sum.estimate + (row.fullCapacityOneHopEstimate ?? 0),
      load: sum.load + row.observedLoad,
      capacity: sum.capacity + row.capacity,
    }),
    { estimate: 0, load: 0, capacity: 0 }
  );
  const unavailableStates = rows.filter((row) => row.fullCapacityOneHopEstimate == null).length;

  return (
    <details className="mb-6 rounded-xl border border-card-border bg-card open:overflow-hidden">
      <summary className="cursor-pointer rounded-xl px-5 py-3 text-body font-semibold text-foreground hover:bg-background/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
        {t("title")}
      </summary>
      <div className="border-t border-card-border px-5 py-3">
        <p className="mt-1 text-body text-muted">
          {t("explanation")}
          {unavailableStates > 0 && t("unavailableStates", { count: unavailableStates })}
        </p>
      </div>
      <div className="overflow-x-auto px-5 pb-4">
        <table className="w-full min-w-[640px] text-body">
          <thead>
            <tr className="border-b border-card-border text-left text-body-sm font-semibold text-muted">
              <th className="py-2">{t("state")}</th>
              <th className="py-2 text-right">{t("oneHopEstimate")}</th>
              <th className="py-2 text-right">
                {t("observedLoad", {
                  turnLabel: network.turn == null ? "" : t("turnLabel", { turn: network.turn }),
                })}
              </th>
              <th className="py-2 text-right">{t("capacity")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.stateId} className="border-b border-card-border/30 last:border-0">
                <td className="py-2 font-medium text-foreground">
                  {getStateDisplayName(row.countryId, row.stateId)}
                </td>
                <td className="py-2 text-right tabular-nums text-foreground">
                  {row.fullCapacityOneHopEstimate == null
                    ? t("estimateUnavailable")
                    : formatUnits(row.fullCapacityOneHopEstimate, "TEU/turn")}
                </td>
                <td className="py-2 text-right tabular-nums text-muted">
                  {formatUnits(row.observedLoad, "TEU/turn")}
                </td>
                <td className="py-2 text-right tabular-nums text-muted">
                  {formatUnits(row.capacity, "TEU/turn")}
                </td>
              </tr>
            ))}
            <tr className="border-t border-card-border font-semibold">
              <td className="py-2 text-foreground">
                {unavailableStates > 0 ? t("subtotal") : t("total")}
              </td>
              <td className="py-2 text-right tabular-nums text-foreground">
                {formatUnits(totals.estimate, "TEU/turn")}
              </td>
              <td className="py-2 text-right tabular-nums text-muted">
                {formatUnits(totals.load, "TEU/turn")}
              </td>
              <td className="py-2 text-right tabular-nums text-muted">
                {formatUnits(totals.capacity, "TEU/turn")}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  );
}
