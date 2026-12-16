import { it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import {
  proposeSubsidiarySectorTransfer,
  respondSubsidiarySectorTransfer,
} from "./transferToSubsidiary";
vi.mock("@/lib/currency/corporationCapital", async (original) => ({
  ...(await original<typeof import("@/lib/currency/corporationCapital")>()),
  getCorpFxRate: async () => 1,
}));
vi.mock("@/lib/nationalization/treasury", () => ({ creditTreasuryProceedsPaired: async () => 0 }));
vi.mock("@/lib/notifications", () => ({ createNotification: async () => undefined }));
function fixture() {
  const f = createTransactionalMemoryDb();
  const parentId = new ObjectId(),
    targetId = new ObjectId(),
    user = new ObjectId(),
    ceo = new ObjectId(),
    recipientUser = new ObjectId(),
    recipientCeo = new ObjectId(),
    site = new ObjectId();
  const parent = {
    _id: parentId,
    name: "Parent",
    countryId: "US",
    userId: user,
    ceoId: ceo,
    ceoType: "character",
    liquidCapital: 1e8,
    liquidCurrencyCode: "USD",
  } as Corporation;
  const target = {
    _id: targetId,
    name: "Subsidiary",
    countryId: "US",
    userId: recipientUser,
    ceoId: recipientCeo,
    ceoType: "character",
    subsidiaryFormalizedAtTurn: 1,
    totalShares: 100,
    publicFloat: 0,
    shareholders: [{ corporationId: parentId, shares: 100 }],
    liquidCurrencyCode: "USD",
  } as Corporation;
  f.memory.seed("corporations", [{ ...parent }, { ...target }]);
  f.memory.seed("corporateSectors", [
    {
      _id: site,
      corporationId: parentId,
      countryId: "US",
      stateId: "TX",
      sectorType: "technology",
    },
  ]);
  const proposal = {
    parent,
    targetId,
    actor: { userId: user.toString(), activeCharacterId: ceo.toString() },
    selection: { sectorType: "technology" as const },
    turn: 100,
    now: new Date(0),
  };
  const recipient = {
    userId: recipientUser.toString(),
    activeCharacterId: recipientCeo.toString(),
  };
  return { ...f, parentId, targetId, site, proposal, recipient };
}
it("requires receiving CEO consent and is idempotent on acceptance", async () => {
  const f = fixture();
  const result = await withAtomicResult(f.db, (db) =>
    proposeSubsidiarySectorTransfer(db, f.proposal)
  );
  expect(result).toMatchObject({ ok: true, pending: true });
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: f.site }))?.corporationId
  ).toEqual(f.parentId);
  const target = await f.db.collection<Corporation>("corporations").findOne({ _id: f.targetId });
  const input = {
    target: target!,
    actor: f.recipient,
    offerId: target!.subsidiarySectorTransfer!.id,
    accept: true,
    turn: 100,
    now: new Date(0),
  };
  const accepted = await withAtomicResult(f.db, (db) => respondSubsidiarySectorTransfer(db, input));
  expect(accepted.ok).toBe(true);
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: f.site }))?.corporationId
  ).toEqual(f.targetId);
  const current = await f.db.collection<Corporation>("corporations").findOne({ _id: f.targetId });
  expect(
    (
      await withAtomicResult(f.db, (db) =>
        respondSubsidiarySectorTransfer(db, { ...input, target: current! })
      )
    ).ok
  ).toBe(true);
});
it("refuses an offer after the site location changes", async () => {
  const f = fixture();
  await withAtomicResult(f.db, (db) => proposeSubsidiarySectorTransfer(db, f.proposal));
  const target = await f.db.collection<Corporation>("corporations").findOne({ _id: f.targetId });
  await f.db.collection("corporateSectors").updateOne({ _id: f.site }, { $set: { stateId: "NY" } });
  const result = await withAtomicResult(f.db, (db) =>
    respondSubsidiarySectorTransfer(db, {
      target: target!,
      actor: f.recipient,
      offerId: target!.subsidiarySectorTransfer!.id,
      accept: true,
      turn: 100,
      now: new Date(0),
    })
  );
  expect(result).toMatchObject({ ok: false });
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: f.site }))?.corporationId
  ).toEqual(f.parentId);
});
it("moves directly into a wholly owned NPP subsidiary", async () => {
  const f = fixture();
  await f.db
    .collection("corporations")
    .updateOne({ _id: f.targetId }, { $set: { ceoType: "npp" } });
  const result = await withAtomicResult(f.db, (db) =>
    proposeSubsidiarySectorTransfer(db, f.proposal)
  );
  expect(result).toMatchObject({ ok: true, pending: false });
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: f.site }))?.corporationId
  ).toEqual(f.targetId);
});
it("refuses an offer if a third party acquires any shares", async () => {
  const f = fixture();
  await withAtomicResult(f.db, (db) => proposeSubsidiarySectorTransfer(db, f.proposal));
  await f.db.collection("corporations").updateOne(
    { _id: f.targetId },
    {
      $set: {
        shareholders: [
          { corporationId: f.parentId, shares: 99 },
          { characterId: new ObjectId(), shares: 1 },
        ],
      },
    }
  );
  const target = await f.db.collection<Corporation>("corporations").findOne({ _id: f.targetId });
  const result = await withAtomicResult(f.db, (db) =>
    respondSubsidiarySectorTransfer(db, {
      target: target!,
      actor: f.recipient,
      offerId: target!.subsidiarySectorTransfer!.id,
      accept: true,
      turn: 100,
      now: new Date(0),
    })
  );
  expect(result).toMatchObject({ ok: false });
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: f.site }))?.corporationId
  ).toEqual(f.parentId);
});

