"use client";

import { useTranslations } from "next-intl";
import { CREDIT_RATINGS } from "@/lib/db/types/centralBank";
import { formatPercent, formatPercentDelta } from "@/lib/ui/numbers";
import { CB_TH, CentralBankSection } from "./CentralBankSection";

export function CreditRatingScaleSection({
  rateScale,
  primeRate,
}: {
  rateScale: Record<string, number>;
  primeRate: number;
}) {
  const t = useTranslations("centralBank");

  return (
    <CentralBankSection title={t("creditRatingScale.title")} meta={t("creditRatingScale.meta")}>
      <div className="overflow-x-auto">
        <table className="w-full text-body">
          <thead>
            <tr>
              <th scope="col" className={CB_TH}>
                {t("creditRatingScale.rating")}
              </th>
              <th scope="col" className={`${CB_TH} text-right`}>
                {t("creditRatingScale.spread")}
              </th>
              <th scope="col" className={`${CB_TH} text-right`}>
                {t("creditRatingScale.effectiveRate")}
              </th>
            </tr>
          </thead>
          <tbody>
            {CREDIT_RATINGS.map((rating) => (
              <tr key={rating} className="border-b border-card-border/60 last:border-0">
                <td className="py-2 pr-4 font-semibold text-foreground">{rating}</td>
                <td className="py-2 pr-4 text-right font-mono tabular-nums text-muted">
                  {formatPercentDelta((rateScale[rating] ?? 0) - primeRate, 2)}
                </td>
                <td className="py-2 pr-4 text-right font-mono font-semibold tabular-nums text-foreground">
                  {formatPercent(rateScale[rating] ?? 0, 2)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </CentralBankSection>
  );
}
