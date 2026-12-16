import type { Db } from "mongodb";
import { expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  NATIONAL_PARTY_NPP_INDEX,
  FEDERAL_SUPPLY_PARTY_NPP_INDEX,
} from "@/lib/legislature/nationalPartyNppIndex";
import { migration } from "./2026-12-07-federal-appropriations-sponsors";

it("keeps the party guard until both successor indexes are installed and tolerates retries", async () => {
  const db = createInMemoryDb() as unknown as Db;
  const bills = db.collection("bills");
  const legacy = "bills_active_party_npp";
  await bills.createIndex({ countryId: 1, sponsorParty: 1 }, { name: legacy, unique: true });
  const create = vi.spyOn(bills, "createIndex");
  const drop = vi.spyOn(bills, "dropIndex");
  await migration.execute(db, { dryRun: true });
  expect(create).not.toHaveBeenCalled();
  expect(drop).not.toHaveBeenCalled();
  await migration.execute(db, { dryRun: false });
  expect(create.mock.invocationCallOrder[1]).toBeLessThan(drop.mock.invocationCallOrder[0]!);
  await migration.execute(db, { dryRun: false });
  expect(drop).toHaveBeenCalledTimes(1);
  expect(await bills.indexes()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: NATIONAL_PARTY_NPP_INDEX.options.name,
        unique: true,
        partialFilterExpression: expect.objectContaining({ "supplyPlan.packageId": null }),
      }),
      expect.objectContaining({
        name: FEDERAL_SUPPLY_PARTY_NPP_INDEX.options.name,
        unique: true,
        key: {
          "supplyPlan.kind": 1,
          "supplyPlan.packageId": 1,
          "supplyPlan.periodStart": 1,
          countryId: 1,
          sponsorParty: 1,
        },
      }),
    ])
  );
});
