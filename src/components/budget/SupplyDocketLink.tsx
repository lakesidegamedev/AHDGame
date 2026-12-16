"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { supplyDocketUrl } from "@/lib/appropriations/docketView";
import {
  resolveNationalBudgetProfile,
  usesNationalOmnibus,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import { usesUSAppropriations } from "@/lib/countries/us/appropriations";
import type { CountryId } from "@/lib/constants/countriesCore";

function SupplyDocketLinkAnchor({
  countryId,
  stateId,
  inline = false,
}: {
  countryId: string;
  stateId?: string;
  inline?: boolean;
}) {
  const t = useTranslations("appropriations.docketLink");
  const upper = countryId.toUpperCase() as CountryId;
  const label = usesUSAppropriations({ countryId: upper, stateId })
    ? t("usFederalOmnibus")
    : usesNationalOmnibus({ countryId: upper, stateId })
      ? resolveNationalBudgetProfile(upper).cosmetic.workbenchTitle
      : t("legislativeFundingDocket");
  const anchor = (
    <Link
      className="text-body-sm text-primary-ink underline"
      href={supplyDocketUrl(countryId, stateId)}
    >
      {label}
    </Link>
  );
  if (inline) return anchor;
  return <p className="mx-auto max-w-7xl px-4 py-2 text-body-sm">{anchor}</p>;
}

export function SupplyDocketLink({
  countryId,
  stateId,
  enabled = false,
  inline = false,
}: {
  countryId: string;
  stateId?: string;
  enabled?: boolean;
  inline?: boolean;
}) {
  if (!enabled) return null;
  return <SupplyDocketLinkAnchor countryId={countryId} stateId={stateId} inline={inline} />;
}
