import { expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadBankPassLocksAndDepositors } from "./bankingPassLocks";

it("preloads unique loan borrowers and leaves shared borrowers for live bank reads", async () => {
  const memory = createInMemoryDb();
  const banks = [new ObjectId(), new ObjectId()];
  const unique = new ObjectId();
  const shared = new ObjectId();
  memory.seed("characters", [
    { _id: unique, name: "Unique", currencyBalances: { personal: { USD: 100 } } },
    { _id: shared, name: "Shared", currencyBalances: { personal: { USD: 200 } } },
  ]);
  memory.seed("bankLoans", [
    {
      _id: new ObjectId(),
      bankCorporationId: banks[0],
      borrowerType: "character",
      borrowerId: unique,
      status: "current",
    },
    {
      _id: new ObjectId(),
      bankCorporationId: banks[0],
      borrowerType: "character",
      borrowerId: shared,
      status: "current",
    },
    {
      _id: new ObjectId(),
      bankCorporationId: banks[1],
      borrowerType: "character",
      borrowerId: shared,
      status: "current",
    },
  ]);
  const reads = vi.spyOn(memory.collection("characters"), "find");
  const loaded = await loadBankPassLocksAndDepositors(
    memory as unknown as Db,
    7,
    banks.map((_id) => ({ corp: { _id }, charter: { currency: "USD" as const } }))
  );
  expect(loaded.loanBorrowers.characters.get(String(unique))?.currencyBalances?.personal?.USD).toBe(
    100
  );
  expect(loaded.loanBorrowers.characters.has(String(shared))).toBe(false);
  expect(loaded.borrowerKeysByBank.get(String(banks[0]))).toContain(`characters:${shared}`);
  expect(loaded.borrowerKeysByBank.get(String(banks[1]))).toContain(`characters:${shared}`);
  expect(reads).toHaveBeenCalledTimes(2);
});
