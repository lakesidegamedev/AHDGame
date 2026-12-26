"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PrivateBankRow, type HubPrivateBank } from "@/app/banking/BankingHubSections";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";

export type SortDirection = "asc" | "desc";
export type SortState<K extends string> = { key: K; dir: SortDirection } | null;

export function toggleSort<K extends string>(
  current: SortState<K>,
  column: K,
  defaultDir: SortDirection
): SortState<K> {
  if (current?.key === column) {
    return { key: column, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { key: column, dir: defaultDir };
}

export function SortableTh<K extends string>({
  label,
  column,
  sort,
  onToggle,
  defaultDir = "desc",
  align = "left",
  className = "",
}: {
  label: string;
  column: K;
  sort: SortState<K>;
  onToggle: (column: K, defaultDir: SortDirection) => void;
  defaultDir?: SortDirection;
  align?: "left" | "right";
  className?: string;
}) {
  const dir = sort && sort.key === column ? sort.dir : null;
  return (
    <th
      scope="col"
      aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : undefined}
      className={`px-4 py-3 font-semibold ${align === "right" ? "text-right" : "text-left"} ${className}`}
    >
      <button
        type="button"
        onClick={() => onToggle(column, defaultDir)}
        className={`group inline-flex items-center gap-1 uppercase tracking-widest transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
          align === "right" ? "flex-row-reverse" : ""
        } ${dir ? "text-foreground" : ""}`}
      >
        {label}
        {dir ? (
          dir === "asc" ? (
            <ArrowUp className="h-3 w-3 text-primary" aria-hidden />
          ) : (
            <ArrowDown className="h-3 w-3 text-primary" aria-hidden />
          )
        ) : (
          <ArrowUpDown
            className="h-3 w-3 text-muted/40 transition-colors group-hover:text-muted"
            aria-hidden
          />
        )}
      </button>
    </th>
  );
}

export function sortRows<T, K extends string>(
  rows: T[],
  sort: SortState<K>,
  metric: (row: T, key: K) => number | string | null,
  tiebreak: (row: T) => string
): T[] {
  if (!sort) return rows;
  const { key, dir } = sort;
  return [...rows].sort((a, b) => {
    const av = metric(a, key);
    const bv = metric(b, key);
    let cmp: number;
    if (av == null && bv == null) cmp = 0;
    else if (av == null) return 1;
    else if (bv == null) return -1;
    else if (typeof av === "string") cmp = av.localeCompare(String(bv));
    else cmp = av - Number(bv);
    const ordered = dir === "asc" ? cmp : -cmp;
    return ordered === 0 ? tiebreak(a).localeCompare(tiebreak(b)) : ordered;
  });
}

type PrivateBankSortKey = "name" | "depositApy" | "loanRate" | "health" | "deposits";
type BankCountryScope = "domestic" | "all";

interface PrivateBanksSectionProps {
  banks: HubPrivateBank[];
  primaryCountryId: CountryId;
  primaryCountryName: string;
  hasCharacter: boolean;
  fxRates?: Partial<Record<CurrencyCode, number>>;
  onDeposit: (bank: HubPrivateBank) => void;
  onBorrow: (bank: HubPrivateBank) => void;
}

export function PrivateBanksSection({
  banks,
  primaryCountryId,
  primaryCountryName,
  hasCharacter,
  fxRates,
  onDeposit,
  onBorrow,
}: PrivateBanksSectionProps) {
  const t = useTranslations("corporations.bankingHub");
  const [scope, setScope] = useState<BankCountryScope>("domestic");
  const [sort, setSort] = useState<SortState<PrivateBankSortKey>>({
    key: "deposits",
    dir: "desc",
  });
  const estRateLabel = hasCharacter ? "Est. yours" : "Est. personal";

  const domesticBanks = useMemo(
    () => banks.filter((bank) => bank.countryId === primaryCountryId),
    [banks, primaryCountryId]
  );

  const visibleBanks = scope === "domestic" ? domesticBanks : banks;

  const sorted = useMemo(
    () =>
      sortRows(
        visibleBanks,
        sort,
        (bank, key) => {
          switch (key) {
            case "name":
              return bank.name.toLowerCase();
            case "depositApy":
              return bank.charterType === "investment" ? null : bank.saverApyPercent;
            case "loanRate":
              return bank.charterType === "investment" ? null : bank.lendingRatePercent;
            case "health":
              return bank.confidence;
            case "deposits": {
              const rate = fxRates?.[bank.currency];
              return rate && rate > 0 ? bank.totalDeposits / rate : bank.totalDeposits;
            }
            default:
              return bank.name.toLowerCase();
          }
        },
        (bank) => bank.name
      ),
    [visibleBanks, sort, fxRates]
  );

  const onToggle = (key: PrivateBankSortKey, dir: SortDirection) =>
    setSort((cur) => toggleSort(cur, key, dir));

  if (banks.length === 0) {
    return (
      <EmptyState
        title="No chartered banks yet"
        description="A corporation that owns a financial sector can issue a bank charter from its Bank console."
      />
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-card-border">
        <div role="group" aria-label={t("scopeAriaLabel")} className="flex items-center gap-1">
          <button
            type="button"
            aria-pressed={scope === "domestic"}
            onClick={() => setScope("domestic")}
            className={`whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
              scope === "domestic"
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:border-card-border hover:text-foreground"
            }`}
          >
            {t("countryCount", { country: primaryCountryName, count: domesticBanks.length })}
          </button>
          <button
            type="button"
            aria-pressed={scope === "all"}
            onClick={() => setScope("all")}
            className={`whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
              scope === "all"
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:border-card-border hover:text-foreground"
            }`}
          >
            {t("allCountriesCount", { count: banks.length })}
          </button>
        </div>

        <div className="pb-1.5">
          <Badge color="default" variant="outline">
            {scope === "domestic" && domesticBanks.length < banks.length
              ? t("charteredInScope", { shown: domesticBanks.length, total: banks.length })
              : t("charteredTotal", { count: banks.length })}
          </Badge>
        </div>
      </div>

      {sorted.length === 0 ? (
        <div className="rounded-xl border border-card-border bg-card p-6 text-center shadow-card">
          <EmptyState
            title={t("noDomesticTitle", { country: primaryCountryName })}
            description={t("noDomesticDescription")}
          />
          <div className="mt-4">
            <Button type="button" variant="secondary" onClick={() => setScope("all")}>
              {t("showAllCountries", { count: banks.length })}
            </Button>
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-card-border bg-card shadow-card">
          <table className="w-full min-w-[920px] text-body-sm">
            <thead>
              <tr className="border-b border-card-border bg-card-elevated/35 text-body-sm uppercase tracking-[0.06em] text-muted">
                <SortableTh
                  label="Bank"
                  column="name"
                  sort={sort}
                  onToggle={onToggle}
                  defaultDir="asc"
                  className="pl-5"
                />
                <th scope="col" className="px-4 py-3 text-left font-semibold">
                  Charter
                </th>
                <SortableTh
                  label="Savings APY"
                  column="depositApy"
                  sort={sort}
                  onToggle={onToggle}
                  align="right"
                />
                <SortableTh
                  label="Loan rate"
                  column="loanRate"
                  sort={sort}
                  onToggle={onToggle}
                  defaultDir="asc"
                  align="right"
                />
                <SortableTh
                  label="Health"
                  column="health"
                  sort={sort}
                  onToggle={onToggle}
                  align="right"
                />
                <SortableTh
                  label="Deposits"
                  column="deposits"
                  sort={sort}
                  onToggle={onToggle}
                  align="right"
                />
                <th
                  scope="col"
                  className="z-20 border-l border-card-border bg-card-elevated px-4 py-3 text-right font-semibold sm:sticky sm:right-0"
                >
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border">
              {sorted.map((bank) => (
                <PrivateBankRow
                  key={bank.corporationId}
                  bank={bank}
                  estRateLabel={estRateLabel}
                  hasCharacter={hasCharacter}
                  onDeposit={() => onDeposit(bank)}
                  onBorrow={() => onBorrow(bank)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
