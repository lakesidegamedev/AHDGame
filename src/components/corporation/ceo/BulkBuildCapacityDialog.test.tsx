// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import BulkBuildCapacityDialog, {
  type BulkBuildRequestFn,
  type BulkBuildRow,
} from "./BulkBuildCapacityDialog";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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
  });
  expect(screen.getByText("1 of 1 sectors can be built")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Build 1 sector" }));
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
  });

  // High run preset picks both Alabama (95% sold) and England (100% internal).
  fireEvent.click(screen.getByRole("button", { name: /High run/ }));
  expect(screen.getByRole("button", { name: "Quote 2 sectors" })).toBeTruthy();
});

it("ignores a late opening quote after switching regions and quoting the new selection", async () => {
  const opening = Promise.withResolvers<Awaited<ReturnType<BulkBuildRequestFn>>>();
  const onRequest = vi
    .fn<BulkBuildRequestFn>()
    .mockReturnValueOnce(opening.promise)
    .mockResolvedValue({
      ok: true,
      data: {
        mode: "preview",
        readyCount: 1,
        readyCostLocal: 200,
        rows: [row("s2", "US-CA", "ready", 200)],
      },
    });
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
  fireEvent.click(screen.getByLabelText("Select Alabama Energy"));
  fireEvent.click(screen.getByLabelText("Select California Retail"));
  fireEvent.click(screen.getByRole("button", { name: "Quote 1 sector" }));
  await screen.findByText("Will build");
  expect(onRequest.mock.calls[1][0].sectorIds).toEqual(["s2"]);
  await act(async () => {
    opening.resolve({
      ok: true,
      data: {
        mode: "preview",
        readyCount: 0,
        rows: [row("s1", "US-AL", "over_budget", 600)],
      },
    });
  });
  expect(screen.queryByText("Not enough cash")).toBeNull();
  expect(screen.getByRole("button", { name: "Build 1 sector" })).toBeTruthy();
});

it("clears the previous forecast until the new quote's sector data arrives", async () => {
  const next = Promise.withResolvers<Response>();
  const fetchSector = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ plants: { capacityUnits: 0 } }))
    .mockReturnValueOnce(next.promise);
  vi.stubGlobal("fetch", fetchSector);
  const onRequest = vi.fn<BulkBuildRequestFn>().mockResolvedValue({
    ok: true,
    data: { mode: "preview", readyCount: 1, rows: [row("s1", "US-AL", "ready", 200)] },
  });
  render(
    <BulkBuildCapacityDialog
      open
      corpId="example"
      onClose={() => {}}
      sectors={sectors}
      initialSelectedIds={["s1"]}
      homeCountry="US"
      countryLabel={(c) => c}
      fmt={String}
      cashLocal={500}
      onRequest={onRequest}
      onApplied={() => {}}
    />
  );
  await screen.findByText("No forecast yet: no plants running here");
  fireEvent.change(screen.getByLabelText("Facilities per sector"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Quote 1 sector" }));
  await waitFor(() => expect(fetchSector).toHaveBeenCalledTimes(2));
  expect(screen.getByTestId("bulk-forecast-s1").textContent).toBe("Estimating");
  await act(async () => next.resolve(Response.json({ plants: null })));
  expect(screen.getByTestId("bulk-forecast-s1").textContent).toBe("Forecast unavailable");
});

it("drops a stale quote when the selection or rule changes and shows server errors", async () => {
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
    (screen.getByRole("button", { name: "Build 0 sectors" }) as HTMLButtonElement).disabled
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

it.each(["-5", "1.5", "1e2", "9999"])(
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

it("shows a forecast reason per sector when the sector has no result to project from", async () => {
  const { rowForecast } = await import("./BulkBuildCapacityDialog");
  expect(rowForecast(null, 100)).toEqual({ kind: "none", reason: "Forecast unavailable" });
  const idle = { capacityUnits: 0, mothballed: false } as never;
  expect(rowForecast(idle, 100)).toEqual({
    kind: "none",
    reason: "No forecast yet: no plants running here",
  });
});
