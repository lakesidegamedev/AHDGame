"use client";

import { useState } from "react";
import { formatPacMoney } from "@/lib/pacs/rules/view";
import { PAC_BTN_PRIMARY, PAC_INPUT_CLASS, PacSectionHeader } from "./PacUi";
import type { PacGroupDetail } from "./types";

/** Lets a party officer or union leader fund the PAC from the sponsor's treasury. */
export function PacSponsorGift({
  detail,
  onDone,
}: {
  detail: PacGroupDetail;
  onDone: () => Promise<void>;
}) {
  const { group, rules, viewer } = detail;
  const [amount, setAmount] = useState(() => String(rules.minContribution));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const treasury = viewer?.sponsorTreasury;
  if (treasury == null) return null;
  const source = group.kind === "union" ? "union" : "party";

  const give = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/pacs/${group.id}/contribute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contributor: "sponsor", amount: Math.round(Number(amount)) }),
      });
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        pending?: boolean;
      } | null;
      if (!response.ok) {
        setMessage({ error: true, text: body?.error ?? "The gift did not go through." });
        return;
      }
      setMessage({
        error: false,
        text: body?.pending
          ? "Waiting for a second party officer to approve it on the party's Treasury tab."
          : "The gift was made.",
      });
      await onDone();
    } catch {
      setMessage({ error: true, text: "The gift did not go through. Check your connection." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 border-t border-card-border pt-4">
      <PacSectionHeader
        title={`Give from the ${source} treasury`}
        meta={formatPacMoney(treasury, group.countryId, { compact: true })}
        help="Counts toward the same legal limits as any donor. This money pays for ads and lobbying and is never paid out to members."
      />
      <div className="flex flex-wrap items-end gap-2">
        <label htmlFor="pac-sponsor-gift" className="min-w-[11rem] flex-1 text-body-sm text-muted">
          Amount ({formatPacMoney(rules.minContribution, group.countryId)} to{" "}
          {formatPacMoney(rules.maxContribution, group.countryId)})
          <input
            id="pac-sponsor-gift"
            type="number"
            inputMode="numeric"
            min={rules.minContribution}
            max={rules.maxContribution}
            value={amount}
            disabled={busy}
            onChange={(event) => setAmount(event.target.value)}
            className={`${PAC_INPUT_CLASS} mt-1 font-mono tabular-nums`}
          />
        </label>
        <button
          type="button"
          disabled={busy || !(Number(amount) > 0)}
          onClick={() => void give()}
          className={PAC_BTN_PRIMARY}
        >
          Give
        </button>
      </div>
      {message && (
        <p
          role={message.error ? "alert" : "status"}
          className={`text-body-sm ${message.error ? "text-error" : "text-muted"}`}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
