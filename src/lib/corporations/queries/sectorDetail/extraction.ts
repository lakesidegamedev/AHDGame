import type { Db, WithId } from "mongodb";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { ExtractableResource } from "@/lib/constants/commodities";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { computeResourceOpportunities } from "../extractionOpportunities";
import {
  computeSectorExtractionCapacityContext,
  type PreloadedExtractionConfig,
} from "../sectorDetailExtraction";

export async function loadSectorExtraction(
  db: Db,
  sector: WithId<CorporateSector>,
  sectorType: OperatingSectorType,
  currentTurn: number,
  preloadedGameConfig?: PreloadedExtractionConfig | null
) {
  const capacity = await computeSectorExtractionCapacityContext(
    db,
    sector,
    sectorType,
    currentTurn,
    preloadedGameConfig
  );
  if (sectorType !== "extraction") return { ...capacity, extractionOpportunities: null };

  // Include persisted binding when recommending other sites with room to grow.
  const bindingResources = new Set<ExtractableResource>();
  for (const [resource, mult] of Object.entries(capacity.thisSectorMultipliers)) {
    if (typeof mult === "number" && mult < 0.999) {
      bindingResources.add(resource as ExtractableResource);
    }
  }
  if (sector.capacityBindingResource) {
    bindingResources.add(sector.capacityBindingResource as ExtractableResource);
  }
  const opportunities =
    bindingResources.size > 0
      ? await computeResourceOpportunities(
          db,
          [...bindingResources],
          sector.stateId,
          3,
          currentTurn
        )
      : [];

  return { ...capacity, extractionOpportunities: opportunities.length > 0 ? opportunities : null };
}
