export interface CorporateSharePosition {
  corporationId: string;
  shares: number;
}

export interface PendingCorporateSale {
  corporationId: string;
  sharesRemaining: number;
  /** False for older orders that reserve shares without debiting the position. */
  sharesDebited: boolean;
}

/** Count owned and escrowed shares once for the respondent's controlled group. */
export function namedHoldingRemaining(
  controlledCorporationIds: ReadonlySet<string>,
  positions: readonly CorporateSharePosition[],
  pendingSales: readonly PendingCorporateSale[]
): number {
  const count = (value: number) => (Number.isFinite(value) && value >= 0 ? value : Infinity);
  return (
    positions.reduce(
      (sum, position) =>
        sum + (controlledCorporationIds.has(position.corporationId) ? count(position.shares) : 0),
      0
    ) +
    pendingSales.reduce(
      (sum, sale) =>
        sum +
        (sale.sharesDebited && controlledCorporationIds.has(sale.corporationId)
          ? count(sale.sharesRemaining)
          : 0),
      0
    )
  );
}
