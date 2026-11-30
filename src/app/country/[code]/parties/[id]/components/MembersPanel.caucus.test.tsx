/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MembersPanel } from "./MembersPanel";
import type { PartyData } from "./types";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const party = {
  id: "7",
  countryId: "US",
  members: [
    { id: "player", name: "Player", homeState: "NY", currentOffice: null },
    { id: "npp", name: "NPP Member", homeState: "NY", currentOffice: null, isNPP: true },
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
    render(<MembersPanel party={party} isAuthenticated canViewCaucus />);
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
    render(<MembersPanel party={party} />);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByText("Caucus: Reform")).toBeNull();
  });
});
