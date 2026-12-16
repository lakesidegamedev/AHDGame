export type WarEntryStake =
  "principal_belligerent" | "collective_defense" | "offensive_coalition" | "discretionary";

export interface WarEntryPoliticalPressure {
  blocRelations: number;
  securityStakes: number;
  readiness: number;
  domesticPolitics: number;
  total: number;
}
