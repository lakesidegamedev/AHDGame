"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCurrency } from "@/contexts/CurrencyContext";
import { formatPercent, formatShares } from "@/lib/ui/numbers";
import { toneText } from "@/lib/ui/tone";
import { formatStableUtc } from "@/lib/time/localTime";
import type {
  DisclosedHoldingItem,
  DisclosedTradeItem,
  PublicFinancialDisclosuresResult,
} from "@/lib/character/rules/financialDisclosures";

function formatWhen(iso: string): string {
  return formatStableUtc(iso, { month: "short", day: "numeric" });
}

function corporationPortfolioHref(
  holding: Pick<DisclosedHoldingItem, "corporationId" | "sequentialId">
) {
  return `/portfolio/corporation/${holding.sequentialId ?? holding.corporationId}`;
}

function tradeCorporationHref(
  trade: Pick<DisclosedTradeItem, "corporationId" | "corporationSequentialId">
) {
  return `/portfolio/corporation/${trade.corporationSequentialId ?? trade.corporationId}`;
}

function tradeKindLabel(
  kind: DisclosedTradeItem["kind"],
  direction: DisclosedTradeItem["direction"],
  t: ReturnType<typeof useTranslations>
): string {
  switch (kind) {
    case "market_buy":
      return t("kinds.market_buy");
    case "market_sell":
      return t("kinds.market_sell");
    case "issuance":
      return t("kinds.issuance");
    case "limit_fill":
      return t("kinds.limit_fill");
    case "peer_fill":
      return t("kinds.peer_fill");
    case "listing_fill":
      return t("kinds.listing_fill");
    case "takeover_buyout":
      return t("kinds.takeover_buyout");
    case "correction":
      return t("kinds.correction");
    default:
      return direction === "buy" ? t("buy") : t("sell");
  }
}

export function PublicFinancialDisclosuresPanel({
  disclosures,
}: {
  disclosures: PublicFinancialDisclosuresResult;
}) {
  const t = useTranslations("profile.finances.publicDisclosures");
  const { formatAmount } = useCurrency();
  const [expanded, setExpanded] = useState(
    disclosures.holdings.length > 0 || disclosures.trades.length > 0
  );

  const totalCount = disclosures.holdings.length + disclosures.trades.length;

  return (
    <div className="mt-4 rounded-xl border border-card-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-body-lg font-semibold text-foreground">{t("title")}</h3>
          <p className="mt-0.5 text-body-sm text-muted">
            {disclosures.disclosureDelayTurns > 0
              ? t("subtitleDelayed", {
                  turns: disclosures.disclosureDelayTurns,
                  turn: disclosures.disclosedThroughTurn,
                })
              : t("subtitle")}
          </p>
        </div>
        {totalCount > 0 && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="rounded-lg border border-card-border bg-surface px-3 py-1.5 text-body-sm font-medium text-foreground transition-colors hover:bg-surface/80"
          >
            {expanded ? t("hide") : t("show", { count: totalCount })}
          </button>
        )}
      </div>

      {disclosures.pendingDelayedCount > 0 && (
        <p className="mt-2 text-body-sm text-muted">
          {t("pendingDelayed", { count: disclosures.pendingDelayedCount })}
        </p>
      )}

      {totalCount === 0 ? (
        <p className="mt-3 text-body-sm text-muted">
          {disclosures.tradeHistorySupported ? t("empty") : t("emptyNpp")}
        </p>
      ) : (
        expanded && (
          <div className="mt-4 space-y-5">
            {disclosures.holdings.length > 0 && (
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h4 className="text-body-sm font-semibold uppercase tracking-wider text-muted">
                    {t("holdingsTitle")}
                  </h4>
                  <span className="text-body-sm font-semibold tabular-nums text-foreground">
                    {t("totalValue", {
                      amount: formatAmount(disclosures.totalDisclosedHoldingsValueAnchor),
                    })}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-body-sm">
                    <thead>
                      <tr className="text-left text-muted">
                        <th className="pb-2 pr-3 font-semibold">{t("colCorporation")}</th>
                        <th className="pb-2 pr-3 text-right font-semibold">{t("colShares")}</th>
                        <th className="pb-2 pr-3 text-right font-semibold">{t("colStake")}</th>
                        <th className="pb-2 text-right font-semibold">{t("colValue")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {disclosures.holdings.map((holding) => (
                        <tr key={holding.corporationId} className="border-t border-card-border">
                          <td className="py-2 pr-3">
                            <Link
                              href={corporationPortfolioHref(holding)}
                              className="font-semibold text-primary hover:underline"
                            >
                              {holding.tickerSymbol
                                ? `${holding.corporationName} (${holding.tickerSymbol})`
                                : holding.corporationName}
                            </Link>
                            {holding.isPrivate && (
                              <span className="ml-2 rounded border border-card-border px-1.5 py-0.5 text-body-sm text-muted">
                                {t("privateBadge")}
                              </span>
                            )}
                          </td>
                          <td className="py-2 pr-3 text-right tabular-nums text-foreground">
                            {formatShares(holding.shares)}
                          </td>
                          <td className="py-2 pr-3 text-right tabular-nums text-muted">
                            {formatPercent(holding.ownershipPercent, 2)}
                          </td>
                          <td className="py-2 text-right tabular-nums font-semibold text-foreground">
                            {formatAmount(holding.valueAnchor)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {disclosures.tradeHistorySupported && (
              <div>
                <h4 className="mb-2 text-body-sm font-semibold uppercase tracking-wider text-muted">
                  {t("tradesTitle")}
                </h4>
                {disclosures.trades.length === 0 ? (
                  <p className="text-body-sm text-muted">{t("noTrades")}</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-body-sm">
                      <thead>
                        <tr className="text-left text-muted">
                          <th className="pb-2 pr-3 font-semibold">{t("colTurn")}</th>
                          <th className="pb-2 pr-3 font-semibold">{t("colCorporation")}</th>
                          <th className="pb-2 pr-3 font-semibold">{t("colType")}</th>
                          <th className="pb-2 pr-3 text-right font-semibold">{t("colShares")}</th>
                          <th className="pb-2 text-right font-semibold">{t("colTotalValue")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {disclosures.trades.map((trade) => (
                          <tr key={trade.id} className="border-t border-card-border">
                            <td className="py-2 pr-3 whitespace-nowrap tabular-nums text-muted">
                              T{trade.turn} · {formatWhen(trade.createdAt)}
                            </td>
                            <td className="py-2 pr-3">
                              <Link
                                href={tradeCorporationHref(trade)}
                                className="font-semibold text-primary hover:underline"
                              >
                                {trade.tickerSymbol
                                  ? `${trade.corporationName} (${trade.tickerSymbol})`
                                  : trade.corporationName}
                              </Link>
                            </td>
                            <td className="py-2 pr-3 whitespace-nowrap">
                              <span
                                className={`font-semibold ${toneText(
                                  trade.direction === "buy" ? "gain" : "warning"
                                )}`}
                              >
                                {trade.direction === "buy" ? t("buy") : t("sell")}
                              </span>
                              <span className="ml-1.5 text-muted">
                                ({tradeKindLabel(trade.kind, trade.direction, t)})
                              </span>
                            </td>
                            <td className="py-2 pr-3 text-right tabular-nums text-foreground">
                              {formatShares(trade.shares)}
                            </td>
                            <td className="py-2 text-right tabular-nums font-semibold text-foreground">
                              {formatAmount(trade.totalAnchor)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )
      )}
    </div>
  );
}
