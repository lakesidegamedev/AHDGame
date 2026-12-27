"use client";
import type {
  HubCentralBank,
  HubPrivateBank,
  HubSavingsRow,
  HubTab,
} from "@/app/banking/BankingHubSections";
import {
  BankingHero,
  YourSavingsSection,
  AccountCardHeader,
} from "@/app/banking/BankingHubSections";
import {
  PrivateBanksSection,
  SortableTh,
  sortRows,
  toggleSort,
  type SortState,
} from "@/app/banking/PrivateBanksSection";

import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowRight, Building2, HandCoins, Landmark, WalletCards } from "lucide-react";
import { CountryFlag } from "@/components/CountryFlag";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/contexts/ToastContext";
import { useEconomicIntent } from "@/hooks/useEconomicIntent";

import { formatBankMoney, formatRatePercent } from "@/components/banking/formatBankMoney";
import { namedLoanInstalment } from "@/lib/banking/rules/loans";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import { floorSavingsAmount, roundSavingsAmount } from "@/lib/currency/rules/savingsInterest";
import { SbaOfferCard } from "@/components/banking/SbaOfferCard";
import { SolvencyRunwayStrip } from "@/components/banking/SolvencyRunwayStrip";
import type { BorrowerCreditTier } from "@/lib/banking/rules/riskTierPolicy";
import type { SbaQuote } from "@/lib/banking/sbaLine";
import type { SbaOffer } from "@/lib/banking/rules/sba";
import { PrivateLoanModal } from "@/app/banking/PrivateLoanModal";
import { PrivateDepositModal } from "@/app/banking/PrivateDepositModal";
import { computeStrengthVsReferencePercent } from "@/lib/forex/rateSemantics";
import type { ExchangeRateDisplay } from "@/app/country/[code]/forex/types";

import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countriesCore";

const CurrencyTradeModal = dynamic(
  () =>
    import("@/components/forex/CurrencyTradeModal").then((m) => ({
      default: m.CurrencyTradeModal,
    })),
  { ssr: false }
);

type HubCeoCorporation = {
  sba?: SbaOffer;
  sbaLine?: SbaQuote | null;
  pathId?: string;
  id: string;
  name: string;
  liquidCapital: number;
  incomePerTurn: number;
  currency: CurrencyCode;
  creditRating?: string | null;
  creditTier?: BorrowerCreditTier;
  otherDebtServicePerTurn?: number;
  equityCap?: number;
  netBookEquity?: number;
  existingTotalDebt?: number;
};

type HubLoan = {
  id: string;
  bankCorporationId: string;
  bankName: string;
  bankSequentialId: number | null;
  currency: CurrencyCode;
  borrowerType: "character" | "corporation";
  borrowerId: string | null;
  borrowerName: string;
  creditedTo: "personalCash" | "corporationLiquidCapital";
  principal: number;
  outstanding: number;
  unpaidInterest?: number;
  arrearsTurns?: number;
  ratePercent: number;
  originatedTurn: number;
  requestedTurn?: number;
  termTurns: number;
  status: string;
};

type HubPayload = {
  privateBankingEnabled: boolean;
  isAdmin: boolean;
  characterId: string | null;
  characterCreditTier?: BorrowerCreditTier;
  primaryCountryId: CountryId;
  primaryCurrency: CurrencyCode;
  centralBanks: HubCentralBank[];
  privateBanks: HubPrivateBank[];
  savings: HubSavingsRow[];
  savingsBalances?: Partial<Record<CurrencyCode, number>>;
  personalCash: Partial<Record<CurrencyCode, number>>;
  exchangeRates?: Partial<Record<CurrencyCode, number>>;
  displayFxRates?: Partial<Record<CurrencyCode, number>>;
  personalIncomeByCurrency: Partial<Record<CurrencyCode, number>>;
  currentTurn: number;
  ceoCorporations: HubCeoCorporation[];
  loans: HubLoan[];
  lendingBanks: HubPrivateBank[];
};

function participatingBanks(data: HubPayload, company: HubCeoCorporation) {
  return data.lendingBanks
    .filter(
      (bank) =>
        bank.currency === company.currency &&
        bank.lendableHeadroom > 0 &&
        !company.sba?.excludedLenders?.includes(bank.corporationId)
    )
    .sort((a, b) => a.lendingRatePercent - b.lendingRatePercent);
}

