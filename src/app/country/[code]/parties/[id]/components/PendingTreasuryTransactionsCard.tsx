"use client";

import { formatMoney } from "@/lib/ui/numbers";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCore";
import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/Skeleton";

/**
 * "Pending Transactions" list above the Treasury Transaction Log.
 *
 * Shows in-flight two-person-approval rows for Send-to-Member and
 * Transfer-to-State-Party actions. The proposer's slot is pre-filled
 * at propose-time; the other slot shows an Approve button only to the
 * eligible role-holder. The proposer also sees Cancel while open.
 *
 * Refreshes via the parent's `onActed` callback when provided; otherwise
 * re-fetches in place.
 */

interface PendingApprovalSlot {
  characterId: string;
  characterName: string;
  approvedAt: string;
}

interface PendingTransaction {
  id: string;
  type: "send" | "transfer" | "request" | "pac";
  approvalMode: "single" | "double";
  amount: number;
  proposedBy: string;
  proposedByName: string;
  proposedAtTurn: number;
  proposedAt: string;
  expiresAtTurn: number;
  note: string | null;
  recipient:
    | { kind: "character"; id: string; name: string }
    | { kind: "state"; id: string; name: string }
    | { kind: "pac"; id: string; name: string }
    | null;
  treasurerApproval: PendingApprovalSlot | null;
  leadershipApproval: PendingApprovalSlot | null;
  fundsApprovalMethod?:
    "committee_vote" | "leadership" | "leadership_or_committee" | "leadership_or_vote" | null;
  fundsApprovalThreshold?: number | null;
  fundsVoteApproved?: boolean;
  fundsPolicyApprover?: string | null;
  canApprove: boolean;
  canCancel: boolean;
}

interface Response {
  items: PendingTransaction[];
  currencyCode?: string;
}

interface Props {
  countryCode: string;
  partyId: string;
  /** Called after a successful approve / cancel so the parent can refresh treasury balance / transaction log. */
  onActed?: () => void;
}

const TYPE_LABEL: Record<PendingTransaction["type"], string> = {
  send: "Send to Member",
  transfer: "Transfer to State Party",
  request: "Request Funds",
  pac: "Gift to party PAC",
};

