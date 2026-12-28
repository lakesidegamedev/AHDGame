"use client";
import { useTranslations } from "next-intl";
import { useEntityName } from "@/app/world/international-organizations/useEntityName";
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
  const nameOf = useEntityName();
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
            {t(`actions.${option.action}`, {
              treaty: t(`names.${option.treaty}`),
              country: option.applicant ? nameOf(option.applicant) : "",
            })}
          </option>
        ))}
      </select>
      {selected && selected.treaty !== "maastricht" && (
        <span className="mt-2 block text-muted">{t(`effects.${selected.treaty}`)}</span>
      )}
    </label>
  );
}
