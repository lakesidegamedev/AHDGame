export const LEND_LEASE_PURPOSES = [
  "defense_procurement",
  "materiel_support",
  "expeditionary_grant",
] as const;

export type LendLeasePurpose = (typeof LEND_LEASE_PURPOSES)[number];

/** Maximum single Lend-Lease transfer as a share of the donor's GDP. */
export const LEND_LEASE_MAX_GDP_SHARE = 0.02;

export function maxLendLeaseForGdp(gdp: number | null | undefined): number {
  if (typeof gdp !== "number" || !Number.isFinite(gdp) || gdp <= 0) return 250_000_000;
  return Math.max(5_000_000, Math.round(gdp * LEND_LEASE_MAX_GDP_SHARE));
}

export function validateLendLeaseAmount(params: {
  amountAnchor: number;
  donorGdp?: number | null;
  donorSpendableCash?: number | null;
}): { ok: true } | { ok: false; error: string } {
  if (!Number.isFinite(params.amountAnchor) || params.amountAnchor <= 0) {
    return { ok: false, error: "Lend-Lease transfer amount must be positive." };
  }
  const cap = maxLendLeaseForGdp(params.donorGdp);
  if (params.amountAnchor > cap) {
    return { ok: false, error: `Transfer exceeds single-grant GDP cap (${cap}).` };
  }
  if (
    typeof params.donorSpendableCash === "number" &&
    Number.isFinite(params.donorSpendableCash) &&
    params.amountAnchor > params.donorSpendableCash
  ) {
    return { ok: false, error: "Insufficient spendable Treasury cash for this Lend-Lease grant." };
  }
  return { ok: true };
}
