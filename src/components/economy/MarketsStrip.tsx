"use client";

import Link from "next/link";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useCountryCurrencyPrefix } from "@/hooks/useCountryCurrency";
import { useCurrency } from "@/contexts/CurrencyContext";
import { forexUrl, stockmarketUrl } from "@/lib/urls";

interface MarketsData {
  chairName: string | null;
  stockMarketCap: number | null;
  exchangeName: string | null;
  forexRate: number | null;
  surplus: number | null;
  deficitToGdp: number | null;
}

interface MarketsStripProps {
  countryId: CountryId | string;
  markets: MarketsData;
}

function Card({
  href,
  label,
  stat,
  sub,
}: {
  href: string;
  label: string;
  stat: string;
  sub: string;
}) {
  return (
    <Link
      href={href}
      className="block rounded-xl border border-card-border bg-card px-4 py-3.5 transition-colors hover:border-foreground/30"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-body-sm font-medium text-muted">{label}</span>
        <span className="text-body-sm text-primary">→</span>
      </div>
      <div className="mt-1.5 font-mono text-body-lg font-semibold tabular-nums text-foreground">
        {stat}
      </div>
      <div className="mt-0.5 text-body-sm text-muted">{sub}</div>
    </Link>
  );
}

/**
 * Markets handoff cards for Stock Market and Forex. Central Bank and National
 * Budget live in the pulse strip already so they are not duplicated here.
 */
export function MarketsStrip({ countryId, markets }: MarketsStripProps) {
  const currencyPrefix = useCountryCurrencyPrefix();
  const prefix = currencyPrefix(countryId as CountryId);
  // `stockMarketCap` is anchor-denominated, so format via `formatAmount` to match the stock market page.
  const { formatAmount } = useCurrency();

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Card
          href={stockmarketUrl(countryId)}
          label="Stock market"
          stat={markets.stockMarketCap != null ? formatAmount(markets.stockMarketCap) : "-"}
          sub={`total market cap${markets.exchangeName ? ` · ${markets.exchangeName}` : ""}`}
        />
        <Card
          href={forexUrl(countryId)}
          label="Forex"
          stat={markets.forexRate != null ? `₳1 = ${prefix}${markets.forexRate.toFixed(2)}` : "-"}
          sub="₳ is the game's shared accounting unit. Its local exchange rate can change."
        />
      </div>
      <Link
        href="/world/trade"
        className="flex items-center justify-between rounded-xl border border-card-border bg-card px-4 py-3 transition-colors hover:border-foreground/30"
      >
        <span className="text-body-sm font-semibold text-foreground">
          World trade ledger
          <span className="ml-2 font-normal text-muted">balance of trade between nations</span>
        </span>
        <span className="text-body-sm text-primary">→</span>
      </Link>
    </div>
  );
}

export default MarketsStrip;