export function BankingHubClient() {
  const { showToast } = useToast();
  const [data, setData] = useState<HubPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [depositBank, setDepositBank] = useState<HubPrivateBank | null>(null);
  const [sbaCompanyId, setSbaCompanyId] = useState<string | null>(null);
  const [loanBankId, setLoanBankId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<HubTab>("private");
  const [fxOpen, setFxOpen] = useState(false);
  const [fxLoading, setFxLoading] = useState(false);
  const [fxRates, setFxRates] = useState<ExchangeRateDisplay[]>([]);
  const [fxPair, setFxPair] = useState<{ from?: CurrencyCode; to?: CurrencyCode }>({});

  const openConvert = useCallback(
    async (from?: CurrencyCode, to?: CurrencyCode) => {
      setFxPair({ from, to });
      if (fxRates.length > 0) {
        setFxOpen(true);
        return;
      }
      if (fxLoading) return;
      setFxLoading(true);
      try {
        const res = await fetch("/api/forex/exchange");
        if (!res.ok) {
          showToast(
            res.status === 403
              ? "Currency exchange is not enabled in this world."
              : "Could not load exchange rates.",
            "error"
          );
          return;
        }
        const json = (await res.json()) as {
          rates?: Array<{
            countryId: CountryId;
            currencyCode: CurrencyCode;
            rate: number;
            baseRate?: number;
            rateHistory?: Array<{ turn: number; rate: number }>;
            buyVolume24?: number;
            sellVolume24?: number;
            interventionBand?: ExchangeRateDisplay["interventionBand"];
          }>;
        };
        const mapped: ExchangeRateDisplay[] = (json.rates ?? []).map((r) => ({
          countryId: r.countryId,
          currencyCode: r.currencyCode,
          rate: r.rate,
          baseRate: r.baseRate ?? r.rate,
          rateHistory: (r.rateHistory ?? []).map((h) => ({ turn: h.turn, value: h.rate })),
          strengthVsBase: r.baseRate ? computeStrengthVsReferencePercent(r.rate, r.baseRate) : 0,
          buyVolume24: r.buyVolume24,
          sellVolume24: r.sellVolume24,
          interventionBand: r.interventionBand,
        }));
        if (mapped.length === 0) {
          showToast("No exchange rates are available right now.", "info");
          return;
        }
        setFxRates(mapped);
        setFxOpen(true);
      } catch {
        showToast("Could not load exchange rates.", "error");
      } finally {
        setFxLoading(false);
      }
    },
    [fxLoading, fxRates.length, showToast]
  );

  const load = useCallback(async () => {
    return fetch("/api/banking/hub")
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as HubPayload & { error?: string };
        if (!res.ok) {
          setError(apiErrorText(json, "Failed to load banking hub"));
          setData(null);
          return;
        }
        setError(null);
        setData(json);
      })
      .catch(async () => {
        setError("Failed to load banking hub");
        setData(null);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    void load();
    const requested = new URLSearchParams(window.location.search).get("sba");
    if (requested) queueMicrotask(() => setSbaCompanyId(requested));
  }, [load]);

  if (loading && !data) {
    return (
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <EmptyState title="Banking unavailable" description={error ?? "Could not load."} />
      </div>
    );
  }

  const companies = (data.ceoCorporations ?? []).filter((c) => (c.sbaLine?.available ?? 0) > 0);
  const target = companies.find((c) => c.id === sbaCompanyId && c.sbaLine?.privateRate != null);
  const lenders = target ? participatingBanks(data, target) : [];
  const primary = data.centralBanks.find((b) => b.isPrimary);
  const primaryCountryName =
    primary?.countryName ??
    data.privateBanks.find((b) => b.countryId === data.primaryCountryId)?.countryName ??
    data.primaryCountryId;
  const resolvedTab: HubTab = data.privateBankingEnabled ? activeTab : "central";
  const arrearsLoans = (data.loans ?? []).filter(
    (l) => (l.arrearsTurns ?? 0) > 0 || l.status === "defaulted"
  );
  const visibleTabs: Array<{ id: HubTab; label: string; icon: typeof Landmark; count?: number }> = [
    ...(data.privateBankingEnabled
      ? [
          {
            id: "private" as const,
            label: "Private banks",
            icon: Building2,
            count: data.privateBanks.length,
          },
        ]
      : []),
    { id: "central", label: "Central banks", icon: Landmark, count: data.centralBanks.length },
    ...(data.privateBankingEnabled
      ? [{ id: "accounts" as const, label: "Your accounts", icon: WalletCards }]
      : []),
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 pb-16 sm:px-6 sm:py-8">
      <BankingHero
        primary={primary}
        privateBankingEnabled={data.privateBankingEnabled}
        hasCharacter={!!data.characterId}
        primaryCurrency={data.primaryCurrency}
        personalCash={data.personalCash ?? {}}
        savingsBalances={data.savingsBalances ?? {}}
        displayFxRates={data.displayFxRates ?? {}}
        onNavigate={setActiveTab}
        onConvert={
          data.characterId ? () => void openConvert(data.primaryCurrency, undefined) : undefined
        }
      />

      {companies.map((c) => (
        <SbaOfferCard
          key={c.id}
          companyId={c.id}
          pathId={c.pathId ?? c.id}
          name={c.name}
          quote={c.sbaLine!}
          compare={() => setSbaCompanyId(c.id)}
          noLender={participatingBanks(data, c).length === 0}
        />
      ))}
      {sbaCompanyId && !target && (
        <p role="status">
          No current SBA bank offer for that company. Review its eligibility under Finance.
        </p>
      )}
      {target && lenders.length > 0 && (
        <PrivateLoanModal
          banks={lenders}
          ceoCorporations={[target]}
          personalCash={data.personalCash ?? {}}
          exchangeRates={data.exchangeRates ?? {}}
          personalIncomeByCurrency={data.personalIncomeByCurrency ?? {}}
          currentTurn={data.currentTurn}
          loans={data.loans ?? []}
          hasCharacter={false}
          characterCreditTier={data.characterCreditTier}
          initialCorporationId={target.id}
          onClose={() => setSbaCompanyId(null)}
          onChanged={load}
          showToast={showToast}
        />
      )}
      {data.privateBankingEnabled && data.privateBanks.length > 0 && (
        <SolvencyRunwayStrip banks={data.privateBanks} />
      )}
      {data.privateBankingEnabled && arrearsLoans.length > 0 && resolvedTab !== "accounts" && (
        <section
          aria-label="Loans in arrears"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-error/40 border-l-4 border-l-error bg-error/5 px-4 py-3 shadow-card"
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-error/15 px-2 py-0.5 text-body-sm font-bold uppercase tracking-wide text-error">
                Overdue
              </span>
              <p className="text-body font-semibold text-foreground">
                {arrearsLoans.length === 1
                  ? arrearsLoans[0].status === "defaulted"
                    ? `1 loan is defaulted (${arrearsLoans[0].bankName})`
                    : `1 loan is in arrears (${arrearsLoans[0].bankName})`
                  : `${arrearsLoans.length} loans need attention`}
              </p>
            </div>
            <p className="mt-0.5 text-body-sm text-muted">
              Review overdue or defaulted balances under Your accounts to catch up or settle
              defaults before penalties compound.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab("accounts")}
            className="shrink-0 rounded-lg bg-primary px-3.5 py-1.5 text-body-sm font-semibold text-primary-foreground hover:opacity-90"
          >
            Open accounts
          </button>
        </section>
      )}
      <HubTabs tabs={visibleTabs} activeTab={resolvedTab} onChange={setActiveTab} />

      {resolvedTab === "central" && (
        <section
          id="banking-panel-central"
          role="tabpanel"
          aria-labelledby="banking-tab-central"
          className="space-y-4"
        >
          <SectionHeading
            id="central-banks-heading"
            title="Central banks"
            description="Compare the policy rates that set the baseline for saving and borrowing in each currency."
          />
          <CentralBanksTable banks={data.centralBanks} />
        </section>
      )}

      {data.privateBankingEnabled && resolvedTab === "private" && (
        <section
          id="banking-panel-private"
          role="tabpanel"
          aria-labelledby="banking-tab-private"
          className="space-y-4"
        >
          <SectionHeading
            id="private-banks-heading"
            title="Private banks"
            description="Chartered institutions compete on rates while reserve rules and deposit insurance shape their risk."
          />
          <PrivateBanksSection
            banks={data.privateBanks}
            primaryCountryId={data.primaryCountryId}
            primaryCountryName={primaryCountryName}
            hasCharacter={!!data.characterId}
            fxRates={data.displayFxRates ?? data.exchangeRates}
            onDeposit={setDepositBank}
            onBorrow={(bank) => setLoanBankId(bank.corporationId)}
          />
        </section>
      )}

      {data.privateBankingEnabled && resolvedTab === "accounts" && (
        <section
          id="banking-panel-accounts"
          role="tabpanel"
          aria-labelledby="banking-tab-accounts"
          className="space-y-4"
        >
          <SectionHeading
            id="accounts-heading"
            title="Your accounts"
            description="Place each savings balance where it earns the best return, or arrange new credit."
          />
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <YourSavingsSection rows={data.savings} onChanged={load} showToast={showToast} />
            <GetLoanForm
              banks={data.lendingBanks}
              ceoCorporations={data.ceoCorporations}
              personalCash={data.personalCash ?? {}}
              exchangeRates={data.exchangeRates ?? {}}
              personalIncomeByCurrency={data.personalIncomeByCurrency ?? {}}
              currentTurn={data.currentTurn ?? 1}
              loans={data.loans ?? []}
              hasCharacter={!!data.characterId}
              onChanged={load}
              showToast={showToast}
            />
          </div>
          <YourLoansSection
            loans={data.loans ?? []}
            currentTurn={data.currentTurn}
            primaryCurrency={data.primaryCurrency}
            personalCash={data.personalCash ?? {}}
            ceoCorporations={data.ceoCorporations ?? []}
            onConvert={data.characterId ? (from, to) => void openConvert(from, to) : undefined}
            onChanged={load}
            showToast={showToast}
          />
        </section>
      )}

      {data.isAdmin && (
        <AdminUnwindPanel banks={data.privateBanks} onChanged={load} showToast={showToast} />
      )}

      {depositBank && data.characterId && (
        <PrivateDepositModal
          bank={depositBank}
          availableCash={data.personalCash?.[depositBank.currency] ?? 0}
          onClose={() => setDepositBank(null)}
          onChanged={load}
          showToast={showToast}
        />
      )}
      {loanBankId && data.characterId && (
        <PrivateLoanModal
          banks={data.lendingBanks}
          ceoCorporations={data.ceoCorporations}
          personalCash={data.personalCash ?? {}}
          exchangeRates={data.exchangeRates ?? {}}
          personalIncomeByCurrency={data.personalIncomeByCurrency ?? {}}
          currentTurn={data.currentTurn ?? 1}
          loans={data.loans ?? []}
          hasCharacter
          characterCreditTier={data.characterCreditTier}
          initialBankId={loanBankId}
          onClose={() => setLoanBankId(null)}
          onChanged={load}
          showToast={showToast}
        />
      )}
      {fxOpen && data.characterId && (
        <CurrencyTradeModal
          open={fxOpen}
          onClose={() => setFxOpen(false)}
          rates={fxRates}
          wallet={{
            campaign: 0,
            personal: data.personalCash ?? {},
            homeCurrency: data.primaryCurrency,
          }}
          initialFrom={fxPair.from}
          initialTo={fxPair.to}
          onTradeComplete={() => void load()}
        />
      )}
    </div>
  );
}

