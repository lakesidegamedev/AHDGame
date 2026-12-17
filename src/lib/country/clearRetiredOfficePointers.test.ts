import { expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { clearRetiredOfficePointers } from "./clearRetiredOfficePointers";

it("clears the retired office for either holder without erasing another office", async () => {
  const db = createInMemoryDb();
  const human = new ObjectId(),
    npp = new ObjectId();
  db.seed("characters", [{ _id: human, currentOffice: { type: "chairmanOfStateCouncil" } }]);
  db.seed("npps", [{ _id: npp, currentOffice: { type: "bundestag" } }]);
  await clearRetiredOfficePointers(
    db as unknown as Db,
    { officeType: "chairmanOfStateCouncil", characterId: human, nppId: npp },
    new Date(0)
  );
  expect(db.collection("characters").docs[0].currentOffice).toBeNull();
  expect(db.collection("npps").docs[0].currentOffice).toEqual({ type: "bundestag" });
});
it("clears an NPP holder's matching office", async () => {
  const db = createInMemoryDb();
  const npp = new ObjectId();
  db.seed("npps", [{ _id: npp, currentOffice: { type: "ministerPresident", state: "BEO" } }]);
  await clearRetiredOfficePointers(
    db as unknown as Db,
    { officeType: "ministerPresident", nppId: npp },
    new Date(0)
  );
  expect(db.collection("npps").docs[0].currentOffice).toBeNull();
});

it("does not clear another region's office of the same type", async () => {
  const db = createInMemoryDb();
  const npp = new ObjectId();
  db.seed("npps", [{ _id: npp, currentOffice: { type: "ministerPresident", state: "BE" } }]);
  await clearRetiredOfficePointers(
    db as unknown as Db,
    { officeType: "ministerPresident", state: "BEO", nppId: npp },
    new Date(0)
  );
  expect(db.collection("npps").docs[0].currentOffice).toEqual({
    type: "ministerPresident",
    state: "BE",
  });
});
