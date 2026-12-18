"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ledgerActorKindLabel, ledgerTypeLabel } from "@/lib/pacs/labels";
import {
  formatPacMoney,
  ledgerCategoryForType,
  type PacLedgerCategory,
} from "@/lib/pacs/rules/view";
import { PacEntityLink, PacSectionHeader, PacSegmentedControl } from "./PacUi";
import type { PacLedgerRow } from "./types";

type LedgerFilter = "all" | PacLedgerCategory;

interface PacLedgerTabProps {
  countryId: string;
  ledger: PacLedgerRow[];
}

export function PacLedgerTab({ countryId, ledger }: PacLedgerTabProps) {
  const [filter, setFilter] = useState<LedgerFilter>("all");

  const counts = useMemo(() => {
    const map: Record<PacLedgerCategory, number> = {
      contribution: 0,
      sway: 0,
      ad: 0,
      payout: 0,
    };
    for (const entry of ledger) {
      map[ledgerCategoryForType(entry.type)] += 1;
    }
    return map;
  }, [ledger]);

  const filtered = useMemo(
    () =>
      filter === "all"
        ? ledger
        : ledger.filter((entry) => ledgerCategoryForType(entry.type) === filter),
    [ledger, filter]
  );

  return (
    <section className="space-y-4 rounded-xl border border-card-border bg-card p-5">
      <PacSectionHeader
        title="Public ledger"
        meta={`${filtered.length} entr${filtered.length === 1 ? "y" : "ies"}`}
        help="Every contribution, campaign ad buy, member payout, and disclosed bill lobby payment, newest first."
        actions={
          <PacSegmentedControl
            ariaLabel="Filter ledger entries"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All", count: ledger.length },
              { value: "contribution", label: "Contributions", count: counts.contribution },
              { value: "sway", label: "Lobbying", count: counts.sway },
              { value: "ad", label: "Ads", count: counts.ad },
              { value: "payout", label: "Payouts", count: counts.payout },
            ]}
          />
        }
      />

      {filtered.length === 0 ? (
        <p className="py-4 text-center text-body-sm text-muted">No entries in this category yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-body-sm">
            <thead>
              <tr className="border-b border-card-border text-muted">
                <th className="py-1.5 pr-3 text-left font-medium uppercase tracking-wider">Turn</th>
                <th className="px-3 py-1.5 text-left font-medium uppercase tracking-wider">
                  Activity
                </th>
                <th className="px-3 py-1.5 text-left font-medium uppercase tracking-wider">
                  Parties
                </th>
                <th className="py-1.5 pl-3 text-right font-medium uppercase tracking-wider">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((entry) => {
                const signedAmount = entry.direction === "debit" ? -entry.amount : entry.amount;
                const actorKindText = ledgerActorKindLabel(entry.actorKind);
                return (
                  <tr key={entry.id} className="border-b border-card-border/40 last:border-b-0">
                    <td className="whitespace-nowrap py-2 pr-3 font-mono tabular-nums text-muted">
                      T{entry.turn}
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-foreground">
                        {ledgerTypeLabel(entry.type)}
                      </div>
                      {entry.memo && <div className="text-muted">{entry.memo}</div>}
                    </td>
                    <td className="px-3 py-2 text-muted">
                      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                        {entry.actorName ? (
                          <span>
                            <PacEntityLink
                              kind={entry.actorKind}
                              id={entry.actorId}
                              name={entry.actorName}
                            />
                            {actorKindText && (
                              <span className="ml-1 text-muted">({actorKindText})</span>
                            )}
                          </span>
                        ) : (
                          <span>System</span>
                        )}
                        {entry.targetName && (
                          <>
                            <span>&rarr;</span>
                            <PacEntityLink
                              kind={entry.targetKind}
                              id={entry.targetId}
                              name={entry.targetName}
                            />
                          </>
                        )}
                      </div>
                      {entry.billId && (
                        <div className="mt-0.5">
                          <Link
                            href={`/congress/bills/${entry.billId}`}
                            className="font-medium text-primary-ink hover:underline"
                          >
                            View bill
                          </Link>
                        </div>
                      )}
                    </td>
                    <td
                      className={`whitespace-nowrap py-2 pl-3 text-right font-mono font-semibold tabular-nums ${
                        entry.direction === "credit" ? "text-success" : "text-foreground"
                      }`}
                    >
                      {formatPacMoney(signedAmount, countryId, { signed: true })}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
