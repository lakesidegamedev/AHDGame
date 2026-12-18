import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ order: [] as string[], target: 0 }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn(async () => ({})) }));
vi.mock("@/lib/nppAutonomy/featureFlag", () => ({
  withNppAutonomySnapshot: (_db: unknown, fn: () => unknown) => fn(),
}));
vi.mock("@/lib/countryAccess", () => ({
  withCountryAccessSnapshot: (_db: unknown, fn: () => unknown) => fn(),
}));
vi.mock("@/lib/observability/phaseSubsteps", () => ({ substepMarker: () => ({ mark: () => {} }) }));
vi.mock("@/lib/config/worker", () => ({ workerConfig: { simCorpTiming: () => false } }));
vi.mock("@/lib/npp/mortality", () => ({
  processNppMortality: vi.fn(async () => ({ replacements: 0, birthYearsAssigned: 0, deaths: 0 })),
}));
vi.mock("./npp/context", () => ({ loadNPPContext: vi.fn(async () => ({ currentTurn: 99 })) }));
vi.mock("./npp/partySwitching", () => ({
  processNppPartySwitches: vi.fn(async (_ctx: unknown, turn: number) => {
    state.order.push("switch");
    state.target = turn;
  }),
}));
vi.mock("./npp/slateResponses", () => ({
  syncPersistentSlateAssignments: vi.fn(async () => {
    state.order.push("sync");
    return 0;
  }),
  processSlateResponses: vi.fn(async () => {
    state.order.push("respond");
    return { accepted: 0, declined: 0 };
  }),
}));
vi.mock("./npp/electionEntry", () => ({
  processElectionEntry: vi.fn(async () => {
    state.order.push("entry");
    return 0;
  }),
}));
vi.mock("./npp/endorsements", () => ({
  processNppEndorsements: vi.fn(async () => ({ withdrawn: 0, reevaluated: 0 })),
}));
vi.mock("./npp/billVoting", () => ({ processBillVoting: vi.fn(async () => 0) }));
vi.mock("./npp/stateBillVoting", () => ({ processStateBillVoting: vi.fn(async () => 0) }));
vi.mock("./npp/settleNppDeals", () => ({ settleExpiredNppDeals: vi.fn(async () => 0) }));

import { processNPPTurn } from "./nppBehavior";

describe("NPP party switch integration", () => {
  it("runs with the in-flight turn before slate and election entry", async () => {
    state.order = [];
    await processNPPTurn(new Date(), { currentTurn: 100, currentYear: 1953 });
    expect(state.order).toEqual(["switch", "sync", "respond", "entry"]);
    expect(state.target).toBe(100);
  });
});
