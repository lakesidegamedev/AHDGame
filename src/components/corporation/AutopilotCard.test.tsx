/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AutopilotCard } from "./AutopilotCard";

vi.mock("./ceo/OperatorPolicyCard", () => ({ OperatorPolicyCard: () => null }));
vi.mock("./ceo/CeoPayCard", () => ({ CeoPayCard: () => null }));

const onRefresh = vi.fn();
const onTabChange = vi.fn();

function renderCard(overrides: Record<string, unknown> = {}) {
  render(
    <AutopilotCard
      corporation={
        {
          ceoVacant: false,
          ceoCharacterId: "human-ceo",
          currentTurn: 120,
          autopilot: null,
          ...overrides,
        } as never
      }
      corpId="446"
      onTabChange={onTabChange}
      onRefresh={onRefresh}
    />
  );
}

describe("AutopilotCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ success: true }) })
    );
  });

  it("shows the named assistant and submits the exact proposed dividend", async () => {
    const proposal = {
      id: "0123456789abcdef01234567",
      kind: "dividends",
      issuedTurn: 110,
      ceoId: "ceo",
      userId: "user",
      fromRate: 5,
      lastChangeMs: null,
      rate: 10,
    };
    renderCard({
      autopilot: {
        enabledTurn: 100,
        advisories: [],
        assistant: {
          name: "Alex Reed",
          trackRecord: { energy: { turns: 24, relMarginPp: 0, lastTurn: 120 } },
        },
        proposals: { dividends: proposal },
      },
    });
    expect(screen.getByText("Alex Reed")).toBeTruthy();
    expect(screen.getByText(/24 turns of operating experience/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/corporations/446/dividends",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ dividendRate: 10, autopilotProposalId: proposal.id }),
        })
      )
    );
  });

  it("submits the exact proposed plant and lets the CEO reject it", async () => {
    const proposal = {
      id: "0123456789abcdef01234567",
      kind: "found",
      issuedTurn: 110,
      ceoId: "ceo",
      userId: "user",
      stateId: "NY",
      countryId: "US",
      sectorType: "energy",
      maxCostLocal: 500,
    };
    renderCard({ autopilot: { enabledTurn: 100, advisories: [], proposals: { found: proposal } } });
    expect(screen.getByText(/Open energy in NY, US/)).toBeTruthy();
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ totalCostLocal: 750, starterUnits: 1, buildTurns: 17 }),
    } as Response);
    fireEvent.click(screen.getByRole("button", { name: "Review quote" }));
    await screen.findByText(/Current quote: 750/);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenLastCalledWith(
        "/api/corporations/446/sectors",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            stateId: "NY",
            sectorType: "energy",
            maximumCostLocal: 750,
            quotedStarterUnits: 1,
            quotedBuildTurns: 17,
            autopilotProposalId: proposal.id,
          }),
        })
      )
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Reject" }).hasAttribute("disabled")).toBe(false)
    );
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/corporations/446/autopilot/proposals",
        expect.objectContaining({
          method: "DELETE",
          body: JSON.stringify({ kind: "found", id: proposal.id }),
        })
      )
    );
  });

  it("switches autopilot on for the CEO", async () => {
    renderCard();
    expect(screen.getByText(/never borrows/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    // Nothing is sent until the owner has read the spending warning.
    expect(
      screen.getByText(/new plants and expansion share one limit: 15% of cash above the reserve/i)
    ).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Turn on autopilot" }));
    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledWith("/api/corporations/446/autopilot", { method: "POST" });
  });

  it("lets the owner back out of the spending warning", () => {
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Turn on" })).toBeTruthy();
  });

  it("shows what autopilot may spend and a way to turn it off while on", async () => {
    renderCard({ autopilot: { enabledTurn: 100, advisories: [] } });
    expect(
      screen.getByText(
        /new plants and expansion share one limit each turn: 15% of cash above the reserve/i
      )
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn off autopilot" }));
    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledWith("/api/corporations/446/autopilot", { method: "DELETE" });
  });

  it("lists what autopilot leaves to the owner, with a way to act on each", () => {
    renderCard({
      autopilot: {
        enabledTurn: 100,
        advisories: [
          { kind: "debt", sinceTurn: 110 },
          { kind: "tech", sinceTurn: 120, subject: "Assembly Robotics" },
        ],
      },
    });
    expect(screen.getByText("Debt is eating the profit")).toBeTruthy();
    expect(screen.getByText("For 10 hours")).toBeTruthy();
    expect(screen.getByText(/You can afford Assembly Robotics/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open bonds" }));
    expect(onTabChange).toHaveBeenCalledWith("credit");
  });

  it("says when nothing needs the owner", () => {
    renderCard({ autopilot: { enabledTurn: 100, advisories: [] } });
    expect(screen.getByText("Nothing needs you right now.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Turn off" })).toBeTruthy();
  });

  it("is hidden while a caretaker runs the corporation", () => {
    const { container } = render(
      <AutopilotCard
        corporation={{ ceoVacant: false, ceoCharacterId: null, currentTurn: 1 } as never}
        corpId="446"
        onTabChange={onTabChange}
      />
    );
    expect(container.innerHTML).toBe("");
  });
});
