// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SpinOffModal } from "./SpinOffModal";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ formatAmount: (n: number) => `$${Math.round(n)}` }),
}));
vi.mock("@/components/PlayerSelector", () => ({
  PlayerSelector: () => <div data-testid="player-selector" />,
}));

const sectors = [
  {
    _id: "a",
    sectorType: "energy",
    sectorLabel: "Power",
    stateName: "California",
    countryId: "US",
    displayName: "North plant",
  },
  {
    _id: "b",
    sectorType: "energy",
    sectorLabel: "Power",
    stateName: "Nevada",
    countryId: "US",
    displayName: "South plant",
  },
] as import("./CorporationPageTypes").SectorDetail[];

function renderModal(cooldownTurnsRemaining?: number) {
  return render(
    <SpinOffModal
      corporationId="c1"
      sectors={sectors}
      cooldownTurnsRemaining={cooldownTurnsRemaining}
      onClose={vi.fn()}
      onSpunOff={vi.fn()}
    />
  );
}

describe("SpinOffModal cooldown", () => {
  it("warns that a spin-off starts a 168 turn cooldown before the player commits", () => {
    renderModal();
    expect(screen.getByText(/168 turn cooldown, about a week/)).toBeTruthy();
    const button = screen.getByRole("button", { name: "Spin off" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true); // no name yet, but not because of a cooldown
  });

  it("shows the remaining cooldown and blocks the action", () => {
    renderModal(42);
    expect(screen.getByText("Spin-off is on cooldown for 42 more turns.")).toBeTruthy();
    expect(screen.queryByText(/168 turn cooldown/)).toBeNull();
    const button = screen.getByRole("button", { name: "Cooldown: 42 turns" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("says turn, not turns, on the last turn of the cooldown", () => {
    renderModal(1);
    expect(screen.getByText("Spin-off is on cooldown for 1 more turn.")).toBeTruthy();
  });
});

describe("location selection", () => {
  it("updates the selection and fee and submits only checked locations", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, json: async () => ({ newCorporationId: "new" }) } as Response);
    renderModal();
    fireEvent.click(screen.getByLabelText("Choose locations"));
    expect(screen.getByText(/Selected operations: 0/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("North plant"));
    expect(screen.getByText(/Selected operations: 1/)).toBeTruthy();
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "New company" } });
    fireEvent.click(screen.getByRole("button", { name: "Spin off" }));
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string).sectorIds).toEqual(["a"]);
    fetchMock.mockRestore();
  });
});
