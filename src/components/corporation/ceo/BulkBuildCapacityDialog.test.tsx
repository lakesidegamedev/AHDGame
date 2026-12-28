// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import BulkBuildCapacityDialog, {
  type BulkBuildRequestFn,
  type BulkBuildRow,
} from "./BulkBuildCapacityDialog";

afterEach(cleanup);

const sectors = [
  {
    _id: "s1",
    stateId: "US-AL",
    stateName: "Alabama",
    countryId: "US",
    sectorType: "energy",
    capacityUnits: 1000,
    producedUnits: 950,
    fillRate: 0.95,
    fillRateBand: "high" as const,
    profit: 500,
  },
  {
    _id: "s2",
    stateId: "US-CA",
    stateName: "California",
    countryId: "US",
    sectorType: "retail",
    capacityUnits: 500,
    producedUnits: 200,
    fillRate: 0.5,
    fillRateBand: "medium" as const,
    profit: -100,
  },
  {
    _id: "s3",
    stateId: "GB-ENG",
    stateName: "England",
    countryId: "GB",
    sectorType: "energy",
    capacityUnits: 1000,
    producedUnits: 1000,
    fillRate: 0,
    fillRateBand: "low" as const,
    ownSiteShare: 1,
    profit: 300,
  },
];

function row(sectorId: string, stateId: string, status: BulkBuildRow["status"], cost: number) {
  return {
    sectorId,
    stateId,
    countryId: "US",
    sectorType: "energy",
    capacityUnits: 1000,
    units: 100,
    costLocal: cost,
    understaffed: false,
    status,
    reason: status === "over_budget" ? "Not enough cash left after the sectors above" : null,
  };
}

it("lets CEO select sectors via filters/checkboxes, quotes exact sectorIds, confirms and builds", async () => {
  const onRequest = vi.fn<BulkBuildRequestFn>(async (body) =>
    body.mode === "preview"
      ? {
          ok: true,
          data: {
            mode: "preview",
            cashLocal: 500,
            readyCount: 1,
            readyCostLocal: 300,
            cashAfterLocal: 200,
            rows: [row("s1", "US-AL", "ready", 300)],
          },
        }
      : {
          ok: true,
          data: {
            mode: "apply",
            builtCount: 1,
            spentLocal: 300,
            cashAfterLocal: 200,
            rows: [row("s1", "US-AL", "built", 300)],
          },
        }
  );
  const onApplied = vi.fn();
  render(
    <BulkBuildCapacityDialog
      open
      onClose={() => {}}
      sectors={sectors}
      homeCountry="US"
      countryLabel={(c) => (c === "US" ? "United States" : "United Kingdom")}
      fmt={(n) => `$${n}`}
      cashLocal={500}
      onRequest={onRequest}
      onApplied={onApplied}
    />
  );

  // Filter to US and toggle Energy chip -> selects Alabama only.
  fireEvent.change(screen.getByLabelText("Country"), { target: { value: "US" } });
  fireEvent.click(screen.getByRole("button", { name: "Energy (1)" }));
  fireEvent.change(screen.getByLabelText("Facilities per sector"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Quote 1 sector" }));

  await waitFor(() => expect(screen.getByText("Will build")).toBeTruthy());
  expect(onRequest).toHaveBeenLastCalledWith({
    countryId: null,
    sectorType: null,
    sectorIds: ["s1"],
    rule: { kind: "facilities", count: 2 },
    mode: "preview",
    overrideOperatingReserve: true,
  });
  expect(screen.getByText("1 of 1 sectors can be built")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Build plants in 1 sector" }));
  expect(screen.getByText("Spend up to $300 building in 1 sector?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Confirm $300" }));

  await waitFor(() => expect(screen.getByText("Built 1 of 1 sectors for $300.")).toBeTruthy());
  expect(onRequest).toHaveBeenLastCalledWith({
    countryId: null,
    sectorType: null,
    sectorIds: ["s1"],
    rule: { kind: "facilities", count: 2 },
    mode: "apply",
    maxTotalLocal: 300,
    overrideOperatingReserve: true,
  });
  expect(onApplied).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Built")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Clear (1)" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retail (1)" }));
  fireEvent.click(screen.getByRole("button", { name: "Quote 1 sector" }));
  await waitFor(() =>
    expect(onRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: "preview",
        sectorIds: ["s2"],
      })
    )
  );
});

