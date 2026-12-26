"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CURRENCY_MAP, CURRENCY_SYMBOLS } from "@/lib/constants/currencyCodes";
import { apiErrorText } from "@/lib/errors/catalog";

interface Props {
  countryCode: string;
  canAct: boolean;
  onUpdate: () => void;
}

/**
 * Treasury Secretary (or country equivalent) action panel for transferring
 * treasury cash into the Central Bank's FX reserve pool. Rendered on the
 * finance-minister cabinet office page.
 */
export function FxReserveTransferPanel({ countryCode, canAct, onUpdate }: Props) {
  const countryId = countryCode.toUpperCase() as CountryId;
  const sym = CURRENCY_SYMBOLS[COUNTRY_CURRENCY_MAP[countryId]] ?? "$";
  const [amount, setAmount] = useState<string>("");
  const [justification, setJustification] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef<{ input: string; id: string } | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(
    null
  );

  const parsedAmount = parseFloat(amount);
  const valid = !isNaN(parsedAmount) && parsedAmount > 0;

  async function submit() {
    if (!valid || !canAct) return;
    const input = JSON.stringify({
      amount: parsedAmount,
      justification: justification || undefined,
    });
    if (pending.current?.input !== input) pending.current = { input, id: crypto.randomUUID() };
    const operationId = pending.current.id;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/country/${countryCode}/cabinet/treasury-transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: parsedAmount,
          operationId,
          justification: justification || undefined,
        }),
      });
      const json = await res.json();
      if (res.ok || (res.status >= 400 && res.status < 500)) pending.current = null;
      if (!res.ok) {
        setFeedback({ type: "error", message: apiErrorText(json, "Transfer failed.") });
      } else {
        setFeedback({
          type: "success",
          message: `Transferred ${sym}${Math.round(json.transferred).toLocaleString("en-US")} to FX reserves.`,
        });
        setAmount("");
        setJustification("");
        onUpdate();
      }
    } catch (e) {
      setFeedback({
        type: "error",
        message: e instanceof Error ? e.message : "Transfer failed.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="rounded-xl border border-card-border bg-card p-5 shadow-sm">
      <h2 className="mb-2 text-heading font-semibold">FX reserve transfer</h2>
      <p className="mb-4 text-body text-muted">
        Move treasury cash to the Central Bank&apos;s FX reserve pool. This is a one-time transfer,
        not a change to annual spending. Capped at 0.5% of annual revenue per turn. One transfer per
        turn.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col text-body">
          Amount ({sym})
          <input
            type="number"
            min={0}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="rounded border border-card-border bg-card-elevated px-2 py-1 font-mono"
            disabled={!canAct || submitting}
          />
        </label>
        <label className="flex flex-col text-body">
          Justification (optional, 200 chars)
          <input
            type="text"
            maxLength={200}
            value={justification}
            onChange={(e) => setJustification(e.target.value)}
            className="rounded border border-card-border bg-card-elevated px-2 py-1"
            disabled={!canAct || submitting}
          />
        </label>
      </div>

      <div className="mt-4">
        <Button onClick={submit} disabled={!valid || !canAct || submitting}>
          {submitting ? "Transferring…" : "Transfer to FX reserve"}
        </Button>
      </div>

      {feedback && (
        <p
          className={`mt-3 text-body ${
            feedback.type === "success" ? "text-success" : "text-error"
          }`}
        >
          {feedback.message}
        </p>
      )}
    </section>
  );
}
