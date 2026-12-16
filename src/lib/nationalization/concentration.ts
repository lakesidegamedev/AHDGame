/**
 * State Ownership Concentration Index (SOCI). A
 * per-country 0-100 measure = state-owned corporate revenue ÷ total national
 * corporate revenue. Stored on the FederalBudget doc, recomputed each turn. The
 * shared `sociMultiplier` turns it into the escalation factor every
 * nationalization cost channel multiplies by. (Named `soci*` to avoid collision
 * with the unrelated `concentrationMultiplier` in `@/lib/economicModels`.)
 */
import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  loadFxRatesByCurrency,
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { clampConcentration, sociMultiplier } from "./concentrationClamp";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

export { clampConcentration, sociMultiplier };

/** SOCI from two ₳-anchor revenue sums. 0 when there is no corporate revenue. */
export function computeStateOwnershipConcentration(input: {
  stateRevenueAnchor: number;
  totalRevenueAnchor: number;
}): number {
  const total = input.totalRevenueAnchor;
  if (!(total > 0)) return 0;
  return clampConcentration((100 * input.stateRevenueAnchor) / total);
}

/** Read a country's stored SOCI, clamped; absent ⇒ 0. */
export async function readStateOwnershipConcentration(
  db: Db,
  countryId: CountryId
): Promise<number> {
  const budget = await federalBudgetCollection(db).findOne(
    { countryId },
    { projection: { stateOwnershipConcentration: 1 } }
  );
  const raw = budget?.stateOwnershipConcentration;
  return typeof raw === "number" ? clampConcentration(raw) : 0;
}

/** Persist a country's SOCI (clamped) and stamp the turn it was computed. */
export async function writeStateOwnershipConcentration(
  db: Db,
  countryId: CountryId,
  value: number,
  turn: number
): Promise<void> {
  await federalBudgetCollection(db).updateOne(
    { countryId },
    {
      $set: {
        stateOwnershipConcentration: clampConcentration(value),
        stateOwnershipConcentrationUpdatedAtTurn: turn,
      },
    }
  );
}

/**
 * Live SOCI for a country: sums every `corporateSectors.revenue` whose sector
 * operates in the country, normalized to ₳ via the owning corp's FX rate. The
 * numerator is the subset owned by THIS country's state (`countryOwnerId ===
 * countryId`) - a foreign state's NatCorp operating here counts as ordinary
 * corporate revenue in the denominator, not toward this country's concentration.
 * `fxByCurrency` may be supplied by a batch caller (the turn phase) to avoid
 * re-loading FX per country.
 */
export async function computeCountryStateOwnershipConcentration(
  db: Db,
  countryId: CountryId,
  fxByCurrency?: ReadonlyMap<CurrencyCode, number>
): Promise<number> {
  const sectors = await corporateSectorsCollection(db)
    .find({ countryId })
    .project<{ corporationId: ObjectId; revenue: number }>({ corporationId: 1, revenue: 1 })
    .toArray();
  if (sectors.length === 0) return 0;

  const uniqueCorpIds = Array.from(
    new Map(sectors.map((s) => [s.corporationId.toString(), s.corporationId])).values()
  );
  const [corps, fx] = await Promise.all([
    corporationsCollection(db)
      .find(
        { _id: { $in: uniqueCorpIds } },
        {
          // Revenue attribution only resolves the owner currency and the
          // state owner. Loading the full balance sheet here decoded every
          // corporation's holdings and settlement history once per country.
          projection: {
            _id: 1,
            liquidCurrencyCode: 1,
            countryId: 1,
            countryOwnerId: 1,
          },
        }
      )
      .toArray(),
    fxByCurrency ? Promise.resolve(fxByCurrency) : loadFxRatesByCurrency(db),
  ]);
  const corpById = new Map(corps.map((c) => [c._id.toString(), c]));

  let totalRevenueAnchor = 0;
  let stateRevenueAnchor = 0;
  for (const sector of sectors) {
    const corp = corpById.get(sector.corporationId.toString());
    if (!corp) continue;
    const code = resolveCorpLiquidCurrencyCode(corp);
    const rate = fxRateForCorpFromMap(corp, fx);
    const revenueAnchor = readCorpEconomicAnchor(sector.revenue, code, rate);
    totalRevenueAnchor += revenueAnchor;
    if (corp.countryOwnerId === countryId) stateRevenueAnchor += revenueAnchor;
  }

  return computeStateOwnershipConcentration({ stateRevenueAnchor, totalRevenueAnchor });
}

/** Compute every requested country from one revenue and owner snapshot. */
export async function computeStateOwnershipConcentrations(
  db: Db,
  countryIds: readonly CountryId[],
  fxByCurrency: ReadonlyMap<CurrencyCode, number>
): Promise<Map<CountryId, number>> {
  type RevenueRow = { countryId: CountryId; corporationId: ObjectId; revenue: number };
  const sectorsCollection = corporateSectorsCollection(db);
  const filter = { countryId: { $in: [...countryIds] } };
  const sectors =
    typeof sectorsCollection.aggregate === "function"
      ? await sectorsCollection
          .aggregate<RevenueRow>([
            {
              $match: {
                ...filter,
                $expr: {
                  $and: [
                    { $in: [{ $type: "$revenue" }, ["double", "int", "long"]] },
                    { $gt: ["$revenue", 0] },
                    { $lt: ["$revenue", Infinity] },
                  ],
                },
              },
            },
            {
              $group: {
                _id: { countryId: "$countryId", corporationId: "$corporationId" },
                revenue: { $sum: "$revenue" },
              },
            },
            {
              $project: {
                _id: 0,
                countryId: "$_id.countryId",
                corporationId: "$_id.corporationId",
                revenue: 1,
              },
            },
          ])
          .toArray()
      : (
          await sectorsCollection
            .find(filter)
            .project<RevenueRow>({ countryId: 1, corporationId: 1, revenue: 1 })
            .toArray()
        ).filter((row) => Number.isFinite(row.revenue) && row.revenue > 0);
  const ids = [
    ...new Map(
      sectors.map((sector) => [String(sector.corporationId), sector.corporationId])
    ).values(),
  ];
  const corps = ids.length
    ? await corporationsCollection(db)
        .find(
          { _id: { $in: ids } },
          { projection: { _id: 1, liquidCurrencyCode: 1, countryId: 1, countryOwnerId: 1 } }
        )
        .toArray()
    : [];
  const corpById = new Map(corps.map((corp) => [String(corp._id), corp]));
  const revenueByCountry = new Map<CountryId, { state: number; total: number }>();
  for (const sector of sectors) {
    const corp = corpById.get(String(sector.corporationId));
    if (!corp) continue;
    const code = resolveCorpLiquidCurrencyCode(corp);
    const rate = fxRateForCorpFromMap(corp, fxByCurrency);
    const revenue = readCorpEconomicAnchor(sector.revenue, code, rate);
    const sums = revenueByCountry.get(sector.countryId) ?? { state: 0, total: 0 };
    sums.total += revenue;
    if (corp.countryOwnerId === sector.countryId) sums.state += revenue;
    revenueByCountry.set(sector.countryId, sums);
  }
  return new Map(
    countryIds.map((countryId) => {
      const sums = revenueByCountry.get(countryId) ?? { state: 0, total: 0 };
      return [
        countryId,
        computeStateOwnershipConcentration({
          stateRevenueAnchor: sums.state,
          totalRevenueAnchor: sums.total,
        }),
      ];
    })
  );
}