function HubTabs({
  tabs,
  activeTab,
  onChange,
}: {
  tabs: Array<{ id: HubTab; label: string; icon: typeof Landmark; count?: number }>;
  activeTab: HubTab;
  onChange: (tab: HubTab) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Banking sections"
      className="flex gap-1 overflow-x-auto border-b border-card-border"
    >
      {tabs.map((tab) => {
        const Icon = tab.icon;
        const active = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            id={`banking-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={`banking-panel-${tab.id}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(tab.id)}
            className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              active
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:border-card-border hover:text-foreground"
            }`}
          >
            <Icon className="h-4 w-4" aria-hidden />
            <span>{tab.label}</span>
            {typeof tab.count === "number" && (
              <span
                className={`rounded-full px-1.5 py-px font-mono text-body-sm tabular-nums ${
                  active ? "bg-primary/15 text-primary" : "bg-card-muted text-muted"
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

type SectionHeadingProps = {
  id: string;
  title: string;
  description: string;
  aside?: React.ReactNode;
};

function SectionHeading({ id, title, description, aside }: SectionHeadingProps) {
  return (
    <div className="flex items-end justify-between gap-4">
      <div className="min-w-0">
        <h2 id={id} className="text-heading font-bold tracking-tight text-foreground">
          {title}
        </h2>
        <p className="mt-1 max-w-2xl text-body text-muted">{description}</p>
      </div>
      {aside && <div className="hidden shrink-0 sm:block">{aside}</div>}
    </div>
  );
}

// ── Central banks table ────────────────────────────────────────────────

type CentralBankSortKey = "name" | "prime" | "apy";

function CentralBanksTable({ banks }: { banks: HubCentralBank[] }) {
  const [sort, setSort] = useState<SortState<CentralBankSortKey>>(null);

  const sorted = useMemo(
    () =>
      sortRows(
        banks,
        sort,
        (bank, key) => {
          if (key === "name") return bank.bankName.toLowerCase();
          if (key === "prime") return bank.primeRate;
          return bank.savingsApyPercent;
        },
        (bank) => bank.bankName
      ),
    [banks, sort]
  );

  return (
    <div className="overflow-x-auto rounded-xl border border-card-border bg-card shadow-card">
      <table className="w-full min-w-[640px] text-body-sm">
        <thead>
          <tr className="border-b border-card-border bg-card-elevated/35 text-body-sm uppercase tracking-[0.06em] text-muted">
            <SortableTh
              label="Bank"
              column="name"
              sort={sort}
              onToggle={(key, dir) => setSort((cur) => toggleSort(cur, key, dir))}
              defaultDir="asc"
              className="pl-5"
            />
            <th scope="col" className="px-4 py-3 text-left font-semibold">
              Currency
            </th>
            <SortableTh
              label="Prime rate"
              column="prime"
              sort={sort}
              onToggle={(key, dir) => setSort((cur) => toggleSort(cur, key, dir))}
              align="right"
            />
            <SortableTh
              label="Savings APY"
              column="apy"
              sort={sort}
              onToggle={(key, dir) => setSort((cur) => toggleSort(cur, key, dir))}
              align="right"
            />
            <th scope="col" className="relative px-5 py-3 text-right font-semibold">
              <span className="sr-only">Open</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-card-border">
          {sorted.map((bank) => (
            <tr key={bank.currency} className="transition-colors hover:bg-background/40">
              <td className="px-5 py-3.5">
                <Link
                  href={bank.href}
                  className="group flex min-w-0 items-center gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span className="flex h-8 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-card-border bg-card-elevated">
                    <CountryFlag
                      country={bank.countryId}
                      width={32}
                      height={22}
                      title={bank.countryName}
                    />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-foreground transition-colors group-hover:text-primary">
                      {bank.bankName}
                    </span>
                    <span className="block text-body-sm text-muted">{bank.countryName}</span>
                  </span>
                </Link>
              </td>
              <td className="px-4 py-3.5 font-mono text-body-sm font-semibold text-muted">
                {bank.currency}
              </td>
              <td className="px-4 py-3.5 text-right font-mono text-body font-bold tabular-nums text-foreground">
                {formatRatePercent(bank.primeRate)}
              </td>
              <td className="px-4 py-3.5 text-right font-mono text-body font-bold tabular-nums text-success">
                {formatRatePercent(bank.savingsApyPercent)}
              </td>
              <td className="px-5 py-3.5 text-right">
                {bank.isPrimary ? (
                  <Badge color="primary" variant="subtle">
                    Your bank
                  </Badge>
                ) : (
                  <Link
                    href={bank.href}
                    aria-label={`Open ${bank.bankName}`}
                    className="inline-flex items-center gap-1 text-body-sm font-semibold text-muted transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    Open desk
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GetLoanForm({
  banks,
  ceoCorporations,
  personalCash,
  exchangeRates,
  personalIncomeByCurrency,
  currentTurn,
  loans,
  hasCharacter,
  onChanged,
  showToast,
}: {
  banks: HubPrivateBank[];
  ceoCorporations: HubCeoCorporation[];
  personalCash: Partial<Record<CurrencyCode, number>>;
  exchangeRates: Partial<Record<CurrencyCode, number>>;
  personalIncomeByCurrency: Partial<Record<CurrencyCode, number>>;
  currentTurn: number;
  loans: HubLoan[];
  hasCharacter: boolean;
  onChanged: () => Promise<void>;
  showToast: (msg: string, type?: "success" | "error" | "info" | "warning") => void;
}) {
  const [open, setOpen] = useState(false);

  if (banks.length === 0) {
    return (
      <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
        <AccountCardHeader
          icon={HandCoins}
          title="New credit"
          description="Borrow personally or for a corporation you lead."
        />
        <EmptyState
          title="No lending banks"
          description="Deposit-taking banks (retail or universal) appear here when chartered."
        />
      </div>
    );
  }

  return (
    <>
      <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
        <AccountCardHeader
          icon={HandCoins}
          title="New credit"
          description="Borrow personally or for a corporation you lead."
        />
        <div className="space-y-4 p-5">
          <div className="rounded-xl border border-card-border bg-background/45 px-4 py-3 text-body leading-relaxed text-muted">
            <p className="font-semibold text-foreground">Clear terms before you submit</p>
            <p className="mt-1">
              Choose Personal loan or Corporation loan. The review screen shows the lender, quoted
              rate, destination, payment estimate, and maximum before any request is sent.
            </p>
          </div>
          <Button type="button" className="w-full" onClick={() => setOpen(true)}>
            Arrange private-bank loan
          </Button>
        </div>
      </div>
      {open && (
        <PrivateLoanModal
          banks={banks}
          ceoCorporations={ceoCorporations}
          personalCash={personalCash}
          exchangeRates={exchangeRates}
          personalIncomeByCurrency={personalIncomeByCurrency}
          currentTurn={currentTurn}
          loans={loans}
          hasCharacter={hasCharacter}
          onClose={() => setOpen(false)}
          onChanged={onChanged}
          showToast={showToast}
        />
      )}
    </>
  );
}
function YourLoansSection({
  loans,
  currentTurn,
  primaryCurrency,
  personalCash,
  ceoCorporations,
  onConvert,
  onChanged,
  showToast,
}: {
  loans: HubLoan[];
  currentTurn: number;
  primaryCurrency: CurrencyCode;
  personalCash: Partial<Record<CurrencyCode, number>>;
  ceoCorporations: HubCeoCorporation[];
  onConvert?: (from: CurrencyCode, to: CurrencyCode) => void;
  onChanged: () => Promise<void>;
  showToast: (msg: string, type?: "success" | "error" | "info" | "warning") => void;
}) {
  const [payingId, setPayingId] = useState<string | null>(null);
  const [repayAmount, setRepayAmount] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const requestRepayment = useEconomicIntent();

  const availableFor = (loan: HubLoan): number => {
    if (loan.borrowerType === "character") {
      return Math.max(0, personalCash[loan.currency] ?? 0);
    }
    const corp = ceoCorporations.find((c) => c.id === loan.borrowerId);
    return Math.max(0, corp?.liquidCapital ?? 0);
  };

  const openRepay = (loan: HubLoan) => {
    setPayingId(loan.id);
    const payoff = roundSavingsAmount(loan.outstanding + (loan.unpaidInterest ?? 0), loan.currency);
    const fill = Math.min(payoff, floorSavingsAmount(availableFor(loan), loan.currency));
    setRepayAmount(fill > 0 ? String(fill) : "");
  };

  const submitRepay = async (loan: HubLoan, payOff: boolean) => {
    const parsed = parseFloat(repayAmount);
    if (!payOff && (!Number.isFinite(parsed) || parsed <= 0)) {
      showToast("Enter a positive repayment amount.", "error");
      return;
    }
    setBusyId(loan.id);
    try {
      const res = await requestRepayment(
        `/api/banking/loans/${loan.id}/repay`,
        payOff ? { payOff: true } : { amount: parsed }
      ).catch(() => null);
      if (!res) {
        showToast("Network error while sending loan repayment.", "error");
        return;
      }
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        payment?: number;
        remainingOutstanding?: number;
      };
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not process loan repayment"), "error");
        return;
      }
      const paidText = formatCurrencyFaceAmount(json.payment ?? parsed, loan.currency);
      showToast(
        (json.remainingOutstanding ?? 0) <= 0
          ? `Paid off ${loan.bankName} loan (${paidText}).`
          : `Paid ${paidText} toward ${loan.bankName} loan.`,
        "success"
      );
      setPayingId(null);
      setRepayAmount("");
      await onChanged();
    } finally {
      setBusyId(null);
    }
  };

  const cancelPending = async (loan: HubLoan) => {
    setBusyId(loan.id);
    try {
      const res = await fetch(`/api/banking/loans/${loan.id}`, { method: "DELETE" });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not cancel loan request"), "error");
        return;
      }
      showToast(`Cancelled pending loan request with ${loan.bankName}.`, "success");
      await onChanged();
    } finally {
      setBusyId(null);
    }
  };

  const payingLoan = payingId ? (loans.find((l) => l.id === payingId) ?? null) : null;

  return (
    <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
      <AccountCardHeader
        icon={HandCoins}
        title="Your loans"
        description="Private-bank credit drawn or awaiting approval. Character loans use personal cash; corporation loans use that company's liquid capital."
      />
      {loans.length === 0 ? (
        <EmptyState
          title="No open private-bank loans"
          description="New credit appears here as soon as it is originated or queued for approval, including where proceeds go."
        />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-body">
              <thead>
                <tr className="border-b border-card-border text-left text-body font-semibold text-foreground">
                  <th className="px-5 py-3 font-semibold">Bank</th>
                  <th className="px-4 py-3 font-semibold">Borrower</th>
                  <th className="px-4 py-3 font-semibold text-right">Principal</th>
                  <th className="px-4 py-3 font-semibold text-right">Remaining</th>
                  <th className="px-4 py-3 font-semibold text-right">Payment / turn</th>
                  <th className="px-4 py-3 font-semibold text-right">Rate &amp; term</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-5 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border">
                {loans.map((loan) => {
                  const isActive = loan.status === "current" || loan.status === "arrears";
                  const isDefaulted = loan.status === "defaulted";
                  const isRepayable = isActive || isDefaulted;
                  const isPending = loan.status === "pending";
                  const inst = isActive
                    ? namedLoanInstalment(
                        {
                          outstanding: loan.outstanding,
                          ratePercent: loan.ratePercent,
                          originatedTurn: loan.originatedTurn,
                          termTurns: loan.termTurns,
                          arrearsTurns: loan.arrearsTurns,
                          unpaidInterest: loan.unpaidInterest,
                        },
                        currentTurn + 1
                      )
                    : null;
                  const displayedDue = roundSavingsAmount(inst?.paymentDue ?? 0, loan.currency);
                  const displayedInterest = roundSavingsAmount(
                    inst?.interestDue ?? 0,
                    loan.currency
                  );
                  const busy = busyId === loan.id;
                  return (
                    <tr key={loan.id}>
                      <td className="px-5 py-3">
                        <Link
                          href={
                            loan.bankSequentialId != null
                              ? `/corporation/${loan.bankSequentialId}?tab=bank`
                              : `/corporation/${loan.bankCorporationId}?tab=bank`
                          }
                          className="font-medium text-primary hover:opacity-80"
                        >
                          {loan.bankName}
                        </Link>
                        <p className="font-mono text-body-sm text-muted">{loan.currency}</p>
                      </td>
                      <td className="px-4 py-3">
                        {loan.borrowerName}
                        <p className="text-body-sm text-muted">
                          {loan.creditedTo === "personalCash"
                            ? "Personal cash"
                            : `${loan.borrowerName} liquid capital`}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-muted">
                        {formatBankMoney(loan.principal, loan.currency)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <div>{formatBankMoney(loan.outstanding, loan.currency)}</div>
                        {(loan.unpaidInterest ?? 0) > 0 && (
                          <div className="text-body-sm text-warning">
                            +{formatCurrencyFaceAmount(loan.unpaidInterest!, loan.currency)} unpaid
                            int.
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {inst ? (
                          <div>
                            <div>{formatCurrencyFaceAmount(displayedDue, loan.currency)}</div>
                            <div className="text-body-sm text-muted">
                              {formatCurrencyFaceAmount(
                                displayedDue - displayedInterest,
                                loan.currency
                              )}{" "}
                              P + {formatCurrencyFaceAmount(displayedInterest, loan.currency)} I
                            </div>
                          </div>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <div>{formatRatePercent(loan.ratePercent)}</div>
                        <div className="text-body-sm text-muted">
                          {isPending
                            ? `${loan.termTurns}t`
                            : inst
                              ? `${inst.remainingTurns}t left`
                              : `${loan.termTurns}t`}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          color={
                            loan.status === "current"
                              ? "success"
                              : loan.status === "arrears"
                                ? "warning"
                                : loan.status === "defaulted"
                                  ? "error"
                                  : "default"
                          }
                          variant="subtle"
                        >
                          {loan.status === "arrears" && loan.arrearsTurns
                            ? `arrears (${loan.arrearsTurns}/8)`
                            : loan.status === "written_off"
                              ? "written off"
                              : loan.status}
                        </Badge>
                      </td>
                      <td className="px-5 py-3 text-right">
                        {isRepayable && (
                          <Button
                            type="button"
                            size="sm"
                            variant={isDefaulted ? "primary" : "secondary"}
                            onClick={() =>
                              payingId === loan.id ? setPayingId(null) : openRepay(loan)
                            }
                            disabled={busy}
                          >
                            {payingId === loan.id
                              ? "Close"
                              : isDefaulted
                                ? "Settle default"
                                : "Pay down"}
                          </Button>
                        )}
                        {isPending && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => void cancelPending(loan)}
                            disabled={busy}
                          >
                            {busy ? "Cancelling..." : "Cancel"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {payingLoan && (
            <div className="border-t border-card-border bg-background/50 px-5 py-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-body font-semibold text-foreground">
                    {payingLoan.status === "defaulted" ? "Settle defaulted" : "Pay down"}{" "}
                    {payingLoan.bankName} loan ({payingLoan.borrowerName})
                  </p>
                  {payingLoan.status === "defaulted" && (
                    <p className="text-body-sm text-warning">
                      Paying off this defaulted loan clears your cross-bank borrowing penalty once
                      no other defaults remain.
                    </p>
                  )}
                  <p className="text-body-sm text-muted">
                    Payoff:{" "}
                    <span className="font-mono text-foreground">
                      {formatCurrencyFaceAmount(
                        payingLoan.outstanding + (payingLoan.unpaidInterest ?? 0),
                        payingLoan.currency
                      )}
                    </span>{" "}
                    · Available cash:{" "}
                    <span className="font-mono text-foreground">
                      {formatCurrencyFaceAmount(availableFor(payingLoan), payingLoan.currency)}
                    </span>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    value={repayAmount}
                    onChange={(e) => setRepayAmount(e.target.value)}
                    inputMode="decimal"
                    placeholder={`Amount (${payingLoan.currency})`}
                    aria-label="Loan repayment amount"
                    className="w-40 font-mono"
                  />
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void submitRepay(payingLoan, false)}
                    disabled={busyId === payingLoan.id}
                  >
                    {busyId === payingLoan.id ? "Paying..." : "Apply payment"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => void submitRepay(payingLoan, true)}
                    disabled={
                      busyId === payingLoan.id ||
                      availableFor(payingLoan) <
                        payingLoan.outstanding + (payingLoan.unpaidInterest ?? 0)
                    }
                  >
                    Pay off in full
                  </Button>
                  {onConvert &&
                    payingLoan.borrowerType === "character" &&
                    payingLoan.currency !== primaryCurrency &&
                    availableFor(payingLoan) <
                      payingLoan.outstanding + (payingLoan.unpaidInterest ?? 0) && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => onConvert(primaryCurrency, payingLoan.currency)}
                      >
                        Convert {primaryCurrency} to {payingLoan.currency}
                      </Button>
                    )}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function AdminUnwindPanel({
  banks,
  onChanged,
  showToast,
}: {
  banks: HubPrivateBank[];
  onChanged: () => Promise<void>;
  showToast: (msg: string, type?: "success" | "error" | "info" | "warning") => void;
}) {
  const [selectedCorpId, setCorpId] = useState("");
  const corpId = selectedCorpId || banks[0]?.corporationId || "";
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (!corpId || !reason.trim()) {
      showToast("Corporation and reason are required", "error");
      return;
    }
    if (
      !confirm(
        "Force-unwind this bank? Depositors flip to the central bank. This cannot be undone."
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/banking/unwind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ corporationId: corpId, reason: reason.trim() }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast(apiErrorText(json, "Unwind failed"), "error");
        return;
      }
      showToast("Bank unwound", "success");
      setReason("");
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-error/30 bg-error/5 p-5">
      <h2 className="text-heading font-semibold text-error">Admin: unwind bank</h2>
      <p className="text-body text-muted">
        Operator escape hatch. Works even when private banking is frozen. Admin only.
      </p>
      {banks.length === 0 ? (
        <p className="text-body text-muted">No active bank charters to unwind.</p>
      ) : (
        <div className="grid gap-3 max-w-xl">
          <label className="block space-y-1 text-body-sm text-muted">
            Bank corporation
            <select
              className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground"
              value={corpId}
              onChange={(e) => setCorpId(e.target.value)}
              aria-label="Bank to unwind"
            >
              {banks.map((b) => (
                <option key={b.corporationId} value={b.corporationId}>
                  {b.name} ({b.countryName}
                  {b.sequentialId != null ? ` #${b.sequentialId}` : ""})
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-body-sm text-muted">
            Reason
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              aria-label="Unwind reason"
            />
          </label>
          <Button type="button" variant="destructive" onClick={() => void run()} disabled={busy}>
            {busy ? "Unwinding..." : "Force unwind"}
          </Button>
        </div>
      )}
    </section>
  );
}
