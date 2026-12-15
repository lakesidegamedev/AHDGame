/** @vitest-environment happy-dom */
import { afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../messages/en/corporations.json";
import { GroupDirections } from "./GroupDirections";
import type { GroupManagementView } from "./useGroupManagement";

const direction = {
  revision: "rev",
  objective: "expansion",
  regions: ["r0"],
  allowInvestment: false,
  setTurn: 12,
  response: "pending",
};
const npp = {
  id: "npp",
  pathId: "900102",
  name: "Steelworks",
  operator: "npp",
  isRoot: false,
  canEdit: false,
  tickerSymbol: "STL",
  parentControl: { votingPercent: 90 },
  direction,
};
const player = {
  id: "player",
  pathId: "900105",
  name: "Logistics",
  operator: "player",
  isRoot: false,
  canEdit: false,
  direction: { ...direction, revision: "player-rev" },
};
const data = {
  canManage: true,
  supplyEngineEnabled: false,
  directionsEnabled: false,
  members: [{ id: "root", name: "Parent", isRoot: true }, npp, player],
  regions: Array.from({ length: 10 }, (_, i) => ({
    id: "r" + i,
    name: "Region " + i,
    countryId: "US",
  })),
} as unknown as GroupManagementView;

function mount(value = data, save = vi.fn().mockResolvedValue(true), busy = false) {
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <GroupDirections data={value} save={save} busy={busy} />
    </NextIntlClientProvider>
  );
  return save;
}

afterEach(cleanup);

