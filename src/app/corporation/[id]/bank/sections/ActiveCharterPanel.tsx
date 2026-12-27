"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatBankMoney, formatRatePercent } from "@/components/banking/formatBankMoney";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { assessCapital } from "@/lib/banking/rules/capitalAdequacy";
import { borrowingsFromCharter } from "@/lib/banking/rules/balanceSheet";
import { Segmented } from "@/components/corporation/dense/DenseKit";
import { BankPanel } from "../components/BankSection";
import type { BankTab, ConsolePayload, ShowToast } from "../types";
import { charterLabel } from "../lib/helpers";
import { StatCell } from "../components/StatCell";
import { HealthCard } from "./HealthCard";
import { RiskPanel } from "./RiskPanel";
import { OutlookStrip } from "./OutlookStrip";
import { RateOffsetEditor } from "./RateOffsetEditor";
import { LoanBookTable } from "./LoanBookTable";
import { RiskTierPolicyEditor } from "./RiskTierPolicyEditor";
import { BlacklistEditor } from "./BlacklistEditor";
import { CapacityAllocationEditor } from "./CapacityAllocationEditor";
import { DiscountWindowPanel } from "./DiscountWindowPanel";
import { RecapitalizePanel } from "./RecapitalizePanel";
import { PropBookPanel } from "./PropBookPanel";
import { InterbankPanel } from "./InterbankPanel";
import { RevokeCharterForm } from "./RevokeCharterForm";
import { CharterSwitchForm } from "./CharterSwitchForm";
import { CustomerBankPanel } from "./CustomerBankPanel";
import { DepositorBookPanel } from "./DepositorBookPanel";
import { BankTreasuryPanel } from "./BankTreasuryPanel";
import { apiErrorText } from "@/lib/errors/catalog";

