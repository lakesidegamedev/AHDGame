// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NationalGoalsPanel } from "./NationalGoalsPanel";

afterEach(cleanup);

describe("NationalGoalsPanel", () => {
  it("shows each goal with today's figure, and why the rival and partner were named", () => {
    render(
      <NationalGoalsPanel
        code="fr"
        view={{
          goals: {
            setTurn: 1,
            dueTurn: 97,
            goals: [
              { kind: "partner", start: 0, target: 20 },
              { kind: "jobs", start: 9, target: 7, metTurn: 5 },
            ],
            rival: { countryId: "UK", reason: "Relations are already poor." },
            partner: { countryId: "DE", reason: "It handles 30% of your trade." },
          },
          values: [10, 8],
          rivalName: "United Kingdom",
          partnerName: "Germany",
          currentTurn: 10,
        }}
      />
    );
    const bar = screen.getByRole("progressbar", { name: "Bring relations with Germany to 20" });
    expect(bar.getAttribute("aria-valuenow")).toBe("50");
    expect(screen.getByText(/Reached/)).toBeTruthy();
    expect(screen.getByText("Relations are already poor.")).toBeTruthy();
    expect(screen.getByText("It handles 30% of your trade.")).toBeTruthy();
  });
});
