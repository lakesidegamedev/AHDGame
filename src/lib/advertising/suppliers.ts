/**
 * Media corporations a buyer can pick from when proposing coverage
 * advertising. Only corporations with a human CEO who can answer a proposal
 * are listed, so a buyer never sends an offer nobody can accept.
 */
import type { Db, ObjectId } from "mongodb";
import { TURNS_PER_DAY } from "@/lib/constants/corporations";
import {
  effectiveMediaOperatingModelId,
  getMediaOperatingModel,
} from "@/lib/mediaOperatingModels/catalog";
import {
  loadFxRatesByCurrency,
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import type { Corporation } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import type { Document } from "mongodb";

export interface AdvertisingSupplierOption {
  id: string;
  name: string;
  ticker?: string;
  mediaSectorCount: number;
  stateCount: number;
  models: string[];
  /** Public editorial position, when the publisher has set one. */
  editorialStance?: { economic: number; social: number };
}

export interface AdvertisingSupplierList {
  /** The buyer's marketing budget per turn in anchor currency, for previews. */
  buyerMarketingPerTurnAnchor: number;
  liquidCurrencyCode: string | null;
  suppliers: AdvertisingSupplierOption[];
}

export interface AdvertisingMediaSectorModelCounts {
  withModel: number;
  withoutModel: number;
}

/** Count this corporation's media sectors by their resolved advertising model. */
export async function countAdvertisingMediaSectorModels(
  db: Db,
  corporationId: ObjectId,
  year: number | null | undefined
): Promise<AdvertisingMediaSectorModelCounts> {
  const sectors = await corporateSectorsCollection<Document>(db)
    .find({ corporationId, sectorType: "media" } as never)
    .project<{ strategyId?: string | null }>({ strategyId: 1 })
    .toArray();
  return sectors.reduce<AdvertisingMediaSectorModelCounts>(
    (counts, sector) => {
      if (effectiveMediaOperatingModelId(sector.strategyId, "media", year)) counts.withModel += 1;
      else counts.withoutModel += 1;
      return counts;
    },
    { withModel: 0, withoutModel: 0 }
  );
}

export async function listAdvertisingSuppliers(
  db: Db,
  buyer: Corporation,
  year: number | null | undefined
): Promise<AdvertisingSupplierList> {
  const groups = await corporateSectorsCollection<Document>(db)
    .aggregate<{
      _id: unknown;
      sectors: number;
      states: string[];
      strategies: Array<string | null | undefined>;
    }>([
      { $match: { sectorType: "media", corporationId: { $ne: buyer._id } } },
      {
        $group: {
          _id: "$corporationId",
          sectors: { $sum: 1 },
          states: { $addToSet: "$stateId" },
          // $addToSet skips a missing field, so map it to null: a sector with no
          // strategy is the implicit newspaper model and must still count.
          strategies: { $addToSet: { $ifNull: ["$strategyId", null] } },
        },
      },
    ])
    .toArray();
  const ids = groups.map((group) => group._id);
  const corps = ids.length
    ? await corporationsCollection(db)
        .find({
          _id: { $in: ids as never[] },
          ceoVacant: { $ne: true },
          ceoType: { $ne: "npp" },
          userId: { $exists: true },
        })
        .project<{
          _id: { toString(): string };
          name: string;
          ticker?: string | null;
          editorialStance?: { economic: number; social: number };
        }>({
          name: 1,
          ticker: 1,
          editorialStance: 1,
        })
        .toArray()
    : [];
  const corpById = new Map(corps.map((corp) => [corp._id.toString(), corp]));
  const suppliers: AdvertisingSupplierOption[] = [];
  for (const group of groups) {
    const corp = corpById.get(String(group._id));
    if (!corp) continue;
    const models = [
      ...new Set(
        group.strategies.flatMap((strategyId) => {
          const modelId = effectiveMediaOperatingModelId(strategyId, "media", year);
          const model = modelId ? getMediaOperatingModel(modelId) : undefined;
          return model ? [model.name] : [];
        })
      ),
    ];
    if (models.length === 0) continue;
    suppliers.push({
      id: corp._id.toString(),
      name: corp.name,
      ...(corp.ticker ? { ticker: corp.ticker } : {}),
      mediaSectorCount: group.sectors,
      stateCount: group.states.length,
      models,
      ...(corp.editorialStance ? { editorialStance: corp.editorialStance } : {}),
    });
  }
  suppliers.sort(
    (a, b) =>
      b.stateCount - a.stateCount ||
      b.mediaSectorCount - a.mediaSectorCount ||
      a.name.localeCompare(b.name)
  );

  const fx = await loadFxRatesByCurrency(db);
  const code = resolveCorpLiquidCurrencyCode(buyer);
  const perDay =
    code && typeof buyer.marketingBudget === "number" && buyer.marketingBudget > 0
      ? readCorpEconomicAnchor(buyer.marketingBudget, code, fxRateForCorpFromMap(buyer, fx))
      : 0;
  return {
    buyerMarketingPerTurnAnchor: perDay / TURNS_PER_DAY,
    liquidCurrencyCode: buyer.liquidCurrencyCode ?? null,
    suppliers: suppliers.slice(0, 60),
  };
}
