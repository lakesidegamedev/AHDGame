"use client";
import { formatCount } from "@/lib/ui/numbers";
import Link from "next/link";
import { Landmark } from "lucide-react";
import type { SbaQuote } from "@/lib/banking/sbaLine";
import { sbaBankUrl, sbaCreditUrl } from "@/lib/banking/sbaLinks";
import { formatRatePercent } from "./formatBankMoney";

export function SbaOfferCard({
  companyId,
  name,
  pathId,
  quote,
  compare,
  noLender = false,
}: {
  companyId: string;
  name: string;
  pathId: string;
  quote: SbaQuote;
  compare?: () => void;
  noLender?: boolean;
}) {
  if (!(quote.available > 0)) return null;
  const bank =
    "inline-flex min-h-10 items-center justify-center rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-primary-foreground hover:opacity-90";
  return (
    <section
      aria-label="Small business credit available"
      className="rounded-xl border border-primary/40 bg-primary/5 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <Landmark className="h-5 w-5 text-primary" aria-hidden />
          Small business credit available
        </h2>
        <span className="text-body-sm text-muted">{name}</span>
      </div>
      <div className="my-4 grid gap-3 sm:grid-cols-3">
        <div>
          <p className="text-body-sm text-muted">Available on the SBA line</p>
          <strong className="text-heading tabular-nums">
            {formatCount(quote.available)} {quote.currency}
          </strong>
        </div>
        {quote.privateRate != null && (
          <div>
            <p className="text-body-sm text-muted">Subsidized bank loan</p>
            <strong>{formatRatePercent(quote.privateRate)} annual reference</strong>
            <p className="text-body-sm text-muted">
              {noLender
                ? "No matching bank has funds right now."
                : "Subject to bank terms and approval."}
            </p>
          </div>
        )}
        <div>
          <p className="text-body-sm text-muted">Instant central bank line</p>
          <strong>{formatRatePercent(quote.rate)} annual variable</strong>
          <p className="text-body-sm text-muted">Interest only on what you draw.</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {quote.privateRate != null &&
          !noLender &&
          (compare ? (
            <button type="button" className={bank} onClick={compare}>
              Compare bank loans
            </button>
          ) : (
            <Link className={bank} href={sbaBankUrl(companyId)}>
              Compare bank loans
            </Link>
          ))}
        <Link
          href={sbaCreditUrl(pathId)}
          className="inline-flex min-h-10 items-center justify-center rounded-lg border border-primary/60 bg-card px-4 py-2 text-body-sm font-semibold text-foreground hover:bg-card-elevated"
        >
          Draw from SBA line
        </Link>
      </div>
    </section>
  );
}
