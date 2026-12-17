/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "@/../messages/en/parties.json";
import { MembersPanel } from "./MembersPanel";
import type { PartyData } from "../../../../../../lib/parties/dto/partyView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const party = {
  id: "7",
  countryId: "US",
  members: [
    {
      id: "player",
      name: "Player",
      homeState: "NY",
      currentOffice: null,
      economicPosition: 2,
      socialPosition: -1,
    },
    {
      id: "npp",
      name: "NPP Member",
      homeState: "NY",
      currentOffice: null,
      isNPP: true,
      economicPosition: -2,
      socialPosition: 3,
    },
  ],
  campaigners: [],
} as unknown as PartyData;
const affiliations = {
  "character:player": { id: "c", slug: "reform", name: "Reform", color: "#123456" },
  "npp:npp": { id: "c", slug: "reform", name: "Reform", color: "#123456" },
};

describe("party members caucus badges", () => {
  it("loads both player and NPP affiliations for signed-in viewers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ affiliations }) })
    );
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <MembersPanel party={party} isAuthenticated canViewCaucus />
      </NextIntlClientProvider>
    );
    await waitFor(() =>
      expect(screen.getAllByRole("link", { name: "Caucus: Reform" })).toHaveLength(2)
    );
    expect(screen.getAllByRole("link", { name: "Caucus: Reform" })[0].getAttribute("href")).toBe(
      "/country/us/parties/7?tab=caucuses&caucus=reform"
    );
  });
  it("makes no affiliation request for guests", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <MembersPanel party={party} />
      </NextIntlClientProvider>
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByText("Caucus: Reform")).toBeNull();
    expect(screen.queryByRole("option", { name: "Caucus: A to Z" })).toBeNull();
  });
  it("sorts the public player and NPP axes while preserving search and default order", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <MembersPanel party={party} />
      </NextIntlClientProvider>
    );
    const names = () =>
      within(screen.getByRole("table"))
        .getAllByRole("row")
        .slice(1)
        .map((row) => within(row).getAllByRole("link")[0].textContent);
    expect(names()).toEqual(["Player", "NPP Member"]);
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "economic" } });
    expect(names()).toEqual(["NPP Member", "Player"]);
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "social" } });
    expect(names()).toEqual(["Player", "NPP Member"]);
    fireEvent.change(screen.getByPlaceholderText("Search by name…"), { target: { value: "npp" } });
    expect(names()).toEqual(["NPP Member"]);
  });
  it("sorts caucus names only after the authorized response loads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          affiliations: {
            "character:player": { ...affiliations["character:player"], name: "Zeta" },
            "npp:npp": { ...affiliations["npp:npp"], name: "Alpha" },
          },
        }),
      })
    );
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <MembersPanel party={party} isAuthenticated />
      </NextIntlClientProvider>
    );
    await screen.findByText("Caucus: Alpha");
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "caucus" } });
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(within(rows[0]).getByRole("link", { name: "NPP Member" })).toBeTruthy();
    expect(within(rows[1]).getByRole("link", { name: "Player" })).toBeTruthy();
  });
});
