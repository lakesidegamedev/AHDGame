import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  beginPhaseProfiling,
  endPhaseProfiling,
  formatRoundTripReport,
  recordRoundTrip,
  phaseRoundTrips,
  phaseTopCollectionsByRoundTrips,
  recordDocumentsReturned,
  totalBytesReturned,
  resetRoundTripProfiler,
  resetRoundTripCounts,
  roundTripCountsAvailable,
  roundTripProfilingEnabled,
  roundTripReport,
  totalDocumentsReturned,
  totalRoundTrips,
  recordWriteCommand,
  phaseWriteStats,
  totalDocumentsWritten,
  totalWriteCommands,
  totalWriteBytes,
} from "./mongoRoundTrips";

const ORIGINAL = process.env.AHD_TURN_ROUNDTRIP_PROFILE;

function enable() {
  process.env.AHD_TURN_ROUNDTRIP_PROFILE = "1";
  resetRoundTripProfiler();
}

beforeEach(() => resetRoundTripProfiler());

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.AHD_TURN_ROUNDTRIP_PROFILE;
  else process.env.AHD_TURN_ROUNDTRIP_PROFILE = ORIGINAL;
  resetRoundTripProfiler();
});

describe("round-trip profiler", () => {
  it("distinguishes an unmonitored worker from a measured zero", () => {
    expect(roundTripCountsAvailable()).toBe(false);
    recordRoundTrip("bonds");
    resetRoundTripCounts();
    expect(roundTripCountsAvailable()).toBe(true);
    expect(totalRoundTrips()).toBe(0);
  });

  it("counts round trips even when the flag is off, but reports nothing", () => {
    delete process.env.AHD_TURN_ROUNDTRIP_PROFILE;
    resetRoundTripProfiler();

    expect(roundTripProfilingEnabled()).toBe(false);
    beginPhaseProfiling("corporationTurn");
    recordRoundTrip("corporations");
    recordRoundTrip("corporations");
    endPhaseProfiling("corporationTurn");

    // The driver supplied events. Only byte accounting and the printed
    // report need the profiling flag.
    expect(phaseRoundTrips("corporationTurn")).toBe(2);
    expect(totalRoundTrips()).toBe(2);
    expect(formatRoundTripReport()).toBeNull();
  });

  it("ranks a phase's command sources without BSON profiling", () => {
    delete process.env.AHD_TURN_ROUNDTRIP_PROFILE;
    resetRoundTripProfiler();
    beginPhaseProfiling("indexFunds");
    recordRoundTrip("shareOrders");
    recordRoundTrip("indexFunds");
    recordRoundTrip("shareOrders");
    endPhaseProfiling("indexFunds");

    expect(phaseTopCollectionsByRoundTrips("indexFunds")).toEqual([
      { collection: "shareOrders", roundTrips: 2 },
      { collection: "indexFunds", roundTrips: 1 },
    ]);
  });

  it("attributes commands to the phase that is open", () => {
    enable();

    beginPhaseProfiling("corporationTurn");
    recordRoundTrip("corporations");
    recordRoundTrip("corporations");
    recordRoundTrip("indexFunds");
    endPhaseProfiling("corporationTurn");

    beginPhaseProfiling("voteAccumulation");
    recordRoundTrip("elections");
    endPhaseProfiling("voteAccumulation");

    const report = roundTripReport();
    expect(report[0]).toMatchObject({ phase: "corporationTurn", roundTrips: 3 });
    expect(report[1]).toMatchObject({ phase: "voteAccumulation", roundTrips: 1 });
    expect(totalRoundTrips()).toBe(4);
  });

  it("ranks phases by round trips, heaviest first", () => {
    enable();
    for (const [phase, n] of [
      ["light", 2],
      ["heavy", 50],
      ["middling", 10],
    ] as const) {
      beginPhaseProfiling(phase);
      for (let i = 0; i < n; i++) recordRoundTrip("things");
      endPhaseProfiling(phase);
    }

    expect(roundTripReport().map((r) => r.phase)).toEqual(["heavy", "middling", "light"]);
  });

  it("names the collection a phase hammers, which is what identifies an N+1", () => {
    enable();
    beginPhaseProfiling("nppActionProcessing");
    for (let i = 0; i < 300; i++) recordRoundTrip("corporations");
    recordRoundTrip("npps");
    endPhaseProfiling("nppActionProcessing");

    expect(roundTripReport()[0]!.topCollections[0]).toEqual({
      collection: "corporations",
      roundTrips: 300,
      documents: 0,
      bytes: 0,
      writeCommands: 0,
      documentsWritten: 0,
      writeBytes: 0,
    });
  });

  it("books work outside any phase rather than silently dropping it", () => {
    enable();
    recordRoundTrip("gameState");

    expect(roundTripReport()[0]).toMatchObject({
      phase: "(outside any phase)",
      roundTrips: 1,
    });
  });

  it("does not let a late async tail from a finished phase blank the current one", () => {
    enable();
    beginPhaseProfiling("first");
    endPhaseProfiling("first");
    beginPhaseProfiling("second");
    // "first" finishing again must not steal attribution from "second".
    endPhaseProfiling("first");
    recordRoundTrip("things");

    expect(roundTripReport()[0]).toMatchObject({ phase: "second", roundTrips: 1 });
  });

  it("renders a report with shares that a human can read", () => {
    enable();
    beginPhaseProfiling("heavy");
    for (let i = 0; i < 75; i++) recordRoundTrip("corporations");
    endPhaseProfiling("heavy");
    beginPhaseProfiling("light");
    for (let i = 0; i < 25; i++) recordRoundTrip("npps");
    endPhaseProfiling("light");

    const text = formatRoundTripReport()!;
    expect(text).toContain("100 round trips");
    expect(text).toContain("heavy");
    expect(text).toContain("corporations 0.0M/0d/75t");
  });
});

