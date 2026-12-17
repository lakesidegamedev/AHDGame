import type { Db, ObjectId } from "mongodb";
import type { BankCharter } from "@/lib/db/types/bank";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
import { isDepositTakingCharter } from "@/lib/banking/charterKinds";

export {
  DEFAULT_BRANCH_CAPACITY_SHARE,
  DEPOSIT_CEILING_PER_CAPACITY_UNIT,
  MIN_BRANCH_CAPACITY_SHARE,
  MAX_BRANCH_CAPACITY_SHARE,
  getBranchCapacityShare,
  computeDepositCeiling,
} from "@/lib/banking/rules/capacity";
import {
  MIN_BRANCH_CAPACITY_SHARE,
  MAX_BRANCH_CAPACITY_SHARE,
  getBranchCapacityShare,
  computeDepositCeiling,
} from "@/lib/banking/rules/capacity";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

export type SetBranchCapacityShareResult =
  { ok: true; branchCapacityShare: number } | { ok: false; error: string };

/**
 * Capacity units for one financial sector: `capitalStock` when present and
 * positive (plants / capital mode authority), else implied output units from
 * the sector's revenue and effective supply mix (same map capacityEconomy /
 * sectorTurn use via {@link impliedOutputUnits}).
 */
export { financialSectorCapacityUnits } from "./rules/financialCapacity";
import { financialSectorCapacityUnits } from "./rules/financialCapacity";

/**
 * Sum of the corp's financial-sector capacity × branch share × ceiling factor.
 * Returns 0 when the corp has no active charter.
 */
export async function getBankDepositCeiling(db: Db, corp: Corporation): Promise<number> {
  const charter = corp.bankCharter;
  if (!isDepositTakingCharter(charter)) return 0;

  const [sectors, eraUnitScale] = await Promise.all([
    corporateSectorsCollection(db)
      .find(
        { corporationId: corp._id, sectorType: "financial" },
        { projection: { capitalStock: 1, revenue: 1, strategyId: 1, sectorType: 1 } }
      )
      .toArray(),
    loadWorldEraUnitScale(db),
  ]);

  return depositCeilingFromSectors(charter, sectors, eraUnitScale);
}

/**
 * The ceiling from already-loaded sectors.
 *
 * Split out for the v2 banking turn, which reads every deposit taker's
 * financial sectors in one query instead of one query per bank. Same inputs,
 * same arithmetic as {@link getBankDepositCeiling}.
 */
export function depositCeilingFromSectors(
  charter: BankCharter | undefined,
  sectors: readonly Pick<
    CorporateSector,
    "capitalStock" | "revenue" | "strategyId" | "sectorType"
  >[],
  eraUnitScale: number
): number {
  if (!isDepositTakingCharter(charter)) return 0;
  const capacity = sectors.reduce(
    (sum, sector) => sum + financialSectorCapacityUnits(sector, eraUnitScale),
    0
  );
  return computeDepositCeiling(capacity, getBranchCapacityShare(charter));
}

/**
 * What abandoning one sector does to the bank's deposit ceiling. Null unless
 * the sector is financial and the corporation runs a deposit-taking charter,
 * the only case where a sector feeds the branch network. Ticket 1553: a CEO
 * abandoned every financial sector without knowing the bank's deposit ceiling
 * came from them, and it fell to zero.
 */
export async function abandonBankImpact(
  db: Db,
  corp: Corporation,
  sector: Pick<CorporateSector, "_id" | "sectorType">
) {
  return bulkAbandonBankImpact(db, corp, [sector]);
}

/** Deposit ceiling after all selected sites have left the company. */
export async function bulkAbandonBankImpact(
  db: Db,
  corp: Corporation,
  selected: Pick<CorporateSector, "_id" | "sectorType">[]
): Promise<{
  ceilingBefore: number;
  ceilingAfter: number;
  lastFinancialSector: boolean;
  deposits: number;
} | null> {
  const charter = corp.bankCharter;
  if (
    !selected.some((sector) => sector.sectorType === "financial") ||
    !isDepositTakingCharter(charter) ||
    charter.status !== "active"
  )
    return null;
  const [sectors, eraUnitScale] = await Promise.all([
    corporateSectorsCollection(db)
      .find(
        { corporationId: corp._id, sectorType: "financial" },
        { projection: { capitalStock: 1, revenue: 1, strategyId: 1, sectorType: 1 } }
      )
      .toArray(),
    loadWorldEraUnitScale(db),
  ]);
  const share = getBranchCapacityShare(charter);
  const units = (rows: typeof sectors) =>
    rows.reduce((sum, s) => sum + financialSectorCapacityUnits(s, eraUnitScale), 0);
  const leavingIds = new Set(selected.map((sector) => sector._id.toHexString()));
  const remaining = sectors.filter((sector) => !leavingIds.has(sector._id.toHexString()));
  const deposits =
    typeof charter.totalDeposits === "number" && Number.isFinite(charter.totalDeposits)
      ? charter.totalDeposits
      : 0;
  return {
    ceilingBefore: computeDepositCeiling(units(sectors), share),
    ceilingAfter: computeDepositCeiling(units(remaining), share),
    lastFinancialSector: remaining.length === 0,
    deposits,
  };
}

/**
 * CEO sets branchCapacityShare in [0.1, 0.9]. Rejects out-of-band values
 * (does not silently clamp).
 */
export async function setBranchCapacityShare(
  db: Db,
  corporationId: ObjectId,
  branchCapacityShare: number
): Promise<SetBranchCapacityShareResult> {
  if (!(await isPrivateBankingEnabled())) {
    return { ok: false, error: "Private banking is not enabled" };
  }
  if (
    !Number.isFinite(branchCapacityShare) ||
    branchCapacityShare < MIN_BRANCH_CAPACITY_SHARE ||
    branchCapacityShare > MAX_BRANCH_CAPACITY_SHARE
  ) {
    return {
      ok: false,
      error: `branchCapacityShare must be between ${MIN_BRANCH_CAPACITY_SHARE} and ${MAX_BRANCH_CAPACITY_SHARE}`,
    };
  }

  const corp = await corporationsCollection(db).findOne({ _id: corporationId });
  if (!corp) return { ok: false, error: "Corporation not found" };
  if (corp.bankCharter?.status !== "active") {
    return { ok: false, error: "Corporation has no active bank charter" };
  }

  const updated = await corporationsCollection(db).updateOne(
    { _id: corporationId, "bankCharter.status": "active" },
    {
      $set: {
        "bankCharter.branchCapacityShare": branchCapacityShare,
        updatedAt: new Date(),
      },
    }
  );
  if (updated.matchedCount !== 1) {
    return { ok: false, error: "Failed to update branch capacity share" };
  }

  return { ok: true, branchCapacityShare };
}
