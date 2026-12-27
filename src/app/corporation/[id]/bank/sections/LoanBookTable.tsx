"use client";

import { useState } from "react";
import Link from "next/link";
import { formatBankMoney, formatRatePercent } from "@/components/banking/formatBankMoney";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  LENDING_PROFILES,
  type CreditBandId,
  type LendingProfileId,
} from "@/lib/banking/rules/creditBands";
import { ARREARS_DEFAULT_TURNS, MAX_NPC_FLOW_PER_TURN_FRACTION } from "@/lib/banking/rules/loans";
import { LOAN_RESTRUCTURE_EXTRA_TURNS, type LoanAction } from "@/lib/banking/rules/loanRecourse";
import {
  BORROWER_CREDIT_TIER_LABELS,
  type BorrowerCreditTier,
} from "@/lib/banking/rules/riskTierPolicy";
import type { ConsolePayload, OutlookPayload } from "../types";
import { partyHref, turnsToHours } from "../lib/helpers";
import { SmallButton, TableScroll, Td, Th } from "@/components/corporation/dense/DenseKit";
import { BankPanel } from "../components/BankSection";
import { apiErrorText } from "@/lib/errors/catalog";

/** Rating tone: investment grade reads neutral, junk warns, CCC is the danger. */
const BAND_TONE: Record<CreditBandId, string> = {
  AAA: "text-foreground",
  AA: "text-foreground",
  A: "text-foreground",
  BBB: "text-foreground",
  BB: "text-warning",
  B: "text-warning",
  CCC: "text-error",
};

const STATUS_TONE: Record<string, string> = {
  current: "text-success",
  pending: "text-foreground",
  arrears: "text-warning",
  defaulted: "text-error",
  written_off: "text-muted",
  repaid: "text-muted",
  rejected: "text-error",
};

const STATUS_LABEL: Record<string, string> = {
  written_off: "written off",
};

const TIER_BADGE_CLASS: Record<BorrowerCreditTier, string> = {
  clean: "border-success/35 bg-success/10 text-success",
  priorDefault: "border-warning/40 bg-warning/10 text-warning",
  activePenalty: "border-error/45 bg-error/10 text-error",
};

