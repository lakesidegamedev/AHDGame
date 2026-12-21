import type { TreasurySettlementReceipt } from "@/lib/resetFinance/rules/treasurySnapshot";
import { formatFundsCompact1dp } from "@/lib/utils/formattersCore";

export function TreasurySettlement({
  receipt,
  cash,
  sym,
}: {
  receipt: TreasurySettlementReceipt;
  cash: number;
  sym: string;
}) {
  const money = (value: number) => formatFundsCompact1dp(Math.abs(value), sym);
  const rows: Array<[string, number]> = [];
  if (receipt.previousClosing != null) {
    rows.push(["Previous settlement balance", receipt.previousClosing]);
    rows.push(["Direct transfers before settlement", receipt.opening - receipt.previousClosing]);
  } else {
    rows.push(["Opening cash", receipt.opening]);
  }
  rows.push(
    ["Scheduled revenue", receipt.revenue],
    ["Operating funds and grants paid", -receipt.authorityPaid]
  );
  if (receipt.bondNet) rows.push(["Net bond payments in settlement", receipt.bondNet]);
  if (receipt.financing) rows.push(["Additional financing", receipt.financing]);
  rows.push(["Direct transfers since settlement", cash - receipt.closing]);
  return (
    <section
      aria-label="Treasury cash movements"
      className="rounded-xl border border-card-border bg-card p-4"
    >
      <div className="grid gap-3 md:grid-cols-2 md:gap-8">
        <div>
          <h2 className="font-semibold text-foreground">
            Treasury cash movements · Turn {receipt.turn}
          </h2>
          <p className="mt-2 text-body-sm text-muted">
            The annual plan estimates revenue and spending. This statement shows what the treasury
            actually credited and paid during Cabinet settlement. Direct transfers include separate
            payments such as taxes, bond transactions and international dues.
          </p>
        </div>
        <dl className="space-y-1 text-body-sm">
          {rows.map(([label, amount], index) => (
            <div key={label} className="flex items-baseline justify-between gap-3">
              <dt className="text-muted">{label}</dt>
              <dd className="shrink-0 font-mono tabular-nums">
                {amount < 0 ? "−" : index && amount > 0 ? "+" : ""}
                {money(amount)}
              </dd>
            </div>
          ))}
          <div className="flex items-baseline justify-between gap-3 border-t border-card-border pt-2 font-semibold">
            <dt>Available now</dt>
            <dd className="font-mono tabular-nums">
              {cash < 0 ? "−" : ""}
              {money(cash)}
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
