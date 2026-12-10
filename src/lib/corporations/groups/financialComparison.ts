import type { Db, ObjectId } from "mongodb";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { selfHeldBondUnits } from "@/lib/bonds/payInstitutionalBondHolders";
import { loadValuationFxRates } from "@/lib/currency/corporationCapital";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { groupBondDebt } from "./rules/financialComparison";
import { bondsCollection } from "@/lib/db/repositories/bonds";

interface GroupMemberBondSummary {
  debtAnchor: number | null;
  bondCount: number;
  netPayoffAnchor: number | null;
}

/** Batch bond debt, count, and net external payoff (excluding self-held units) for group members. */
export async function loadGroupBondSummaries(db: Db, ids: readonly ObjectId[]) {
  if (!ids.length) return new Map<string, GroupMemberBondSummary>();
  const [bonds, rates] = await Promise.all([
    bondsCollection(db)
      .find(
        { corporationId: { $in: [...ids] }, matured: false },
        {
          projection: {
            corporationId: 1,
            totalIssued: 1,
            currencyCode: 1,
            countryId: 1,
            holders: 1,
          },
        }
      )
      .toArray(),
    loadValuationFxRates(db),
  ]);
  const idStrs = ids.map((id) => id.toString());
  const grossDebt = groupBondDebt(
    idStrs,
    bonds.map((b) => ({
      corporationId: b.corporationId!.toString(),
      principal: b.totalIssued,
      currencyCode: b.currencyCode,
      countryId: b.countryId,
    })),
    rates
  );
  const countByCorp = new Map<string, number>(idStrs.map((id) => [id, 0]));
  const netByCorp = new Map<string, number | null>(idStrs.map((id) => [id, 0]));
  for (const bond of bonds) {
    const corpId = bond.corporationId?.toString();
    if (!corpId || !countByCorp.has(corpId)) continue;
    countByCorp.set(corpId, (countByCorp.get(corpId) ?? 0) + 1);
    const selfHeldLocal = selfHeldBondUnits(bond) * BOND_UNIT_FACE_VALUE;
    const netLocal = Math.max(0, (bond.totalIssued ?? 0) - selfHeldLocal);
    const code =
      bond.currencyCode ??
      (bond.countryId
        ? COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
        : undefined);
    const rate = code ? rates.get(code) : 1;
    const prev = netByCorp.get(corpId);
    const amt =
      rate && rate > 0 && Number.isFinite(rate) && Number.isFinite(netLocal)
        ? netLocal / rate
        : null;
    const combined = prev == null || amt === null ? null : prev + amt;
    netByCorp.set(corpId, combined !== null && Number.isFinite(combined) ? combined : null);
  }
  return new Map<string, GroupMemberBondSummary>(
    idStrs.map((id) => [
      id,
      {
        debtAnchor: grossDebt.get(id) ?? null,
        bondCount: countByCorp.get(id) ?? 0,
        netPayoffAnchor: netByCorp.get(id) ?? null,
      },
    ])
  );
}
