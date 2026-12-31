// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SectorStrategyPanel } from "./SectorStrategyPanel";

vi.mock("@/hooks/useWorldFlags", () => ({
  useWorldFlags: () => ({
    preset: "2027-default",
    strategyRecipe: {
      currentTurn: 1029,
      consumerShare: 1,
      rebalanceShare: 1,
      hardwareInputReliefStartTurn: 1,
    },
  }),
}));

afterEach(cleanup);

describe("SectorStrategyPanel", () => {
  it("lists every ingredient, not only the five largest", () => {
    render(
      <SectorStrategyPanel
        sectorType="manufacturing"
        sectors={[]}
        isCeo
        corpId="corp"
        mediaOperatingModelsEnabled={false}
      />
    );
    const consumes = screen.getByText("Consumes").closest("table");
    expect(consumes?.querySelectorAll("tbody tr").length).toBeGreaterThan(5);
  });
});
