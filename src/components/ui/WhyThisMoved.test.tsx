/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { WhyThisMoved } from "./WhyThisMoved";

describe("WhyThisMoved", () => {
  const reasons = [
    { label: "Supply shortage", delta: -4.5, detail: "Frontline trucks ran low on fuel." },
    { label: "Air support", delta: 2.0, detail: "Local air cover held steady." },
    { label: "Weather", delta: -1.0, detail: "Heavy rain slowed tanks." },
    { label: "Terrain", delta: -0.5, detail: "Hills favored defenders." },
  ];

  it("shows top 3 biggest drivers by default and reveals all on click", () => {
    render(
      <WhyThisMoved
        title="Why war odds moved"
        summary="Fuel shortages outweighed air cover this turn."
        totalDelta={-4.0}
        unit="%"
        reasons={reasons}
      />
    );
    expect(screen.getByText("-4%")).toBeTruthy();
    expect(screen.getByText("Supply shortage")).toBeTruthy();
    expect(screen.getByText("Air support")).toBeTruthy();
    expect(screen.getByText("Weather")).toBeTruthy();
    expect(screen.queryByText("Terrain")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Show all 4 factors/i }));
    expect(screen.getByText("Terrain")).toBeTruthy();
  });
});
