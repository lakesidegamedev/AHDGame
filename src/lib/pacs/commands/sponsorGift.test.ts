import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

const lawMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/pacs/pricing", () => ({
  loadPacPriceContext: vi.fn(async () => ({})),
  pacLocalPerAnchor: vi.fn(() => 1),
}));
vi.mock("@/lib/pacs/contributionLaws", () => ({ loadCountryPacContributionLaw: lawMock }));
vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (database: unknown, work: (tx: unknown) => Promise<unknown>) => work(database),
  afterCommit: async () => undefined,
  unboundDb: (database: unknown) => database,
  boundSession: () => undefined,
}));
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({ fenceEconomicTurn: async () => null }));
vi.mock("@/lib/treasury/emit", () => ({ emitTreasuryTransaction: vi.fn() }));

import { contributeSponsorFunds, givePartyFundsToPac, giveUnionFundsToPac } from "./sponsorGift";

const party = {
  _id: new ObjectId(),
  name: "Example Party",
  sequentialId: 7,
  countryId: "US" as const,
};
const actor = { _id: new ObjectId(), name: "Chair" };
const groupId = new ObjectId();
let memory: ReturnType<typeof createInMemoryDb>;
let db: Db;

function seed(group: Record<string, unknown>, treasury = 1_000) {
  memory.seed("politicalGroups", [
    { _id: groupId, name: "PAC", countryId: "US", treasury: 50, unallocatedReceipts: 20, ...group },
  ]);
  memory.seed("politicalParties", [{ ...party, treasury }]);
}
const give = (amount: number) =>
  givePartyFundsToPac(db, { party, groupId, amount, actor, turn: 10 });
const readGroup = () => memory.collection("politicalGroups").findOne({ _id: groupId });
const readParty = () => memory.collection("politicalParties").findOne({ _id: party._id });

beforeEach(() => {
  memory = createInMemoryDb();
  db = memory as unknown as Db;
  lawMock.mockResolvedValue({
    minContributionAnchor: 10,
    maxContributionAnchor: 500,
    perCycleContributionCapAnchor: 600,
  });
});

describe("sponsor gifts to a PAC", () => {
  it("moves party money into its PAC without adding to the pool paid out to members", async () => {
    seed({ kind: "party", sponsorPartyId: "7" });
    await give(400);
    expect(await readGroup()).toMatchObject({ treasury: 450, unallocatedReceipts: 20 });
    expect(await readParty()).toMatchObject({ treasury: 600 });
    expect(memory.collection("politicalGroupLedger").docs[0]).toMatchObject({
      type: "sponsor_gift",
      actorKind: "party",
      amount: 400,
    });
  });

  it("holds a sponsor to the same legal limits as any donor", async () => {
    seed({ kind: "party", sponsorPartyId: "7" });
    await expect(give(501)).rejects.toThrow(/National law/);
    await give(400);
    await expect(give(300)).rejects.toThrow(/200 to give/);
    expect(await readParty()).toMatchObject({ treasury: 600 });
  });

  it("refuses another party's PAC and an empty treasury, moving nothing", async () => {
    seed({ kind: "party", sponsorPartyId: "8" });
    await expect(give(100)).rejects.toThrow(/own PAC/);
    await memory
      .collection("politicalGroups")
      .updateOne({ _id: groupId }, { $set: { sponsorPartyId: "7" } });
    await memory
      .collection("politicalParties")
      .updateOne({ _id: party._id }, { $set: { treasury: 50 } });
    await expect(give(100)).rejects.toThrow(/cannot cover/);
    expect(await readGroup()).toMatchObject({ treasury: 50 });
  });

  it("lets only the union's own leader spend its treasury", async () => {
    const unionId = new ObjectId();
    seed({ kind: "union", sponsorUnionId: unionId });
    memory.seed("unions", [
      { _id: unionId, name: "Union", countryId: "US", ownerId: actor._id, treasury: 300 },
    ]);
    const group = (await readGroup()) as never;
    const gift = { group, amount: 100, turn: 10 };
    await expect(
      giveUnionFundsToPac(db, { ...gift, actor: { _id: new ObjectId() } as never })
    ).rejects.toThrow(/do not lead/);
    await giveUnionFundsToPac(db, { ...gift, actor: actor as never });
    expect(await readGroup()).toMatchObject({ treasury: 150 });
    expect(await memory.collection("unions").findOne({ _id: unionId })).toMatchObject({
      treasury: 200,
    });
  });

  it("waits for a second officer when the party asks for two, and refuses outsiders", async () => {
    seed({ kind: "party", sponsorPartyId: "7" });
    await memory.collection("politicalParties").updateOne(
      { _id: party._id },
      {
        $set: {
          chairId: actor._id,
          treasurerId: new ObjectId(),
          transactionApprovalMode: "double",
        },
      }
    );
    const outsider = { _id: new ObjectId(), name: "Outsider" } as never;
    await expect(contributeSponsorFunds(db, outsider, groupId, 100)).rejects.toThrow(/Only the/);
    expect(await contributeSponsorFunds(db, actor as never, groupId, 100)).toEqual({
      pending: true,
    });
    expect(await readGroup()).toMatchObject({ treasury: 50 });
    expect(memory.collection("pendingTreasuryTransactions").docs[0]).toMatchObject({
      type: "pac",
      amount: 100,
      targetGroupId: groupId,
    });
  });
});
