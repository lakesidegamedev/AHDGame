"use client";
import { useCurrency } from "@/contexts/CurrencyContext";
import { formatCount, formatMoney } from "@/lib/ui/numbers";
import type { DefenceBoardPostingView } from "@/lib/cabinet/defenceBoardView";

const DOMAIN_LABEL: Record<string, string> = {
  ground: "Ground",
  naval: "Naval",
  air: "Air",
  rocket: "Rocket",
  marine: "Marine",
  space: "Space",
};

/**
 * The country's defence ministry posts its own shortfall as requirements rather than waiting
 * for a minister to draft a tender. A supplier browsing the board needs those before the
 * tenders: they are what the ministry is actually short of, and they lapse.
 */
export function RequirementsBoardPanel({
  countryName,
  postings,
}: {
  countryName: string;
  postings: DefenceBoardPostingView[];
}) {
  const { currencySymbol } = useCurrency();
  const money = (amount: number) => formatMoney(amount, { symbol: currencySymbol, compact: true });
  const lots = postings.reduce((sum, p) => sum + p.lots, 0);
  const value = postings.reduce((sum, p) => sum + p.value, 0);
  return (
    <section className="rounded-xl border border-card-border bg-card">
      <div className="border-b border-card-border px-5 py-4">
        <h2 className="text-heading font-semibold">Requirements board</h2>
        <p className="mt-1 max-w-3xl text-body text-muted">
          What the ministry is short of. Any defence corporation can sign one from its Defence
          contracts tab and it becomes an order with a delivery deadline.
        </p>
      </div>
      {postings.length === 0 ? (
        <p className="px-5 py-6 text-body text-muted">
          No postings for {countryName}. The arsenal is at its reserve target.
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-4 border-b border-card-border px-5 py-3 text-body">
            <div>
              <dt className="text-muted">Postings</dt>
              <dd className="tabular font-semibold">{postings.length}</dd>
            </div>
            <div>
              <dt className="text-muted">Lots</dt>
              <dd className="tabular font-semibold">{formatCount(lots)}</dd>
            </div>
            <div>
              <dt className="text-muted">Posted value</dt>
              <dd className="tabular font-semibold">{money(value)}</dd>
            </div>
          </dl>
          <div className="divide-y divide-card-border">
            {postings.map((p) => (
              <div
                key={p._id}
                className="flex flex-wrap items-start justify-between gap-3 px-5 py-3"
              >
                <div className="min-w-0">
                  <p className="text-body font-medium">
                    {p.name} <span className="font-normal text-muted">{p.note}</span>
                  </p>
                  <p className="mt-0.5 text-body-sm text-muted">
                    {p.urgency === "urgent" ? (
                      <span className="font-semibold text-warning">Rush · </span>
                    ) : null}
                    {p.basisText} · {DOMAIN_LABEL[p.component] ?? p.component} grade {p.grade} ·{" "}
                    {formatCount(p.lots)} lots at {money(p.pricePerLot)} per lot
                    {p.windowTurns ? ` · ${p.windowTurns} turns to deliver` : null}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="tabular text-body">{money(p.value)}</p>
                  <p className={`text-body-sm ${p.turnsLeft <= 1 ? "text-warning" : "text-muted"}`}>
                    {p.turnsLeft === 0
                      ? "withdrawal due"
                      : p.turnsLeft === 1
                        ? "withdrawn next turn"
                        : `${p.turnsLeft} turns left`}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
