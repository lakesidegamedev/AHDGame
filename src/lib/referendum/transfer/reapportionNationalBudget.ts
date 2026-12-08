/**
 * Move a transferring region's share of the source country's NATIONAL fiscal
 * load to the target. The federal budget doc itself is country-level and stays
 * put (it is NOT rescoped); only its economy-sized magnitudes reapportion:
 *
 *   - `taxBases` (income, corporate, wages, imports, sales) — top-level figures
 *     grown per turn, never re-summed from regions, so they must shed/absorb the
 *     region's share explicitly. Federal revenue recomputes off them next turn.
 *   - spending baselines (`baselineStateGrants`, `baselineSpendingByCategory`) —
 *     stored baselines the spending engine reads; the source no longer funds the
 *     region's services, the target now does.
 *
 * Deliberately LEFT ALONE:
 *   - `gdp` — re-derived from Σ `state.gdp` at fiscal close, and the region's
 *     `state.gdp` already followed via the rescope, so it self-corrects.
 *   - `debt` / `treasuryBalance` — accumulated balances that belong to the
 *     country that ran them up, not a per-region share.
 *
 * Weight = the region's GDP share of the source country (its economic bases scale
 * with output, so GDP share is a truer split than population).
 */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { State } from "@/lib/db/types/state";

import { shiftNumericMap } from "./rules/fiscalCurrency";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { statesCollection } from "@/lib/db/repositories/states";
type NumMap = Record<string, number>;

export async function reapportionNationalBudget(
  db: Db,
  regionId: string,
  fromCountryId: CountryId,
  toCountryId: CountryId,
  /**
   * True when the SOURCE country is dissolving (a merge), which is the one case
   * where this region can legitimately carry the whole remaining base
   * (weight 1). Told explicitly by the caller — `transferRegion` already knows
   * (`relocateToRegionId === null` is the dissolution signal) — rather than
   * inferred from the arithmetic, because weight 1 also arises degenerately on
   * a SURVIVING source whose other regions carry zero GDP, and moving
   * everything out of a country that keeps existing would strand it running
   * fiscal years over an emptied book.
   */
  sourceDissolving = false,
  currencyScale = 1
): Promise<void> {
  const region = await statesCollection(db).findOne({ _id: regionId }, { projection: { gdp: 1 } });
  const regionGdp = region?.gdp ?? 0;
  if (regionGdp <= 0) return;

  // Source country's pre-transfer GDP = its remaining regions + this one (the
  // region's `countryId` has already flipped to the target by this point).
  const remaining = await statesCollection(db)
    .find({ countryId: fromCountryId })
    .project<{ gdp?: number }>({ gdp: 1 })
    .toArray();
  const sourceTotalBefore = remaining.reduce((s, r) => s + (r.gdp ?? 0), 0) + regionGdp;
  const weight = sourceTotalBefore > 0 ? regionGdp / sourceTotalBefore : 0;
  // Weight 1 is REAL only on a dissolving source: its last region has nothing
  // left behind it, and skipping it would strand the whole residual base (tax
  // bases, spending baselines, grants) on a country that no longer exists. On
  // a SURVIVING source the same arithmetic is a degenerate case (the other
  // regions carry zero GDP) and keeps the original strict guard.
  if (!(weight > 0 && weight <= 1)) return;
  if (weight === 1 && !sourceDissolving) return;

  const [from, to] = await Promise.all([
    federalBudgetCollection(db).findOne({ _id: fromCountryId }),
    federalBudgetCollection(db).findOne({ _id: toCountryId }),
  ]);
  if (!from || !to) return;
  const now = new Date();

  type TaxBases = FederalBudget["taxBases"];
  const taxB = shiftNumericMap(
    from.taxBases as unknown as NumMap,
    to.taxBases as unknown as NumMap,
    weight,
    currencyScale
  );
  const taxFrom = taxB.from as unknown as TaxBases;
  const taxTo = taxB.to as unknown as TaxBases;
  const spend = shiftNumericMap(
    from.baselineSpendingByCategory,
    to.baselineSpendingByCategory,
    weight,
    currencyScale
  );
  const grant = (from.baselineStateGrants ?? 0) * weight;

  await federalBudgetCollection(db).updateOne(
    { _id: fromCountryId },
    {
      $set: {
        taxBases: taxFrom,
        baselineSpendingByCategory: spend.from,
        baselineStateGrants: (from.baselineStateGrants ?? 0) - grant,
        updatedAt: now,
      },
    }
  );
  await federalBudgetCollection(db).updateOne(
    { _id: toCountryId },
    {
      $set: {
        taxBases: taxTo,
        baselineSpendingByCategory: spend.to,
        baselineStateGrants: (to.baselineStateGrants ?? 0) + grant * currencyScale,
        updatedAt: now,
      },
    }
  );
}
