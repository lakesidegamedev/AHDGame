import { useTranslations } from "next-intl";

export default function FreightMarketExplainer({
  funded = false,
  modelled = false,
}: {
  funded?: boolean;
  modelled?: boolean;
}) {
  const t = useTranslations("corporations.sectorInvestment.fundedFreight");
  return (
    <div className="mb-4 rounded-xl border border-info/25 bg-info/5 px-5 py-4">
      <p className="text-body-sm font-bold uppercase tracking-wider text-info">{t("explainer")}</p>
      <p className="mt-1 text-body text-muted">{t(funded ? "funded" : "legacy")}</p>
      <p className="mt-2 text-body-sm text-muted">{t("scope")}</p>
      {funded && modelled && <p className="mt-2 text-body-sm text-muted">{t("modelled")}</p>}
    </div>
  );
}
