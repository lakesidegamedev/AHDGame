import Link from "next/link";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { supplyDocketUrl } from "@/lib/appropriations/docketView";
import {
  resolveNationalBudgetProfile,
  usesNationalOmnibus,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import { usesUSAppropriations } from "@/lib/countries/us/appropriations";
import type { CountryId } from "@/lib/constants/countries";

export function SupplyDocketLink({
  countryId,
  stateId,
  enabled,
}: {
  countryId: string;
  stateId?: string;
  enabled?: boolean;
}) {
  if (!(enabled ?? appropriationsStartTurn() !== null)) return null;
  const upper = countryId.toUpperCase() as CountryId;
  const label = usesUSAppropriations({ countryId: upper, stateId })
    ? "Federal omnibus appropriations"
    : usesNationalOmnibus({ countryId: upper, stateId })
      ? resolveNationalBudgetProfile(upper).cosmetic.workbenchTitle
      : "Legislative funding docket";
  return (
    <p className="mx-auto max-w-7xl px-4 py-2 text-body-sm">
      <Link className="text-primary-ink underline" href={supplyDocketUrl(countryId, stateId)}>
        {label}
      </Link>
    </p>
  );
}
