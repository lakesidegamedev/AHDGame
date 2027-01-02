import { describe, expect, it } from "vitest";
import { countryOpeningFaults, type CountryOpening } from "./worldOpening";

const good: CountryOpening = {
  countryId: "HU",
  chamberSeats: 199,
  seatedSeats: 199,
  legislativeRaces: 1,
  executives: { president: 1, primeMinister: 1 },
  contestedExecutives: ["president"],
  partyStrengths: [52, 23, 5],
  regions: 6,
  regionsWithRatings: 6,
  regionsWithBudget: 6,
  balanceShare: -0.01,
};
const faults = (change: Partial<CountryOpening>) =>
  countryOpeningFaults({ ...good, ...change }).map((fault) => `${fault.id}:${fault.severity}`);

describe("countryOpeningFaults", () => {
  it("passes a complete opening", () => {
    expect(faults({})).toEqual([]);
  });

  it("blocks an empty parliament, a missing election and a second president", () => {
    expect(faults({ seatedSeats: 0 })).toEqual(["opening.HU.parliament:critical"]);
    expect(faults({ seatedSeats: 398 })).toEqual(["opening.HU.overfull:critical"]);
    expect(faults({ legislativeRaces: 0 })).toEqual(["opening.HU.elections:critical"]);
    expect(faults({ executives: { president: 3 } })).toEqual([
      "opening.HU.executive.president:critical",
    ]);
  });

  it("warns on a vacant elected presidency and on parties of equal strength", () => {
    expect(faults({ executives: { primeMinister: 1 } })).toEqual([
      "opening.HU.vacant.president:warn",
    ]);
    expect(faults({ partyStrengths: [26.7, 26.7, 26.6] })).toEqual(["opening.HU.strength:warn"]);
    expect(faults({ partyStrengths: [] })).toEqual(["opening.HU.strength:warn"]);
  });

  it("warns on missing regional rows and false surpluses", () => {
    expect(faults({ regionsWithRatings: 0, regionsWithBudget: 5 })).toEqual([
      "opening.HU.ratings:warn",
      "opening.HU.budgets:warn",
    ]);
    expect(faults({ balanceShare: 0.118 })).toEqual(["opening.HU.balance:warn"]);
    expect(faults({ balanceShare: null })).toEqual(["opening.HU.balance:critical"]);
  });
});
