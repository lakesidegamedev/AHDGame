/** Finds seeded sectors whose production line does not exist, so they would never run it. */
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";

export interface SeededLine {
  sectorType: string;
  strategyId: string | null;
  sectors: number;
}

export function unknownProductionLines(lines: readonly SeededLine[]): SeededLine[] {
  const recipes = SECTOR_STRATEGIES as Readonly<Record<string, readonly { id: string }[]>>;
  return lines.filter(
    ({ sectorType, strategyId }) =>
      strategyId !== null && !recipes[sectorType]?.some((recipe) => recipe.id === strategyId)
  );
}
