// @vitest-environment happy-dom
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PacsPage from "./PacsClient";
import PacDetailPage from "./[id]/PacDetailClient";
import type { PacGroupDetail, PacListResponse } from "@/components/pacs/types";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function makeDetailFixture(): PacGroupDetail {
  return {
    group: {
      id: "group-1",
      sourceKey: "established:us:national-business-council",
      logoUrl:
        "https://upload.wikimedia.org/wikipedia/commons/c/c2/United_States_Chamber_of_Commerce_logo.svg",
      name: "U.S. Chamber of Commerce",
      kind: "established",
      policyArea: "business",
      description: "Advocates for competitive tax policy.",
      countryId: "US",
      headCharacterId: "char-1",
      headName: "Ben Harrison",
      headHref: "/character/char-1",
      sponsor: null,
      treasury: 184500,
      actionBudget: 34,
      disbursementPct: 0.25,
      scrutiny: 28,
      restricted: false,
      restrictedUntilTurn: null,
      unallocatedReceipts: 12400,
      raceSpend: { "elec-pres": 600 },
      alignedSectorTypes: ["manufacturing", "energy"],
      sponsored: false,
    },
    rules: {
      enabled: true,
      localPerAnchor: 1,
      actionBudgetCap: 50,
      actionBudgetRegenPerTurn: 10,
      minContribution: 100,
      maxContribution: 10000,
      perRaceSpendCap: 2500,
      minSwayOffer: 2000,
      maxSwayOffer: 20000,
      swayActionCost: 1,
      maxSwayOffersPerBill: 3,
      scrutinyPerAdAction: 2,
      scrutinyPerSwayOffer: 10,
      scrutinyThreshold: 60,
      scrutinyRestrictionTurns: 24,
      scrutinyDecayPerTurn: 2,
      corpTargetMax: 5000,
      corpTargetPercentCap: 0.01,
      relationshipMinForOffer: 20,
      headChangeThreshold: 0.5,
      maxDisbursementPct: 1,
    },
    currentTurn: 568,
    viewer: {
      characterId: "char-1",
      isMember: true,
      isHead: true,
      memberOfOtherGroup: null,
      headVotes: { character: "char-1" },
      contribution: { amount: 15000, share: 0.3 },
      corporations: [],
    },
    swayOffers: [
      {
        offerId: "offer-1",
        billId: "bill-1",
        billTitle: "Corporate Tax Modernization Act",
        billStatus: "active",
        targetKind: "character",
        targetId: "leg-1",
        targetName: "Sen. Arthur Pendelton",
        direction: "for",
        mode: "conditional",
        amount: 6000,
        status: "pending",
        createdTurn: 567,
        acceptedTurn: null,
        resolvedTurn: null,
        resolutionNote: null,
      },
    ],
    moneySummary: {
      totalRaised: 50000,
      totalSpent: 600,
      adsSpent: 600,
      lobbyingSpent: 0,
      payoutsPaid: 0,
      pendingOffersTotal: 6000,
    },
    recipients: [
      {
        key: "ad_support:cand-1",
        kind: "candidate",
        id: "cand-1",
        name: "Clara Vance",
        category: "ad_support",
        amount: 600,
        count: 1,
        lastTurn: 566,
        detail: "Support ads",
        billId: null,
      },
    ],
    contributions: [
      {
        kind: "corporation",
        id: "corp-1",
        name: "Ben Harrison Inc",
        amount: 35000,
        share: 0.7,
        lastTurn: 568,
      },
      {
        kind: "character",
        id: "char-1",
        name: "Ben Harrison",
        amount: 15000,
        share: 0.3,
        lastTurn: 566,
      },
    ],
    members: [
      { characterId: "char-1", name: "Ben Harrison", joinedTurn: 520 },
      { characterId: "char-2", name: "Clara Vance", joinedTurn: 524 },
    ],
    ledger: [
      {
        id: "l-1",
        turn: 568,
        createdAt: "2026-12-17T00:00:00Z",
        type: "contribution",
        direction: "credit",
        amount: 2500,
        actorKind: "corporation",
        actorId: "corp-1",
        actorName: "Ben Harrison Inc",
        targetKind: null,
        targetId: null,
        targetName: null,
        billId: null,
        memo: "Recurring corporate lobby contribution",
      },
      {
        id: "l-2",
        turn: 566,
        createdAt: "2026-12-17T00:00:00Z",
        type: "ad_spend",
        direction: "debit",
        amount: 600,
        actorKind: "character",
        actorId: "char-1",
        actorName: "Ben Harrison",
        targetKind: "candidate",
        targetId: "cand-1",
        targetName: "Clara Vance",
        billId: null,
        memo: "Support campaign ad",
      },
    ],
    headVotes: {
      currentHeadCharacterId: "char-1",
      winnerCharacterId: "char-1",
      totalVotingPower: 50000,
      candidates: [
        { candidateCharacterId: "char-1", name: "Ben Harrison", weight: 50000, share: 1 },
      ],
    },
  };
}

