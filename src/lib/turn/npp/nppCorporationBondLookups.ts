import type { Db } from "mongodb";
import type { Bond, Corporation, CorporateSector, State } from "@/lib/db/types";
import { SETTLEMENT_HISTORY_EXCLUDED } from "@/lib/banking/settlementHistory";
import { isCorporateIssuerBond } from "@/lib/bonds/corporateCredit";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import type { NppCorpDecisionContext } from "./corpDecisionTypes";
import type { CurrencyCode } from "@/lib/constants/currencies";

export interface NppCorporationDecisionPreload {
  groupMembership?: import("@/lib/corporations/groups/groupMembership").GroupMembership;
  corporations: readonly Corporation[];
  cohortParity?: { modulus: number; remainder: number };
  /** Optional preloaded world sectors (used for global saturation/active buckets without re-scanning Mongo). */
  globalSectors?: readonly CorporateSector[];
  fxByCurrency?: ReadonlyMap<CurrencyCode, number>;
  /** Optional preloaded states (used for country/open-market mapping without re-scanning Mongo). */
  states?: readonly Pick<State, "_id" | "countryId">[];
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

  const bonds = await bondsCollection(db)
    .find({ matured: false }, { projection: SETTLEMENT_HISTORY_EXCLUDED })
    .toArray();
  const issuerBondsByCorpId = new Map<string, Bond[]>();
  const heldBondsByCorpId = new Map<string, { bond: Bond; units: number }[]>();
  for (const bond of bonds) {
    if (isCorporateIssuerBond(bond)) {
      const id = bond.corporationId.toString();
      let list = issuerBondsByCorpId.get(id);
      if (!list) {
        list = [];
        issuerBondsByCorpId.set(id, list);
      }
      list.push(bond);
    }
    for (const holder of bond.holders ?? []) {
      const id = holder.corporationId?.toString();
      if (!id) continue;
      let list = heldBondsByCorpId.get(id);
      if (!list) {
        list = [];
        heldBondsByCorpId.set(id, list);
      }
      list.push({ bond, units: holder.units });
    }
  }
  return { issuerBondsByCorpId, heldBondsByCorpId };
}
