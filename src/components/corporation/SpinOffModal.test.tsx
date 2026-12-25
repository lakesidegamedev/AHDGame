// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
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
    stateId: "CA",
    countryId: "US",
    displayName: "North plant",
  },
  {
    _id: "b",
    sectorType: "energy",
    sectorLabel: "Power",
    stateName: "Nevada",
    stateId: "NV",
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
  it("warns that a spin-off starts a 12 turn cooldown before the player commits", () => {
    renderModal();
    expect(screen.getByText("12 turn cooldown", { exact: false })).toBeTruthy();
    const button = screen.getByRole("button", { name: "Spin off" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true); // no name yet, but not because of a cooldown
  });

  it("shows the remaining cooldown and blocks the action", () => {
    renderModal(12);
    expect(screen.getByText("Spin-off is on cooldown for 12 more turns.")).toBeTruthy();
    expect(screen.queryByText("12 turn cooldown", { exact: false })).toBeNull();
    const button = screen.getByRole("button", { name: "Cooldown: 12 turns" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("says turn, not turns, on the last turn of the cooldown", () => {
    renderModal(1);
    expect(screen.getByText("Spin-off is on cooldown for 1 more turn.")).toBeTruthy();
  });

  it("submits optional starting working capital when provided", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, json: async () => ({ newCorporationId: "new" }) } as Response);
    renderModal();
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "Seeded Sub" } });
    fireEvent.change(screen.getByLabelText(/Starting working capital/i), {
      target: { value: "250000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Spin off" }));
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string).startingCashLocal).toBe(250000);
    fetchMock.mockRestore();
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

it("groups by country and state, selects a whole state, and keeps duplicate labels distinct in the summary", () => {
  const repeated = [
    { ...sectors[0], _id: "a", displayName: null },
    { ...sectors[0], _id: "b", displayName: null },
    { ...sectors[0], _id: "c", countryId: "CA", stateId: "other", displayName: "Other site" },
  ];
  render(
    <SpinOffModal corporationId="c1" sectors={repeated} onClose={vi.fn()} onSpunOff={vi.fn()} />
  );
  expect(screen.getByText("Review selected operations (3)").closest("details")?.open).toBe(false);
  fireEvent.click(screen.getByLabelText("Choose locations"));
  expect(screen.getByText(/No operations selected/)).toBeTruthy();
  const us = screen.getByRole("group", { name: "California (US)" });
  const canada = screen.getByRole("group", { name: "California (CA)" });
  fireEvent.click(within(us).getByRole("button", { name: "Select all in California (US)" }));
  expect((within(us).getByLabelText("Power (operation 1)") as HTMLInputElement).checked).toBe(true);
  expect((within(us).getByLabelText("Power (operation 2)") as HTMLInputElement).checked).toBe(true);
  expect((within(canada).getByLabelText("Other site") as HTMLInputElement).checked).toBe(false);
  expect(screen.getByText("California (US): Power (operation 1)")).toBeTruthy();
  expect(screen.getByText("California (US): Power (operation 2)")).toBeTruthy();
  fireEvent.click(within(us).getByRole("button", { name: "Deselect all in California (US)" }));
  expect(screen.getByText(/No operations selected/)).toBeTruthy();
});
it("selects multiple sector types for one subsidiary", async () => {
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue({ ok: true, json: async () => ({ newCorporationId: "new" }) } as Response);
  render(
    <SpinOffModal
      corporationId="c1"
      sectors={[
        ...sectors,
        {
          ...sectors[0],
          _id: "c",
          sectorType: "technology",
          sectorLabel: "Technology",
          displayName: "Tech site",
        },
      ]}
      onClose={vi.fn()}
      onSpunOff={vi.fn()}
    />
  );
  fireEvent.click(screen.getByLabelText("Technology"));
  expect(screen.getByText(/Selected operations: 3/)).toBeTruthy();
  fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "New company" } });
  fireEvent.click(screen.getByRole("button", { name: "Spin off" }));
  expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string).sectorTypes).toEqual([
    "energy",
    "technology",
  ]);
  fetchMock.mockRestore();
});

describe("technology transfer", () => {
  const transferableTech = [
    {
      id: "corp-1979-1",
      name: "Brand Standardization",
      decadeLabel: "1979–1989",
      lane: "generic" as const,
      minimumAnchor: 900_000,
    },
    {
      id: "energy-1979-1",
      name: "Grid Interconnection",
      decadeLabel: "1979–1989",
      lane: "sector" as const,
      minimumAnchor: 500_000,
    },
  ];

  it("sends the parent technology and optional premium on spin-off", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, json: async () => ({ newCorporationId: "new" }) } as Response);
    render(
      <SpinOffModal
        corporationId="c1"
        sectors={sectors}
        parentSectorType="energy"
        transferableTech={transferableTech}
        onClose={vi.fn()}
        onSpunOff={vi.fn()}
      />
    );
    expect(screen.getByText(/\$1400000/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Transfer unlocked technology to the new subsidiary"));
    expect(screen.getByText("2 technologies will transfer")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Optional premium above the minimum/i), {
      target: { value: "250000" },
    });
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "Tech Sub" } });
    fireEvent.click(screen.getByRole("button", { name: "Spin off" }));
    const body = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
    expect(body.transferTechNodeIds).toEqual(["corp-1979-1", "energy-1979-1"]);
    expect(body.techTransferPremiumLocal).toBe(250000);
    fetchMock.mockRestore();
  });

  it("only transfers corporate-lane nodes to a subsidiary of a different sector type", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, json: async () => ({ newCorporationId: "new" }) } as Response);
    render(
      <SpinOffModal
        corporationId="c1"
        sectors={sectors}
        parentSectorType="technology"
        transferableTech={[
          { ...transferableTech[0] },
          { ...transferableTech[1], id: "technology-1979-1" },
        ]}
        onClose={vi.fn()}
        onSpunOff={vi.fn()}
      />
    );
    fireEvent.click(screen.getByLabelText("Transfer unlocked technology to the new subsidiary"));
    expect(screen.getByText("1 technology will transfer")).toBeTruthy();
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "Energy Sub" } });
    fireEvent.click(screen.getByRole("button", { name: "Spin off" }));
    const body = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
    expect(body.transferTechNodeIds).toEqual(["corp-1979-1"]);
    fetchMock.mockRestore();
  });
});
