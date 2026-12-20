import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { BankLoan } from "@/lib/db/types/bank";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { ConstructionBuildClaim } from "@/lib/banking/rules/constructionBuild";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import {
  prepareConstructionBorrowerTransfers,
  settleConstructionBorrowerTransfers,
} from "@/lib/banking/constructionBorrowerTransfer";
import { moveSectorToCorp } from "./moveSector";

function fixture(options: { defaulted?: boolean } = {}) {
  const f = createTransactionalMemoryDb();
  const seller = new ObjectId(),
    buyer = new ObjectId(),
    bank = new ObjectId(),
    donorId = new ObjectId(),
    survivorId = new ObjectId(),
    loanId = new ObjectId();
  f.memory.seed("gameConfig", [{ _id: "default", marketSystemMode: "plants" }]);
  const claim: ConstructionBuildClaim = {
    claimId: "pledge",
    loanId: String(loanId),
    bankId: String(bank),
    charteredTurn: 2,
    borrowerId: String(seller),
    currency: "USD",
    constructionCostLocal: 100_000,
    collateralCostLocal: 100_000,
    borrowerContributionLocal: 25_750,
    principal: 75_000,
    proceedsLocal: 74_250,
    termTurns: 48,
    ratePercent: 5,
    order: {
      unitsOrdered: 100,
      costPaidAnchor: 100_000,
      startTurn: 10,
      onlineTurn: 14,
      smooth: true,
      constructionClaimId: "pledge",
      constructionLoanId: String(loanId),
    },
    status: "building",
    escrowLocal: 0,
    borrowerContributionPaid: true,
    loanFunded: true,
    fundingCleanupCompleted: true,
    ...(options.defaulted ? { defaultedTurn: 18, foreclosure: { turn: 19 } } : {}),
  };
  const loan: BankLoan = {
    _id: loanId,
    bankCorporationId: bank,
    charteredTurn: 2,
    currency: "USD",
    borrowerType: "corporation",
    borrowerId: seller,
    principal: 75_000,
    outstanding: 75_000,
    ratePercent: 5,
    originatedTurn: 10,
    termTurns: 48,
    status: options.defaulted ? "defaulted" : "current",
    constructionCollateral: {
      claimId: "pledge",
      sectorId: donorId,
      quotedCostLocal: 100_000,
      constructionCostLocal: 100_000,
    },
  };
  const fields = {
    stateId: "CA",
    countryId: "US",
    sectorType: "manufacturing",
    strategyId: "traditional",
    plantsStartTurn: 1,
    revenue: 100,
    currentGrowthCost: 200,
    capitalStock: 100,
    capacityBookAnchor: 1000,
  };
  const donor = {
    _id: donorId,
    corporationId: seller,
    ...fields,
    workers: 10,
    buildQueue: [claim.order],
    constructionFinancing: claim,
    ...(options.defaulted
      ? {
          forSale: { listedAt: new Date(0), foreclosed: true, pledged: true, priceAnchor: 1 },
        }
      : {}),
  };
  const survivor = {
    _id: survivorId,
    corporationId: buyer,
    ...fields,
    capitalStock: 50,
    workers: 5,
    revenue: 50,
    buildQueue: [],
  };
  f.memory.seed("corporateSectors", [donor, survivor]);
  f.memory.seed("bankLoans", [{ ...loan }]);
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 20 }]);
  return { ...f, seller, buyer, donor, survivor, claim, loanId, loan };
}

describe("financed site folding into the destination's market on a merger", () => {
  it.each([false, true])(
    "moves a construction claim onto the survivor (defaulted=%s)",
    async (defaulted) => {
      const w = fixture({ defaulted });
      const prepared = await prepareConstructionBorrowerTransfers(w.db, {
        sectors: [w.donor as unknown as CorporateSector],
        toId: w.buyer,
        toCurrency: "USD",
        operationKey: "merge:test",
        turn: 20,
      });
      if (!prepared.ok) throw new Error(prepared.error);
      expect(String(prepared.plan.mergedIntoFor(w.donor._id))).toBe(String(w.survivor._id));
      await moveSectorToCorp(
        w.db,
        w.donor as unknown as CorporateSector,
        w.buyer,
        "USD",
        1,
        "USD",
        1,
        new Date(0),
        prepared.plan
      );
      await settleConstructionBorrowerTransfers(w.db, prepared.plan);

      const sectors = w.db.collection<CorporateSector>("corporateSectors");
      expect(await sectors.findOne({ _id: w.donor._id })).toBeNull();
      const survivor = (await sectors.findOne({ _id: w.survivor._id }))!;
      expect(survivor.capitalStock).toBe(150);
      expect(survivor.buildQueue).toHaveLength(1);
      expect(survivor.buildQueue?.[0].constructionClaimId).toBe("pledge");
      expect(survivor.constructionFinancing?.claimId).toBe("pledge");
      expect(survivor.constructionFinancing?.borrowerId).toBe(String(w.buyer));
      expect(survivor.constructionFinancing?.foreclosure).toBeUndefined();
      const loan = (await w.db.collection<BankLoan>("bankLoans").findOne({ _id: w.loanId }))!;
      expect(String(loan.borrowerId)).toBe(String(w.buyer));
      expect(loan.status).toBe(defaulted ? "defaulted" : "current");
      expect(String(loan.constructionCollateral?.sectorId)).toBe(String(w.survivor._id));
      expect(loan.constructionSettlementOwner).toBeUndefined();
    }
  );

  it("keeps refusing when the destination's site also carries a construction loan", async () => {
    const w = fixture();
    const survivor = (await w.db
      .collection<CorporateSector>("corporateSectors")
      .findOne({ _id: w.survivor._id }))!;
    await w.db.collection<CorporateSector>("corporateSectors").updateOne(
      { _id: w.survivor._id },
      {
        $set: {
          constructionFinancing: {
            ...survivor.constructionFinancing,
            ...w.claim,
            claimId: "other",
            borrowerId: String(w.buyer),
          },
        },
      }
    );
    const prepared = await prepareConstructionBorrowerTransfers(w.db, {
      sectors: [w.donor as unknown as CorporateSector],
      toId: w.buyer,
      toCurrency: "USD",
      operationKey: "merge:both",
      turn: 20,
    });
    expect(prepared).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Both the moving site/),
    });
  });
});
