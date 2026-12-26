"use client";

import Link from "next/link";
import { CountryFlag } from "@/components/CountryFlag";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import { countryUrl } from "@/lib/urls";
import type { WorldTradeLedger } from "@/lib/trade/queries/worldTradeLedger";
import { directionMark, directionToneClass } from "../lib/ledgerFormat";

/**
 * Trade Balance League - nations ranked by net exports, with a center-split
 * diverging bar (deficit left / surplus right). Direction is shown with ▲▼ and
 * a semantic tone token, never color alone.
 */
export default function NationsView({ ledger }: { ledger: WorldTradeLedger }) {
  const { formatAmountChip } = useCurrency();
  const maxNet = Math.max(1, ...ledger.nations.map((n) => Math.abs(n.net)));

  return (
    <div className="rounded-xl border border-card-border bg-card p-4 shadow-card sm:p-5">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-body-lg font-bold text-foreground">
          Trade balance league <span className="font-normal text-muted">· net exports, ranked</span>
        </h3>
        <span className="text-body-sm text-muted">◀ deficit · surplus ▶</span>
      </div>

      {ledger.nations.length === 0 && (
        <p className="py-6 text-center text-body text-muted">No nations are trading yet.</p>
      )}

      {ledger.nations.map((n, i) => {
        const pct = ((Math.abs(n.net) / maxNet) * 100).toFixed(1) + "%";
        return (
          <div
            key={n.code}
            className="flex flex-col gap-2 border-t border-card-border py-3 transition-colors first:border-t-0 hover:bg-card-elevated/30 sm:flex-row sm:items-center sm:gap-3"
          >
            <div className="flex items-center gap-3 sm:w-56 sm:shrink-0">
              <span
                className={`w-5 shrink-0 text-right font-mono text-body-sm font-bold tabular-nums ${
                  i === 0 ? "text-gold" : "text-muted"
                }`}
              >
                {i + 1}
              </span>
              <Link
                href={countryUrl(n.code)}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <CountryFlag country={n.code as CountryId} size="md" />
                <div className="min-w-0">
                  <div className="truncate text-body font-semibold text-foreground hover:text-primary hover:underline">
                    {n.name}
                  </div>
                  <div className="font-mono text-body-sm text-muted">
                    exp {formatAmountChip(n.exports)} · imp {formatAmountChip(n.imports)}
                  </div>
                </div>
              </Link>
              <span
                className={`inline-flex shrink-0 items-center justify-end gap-1 text-right font-mono text-body font-bold tabular-nums sm:hidden ${directionToneClass(
                  n.net
                )}`}
              >
                {formatAmountChip(n.net)} {directionMark(n.net)}
              </span>
            </div>
            <div className="flex min-w-[120px] flex-1 items-center pl-8 sm:pl-0">
              <div className="flex flex-1 justify-end">
                <div
                  className="h-3.5 rounded-l-sm bg-error"
                  style={{ width: n.net < 0 ? pct : "0%" }}
                />
              </div>
              <div className="h-6 w-px bg-card-border" />
              <div className="flex flex-1 justify-start">
                <div
                  className="h-3.5 rounded-r-sm bg-success"
                  style={{ width: n.net > 0 ? pct : "0%" }}
                />
              </div>
            </div>
            <span
              className={`hidden w-24 shrink-0 items-center justify-end gap-1 text-right font-mono text-body font-bold tabular-nums sm:inline-flex ${directionToneClass(
                n.net
              )}`}
            >
              {formatAmountChip(n.net)} {directionMark(n.net)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