describe("document counting", () => {
  /**
   * Round trips rank what production pays (latency per call); documents rank
   * what singleplayer pays (deserialization per document). They diverge
   * sharply — one aggregate returning 61,398 documents is a single round trip
   * — so the profiler has to carry both.
   */
  it("attributes returned documents to the open phase", () => {
    enable();
    beginPhaseProfiling("economicVitalSigns");
    recordRoundTrip("ledgerEntries");
    recordDocumentsReturned("ledgerEntries", 61398);
    endPhaseProfiling("economicVitalSigns");

    const row = roundTripReport()[0]!;
    expect(row).toMatchObject({ phase: "economicVitalSigns", roundTrips: 1, documents: 61398 });
    expect(row.topCollections[0]).toEqual({
      collection: "ledgerEntries",
      roundTrips: 1,
      documents: 61398,
      bytes: 0,
      writeCommands: 0,
      documentsWritten: 0,
      writeBytes: 0,
    });
  });

  it("ranks phases by documents, not by round trips", () => {
    enable();
    beginPhaseProfiling("chatty");
    for (let i = 0; i < 500; i++) {
      recordRoundTrip("gameState");
      recordDocumentsReturned("gameState", 1);
    }
    endPhaseProfiling("chatty");

    beginPhaseProfiling("heavy");
    recordRoundTrip("ledgerEntries");
    recordDocumentsReturned("ledgerEntries", 61398);
    endPhaseProfiling("heavy");

    // "chatty" wins on round trips, "heavy" on documents. Documents decide.
    expect(roundTripReport().map((r) => r.phase)).toEqual(["heavy", "chatty"]);
    expect(totalDocumentsReturned()).toBe(61898);
    expect(totalRoundTrips()).toBe(501);
  });

  /**
   * Documents are not equal: an NPP is 31KB and a fund position is 150 bytes.
   * Bytes are what BSON decoding actually costs, so when they are known they
   * outrank the document count.
   */
  it("ranks phases by bytes ahead of documents", () => {
    enable();
    beginPhaseProfiling("manySmall");
    recordRoundTrip("indexFundPositions");
    recordDocumentsReturned("indexFundPositions", 7000, 7000 * 150);
    endPhaseProfiling("manySmall");

    beginPhaseProfiling("fewFat");
    recordRoundTrip("npps");
    recordDocumentsReturned("npps", 1700, 1700 * 31_000);
    endPhaseProfiling("fewFat");

    const report = roundTripReport();
    expect(report.map((r) => r.phase)).toEqual(["fewFat", "manySmall"]);
    expect(report[0]!.bytes).toBe(1700 * 31_000);
    expect(report[0]!.topCollections[0]).toMatchObject({
      collection: "npps",
      bytes: 1700 * 31_000,
    });
    expect(totalBytesReturned()).toBe(1700 * 31_000 + 7000 * 150);

    const text = formatRoundTripReport()!;
    expect(text).toContain("BSON returned this turn");
    expect(text).toContain("npps 50.3M/1700d/1t");
  });

  it("ignores empty and negative batches", () => {
    enable();
    beginPhaseProfiling("p");
    recordDocumentsReturned("things", 0);
    recordDocumentsReturned("things", -5);
    endPhaseProfiling("p");

    expect(totalDocumentsReturned()).toBe(0);
  });

  it("counts documents when profiling is off; only bytes need the flag", () => {
    delete process.env.AHD_TURN_ROUNDTRIP_PROFILE;
    resetRoundTripProfiler();
    recordDocumentsReturned("things", 100);

    expect(totalDocumentsReturned()).toBe(100);
    expect(totalBytesReturned()).toBe(0);
  });
});

