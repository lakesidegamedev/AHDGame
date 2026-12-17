export interface SpawnElectionsResult {
  message: string;
  electionId?: string;
  created?: boolean;
}

export type SpawnElectionsHandler = (
  now: Date,
  currentTurn?: number
) => Promise<SpawnElectionsResult | void>;
