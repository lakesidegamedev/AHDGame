import type { Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadRuntimeCountryOffices } from "./runtimeOffices";

describe("world and constitution resolved parliamentary offices", () => {
  it.each([
    [{}, "unionCongressDeputy", "chairmanOfCabinet", "sovietPresident"],
    [
      { ruSovietSuccessionSinceTurn: 24 },
      "congressDeputy",
      "primeMinister",
      "chairmanOfSupremeSoviet",
    ],
    [
      { ruSovietSuccessionSinceTurn: 24, ruPresidencySinceTurn: 25 },
      "congressDeputy",
      "primeMinister",
      "president",
    ],
    [
      { ruSovietSuccessionSinceTurn: 24, ruFederalAssemblySinceTurn: 150 },
      "dumaDeputy",
      "primeMinister",
      "chairmanOfSupremeSoviet",
    ],
    [
      {
        ruSovietSuccessionSinceTurn: 24,
        ruPresidencySinceTurn: 25,
        ruFederalAssemblySinceTurn: 150,
      },
      "dumaDeputy",
      "primeMinister",
      "president",
    ],
  ])("resolves the active RU office layout from %j", async (markers, lower, pm, hos) => {
    const mem = createInMemoryDb();
    mem.seed("gameState", [{ _id: "current", preset: "1991-default" }]);
    mem.seed("countryGameStates", [{ _id: "RU", ...markers }]);
    const layout = await loadRuntimeCountryOffices(mem as unknown as Db, "RU");
    expect(layout.lowerOfficeType).toBe(lower);
    expect(layout.headOfGovernmentOfficeKey).toBe(pm);
    expect(layout.headOfStateOfficeType).toBe(hos);
  });

  it.each([
    [{ ruSovietSuccessionSinceTurn: 24, ruProvisionalCongressSeats: 11 }, 11],
    [{ ruSovietSuccessionSinceTurn: 24 }, 1068],
    [
      {
        ruSovietSuccessionSinceTurn: 24,
        ruProvisionalCongressSeats: 11,
        ruFederalAssemblySinceTurn: 30,
      },
      450,
    ],
  ])(
    "uses the provisional capacity without changing legacy or elected assembly mandates %j",
    async (markers, seats) => {
      const mem = createInMemoryDb();
      mem.seed("countryGameStates", [{ _id: "RU", ...markers }]);
      const layout = await loadRuntimeCountryOffices(mem as unknown as Db, "RU", "1991-default");
      expect(layout.config.legislature.lowerChamber.seats).toBe(seats);
      expect(layout.config.coalitionThreshold).toBe(Math.floor(seats / 2) + 1);
    }
  );

  it.each([0, -1, 1.5, NaN])("rejects corrupt provisional capacity %s", async (seats) => {
    const mem = createInMemoryDb();
    mem.seed("countryGameStates", [
      { _id: "RU", ruSovietSuccessionSinceTurn: 24, ruProvisionalCongressSeats: seats },
    ]);
    await expect(
      loadRuntimeCountryOffices(mem as unknown as Db, "RU", "1991-default")
    ).rejects.toThrow("positive integer");
  });

  it("does not read Russian markers for another country or unrelated era", async () => {
    const mem = createInMemoryDb();
    const db = mem as unknown as Db;
    const read = vi.spyOn(db.collection("countryGameStates"), "findOne");
    expect((await loadRuntimeCountryOffices(db, "UK", "1991-default")).lowerOfficeType).toBe(
      "commons"
    );
    expect((await loadRuntimeCountryOffices(db, "RU", "2027-default")).lowerOfficeType).toBe(
      "dumaDeputy"
    );
    expect(read).not.toHaveBeenCalled();
  });
  it.each([
    ["1953-default", 708, 526, 640],
    ["1979-default", 607, 559, 615],
  ] as const)(
    "loads the marked %s world without changing legacy saves",
    async (preset, full, legacy, upper) => {
      const mem = createInMemoryDb();
      mem.seed("countryGameStates", [{ _id: "RU" }]);
      const db = mem as unknown as Db;
      expect(
        (await loadRuntimeCountryOffices(db, "RU", preset)).config.legislature.lowerChamber.seats
      ).toBe(legacy);
      mem.collection("countryGameStates").docs[0].ruColdWarRepublicRegions = true;
      const config = (await loadRuntimeCountryOffices(db, "RU", preset)).config;
      expect(config.legislature.lowerChamber.seats).toBe(full);
      expect(config.legislature.upperChamber?.seats).toBe(upper);
    }
  );
});

it("switches Bulgaria to 240 deputies and four-year list terms only after handover", async () => {
  const mem = createInMemoryDb();
  mem.seed("countryGameStates", [{ _id: "BG" }]);
  const db = mem as unknown as Db;
  const before = await loadRuntimeCountryOffices(db, "BG", "1991-default");
  expect(before.config.legislature.name).toBe("Grand National Assembly");
  expect(before.config.legislature.lowerChamber.seats).toBe(400);
  mem.collection("countryGameStates").docs[0].bgOrdinaryAssemblySinceTurn = 41;
  const after = await loadRuntimeCountryOffices(db, "BG", "1991-default");
  expect(after.config.legislature.name).toBe("National Assembly");
  expect(after.config.legislature.lowerChamber.seats).toBe(240);
  expect(after.config.coalitionThreshold).toBe(121);
  expect(after.config.electionSystems.lowerChamber).toBe("pr_dhondt");
  expect(after.config.lowerElectionSystem?.termYears).toBe(4);
  expect(after.config.officeTypes.find((row) => row.key === "assemblyDeputy")?.termYears).toBe(4);
  expect(
    (await loadRuntimeCountryOffices(db, "BG", "1979-default")).config.electionSystems.lowerChamber
  ).not.toBe("pr_dhondt");
});
