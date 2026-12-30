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

/** Arms money lands in the recipient's defence account; a general grant in its treasury. */
export function lendLeaseDestination(purpose: LendLeasePurpose): "defence" | "treasury" {
  return purpose === "expeditionary_grant" ? "treasury" : "defence";
}

/** Every figure is in the donor's own currency, the unit its treasury and GDP are kept in. */
export function validateLendLeaseAmount(params: {
  amountLocal: number;
  donorGdp?: number | null;
  donorSpendableCash?: number | null;
}): { ok: true } | { ok: false; error: string } {
  if (!Number.isFinite(params.amountLocal) || params.amountLocal <= 0) {
    return { ok: false, error: "Lend-Lease transfer amount must be positive." };
  }
  const cap = maxLendLeaseForGdp(params.donorGdp);
  if (params.amountLocal > cap) {
    return {
      ok: false,
      error: `A single transfer cannot exceed 2% of your GDP (${cap.toLocaleString("en-US")} in your currency).`,
    };
  }
  if (
    typeof params.donorSpendableCash === "number" &&
    Number.isFinite(params.donorSpendableCash) &&
    params.amountLocal > params.donorSpendableCash
  ) {
    return { ok: false, error: "Your treasury does not hold enough cash for this transfer." };
  }
  return { ok: true };
}
