/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupplyDocketView } from "@/lib/appropriations/docketView";
import { buildSupplyStatement } from "@/lib/appropriations/rules/statement";
import { US_APPROPRIATIONS } from "@/lib/appropriations/rules/usAppropriations";
import { SupplyForm } from "./SupplyDocket";

const testStatement = buildSupplyStatement({
  book: {
    basis: "national-budget",
    baselineTotal: 1100,
    lines: [
      {
        id: "grants",
        programId: "grant",
        title: "Research grants",
        category: "Research",
        kind: "annual",
        source: "program",
        baselineAnnual: 100,
        fixed: false,
      },
      {
        id: "pensions",
        programId: "benefit",
        title: "Pensions",
        category: "Benefits",
        kind: "standing",
        source: "program",
        baselineAnnual: 1000,
        fixed: true,
      },
    ],
  },
  state: {
    revision: 1,
    grants: [
      {
        billId: "prior",
        kind: "annual",
        periodStart: 48,
        effectiveTurn: 48,
        through: 95,
        lines: [{ programId: "grant", percent: 80 }],
      },
    ],
  },
  currencyCode: "USD",
  fiscalYear: 2027,
  turn: 50,
  startTurn: 1,
  fiscalStart: 48,
});

const view: SupplyDocketView = {
  scopeName: "United States",
  turn: 50,
  sponsors: [{ chamber: "house", label: "House", viaParty: false }],
  docket: {
    status: "funded",
    statement: testStatement,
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
    fireEvent.change(screen.getByLabelText("Find a program or category"), {
      target: { value: "Pensions" },
    });
    expect(
      fireEvent.keyDown(screen.getByLabelText("Find a program or category"), { key: "Enter" })
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Proposed rate for Research grants")).toBeNull();
    expect(screen.getByText("$1,000", { selector: "dd" })).toBeTruthy();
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
            statement: {
              ...testStatement,
              currentTotal: 1000,
              lines: testStatement.lines.map((line) =>
                line.programId === "grant" ? { ...line, currentAnnual: 0, currentPercent: 0 } : line
              ),
            },
          },
        }}
      />
    );
    const amount = screen.getByLabelText("Proposed rate for Research grants") as HTMLInputElement;
    expect(amount.value).toBe("80");
    expect(screen.getByText("0% active")).toBeTruthy();
    expect(screen.getByText("+$80", { selector: "dd" })).toBeTruthy();
    expect(
      screen.getByText("Change from renewing existing rates").nextElementSibling?.textContent
    ).toBe("$0");
    fireEvent.change(amount, { target: { value: "125" } });
    expect(screen.getByText("Change from in force").nextElementSibling?.textContent).toBe("+$125");
    expect(
      screen.getByText("Change from renewing existing rates").nextElementSibling?.textContent
    ).toBe("+$45");
    expect(screen.getByText("+$45 vs renewal")).toBeTruthy();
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

  it("rejects an out-of-range edit even after the program is hidden by search", () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    render(<SupplyForm countryId="US" view={view} />);
    fireEvent.change(screen.getByLabelText("Proposed rate for Research grants"), {
      target: { value: "201" },
    });
    fireEvent.change(screen.getByLabelText("Find a program or category"), {
      target: { value: "Pensions" },
    });
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    expect(screen.getByRole("alert").textContent).toContain("Research grants");
    expect(send).not.toHaveBeenCalled();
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

describe("US federal appropriations bills", () => {
  const programs = [
    {
      programId: "us.sec.agriculturalParity",
      title: "Agricultural support",
      annual: 100,
      protected: false,
    },
    {
      programId: "us.health.outcomes.primary",
      title: "Hospital research",
      annual: 200,
      protected: false,
    },
    {
      programId: "us.sec.medicalResearchInstitutes",
      title: "Research institutes",
      annual: 60,
      protected: false,
    },
    { programId: "benefit", title: "Protected pension", annual: 1000, protected: true },
  ];
  const federalView: SupplyDocketView = {
    ...view,
    docket: {
      ...view.docket,
      status: "partial",
      fundedThrough: null,
      packages: US_APPROPRIATIONS.map((bill) => ({
        ...bill,
        status: bill.id === "agriculture" ? "funded" : "shutdown",
        fundedThrough: bill.id === "agriculture" ? 95 : null,
      })),
      programs: programs.map(({ programId, title, protected: standing }) => ({
        programId,
        title,
        protected: standing,
        percent: 100,
        currentPeriodPercent: 100,
        nextPeriodPercent: 100,
      })),
      statement: buildSupplyStatement({
        book: {
          basis: "national-budget",
          baselineTotal: 1360,
          lines: programs.map((program) => ({
            id: program.programId,
            programId: program.programId,
            title: program.title,
            category: "Programs",
            kind: program.protected ? "standing" : "annual",
            source: "program",
            baselineAnnual: program.annual,
            fixed: program.protected,
          })),
        },
        currencyCode: "USD",
        fiscalYear: 2027,
        turn: 50,
        startTurn: 1,
        fiscalStart: 48,
      }),
    },
  };

  it("balances the selected bill, retains separate drafts, and files only the chosen bill", async () => {
    const send = vi.fn().mockResolvedValue(Response.json({ billId: "labor-bill" }));
    vi.stubGlobal("fetch", send);
    render(<SupplyForm countryId="US" view={federalView} />);
    expect(screen.getByRole("heading", { name: "Partial government shutdown" })).toBeTruthy();
    const choose = screen.getByLabelText("Appropriations bill") as HTMLSelectElement;
    expect(choose.options).toHaveLength(12);
    fireEvent.change(choose, { target: { value: "agriculture" } });
    fireEvent.change(screen.getByLabelText("Proposed rate for Agricultural support"), {
      target: { value: "75" },
    });
    fireEvent.change(choose, { target: { value: "labor-hhs-education" } });
    expect(screen.queryByText("Agricultural support")).toBeNull();
    expect(screen.queryByText("Protected pension")).toBeNull();
    fireEvent.change(screen.getByLabelText("Proposed rate for Hospital research"), {
      target: { value: "125" },
    });
    const rows = screen
      .getAllByRole("rowheader")
      .filter((heading) => heading.getAttribute("scope") === "row");
    const proposedRows = rows.map((heading) => {
      const cell = heading.closest("tr")!.querySelectorAll("td")[1];
      return Number(cell.textContent!.match(/\$([\d,.]+)/)![1].replaceAll(",", ""));
    });
    expect(proposedRows).toEqual([250, 60]);
    const proposed = screen.getByText("Proposed", { selector: "dt" }).nextElementSibling;
    expect(proposed?.textContent).toBe(`$${proposedRows.reduce((sum, amount) => sum + amount, 0)}`);
    fireEvent.click(screen.getByRole("button", { name: "View full federal budget" }));
    expect(screen.getByText("Protected pension")).toBeTruthy();
    expect(
      screen.getByText("Budget baseline", { selector: "dt" }).nextElementSibling?.textContent
    ).toBe("$1,360");
    const ledgerGroups = Array.from(
      screen.getByRole("table").querySelectorAll('th[scope="rowgroup"]')
    );
    expect(ledgerGroups).toHaveLength(13);
    expect(ledgerGroups[12].textContent).toContain("Standing and separately funded spending");
    const fundedGroups = ledgerGroups.map((heading) =>
      Number(
        heading
          .closest("tr")!
          .querySelector("td")!
          .textContent!.match(/\$([\d,.]+)/)![1]
          .replaceAll(",", "")
      )
    );
    expect(screen.getByText("In force", { selector: "dt" }).nextElementSibling?.textContent).toBe(
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 0,
      }).format(fundedGroups.reduce((a, b) => a + b, 0))
    );
    expect(screen.queryByRole("spinbutton")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Return to selected bill" }));
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    await screen.findByRole("link", { name: "View the bill and vote" });
    const posted = JSON.parse(send.mock.calls[0][1].body);
    expect(posted.title).toContain("Labor, Health and Human Services, Education");
    expect(posted.supplyPlan).toEqual({
      packageId: "labor-hhs-education",
      kind: "annual",
      periodStart: 48,
      lines: [{ programId: "us.health.outcomes.primary", percent: 125 }],
    });
    fireEvent.click(screen.getByRole("button", { name: "Draft another appropriations bill" }));
    fireEvent.change(screen.getByLabelText("Appropriations bill"), {
      target: { value: "agriculture" },
    });
    expect(
      (screen.getByLabelText("Proposed rate for Agricultural support") as HTMLInputElement).value
    ).toBe("75");
  });

  it("files a separate continuing resolution for a bill with no booked programs", async () => {
    const send = vi.fn().mockResolvedValue(Response.json({ billId: "temporary-bill" }));
    vi.stubGlobal("fetch", send);
    render(<SupplyForm countryId="US" view={federalView} />);
    fireEvent.change(screen.getByLabelText("Appropriations bill"), {
      target: { value: "legislative-branch" },
    });
    expect(
      screen.getByText("This budget records no annual spending lines for this bill.")
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Measure"), { target: { value: "continuation" } });
    fireEvent.click(screen.getByRole("button", { name: "File funding bill" }));
    await screen.findByRole("link", { name: "View the bill and vote" });
    const posted = JSON.parse(send.mock.calls[0][1].body);
    expect(posted.title).toContain("Legislative Branch Continuing Resolution");
    expect(posted.supplyPlan).toEqual({
      packageId: "legislative-branch",
      periodStart: 48,
      kind: "continuation",
      lines: [],
    });
  });
});