it("rolls back a failure after site ownership changes", async () => {
  const f = fixture();
  await f.db
    .collection("corporations")
    .updateOne({ _id: f.targetId }, { $set: { ceoType: "npp" } });
  const fault = withInjectedCrash(f.memory, {
    collection: "corporateSectors",
    op: "updateOne",
    onCall: 2,
    afterWrite: true,
  });
  await expect(
    withAtomicResult(fault.db, (db) => proposeSubsidiarySectorTransfer(db, f.proposal))
  ).rejects.toThrow();
  expect(fault.crashed).toBe(true);
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: f.site }))?.corporationId
  ).toEqual(f.parentId);
  expect((await f.db.collection("corporations").findOne({ _id: f.parentId }))?.liquidCapital).toBe(
    1e8
  );
});

function fundSite(f: ReturnType<typeof fixture>) {
  const loanId = new ObjectId(),
    bankId = new ObjectId();
  const claim = {
    claimId: "pledge",
    loanId: String(loanId),
    bankId: String(bankId),
    charteredTurn: 2,
    borrowerId: String(f.parentId),
    currency: "USD",
    constructionCostLocal: 100000,
    collateralCostLocal: 100000,
    borrowerContributionLocal: 25750,
    principal: 75000,
    proceedsLocal: 74250,
    termTurns: 48,
    ratePercent: 5,
    order: {
      unitsOrdered: 100,
      costPaidAnchor: 100000,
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
  };
  f.memory.collection("corporateSectors").docs[0].constructionFinancing = claim;
  f.memory.seed("bankLoans", [
    {
      _id: loanId,
      bankCorporationId: bankId,
      charteredTurn: 2,
      currency: "USD",
      borrowerType: "corporation",
      borrowerId: f.parentId,
      principal: 75000,
      outstanding: 75000,
      ratePercent: 5,
      originatedTurn: 10,
      termTurns: 48,
      status: "current",
      constructionCollateral: {
        claimId: "pledge",
        sectorId: f.site,
        quotedCostLocal: 100000,
        constructionCostLocal: 100000,
      },
    },
  ]);
  return loanId;
}
it("accepts after a normal site tick and repayment, transferring the reduced loan", async () => {
  const f = fixture(),
    loanId = fundSite(f);
  await withAtomicResult(f.db, (db) => proposeSubsidiarySectorTransfer(db, f.proposal));
  await f.db
    .collection("corporateSectors")
    .updateOne({ _id: f.site }, { $set: { updatedAt: new Date(5000), revenue: 12345 } });
  await f.db.collection("bankLoans").updateOne({ _id: loanId }, { $set: { outstanding: 70000 } });
  const target = await f.db.collection<Corporation>("corporations").findOne({ _id: f.targetId });
  const result = await withAtomicResult(f.db, (db) =>
    respondSubsidiarySectorTransfer(db, {
      target: target!,
      actor: f.recipient,
      offerId: target!.subsidiarySectorTransfer!.id,
      accept: true,
      turn: 101,
      now: new Date(5000),
    })
  );
  expect(result).toMatchObject({ ok: true });
  expect(await f.db.collection("bankLoans").findOne({ _id: loanId })).toMatchObject({
    borrowerId: f.targetId,
    outstanding: 70000,
  });
});
it("refuses increased principal", async () => {
  const f = fixture(),
    loanId = fundSite(f);
  await withAtomicResult(f.db, (db) => proposeSubsidiarySectorTransfer(db, f.proposal));
  await f.db.collection("bankLoans").updateOne({ _id: loanId }, { $set: { outstanding: 76000 } });
  const target = await f.db.collection<Corporation>("corporations").findOne({ _id: f.targetId });
  const result = await withAtomicResult(f.db, (db) =>
    respondSubsidiarySectorTransfer(db, {
      target: target!,
      actor: f.recipient,
      offerId: target!.subsidiarySectorTransfer!.id,
      accept: true,
      turn: 101,
      now: new Date(5000),
    })
  );
  expect(result).toMatchObject({ ok: false });
});

it("accepts a removed claim only when the original collateral loan is verified repaid", async () => {
  const f = fixture(),
    loanId = fundSite(f);
  await withAtomicResult(f.db, (db) => proposeSubsidiarySectorTransfer(db, f.proposal));
  await f.db
    .collection("corporateSectors")
    .updateOne({ _id: f.site }, { $unset: { constructionFinancing: "" } });
  await f.db
    .collection("bankLoans")
    .updateOne({ _id: loanId }, { $set: { status: "repaid", outstanding: 0 } });
  const target = await f.db.collection<Corporation>("corporations").findOne({ _id: f.targetId });
  const result = await withAtomicResult(f.db, (db) =>
    respondSubsidiarySectorTransfer(db, {
      target: target!,
      actor: f.recipient,
      offerId: target!.subsidiarySectorTransfer!.id,
      accept: true,
      turn: 101,
      now: new Date(5000),
    })
  );
  expect(result).toMatchObject({ ok: true });
});
it("refuses an expired offer at its expiry turn and allows a different current parent to replace it", async () => {
  const f = fixture();
  await withAtomicResult(f.db, (db) => proposeSubsidiarySectorTransfer(db, f.proposal));
  const target = await f.db.collection<Corporation>("corporations").findOne({ _id: f.targetId });
  const result = await withAtomicResult(f.db, (db) =>
    respondSubsidiarySectorTransfer(db, {
      target: target!,
      actor: f.recipient,
      offerId: target!.subsidiarySectorTransfer!.id,
      accept: true,
      turn: 124,
      now: new Date(5000),
    })
  );
  expect(result).toMatchObject({ ok: false });
  await f.db
    .collection("corporations")
    .updateOne(
      { _id: f.targetId },
      { $set: { "subsidiarySectorTransfer.parentId": new ObjectId() } }
    );
  const early = await withAtomicResult(f.db, (db) =>
    proposeSubsidiarySectorTransfer(db, { ...f.proposal, turn: 123 })
  );
  expect(early).toMatchObject({ ok: false });
  const next = await withAtomicResult(f.db, (db) =>
    proposeSubsidiarySectorTransfer(db, { ...f.proposal, turn: 124 })
  );
  expect(next).toMatchObject({ ok: true, pending: true });
});

it("refuses a replacement construction loan", async () => {
  const f = fixture();
  fundSite(f);
  await withAtomicResult(f.db, (db) => proposeSubsidiarySectorTransfer(db, f.proposal));
  const replacement = new ObjectId();
  await f.db
    .collection("corporateSectors")
    .updateOne({ _id: f.site }, { $set: { "constructionFinancing.loanId": String(replacement) } });
  f.memory
    .collection("bankLoans")
    .docs.push({ _id: replacement, currency: "USD", outstanding: 100 });
  const target = await f.db.collection<Corporation>("corporations").findOne({ _id: f.targetId });
  const result = await withAtomicResult(f.db, (db) =>
    respondSubsidiarySectorTransfer(db, {
      target: target!,
      actor: f.recipient,
      offerId: target!.subsidiarySectorTransfer!.id,
      accept: true,
      turn: 101,
      now: new Date(5000),
    })
  );
  expect(result).toMatchObject({ ok: false });
});