/** CEO toggle for opt-in loan approval. When on, new loans queue as pending. */
function LoanApprovalToggle({
  corporationId,
  requireApproval,
  pendingCount,
  canMutate,
  onChanged,
  showToast,
}: {
  corporationId: string;
  requireApproval: boolean;
  pendingCount: number;
  canMutate: boolean;
  onChanged: () => Promise<void>;
  showToast: ShowToast;
}) {
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/corporations/${corporationId}/bank/approval`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requireApproval: !requireApproval }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not update approval mode"), "error");
        return;
      }
      showToast(
        json.requireApproval
          ? `New loans now need your approval${pendingCount > 0 ? `, starting with the ${pendingCount} waiting` : ""}`
          : "Loans auto-approve again: qualifying requests fund without waiting for you",
        "success"
      );
      await onChanged();
    } catch {
      showToast("Could not update approval mode", "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <BankPanel
      kind="ceoControl"
      title="Loan approval"
      actions={
        <Segmented
          ariaLabel="Loan approval"
          options={[
            { value: "auto", label: "Auto-approve" },
            { value: "manual", label: "Approval required" },
          ]}
          value={requireApproval ? "manual" : "auto"}
          onChange={(v) => {
            if ((v === "manual") !== requireApproval) void toggle();
          }}
          disabled={!canMutate || busy}
        />
      }
    >
      <p className="py-1.5 text-body-sm text-muted">
        {requireApproval
          ? "New loan requests wait for you to approve or decline them in the loan book."
          : "Loan requests are granted automatically when the borrower qualifies."}
      </p>
    </BankPanel>
  );
}

/**
 * Per-turn interest split from the last banking pass: what the bank paid its
 * depositors and lenders versus what its loans earned, and the net interest
 * between them. Every figure is a ledgered amount in the charter currency for
 * one turn, not a rate. Earned and paid lines are magnitudes; only the net
 * and the bottom line carry a sign.
 */
function EarningsBreakdown({
  data,
  onTreasury,
}: {
  data: ConsolePayload;
  onTreasury?: () => void;
}) {
  const t = useTranslations("corporations.bankConsole");
  const countryName = useCountryDisplayName();
  const charter = data.charter!;
  const couponArrears = data.sovereignCouponArrears ?? [];
  const unpaidCouponTotal = couponArrears.reduce((sum, row) => sum + row.amountUnpaid, 0);
  const depositInterest = charter.lastBankingDepositInterest ?? 0;
  const loanInterest = charter.lastBankingLoanInterest ?? 0;
  const sovereignCouponIncome = charter.lastBankingSovereignCouponIncome ?? 0;
  const treasuryRealizedGain = charter.lastBankingTreasuryRealizedGain ?? 0;
  const fees = charter.lastBankingLoanOriginationFees ?? 0;
  const namedFees = charter.lastBankingNamedLoanOriginationFees ?? 0;
  const householdFees = Math.max(0, fees - namedFees);
  const underwritingFees = charter.lastBankingUnderwritingFees ?? 0;
  const showUnderwritingRow = charter.type !== "retail" || underwritingFees > 0;
  const ibPaid = charter.lastBankingInterbankInterestPaid ?? 0;
  const ibReceived = charter.lastBankingInterbankInterestReceived ?? 0;
  const facility = charter.lastBankingFacilityInterest ?? 0;
  const premium = charter.lastBankingInsurancePremium ?? 0;
  const writeoffs = charter.lastBankingWriteoffs ?? 0;
  const earned = loanInterest + ibReceived;
  const paid = depositInterest + ibPaid + facility;
  const net = earned + sovereignCouponIncome - paid;
  const currency = charter.currency;
  // Headline percentages beside the dollar net: annualised over the book that
  // produced it, so the CEO reads margin, not just money.
  const loanBase = Math.max(0, charter.totalLoans);
  const depositBase = Math.max(0, charter.totalDeposits);
  const nim = loanBase > 0 ? (net * TURNS_PER_YEAR * 100) / loanBase : null;
  const costOfFunds = depositBase > 0 ? (paid * TURNS_PER_YEAR * 100) / depositBase : null;

  return (
    <BankPanel
      kind="monitor"
      title={
        <>
          Last turn earnings
          <Tooltip
            content={t("tooltips.netInterest")}
            label={t("about", { label: "Last turn earnings" })}
          />
        </>
      }
    >
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <tbody>
            <EarningsRow
              label="Interest earned"
              detail={`loans ${formatBankMoney(loanInterest, currency)}, interbank received ${formatBankMoney(ibReceived, currency)}`}
              value={formatBankMoney(earned, currency)}
              tooltip={t("tooltips.interestEarned")}
              aboutLabel={t("about", { label: "Interest earned" })}
            />
            <EarningsRow
              label="Bond coupons"
              detail="Coupon payments on bonds the bank holds in its own book"
              value={formatBankMoney(sovereignCouponIncome, currency)}
              tooltip={t("tooltips.interestEarned")}
              aboutLabel="Bond coupons"
            />
            {couponArrears.length > 0 && (
              <>
                <EarningsRow
                  label="Unpaid bond coupons"
                  detail="Coupons due on bonds the bank holds in its own book that the issuer has not paid yet"
                  value={formatBankMoney(unpaidCouponTotal, currency)}
                  tone="text-warning"
                  tooltip="Unpaid coupons stay queued and are paid when the issuer treasury has the cash."
                  aboutLabel="Unpaid bond coupons"
                />
                {couponArrears.map((row) => (
                  <EarningsRow
                    key={row.countryId}
                    label={`Unpaid coupons · ${countryName(row.countryId as CountryId)} (${row.turnsOverdue} turn${row.turnsOverdue === 1 ? "" : "s"} overdue)`}
                    detail={`${row.unpaidTurns} unpaid coupon turn${row.unpaidTurns === 1 ? "" : "s"}, oldest due turn ${row.oldestDueTurn}`}
                    value={formatBankMoney(row.amountUnpaid, currency)}
                    tone="text-warning"
                    tooltip="Coupons still owed to the bank's own book by this issuer."
                    aboutLabel="Unpaid bond coupons by issuer"
                  />
                ))}
              </>
            )}
            {treasuryRealizedGain !== 0 && (
              <EarningsRow
                label="Treasury realized gain / loss"
                detail="Paid bill sale or redemption proceeds less known purchase basis"
                value={formatBankMoney(treasuryRealizedGain, currency)}
                tooltip={t("tooltips.interestEarned")}
                aboutLabel="Treasury realized gain / loss"
              />
            )}
            <EarningsRow
              label="Interest paid"
              detail={`deposits ${formatBankMoney(depositInterest, currency)}, interbank paid ${formatBankMoney(ibPaid, currency)}, central-bank facilities ${formatBankMoney(facility, currency)}${costOfFunds != null ? `, cost of funds ${costOfFunds.toFixed(2)}%` : ""}`}
              value={formatBankMoney(paid, currency)}
              tooltip={t("tooltips.interestPaid")}
              aboutLabel={t("about", { label: "Interest paid" })}
            />
            <EarningsRow
              label="Net interest"
              detail={
                charter.lastBankingIncomeTurn != null
                  ? `banking pass T${charter.lastBankingIncomeTurn}${nim != null ? `, margin ${nim.toFixed(2)}%` : ""}`
                  : "awaiting first banking pass"
              }
              value={formatBankMoney(net, currency)}
              tone={net < 0 ? "text-error" : "text-success"}
              tooltip={t("tooltips.netInterest")}
              aboutLabel={t("about", { label: "Net interest" })}
              strong
            />
            <EarningsRow
              label="Insurance and write-offs"
              detail={`premium ${formatBankMoney(premium, currency)}, defaults ${formatBankMoney(writeoffs, currency)}`}
              value={formatBankMoney(premium + writeoffs, currency)}
              tooltip={t("tooltips.otherCharges")}
              aboutLabel={t("about", { label: "Insurance and write-offs" })}
            />
            <EarningsRow
              label={t("originationFees")}
              detail={
                namedFees > 0
                  ? `named ${formatBankMoney(namedFees, currency)}, household ${formatBankMoney(householdFees, currency)}; all loans since charter ${formatBankMoney(charter.loanOriginationFeesLifetime ?? 0, currency)}`
                  : t("originationFeesDetail", {
                      lifetime: formatBankMoney(charter.loanOriginationFeesLifetime ?? 0, currency),
                    })
              }
              value={formatBankMoney(fees, currency)}
              tooltip={t("originationFeesTooltip")}
              aboutLabel={t("about", { label: t("originationFees") })}
            />
            {showUnderwritingRow && (
              <EarningsRow
                label="Underwriting fees"
                detail="Funded IPO and corporate bond placements"
                value={formatBankMoney(underwritingFees, currency)}
                tooltip="Fees are counted only for proceeds funded by completed market fills."
                aboutLabel="Underwriting fees"
              />
            )}
            <EarningsRow
              label="Bottom line"
              detail={t("feeBottomLine")}
              value={formatBankMoney(charter.lastBankingIncome, currency)}
              tone={charter.lastBankingIncome < 0 ? "text-error" : "text-success"}
              tooltip={t("tooltips.otherCharges")}
              aboutLabel={t("about", { label: "Bottom line" })}
              strong
            />
          </tbody>
        </table>
      </div>
      {onTreasury && (
        <p className="pt-1.5 text-body-sm text-muted">
          {t("tooltips.takeProfits")}{" "}
          <button
            type="button"
            onClick={onTreasury}
            className="text-foreground underline decoration-card-border underline-offset-2 hover:decoration-foreground"
          >
            Withdraw in Treasury
          </button>
        </p>
      )}
    </BankPanel>
  );
}

function EarningsRow({
  label,
  detail,
  value,
  tone,
  tooltip,
  aboutLabel,
  strong = false,
}: {
  label: string;
  detail: string;
  value: string;
  tone?: string;
  tooltip: string;
  aboutLabel: string;
  strong?: boolean;
}) {
  return (
    <tr className={strong ? "font-medium" : undefined}>
      <td className="border-b border-card-border/60 py-1.5 pr-2 text-body-sm text-foreground">
        {label}
        <Tooltip content={tooltip} label={aboutLabel} />
      </td>
      <td className="hidden border-b border-card-border/60 px-2 py-1.5 text-body-sm text-muted md:table-cell">
        {detail}
      </td>
      <td
        className={`whitespace-nowrap border-b border-card-border/60 py-1.5 pl-2 text-right font-mono text-body-sm tabular-nums ${tone ?? "text-foreground"}`}
      >
        {value}
      </td>
    </tr>
  );
}

export function ActiveCharterPanel({
  data,
  canMutate,
  onChanged,
  showToast,
}: {
  data: ConsolePayload;
  canMutate: boolean;
  onChanged: () => Promise<void>;
  showToast: ShowToast;
}) {
  const t = useTranslations("corporations.bankConsole");
  const charter = data.charter!;
  const depositTaking = charter.type === "retail" || charter.type === "universal";
  const propEligible = charter.type === "investment" || charter.type === "universal";
  const playerPointerDeposits = Math.max(
    0,
    charter.pointerDeposits ?? Math.max(0, charter.totalDeposits - charter.npcDeposits)
  );
  const householdCash = Math.max(0, charter.npcDeposits);
  const investingVisible = propEligible && data.bankPropTradingEnabled;
  const [tab, setTab] = useState<BankTab>("overview");

  // Attention routing: each red dot names the job that needs the CEO, so the
  // console answers "what needs me?" before any panel is opened. Capital and
  // reserves are different jobs with different levers, so they badge
  // separately rather than sharing one dot for the whole funding tab.
  const pendingCount = data.loans.filter(
    (l) => l.borrowerType !== "npcBulk" && l.status === "pending"
  ).length;
  const capitalStanding = assessCapital({
    cashReserves: charter.cashReserves,
    sovereignTreasuryMarkValue: charter.sovereignTreasuryMarkValue,
    totalLoans: charter.totalLoans,
    borrowings: borrowingsFromCharter(charter),
    propBookMarkValue: charter.propBookMarkValue,
  }).standing;
  const capitalAttention = capitalStanding !== "adequate";
  const reservesAttention = charter.cashReserves < charter.requiredReserves;
  const treasuryHints = [
    capitalAttention ? t("capitalAttention") : null,
    reservesAttention ? t("reservesAttention") : null,
  ].filter((hint): hint is string => hint !== null);
  const treasuryAttention = treasuryHints.length > 0;

  const tabs: { id: BankTab; label: string; badge?: number; alert?: boolean; hint?: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "deposits", label: depositTaking ? "Deposits & Rates" : "Rates" },
    {
      id: "lending",
      label: "Lending",
      badge: pendingCount > 0 ? pendingCount : undefined,
      hint: pendingCount > 0 ? t("pendingDecisions", { count: pendingCount }) : undefined,
    },
    {
      id: "treasury",
      label: "Treasury",
      alert: treasuryAttention,
      hint: treasuryAttention ? treasuryHints.join(" · ") : undefined,
    },
    ...(investingVisible ? [{ id: "investing" as const, label: "Investing" }] : []),
    ...((data.switchableTypes?.length ?? 0) > 0 || data.canRevoke
      ? [{ id: "charter" as const, label: "Charter" }]
      : []),
  ];

  if (!canMutate) {
    const namedLoansTotal = data.loans
      .filter(
        (loan) => loan.borrowerType !== "npcBulk" && ["current", "arrears"].includes(loan.status)
      )
      .reduce((sum, loan) => sum + loan.outstanding, 0);
    const householdLoansTotal = data.householdBook?.total ?? 0;
    return (
      <div className="space-y-4">
        <HealthCard data={data} />
        <BankPanel kind="monitor" title="Bank position">
          <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
            <StatCell
              label="Bank cash"
              value={formatBankMoney(charter.cashReserves, charter.currency)}
              sub={
                depositTaking
                  ? `required ${formatBankMoney(charter.requiredReserves, charter.currency)}`
                  : "no reserve floor"
              }
            />
            <StatCell
              label="Deposits"
              value={formatBankMoney(charter.totalDeposits, charter.currency)}
              sub={
                depositTaking && data.rates
                  ? `pays ${formatRatePercent(data.rates.depositRatePercent)}`
                  : "non-deposit charter"
              }
            />
            <StatCell
              label="Loan book"
              value={formatBankMoney(charter.totalLoans, charter.currency)}
              sub={
                data.rates
                  ? `charges ${formatRatePercent(data.rates.lendingRatePercent)}`
                  : undefined
              }
            />
            <StatCell
              label="Loan mix"
              value={formatBankMoney(namedLoansTotal, charter.currency)}
              sub={`named · household ${formatBankMoney(householdLoansTotal, charter.currency)}`}
            />
            <StatCell
              label="Capital ratio"
              value={
                charter.capitalRatio != null ? `${(charter.capitalRatio * 100).toFixed(1)}%` : "-"
              }
              sub={charter.capitalStanding ?? "adequate"}
              tone={
                charter.capitalStanding === "undercapitalized"
                  ? "text-error"
                  : charter.capitalStanding === "stressed"
                    ? "text-warning"
                    : "text-success"
              }
            />
            <StatCell
              label="Book equity"
              value={
                charter.bookEquity != null
                  ? formatBankMoney(charter.bookEquity, charter.currency)
                  : "-"
              }
              sub={`posted ${formatBankMoney(charter.postedCapital, charter.currency)}`}
            />
          </div>
        </BankPanel>
        {!data.privateBankingEnabled ? (
          <p className="text-body-sm text-muted">
            Banking is paused, so this bank cannot accept new deposits or loans.
          </p>
        ) : (
          <>
            {capitalStanding !== "adequate" && (
              <p className="text-body-sm text-muted">This bank has a capital shortfall.</p>
            )}
            {data.rates && depositTaking && (
              <p className="text-body-sm text-muted">
                This bank pays {formatRatePercent(data.rates.depositRatePercent)} on deposits and
                charges {formatRatePercent(data.rates.lendingRatePercent)} on loans.
              </p>
            )}
            {data.rates && !depositTaking && (
              <p className="text-body-sm text-muted">
                This bank charges {formatRatePercent(data.rates.lendingRatePercent)} on corporate
                loans.
              </p>
            )}
            {charter.status === "active" && (
              <CustomerBankPanel
                corporationId={data.corporation.id}
                bankName={data.corporation.name}
                currency={charter.currency}
                depositTaking={depositTaking}
                depositRatePercent={data.rates?.depositRatePercent ?? null}
                onChanged={() => void onChanged()}
                showToast={showToast}
              />
            )}
          </>
        )}
        <EarningsBreakdown data={data} />
        {data.canRevoke && (
          <RevokeCharterForm
            corporationId={data.corporation.id}
            onChanged={onChanged}
            showToast={showToast}
          />
        )}
      </div>
    );
  }

  const blacklist = charter.blacklist ? (
    <BlacklistEditor
      corporationId={data.corporation.id}
      blacklist={charter.blacklist}
      availableFunds={data.blacklistableFunds ?? []}
      canMutate={canMutate}
      onChanged={onChanged}
      showToast={showToast}
    />
  ) : null;

  return (
    <div className="space-y-6">
      <HealthCard data={data} onPostCapital={() => setTab("treasury")} />
      {data.risk && (
        <RiskPanel
          risk={data.risk}
          currency={charter.currency}
          pointerDeposits={charter.pointerDeposits}
        />
      )}

      {/* Customer actions are available alongside bank management. A CEO can
          also use the bank as a personal customer. */}
      {data.privateBankingEnabled && charter.status === "active" && (
        <CustomerBankPanel
          corporationId={data.corporation.id}
          bankName={data.corporation.name}
          currency={charter.currency}
          depositTaking={depositTaking}
          depositRatePercent={data.rates?.depositRatePercent ?? null}
          onChanged={() => void onChanged()}
          showToast={showToast}
        />
      )}

      <div className="border-b border-card-border">
        <nav className="flex items-center gap-1 overflow-x-auto" aria-label="Bank console">
          {tabs.map((tabItem) => {
            const active = tab === tabItem.id;
            return (
              <button
                key={tabItem.id}
                type="button"
                onClick={() => setTab(tabItem.id)}
                aria-current={active ? "page" : undefined}
                title={tabItem.hint}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                  active
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
              >
                <span>{tabItem.label}</span>
                {tabItem.badge != null && (
                  <span className="font-mono text-body-sm tabular-nums text-warning">
                    {tabItem.badge}
                  </span>
                )}
                {tabItem.alert && (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-error" aria-hidden="true" />
                    <span className="sr-only">{tabItem.hint ?? t("needsAttention")}</span>
                  </>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {tab === "overview" && (
        <>
          <OutlookStrip data={data} />
          <BankPanel
            kind="monitor"
            title={
              <>
                {t("position")}
                <Tooltip content={t("tooltips.position")} label={t("aboutPosition")} />
              </>
            }
          >
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 pt-1 sm:grid-cols-3 lg:grid-cols-6">
              <StatCell
                label="Posted capital"
                value={formatBankMoney(charter.postedCapital, charter.currency)}
                sub={`chartered T${charter.charteredTurn}`}
                tooltip={t("tooltips.postedCapital")}
                action={{ label: t("actions.postCapital"), onClick: () => setTab("treasury") }}
              />
              <StatCell
                label="Deposits"
                value={formatBankMoney(charter.totalDeposits, charter.currency)}
                sub={`household cash ${formatBankMoney(householdCash, charter.currency)} · player pointers ${formatBankMoney(playerPointerDeposits, charter.currency)} (not cash)`}
                tooltip={t("tooltips.deposits")}
                action={{ label: t("actions.adjustRates"), onClick: () => setTab("deposits") }}
              />
              {depositTaking ? (
                <StatCell
                  label="Deposit ceiling"
                  value={formatBankMoney(
                    data.depositCeiling ?? charter.depositCeiling,
                    charter.currency
                  )}
                  sub={
                    charter.depositCeilingBinds
                      ? `network share ${((charter.branchCapacityShare ?? data.defaultBranchCapacityShare) * 100).toFixed(0)}% · binds: ${charter.depositCeilingBinds === "equity" ? "12x equity" : "deposit network"}`
                      : `network share ${((charter.branchCapacityShare ?? data.defaultBranchCapacityShare) * 100).toFixed(0)}%`
                  }
                  tooltip={t("tooltips.depositCeiling")}
                  action={{ label: t("actions.raiseCeiling"), onClick: () => setTab("deposits") }}
                />
              ) : (
                <StatCell
                  label="Lending headroom"
                  value={formatBankMoney(charter.cashReserves, charter.currency)}
                  sub="lends from its own cash, not deposits"
                  action={{ label: t("actions.manageLoans"), onClick: () => setTab("lending") }}
                />
              )}
              <StatCell
                label="Loans out"
                value={formatBankMoney(charter.totalLoans, charter.currency)}
                sub={
                  data.reserveRatio != null
                    ? `reserve requirement ${(data.reserveRatio * 100).toFixed(0)}%`
                    : undefined
                }
                tooltip={t("tooltips.loansOut")}
                action={{ label: t("actions.manageLoans"), onClick: () => setTab("lending") }}
              />
              <StatCell
                label="Last turn income"
                value={formatBankMoney(charter.lastBankingIncome, charter.currency)}
                sub={
                  charter.lastBankingIncomeTurn != null
                    ? `banking pass T${charter.lastBankingIncomeTurn}`
                    : "awaiting first banking pass"
                }
                tooltip={t("tooltips.netInterest")}
              />
              <StatCell
                label="Rates"
                value={
                  data.rates
                    ? depositTaking
                      ? `${formatRatePercent(data.rates.depositRatePercent)} / ${formatRatePercent(data.rates.lendingRatePercent)}`
                      : formatRatePercent(data.rates.lendingRatePercent)
                    : "n/a"
                }
                sub={depositTaking ? "you pay / you charge" : "you charge on corporate loans"}
                tooltip={t("tooltips.rates")}
                action={{ label: t("actions.adjustRates"), onClick: () => setTab("deposits") }}
              />
            </div>
          </BankPanel>
          <EarningsBreakdown
            data={data}
            onTreasury={charter.upstreamCapacity > 0 ? () => setTab("treasury") : undefined}
          />
        </>
      )}

      {tab === "deposits" && (
        <div className="space-y-6">
          {depositTaking && data.depositorBook && (
            <DepositorBookPanel
              book={data.depositorBook}
              currency={charter.currency}
              householdDeposits={charter.npcDeposits}
            />
          )}
          {data.corridors && (
            <RateOffsetEditor
              corporationId={data.corporation.id}
              corridors={data.corridors}
              depositOffset={charter.depositOffset}
              lendingOffset={charter.lendingOffset}
              primeRate={data.primeRate ?? data.outlook?.primeRate ?? null}
              canMutate={canMutate}
              lendingOnly={!depositTaking}
              onChanged={onChanged}
              showToast={showToast}
            />
          )}
          {depositTaking && (
            <CapacityAllocationEditor
              corporationId={data.corporation.id}
              currency={charter.currency}
              branchCapacityShare={charter.branchCapacityShare}
              depositCeiling={data.depositCeiling ?? charter.depositCeiling}
              capacityCeiling={charter.capacityCeiling}
              equityCeiling={charter.equityCeiling}
              depositCeilingBinds={charter.depositCeilingBinds}
              canMutate={canMutate}
              onChanged={onChanged}
              showToast={showToast}
            />
          )}
          {blacklist}
        </div>
      )}

      {tab === "lending" && (
        <div className="space-y-6">
          <LoanApprovalToggle
            corporationId={data.corporation.id}
            requireApproval={charter.requireApproval}
            pendingCount={pendingCount}
            canMutate={canMutate}
            onChanged={onChanged}
            showToast={showToast}
          />
          <RiskTierPolicyEditor
            corporationId={data.corporation.id}
            policy={charter.riskTierPolicy}
            canMutate={canMutate}
            onChanged={onChanged}
            showToast={showToast}
          />
          <LoanBookTable
            loans={data.loans}
            currency={charter.currency}
            householdBook={data.householdBook}
            stancePreview={data.outlook?.stancePreview ?? null}
            corporationId={data.corporation.id}
            canMutate={canMutate}
            onChanged={onChanged}
            showToast={showToast}
          />
          {blacklist}
        </div>
      )}

      {tab === "treasury" && (
        <div className="space-y-6">
          {data.bankTreasuryEnabled && data.bankTreasury && (
            <BankTreasuryPanel
              corporationId={data.corporation.id}
              overview={data.bankTreasury}
              canMutate={canMutate}
              onChanged={onChanged}
              showToast={showToast}
            />
          )}
          <RecapitalizePanel
            corporationId={data.corporation.id}
            currency={charter.currency}
            treasuryAvailable={data.corporation.liquidCapital}
            cashReserves={charter.cashReserves}
            sovereignTreasuryMarkValue={charter.sovereignTreasuryMarkValue ?? 0}
            requiredReservesAmount={charter.requiredReserves}
            withdrawable={charter.upstreamCapacity}
            totalLoans={charter.totalLoans}
            propBookMarkValue={charter.propBookMarkValue}
            borrowings={borrowingsFromCharter(charter)}
            autoUpstreamPercent={charter.autoUpstreamPercent ?? 0}
            canMutate={canMutate}
            onChanged={onChanged}
            showToast={showToast}
          />
          {depositTaking && (
            <DiscountWindowPanel
              corporationId={data.corporation.id}
              currency={charter.currency}
              canMutate={canMutate}
              onChanged={onChanged}
              showToast={showToast}
            />
          )}
          {data.bankPropTradingEnabled && (
            <InterbankPanel
              corporationId={data.corporation.id}
              currency={charter.currency}
              depositTaking={depositTaking}
              interbankDebt={charter.interbankDebt}
              cbMarginDebt={charter.cbMarginDebt}
              propBookMarkValue={charter.propBookMarkValue}
              primeRate={data.primeRate}
              loans={data.interbankLoans}
              canMutate={canMutate}
              onChanged={onChanged}
              showToast={showToast}
            />
          )}
        </div>
      )}

      {tab === "investing" && (
        <div className="space-y-6">
          {data.bankPropTradingEnabled && (
            <PropBookPanel
              key={data.propAssetOptions?.join(",") ?? "legacy"}
              assetOptions={data.propAssetOptions}
              corporationId={data.corporation.id}
              currency={charter.currency}
              positions={charter.propBook}
              markValue={charter.propBookMarkValue}
              sovereignTreasuryMarkValue={charter.sovereignTreasuryMarkValue ?? 0}
              cashReserves={charter.cashReserves}
              totalLoans={charter.totalLoans}
              borrowings={borrowingsFromCharter(charter)}
              propLeverage={data.outlook?.propLeverage ?? null}
              canMutate={canMutate}
              forexFeesEnabled={data.bankPropForexFeesEnabled === true}
              onChanged={onChanged}
              showToast={showToast}
            />
          )}
        </div>
      )}

      {tab === "charter" && (
        <div className="space-y-6">
          <BankPanel kind="reference" title="Charter">
            <p className="py-1.5 text-body-sm text-muted">
              {charterLabel(charter.type)} charter in {charter.currency}, granted on turn{" "}
              {charter.charteredTurn}. Posted capital{" "}
              <span className="font-mono text-foreground">
                {formatBankMoney(charter.postedCapital, charter.currency)}
              </span>
              .
            </p>
          </BankPanel>
          <CharterSwitchForm
            data={data}
            canMutate={canMutate}
            onChanged={onChanged}
            showToast={showToast}
          />
          {data.canRevoke ? (
            <RevokeCharterForm
              corporationId={data.corporation.id}
              onChanged={onChanged}
              showToast={showToast}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}
