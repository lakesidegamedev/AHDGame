import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { mergeRegion } from "@/lib/country/mergeRegion";
import { mergeBerlinForWest } from "./mergeBerlinForWest";
vi.mock("@/lib/country/mergeRegion", () => ({ mergeRegion: vi.fn(async () => ({ ok: true })) }));
function fixture(west: boolean) {
  const f = createTransactionalMemoryDb(),
    east = new ObjectId(),
    westHolder = new ObjectId();
  f.memory.seed("electedOfficials", [
    ...(west
      ? [
          {
            _id: new ObjectId(),
            countryId: "DE",
            state: "BE",
            officeType: "ministerPresident",
            characterId: westHolder,
          },
        ]
      : []),
    {
      _id: new ObjectId(),
      countryId: "DE",
      state: "BEO",
      officeType: "ministerPresident",
      nppId: east,
    },
    { _id: new ObjectId(), countryId: "DE", state: "BEO", officeType: "landtag" },
  ]);
  f.memory.seed("npps", [
    { _id: east, currentOffice: { type: "ministerPresident", state: "BEO" } },
  ]);
  return { ...f, east, westHolder };
}
beforeEach(() => vi.clearAllMocks());
it("retains the West Berlin executive and clears only the East executive", async () => {
  const f = fixture(true);
  expect(await mergeBerlinForWest(f.db, 20)).toMatchObject({ ok: true });
  expect(
    await f.db.collection("electedOfficials").countDocuments({ officeType: "ministerPresident" })
  ).toBe(1);
  expect(await f.db.collection("electedOfficials").countDocuments({ officeType: "landtag" })).toBe(
    1
  );
  expect((await f.db.collection("npps").findOne({ _id: f.east }))?.currentOffice).toBeNull();
});
it("retains the East executive when the West office is vacant", async () => {
  const f = fixture(false);
  expect(await mergeBerlinForWest(f.db, 20)).toMatchObject({ ok: true });
  expect(
    await f.db.collection("electedOfficials").countDocuments({ officeType: "ministerPresident" })
  ).toBe(1);
  expect((await f.db.collection("npps").findOne({ _id: f.east }))?.currentOffice).toMatchObject({
    state: "BEO",
  });
});
it("rolls back the retirement if the region fusion refuses", async () => {
  const f = fixture(true);
  vi.mocked(mergeRegion).mockResolvedValueOnce({ ok: false, error: "failure" } as never);
  expect(await mergeBerlinForWest(f.db, 20)).toMatchObject({ ok: false });
  expect(
    await f.db.collection("electedOfficials").countDocuments({ officeType: "ministerPresident" })
  ).toBe(2);
  expect((await f.db.collection("npps").findOne({ _id: f.east }))?.currentOffice).toMatchObject({
    state: "BEO",
  });
});
