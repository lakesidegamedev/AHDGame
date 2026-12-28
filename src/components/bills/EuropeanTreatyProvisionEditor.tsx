"use client";
import { useTranslations } from "next-intl";
import type { EuropeanTreatyOption } from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";

export function EuropeanTreatyProvisionEditor({
  options,
  selected,
  onChange,
}: {
  options: readonly EuropeanTreatyOption[];
  selected: EuropeanTreatyOption | null;
  onChange: (option: EuropeanTreatyOption | null) => void;
}) {
  const t = useTranslations("worldOrganizations.treaties");
  const index = options.findIndex(
    (option) => option.treaty === selected?.treaty && option.action === selected.action
  );
  return (
    <label className="block text-body">
      {t("decision")}
      <select
        className="mt-2 w-full rounded border bg-card p-2"
        value={index}
        onChange={(event) => onChange(options[Number(event.target.value)] ?? null)}
      >
        <option value={-1}>{t("none")}</option>
        {options.map((option, position) => (
          <option key={`${option.treaty}:${option.action}`} value={position}>
            {t(`actions.${option.action}`, { treaty: t(`names.${option.treaty}`) })}
          </option>
        ))}
      </select>
    </label>
  );
}