describe("attribution via the audit context", () => {
  /**
   * runPhase establishes an AsyncLocalStorage audit context per phase with a
   * "turn:<n>:<phase>" trace id. Preferring it over the mutable pointer is what
   * lets a read issued from an async continuation still land on its phase.
   */
  it("attributes to the phase named in the audit trace id", async () => {
    enable();
    const { runInAuditContext } = await import("@/lib/observability/context");

    runInAuditContext("turn:42:corporationTurn", () => {
      recordRoundTrip("corporateSectors");
      recordDocumentsReturned("corporateSectors", 3140);
    });

    expect(roundTripReport()[0]).toMatchObject({
      phase: "corporationTurn",
      documents: 3140,
    });
  });

  it("survives an await inside the phase, which the mutable pointer cannot", async () => {
    enable();
    const { runInAuditContext } = await import("@/lib/observability/context");

    await runInAuditContext("turn:42:economicVitalSigns", async () => {
      await Promise.resolve();
      recordDocumentsReturned("ledgerEntries", 61398);
    });

    expect(roundTripReport()[0]).toMatchObject({
      phase: "economicVitalSigns",
      documents: 61398,
    });
  });

  it("keeps phase names that contain colons intact", async () => {
    enable();
    const { runInAuditContext } = await import("@/lib/observability/context");

    runInAuditContext("turn:7:some:odd:phase", () => recordRoundTrip("things"));

    expect(roundTripReport()[0]!.phase).toBe("some:odd:phase");
  });

  it("falls back to the bracket for non-phase spans with no audit context", () => {
    enable();
    beginPhaseProfiling("turnSetup");
    recordDocumentsReturned("states", 238);
    endPhaseProfiling("turnSetup");

    expect(roundTripReport()[0]).toMatchObject({ phase: "turnSetup", documents: 238 });
  });

  it("ignores trace ids that are not turn phases", async () => {
    enable();
    const { runInAuditContext } = await import("@/lib/observability/context");

    runInAuditContext("api:some-request", () => recordRoundTrip("things"));

    expect(roundTripReport()[0]!.phase).toBe("(outside any phase)");
  });

  it("follows the trace id across phases without inheriting the previous one", async () => {
    enable();
    const { runInAuditContext, turnPhaseTraceId } = await import("@/lib/observability/context");

    // Two commands inside one phase exercise the cached trace id; the next
    // phase must not inherit that cache entry.
    runInAuditContext(turnPhaseTraceId(122, "corporationTurn"), () => {
      recordRoundTrip("corporateSectors");
      recordRoundTrip("corporations");
    });
    runInAuditContext(turnPhaseTraceId(122, "indexFunds"), () => {
      recordRoundTrip("bonds");
    });
    // The phase segment itself may contain colons; only the first two delimit
    // turn and phase.
    runInAuditContext(turnPhaseTraceId(122, "state:elections"), () => {
      recordRoundTrip("elections");
    });

    const byPhase = new Map(roundTripReport().map((row) => [row.phase, row.roundTrips]));
    expect(byPhase.get("corporationTurn")).toBe(2);
    expect(byPhase.get("indexFunds")).toBe(1);
    expect(byPhase.get("state:elections")).toBe(1);
  });
});

