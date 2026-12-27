"use client";

import Link from "next/link";
import { CountryFlag } from "@/components/CountryFlag";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import { countryUrl } from "@/lib/urls";
import type { WorldTradeLedger } from "@/lib/trade/queries/worldTradeLedger";

/**
 * Commodity Flows - each tradeable good with its top net importer (left) and
 * top net exporter (right), ranked by world traded volume. Surplus/deficit use
 * semantic success/error tokens.
 */
export default function CommoditiesView({ ledger }: { ledger: WorldTradeLedger }) {
  const { formatAmountChip } = useCurrency();
  const nameOf = (code: string) => ledger.meta.countries.find((c) => c.code === code)?.name ?? code;

  return (
    <div className="rounded-xl border border-card-border bg-card p-4 shadow-card sm:p-5">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-body-lg font-bold text-foreground">
          Commodity flows{" "}
          <span className="font-normal text-muted">· who the world is long &amp; short</span>
        </h3>
        <span className="text-body-sm text-muted">top net importer ◀ · ▶ top net exporter</span>
      </div>

      {ledger.commodities.length === 0 && (
        <p className="py-6 text-center text-body text-muted">No commodities are trading yet.</p>
      )}

      {ledger.commodities.map((c) => {
        const im = c.topImporter;
        const ex = c.topExporter;
        const mx = Math.max(1, Math.abs(im?.net ?? 0), Math.abs(ex?.net ?? 0));
        const imPct = im ? ((Math.abs(im.net) / mx) * 100).toFixed(1) + "%" : "0%";
        const exPct = ex ? ((Math.abs(ex.net) / mx) * 100).toFixed(1) + "%" : "0%";
        return (
          <div
            key={c.key}
            className="flex flex-col gap-2 border-t border-card-border py-3 transition-colors first:border-t-0 hover:bg-card-elevated/30 sm:flex-row sm:items-center sm:gap-3"
          >
            <div className="flex items-center gap-3 sm:w-52 sm:shrink-0">
              <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md border border-card-border bg-card-elevated font-mono text-body-sm font-bold text-primary">
                {c.icon}
              </span>
              <div className="min-w-0">
                <div className="truncate text-body font-semibold text-foreground">{c.label}</div>
                <div className="font-mono text-body-sm text-muted">
                  traded {formatAmountChip(c.worldVolume)}
                </div>
              </div>
            </div>
            <div className="flex flex-1 items-center gap-2 sm:gap-3">
              <div className="flex w-24 shrink-0 items-center justify-end gap-1.5 sm:w-28">
                <span className="font-mono text-body-sm font-bold tabular-nums text-error">
                  {im ? formatAmountChip(im.net) : "-"}
                </span>
                {im && (
                  <Link
                    href={countryUrl(im.code)}
                    title={nameOf(im.code)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-card-border bg-card-elevated px-1.5 py-0.5 font-mono text-body-sm font-semibold text-foreground hover:border-primary/40 hover:text-primary"
                  >
                    <CountryFlag country={im.code as CountryId} size="sm" />
                    <span>{im.code}</span>
                  </Link>
                )}
              </div>
              <div className="flex min-w-[64px] flex-1 items-center">
                <div className="flex flex-1 justify-end">
                  <div className="h-3 rounded-l-sm bg-error" style={{ width: imPct }} />
                </div>
                <div className="h-5 w-px bg-card-border" />
                <div className="flex flex-1 justify-start">
                  <div className="h-3 rounded-r-sm bg-success" style={{ width: exPct }} />
                </div>
              </div>
              <div className="flex w-24 shrink-0 items-center justify-start gap-1.5 sm:w-28">
                {ex && (
                  <Link
                    href={countryUrl(ex.code)}
                    title={nameOf(ex.code)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-card-border bg-card-elevated px-1.5 py-0.5 font-mono text-body-sm font-semibold text-foreground hover:border-primary/40 hover:text-primary"
                  >
                    <CountryFlag country={ex.code as CountryId} size="sm" />
                    <span>{ex.code}</span>
                  </Link>
                )}
                <span className="font-mono text-body-sm font-bold tabular-nums text-success">
                  {ex ? formatAmountChip(ex.net) : "-"}
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
