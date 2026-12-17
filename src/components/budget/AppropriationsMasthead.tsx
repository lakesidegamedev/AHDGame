"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { NationalSeal } from "@/components/national/NationalSeal";
import { StackBar, type StackSegment } from "@/components/budget/treasury/primitives";
import { SPEND_COLORS } from "@/components/budget/treasury/fiscalColors";
import { useGameClock } from "@/contexts/useGameClock";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { SupplyDocketView } from "@/lib/appropriations/docketView";
import { OMNIBUS_YEARS, numberToTitleWord } from "@/lib/appropriations/rules/omnibus";
import type { OmnibusFiscalSummary } from "@/lib/appropriations/rules/fiscalPackage";
import type { SupplyStatement } from "@/lib/appropriations/rules/statement";
import { formatPercent } from "@/lib/ui/numbers";
import {
  formatBudgetAmount,
  formatExactCurrency,
  formatSignedBudgetAmount,
  usesCompactBudgetScale,
} from "./supplyMoneyFormat";

const SEGMENT_LABEL_KEYS: Record<string, string> = {
  "Health & Social Protection": "healthcare",
  "Defense & Foreign Affairs": "defense",
  "Economy & Labor": "economy",
  "Education, Science & Skills": "education",
  "Infrastructure, Housing & Connectivity": "infrastructure",
  "Environment, Energy & Resources": "environment",
  "Public Order & Justice": "justice",
  "Governance, Rights & Information": "governance",
  "Society & Demography": "society",
  "Debt service": "debtInterest",
  Grants: "grants",
  "Intergovernmental grants": "grants",
  "Social Security": "socialSecurity",
};

function ExpirationClockChip({
  expiration,
}: {
  expiration: NonNullable<SupplyDocketView["supplyExpiration"]>;
}) {
  const t = useTranslations("appropriations.masthead");
  const clock = useGameClock();
  const liveTurn = Math.max(clock.currentTurn || 0, expiration.currentTurn);
  const expired =
    expiration.expired ||
    (!expiration.carryForwardOnLapse &&
      expiration.fundedThrough !== null &&
      liveTurn > expiration.fundedThrough);
  const turnsRemaining = expired
    ? 0
    : expiration.fundedThrough !== null
      ? Math.max(0, expiration.fundedThrough - liveTurn + 1)
      : expiration.turnsRemaining;
  const urgent = !expired && turnsRemaining !== null && turnsRemaining <= 24;
  const formattedClock =
    !expired && expiration.expiresOnTurn !== null && clock.currentTurn > 0
      ? clock.formatRemainingTurns(expiration.expiresOnTurn).text
      : null;

  return (
    <div
      className={`rounded-lg border px-2.5 py-1 font-mono text-body-sm font-semibold tabular-nums ${
        expired
          ? "border-error/45 bg-error/15 text-error"
          : urgent
            ? "border-warning/45 bg-warning/15 text-warning"
            : "border-primary/30 bg-primary/10 text-primary-ink"
      }`}
    >
      {expired
        ? t("expiredShutdown")
        : turnsRemaining !== null && expiration.expiresOnTurn !== null
          ? t(expiration.carryForwardOnLapse ? "renewalTurn" : "expiresTurn", {
              turn: expiration.expiresOnTurn,
              remaining: formattedClock ?? t("turnsLeftShort", { turns: turnsRemaining }),
            })
          : t("active")}
    </div>
  );
}

