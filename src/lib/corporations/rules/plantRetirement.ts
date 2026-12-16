import { plantsFromUnitsForSector, plantSizeForSector } from "@/lib/constants/facilityQuantum";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { wholeBuiltPlantCount } from "./plantBuildProgress";

type RetirementSite = Pick<
  CorporateSector,
  "sectorType" | "strategyId" | "capitalStock" | "capacityBookAnchor" | "buildQueue" | "updatedAt"
>;

export interface PlantRetirementQuote {
  snapshot: string;
  installedUnits: number;
  plantUnits: number;
  builtPlants: number;
  bookValueAnchor: number | null;
}

export function plantRetirementQuote(sector: RetirementSite): PlantRetirementQuote | null {
  const installedUnits = sector.capitalStock ?? 0;
  const plantUnits = plantSizeForSector(sector);
  const builtPlants = Math.min(
    plantsFromUnitsForSector(sector, installedUnits),
    wholeBuiltPlantCount(
      Math.round(installedUnits / plantUnits),
      (sector.buildQueue ?? []).map((order) => ({
        unitsOrdered: order.unitsOrdered,
        unitsDelivered: order.unitsDelivered ?? 0,
      })),
      plantUnits
    )
  );
  if (builtPlants < 2) return null;
  const bookValueAnchor = sector.capacityBookAnchor ?? null;
  return {
    snapshot: JSON.stringify([
      installedUnits,
      sector.strategyId ?? null,
      bookValueAnchor,
      sector.updatedAt ?? null,
    ]),
    installedUnits,
    plantUnits,
    builtPlants,
    bookValueAnchor,
  };
}

export function plantRetirementEffect(quote: PlantRetirementQuote, plants: number) {
  if (!Number.isSafeInteger(plants) || plants < 1 || plants >= quote.builtPlants) return null;
  const removedUnits = plants * quote.plantUnits;
  return {
    remainingPlants: quote.builtPlants - plants,
    remainingUnits: quote.installedUnits - removedUnits,
    removedBookValueAnchor:
      quote.bookValueAnchor == null
        ? null
        : (quote.bookValueAnchor * removedUnits) / quote.installedUnits,
  };
}
