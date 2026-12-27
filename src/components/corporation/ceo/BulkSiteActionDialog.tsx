"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { getSectorStrategies } from "@/lib/constants/sectorStrategies";
import type { BulkSiteActionReview } from "@/lib/corporations/rules/bulkSiteActions";
import { apiErrorText } from "@/lib/errors/catalog";
import { useCurrency } from "@/contexts/CurrencyContext";

interface Props {
  corpId: string;
  sectorIds: string[];
  action: "abandon" | "strategy";
  sectorType?: string;
  fmt: (amount: number) => string;
  onClose: () => void;
  onApplied: (ids: string[]) => void;
}

export default function BulkSiteActionDialog({
  corpId,
  sectorIds,
  action,
  sectorType,
  fmt,
  onClose,
  onApplied,
}: Props) {
  const { formatAmount } = useCurrency();
  const abandoning = action === "abandon";
  const [strategyId, setStrategyId] = useState("");
  const [review, setReview] = useState<BulkSiteActionReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(confirmation?: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/corporations/${corpId}/sectors/bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          sectorIds,
          strategyId: strategyId || undefined,
          confirmation,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(apiErrorText(data, "Could not process the selected sites"));
        if (confirmation) setReview(null);
        return;
      }
      const result = data as BulkSiteActionReview;
      setReview(result);
      if (confirmation) {
        setFinished(true);
        onApplied(result.rows.filter((row) => row.status === "applied").map((row) => row.id));
      }
    } catch {
      setError("Connection lost. Review the current sites before trying again.");
      if (confirmation) setReview(null);
    } finally {
      setBusy(false);
    }
  }

  const bank = review?.bankImpact;
  const readyCount = review?.rows.filter((row) => row.status === "ready").length ?? 0;
  const appliedCount = review?.rows.filter((row) => row.status === "applied").length ?? 0;

  return (
    <Modal
      open
      title={abandoning ? "Abandon selected sites" : "Change strategy"}
      onClose={() => {
        if (!busy) onClose();
      }}
      closeOnEscape={!busy}
      maxWidthClass="max-w-3xl"
    >
      <div className="space-y-3 text-body-sm">
        {!abandoning && (
          <label className="flex flex-col gap-1">
            Production strategy
            <select
              className="rounded border border-card-border bg-background px-2 py-1 text-foreground"
              disabled={busy || finished}
              value={strategyId}
              onChange={(event) => {
                setStrategyId(event.target.value);
                setReview(null);
                setError(null);
              }}
            >
              <option value="">Select a strategy</option>
              {getSectorStrategies(sectorType ?? "", true).map((strategy) => (
                <option key={strategy.id} value={strategy.id}>
                  {strategy.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {bank && bank.ceilingAfter < bank.ceilingBefore && (
          <p className="rounded border border-card-border bg-background p-2" role="status">
            Abandoning these sites reduces this bank’s deposit ceiling from{" "}
            {formatAmount(bank.ceilingBefore)} to {formatAmount(bank.ceilingAfter)}. Deposits above
            the new ceiling drain each turn.
          </p>
        )}
        {review && (
          <div className="max-h-[50dvh] overflow-auto">
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 bg-card">
                <tr className="border-b border-card-border">
                  <th scope="col" className="p-2">
                    Site
                  </th>
                  <th scope="col" className="p-2">
                    {abandoning ? "Refund" : "Retool cost"}
                  </th>
                  <th scope="col" className="p-2">
                    {finished ? "Result" : "Review"}
                  </th>
                </tr>
              </thead>
              <tbody>
                {review.rows.map((row) => {
                  const value = abandoning ? row.refundLocal : row.retoolCostLocal;
                  return (
                    <tr key={row.id} className="border-b border-card-border">
                      <td className="p-2">
                        {row.name}
                        {row.region && <span className="block text-muted">{row.region}</span>}
                      </td>
                      <td className="p-2">{value === undefined ? "—" : fmt(value)}</td>
                      <td className="p-2">
                        {row.detail ??
                          (row.status === "applied"
                            ? "Strategy change scheduled"
                            : row.hasBuiltCapacity
                              ? "A non-player operator can take over most built capacity."
                              : abandoning
                                ? "The site closes and its market reopens."
                                : "Ready to retool")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {error && (
          <p role="alert" className="text-error">
            {error}
          </p>
        )}
        {finished && (
          <p role="status">
            {appliedCount} of {review?.rows.length} sites updated.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {finished ? "Done" : "Cancel"}
          </Button>
          {!finished && (
            <Button
              variant={abandoning && review ? "destructive" : "primary"}
              isLoading={busy}
              disabled={review ? readyCount === 0 : !abandoning && !strategyId}
              onClick={() => void submit(review?.confirmation)}
            >
              {review
                ? abandoning
                  ? `Abandon ${readyCount} ${readyCount === 1 ? "site" : "sites"}`
                  : `Retool ${readyCount} ${readyCount === 1 ? "site" : "sites"}`
                : `Review ${sectorIds.length} ${sectorIds.length === 1 ? "site" : "sites"}`}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
