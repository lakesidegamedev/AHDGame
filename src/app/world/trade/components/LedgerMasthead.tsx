"use client";

import Link from "next/link";
import { CountryFlag } from "@/components/CountryFlag";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import { countryUrl } from "@/lib/urls";
import type { WorldTradeLedger } from "@/lib/trade/queries/worldTradeLedger";
import { ANCHOR_UNIT_NOTE } from "@/lib/currency/anchorUnitNote";

/**
 * World Trade Ledger masthead. Follows the institution-masthead grammar
 * (always-dark hero banner with a reserved gold accent, then registry line,
 * title, chips including the verdict, then the fused stat strip), but is
 * bespoke because the shared `InstitutionMasthead` is country-bound and this is
 * a world surface. The banner is intentionally always-dark (matching the
 * Budget / Economy masthead family); the fused stat strip below uses semantic
 * tokens so it tracks all themes. Banner hexes are the isolated raw-color
 * exception.
 */
const GOLD = "#d4af37";
const GOLD_SOFT = "#f4e0b4";

export default function LedgerMasthead({ ledger }: { ledger: WorldTradeLedger }) {
  const { formatAmountChip } = useCurrency();
  const h = ledger.headline;
  const imbalanced = h.verdict === "IMBALANCED";

  const cells: Array<{
    label: string;
    value: string;
    sub: React.ReactNode;
    tone?: string;
    spanClass?: string;
  }> = [
    {
      label: "World trade volume",
      value: formatAmountChip(h.worldVolume),
      sub: "gross exports · per turn",
    },
    {
      label: "Largest surplus",
      value: h.largestSurplus ? `${formatAmountChip(h.largestSurplus.value)} ▲` : "-",
      sub: h.largestSurplus ? (
        <Link
          href={countryUrl(h.largestSurplus.code)}
          className="inline-flex items-center gap-1.5 text-muted hover:text-foreground hover:underline"
        >
          <CountryFlag country={h.largestSurplus.code as CountryId} size="sm" />
          <span className="truncate">{nameOf(ledger, h.largestSurplus.code)}</span>
        </Link>
      ) : (
        "no surplus"
      ),
      tone: "text-success",
    },
    {
      label: "Largest deficit",
      value: h.largestDeficit ? `${formatAmountChip(h.largestDeficit.value)} ▼` : "-",
      sub: h.largestDeficit ? (
        <Link
          href={countryUrl(h.largestDeficit.code)}
          className="inline-flex items-center gap-1.5 text-muted hover:text-foreground hover:underline"
        >
          <CountryFlag country={h.largestDeficit.code as CountryId} size="sm" />
          <span className="truncate">{nameOf(ledger, h.largestDeficit.code)}</span>
        </Link>
      ) : (
        "no deficit"
      ),
      tone: "text-error",
    },
    {
      label: "Balance split",
      value: `${h.surplusCount} / ${h.deficitCount}`,
      sub: "surplus / deficit nations",
    },
    {
      label: "Most traded good",
      value: formatAmountChip(h.mostTradedGood.volume),
      sub: h.mostTradedGood.label,
      spanClass: "col-span-2 sm:col-span-1",
    },
  ];

  return (
    <section className="overflow-hidden rounded-2xl border border-card-border shadow-card">
      {/* Always-dark registry banner (masthead-family convention). */}
      <div
        className="relative px-5 py-5 sm:px-7"
        style={{
          background: "linear-gradient(135deg, #161320 0%, #221d2e 55%, #2a2233 100%)",
        }}
      >
        <div className="relative flex flex-wrap items-center gap-4">
          <div
            title={ANCHOR_UNIT_NOTE}
            className="flex h-16 w-16 flex-shrink-0 cursor-help items-center justify-center rounded-full"
            style={{
              border: `2px solid ${GOLD}b3`,
              background: "linear-gradient(160deg,#2a2233,#1d1a26)",
            }}
          >
            <span className="text-display font-bold" style={{ color: GOLD }}>
              ₳
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-body-sm font-medium" style={{ color: GOLD_SOFT }}>
              World trade organisation · settlement &amp; customs registry
            </div>
            <h1 className="mt-1 text-heading font-bold text-white sm:text-display">
              World trade ledger
              <span className="ml-2 align-middle text-body font-semibold text-white/50">
                balance of trade
              </span>
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-body-sm">
              <span
                className="rounded-full px-2.5 py-0.5 font-semibold text-white"
                style={{ border: `1px solid ${GOLD}66`, background: `${GOLD}29` }}
              >
                Global rollup
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black px-2.5 py-0.5 font-medium text-white/80">
                <span className="h-2 w-2 shrink-0 rounded-full bg-success" aria-hidden />
                Live · turn {ledger.turn}
              </span>
              <span className="rounded-full border border-white/10 bg-black px-2.5 py-0.5 font-medium text-white/60">
                Customs clearing record
              </span>
              <span
                className="rounded-full border px-2.5 py-0.5 font-mono font-bold tracking-wide"
                style={{
                  borderColor: `${imbalanced ? GOLD : "#22c55e"}b3`,
                  color: imbalanced ? GOLD : "#22c55e",
                }}
                title="Trade equilibrium"
              >
                {h.verdict}
              </span>
            </div>
          </div>
        </div>
        <div className="relative mt-4 flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
          <span className="text-body-sm font-medium text-white/45">Reading</span>
          <span className="text-body-sm text-white/65">
            {h.largestSurplus && h.largestDeficit ? (
              <>
                <Link
                  href={countryUrl(h.largestSurplus.code)}
                  className="inline-flex items-center gap-1 font-medium text-white underline-offset-2 hover:underline"
                >
                  <CountryFlag country={h.largestSurplus.code as CountryId} size="sm" />
                  <span>{nameOf(ledger, h.largestSurplus.code)}</span>
                </Link>{" "}
                runs the world&apos;s largest surplus against{" "}
                <Link
                  href={countryUrl(h.largestDeficit.code)}
                  className="inline-flex items-center gap-1 font-medium text-white underline-offset-2 hover:underline"
                >
                  <CountryFlag country={h.largestDeficit.code as CountryId} size="sm" />
                  <span>{nameOf(ledger, h.largestDeficit.code)}</span>
                </Link>
                &apos;s deficit ({(h.verdictRatio * 100).toFixed(0)}% of volume crosses imbalanced).
              </>
            ) : (
              "Global accounts net to zero by identity; figures derive from current flows."
            )}
          </span>
        </div>
      </div>

      {/* Fused stat strip — semantic tokens (theme-aware). */}
      <div className="grid grid-cols-2 divide-x divide-card-border border-t border-card-border bg-card-elevated sm:grid-cols-5">
        {cells.map((c) => (
          <div key={c.label} className={`flex flex-col gap-1 px-4 py-3 ${c.spanClass ?? ""}`}>
            <span className="whitespace-nowrap text-body-sm font-medium text-muted">{c.label}</span>
            <span
              className={`font-mono text-body-lg font-bold tabular-nums leading-tight ${c.tone ?? "text-foreground"}`}
            >
              {c.value}
            </span>
            <div className="min-w-0 truncate text-body-sm text-muted">{c.sub}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

function nameOf(ledger: WorldTradeLedger, code: string): string {
  return ledger.meta.countries.find((c) => c.code === code)?.name ?? code;
}
