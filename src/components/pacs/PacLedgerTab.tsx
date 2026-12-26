"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { ledgerActorKindLabel, ledgerTypeLabel } from "@/lib/pacs/labels";
import {
  formatPacMoney,
  ledgerCategoryForType,
  type PacLedgerCategory,
} from "@/lib/pacs/rules/view";
import { PacEntityLink, PacUnderlineTabs } from "./PacUi";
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
    <Card className="shadow-card">
      <div className="mb-4 flex flex-col gap-2 border-b border-card-border sm:flex-row sm:items-end sm:justify-between">
        <h2 className="pb-2 text-body font-semibold text-foreground">
          Public ledger ({filtered.length})
        </h2>
        <PacUnderlineTabs
          ariaLabel="Filter ledger entries"
          value={filter}
          onChange={setFilter}
          flush={false}
          options={[
            { value: "all", label: "All", count: ledger.length },
            { value: "contribution", label: "Contributions", count: counts.contribution },
            { value: "sway", label: "Lobbying", count: counts.sway },
            { value: "ad", label: "Ads", count: counts.ad },
            { value: "payout", label: "Payouts", count: counts.payout },
          ]}
        />
      </div>
      {filtered.length === 0 ? (
        <p className="py-4 text-center text-body-sm text-muted">No entries in this category yet.</p>
      ) : (
        <>
          <div className="divide-y divide-card-border md:hidden">
            {filtered.map((entry) => {
              const signedAmount = entry.direction === "debit" ? -entry.amount : entry.amount;
              const actorKindText = ledgerActorKindLabel(entry.actorKind);
              return (
                <div key={entry.id} className="space-y-1 py-3 first:pt-0 last:pb-0 text-body-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-medium text-foreground">
                        {ledgerTypeLabel(entry.type)}
                      </div>
                      <div className="text-muted">Turn {entry.turn}</div>
                    </div>
                    <span
                      className={`shrink-0 font-mono font-semibold tabular-nums ${
                        entry.direction === "credit" ? "text-success" : "text-foreground"
                      }`}
                    >
                      {formatPacMoney(signedAmount, countryId, { signed: true })}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-muted">
                    {entry.actorName ? (
                      <span>
                        <PacEntityLink
                          kind={entry.actorKind}
                          id={entry.actorId}
                          name={entry.actorName}
                        />
                        {actorKindText && <span className="ml-1">({actorKindText})</span>}
                      </span>
                    ) : (
                      <span>System</span>
                    )}
                    {entry.targetName && (
                      <>
                        <span>→</span>
                        <PacEntityLink
                          kind={entry.targetKind}
                          id={entry.targetId}
                          name={entry.targetName}
                        />
                      </>
                    )}
                  </div>
                  {entry.memo && <div className="text-muted">{entry.memo}</div>}
                  {entry.billId && (
                    <div>
                      <Link
                        href={`/congress/bills/${entry.billId}`}
                        className="font-medium text-primary hover:underline"
                      >
                        View bill
                      </Link>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-body-sm">
              <thead>
                <tr className="border-b border-card-border text-muted">
                  <th className="py-1.5 pr-3 text-left font-medium">Turn</th>
                  <th className="px-3 py-1.5 text-left font-medium">Activity</th>
                  <th className="px-3 py-1.5 text-left font-medium">From / To</th>
                  <th className="py-1.5 pl-3 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((entry) => {
                  const signedAmount = entry.direction === "debit" ? -entry.amount : entry.amount;
                  const actorKindText = ledgerActorKindLabel(entry.actorKind);
                  return (
                    <tr key={entry.id} className="border-b border-card-border/40 last:border-b-0">
                      <td className="whitespace-nowrap py-2 pr-3 font-mono tabular-nums text-muted">
                        Turn {entry.turn}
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
                              className="font-medium text-primary hover:underline"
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
        </>
      )}
    </Card>
  );
}
