// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "@/../messages/en/parties.json";
import { PublicCaucusesTab } from "./PublicCaucusesTab";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function view(
  members: null | Array<{ id: string; name: string; sequentialId: number | null; isNPP: boolean }>
) {
  const summary = { slug: "reform", name: "Reform", logoUrl: null };
  return {
    caucuses: [summary],
    selected: {
      ...summary,
      description: "Our priorities",
      chairName: "Chair",
      viceChairName: null,
      positions: [],
      counts: { players: 1, npps: 0, total: 1, alignedTotal: 2 },
      members,
    },
  };
}
it("shows description and accurately labeled aggregate to guests without member identities", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => view(null) }));
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <PublicCaucusesTab countryCode="us" partyId="7" selectedSlug="reform" />
    </NextIntlClientProvider>
  );
  expect(await screen.findByText("Our priorities")).toBeTruthy();
  expect(screen.getByText("1 member (1 player, 0 NPPs)")).toBeTruthy();
  expect(screen.getByText("50.0% of 2 visible caucus-aligned party members")).toBeTruthy();
  expect(screen.getByText("Sign in to see the member list.")).toBeTruthy();
});
it("links visible authenticated members to their public profiles", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue({
        ok: true,
        json: async () => view([{ id: "abc", name: "Player", sequentialId: 17, isNPP: false }]),
      })
  );
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <PublicCaucusesTab countryCode="us" partyId="7" selectedSlug="reform" />
    </NextIntlClientProvider>
  );
  expect((await screen.findByRole("link", { name: "Player" })).getAttribute("href")).toBe(
    "/character/17"
  );
});
