"use client";
import { formatCount } from "@/lib/ui/numbers";
import { sbaBankUrl } from "@/lib/banking/sbaLinks";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { SbaQuote } from "@/lib/banking/sbaLine";
import { formatBankMoney, formatRatePercent } from "@/components/banking/formatBankMoney";
import { useEconomicIntent } from "@/hooks/useEconomicIntent";
import { SmallButton, InlineStatus } from "../dense/DenseKit";
export function SbaCredit({
  quote: q,
  id,
  refresh,
}: {
  quote: SbaQuote;
  id: string;
  refresh: () => void;
}) {
  const amountField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (window.location.hash === "#sba-credit") {
      document.getElementById("sba-credit")?.scrollIntoView?.({ block: "start" });
      amountField.current?.focus({ preventScroll: true });
    }
  }, [id]);
  const send = useEconomicIntent();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const amount = Number(value);
  const money = (n: number) => formatBankMoney(n, q.currency);
  const due = q.drawn + q.arrears;
  async function submit(action: "draw" | "repay", amount: number) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const response = await send(`/api/corporations/${id}/bonds`, {
        action,
        amount,
        turn: q.turn,
        rate: q.rate,
        version: q.version,
      });
      const data = await response.json();
      if (!response.ok) setError(data.error ?? "Unable to update credit.");
      else {
        setValue("");
        setSuccess(
          `${action === "draw" ? "Drew" : "Repaid"} ${money(Math.abs(data.amount))}. Principal remaining is ${money(data.outstanding)}.`
        );
      }
    } catch {
      setError("Could not confirm payment. Check the refreshed balance.");
    } finally {
      setBusy(false);
      refresh();
    }
  }
  return (
    <section className="mb-4 space-y-3 rounded-lg border border-card-border p-3 text-body-sm">
      <h3 className="font-semibold">
        Central bank SBA credit · {formatRatePercent(q.rate)} annual
      </h3>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {(
          [
            ["Available", q.available],
            ["Drawn", q.drawn],
            ["Interest per turn", q.interest],
            ["Unpaid interest", q.arrears],
          ] as const
        ).map(([label, n]) => (
          <div key={label}>
            <div className="text-muted">{label}</div>
            <strong className="tabular-nums">
              {label === "Available" ? formatCount(n) + " " + q.currency : money(n)}
            </strong>
          </div>
        ))}
      </div>
      <p>
        Your offer depends on market value, earnings, credit rating, equity and debt. Interest
        varies each turn and applies only to the amount used. Repay interest first, then principal.
        No fees.
      </p>
      {q.benchmark !== undefined && (
        <p>
          Ordinary corporate benchmark {formatRatePercent(q.benchmark)}.{" "}
          {q.privateRate !== undefined && (
            <>
              Private SBA reference {formatRatePercent(q.privateRate)}.{" "}
              <Link className="text-accent underline" href={sbaBankUrl(id)}>
                Compare bank offers
              </Link>
            </>
          )}
        </p>
      )}
      {!q.available && (
        <p className="text-muted">
          {due > 0 ? "Repayment only." : "No funds available to draw."} Check eligibility, debt and
          available equity.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={amountField}
          aria-label="SBA amount"
          placeholder={q.currency}
          className="w-36 rounded border border-card-border bg-transparent px-2 py-1"
          type="number"
          min="0"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <SmallButton
          disabled={busy || !Number.isSafeInteger(amount) || amount <= 0 || amount > q.available}
          onClick={() => void submit("draw", amount)}
        >
          Draw
        </SmallButton>
        <SmallButton
          disabled={busy || !(amount > 0) || amount > due}
          onClick={() => void submit("repay", amount)}
        >
          Repay
        </SmallButton>
        {due > 0 && (
          <SmallButton disabled={busy} onClick={() => void submit("repay", due)}>
            Pay off {money(due)}
          </SmallButton>
        )}
      </div>
      <InlineStatus message={error} tone="error" />
      <InlineStatus message={success} tone="success" />
    </section>
  );
}
