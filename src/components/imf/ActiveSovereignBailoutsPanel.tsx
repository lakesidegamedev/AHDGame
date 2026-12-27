"use client";

import Link from "next/link";
import { CountryFlag } from "@/components/CountryFlag";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import { countryUrl } from "@/lib/urls";

interface Bailout {
  countryCode: string;
  principalOutstanding: number;
  annualRate: number;
  amortizationTurnsRemaining: number;
  incomeCaptureFraction: number;
  cumulativePaidAnchor: number;
  crisisChoice: string | null;
  recoveryStartedAt: { turn: number } | null;
}

interface Props {
  bailouts: Bailout[];
}

function formatBig(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e12) return `$${(value / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  return `$${value.toFixed(0)}`;
}

export function ActiveSovereignBailoutsPanel({ bailouts }: Props) {
  const countryName = useCountryDisplayName();

  return (
    <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
      <h2 className="text-body font-semibold text-foreground">Active sovereign bailouts</h2>
      {bailouts.length === 0 ? (
        <p className="mt-2 text-body-sm text-muted">No active sovereign IMF facilities.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-body-sm">
            <thead className="border-b border-card-border">
              <tr className="text-left text-muted">
                <th className="py-2 pr-3 font-medium">Country</th>
                <th className="py-2 px-3 text-right font-medium">Principal</th>
                <th className="py-2 px-3 text-right font-medium">Rate</th>
                <th className="py-2 px-3 text-right font-medium">Income share</th>
                <th className="py-2 px-3 text-right font-medium">Paid to date</th>
                <th className="py-2 pl-3 text-right font-medium">Turns left</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border/60">
              {bailouts.map((b) => (
                <tr key={b.countryCode}>
                  <td className="py-2 pr-3 font-medium text-foreground">
                    <Link
                      href={countryUrl(b.countryCode)}
                      className="inline-flex items-center gap-2 transition-colors hover:text-primary"
                    >
                      <CountryFlag country={b.countryCode} size="sm" />
                      <span>{countryName(b.countryCode as CountryId)}</span>
                    </Link>
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums text-foreground">
                    {formatBig(b.principalOutstanding)}
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums text-foreground">
                    {b.annualRate.toFixed(1)}%
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums text-foreground">
                    {(b.incomeCaptureFraction * 100).toFixed(0)}%
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums text-foreground">
                    {formatBig(b.cumulativePaidAnchor)}
                  </td>
                  <td className="py-2 pl-3 text-right font-mono tabular-nums text-muted">
                    {b.amortizationTurnsRemaining}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
