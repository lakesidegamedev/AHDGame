/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enProfile from "../../../../../messages/en/profile.json";
import enNav from "../../../../../messages/en/nav.json";
import NppProfilePage from "./page";

const { findNpp, findGameState, findCandidates, findEndorsements, findAuth } = vi.hoisted(() => ({
  findNpp: vi.fn(),
  findGameState: vi.fn(),
  findCandidates: vi.fn(),
  findEndorsements: vi.fn(),
  findAuth: vi.fn(),
}));

vi.mock("@/lib/mongodb", () => ({
  getDb: async () => ({ collection: () => ({ findOne: findGameState }) }),
}));
vi.mock("@/lib/auth", () => ({ getAuthUserWithCharacter: findAuth }));
vi.mock("@/lib/db/repositories/npps", () => ({
  nppsCollection: () => ({
    findOne: findNpp,
    find: () => ({ project: () => ({ toArray: async () => [] }) }),
  }),
}));
vi.mock("@/lib/db/repositories/states", () => ({
  statesCollection: () => ({ findOne: async () => null }),
}));
vi.mock("@/lib/db/repositories/politicalParties", () => ({
  politicalPartiesCollection: () => ({
    findOne: async () => null,
    find: () => ({ project: () => ({ toArray: async () => [] }) }),
  }),
}));
vi.mock("@/lib/db/repositories/corporations", () => ({
  corporationsCollection: () => ({ findOne: async () => null }),
}));
vi.mock("@/lib/db/repositories/gameState", () => ({
  gameStateCollection: () => ({ findOne: findGameState }),
}));
vi.mock("@/lib/db/repositories/electionCandidates", () => ({
  electionCandidatesCollection: () => ({
    find: () => ({ project: () => ({ toArray: findCandidates }) }),
  }),
}));
vi.mock("@/lib/db/repositories/nppEndorsements", () => ({
  nppEndorsementsCollection: () => ({
    find: () => ({
      sort: () => ({ limit: () => ({ toArray: findEndorsements }) }),
    }),
  }),
}));
vi.mock("@/lib/db/repositories/elections", () => ({
  electionsCollection: () => ({
    find: () => ({ project: () => ({ toArray: async () => [] }) }),
  }),
}));
vi.mock("@/lib/db/repositories/characters", () => ({
  charactersCollection: () => ({
    find: () => ({ project: () => ({ toArray: async () => [] }) }),
  }),
}));
vi.mock("./NppForecastCard", () => ({ NppForecastCard: () => <div data-testid="votes" /> }));
vi.mock("./NppInteractCard", () => ({ NppInteractCard: () => <div data-testid="interact" /> }));
vi.mock("@/lib/character/financialDisclosures", () => ({
  loadPublicFinancialDisclosures: async () => ({
    subjectKind: "npp",
    subjectId: "npp1",
    currentTurn: 800,
    disclosureDelayTurns: 0,
    disclosedThroughTurn: 800,
    pendingDelayedCount: 0,
    totalDisclosedHoldingsValueAnchor: 0,
    holdings: [],
    trades: [],
    tradeHistorySupported: false,
  }),
}));
vi.mock("@/components/profile/PublicFinancialDisclosuresPanel", () => ({
  PublicFinancialDisclosuresPanel: () => <div data-testid="disclosures" />,
}));

afterEach(() => {
  cleanup();
  findAuth.mockReset();
  findGameState.mockReset();
  findCandidates.mockReset();
  findEndorsements.mockReset();
});

function renderPage(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ ...enProfile, ...enNav }}>
      {ui}
    </NextIntlClientProvider>
  );
}

describe("NppProfilePage", () => {
  it.each([
    [1_500_000, "£1.5M"],
    [-500, "-£500"],
    [0, "£0"],
    [-0.001, "£0"],
    [NaN, "£\u2014"],
    [Infinity, "£\u2014"],
    [-Infinity, "£\u2014"],
  ])("shows campaign funds %s in the NPP's home currency", async (funds, expected) => {
    findAuth.mockResolvedValue(null);
    findGameState.mockResolvedValue({ currentTurn: 800, currentYear: 2035, startingYear: 2019 });
    findCandidates.mockResolvedValue([]);
    findEndorsements.mockResolvedValue([]);
    findNpp.mockResolvedValue({
      _id: "npp1",
      countryId: "UK",
      homeState: "LON",
      name: "Test Politician",
      party: "independent",
      funds,
    });

    renderPage(await NppProfilePage({ params: Promise.resolve({ id: "1" }) }));
    expect(screen.getByText(expected)).toBeTruthy();
  });

  it("shows campaign funds in euros for an Italian NPP in a euro-adopted world", async () => {
    findAuth.mockResolvedValue(null);
    findGameState.mockResolvedValue({
      currentTurn: 800,
      currentYear: 2027,
      startingYear: 2027,
      preset: "2027-default",
    });
    findCandidates.mockResolvedValue([]);
    findEndorsements.mockResolvedValue([]);
    findNpp.mockResolvedValue({
      _id: "npp1",
      countryId: "IT",
      homeState: "LOM",
      name: "Test Politician",
      party: "independent",
      funds: 1_500_000,
    });

    renderPage(await NppProfilePage({ params: Promise.resolve({ id: "1" }) }));
    expect(screen.getByText("€1.5M")).toBeTruthy();
  });

  it("renders disclosures once, omits boilerplate, and formats memory without raw float scores", async () => {
    findAuth.mockResolvedValue(null);
    findGameState.mockResolvedValue({ currentTurn: 800, currentYear: 2035, startingYear: 2019 });
    findCandidates.mockResolvedValue([]);
    findEndorsements.mockResolvedValue([]);
    findNpp.mockResolvedValue({
      _id: "npp1",
      countryId: "US",
      homeState: "CA",
      name: "Elena Vance",
      party: "independent",
      favorability: 64.2,
      politicalInfluence: 38.5,
      funds: 250000,
      donorBaseLevel: 3,
      actionPoints: 40,
      personality: { loyalty: 75, ambition: 62, stubbornness: 30 },
      policies: { economic: -1.5, social: 0.5 },
      politicalMemory: [
        {
          kind: "deal_kept",
          actorKind: "character",
          actorId: "not-an-oid",
          weight: 16,
          turn: 790,
          summary: "Honored regional transit deal",
        },
      ],
    });

    renderPage(await NppProfilePage({ params: Promise.resolve({ id: "1" }) }));

    expect(screen.getAllByTestId("disclosures")).toHaveLength(1);
    expect(screen.queryByText(/AI-controlled figure/)).toBeNull();
    expect(screen.getByText("NPP")).toBeTruthy();
    expect(screen.getAllByText("Honored regional transit deal").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Trusted allies")).toBeTruthy();
    expect(screen.getByText("Positive")).toBeTruthy();
    expect(screen.getByText(/Turn 790 · 10 turns ago/)).toBeTruthy();
    expect(screen.queryByText(/\(T790\)/)).toBeNull();
  });
});