describe("Subsidiary direction command roster & slide-over inspector", () => {
  it("saves a primary-only mandate for an NPP subsidiary from the slide-over drawer", async () => {
    const save = mount();
    fireEvent.click(screen.getByRole("button", { name: "Edit direction" }));
    const dialog = screen.getByRole("dialog", { name: "Steelworks" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Primary industry only/i }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save objective" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ primaryIndustryOnly: true }))
    );
  });

  it("shows KPI summary, roster rows, regional tags, capex status, and pending banner", () => {
    mount();
    expect(screen.getByText(/90.0% voting control/)).toBeTruthy();
    expect(screen.getAllByText("Region 0")).toHaveLength(2);
    expect(screen.getByText("Suggestion pending")).toBeTruthy();
    expect(screen.getByText("Capex frozen")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
    expect(screen.getByText(/Subsidiary directions are unavailable/)).toBeTruthy();
  });

  it("keeps directions available when the separate Group Chain is off", () => {
    mount({ ...data, directionsEnabled: true, supplyEngineEnabled: false });
    expect(screen.queryByText(/Subsidiary directions are unavailable/)).toBeNull();
    expect(screen.getByRole("button", { name: "Edit direction" })).toBeTruthy();
  });

  it("edits objective cards and searchable tag-chip regions, validates regional selection, and saves", async () => {
    const save = mount();
    fireEvent.click(screen.getByRole("button", { name: "Edit direction" }));
    const dialog = screen.getByRole("dialog", { name: "Steelworks" });

    fireEvent.click(within(dialog).getByRole("radio", { name: /Develop selected regions/i }));
    // Deselect Region 0 via its chip button inside the region picker.
    const r0Buttons = within(dialog).getAllByRole("button", { name: /US: Region 0/ });
    fireEvent.click(r0Buttons[0]!);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save objective" }));
    expect(within(dialog).getByRole("alert").textContent).toContain("Select at least one");
    expect(save).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByRole("searchbox"), { target: { value: "Region 9" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "US: Region 9" }));
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: /Authorize viable capital investment/i })
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Save objective" }));

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        action: "direction",
        memberId: "npp",
        objective: "regional",
        regions: ["r9"],
        allowInvestment: true,
        primaryIndustryOnly: false,
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("enforces the eight-region limit while allowing deselection", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Edit direction" }));
    const dialog = screen.getByRole("dialog", { name: "Steelworks" });
    for (let i = 1; i < 8; i++) {
      fireEvent.click(within(dialog).getByRole("button", { name: "US: Region " + i }));
    }
    expect(
      (within(dialog).getByRole("button", { name: "US: Region 8" }) as HTMLButtonElement).disabled
    ).toBe(true);
    const r0Buttons = within(dialog).getAllByRole("button", { name: /US: Region 0/ });
    fireEvent.click(r0Buttons[0]!);
    expect(
      (within(dialog).getByRole("button", { name: "US: Region 8" }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("cancels unsaved changes and keeps a rejected save open", async () => {
    const save = mount(data, vi.fn().mockResolvedValue(false));
    fireEvent.click(screen.getByRole("button", { name: "Edit direction" }));
    let dialog = screen.getByRole("dialog", { name: "Steelworks" });
    fireEvent.click(within(dialog).getByRole("radio", { name: /Prioritize profitability/i }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(save).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Edit direction" }));
    dialog = screen.getByRole("dialog", { name: "Steelworks" });
    expect(
      within(dialog)
        .getByRole("radio", { name: /Enter new markets/i })
        .getAttribute("aria-checked")
    ).toBe("true");

    fireEvent.click(within(dialog).getByRole("button", { name: "Save objective" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toContain("Unable to save")
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("shows only the player's own suggestion and uses its revision for voluntary responses", () => {
    const save = mount({
      ...data,
      canManage: false,
      members: [npp, { ...player, canEdit: true }],
    } as unknown as GroupManagementView);
    expect(screen.queryByText("Steelworks")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit suggestion" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Acknowledge" }));
    expect(save).toHaveBeenCalledWith(
      { action: "respond", response: "acknowledged", revision: "player-rev" },
      "player"
    );
  });

  it("keeps player suggestions separate from NPP investment and handles empty access", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Edit suggestion" }));
    const dialog = screen.getByRole("dialog", { name: "Logistics" });
    expect(
      within(dialog).queryByRole("checkbox", { name: /Authorize viable capital investment/i })
    ).toBeNull();
    expect(within(dialog).getByText(/Acknowledging it does not commit output/)).toBeTruthy();

    cleanup();
    mount({ ...data, canManage: false, members: [] } as unknown as GroupManagementView);
    expect(screen.getByText(/There are no subsidiary directions/)).toBeTruthy();
  });

  it("disables actions while saving and labels acknowledged/declined responses", () => {
    mount(
      {
        ...data,
        members: [
          { ...player, canEdit: true, direction: { ...direction, response: "acknowledged" } },
        ],
      } as unknown as GroupManagementView,
      vi.fn(),
      true
    );
    expect(screen.getByText("Suggestion acknowledged")).toBeTruthy();
    for (const b of screen.getAllByRole("button")) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }

    cleanup();
    mount({
      ...data,
      members: [{ ...player, direction: { ...direction, response: "declined" } }],
    } as unknown as GroupManagementView);
    expect(screen.getByText("Suggestion declined")).toBeTruthy();
  });

  it("applies bulk presets, edits grouped permissions, and accepts pay review demands", async () => {
    const richNpp = {
      ...npp,
      ceoName: "Elena Vance",
      ceoLevel: 6,
      ceoSalary: 4000,
      ceoPay: {
        ceoId: "npp-ceo-1",
        appointedTurn: 1,
        nextReviewTurn: 40,
        level: 6,
        demand: { amount: 5200, turn: 40, expiresTurn: 46, level: 6, trailingProfit: 90000 },
      },
      nppLastDecision: {
        turn: 39,
        strategy: "expand",
        summary: "Grew steel plant +1 level",
      },
    };
    const save = mount({
      ...data,
      directionsEnabled: true,
      members: [{ id: "root", name: "Parent", isRoot: true }, richNpp, player],
    } as unknown as GroupManagementView);

    expect(screen.getByText(/Elena Vance/)).toBeTruthy();
    expect(screen.getByText("L6")).toBeTruthy();

    // Select all NPP subs and apply Cash Cow bulk preset.
    fireEvent.click(screen.getByRole("button", { name: "Select all NPP" }));
    fireEvent.click(screen.getByRole("button", { name: "Cash Cow" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "bulkMandate",
          memberIds: ["npp"],
          dividendFloorPct: 50,
        })
      )
    );

    // Open drawer, confirm latest AI turn summary is shown, then open Permissions and apply Freeze growth.
    fireEvent.click(screen.getByRole("button", { name: "Edit direction" }));
    const dialog = screen.getByRole("dialog", { name: "Steelworks" });
    expect(within(dialog).getByText("Grew steel plant +1 level")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("tab", { name: "Permissions" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Freeze growth" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save objective" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "mandate",
          memberId: "npp",
          operatorPolicy: expect.objectContaining({
            actions: expect.objectContaining({ found: "never", grow: "never" }),
          }),
        })
      )
    );

    // Open Pay review directly from row button and accept.
    fireEvent.click(screen.getByRole("button", { name: "Pay review" }));
    const payDialog = screen.getByRole("dialog", { name: "Steelworks" });
    fireEvent.click(within(payDialog).getByRole("button", { name: "Accept" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        action: "ceoPayRespond",
        memberId: "npp",
        decision: "accept",
      })
    );
  });

  it("displays governance grade and alignment, attaches a KPI goal, and sets incentive pay tier", async () => {
    const governedNpp = {
      ...npp,
      ceoName: "Marcus Cole",
      ceoLevel: 7,
      ceoStyle: "innovator",
      ceoSalary: 6200,
      ceoAlignment: 84,
      ceoAlignmentBand: "aligned",
      ceoFrictionOverheadPp: 0,
      ceoCompensationTier: "market",
      governanceGrade: "A",
      mandateFit: "aligned",
      ceoKpisMet: 2,
      ceoKpisMissed: 0,
    };
    const save = mount({
      ...data,
      directionsEnabled: true,
      members: [{ id: "root", name: "Parent", isRoot: true }, governedNpp],
    } as unknown as GroupManagementView);

    expect(screen.getByText("Gov A")).toBeTruthy();
    expect(screen.getByText("Aligned 84")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit direction" }));
    const dialog = screen.getByRole("dialog", { name: "Steelworks" });
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: /Attach measurable KPI target/i })
    );
    const marginInput = within(dialog).getByLabelText("Target margin (%)") as HTMLInputElement;
    expect(marginInput.max).toBe("100");
    fireEvent.change(marginInput, { target: { value: "500" } });
    expect(marginInput.validity.rangeOverflow).toBe(true);
    fireEvent.change(marginInput, { target: { value: "22" } });
    expect(marginInput.validity.valid).toBe(true);
    fireEvent.click(within(dialog).getByRole("radio", { name: /Incentive \(1.25x\)/i }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save objective" }));

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "mandate",
          memberId: "npp",
          direction: expect.objectContaining({
            kpi: expect.objectContaining({ kind: "margin", targetValue: 22, durationTurns: 24 }),
          }),
          operatorPolicy: expect.objectContaining({
            compensationTier: "incentive",
          }),
        })
      )
    );
  });

  it("opens the Executive tab with full NPP CEO stats, personality, next-tier gates, and profile link", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, json: async () => ({ candidates: [] }) } as Response);
    const richExec = {
      ...npp,
      ceoId: "npp-id-77",
      ceoSequentialId: 4077,
      ceoName: "Marcus Cole",
      ceoLevel: 7,
      ceoStyle: "innovator",
      ceoLane: "manufacturing",
      ceoLaneTurns: 240,
      ceoLaneRelMarginPp: 5.4,
      ceoPersonality: { loyalty: 74, ambition: 82, stubbornness: 41 },
      ceoTrackRecord: [
        {
          lane: "manufacturing",
          level: 7,
          turns: 240,
          relMarginPp: 5.4,
          kpisMet: 3,
          kpisMissed: 0,
        },
      ],
      ceoStats: {
        overheadDiscountPp: 0.6,
        maxOverheadDiscountPct: 60,
        frictionOverheadPp: 0,
        pricingSpeedPct: 83,
        logisticsHeadroom: 1,
        reinvestMult: 1.17,
        strategyCadenceDelta: -2,
        trackRecordSpeedMult: 1.25,
        profitShareCapPct: 11,
        payDemandMultPct: -10,
        nextGate: {
          nextLevel: 8,
          minTurns: 144,
          minRelMarginPp: 4,
          minKpisMet: null,
          requiresPositiveKpiRatio: false,
        },
      },
      ceoSalary: 6200,
      ceoAlignment: 86,
      ceoAlignmentBand: "aligned",
      ceoFrictionOverheadPp: 0,
      ceoCompensationTier: "incentive",
      governanceGrade: "A",
      mandateFit: "aligned",
      ceoKpisMet: 3,
      ceoKpisMissed: 0,
    };
    mount({
      ...data,
      directionsEnabled: true,
      members: [{ id: "root", name: "Parent", isRoot: true }, richExec],
    } as unknown as GroupManagementView);

    fireEvent.click(screen.getByRole("button", { name: /Marcus Cole/i }));
    const dialog = screen.getByRole("dialog", { name: "Steelworks" });
    await waitFor(() =>
      expect(within(dialog).getByText("Executive stats & active effects")).toBeTruthy()
    );
    expect(within(dialog).getByText("-0.6pp discount")).toBeTruthy();
    expect(within(dialog).getByText("83%")).toBeTruthy();
    expect(within(dialog).getByText("+1 slot ahead")).toBeTruthy();
    expect(within(dialog).getByText("2t faster")).toBeTruthy();
    expect(within(dialog).getByText("1.25x")).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("link", { name: /Full profile/i })
        .getAttribute("href")
    ).toBe("/politicians/npp/4077");
    await waitFor(() => expect(within(dialog).getByText(/No free NPP executives/i)).toBeTruthy());
    fetchSpy.mockRestore();
  });
});
