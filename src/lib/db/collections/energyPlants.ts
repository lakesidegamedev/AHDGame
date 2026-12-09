import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "../repositories/source";
import type { EnergyPlant } from "@/lib/db/types/energyPlant";

export function getEnergyPlantsCollection<TSchema extends Document = EnergyPlant>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("energyPlants");
}
