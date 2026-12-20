import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { BankLoan } from "@/lib/db/types/bank";
import { assumeCorporateLoans } from "../corporateLoanAssumption";

describe("absorbing a corporation's ordinary bank loans", () => {
  it("moves current, arrears and defaulted loans and leaves requests and repaid loans behind", async () => {
    const memory = createInMemoryDb();
    const fromId = new ObjectId(),
      toId = new ObjectId();
    const statuses: BankLoan["status"][] = ["current", "arrears", "defaulted", "pending", "repaid"];
    memory.seed(
      "bankLoans",
      statuses.map((status) => ({
        _id: new ObjectId(),
        bankCorporationId: new ObjectId(),
        charteredTurn: 1,
        currency: "USD",
        borrowerType: "corporation",
        borrowerId: fromId,
        principal: 100,
        outstanding: status === "repaid" ? 0 : 100,
        ratePercent: 5,
        originatedTurn: 1,
        termTurns: 12,
        status,
      }))
    );
    const moved = await assumeCorporateLoans(memory as unknown as Db, { fromId, toId });
    expect(moved).toHaveLength(3);
    const rows = memory.collection("bankLoans").docs as Array<{
      status: string;
      borrowerId: unknown;
    }>;
    const borrowerOf = (status: string) =>
      String(rows.find((row) => row.status === status)!.borrowerId);
    expect(borrowerOf("current")).toBe(String(toId));
    expect(borrowerOf("arrears")).toBe(String(toId));
    expect(borrowerOf("defaulted")).toBe(String(toId));
    expect(borrowerOf("pending")).toBe(String(fromId));
    expect(borrowerOf("repaid")).toBe(String(fromId));
  });
});
