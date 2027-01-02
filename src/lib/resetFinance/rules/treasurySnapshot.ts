import type { NationalClaims, NationalTreasuryState } from "./settlement";

export type ResetTreasuryCountry = "US" | "UK" | "JP" | "IE" | "SCO" | "WAL" | "CA";

/** Local currency amounts captured by the Cabinet settlement, before later transfers. */
export interface TreasurySettlementReceipt {
  turn: number;
  previousClosing?: number;
  opening: number;
  revenue: number;
  authorityPaid: number;
  bondNet: number;
  financing: number;
  closing: number;
}

/** A world-bound cash ledger, separate from the legacy signed budget balance. */
export interface ResetNationalTreasurySnapshot extends NationalTreasuryState {
  _id: ResetTreasuryCountry;
  worldId: string;
  countryId: ResetTreasuryCountry;
  sourceTurn: number;
  settledThroughTurn: number;
  /** Seeded account identities cannot silently disappear from a live cash roster. */
  departmentAccountIds?: string[];
  lastPaid?: NationalClaims;
  lastSettlement?: TreasurySettlementReceipt;
  lastEmergencyAdvanceDrawn?: number;
  /** Operating shortfall already represented by the signed national budget balance. */
  lastAppropriationFinancing?: number;
  /** Individually owed authority; category totals must match treasury arrears. */
  claimArrears?: Record<string, number>;
  lastPaidByClaim?: Record<string, number>;
  /** Authority used for the receipt, including a lapse during a partially retried turn. */
  lastSupplyByAccount?: Record<string, Record<string, number>>;
  lastAppropriatedDemandByAccount?: Record<string, Record<string, number>>;
  /** Last turn on which chartered bank levy proceeds were credited to this treasury. */
  bankLevyCashCreditedTurn?: number;
  fiscalCrisis?: { sinceTurn: number; reason: "emergency_advance" | "debt_ceiling" };
}

export function openingNationalTreasurySnapshots(
  worldId: string,
  sourceTurn: number,
  books: Readonly<Partial<Record<ResetTreasuryCountry, { debt: number; debtCeiling: number }>>>,
  accounts?: readonly { _id: string; countryId: ResetTreasuryCountry }[]
): ResetNationalTreasurySnapshot[] {
  if (!worldId || !Number.isSafeInteger(sourceTurn) || sourceTurn < 1) {
    throw new Error("Invalid national treasury opening identity");
  }
  const countries = Object.keys(books).filter(
    (countryId): countryId is ResetTreasuryCountry =>
      books[countryId as ResetTreasuryCountry] !== undefined
  );
  return countries.map((countryId) => ({
    _id: countryId,
    worldId,
    countryId,
    sourceTurn,
    settledThroughTurn: sourceTurn,
    cash: 0,
    debt: books[countryId]!.debt,
    debtCeiling: books[countryId]!.debtCeiling,
    emergencyAdvance: 0,
    arrears: { interest: 0, mandatory: 0, grants: 0, existing: 0, new: 0 },
    ...(accounts
      ? {
          departmentAccountIds: accounts
            .filter((account) => account.countryId === countryId)
            .map((account) => account._id)
            .sort(),
        }
      : {}),
  }));
}

export function openingNationalTreasuryPayload(
  rows: readonly ResetNationalTreasurySnapshot[]
): string {
  if (rows.length === 0) throw new Error("National treasury opening needs countries");
  const ids = new Set<string>();
  const worldId = rows[0]?.worldId;
  const sourceTurn = rows[0]?.sourceTurn;
  return JSON.stringify(
    [...rows]
      .sort((left, right) => left._id.localeCompare(right._id))
      .map((row) => {
        if (
          ids.has(row._id) ||
          row._id !== row.countryId ||
          !row.worldId ||
          row.worldId !== worldId ||
          !Number.isSafeInteger(row.sourceTurn) ||
          row.sourceTurn < 1 ||
          row.sourceTurn !== sourceTurn ||
          row.settledThroughTurn !== row.sourceTurn ||
          row.cash !== 0 ||
          row.emergencyAdvance !== 0 ||
          !Number.isFinite(row.debt) ||
          row.debt < 0 ||
          !Number.isFinite(row.debtCeiling) ||
          row.debtCeiling < 0 ||
          Object.values(row.arrears).some((value) => value !== 0) ||
          row.lastPaid !== undefined ||
          row.lastEmergencyAdvanceDrawn !== undefined ||
          row.lastAppropriationFinancing !== undefined ||
          row.claimArrears !== undefined ||
          row.lastPaidByClaim !== undefined ||
          row.lastSupplyByAccount !== undefined ||
          row.lastAppropriatedDemandByAccount !== undefined ||
          row.fiscalCrisis !== undefined
        ) {
          throw new Error(`Invalid national treasury opening ${row._id}`);
        }
        ids.add(row._id);
        if (
          row.departmentAccountIds &&
          (new Set(row.departmentAccountIds).size !== row.departmentAccountIds.length ||
            row.departmentAccountIds.some(
              (id) => !id.startsWith(`${row.countryId}:`) || id.length <= 3
            ))
        )
          throw new Error(`Invalid opening department roster ${row._id}`);
        return [
          row._id,
          row.worldId,
          row.sourceTurn,
          row.settledThroughTurn,
          row.cash,
          row.debt,
          row.debtCeiling,
          row.emergencyAdvance,
          row.arrears,
          row.departmentAccountIds,
        ];
      })
  );
}
