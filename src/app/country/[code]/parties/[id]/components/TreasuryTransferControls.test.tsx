// @vitest-environment happy-dom
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TreasuryTransferControls } from "./TreasuryTransferControls";
import type { PartyData } from "@/lib/parties/dto/partyView";

vi.mock("@/hooks/useWorldFlags", () => ({
  useWorldFlags: () => ({ preset: "2019-default" }),
}));

function makeParty(countryId: string): PartyData {
  return {
    id: 22,
    name: "Test Party",
    countryId,
    treasury: 100_000_000,
    seatedOfficers: 1,
  } as unknown as PartyData;
}

describe("TreasuryTransferControls", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads provinces from /api/country/ca/states for Canada", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          states: [
            { id: "CA_QC", name: "Quebec" },
            { id: "CA_ON", name: "Ontario" },
            { id: "CA_AB", name: "Alberta" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    render(
      <TreasuryTransferControls
        party={makeParty("CA")}
        countryId="CA"
        transferForm={{ state: "", amount: "", transferring: false }}
        sendForm={{ memberId: "", amount: "", sending: false }}
        sortedMembers={[]}
        dispatch={() => {}}
        onTransfer={() => {}}
        onSendToMember={() => {}}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("option", { name: "Ontario" })).toBeTruthy();
    });

    expect(fetchMock).toHaveBeenCalledWith("/api/country/ca/states");
    const select = screen.getByDisplayValue("Select province…");
    const options = Array.from(select.querySelectorAll("option")).map((o) => [
      o.getAttribute("value"),
      o.textContent,
    ]);
    expect(options).toEqual([
      ["", "Select province…"],
      ["CA_AB", "Alberta"],
      ["CA_ON", "Ontario"],
      ["CA_QC", "Quebec"],
    ]);
  });

  it("loads regions from /api/country/de/states for Germany", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          states: [
            { id: "DE_BY", name: "Bavaria" },
            { id: "DE_BE", name: "Berlin" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    render(
      <TreasuryTransferControls
        party={makeParty("DE")}
        countryId="DE"
        transferForm={{ state: "", amount: "", transferring: false }}
        sendForm={{ memberId: "", amount: "", sending: false }}
        sortedMembers={[]}
        dispatch={() => {}}
        onTransfer={() => {}}
        onSendToMember={() => {}}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("option", { name: "Bavaria" })).toBeTruthy();
    });
    expect(screen.getByRole("option", { name: "Berlin" })).toBeTruthy();
  });

  it("keeps static US state fallback when fetch fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("network error"));

    render(
      <TreasuryTransferControls
        party={makeParty("US")}
        countryId="US"
        transferForm={{ state: "", amount: "", transferring: false }}
        sendForm={{ memberId: "", amount: "", sending: false }}
        sortedMembers={[]}
        dispatch={() => {}}
        onTransfer={() => {}}
        onSendToMember={() => {}}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("option", { name: "Alabama" })).toBeTruthy();
    });
    expect(screen.getByRole("option", { name: "California" })).toBeTruthy();
  });
});
