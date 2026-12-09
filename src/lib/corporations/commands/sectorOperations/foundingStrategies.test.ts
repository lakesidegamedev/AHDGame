import { expect, it, vi } from "vitest";
import { loadFoundingStrategies } from "./foundingStrategies";

vi.mock("@/lib/constants/sectorStrategies", () => ({
  getSectorStrategies: () => [
    { id: "available", name: "Available", description: "", supply: { coal: 1 } },
    { id: "locked", name: "Locked", description: "", supply: { coal: 1 } },
  ],
}));
vi.mock("@/lib/constants/techTree/strategyAvailability", () => ({
  getStrategyAvailability: (_corp: unknown, s: { id: string }) => ({
    locked: s.id === "locked",
    reason: s.id === "locked" ? "Research required" : null,
  }),
}));
vi.mock("@/lib/corporations/techTree/frontierResearch", () => ({
  loadPrerequisiteLaneResearch: vi.fn().mockResolvedValue({}),
  loadSectorFrontierResearch: vi.fn(),
}));
vi.mock("@/lib/corporations/techTree/diffusion", () => ({
  loadStrategyDiffusionWorld: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/corporations/extractionStrategyAvailability", () => ({
  isExtractionStrategyZeroYield: vi.fn(
    (_strategy: unknown, resources: unknown) => resources == null
  ),
}));

it("rejects research-locked and unavailable extraction choices", async () => {
  const db = {
    collection: (name: string) => ({
      findOne: vi.fn().mockResolvedValue(name === "gameConfig" ? {} : { resources: null }),
    }),
  };
  const choices = await loadFoundingStrategies(db as never, {
    corporation: {} as never,
    gameState: null,
    sectorType: "extraction",
    countryId: "US",
    stateId: "CA",
    currentYear: 2027,
  });
  expect(choices).toEqual([
    expect.objectContaining({
      id: "available",
      locked: true,
      reason: "This state has no deposits for that strategy.",
    }),
    expect.objectContaining({ id: "locked", locked: true }),
  ]);
});
