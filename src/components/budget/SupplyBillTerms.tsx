"use client";

import { useTranslations } from "next-intl";
import type { Bill } from "@/lib/db/types";
import { US_APPROPRIATIONS } from "@/lib/countries/us/appropriations";
import { summarizeNationalBonusImpacts } from "@/lib/appropriations/rules/bonuses";
import {
  numberToTitleWord,
  type NationalBudgetProfile,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import { NationalMetricImpactPanel } from "./BonusImpactPills";
import { SupplyStatementTable } from "./SupplyStatementTable";

export function SupplyBillTerms({
  plan,
  outcome,
  statement,
  budgetProfile,
}: {
  plan: NonNullable<Bill["supplyPlan"]>;
  outcome?: Bill["supplyOutcome"];
  statement?: Bill["supplyStatement"];
  budgetProfile?: NationalBudgetProfile;
}) {
  const t = useTranslations("appropriations.billTerms");
  const coverage = US_APPROPRIATIONS.find((item) => item.id === plan.packageId);
  const isOmnibus = plan.kind === "omnibus";
  const durationYears = plan.durationYears ?? budgetProfile?.durationYears ?? 4;
  const durationWord = numberToTitleWord(durationYears);
  const durationWordLower = durationWord.toLowerCase();
  const scopeAdjective = budgetProfile?.cosmetic.scopeAdjective ?? "federal";
  const shortMeasureNoun = budgetProfile?.cosmetic.shortMeasureNoun ?? "omnibus";
  const measureBadge = budgetProfile
    ? budgetProfile.cosmetic.measureLabel
    : `${durationYears}-year federal omnibus`;
  const originChamber = budgetProfile?.originChamberShortName ?? "House";
  const bicameral = budgetProfile ? budgetProfile.bicameralVoting : true;
  const amendAuthority =
    budgetProfile?.amendmentAuthorityLabel ?? "House and Senate Majority Leaders";
  const filibusterExempt = budgetProfile ? budgetProfile.filibusterExempt : true;
  const impacts = statement ? summarizeNationalBonusImpacts(statement.lines) : [];

  const escalationText = (() => {
    const escalation = plan.escalation;
    if (!escalation || escalation.mode === "none") {
      return t("escalationFlat", { durationWord: durationWordLower });
    }
    if (escalation.mode === "economic") {
      return t("escalationEconomic");
    }
    return t("escalationPreset", {
      percent: escalation.annualPercent,
      years: durationYears,
    });
  })();

  return (
    <div className="min-w-0 space-y-4">
      <section className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full bg-primary" />
            <h2 className="text-body-lg font-semibold text-foreground">{t("heading")}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isOmnibus && (
              <span className="rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-body-sm font-semibold text-primary-ink">
                {measureBadge}
              </span>
            )}
            {outcome === "enacted" && (
              <span className="rounded-full border border-success/35 bg-success/10 px-2.5 py-0.5 text-body-sm font-semibold text-success">
                {t("enacted")}
              </span>
            )}
            {outcome === "ineligible" && (
              <span className="rounded-full border border-warning/35 bg-warning/10 px-2.5 py-0.5 text-body-sm font-semibold text-warning">
                {t("ineligible")}
              </span>
            )}
          </div>
        </div>

        <div className="space-y-3 px-5 py-4 text-body-sm text-foreground">
          {isOmnibus && (
            <p className="rounded-lg border border-card-border bg-card-elevated/40 px-3.5 py-2.5 text-body-sm">
              <strong className="font-semibold">
                {t("omnibusLead", {
                  durationWord,
                  scope: scopeAdjective,
                  noun: shortMeasureNoun,
                })}
              </strong>{" "}
              {bicameral
                ? t("omnibusBicameralBody", {
                    originChamber,
                    amendAuthority,
                    filibusterNote: filibusterExempt ? t("filibusterExempt") : "",
                    escalation: escalationText,
                  })
                : t("omnibusUnicameralBody", {
                    originChamber,
                    amendAuthority,
                    escalation: escalationText,
                  })}
            </p>
          )}
          {coverage && (
            <p>
              <strong>{coverage.title}.</strong> {t("usPackageNote")}
            </p>
          )}
          {!statement && <p>{t("periodBeginning", { turn: plan.periodStart })}</p>}
          {plan.kind === "continuation" ? (
            <p>{t("continuationText")}</p>
          ) : plan.lines.length ? (
            statement ? (
              <p>
                {t("adjustsWithStatement", {
                  count: plan.lines.length,
                  jurisdictionNote: coverage ? t("withinJurisdiction") : "",
                })}
              </p>
            ) : (
              <ul className="list-disc pl-5">
                {plan.lines.map((line) => (
                  <li key={line.programId}>
                    {t("lineItemPercent", {
                      title: line.title ?? line.programId,
                      percent: line.percent,
                    })}
                  </li>
                ))}
              </ul>
            )
          ) : (
            <p>
              {t("renewsExisting", {
                jurisdictionNote: coverage ? t("withinJurisdiction") : "",
                periodLabel: isOmnibus
                  ? t("multiYearPeriod", { durationWord: durationWordLower })
                  : t("fiscalPeriod"),
              })}
            </p>
          )}
          {isOmnibus &&
            (Boolean(plan.taxChanges?.length) ||
              Boolean(plan.cancelledPrograms?.length) ||
              Boolean(plan.startedPrograms?.length) ||
              Boolean(plan.subsidyChanges?.length)) && (
              <div className="flex flex-wrap gap-2 pt-1 text-body-sm">
                {Boolean(plan.taxChanges?.length) && (
                  <span className="rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 font-medium text-primary-ink">
                    {t("taxRatesUpdated", {
                      count: plan.taxChanges!.length,
                      scope: scopeAdjective,
                    })}
                  </span>
                )}
                {Boolean(plan.cancelledPrograms?.length) && (
                  <span className="rounded-full border border-error/40 bg-error/10 px-2.5 py-0.5 font-medium text-error">
                    {t("programsCancelled", { count: plan.cancelledPrograms!.length })}
                  </span>
                )}
                {Boolean(plan.startedPrograms?.length) && (
                  <span className="rounded-full border border-success/40 bg-success/10 px-2.5 py-0.5 font-medium text-success">
                    {t("programsStarted", { count: plan.startedPrograms!.length })}
                  </span>
                )}
                {Boolean(plan.subsidyChanges?.length) && (
                  <span className="rounded-full border border-gold/40 bg-gold/10 px-2.5 py-0.5 font-medium text-gold">
                    {t("subsidiesAdjusted", { count: plan.subsidyChanges!.length })}
                  </span>
                )}
              </div>
            )}
          {outcome === "ineligible" && (
            <p className="font-medium text-warning">{t("ineligibleNotice")}</p>
          )}
          {outcome === "enacted" && <p className="text-success">{t("enactedNotice")}</p>}
          {statement && (
            <p className="text-body-sm text-muted">
              {isOmnibus ? t("statementCurrentTerms") : t("statementIntroTerms")}
            </p>
          )}
        </div>
      </section>

      {impacts.length > 0 && (
        <NationalMetricImpactPanel impacts={impacts} title={t("metricEffectsTitle")} />
      )}

      {statement && (
        <SupplyStatementTable
          statement={statement}
          plan={plan}
          shortMeasureNoun={shortMeasureNoun}
          defaultCollapsedDomains={isOmnibus}
        />
      )}
    </div>
  );
}
