import { expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { ExtractionContract } from "@/lib/db/types/extractionContract";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { declineContractOffer } from "./declineContractOffer";

it("preserves revocation when an offer is withdrawn after it was read", async () => {
  const db = createInMemoryDb();
  const contract = { _id: new ObjectId(), status: "offered" } as ExtractionContract;
  const revoked = { ...contract, revokedTurn: 10, updatedAt: new Date(1000) };
  db.seed("extractionContracts", [revoked]);

  expect(
    await declineContractOffer(db as unknown as Db, contract, 12, new Date(2000))
  ).toMatchObject({
    ok: false,
    status: 409,
  });
  expect(db.collection("extractionContracts").docs).toEqual([revoked]);
});
