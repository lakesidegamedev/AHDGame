"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import type { CountryId } from "@/lib/constants/countriesCore";
import { Skeleton } from "@/components/ui/Skeleton";

const CentralBankSavingsTab = dynamic(
  () => import("./CentralBankSavingsTab").then((m) => ({ default: m.CentralBankSavingsTab })),
  { loading: () => <Skeleton className="h-64 w-full rounded-xl" /> }
);

const CentralBankLoanTab = dynamic(
  () => import("./CentralBankLoanTab").then((m) => ({ default: m.CentralBankLoanTab })),
  { loading: () => <Skeleton className="h-64 w-full rounded-xl" /> }
);

export type AccountsSubTab = "savings" | "loc";

export function CentralBankAccountsTab({
  countryId,
  lineOfCreditEnabled,
  activeSubTab,
  onSelectSubTab,
}: {
  countryId: CountryId;
  lineOfCreditEnabled: boolean;
  activeSubTab: AccountsSubTab;
  onSelectSubTab: (next: AccountsSubTab) => void;
}) {
  const effectiveSubTab: AccountsSubTab =
    activeSubTab === "loc" && lineOfCreditEnabled ? "loc" : "savings";

  return (
    <div className="space-y-6 pb-16">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-card-border pb-3">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onSelectSubTab("savings")}
            className={`rounded-md px-3 py-1.5 text-body-sm font-medium transition-colors ${
              effectiveSubTab === "savings"
                ? "bg-card-elevated text-foreground"
                : "text-muted hover:text-foreground"
            }`}
          >
            Savings account
          </button>
          {lineOfCreditEnabled && (
            <button
              type="button"
              onClick={() => onSelectSubTab("loc")}
              className={`rounded-md px-3 py-1.5 text-body-sm font-medium transition-colors ${
                effectiveSubTab === "loc"
                  ? "bg-card-elevated text-foreground"
                  : "text-muted hover:text-foreground"
              }`}
            >
              Line of credit
            </button>
          )}
        </div>
        <Link href="/banking" className="text-body-sm font-medium text-primary hover:underline">
          Open private banking hub
        </Link>
      </div>

      {effectiveSubTab === "savings" ? (
        <CentralBankSavingsTab countryId={countryId} />
      ) : (
        <CentralBankLoanTab countryId={countryId} />
      )}
    </div>
  );
}
