"use client";

import { useTranslations } from "next-intl";

import { boardHelp } from "@/lib/corporations/board/helpText";
import { formatScore } from "@/lib/ui/numbers";
import { DenseSection, KVList, KVRow } from "../dense/DenseKit";
import {
  auditRiskTextTone,
  committeeKind,
  extractMaterialAuditFindings,
  normalizeAuditRiskLevel,
  observerOwnershipPct,
  resolveRecommendedCeoSalary,
  type BoardData,
  type BoardMoney,
} from "./types";

interface BoardMetricsSectionProps {
  boardData: BoardData;
  currentDividendRate: number;
  poisonPillActive: boolean;
  goldenParachute: boolean;
  money: BoardMoney;
}

export default function BoardMetricsSection({
  boardData,
  currentDividendRate,
  poisonPillActive,
  goldenParachute,
  money,
}: BoardMetricsSectionProps) {
  const t = useTranslations("corporations.board");

  const normalizedRisk = normalizeAuditRiskLevel(boardData.auditRiskLevel);
  const riskLabel =
    normalizedRisk === "low"
      ? t("riskLow")
      : normalizedRisk === "medium"
        ? t("riskMedium")
        : normalizedRisk === "high"
          ? t("riskHigh")
          : t("riskCritical");

  function committeeLabel(kind: string): string {
    switch (kind) {
      case "audit":
        return t("committeeAudit");
      case "compensation":
        return t("committeeCompensation");
      case "nomination":
        return t("committeeNomination");
      case "executive":
        return t("committeeExecutive");
      default:
        return kind;
    }
  }

  const materialFindings = extractMaterialAuditFindings(boardData.auditFindings);
  const recommendedCeoSalary = resolveRecommendedCeoSalary(boardData.ceoCompensationRecommendation);

  return (
    <div className="space-y-6">
      <div className="grid gap-8 lg:grid-cols-2">
        <div className="space-y-6">
          <DenseSection title={t("scorecardTitle")} meta={t("scorecardMeta")}>
            <KVList className="pt-1">
              <KVRow
                label={t("metricAttendance")}
                value={`${boardData.effectiveness.attendance}%`}
              />
              <KVRow
                label={t("metricDecisionSpeed")}
                value={`${boardData.effectiveness.decisionSpeed}%`}
              />
              <KVRow
                label={t("metricIndependence")}
                value={`${boardData.boardIndependenceScore} / 100`}
              />
              <KVRow
                label={t("metricDiversity")}
                value={`${boardData.boardDiversityScore} / 100`}
              />
              <KVRow label={t("metricCompliance")} value={`${boardData.complianceScore} / 100`} />
              <KVRow
                label={t("metricEngagement")}
                value={`${boardData.shareholderEngagement} / 100`}
              />
            </KVList>
          </DenseSection>

          <DenseSection
            title={t("auditTitle")}
            help={boardHelp("audit")}
            actions={
              <span
                className={`font-mono text-body-sm font-medium tabular-nums ${auditRiskTextTone(
                  boardData.auditRiskLevel
                )}`}
              >
                {t("auditMeta", {
                  score: boardData.auditScore,
                  risk: riskLabel,
                })}
              </span>
            }
          >
            <div className="pt-2">
              {materialFindings.length === 0 ? (
                <p className="text-body-sm text-success">{t("auditClean")}</p>
              ) : (
                <ul className="space-y-1.5 text-body-sm text-muted">
                  {materialFindings.map((finding, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span aria-hidden className="text-warning">
                        •
                      </span>
                      <span className="text-foreground">{finding}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </DenseSection>
        </div>

        <DenseSection title={t("policiesTitle")} help={boardHelp("investmentAuthority")}>
          <KVList className="pt-1">
            <KVRow
              label={t("policyDividendRate")}
              value={`${currentDividendRate}%`}
              hint={
                boardData.dividendRecommendation !== currentDividendRate
                  ? t("policyDividendRecHint", { rate: boardData.dividendRecommendation })
                  : undefined
              }
            />
            <KVRow
              label={t("policyInvestmentLimit")}
              value={money.fmt(boardData.investmentThreshold)}
            />
            <KVRow
              label={t("policyCeoSalary")}
              value={t("perDayValue", { amount: money.fmt(boardData.ceoCompensation) })}
              hint={
                recommendedCeoSalary != null && recommendedCeoSalary !== boardData.ceoCompensation
                  ? t("policyRecommendedDayHint", {
                      amount: money.fmt(recommendedCeoSalary),
                    })
                  : undefined
              }
            />
            <KVRow
              label={t("policyDoInsurance")}
              value={
                boardData.doInsuranceCoverage > 0
                  ? money.fmt(boardData.doInsuranceCoverage)
                  : t("policyNone")
              }
              hint={
                boardData.doInsuranceCoverage > 0
                  ? t("policyAnnualCostHint", { amount: money.fmt(boardData.doInsuranceCost) })
                  : undefined
              }
            />
            <KVRow
              label={t("policyPoisonPill")}
              mono={false}
              value={
                <span className={poisonPillActive ? "text-warning" : "text-muted"}>
                  {poisonPillActive ? t("stateActive") : t("stateInactive")}
                </span>
              }
            />
            <KVRow
              label={t("policyGoldenParachute")}
              mono={false}
              value={
                <span className={goldenParachute ? "text-warning" : "text-muted"}>
                  {goldenParachute ? t("stateEnabled") : t("stateDisabled")}
                </span>
              }
            />
          </KVList>
        </DenseSection>
      </div>

      {(boardData.committees.length > 0 || boardData.observers.length > 0) && (
        <div className="grid gap-8 lg:grid-cols-2">
          {boardData.committees.length > 0 && (
            <DenseSection
              title={t("committeesTitle")}
              help={boardHelp("committees")}
              meta={String(boardData.committees.length)}
            >
              <KVList className="pt-1">
                {boardData.committees.map((c, idx) => {
                  const kind = committeeKind(c);
                  return (
                    <KVRow
                      key={kind || `committee-${idx}`}
                      label={committeeLabel(kind)}
                      mono={false}
                      value={t("committeeChair", { seat: c.chairSeat + 1 })}
                      hint={t("committeeMembers", { count: c.memberSeats.length })}
                    />
                  );
                })}
              </KVList>
            </DenseSection>
          )}

          {boardData.observers.length > 0 && (
            <DenseSection
              title={t("observersTitle")}
              help={boardHelp("observers")}
              meta={String(boardData.observers.length)}
            >
              <KVList className="pt-1">
                {boardData.observers.map((obs) => (
                  <KVRow
                    key={obs.characterId}
                    label={obs.name}
                    value={t("observerSharePct", {
                      pct: formatScore(observerOwnershipPct(obs), 1),
                    })}
                  />
                ))}
              </KVList>
            </DenseSection>
          )}
        </div>
      )}

      <details className="rounded-lg border border-card-border bg-card-elevated/20 px-3.5 py-2.5">
        <summary className="cursor-pointer select-none text-body-sm font-medium text-muted hover:text-foreground">
          {t("powersSummary")}
        </summary>
        <dl className="mt-3 grid gap-3 border-t border-card-border/60 pt-3 sm:grid-cols-2 lg:grid-cols-3">
          {(
            [
              ["powerDividendLabel", "powerDividendDesc"],
              ["powerDealLabel", "powerDealDesc"],
              ["powerCeoLabel", "powerCeoDesc"],
              ["powerSuperShareLabel", "powerSuperShareDesc"],
              ["powerInvestmentLabel", "powerInvestmentDesc"],
              ["powerCommitteeLabel", "powerCommitteeDesc"],
            ] as const
          ).map(([labelKey, descKey]) => (
            <div key={labelKey} className="space-y-0.5">
              <dt className="text-body-sm font-semibold text-foreground">{t(labelKey)}</dt>
              <dd className="text-body-sm text-muted">{t(descKey)}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
