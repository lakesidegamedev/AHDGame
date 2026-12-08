import { expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { sectorTransferObligationRefusal } from "./sectorTransferObligations";
const parent = new ObjectId();
const id = new ObjectId();
function fixture(type: "defense" | "extraction") {
  const db = createInMemoryDb();
  db.seed("defenceContracts", []);
  db.seed("extractionContracts", []);
  const site = {
    _id: id,
    corporationId: parent,
    countryId: "US",
    stateId: "TX",
    sectorType: type,
  } as CorporateSector;
  return { db, site };
}
it("refuses an active defence contract and allows a completed one", async () => {
  const { db, site } = fixture("defense");
  db.seed("defenceContracts", [
    { _id: new ObjectId(), corporationId: parent, sectorId: id, status: "active" },
  ]);
  expect(await sectorTransferObligationRefusal(db as unknown as Db, parent, [site])).toContain(
    "defence contract"
  );
  db.collection("defenceContracts").docs[0].status = "complete";
  expect(await sectorTransferObligationRefusal(db as unknown as Db, parent, [site])).toBeNull();
});
it("refuses active extraction rights in the selected region", async () => {
  const { db, site } = fixture("extraction");
  db.seed("extractionContracts", [
    {
      _id: new ObjectId(),
      corporationId: parent,
      countryId: "US",
      stateId: "TX",
      status: "active",
    },
  ]);
  expect(await sectorTransferObligationRefusal(db as unknown as Db, parent, [site])).toContain(
    "extraction rights"
  );
});
it("refuses an in-progress plant contract operation", async () => {
  const { db, site } = fixture("defense");
  site.contractMutationOwner = "claim";
  expect(await sectorTransferObligationRefusal(db as unknown as Db, parent, [site])).toContain(
    "processing"
  );
});
