import type { Db } from "mongodb";
import type { Bond, Corporation } from "@/lib/db/types";
import { isCorporateIssuerBond } from "@/lib/bonds/corporateCredit";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import type { NppCorpDecisionContext } from "./corpDecisionTypes";

export interface NppCorporationDecisionPreload {
  groupMembership?: import("@/lib/corporations/groups/groupMembership").GroupMembership;
  corporations: readonly Corporation[];
  settledBudgetBasisByCorpId?: ReadonlyMap<
    string,
    NonNullable<NppCorpDecisionContext["settledBudgetBasis"]>
  >;
  issuerBondsByCorpId: ReadonlyMap<string, Bond[]>;
  heldBondsByCorpId: ReadonlyMap<string, { bond: Bond; units: number }[]>;
  /**
   * v2 engine only: batch the relocation-bond credit fan across the cohort
   * (one preload + one `insertMany`) instead of reading per corporation.
   * Absent on v1, whose reads and inserts are unchanged.
   */
  batchRelocationCredit?: boolean;
}

export async function loadNppCorporationBondLookups(
  db: Db,
  preloaded?: NppCorporationDecisionPreload
): Promise<{
  issuerBondsByCorpId: ReadonlyMap<string, Bond[]>;
  heldBondsByCorpId: ReadonlyMap<string, { bond: Bond; units: number }[]>;
}> {
  if (preloaded) return preloaded;

  const bonds = await bondsCollection(db).find({ matured: false }).toArray();
  const issuerBondsByCorpId = new Map<string, Bond[]>();
  const heldBondsByCorpId = new Map<string, { bond: Bond; units: number }[]>();
  for (const bond of bonds) {
    if (isCorporateIssuerBond(bond)) {
      const id = bond.corporationId.toString();
      issuerBondsByCorpId.set(id, [...(issuerBondsByCorpId.get(id) ?? []), bond]);
    }
    for (const holder of bond.holders ?? []) {
      const id = holder.corporationId?.toString();
      if (!id) continue;
      heldBondsByCorpId.set(id, [
        ...(heldBondsByCorpId.get(id) ?? []),
        { bond, units: holder.units },
      ]);
    }
  }
  return { issuerBondsByCorpId, heldBondsByCorpId };
}
