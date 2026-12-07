import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { seedScotus } from "@/lib/scotus/seedScotus";

describe("seedScotus Original Roster", () => {
  it("seats historical justices from the preset succession chain", async () => {
    const db = createMockDb();
    const seats = db.collection("supremeCourtSeats");
    const cases = db.collection("docketCases");
    const nominations = db.collection("scotusNominations");
    db.collectionMocks.supremeCourtSeats = seats;
    db.collectionMocks.docketCases = cases;
    db.collectionMocks.scotusNominations = nominations;

    const log = vi.fn();
    const result = await seedScotus(db as unknown as Db, log, "1953-default", true);

    expect(result.seatsSeeded).toBe(9);
    expect(seats.updateMany).not.toHaveBeenCalled();
    expect(seats.updateOne).toHaveBeenCalledTimes(9);
    for (const call of seats.updateOne.mock.calls) {
      const update = call[1] as {
        $setOnInsert: Record<string, unknown>;
      };
      expect(update.$setOnInsert).toMatchObject({
        justiceMode: "historical",
        justiceCharacterId: null,
        justiceNppId: null,
        isDivergent: false,
        historicalOccupantIndex: 0,
      });
      expect(update.$setOnInsert.justiceName).toEqual(expect.any(String));
      expect(Array.isArray(update.$setOnInsert.historicalOccupants)).toBe(true);
      expect((update.$setOnInsert.historicalOccupants as unknown[]).length).toBeGreaterThan(0);
    }
    expect(log).toHaveBeenCalledWith(expect.stringContaining("9 Original Roster seat(s)"));
  });

  it.each(["1999-default", "2007-default", "2023-default"])(
    "resets and seeds the %s US court and future docket",
    async (preset) => {
      const db = createMockDb();
      const seats = db.collection("supremeCourtSeats");
      const cases = db.collection("docketCases");
      const nominations = db.collection("scotusNominations");
      db.collectionMocks.supremeCourtSeats = seats;
      db.collectionMocks.docketCases = cases;
      db.collectionMocks.scotusNominations = nominations;
      const result = await seedScotus(db as unknown as Db, vi.fn(), preset, true);
      expect(seats.deleteMany).toHaveBeenCalledWith({ countryId: "US" });
      expect(cases.deleteMany).toHaveBeenCalledWith({ countryId: "US" });
      expect(nominations.deleteMany).toHaveBeenCalledWith({ countryId: "US" });
      expect(result.seatsSeeded).toBe(9);
      expect(result.casesSeeded).toBeGreaterThan(0);
      expect(seats.updateOne).toHaveBeenCalledTimes(9);
      expect(cases.updateOne).toHaveBeenCalledTimes(result.casesSeeded);
    }
  );

  it("seeds the 2027 roster and accepts its explicit empty curated docket", async () => {
    const db = createMockDb();
    const seats = db.collection("supremeCourtSeats");
    const cases = db.collection("docketCases");
    const nominations = db.collection("scotusNominations");
    db.collectionMocks.supremeCourtSeats = seats;
    db.collectionMocks.docketCases = cases;
    db.collectionMocks.scotusNominations = nominations;

    const log = vi.fn();
    const result = await seedScotus(db as unknown as Db, log, "2027-default", true);

    expect(result).toEqual({ seatsSeeded: 9, casesSeeded: 0 });
    expect(seats.updateOne).toHaveBeenCalledTimes(9);
    expect(cases.updateOne).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining("skipping"));
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        '9 Original Roster seat(s) + 0 docket case(s) for preset "2027-default"'
      )
    );
  });
});
