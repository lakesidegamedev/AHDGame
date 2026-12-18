/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import NppProfilePage from "./page";

const { findNpp } = vi.hoisted(() => ({ findNpp: vi.fn() }));

vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/auth", () => ({ getAuthUserWithCharacter: async () => null }));
vi.mock("@/lib/db/repositories/npps", () => ({
  nppsCollection: () => ({ findOne: findNpp }),
}));
vi.mock("@/lib/db/repositories/states", () => ({
  statesCollection: () => ({ findOne: async () => null }),
}));
vi.mock("@/lib/db/repositories/corporations", () => ({
  corporationsCollection: () => ({ findOne: async () => null }),
}));
vi.mock("./NppForecastCard", () => ({ NppForecastCard: () => null }));
vi.mock("./NppCapitalPanel", () => ({ NppCapitalPanel: () => null }));
vi.mock("@/lib/character/financialDisclosures", () => ({
  loadPublicFinancialDisclosures: async () => ({
    subjectKind: "npp",
    subjectId: "npp1",
    currentTurn: 0,
    disclosureDelayTurns: 0,
    disclosedThroughTurn: 0,
    pendingDelayedCount: 0,
    totalDisclosedHoldingsValueAnchor: 0,
    holdings: [],
    trades: [],
    tradeHistorySupported: false,
  }),
}));
vi.mock("@/components/profile/PublicFinancialDisclosuresPanel", () => ({
  PublicFinancialDisclosuresPanel: () => null,
}));

it.each([
  [1_500_000, "£1.5M"],
  [-500, "-£500"],
  [0, "£0"],
  [-0.001, "£0"],
  [NaN, "£\u2014"],
  [Infinity, "£\u2014"],
  [-Infinity, "£\u2014"],
])("shows campaign funds %s in the NPP's home currency", async (funds, expected) => {
  findNpp.mockResolvedValue({
    _id: "npp1",
    countryId: "UK",
    homeState: "LON",
    name: "Test Politician",
    party: "independent",
    funds,
  });

  render(await NppProfilePage({ params: Promise.resolve({ id: "1" }) }));
  expect(screen.getByText(expected)).toBeTruthy();
});
