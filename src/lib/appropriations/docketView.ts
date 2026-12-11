import type { loadSupplyDocket } from "./service";
import type { NationalOmnibusAuthority } from "./delegation";
import type { SupplyExpirationSummary } from "./rules/amendments";
import type { NationalBudgetProfile } from "./rules/countryBudgetProfile";
import type { OmnibusFiscalContext } from "./rules/fiscalPackage";

export interface SupplySponsor {
  chamber: string;
  label: string;
  viaParty: boolean;
  usesStateStrength?: boolean;
  adminOverride?: boolean;
}

export interface SupplyDocketView {
  docket: Awaited<ReturnType<typeof loadSupplyDocket>>;
  scopeName: string;
  turn: number;
  sponsors: SupplySponsor[];
  budgetProfile?: NationalBudgetProfile;
  omnibusAuthority?: NationalOmnibusAuthority;
  supplyExpiration?: SupplyExpirationSummary | null;
  omnibusFiscal?: OmnibusFiscalContext | null;
}

export function supplyDocketUrl(countryId: string, stateId?: string) {
  const base = `/country/${countryId.toLowerCase()}/budget/appropriations`;
  return stateId ? `${base}?state=${encodeURIComponent(stateId)}` : base;
}