it("auto-quotes pre-selected sectors and supports High run preset including 100% internal sites", async () => {
  const onRequest = vi.fn<BulkBuildRequestFn>(async () => ({
    ok: true,
    data: {
      mode: "preview",
      cashLocal: 1000,
      readyCount: 1,
      readyCostLocal: 250,
      cashAfterLocal: 750,
      rows: [row("s3", "GB-ENG", "ready", 250)],
    },
  }));
  render(
    <BulkBuildCapacityDialog
      open
      onClose={() => {}}
      sectors={sectors}
      initialSelectedIds={["s3"]}
      homeCountry="US"
      countryLabel={(c) => c}
      fmt={(n) => `$${n}`}
      cashLocal={1000}
      onRequest={onRequest}
      onApplied={() => {}}
    />
  );

  await waitFor(() => expect(onRequest).toHaveBeenCalledTimes(1));
  expect(onRequest).toHaveBeenCalledWith({
    countryId: null,
    sectorType: null,
    sectorIds: ["s3"],
    rule: { kind: "facilities", count: 1 },
    mode: "preview",
    overrideOperatingReserve: true,
  });

  // High run preset picks both Alabama (95% sold) and England (100% internal).
  fireEvent.click(screen.getByRole("button", { name: /High run/ }));
  // The earlier quote stays on screen until the CEO requotes the new selection.
  expect(screen.getByRole("button", { name: "Requote 2 sectors" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Build plants in/ })).toBeNull();
});

it("drops the quote when the rule changes and shows server errors", async () => {
  const onRequest = vi.fn<BulkBuildRequestFn>(async () => ({
    ok: true,
    data: {
      mode: "preview",
      cashLocal: 100,
      readyCount: 0,
      readyCostLocal: 0,
      cashAfterLocal: 100,
      rows: [row("s1", "US-AL", "over_budget", 300)],
    },
  }));
  render(
    <BulkBuildCapacityDialog
      open
      onClose={() => {}}
      sectors={sectors}
      homeCountry="US"
      countryLabel={(c) => c}
      fmt={(n) => `$${n}`}
      cashLocal={100}
      onRequest={onRequest}
      onApplied={() => {}}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: "All visible (3)" }));
  fireEvent.click(screen.getByRole("button", { name: "Quote 3 sectors" }));
  await waitFor(() => expect(screen.getByText("Not enough cash")).toBeTruthy());
  expect(
    (screen.getByRole("button", { name: "Build plants in 0 sectors" }) as HTMLButtonElement)
      .disabled
  ).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "+ % capacity" }));
  fireEvent.change(screen.getByLabelText("Percent of current capacity"), {
    target: { value: "25" },
  });
  expect(screen.queryByText("Not enough cash")).toBeNull();

  onRequest.mockResolvedValueOnce({ ok: false, error: "Corporation actions are paused" });
  fireEvent.click(screen.getByRole("button", { name: "Quote 3 sectors" }));
  await waitFor(() => expect(screen.getByText("Corporation actions are paused")).toBeTruthy());
  expect(onRequest).toHaveBeenLastCalledWith(
    expect.objectContaining({ rule: { kind: "percent", percent: 25 } })
  );
});

it("keeps the quote visible when a sector is deselected and requotes the new selection", async () => {
  const costOf = (id: string) => (id === "s1" ? 300 : id === "s2" ? 200 : 100);
  const stateOf = (id: string) => (id === "s1" ? "US-AL" : id === "s2" ? "US-CA" : "GB-ENG");
  const onRequest = vi.fn<BulkBuildRequestFn>(async (body) => {
    const ids = body.sectorIds ?? [];
    return {
      ok: true,
      data: {
        mode: "preview",
        cashLocal: 1000,
        readyCount: ids.length,
        readyCostLocal: ids.reduce((sum, id) => sum + costOf(id), 0),
        cashAfterLocal: 1000 - ids.reduce((sum, id) => sum + costOf(id), 0),
        rows: ids.map((id) => row(id, stateOf(id), "ready", costOf(id))),
      },
    };
  });
  render(
    <BulkBuildCapacityDialog
      open
      onClose={() => {}}
      sectors={sectors}
      homeCountry="US"
      countryLabel={(c) => c}
      fmt={(n) => `$${n}`}
      cashLocal={1000}
      onRequest={onRequest}
      onApplied={() => {}}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: "All visible (3)" }));
  fireEvent.click(screen.getByRole("button", { name: "Quote 3 sectors" }));
  await waitFor(() => expect(screen.getByText("3 of 3 sectors can be built")).toBeTruthy());

  // Deselect California: every quoted cost stays visible so the CEO can compare them.
  fireEvent.click(screen.getByLabelText("Select California Retail"));
  expect(screen.getByText("$200")).toBeTruthy();
  expect(screen.getByText("$300")).toBeTruthy();
  expect(screen.queryByText("3 of 3 sectors can be built")).toBeNull();
  expect(screen.queryByRole("button", { name: "Build plants in 3 sectors" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Requote 2 sectors" }));
  await waitFor(() =>
    expect(onRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: "preview", sectorIds: ["s3", "s1"] })
    )
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Build plants in 2 sectors" })).toBeTruthy()
  );
});

