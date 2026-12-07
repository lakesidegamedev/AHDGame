/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupplyDocketView } from "@/lib/appropriations/docketView";
import { SupplyForm } from "./SupplyDocket";

const view: SupplyDocketView = {
  scopeName: "United States",
  turn: 50,
  sponsors: [{ chamber: "house", label: "House", viaParty: false }],
  docket: {
    status: "funded",
    fundedThrough: 95,
    periodStart: 48,
    nextPeriodStart: 96,
    programs: [
      {
        programId: "grant",
        title: "Research grants",
        protected: false,
        percent: 80,
        currentPeriodPercent: 80,
        nextPeriodPercent: 80,
      },
      {
        programId: "benefit",
        title: "Pensions",
        protected: true,
        percent: 100,
        currentPeriodPercent: 100,
        nextPeriodPercent: 100,
      },
    ],
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("legislative funding docket", () => {
  it("files only changed funding lines and links to the chamber vote", async () => {
    const send = vi.fn().mockResolvedValue(Response.json({ billId: "new-bill" }));
    vi.stubGlobal("fetch", send);
    render(<SupplyForm countryId="US" view={view} />);
    expect(screen.queryByRole("spinbutton", { name: /pensions/i })).toBeNull();
    fireEvent.change(screen.getByLabelText("Proposed rate for Research grants"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][0]).toBe("/api/country/us/legislature/bills");
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({
      chamber: "house",
      supplyPlan: { kind: "annual", periodStart: 96, lines: [{ programId: "grant", percent: 0 }] },
    });
    expect(
      (await screen.findByRole("link", { name: "View the bill and vote" })).getAttribute("href")
    ).toBe("/congress/bills/new-bill");
  });

  it("drops annual edits when filing a regional continuation through a party member", async () => {
    const send = vi.fn().mockResolvedValue(Response.json({ billId: "regional" }));
    vi.stubGlobal("fetch", send);
    render(
      <SupplyForm
        countryId="US"
        stateId="TX"
        view={{
          ...view,
          sponsors: [
            {
              chamber: "stateSenate",
              label: "Party legislator",
              viaParty: true,
              usesStateStrength: true,
            },
          ],
        }}
      />
    );
    fireEvent.change(screen.getByLabelText("Proposed rate for Research grants"), {
      target: { value: "120" },
    });
    fireEvent.change(screen.getByLabelText("Measure"), { target: { value: "continuation" } });
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    const link = await screen.findByRole("link", { name: "View the bill and vote" });
    expect(link.getAttribute("href")).toBe("/country/us/region/TX/legislature/bills/regional");
    expect(send.mock.calls[0][0]).toBe("/api/country/us/region/TX/legislature/bills");
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({
      proposeViaPartyNpp: true,
      expectStatePartyStrength: true,
      supplyPlan: { kind: "continuation", periodStart: 96, lines: [] },
    });
  });

  it("shows the last enacted rate as the renewal baseline during a shutdown", async () => {
    const send = vi.fn().mockResolvedValue(Response.json({ billId: "reopened" }));
    vi.stubGlobal("fetch", send);
    render(
      <SupplyForm
        countryId="US"
        view={{
          ...view,
          docket: {
            ...view.docket,
            status: "shutdown",
            fundedThrough: null,
            programs: [{ ...view.docket.programs[0], percent: 0 }],
          },
        }}
      />
    );
    const amount = screen.getByLabelText("Proposed rate for Research grants") as HTMLInputElement;
    expect(amount.value).toBe("80");
    fireEvent.change(amount, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    await screen.findByRole("link", { name: "View the bill and vote" });
    expect(JSON.parse(send.mock.calls[0][1].body).supplyPlan).toEqual({
      kind: "annual",
      periodStart: 48,
      lines: [{ programId: "grant", percent: 0 }],
    });
  });

  it("shows a nonmember public funding status and keeps the filing form seat-gated", () => {
    render(
      <SupplyForm
        countryId="US"
        view={{
          ...view,
          sponsors: [],
          docket: { ...view.docket, status: "shutdown", fundedThrough: null },
        }}
      />
    );
    expect(screen.getByRole("heading", { name: "Government shutdown" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "File funding bill" })).toBeNull();
    expect(screen.getByText("Pensions")).toBeTruthy();
  });

  it("requires a distinct confirmation click when filing would risk an election", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { error: "Election before vote", requiresElectionRiskConfirmation: true },
          { status: 409 }
        )
      )
      .mockResolvedValueOnce(Response.json({ billId: "confirmed" }));
    vi.stubGlobal("fetch", send);
    render(<SupplyForm countryId="US" view={view} />);
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm election risk and file bill" })
    );
    await screen.findByRole("link", { name: "View the bill and vote" });
    expect(JSON.parse(send.mock.calls[0][1].body).confirmElectionRisk).toBeUndefined();
    expect(JSON.parse(send.mock.calls[1][1].body)).toMatchObject({
      confirmElectionRisk: true,
      supplyPlan: { lines: [] },
    });
  });
});
