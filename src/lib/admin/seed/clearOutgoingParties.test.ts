import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { clearOutgoingParties } from "./clearOutgoingParties";
import { seedRUParties } from "@/lib/countries/ru/seedRU";

function outgoingWorld() {
  const mem = createInMemoryDb();
  mem.seed("politicalParties", [
    { _id: "a", countryId: "RU", sequentialId: 1, name: "Democratic Russia", isDefault: true },
    { _id: "b", countryId: "RU", sequentialId: 4, name: "A Player's Party", isDefault: false },
    { _id: "c", countryId: "UK", sequentialId: 1, name: "Labour Party", isDefault: true },
  ]);
  mem.seed("counters", [
    { _id: "party_RU", seq: 4 },
    { _id: "party_UK", seq: 9 },
    { _id: "npp", seq: 50 },
  ]);
  return mem;
}

describe("clearing the outgoing world's parties", () => {
  it("restarts numbering where no party carries over and keeps shared ones", async () => {
    const mem = outgoingWorld();
    expect(await clearOutgoingParties(mem as unknown as Db, "1953-default")).toBe(1);
    expect(mem.collection("politicalParties").docs.map((party) => party._id)).toEqual(["c"]);
    const seq = Object.fromEntries(
      mem.collection("counters").docs.map((counter) => [counter._id, counter.seq])
    );
    expect(seq).toEqual({ party_UK: 1, npp: 50 });
  });

  it("makes the CPSU party 1, with no modern Russian party beside it", async () => {
    const mem = outgoingWorld();
    await clearOutgoingParties(mem as unknown as Db, "1953-default");
    await seedRUParties(mem as unknown as Db, () => {}, "1953-default");
    const soviet = mem.collection("politicalParties").docs.filter((p) => p.countryId === "RU");
    expect(soviet.map((p) => [p.sequentialId, p.abbreviation])).toEqual([[1, "CPSU"]]);
  });
});