function HouseholdBookTable({
  book,
  currency,
}: {
  book: NonNullable<ConsolePayload["householdBook"]>;
  currency: CurrencyCode;
}) {
  const max = Math.max(...book.rows.map((r) => r.outstanding), 1);

  return (
    <div className="space-y-1">
      <p className="flex flex-wrap gap-x-5 gap-y-1 py-1 text-body-sm text-muted">
        <span>
          Household book{" "}
          <span className="font-mono font-medium tabular-nums text-foreground">
            {formatBankMoney(book.total, currency)}
          </span>
        </span>
        <span>
          Blended rate{" "}
          <span className="font-mono tabular-nums text-foreground">
            {book.blendedRatePercent === null ? "n/a" : `${book.blendedRatePercent.toFixed(2)}%`}
          </span>
        </span>
        <span>
          Expected loss{" "}
          <span className="font-mono tabular-nums text-foreground">
            {book.blendedExpectedDefaultPercent === null
              ? "n/a"
              : `${book.blendedExpectedDefaultPercent.toFixed(2)}%`}
          </span>
        </span>
      </p>
      <TableScroll>
        <table className="w-full min-w-[560px] border-collapse">
          <thead>
            <tr>
              <Th>Rating</Th>
              <Th align="right">Balance</Th>
              <Th align="right">Target</Th>
              <Th>Share of book</Th>
              <Th align="right">Rate</Th>
              <Th align="right">Expected default</Th>
            </tr>
          </thead>
          <tbody>
            {book.rows.map((row) => (
              <tr key={row.band} className={row.open ? "" : "opacity-60"}>
                <Td>
                  <span className={`font-mono font-medium ${BAND_TONE[row.band]}`}>{row.band}</span>
                  {!row.open && <span className="ml-2 text-body-sm text-muted">closed</span>}
                  {row.isLegacy && (
                    <span
                      className="ml-2 text-body-sm text-muted"
                      title="Originated before the book was split by rating. Runs off at its original rate."
                    >
                      legacy
                    </span>
                  )}
                </Td>
                <Td align="right">
                  {row.outstanding > 0 ? formatBankMoney(row.outstanding, currency) : ""}
                </Td>
                <Td
                  align="right"
                  className="text-muted"
                  title={
                    row.open
                      ? "Outstanding this band is building toward under the current stance"
                      : "Closed bands run off toward zero instead of being topped up"
                  }
                >
                  {row.target === null || row.target === undefined
                    ? ""
                    : row.target > 0
                      ? formatBankMoney(row.target, currency)
                      : "run off"}
                </Td>
                <Td numeric={false} className="w-1/4">
                  <div className="h-1.5 w-full overflow-hidden rounded-sm bg-card-border/60">
                    <div
                      className="h-full bg-foreground/60"
                      style={{ width: `${(row.outstanding / max) * 100}%` }}
                    />
                  </div>
                </Td>
                <Td align="right">
                  {row.ratePercent === null ? "" : `${row.ratePercent.toFixed(2)}%`}
                </Td>
                <Td align="right" className="text-muted">
                  {row.expectedDefaultRatePercent.toFixed(2)}%
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </div>
  );
}

function LendingProfilePicker({
  corporationId,
  currency,
  current,
  stancePreview,
  canMutate,
  onChanged,
  showToast,
}: {
  corporationId: string;
  currency: CurrencyCode;
  current: LendingProfileId;
  /** Per-stance economics from the outlook: return, loss, funding, travel time. */
  stancePreview: OutlookPayload["stancePreview"] | null;
  canMutate: boolean;
  onChanged: () => void;
  showToast: (message: string, tone?: "success" | "error") => void;
}) {
  const [busy, setBusy] = useState(false);

  const save = async (profile: LendingProfileId) => {
    if (profile === current || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/corporations/${corporationId}/bank/lending-profile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile }),
      });
      const json = await res.json();
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not set the lending profile"), "error");
        return;
      }
      const preview = stancePreview?.find((s) => s.profile === profile);
      showToast(
        preview
          ? `${profile === "conservative" ? "Conservative" : profile === "balanced" ? "Balanced" : "Aggressive"} stance saved: steers toward a ${formatBankMoney(preview.fundingTied, currency)} book, earning about ${formatBankMoney(preview.expectedReturnPerTurn, currency)} a turn against ${formatBankMoney(preview.expectedLossPerTurn, currency)} of expected losses, arriving in about ${turnsToHours(preview.turnsToTarget)}.`
          : (json.message ?? "Lending profile saved"),
        "success"
      );
      onChanged();
    } catch {
      showToast("Could not set the lending profile", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1">
      <h3 className="flex items-baseline gap-2 border-b border-card-border pb-1 text-body-lg font-medium text-foreground">
        Lending stance
        <span className="font-normal text-muted">CEO control</span>
      </h3>
      <p className="py-1 text-body-sm text-muted">
        Sets which ratings the bank will lend to from the next turn. Loans already on the book keep
        their rate and rating. Both directions move slowly: open bands build at up to{" "}
        {MAX_NPC_FLOW_PER_TURN_FRACTION * 100}% of target per turn and closed bands run off at the
        same pace, so a large mix shift takes {turnsToHours(48)} or more. The Target column shows
        where each band is heading under the current stance.
      </p>
      <TableScroll>
        <table className="w-full min-w-[640px] border-collapse">
          <thead>
            <tr>
              <Th>Stance</Th>
              <Th>Lends to</Th>
              <Th align="right">Target book</Th>
              <Th align="right">Earns / turn</Th>
              <Th align="right">Loses / turn</Th>
              <Th align="right">Gets there in</Th>
            </tr>
          </thead>
          <tbody>
            {LENDING_PROFILES.map((profile) => {
              const active = profile.id === current;
              const preview = stancePreview?.find((s) => s.profile === profile.id);
              return (
                <tr key={profile.id} className={active ? "bg-card-elevated" : undefined}>
                  <Td wrap>
                    {canMutate ? (
                      <button
                        type="button"
                        disabled={!canMutate || busy}
                        onClick={() => void save(profile.id)}
                        aria-pressed={active}
                        title={profile.blurb}
                        className={`text-left disabled:cursor-not-allowed ${
                          active
                            ? "font-medium text-foreground"
                            : "text-foreground underline decoration-card-border underline-offset-2 hover:decoration-foreground disabled:no-underline disabled:opacity-60"
                        }`}
                      >
                        {profile.label}
                      </button>
                    ) : (
                      <span>{profile.label}</span>
                    )}
                    {active && <span className="ml-1.5 text-body-sm text-muted">current</span>}
                  </Td>
                  <Td className="font-mono text-muted">to {profile.floorBand}</Td>
                  <Td align="right">
                    {preview ? formatBankMoney(preview.fundingTied, currency) : ""}
                  </Td>
                  <Td align="right">
                    {preview ? formatBankMoney(preview.expectedReturnPerTurn, currency) : ""}
                  </Td>
                  <Td align="right" className="text-muted">
                    {preview ? formatBankMoney(preview.expectedLossPerTurn, currency) : ""}
                  </Td>
                  <Td align="right" className="text-muted">
                    {preview ? turnsToHours(preview.turnsToTarget) : ""}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableScroll>
    </div>
  );
}

export function LoanBookTable({
  loans,
  currency,
  householdBook,
  stancePreview = null,
  corporationId,
  canMutate,
  onChanged,
  showToast,
}: {
  loans: ConsolePayload["loans"];
  currency: CurrencyCode;
  householdBook: ConsolePayload["householdBook"];
  stancePreview?: OutlookPayload["stancePreview"] | null;
  corporationId: string;
  canMutate: boolean;
  onChanged: () => void;
  showToast: (message: string, tone?: "success" | "error") => void;
}) {
  const named = loans.filter((l) => l.borrowerType !== "npcBulk");
  const hasPending = named.some((l) => l.status === "pending");
  const delinquentCount = named.filter(
    (l) => l.status === "arrears" || l.status === "defaulted"
  ).length;
  const showActions = canMutate && (hasPending || delinquentCount > 0);
  const [decidingId, setDecidingId] = useState<string | null>(null);

  const actOnLoan = async (loan: ConsolePayload["loans"][number], action: LoanAction) => {
    if (decidingId) return;
    if (action === "write_off") {
      if (
        !confirm(
          `Write off ${formatBankMoney(loan.outstanding, currency)} for ${loan.borrower?.name ?? "this borrower"}? Their default penalty stays active.`
        )
      ) {
        return;
      }
    } else if (action === "forgive") {
      if (
        !confirm(
          `Forgive ${formatBankMoney(loan.outstanding, currency)} for ${loan.borrower?.name ?? "this borrower"}? This marks the loan repaid and may lift their default penalty.`
        )
      ) {
        return;
      }
    }
    setDecidingId(loan.id);
    try {
      const res = await fetch(`/api/corporations/${corporationId}/bank/loans/${loan.id}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not update the loan"), "error");
        return;
      }
      showToast(
        action === "restructure"
          ? `Loan restructured: term extended by ${LOAN_RESTRUCTURE_EXTRA_TURNS} turns and returned to current status.`
          : action === "write_off"
            ? "Loan written off. Borrower default history remains on record."
            : "Loan forgiven and closed as repaid.",
        "success"
      );
      onChanged();
    } catch {
      showToast("Could not update the loan", "error");
    } finally {
      setDecidingId(null);
    }
  };

  const decide = async (loanId: string, decision: "accept" | "reject") => {
    if (decidingId) return;
    setDecidingId(loanId);
    try {
      const res = await fetch(`/api/corporations/${corporationId}/bank/loans/${loanId}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not update the loan"), "error");
        return;
      }
      const subject = loans.find((l) => l.id === loanId);
      const amount = subject ? formatBankMoney(subject.outstanding, currency) : null;
      showToast(
        decision === "accept"
          ? amount
            ? `Loan approved: ${amount} moves into the book and starts earning ${subject?.ratePercent.toFixed(2)}% next turn.`
            : "Loan approved: it funds next turn and starts earning interest."
          : "Loan declined: nothing leaves the vault.",
        "success"
      );
      onChanged();
    } catch {
      showToast("Could not update the loan", "error");
    } finally {
      setDecidingId(null);
    }
  };

  return (
    <BankPanel kind="monitor" title="Loan book">
      <div className="space-y-5 pt-1">
        {householdBook && <HouseholdBookTable book={householdBook} currency={currency} />}
        {householdBook && (
          <LendingProfilePicker
            corporationId={corporationId}
            currency={currency}
            current={householdBook.lendingProfile}
            stancePreview={stancePreview}
            canMutate={canMutate}
            onChanged={onChanged}
            showToast={showToast}
          />
        )}
        <div className="space-y-2">
          <h3 className="border-b border-card-border pb-1 text-body-lg font-medium text-foreground">
            Player loans
          </h3>
          {delinquentCount > 0 && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-error/35 border-l-4 border-l-error bg-error/5 px-3 py-2 text-body-sm text-foreground"
            >
              <span>
                <span className="font-semibold text-error">
                  {delinquentCount === 1
                    ? "1 delinquent loan"
                    : `${delinquentCount} delinquent loans`}
                </span>{" "}
                in arrears or default. Restructure to extend the term by{" "}
                {LOAN_RESTRUCTURE_EXTRA_TURNS} turns, write off to close with penalty intact, or
                forgive to mark repaid.
              </span>
            </div>
          )}
          {named.length === 0 ? (
            <p className="py-1 text-body-sm text-muted">
              No player loans. Named character and corporation loans appear here.
            </p>
          ) : (
            <TableScroll>
              <table className="w-full min-w-[720px] border-collapse">
                <thead>
                  <tr>
                    <Th>Borrower</Th>
                    <Th align="right">Principal</Th>
                    <Th align="right">Outstanding</Th>
                    <Th align="right">Rate</Th>
                    <Th>Term</Th>
                    <Th>Status</Th>
                    {showActions && <Th align="right">Action</Th>}
                  </tr>
                </thead>
                <tbody>
                  {named.map((loan) => {
                    const flag = loan.borrowerCreditFlag;
                    const dossier = loan.borrowerDossier;
                    const isDelinquent = loan.status === "arrears" || loan.status === "defaulted";
                    return (
                      <tr key={loan.id}>
                        <Td wrap>
                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                            {loan.borrower ? (
                              <Link
                                href={partyHref(
                                  loan.borrowerType === "character" ? "character" : "corporation",
                                  loan.borrower
                                )}
                                className="text-foreground hover:underline"
                              >
                                {loan.borrower.name}
                              </Link>
                            ) : (
                              <span className="text-muted">Unknown borrower</span>
                            )}
                            <span className="text-body-sm text-muted">{loan.borrowerType}</span>
                            {dossier && (
                              <span
                                className={`rounded-full border px-1.5 py-px font-mono text-body-sm font-medium ${TIER_BADGE_CLASS[dossier.creditTier]}`}
                              >
                                {BORROWER_CREDIT_TIER_LABELS[dossier.creditTier]}
                              </span>
                            )}
                            {dossier?.creditRating && (
                              <span className="rounded border border-card-border px-1 py-px font-mono text-body-sm text-muted">
                                {dossier.creditRating}
                              </span>
                            )}
                            {flag?.active && (
                              <span
                                className="rounded-full border border-error/40 bg-error/10 px-1.5 py-px font-mono text-body-sm font-medium text-error"
                                title="Cross-bank default penalty blocks new loans until this turn or until defaulted loans are settled"
                              >
                                Penalty{flag.penaltyUntilTurn ? ` T${flag.penaltyUntilTurn}` : ""}
                              </span>
                            )}
                            {!flag?.active && (flag?.defaultCount ?? 0) > 0 && (
                              <span className="rounded-full border border-warning/40 bg-warning/10 px-1.5 py-px font-mono text-body-sm font-medium text-warning">
                                {flag!.defaultCount} prior{" "}
                                {flag!.defaultCount === 1 ? "default" : "defaults"}
                              </span>
                            )}
                          </div>
                          {dossier && (
                            <div
                              aria-label="Borrower credit dossier"
                              className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-body-sm text-muted"
                            >
                              <span>
                                Defaults:{" "}
                                <strong className="text-foreground">{dossier.defaultCount}</strong>
                              </span>
                              {dossier.activePenalty && (
                                <span className="text-error">
                                  Penalty: {dossier.penaltyTurnsRemaining}t left
                                  {dossier.penaltyUntilTurn
                                    ? ` (T${dossier.penaltyUntilTurn})`
                                    : ""}
                                </span>
                              )}
                              <span>
                                Total debt load:{" "}
                                <strong className="text-foreground">
                                  {formatBankMoney(dossier.outstandingDebtLoad, currency)}
                                </strong>{" "}
                                ({dossier.activeLoanCount}{" "}
                                {dossier.activeLoanCount === 1 ? "loan" : "loans"})
                              </span>
                              <span>
                                Risk-adj APR:{" "}
                                <strong className="text-foreground">
                                  {formatRatePercent(dossier.quotedRiskAdjustedApr)}
                                </strong>
                                {dossier.tierSpreadAddOnPp > 0
                                  ? ` (+${dossier.tierSpreadAddOnPp.toFixed(2)}pp tier)`
                                  : ""}
                              </span>
                            </div>
                          )}
                        </Td>
                        <Td align="right">{formatBankMoney(loan.principal, currency)}</Td>
                        <Td align="right">
                          {loan.status === "written_off" && (loan.writtenOffAmount ?? 0) > 0 ? (
                            <span className="text-muted" title="Written-off balance">
                              {formatBankMoney(loan.writtenOffAmount!, currency)} w/o
                            </span>
                          ) : (
                            formatBankMoney(loan.outstanding, currency)
                          )}
                        </Td>
                        <Td align="right">{formatRatePercent(loan.ratePercent)}</Td>
                        <Td
                          className="font-mono text-muted"
                          title={`Term runs ${turnsToHours(loan.termTurns)} from origination`}
                        >
                          <div>
                            T{loan.originatedTurn}, {loan.termTurns}t
                          </div>
                          {loan.restructuredAtTurn != null && (
                            <div className="text-body-sm text-muted">
                              restruct. T{loan.restructuredAtTurn}
                            </div>
                          )}
                        </Td>
                        <Td className={STATUS_TONE[loan.status] ?? "text-muted"}>
                          <div className="font-medium">
                            {STATUS_LABEL[loan.status] ?? loan.status}
                          </div>
                          {loan.status === "arrears" && loan.arrearsTurns > 0 && (
                            <div className="font-mono text-body-sm text-warning">
                              {loan.arrearsTurns}/{ARREARS_DEFAULT_TURNS} missed
                            </div>
                          )}
                          {loan.status === "defaulted" && loan.defaultedAtTurn != null && (
                            <div className="font-mono text-body-sm text-error">
                              since T{loan.defaultedAtTurn}
                            </div>
                          )}
                          {loan.status === "written_off" && loan.writtenOffAtTurn != null && (
                            <div className="font-mono text-body-sm text-muted">
                              at T{loan.writtenOffAtTurn}
                            </div>
                          )}
                        </Td>
                        {showActions && (
                          <Td align="right" numeric={false}>
                            {loan.status === "pending" ? (
                              <span className="inline-flex gap-1.5">
                                <SmallButton
                                  tone="primary"
                                  disabled={decidingId !== null}
                                  onClick={() => void decide(loan.id, "accept")}
                                >
                                  Approve
                                </SmallButton>
                                <SmallButton
                                  tone="danger"
                                  disabled={decidingId !== null}
                                  onClick={() => void decide(loan.id, "reject")}
                                >
                                  Decline
                                </SmallButton>
                              </span>
                            ) : isDelinquent ? (
                              <span className="inline-flex flex-wrap justify-end gap-1.5">
                                {loan.outstanding > 0 && (
                                  <SmallButton
                                    tone="primary"
                                    disabled={decidingId !== null}
                                    onClick={() => void actOnLoan(loan, "restructure")}
                                    title={`Extend contract term by ${LOAN_RESTRUCTURE_EXTRA_TURNS} turns and reset status to current`}
                                  >
                                    Restructure
                                  </SmallButton>
                                )}
                                <SmallButton
                                  tone="danger"
                                  disabled={decidingId !== null}
                                  onClick={() => void actOnLoan(loan, "write_off")}
                                  title="Close balance as written off; borrower penalty remains"
                                >
                                  Write off
                                </SmallButton>
                                <SmallButton
                                  disabled={decidingId !== null}
                                  onClick={() => void actOnLoan(loan, "forgive")}
                                  title="Mark loan repaid and lift default penalty if no other defaults remain"
                                >
                                  Forgive
                                </SmallButton>
                              </span>
                            ) : null}
                          </Td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
          )}
        </div>
      </div>
    </BankPanel>
  );
}