/**
 * Write volume is the other half of the production cost. A turn is not slow
 * because it issues commands; it is slow because those commands write
 * documents and every index entry on them. The counters have to survive the
 * same trace-id attribution as reads so a phase can be blamed for its writes.
 */
describe("write counting", () => {
  it("attributes written documents to the open phase and collection", () => {
    beginPhaseProfiling("corporationTurn");
    recordWriteCommand("financialTxLog", 120, 4096);
    recordWriteCommand("actionAuditLog", 30, 0);
    endPhaseProfiling("corporationTurn");

    expect(phaseWriteStats("corporationTurn")).toEqual({
      commands: 2,
      documents: 150,
      bytes: 4096,
      topCollections: [
        { collection: "financialTxLog", documents: 120 },
        { collection: "actionAuditLog", documents: 30 },
      ],
    });
    expect(totalWriteCommands()).toBe(2);
    expect(totalDocumentsWritten()).toBe(150);
    expect(totalWriteBytes()).toBe(4096);
  });

  it("counts a write command that matched nothing, with zero documents", () => {
    beginPhaseProfiling("bankingTurn");
    recordWriteCommand("bankLoans", 0);
    endPhaseProfiling("bankingTurn");

    expect(phaseWriteStats("bankingTurn")).toMatchObject({ commands: 1, documents: 0 });
  });

  it("ranks write targets by documents, not by command count", () => {
    beginPhaseProfiling("mixed");
    recordWriteCommand("rareButHuge", 5000);
    for (let i = 0; i < 20; i++) recordWriteCommand("chattyButSmall", 1);
    endPhaseProfiling("mixed");

    expect(phaseWriteStats("mixed", 2).topCollections).toEqual([
      { collection: "rareButHuge", documents: 5000 },
      { collection: "chattyButSmall", documents: 20 },
    ]);
  });

  it("resolves the phase from the turn trace id, like reads", async () => {
    const { runInAuditContext, turnPhaseTraceId } = await import("@/lib/observability/context");

    runInAuditContext(turnPhaseTraceId(122, "bankingTurn"), () => {
      recordWriteCommand("bankMoneyMoves", 900, 34_000_000);
    });

    expect(phaseWriteStats("bankingTurn")).toMatchObject({ commands: 1, documents: 900 });
    expect(phaseWriteStats("(outside any phase)").documents).toBe(0);
  });

  it("prints written documents alongside returned bytes", () => {
    enable();
    beginPhaseProfiling("corporationTurn");
    recordRoundTrip("financialTxLog");
    recordWriteCommand("financialTxLog", 52000, 36_000_000);
    endPhaseProfiling("corporationTurn");

    const text = formatRoundTripReport()!;
    expect(text).toContain("1 write commands, 52000 documents written");
    expect(text).toContain("financialTxLog 0.0M/0d/1t/52000w");
  });
});
