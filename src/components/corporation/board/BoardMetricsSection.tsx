"use client";

import { useTranslations } from "next-intl";

import { boardHelp } from "@/lib/corporations/board/helpText";
import { formatScore } from "@/lib/ui/numbers";
import { DenseSection, KVList, KVRow } from "../dense/DenseKit";
import { Meter, TEXT_TONE, gradeTone } from "../dense/InlineViz";
import { resolveRecommendedCeoSalary, type BoardData, type BoardMoney } from "./types";

interface BoardMetricsSectionProps {
  boardData: BoardData;
  poisonPillActive: boolean;
  goldenParachute: boolean;
  money: BoardMoney;
}

function riskToneClass(riskLevel: string): string {
  switch (riskLevel) {
    case "low":
      return "border-success/40 bg-success/10 text-success";
    case "moderate":
      return "border-warning/40 bg-warning/10 text-warning";
    default:
      return "border-error/40 bg-error/10 text-error";
  }
}

function multiplierToneClass(multiplier: number): string {
  if (multiplier > 1.0005) return "text-success";
  if (multiplier < 0.9995) return "text-error";
  return "text-foreground";
}

export default function BoardMetricsSection({
  boardData,
  poisonPillActive,
  goldenParachute,
  money,
}: BoardMetricsSectionProps) {
  const t = useTranslations("corporations.board");

  function riskLabel(riskLevel: string): string {
    switch (riskLevel) {
      case "low":
        return t("riskLow");
      case "moderate":
        return t("riskModerate");
      case "high":
        return t("riskHigh");
      default:
        return t("riskCritical");
    }
  }

  function committeeLabel(type: string): string {
    switch (type) {
      case "audit":
        return t("committeeAudit");
      case "compensation":
        return t("committeeCompensation");
      case "nomination":
        return t("committeeNomination");
      case "executive":
        return t("committeeExecutive");
      default:
        return type;
    }
  }

  const ratingTone = TEXT_TONE[gradeTone(boardData.governanceRating)];
  const recommendedCeoSalary = resolveRecommendedCeoSalary(boardData.ceoCompensationRecommendation);

  return (
    <div className="space-y-6">
      <div className="grid gap-8 lg:grid-cols-2">
        <DenseSection
          title={t("scorecardTitle")}
          actions={
            <span
              className={`rounded border border-card-border bg-card-elevated px-2 py-0.5 font-mono text-body-sm font-semibold ${ratingTone}`}
            >
              {t("ratingBadge", { rating: boardData.governanceRating })}
            </span>
          }
        >
          <KVList className="pt-1">
            <KVRow
              lead
              label={t("metricEffectiveness")}
              mark={<Meter pct={boardData.effectiveness.overallScore} className="w-16" />}
              value={`${boardData.effectiveness.overallScore} / 100`}
            />
            <KVRow
              label={t("metricAttendance")}
              mark={<Meter pct={boardData.effectiveness.attendance} className="w-16" />}
              value={`${boardData.effectiveness.attendance}%`}
            />
            <KVRow
              label={t("metricDecisionSpeed")}
              mark={<Meter pct={boardData.effectiveness.decisionSpeed} className="w-16" />}
              value={`${boardData.effectiveness.decisionSpeed}%`}
            />
            <KVRow
              label={t("metricReputation")}
              mark={<Meter pct={boardData.boardReputation} className="w-16" />}
              value={`${boardData.boardReputation} / 100`}
            />
            <KVRow
              label={t("metricIndependence")}
              mark={<Meter pct={boardData.boardIndependenceScore} className="w-16" />}
              value={`${boardData.boardIndependenceScore} / 100`}
            />
            <KVRow
              label={t("metricDiversity")}
              mark={<Meter pct={boardData.boardDiversityScore} className="w-16" />}
              value={`${boardData.boardDiversityScore} / 100`}
            />
            <KVRow
              label={t("metricCompliance")}
              mark={<Meter pct={boardData.complianceScore} className="w-16" />}
              value={`${boardData.complianceScore} / 100`}
            />
            <KVRow
              label={t("metricEngagement")}
              mark={<Meter pct={boardData.shareholderEngagement} className="w-16" />}
              value={`${boardData.shareholderEngagement} / 100`}
            />
            <KVRow
              lead
              label={t("metricPriceMultiplier")}
              value={
                <span className={multiplierToneClass(boardData.sharePriceInfluence)}>
                  {formatScore(boardData.sharePriceInfluence, 3)}x
                </span>
              }
            />
          </KVList>
        </DenseSection>

        <div className="space-y-6">
          <DenseSection
            title={t("auditTitle")}
            help={boardHelp("audit")}
            actions={
              <span
                className={`rounded border px-2 py-0.5 text-body-sm font-medium ${riskToneClass(
                  boardData.auditRiskLevel
                )}`}
              >
                {t("auditMeta", {
                  score: boardData.auditScore,
                  risk: riskLabel(boardData.auditRiskLevel),
                })}
              </span>
            }
          >
            <div className="pt-2">
              {boardData.auditFindings.length === 0 ? (
                <p className="text-body-sm text-success">{t("auditClean")}</p>
              ) : (
                <ul className="space-y-1.5 text-body-sm text-muted">
                  {boardData.auditFindings.map((finding, idx) => (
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

          <DenseSection title={t("policiesTitle")} help={boardHelp("investmentAuthority")}>
            <KVList className="pt-1">
              <KVRow
                label={t("policyDividendRec")}
                value={`${boardData.dividendRecommendation}%`}
              />
              <KVRow
                label={t("policyInvestmentLimit")}
                value={money.fmt(boardData.investmentThreshold)}
              />
              <KVRow
                label={t("policyCeoSalary")}
                value={money.fmt(boardData.ceoCompensation)}
                hint={
                  recommendedCeoSalary != null && recommendedCeoSalary !== boardData.ceoCompensation
                    ? t("policyRecommendedHint", {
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
      </div>

      {(boardData.committees.length > 0 || boardData.observers.length > 0) && (
        <div className="grid gap-8 lg:grid-cols-2">
          {boardData.committees.length > 0 && (
            <DenseSection title={t("committeesTitle")} help={boardHelp("committees")}>
              <KVList className="pt-1">
                {boardData.committees.map((c) => (
                  <KVRow
                    key={c.type}
                    label={committeeLabel(c.type)}
                    mono={false}
                    value={t("committeeChair", { seat: c.chairSeat + 1 })}
                    hint={t("committeeMembers", { count: c.memberSeats.length })}
                  />
                ))}
              </KVList>
            </DenseSection>
          )}

          {boardData.observers.length > 0 && (
            <DenseSection title={t("observersTitle")} help={boardHelp("observers")}>
              <KVList className="pt-1">
                {boardData.observers.map((obs) => (
                  <KVRow
                    key={obs.characterId}
                    label={obs.name}
                    value={t("observerSharePct", { pct: formatScore(obs.sharesPct, 1) })}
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