describe("Political Groups UI", () => {
  it("renders group detail with local currency, inline leave confirmation, reconciled payout split, presidential ad state picker, and pending sway offers", async () => {
    const detail = makeDetailFixture();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/pacs/group-1") {
        return { ok: true, json: async () => detail };
      }
      if (url === "/api/pacs/group-1/sway/bills") {
        return {
          ok: true,
          json: async () => ({
            bills: [
              {
                billId: "bill-1",
                title: "Corporate Tax Modernization Act",
                status: "active",
                category: "taxes",
                currentChamber: "senate",
                votingEndsOnTurn: 580,
              },
            ],
          }),
        };
      }
      if (url.startsWith("/api/pacs/group-1/sway/options")) {
        return {
          ok: true,
          json: async () => ({
            targets: [
              {
                kind: "character",
                id: "leg-1",
                name: "Sen. Arthur Pendelton",
                party: "Republican",
                officeType: "senate",
                seatsHeld: 1,
                hasVoted: false,
              },
            ],
          }),
        };
      }
      if (url === "/api/pacs/group-1/ads/options") {
        return {
          ok: true,
          json: async () => ({
            candidates: [
              {
                candidateId: "cand-1",
                candidateName: "Clara Vance",
                electionId: "elec-pres",
                electionName: "US President",
                stateId: "IL",
                isPresidential: true,
                isNPP: false,
                spentInRace: 600,
              },
            ],
            states: [
              { id: "IL", name: "Illinois" },
              { id: "OH", name: "Ohio" },
            ],
            perRaceSpendCap: 2500,
          }),
        };
      }
      if (url.startsWith("/api/pacs/group-1/ads/quote")) {
        return {
          ok: true,
          json: async () => ({
            enabled: true,
            actionCost: 1,
            targets: [
              {
                dimension: "income",
                bucket: "middle",
                label: "Middle income",
                dimLabel: "Income",
                cost: 420,
                maxCount: 5,
                available: true,
              },
            ],
            raceSpend: { cap: 2500, spent: 600, remaining: 1900 },
          }),
        };
      }
      return { ok: true, json: async () => ({ success: true }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    const params = Promise.resolve({ id: "group-1" });
    await act(async () => {
      render(
        <Suspense fallback={<div>Loading</div>}>
          <PacDetailPage params={params} />
        </Suspense>
      );
    });

    await waitFor(() => expect(screen.getByText("U.S. Chamber of Commerce")).toBeTruthy());

    // Local currency formatting and explicit control/spending summary on the hero strip
    expect(screen.getByText("$185K")).toBeTruthy();
    expect(screen.getAllByText("$50,000 total", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getByText("Who gets the money & how much")).toBeTruthy();
    expect(screen.getByText("Who controls this group")).toBeTruthy();
    expect(screen.getAllByText("Clara Vance").length).toBeGreaterThan(0);

    // Inline confirmation before leaving group shows exact forfeited amount & share
    fireEvent.click(screen.getByRole("button", { name: "Leave group" }));
    expect(screen.getByText(/Forfeits \$15,000 \(30\.0%\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // Switch to Leader desk: check action points/scrutiny strip and reconciled payout split ($3,100 + $9,300 = $12,400)
    fireEvent.click(screen.getByRole("button", { name: "Leader desk" }));
    await waitFor(() => expect(screen.getByText("Member payout share")).toBeTruthy());
    expect(screen.getByText("34 / 50")).toBeTruthy();
    expect(screen.getByText("$3,100")).toBeTruthy();
    expect(screen.getByText("$9,300")).toBeTruthy();

    // Presidential ad candidate renders state selector and auto-quotes without extra button click
    await waitFor(() => expect(screen.getByLabelText("Target state / region")).toBeTruthy());
    await waitFor(() => expect(screen.getByText(/\$1,900 of \$2,500/)).toBeTruthy());

    // Pending player sway offer is visible in the Active & recent lobby offers table
    expect(screen.getByText("Active & recent lobby offers")).toBeTruthy();
    expect(screen.getAllByText("Waiting for response").length).toBeGreaterThan(0);

    // Switch to Public ledger and filter by Ads
    fireEvent.click(screen.getByRole("button", { name: /Public ledger/ }));
    expect(screen.getAllByText("+$2,500").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /Ads \(1\)/ }));
    expect(screen.queryByText("+$2,500")).toBeNull();
    expect(screen.getAllByText("-$600").length).toBeGreaterThan(0);
  });

  it("renders compact directory table and warns when founding while already in a group", async () => {
    const listResponse: PacListResponse = {
      countryId: "US",
      viewerCharacterId: "char-1",
      viewerGroupId: "group-1",
      groups: [
        {
          id: "group-1",
          sourceKey: "established:us:national-business-council",
          logoUrl:
            "https://upload.wikimedia.org/wikipedia/commons/c/c2/United_States_Chamber_of_Commerce_logo.svg",
          name: "U.S. Chamber of Commerce",
          kind: "established",
          policyArea: "business",
          description: null,
          countryId: "US",
          treasury: 184500,
          actionBudget: 34,
          disbursementPct: 0.25,
          scrutiny: 28,
          restricted: false,
          restrictedUntilTurn: null,
          headCharacterId: "char-1",
          headName: "Ben Harrison",
          headHref: "/character/char-1",
          sponsor: null,
          memberCount: 5,
          donorCount: 6,
          votingPower: 50000,
          totalRaised: 50000,
          totalSpent: 600,
          topDonor: { kind: "corporation", id: "corp-1", name: "Ben Harrison Inc", amount: 35000 },
          topRecipient: {
            kind: "candidate",
            id: "cand-1",
            name: "Clara Vance",
            category: "ad_support",
            amount: 600,
          },
          isMember: true,
          isHead: true,
          sponsored: false,
          rulesEnabled: true,
        },
        {
          id: "group-2",
          name: "Civic Future Fund",
          kind: "player",
          policyArea: "education",
          description: null,
          countryId: "US",
          treasury: 32400,
          actionBudget: 18,
          disbursementPct: 0.1,
          scrutiny: 64,
          restricted: true,
          restrictedUntilTurn: 590,
          headCharacterId: "char-2",
          headName: "Clara Vance",
          headHref: "/character/char-2",
          sponsor: null,
          memberCount: 3,
          donorCount: 3,
          votingPower: 15000,
          totalRaised: 15000,
          totalSpent: 0,
          topDonor: null,
          topRecipient: null,
          isMember: false,
          isHead: false,
          sponsored: false,
          rulesEnabled: true,
        },
      ],
      rules: {
        enabled: true,
        charterCost: 1000,
        charterActions: 1,
        defaultActionBudget: 10,
        actionBudgetCap: 50,
        actionBudgetRegenPerTurn: 10,
        scrutinyThreshold: 60,
        minContribution: 100,
        maxContribution: 10000,
        perRaceSpendCap: 2500,
        minSwayOffer: 2000,
        maxSwayOffer: 20000,
        maxSwayOffersPerBill: 3,
      },
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => listResponse }));

    render(<PacsPage />);
    await waitFor(() =>
      expect(screen.getAllByText("U.S. Chamber of Commerce").length).toBeGreaterThan(0)
    );

    // Combined treasury reconciles: 184500 + 32400 = 216900 -> $217K
    expect(screen.getByText(/\$217K cash on hand/)).toBeTruthy();
    expect(screen.getByText(/Restricted until Turn 590/)).toBeTruthy();

    // Filter to Member-founded only
    fireEvent.click(screen.getByRole("button", { name: "Member-founded" }));
    expect(screen.queryByText("U.S. Chamber of Commerce")).toBeNull();
    expect(screen.getAllByText("Civic Future Fund").length).toBeGreaterThan(0);

    // Opening Found group warns the player they already belong to a group
    fireEvent.click(screen.getByRole("button", { name: "+ Found group" }));
    expect(screen.getByText(/Leave your current group before founding a new one/)).toBeTruthy();
  });
});
