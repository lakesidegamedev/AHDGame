import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { computeVoterRegistrationMap } from "./voterRegistrationService";

describe("voter registration map", () => {
  it("uses recorded party registration and pools, not organization or foreign/stale rows", async () => {
    const db = createInMemoryDb();
    db.seed("states", [
      { _id: "NY", countryId: "US" },
      { _id: "TX", countryId: "US" },
      { _id: "ON", countryId: "CA" },
    ]);
    db.seed("politicalParties", [
      { _id: "a", sequentialId: 1, countryId: "US", name: "One", color: "#112233" },
      { _id: "b", sequentialId: 2, countryId: "US", name: "Two", color: "#aabbcc" },
      { _id: "c", sequentialId: 3, countryId: "CA", name: "Canada", color: "#334455" },
    ]);
    db.seed("statePartyOrg", [
      {
        _id: "x",
        countryId: "US",
        stateId: "NY",
        partyId: "1",
        organization: 90,
        registration: 20,
      },
      { _id: "y", countryId: "US", stateId: "NY", partyId: "2", organization: 5, registration: 35 },
      { _id: "z", countryId: "US", stateId: "NY", partyId: "stale", registration: 80 },
      { _id: "f", countryId: "US", stateId: "ON", partyId: "1", registration: 99 },
      { _id: "t", countryId: "US", stateId: "TX", partyId: "1" },
      { _id: "c", countryId: "CA", stateId: "ON", partyId: "3", registration: 45 },
    ]);
    db.seed("stateRegistrationPool", [
      { _id: "US_NY", countryId: "US", stateId: "NY", independent: 25, unregistered: 20 },
      { _id: "CA_ON", countryId: "CA", stateId: "ON", independent: 30, unregistered: 25 },
    ]);
    const us = await computeVoterRegistrationMap(db as unknown as Db, "US");
    expect(us.NY).toMatchObject({
      leadingParty: "2",
      leadingPartyName: "Two",
      leadColor: "#aabbcc",
      share: 35,
    });
    expect(us.NY.tooltip).toEqual([
      "Two: 35.0%",
      "One: 20.0%",
      "Independent: 25.0%",
      "Unregistered: 20.0%",
    ]);
    expect(us.TX).toBeUndefined();
    expect(us.ON).toBeUndefined();
    const ca = await computeVoterRegistrationMap(db as unknown as Db, "CA");
    expect(ca.ON).toMatchObject({ leadingParty: "3", share: 45 });
  });

  it("keeps recorded zeros, absent pools and missing data distinct", async () => {
    const db = createInMemoryDb();
    db.seed("states", [
      { _id: "A", countryId: "US" },
      { _id: "B", countryId: "US" },
      { _id: "C", countryId: "US" },
    ]);
    db.seed("politicalParties", [{ _id: "a", sequentialId: 1, countryId: "US", name: "One" }]);
    db.seed("statePartyOrg", [
      { _id: "a", countryId: "US", stateId: "A", partyId: "1", registration: 0 },
      { _id: "b", countryId: "US", stateId: "B", partyId: "1", registration: 12 },
    ]);
    db.seed("stateRegistrationPool", [
      { _id: "a", countryId: "US", stateId: "A", independent: 0, unregistered: 100 },
    ]);
    const result = await computeVoterRegistrationMap(db as unknown as Db, "US");
    expect(result.A.tooltip).toEqual(["One: 0.0%", "Independent: 0.0%", "Unregistered: 100.0%"]);
    expect(result.A.leadingParty).toBeNull();
    expect(result.B.tooltip).toContain("Independent and unregistered: not recorded");
    expect(result.C).toBeUndefined();
  });
});