it("warns how much of next turn's run the build would cut before the confirm button", async () => {
  const onRequest = vi.fn<BulkBuildRequestFn>(async () => ({
    ok: true,
    data: {
      mode: "preview",
      cashLocal: 500,
      readyCount: 1,
      readyCostLocal: 450,
      cashAfterLocal: 50,
      runCutPercent: 26,
      rows: [row("s1", "US-AL", "ready", 450)],
    },
  }));
  render(
    <BulkBuildCapacityDialog
      open
      onClose={() => {}}
      sectors={sectors}
      initialSelectedIds={["s1"]}
      homeCountry="US"
      countryLabel={(c) => c}
      fmt={(n) => `$${n}`}
      cashLocal={500}
      onRequest={onRequest}
      onApplied={() => {}}
    />
  );
  await waitFor(() =>
    expect(
      screen.getByText("After this build your cash is $50; next turn's run would be cut about 26%.")
    ).toBeTruthy()
  );
});

it.each(["-5", "1.5", "1e2", "99999999999999999999"])(
  "keeps invalid facilities %s without changing the build request",
  (raw) => {
    const onRequest = vi.fn<BulkBuildRequestFn>();
    render(
      <BulkBuildCapacityDialog
        open
        onClose={() => {}}
        sectors={sectors}
        homeCountry="US"
        countryLabel={(c) => c}
        fmt={(n) => String(n)}
        cashLocal={10000}
        onRequest={onRequest}
        onApplied={() => {}}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "All visible (3)" }));
    const input = screen.getByLabelText("Facilities per sector");
    fireEvent.change(input, { target: { value: raw } });
    expect(input).toHaveProperty("value", raw);
    expect(
      (screen.getByRole("button", { name: "Quote 3 sectors" }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Quote 3 sectors" }));
    expect(onRequest).not.toHaveBeenCalled();
  }
);

it("quotes large facility counts and percentages above 100% without arbitrary caps", async () => {
  const onRequest = vi.fn<BulkBuildRequestFn>(async () => ({
    ok: true,
    data: {
      mode: "preview",
      cashLocal: 1e12,
      readyCount: 3,
      readyCostLocal: 1000,
      cashAfterLocal: 1e12 - 1000,
      rows: [
        row("s1", "US-AL", "ready", 300),
        row("s2", "US-CA", "ready", 300),
        row("s3", "GB-ENG", "ready", 400),
      ],
    },
  }));
  render(
    <BulkBuildCapacityDialog
      open
      onClose={() => {}}
      sectors={sectors}
      homeCountry="US"
      countryLabel={(c) => c}
      fmt={(n) => `$${n}`}
      cashLocal={1e12}
      onRequest={onRequest}
      onApplied={() => {}}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: "All visible (3)" }));
  fireEvent.change(screen.getByLabelText("Facilities per sector"), {
    target: { value: "500000" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Quote 3 sectors" }));
  await waitFor(() => expect(onRequest).toHaveBeenCalledTimes(1));
  expect(onRequest).toHaveBeenLastCalledWith(
    expect.objectContaining({ rule: { kind: "facilities", count: 500_000 } })
  );

  fireEvent.click(screen.getByRole("button", { name: "+ % capacity" }));
  fireEvent.change(screen.getByLabelText("Percent of current capacity"), {
    target: { value: "200" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Quote 3 sectors" }));
  await waitFor(() => expect(onRequest).toHaveBeenCalledTimes(2));
  expect(onRequest).toHaveBeenLastCalledWith(
    expect.objectContaining({ rule: { kind: "percent", percent: 200 } })
  );
});

it("shows a forecast reason per sector when the sector has no result to project from", async () => {
  const { rowForecast } = await import("./BulkBuildCapacityDialog");
  expect(rowForecast(null, 100)).toEqual({ kind: "none", reason: "Forecast unavailable" });
  const idle = { capacityUnits: 0, mothballed: false } as never;
  expect(rowForecast(idle, 100)).toEqual({
    kind: "none",
    reason: "No forecast yet: no plants running here",
  });
});
