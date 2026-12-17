import { useTranslations } from "next-intl";
import { BLEND } from "@/components/blend/tokens";

export function CampaignReview({
  audience,
  region,
  payer,
  cost,
  blend = false,
}: {
  audience: string;
  region: string;
  payer?: string;
  cost: string;
  blend?: boolean;
}) {
  const t = useTranslations("elections.campaignTargeting");
  return (
    <section
      aria-label={t("review")}
      aria-live="polite"
      aria-atomic="true"
      className="min-w-0 space-y-2 border-t border-card-border pt-3 text-body [overflow-wrap:anywhere]"
      style={blend ? { color: BLEND.ink, borderColor: BLEND.mutedDim } : undefined}
    >
      <p className="font-semibold">
        {audience} · {region}
      </p>
      {payer && (
        <p className="text-body-sm text-muted">
          {t("fundingSource")} · {payer}
        </p>
      )}
      <p className="font-medium tabular-nums">
        <span className="sr-only">{t("total")} </span>
        <span>{cost}</span>
      </p>
    </section>
  );
}
