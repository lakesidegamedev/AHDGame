import type { ReceiptTone, WhyChangedReceipt } from "@/lib/economy/rules/whyChangedReceipt";

function toneBadgeClass(tone: ReceiptTone): string {
  if (tone === "positive") return "border-success/40 bg-success/10 text-success";
  if (tone === "negative") return "border-error/40 bg-error/10 text-error";
  return "border-card-border bg-card-muted text-muted";
}

function toneDotClass(tone: ReceiptTone): string {
  if (tone === "positive") return "text-success";
  if (tone === "negative") return "text-error";
  return "text-muted";
}

function toneSymbol(tone: ReceiptTone): string {
  if (tone === "positive") return "▲";
  if (tone === "negative") return "▼";
  return "●";
}

/**
 * Compact "5-Second Receipt" card: shows the top 3 plain-English reasons a
 * corporation's profit or a country's economy moved last turn. Visually
 * aligned with {@link WhyThisMoved}.
 */
export function WhyChangedCard({ receipt }: { receipt: WhyChangedReceipt }) {
  if (receipt.drivers.length === 0) return null;

  return (
    <section
      className="space-y-3 rounded-xl border border-card-border bg-card p-4"
      data-testid="why-changed-receipt"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-body-lg font-semibold text-foreground">{receipt.title}</h3>
          <p className="mt-0.5 text-body-sm text-muted">{receipt.headline}</p>
        </div>
        {receipt.badge && (
          <span
            className={`shrink-0 rounded-full border px-2.5 py-0.5 font-mono text-body-sm font-semibold tabular-nums ${toneBadgeClass(
              receipt.badge.tone
            )}`}
          >
            {receipt.badge.label}
          </span>
        )}
      </div>

      <ul className="space-y-2">
        {receipt.drivers.map((driver) => (
          <li
            key={driver.label}
            className="flex items-start justify-between gap-3 rounded-lg border border-card-border/60 bg-background/50 px-3 py-2"
          >
            <div className="min-w-0">
              <div className="text-body-sm font-medium text-foreground">{driver.label}</div>
              {driver.detail && (
                <p className="text-body-sm leading-snug text-muted">{driver.detail}</p>
              )}
            </div>
            <span
              className={`mt-0.5 shrink-0 font-mono text-body-sm font-semibold tabular-nums ${toneDotClass(
                driver.tone
              )}`}
              aria-hidden
            >
              {toneSymbol(driver.tone)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