export function AppropriationsMasthead({
  countryId,
  stateId,
  scopeName,
  legislatureHref,
  isUsOmnibus,
  view,
  statement,
  fiscalSummary,
  adjustedCount,
  adjustableTotal,
  canFile,
  isAdminOverride,
  showSpendingMixBar = true,
}: {
  countryId: string;
  stateId?: string;
  scopeName: string;
  legislatureHref: string;
  isUsOmnibus: boolean;
  view: SupplyDocketView;
  statement: SupplyStatement;
  fiscalSummary?: OmnibusFiscalSummary | null;
  adjustedCount: number;
  adjustableTotal: number;
  canFile: boolean;
  isAdminOverride: boolean;
  showSpendingMixBar?: boolean;
}) {
  const t = useTranslations("appropriations.masthead");
  const tStatus = useTranslations("appropriations.status");
  const { docket, supplyExpiration, omnibusAuthority, budgetProfile } = view;
  const cosmetic = isUsOmnibus ? budgetProfile?.cosmetic : undefined;
  const durationYears =
    budgetProfile?.durationYears ??
    docket.omnibus?.durationYears ??
    fiscalSummary?.durationYears ??
    statement.multiYearSchedule?.durationYears ??
    OMNIBUS_YEARS;
  const durationWord = numberToTitleWord(durationYears);
  const execName = omnibusAuthority?.executiveName ?? omnibusAuthority?.presidentName;
  const execShortTitle = budgetProfile?.executiveShortTitle ?? "Pres.";
  const originChamberShort = budgetProfile?.originChamberShortName ?? "House";
  const filibusterExempt = budgetProfile ? budgetProfile.filibusterExempt : true;
  const compactScale = usesCompactBudgetScale(
    Math.max(
      statement.baselineTotal ?? 0,
      fiscalSummary?.revenue.proposedTotal ?? 0,
      fiscalSummary?.proposedYearOneSpending ?? 0
    )
  );
  const fmt = (val: number | null | undefined) =>
    formatBudgetAmount(val, statement.currencyCode, compactScale);
  const fmtSigned = (val: number | null | undefined) =>
    formatSignedBudgetAmount(val, statement.currencyCode, compactScale);
  const exact = (val: number | null | undefined) =>
    formatExactCurrency(val, statement.currencyCode);

  const annualDelta =
    statement.currentTotal !== null && statement.proposedTotal !== null
      ? statement.proposedTotal - statement.currentTotal
      : null;

  const discretionaryBaseline = statement.lines.reduce(
    (sum, line) => sum + (!line.fixed && line.baselineAnnual ? line.baselineAnnual : 0),
    0
  );
  const fixedBaseline = statement.lines.reduce(
    (sum, line) => sum + (line.fixed && line.baselineAnnual ? line.baselineAnnual : 0),
    0
  );

  // Roll outlay mix up by Policy Domain / Category so StackBar stays clean (6-10 slices).
  const bySlice = new Map<string, number>();
  for (const line of statement.lines) {
    if (line.proposedAnnual === null || line.proposedAnnual <= 0) continue;
    const key = line.domain ?? line.category;
    bySlice.set(key, (bySlice.get(key) ?? 0) + line.proposedAnnual);
  }
  if (fiscalSummary && fiscalSummary.startedYearOneCost > 0) {
    bySlice.set(t("newProgramsSlice"), fiscalSummary.startedYearOneCost);
  }
  if (fiscalSummary && fiscalSummary.subsidies.annualCostDelta > 0) {
    const subKey = t("subsidiesSlice");
    bySlice.set(subKey, (bySlice.get(subKey) ?? 0) + fiscalSummary.subsidies.annualCostDelta);
  }
  const sortedSlices = Array.from(bySlice.entries()).sort(([, a], [, b]) => b - a);
  const stackTotal = sortedSlices.reduce((sum, [, v]) => sum + v, 0);
  const segments: StackSegment[] = sortedSlices.map(([label, value], idx) => {
    const segKey = SEGMENT_LABEL_KEYS[label];
    return {
      key: label,
      label: segKey ? t(`segments.${segKey}`) : label,
      value,
      color: SPEND_COLORS[idx % SPEND_COLORS.length],
    };
  });

  const fourYearTotal = statement.multiYearSchedule?.fourYearTotal ?? null;
  const esc = statement.multiYearSchedule?.escalation;
  const escalationNote =
    !esc || esc.mode === "none"
      ? t("escalationFlat", { years: durationYears })
      : esc.mode === "economic"
        ? t("escalationEconomic", {
            rate: formatPercent(statement.multiYearSchedule?.economicRateUsed ?? 0, 1),
          })
        : t("escalationPreset", { percent: esc.annualPercent });

  const statusTone =
    docket.status === "shutdown" || docket.status === "partial"
      ? "border-error/40 bg-error/15 text-error"
      : docket.status === "transition" || docket.status === "continuation"
        ? "border-warning/40 bg-warning/15 text-warning"
        : "border-success/35 bg-success/10 text-success";

  const upperCountry = countryId.toUpperCase() as CountryId;

  const headerTitle = isUsOmnibus
    ? (cosmetic?.workbenchTitle ?? t("defaultOmnibusTitle", { scopeName }))
    : t("defaultDocketTitle", { scopeName });

  return (
    <header className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
      {cosmetic && (
        <div
          aria-hidden
          className="h-[3px] w-full"
          style={{
            background: `linear-gradient(90deg, ${cosmetic.palette[0]}, ${cosmetic.palette[1]}, ${cosmetic.palette[2]})`,
          }}
        />
      )}
      <div className="border-b border-card-border bg-gov/5 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3.5">
            {!stateId && (
              <div className="hidden shrink-0 sm:block">
                <NationalSeal country={upperCountry} size={44} />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted">
                <Link
                  href={legislatureHref}
                  className="font-medium text-primary-ink hover:underline"
                >
                  {t("backToLegislature")}
                </Link>
                {cosmetic && (
                  <>
                    <span aria-hidden>·</span>
                    <span
                      className="rounded border px-1.5 py-0.5 font-mono text-body-sm font-semibold uppercase tracking-wider"
                      style={{
                        backgroundColor: cosmetic.palette[0],
                        borderColor: `${cosmetic.accent}80`,
                        color: cosmetic.accentSoft,
                      }}
                    >
                      {cosmetic.ministryLabel}
                    </span>
                  </>
                )}
                <span aria-hidden>·</span>
                <span>{t("turn", { turn: view.turn })}</span>
                {statement.fiscalYear !== null && (
                  <>
                    <span aria-hidden>·</span>
                    <span>
                      {isUsOmnibus
                        ? t("fiscalYearRange", {
                            start: statement.fiscalYear,
                            end: statement.fiscalYear + durationYears - 1,
                          })
                        : t("fiscalYearSingle", { year: statement.fiscalYear })}
                    </span>
                  </>
                )}
                {isUsOmnibus && execName && (
                  <>
                    <span aria-hidden>·</span>
                    <span>
                      {t("drafter", {
                        name: omnibusAuthority?.activeDelegation
                          ? omnibusAuthority.activeDelegation.delegateName
                          : `${execShortTitle} ${execName}`,
                      })}
                    </span>
                  </>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <h1 className="truncate text-heading font-bold tracking-tight text-foreground">
                  {headerTitle}
                </h1>
                <span
                  className={`rounded-full border px-2 py-0.5 text-body-sm font-semibold ${statusTone}`}
                >
                  {tStatus(docket.status)}
                </span>
                {isAdminOverride && (
                  <span className="rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-body-sm font-semibold text-warning">
                    {t("adminOverride")}
                  </span>
                )}
                {!canFile && (
                  <span className="rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-body-sm font-semibold text-primary-ink">
                    {t("sandbox")}
                  </span>
                )}
              </div>
              {cosmetic?.workbenchSubtitle && (
                <p className="mt-0.5 truncate text-body-sm text-muted">
                  {cosmetic.workbenchSubtitle}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            {supplyExpiration && <ExpirationClockChip expiration={supplyExpiration} />}
          </div>
        </div>
      </div>

      {/* Reconciled 4-tile Fiscal KPI strip (Revenue / Spending / Surplus-Deficit / 4-Year Net) */}
      {fiscalSummary ? (
        <div className="grid grid-cols-2 gap-px bg-card-border lg:grid-cols-4">
          <div className="bg-card px-4 py-3" title={exact(fiscalSummary.revenue.proposedTotal)}>
            <div className="text-body-sm font-medium text-muted">{t("proposedRevenue")}</div>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
              <span className="font-mono text-heading font-bold tabular-nums text-foreground">
                {fmt(fiscalSummary.revenue.proposedTotal)}
              </span>
              {Math.abs(fiscalSummary.revenue.delta) >= 1 && (
                <span
                  className={`font-mono text-body-sm font-semibold tabular-nums ${
                    fiscalSummary.revenue.delta > 0 ? "text-success" : "text-warning"
                  }`}
                >
                  {fmtSigned(fiscalSummary.revenue.delta)}
                </span>
              )}
            </div>
            <div className="mt-0.5 font-mono text-body-sm text-muted tabular-nums">
              {t("baselinePerYear", { amount: fmt(fiscalSummary.revenue.baselineTotal) })}
            </div>
          </div>

          <div className="bg-card px-4 py-3" title={exact(fiscalSummary.proposedYearOneSpending)}>
            <div className="text-body-sm font-medium text-muted">{t("proposedSpendingY1")}</div>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
              <span
                className={`font-mono text-heading font-bold tabular-nums ${
                  Math.abs(fiscalSummary.spendingDelta) < 1
                    ? "text-foreground"
                    : fiscalSummary.spendingDelta > 0
                      ? "text-warning"
                      : "text-success"
                }`}
              >
                {fmt(fiscalSummary.proposedYearOneSpending)}
              </span>
              {Math.abs(fiscalSummary.spendingDelta) >= 1 && (
                <span
                  className={`font-mono text-body-sm font-semibold tabular-nums ${
                    fiscalSummary.spendingDelta > 0 ? "text-warning" : "text-success"
                  }`}
                >
                  {fmtSigned(fiscalSummary.spendingDelta)}
                </span>
              )}
            </div>
            <div className="mt-0.5 font-mono text-body-sm text-muted tabular-nums">
              {t("adjAndFixedShort", {
                adj: fmt(discretionaryBaseline),
                fixed: fmt(fixedBaseline),
              })}
            </div>
          </div>

          <div className="bg-card px-4 py-3" title={exact(fiscalSummary.proposedYearOneBalance)}>
            <div className="flex items-center gap-1.5 text-body-sm font-medium text-muted">
              <span>{t("annualBalance")}</span>
              <span
                className={`rounded px-1.5 py-0.2 text-body-sm font-semibold ${
                  fiscalSummary.proposedYearOneBalance >= 0
                    ? "bg-success/15 text-success"
                    : "bg-error/15 text-error"
                }`}
              >
                {fiscalSummary.proposedYearOneBalance >= 0 ? t("surplus") : t("deficit")}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
              <span
                className={`font-mono text-heading font-bold tabular-nums ${
                  fiscalSummary.proposedYearOneBalance >= 0 ? "text-success" : "text-error"
                }`}
              >
                {fmtSigned(fiscalSummary.proposedYearOneBalance)}
              </span>
              {Math.abs(fiscalSummary.balanceDelta) >= 1 && (
                <span
                  className={`font-mono text-body-sm font-semibold tabular-nums ${
                    fiscalSummary.balanceDelta > 0 ? "text-success" : "text-error"
                  }`}
                >
                  ({fmtSigned(fiscalSummary.balanceDelta)})
                </span>
              )}
            </div>
            <div className="mt-0.5 font-mono text-body-sm text-muted tabular-nums">
              {t("baselinePerYear", { amount: fmtSigned(fiscalSummary.baselineYearOneBalance) })}
            </div>
          </div>

          <div className="bg-card px-4 py-3" title={exact(fiscalSummary.fourYearBalance)}>
            <div className="flex items-center gap-1.5 text-body-sm font-medium text-muted">
              <span>{t("multiYearNetBalance", { durationWord })}</span>
              <span className="font-mono text-body-sm text-muted">{escalationNote}</span>
            </div>
            <div
              className={`mt-0.5 font-mono text-heading font-bold tabular-nums ${
                fiscalSummary.fourYearBalance >= 0 ? "text-success" : "text-error"
              }`}
            >
              {fmtSigned(fiscalSummary.fourYearBalance)}
            </div>
            <div className="mt-0.5 font-mono text-body-sm text-muted tabular-nums">
              {t("revAndSpend", {
                rev: fmt(fiscalSummary.fourYearRevenue),
                spend: fmt(fiscalSummary.fourYearSpending),
              })}
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-px bg-card-border lg:grid-cols-4">
          <div className="bg-card px-4 py-3" title={exact(statement.baselineTotal)}>
            <div className="text-body-sm font-medium text-muted">{t("baselineAnnual")}</div>
            <div className="mt-0.5 font-mono text-heading font-bold tabular-nums text-foreground">
              {fmt(statement.baselineTotal)}
            </div>
            <div className="mt-0.5 font-mono text-body-sm text-muted tabular-nums">
              {t("adjustableAndFixed", {
                adj: fmt(discretionaryBaseline),
                fixed: fmt(fixedBaseline),
              })}
            </div>
          </div>

          <div className="bg-card px-4 py-3" title={exact(statement.proposedTotal)}>
            <div className="text-body-sm font-medium text-muted">
              {isUsOmnibus ? t("proposedYear1") : t("proposedAnnual")}
            </div>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
              <span
                className={`font-mono text-heading font-bold tabular-nums ${
                  annualDelta === null || Math.abs(annualDelta) < 1
                    ? "text-foreground"
                    : annualDelta > 0
                      ? "text-warning"
                      : "text-success"
                }`}
              >
                {fmt(statement.proposedTotal)}
              </span>
              {annualDelta !== null && Math.abs(annualDelta) >= 1 && (
                <span
                  className={`font-mono text-body-sm font-semibold tabular-nums ${
                    annualDelta > 0 ? "text-warning" : "text-success"
                  }`}
                >
                  {fmtSigned(annualDelta)}
                </span>
              )}
            </div>
            <div className="mt-0.5 text-body-sm text-muted">
              {statement.fiscalYear !== null
                ? isUsOmnibus
                  ? t("fiscalYearRange", {
                      start: statement.fiscalYear,
                      end: statement.fiscalYear + durationYears - 1,
                    })
                  : t("fiscalYearSingle", { year: statement.fiscalYear })
                : t("turn", { turn: statement.asOfTurn })}
            </div>
          </div>

          <div className="bg-card px-4 py-3" title={exact(fourYearTotal)}>
            <div className="text-body-sm font-medium text-muted">
              {isUsOmnibus ? t("multiYearTotal", { durationWord }) : t("inForce")}
            </div>
            <div className="mt-0.5 font-mono text-heading font-bold tabular-nums text-gold">
              {isUsOmnibus ? fmt(fourYearTotal) : fmt(statement.currentTotal)}
            </div>
            <div className="mt-0.5 text-body-sm text-muted">
              {isUsOmnibus ? escalationNote : t("activeOnTurn", { turn: statement.asOfTurn })}
            </div>
          </div>

          <div className="bg-card px-4 py-3">
            <div className="text-body-sm font-medium text-muted">{t("adjustedPrograms")}</div>
            <div className="mt-0.5 font-mono text-heading font-bold tabular-nums text-foreground">
              {adjustedCount} / {adjustableTotal}
            </div>
            <div className="mt-0.5 text-body-sm text-muted">
              {isUsOmnibus
                ? `${t("startsInChamber", { chamber: originChamberShort })}${filibusterExempt ? t("filibusterExemptSuffix") : ""}`
                : t("discretionaryLines")}
            </div>
          </div>
        </div>
      )}

      {showSpendingMixBar && segments.length > 0 && (
        <div className="border-t border-card-border bg-card px-5 py-2.5">
          <StackBar
            segments={segments}
            total={stackTotal}
            height={22}
            formatValue={(n) => formatBudgetAmount(n, statement.currencyCode, compactScale)}
          />
        </div>
      )}
    </header>
  );
}