export function PendingTreasuryTransactionsCard({ countryCode, partyId, onActed }: Props) {
  const [items, setItems] = useState<PendingTransaction[]>([]);
  const [currencyCode, setCurrencyCode] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchPending = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/country/${countryCode}/parties/${partyId}/treasury/pending`);
      if (!res.ok) {
        setError("Failed to load pending transactions");
        return;
      }
      const data = (await res.json()) as Response;
      setItems(data.items ?? []);
      setCurrencyCode(data.currencyCode);
    } catch {
      setError("Network error");
    } finally {
      setLoading(false);
    }
  }, [countryCode, partyId]);

  useEffect(() => {
    fetchPending();
  }, [fetchPending]);

  const handleApprove = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(
        `/api/country/${countryCode}/parties/${partyId}/treasury/pending/${id}/approve`,
        { method: "POST" }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(apiErrorText(data, "Approve failed"));
        return;
      }
      await fetchPending();
      onActed?.();
    } catch {
      setError("Network error");
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(
        `/api/country/${countryCode}/parties/${partyId}/treasury/pending/${id}/cancel`,
        { method: "POST" }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(apiErrorText(data, "Cancel failed"));
        return;
      }
      await fetchPending();
      onActed?.();
    } catch {
      setError("Network error");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="rounded-xl border border-card-border bg-card p-6 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-body-lg font-semibold">Pending transactions</h3>
        <button
          onClick={fetchPending}
          className="text-body-sm text-muted hover:text-foreground"
          disabled={loading}
        >
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      <InlineError error={error} className="text-body-sm text-error" />

      {loading && items.length === 0 ? (
        <div className="min-h-[8rem] space-y-3">
          <div className="flex gap-3">
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-3 flex-1" />
            ))}
          </div>
          {[1, 2].map((i) => (
            <div key={i} className="flex gap-3 border-t border-card-border pt-3">
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-3 w-16" />
              </div>
              <Skeleton className="h-3.5 flex-1" />
              <Skeleton className="h-3.5 flex-1" />
              <Skeleton className="h-3.5 flex-1" />
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="text-body text-muted">No pending transactions.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-body-sm">
            <thead className="text-muted">
              <tr>
                <th className="text-left py-2 pr-3">Proposed by</th>
                <th className="text-left py-2 pr-3">Type</th>
                <th className="text-right py-2 pr-3">Amount</th>
                <th className="text-left py-2 pr-3">Recipient</th>
                <th className="text-left py-2 pr-3">Approver 1</th>
                <th className="text-left py-2 pr-3">Approver 2</th>
                <th className="text-right py-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => {
                const isBusy = busyId === row.id;
                return (
                  <tr key={row.id} className="border-t border-card-border align-top">
                    <td className="py-2 pr-3">
                      <div>{row.proposedByName}</div>
                      <div className="text-muted">Turn {row.proposedAtTurn}</div>
                    </td>
                    <td className="py-2 pr-3">
                      <div>{TYPE_LABEL[row.type]}</div>
                      {row.type === "request" &&
                        row.approvalMode === "single" &&
                        !row.fundsApprovalMethod && (
                          <div className="text-muted text-body-sm">1-of-3 approval</div>
                        )}
                      {row.fundsApprovalMethod && (
                        <div className="text-muted text-body-sm">
                          {row.fundsApprovalThreshold != null && (
                            <>
                              Limit:{" "}
                              {formatMoney(row.fundsApprovalThreshold, {
                                symbol: `${currencyCode ?? COUNTRY_CURRENCY_MAP[countryCode.toUpperCase() as CountryId]} `,
                              })}
                              .{" "}
                            </>
                          )}
                          {row.fundsPolicyApprover
                            ? `Policy approval: ${row.fundsPolicyApprover}`
                            : row.fundsVoteApproved
                              ? "Committee vote approved"
                              : `Awaiting ${{ committee_vote: "committee vote", leadership: "another leader", leadership_or_committee: "another leader or committee member", leadership_or_vote: "another leader or committee vote" }[row.fundsApprovalMethod]}`}
                        </div>
                      )}
                      {row.note && (
                        <div
                          className="text-muted text-body-sm italic truncate max-w-[12rem]"
                          title={row.note}
                        >
                          “{row.note}”
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono">
                      {currencyCode ?? COUNTRY_CURRENCY_MAP[countryCode.toUpperCase() as CountryId]}{" "}
                      {row.amount.toLocaleString("en-US")}
                    </td>
                    <td className="py-2 pr-3">
                      {row.recipient ? row.recipient.name : "—"}
                      {row.recipient?.kind === "state" && (
                        <span className="text-muted"> (state party)</span>
                      )}
                      {row.type === "request" && <span className="text-muted"> (requester)</span>}
                    </td>
                    <td className="py-2 pr-3">
                      {row.treasurerApproval ? (
                        <span>
                          ✅ {row.treasurerApproval.characterName}
                          {row.treasurerApproval.characterId === row.proposedBy && (
                            <span className="text-muted"> (auto)</span>
                          )}
                        </span>
                      ) : (
                        <span className="text-muted">⏳ Awaiting approval</span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {row.leadershipApproval ? (
                        <span>
                          ✅ {row.leadershipApproval.characterName}
                          {row.leadershipApproval.characterId === row.proposedBy && (
                            <span className="text-muted"> (auto)</span>
                          )}
                        </span>
                      ) : row.approvalMode === "single" ? (
                        // A single-mode row completes on one signature, so a
                        // second "Awaiting approval" here read as an approval
                        // that was still owed and never came.
                        <span className="text-muted/60">Not required</span>
                      ) : (
                        <span className="text-muted">⏳ Awaiting approval</span>
                      )}
                    </td>
                    <td className="py-2 text-right space-x-2">
                      {row.canApprove && (
                        <button
                          onClick={() => handleApprove(row.id)}
                          disabled={isBusy}
                          className="px-3 py-1 rounded bg-success text-primary-foreground text-body-sm font-medium hover:bg-success/90 disabled:opacity-50"
                        >
                          Approve
                        </button>
                      )}
                      {row.canCancel && (
                        <button
                          onClick={() => handleCancel(row.id)}
                          disabled={isBusy}
                          className="px-3 py-1 rounded border border-card-border text-muted hover:text-foreground text-body-sm disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
