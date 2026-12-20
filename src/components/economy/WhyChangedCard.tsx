"use client";

import type { ReceiptTone, WhyChangedReceipt } from "@/lib/economy/rules/whyChangedReceipt";

function toneBadgeClass(tone: ReceiptTone): string {
  if (tone === "positive") return "border-success/30 bg-success/10 text-success";
  if (tone === "negative") return "border-error/30 bg-error/10 text-error";
  return "border-card-border bg-card-muted/60 text-muted";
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
 * corporation's profit or a country's economy moved last turn.
 */
export function WhyChangedCard({ receipt }: { receipt: WhyChangedReceipt }) {
  if (receipt.drivers.length === 0) return null;

  return (
    <div
      className="rounded-lg border border-card-border bg-background/60 p-3.5"
      data-testid="why-changed-receipt"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <p className="text-body-sm font-semibold uppercase tracking-wider text-muted">
            {receipt.title}
          </p>
          <p className="text-body-sm font-medium text-foreground">{receipt.headline}</p>
        </div>
        {receipt.badge && (
          <span
            className={`rounded-md border px-2 py-0.5 text-body-sm font-semibold ${toneBadgeClass(
              receipt.badge.tone
            )}`}
          >
            {receipt.badge.label}
          </span>
        )}
      </div>

      <ul className="mt-2.5 space-y-1.5">
        {receipt.drivers.map((driver) => (
          <li key={driver.label} className="flex items-start gap-2 text-body-sm">
            <span
              className={`mt-0.5 shrink-0 text-body-sm ${toneDotClass(driver.tone)}`}
              aria-hidden
            >
              {toneSymbol(driver.tone)}
            </span>
            <span className="text-foreground">
              <strong className="font-semibold">{driver.label}:</strong>{" "}
              <span className="text-muted">{driver.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
