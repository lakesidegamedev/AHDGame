import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import type { StatePartyOrg, StateRegistrationPool } from "@/lib/db/types";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { registrationPresenceKey } from "@/lib/parties/rules/registrationPresence";
import { loadCatchUpPresence } from "./regDriftDecay";

const row = (stateId: string, partyId: string, organization: number, registration: number) =>
  ({
    _id: `${stateId}_${partyId}`,
    countryId: "US",
    stateId,
    partyId,
    organization,
    registration,
  }) as StatePartyOrg;
const pool = (stateId: string) =>
  ({ _id: `US_${stateId}`, countryId: "US", stateId }) as StateRegistrationPool;

describe("catch-up live roster loading", () => {
  it("loads all candidate regions in three batched reads and ignores retired NPPs", async () => {
    const db = createInMemoryDb();
    db.seed("characters", [{ _id: "p", party: "1", homeState: "CA", countryId: "US" }]);
    db.seed("npps", [
      { _id: "n", party: "2", homeState: "NY", countryId: "US", retiredAt: null },
      { _id: "retired", party: "3", homeState: "TX", countryId: "US", retiredAt: new Date() },
    ]);
    db.seed("electedOfficials", []);
    const reads = ["characters", "npps", "electedOfficials"].map((name) =>
      vi.spyOn(db.collection(name), "find")
    );
    const result = await loadCatchUpPresence(
      db as unknown as Db,
      [row("CA", "1", 10, 0), row("NY", "2", 10, 1), row("TX", "3", 10, 2)],
      [pool("CA"), pool("NY"), pool("TX")]
    );
    expect(result.has(registrationPresenceKey("US", "1", "CA"))).toBe(true);
    expect(result.has(registrationPresenceKey("US", "2", "NY"))).toBe(true);
    expect(result.has(registrationPresenceKey("US", "3", "TX"))).toBe(false);
    for (const read of reads) expect(read).toHaveBeenCalledTimes(1);
  });
  it("does not read rosters when no eligible region has organization and low registration", async () => {
    const db = createInMemoryDb();
    const reads = ["characters", "npps", "electedOfficials"].map((name) =>
      vi.spyOn(db.collection(name), "find")
    );
    const result = await loadCatchUpPresence(
      db as unknown as Db,
      [row("CA", "1", 0, 0), row("NY", "2", 30, 5)],
      [pool("CA"), pool("NY")]
    );
    expect(result.size).toBe(0);
    for (const read of reads) expect(read).not.toHaveBeenCalled();
  });
});
