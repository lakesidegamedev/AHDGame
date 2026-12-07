import type { loadSupplyDocket } from "./service";

export interface SupplySponsor {
  chamber: string;
  label: string;
  viaParty: boolean;
  usesStateStrength?: boolean;
}

export interface SupplyDocketView {
  docket: Awaited<ReturnType<typeof loadSupplyDocket>>;
  scopeName: string;
  turn: number;
  sponsors: SupplySponsor[];
}

export function supplyDocketUrl(countryId: string, stateId?: string) {
  const base = `/country/${countryId.toLowerCase()}/budget/appropriations`;
  return stateId ? `${base}?state=${encodeURIComponent(stateId)}` : base;
}
