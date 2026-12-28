// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TheaterFrontsPanel, type FrontPlanView } from "./TheaterFrontsPanel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const regions = [
  { id: "A", name: "Alpha" },
  { id: "B", name: "Bravo" },
];
const show = (plan: Partial<FrontPlanView>) =>
  render(
    <TheaterFrontsPanel
      theaterId="1"
      countryCode="us"
      positionId="defense"
      plan={{ regions, generals: [], fronts: [], ...plan }}
    />
  );
const stubFetch = () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ({
    ok: true,
    json: async () => ({}),
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TheaterFrontsPanel", () => {
  it("draws a plan that covers every region", async () => {
    const fetchMock = stubFetch();
    show({});
    fireEvent.click(screen.getByRole("button", { name: "Draw these fronts" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.action).toBe("configure_fronts");
    expect(body.fronts.flatMap((f: { regionIds: string[] }) => f.regionIds)).toEqual(["A", "B"]);
  });

  it("gives a posted general a front and an order", async () => {
    const fetchMock = stubFetch();
    show({
      generals: [{ id: "g1", name: "General One" }],
      fronts: [{ id: "north", name: "North", regionIds: ["A"], weight: 1, orders: {} }],
    });
    fireEvent.change(screen.getByLabelText("Order for General One"), {
      target: { value: "spearhead" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Give order" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toMatchObject({
      action: "assign_front_general",
      frontId: "north",
      generalId: "g1",
      order: "spearhead",
    });
  });
});
