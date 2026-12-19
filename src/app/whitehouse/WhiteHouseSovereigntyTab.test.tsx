/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en/nav.json";
import { WhiteHouseSovereigntyTab } from "./WhiteHouseSovereigntyTab";

const dashboard = (canManage = true) => ({
  countryId: "US",
  currentTurn: 100,
  canManage,
  actions: 2,
  government: null,
  regions: [],
  stances: {},
  entries: [
    { regionId: "TX", label: "Texas", memberRegionIds: ["TX"], desire: 40 },
    { regionId: "CA", label: "California", memberRegionIds: ["CA"], desire: 35 },
    {
      regionId: "NE_BLOC",
      label: "New England",
      memberRegionIds: ["ME", "NH", "VT", "MA", "RI", "CT"],
      desire: 30,
    },
  ],
});

function show(countryId = "US") {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <WhiteHouseSovereigntyTab countryId={countryId} />
    </NextIntlClientProvider>
  );
}

describe("WhiteHouse sovereignty tab", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation((_url: unknown, init?: RequestInit) =>
      Promise.resolve(
        new Response(JSON.stringify(init?.method === "POST" ? { ok: true } : dashboard()), {
          status: 200,
        })
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("lists each bid with its desire and changes a stance through the national route", async () => {
    show();
    const texas = (await screen.findByRole("heading", { name: "Texas" })).closest("section")!;
    expect(within(texas).getByText("Sovereignty Desire 40.0")).toBeTruthy();
    const select = within(texas).getByLabelText("Washington stance") as HTMLSelectElement;
    expect(select.value).toBe("anti");
    fireEvent.change(select, { target: { value: "pro" } });
    fireEvent.click(within(texas).getByRole("button", { name: "Change Washington stance" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/country/us/executive/devolution",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ stateId: "TX", policy: "pro" }),
        })
      )
    );
    expect(window.confirm).toHaveBeenCalledWith(
      "Change Washington’s stance on Texas to Autonomist for 2 AP?"
    );
  });

  it("explains a bloc and restricts the control to the sitting president", async () => {
    show();
    const bloc = (await screen.findByRole("heading", { name: "New England" })).closest("section")!;
    expect(within(bloc).getByText("6 states vote together on this bid.")).toBeTruthy();
    cleanup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(dashboard(false))))
    );
    show();
    await screen.findByRole("heading", { name: "Texas" });
    expect(screen.queryByRole("button", { name: "Change Washington stance" })).toBeNull();
    expect(
      screen.getAllByText("Only the sitting President can change Washington’s stance.")
    ).toHaveLength(3);
  });
});
