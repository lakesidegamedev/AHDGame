// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "@/../messages/en/worldConflicts.json";
import LegislatureClient from "./LegislatureClient";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/dynamic", () => ({ default: () => () => <div>Dedicated legislature</div> }));

const legislatureName = "Congress of People's Deputies of the Soviet Union";
const assetId = "force:synthetic-shared-unit";
const fetcher = vi.fn();

beforeEach(() => {
  fetcher.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST")
      return new Response(JSON.stringify({ billId: "synthetic-settlement-bill" }), { status: 201 });
    if (url.includes("/constitution/"))
      return new Response(
        JSON.stringify({
          decisions: [
            {
              kind: "presidency",
              available: false,
              reason: "before-date",
              seatCapacity: 2250,
              proposal: null,
            },
          ],
        })
      );
    return new Response(
      JSON.stringify({
        available: true,
        participants: ["RU", "UA"],
        sharedAssets: [{ assetId, kind: "conventional-force" }],
        proposal: null,
      })
    );
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function show(countryId: "RU" | "CS" = "RU", generic = true) {
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <LegislatureClient
        countryId={countryId}
        legislatureName={legislatureName}
        generic={generic}
      />
    </NextIntlClientProvider>
  );
}

describe("1991 Russian legislature presentation", () => {
  it("introduces the legislature before its institutional decisions without a nested main landmark", async () => {
    show();
    const decisions = await screen.findByRole("heading", {
      name: "Russian institutional decisions",
    });
    const heading = screen.getByRole("heading", { level: 1, name: legislatureName });
    expect(
      heading.compareDocumentPosition(decisions) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.queryByRole("main")).toBeNull();
    expect(screen.getByText(/In the 1991 world/)).toBeTruthy();
    expect(screen.getByText(/Only a seated federal legislator or an administrator/)).toBeTruthy();
  });

  it("labels shared assets for players while retaining their IDs in settlement submissions", async () => {
    show();
    const custody = await screen.findByRole("combobox", {
      name: "Custodian for conventional force 1",
    });
    expect(screen.queryByText(new RegExp(assetId))).toBeNull();
    fireEvent.change(custody, { target: { value: "RU" } });
    fireEvent.click(screen.getByRole("button", { name: "Open settlement vote" }));
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/congress/bills/synthetic-settlement-bill")
    );
    const post = fetcher.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(post![1].body as string)).toEqual({
      revision: 1,
      negotiatedCustodians: { [assetId]: "RU" },
    });
  });

  it("preserves the dedicated legislature in earlier eras", () => {
    show("RU", false);
    expect(screen.getByText("Dedicated legislature")).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("preserves the federation page without adding a nested main landmark", async () => {
    show("CS");
    expect(await screen.findByRole("heading", { level: 1, name: legislatureName })).toBeTruthy();
    expect(screen.queryByText(/In the 1991 world/)).toBeNull();
    expect(screen.queryByRole("main")).toBeNull();
  });

  it("renders the modern Federal Assembly view instead of RUSupremeSovietPage for RU 2027", () => {
    render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        <LegislatureClient
          countryId="RU"
          legislatureName="Federal Assembly"
          generic={false}
          lowerChamberKey="stateDuma"
          ruModernConfig={{
            governmentTypeLabel: "Presidential Federation",
            descriptor:
              "The President governs with a Prime Minister accountable to the 450-seat State Duma.",
            lowerChamber: {
              name: "State Duma",
              seats: 450,
              description: "450 deputies elected for five-year terms.",
            },
            upperChamber: {
              name: "Federation Council",
              seats: 178,
              description: "178 members delegated two per federal subject.",
              elected: false,
            },
          }}
        />
      </NextIntlClientProvider>
    );
    expect(screen.getByRole("heading", { level: 1, name: "Federal Assembly" })).toBeTruthy();
    expect(screen.getByText("State Duma")).toBeTruthy();
    expect(screen.getByText("Federation Council")).toBeTruthy();
    expect(screen.queryByText("Dedicated legislature")).toBeNull();
    expect(document.body.textContent).not.toContain("Supreme Soviet");
    expect(document.body.textContent).not.toContain("Soviet of the Union");
    expect(document.body.textContent).not.toContain("Chairman of the Presidium");
  });
});
