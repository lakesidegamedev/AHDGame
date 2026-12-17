import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { handleRouteError } from "@/lib/api/errors";
import { getMongoClient } from "@/lib/mongodb";
import {
  REAL_MONGO_ENABLED,
  sleep,
  startIsolatedMongod,
  stopIsolatedMongod,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { contactLegislatorOnStateBill, getGovernorOutreachOptions } from "./outreach";
import { governorOutreachChance } from "./rules/outreach";
import type { StateBill } from "@/lib/db/types/stateBill";

vi.mock("@/lib/mongodb", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mongodb")>()),
  getMongoClient: vi.fn(),
}));

describe("governor outreach chance", () => {
  it("uses a bounded chance with a fallback for older NPP records", () => {
    expect(governorOutreachChance({ loyalty: 100, stubbornness: 100 })).toBe(15);
    expect(governorOutreachChance({ loyalty: 0, stubbornness: 0 })).toBe(60);
    expect(governorOutreachChance()).toBe(38);
    expect(governorOutreachChance({ loyalty: -100, stubbornness: 200 })).toBe(35);
  });
});

describe.skipIf(!REAL_MONGO_ENABLED)("regional bill outreach on an isolated replica set", () => {
  let handle: IsolatedMongod;

  beforeAll(async () => {
    handle = await startIsolatedMongod("ahd-governor-outreach-", { replicaSet: "outreach" });
    await handle.client.db("admin").command({
      replSetInitiate: {
        _id: "outreach",
        members: [{ _id: 0, host: new URL(handle.uri).host }],
      },
    });
    const deadline = Date.now() + 20_000;
    while (!(await handle.client.db("admin").command({ hello: 1 })).isWritablePrimary) {
      if (Date.now() > deadline)
        throw new Error("The isolated replica set did not elect a primary");
      await sleep(100);
    }
    vi.mocked(getMongoClient).mockResolvedValue(handle.client);
    await handle.db.collection("gameState").insertOne({
      _id: "current" as never,
      currentTurn: 24,
      isProcessing: false,
      nppAutonomyLevel: "v6",
    });
  }, 45_000);

  afterAll(async () => {
    await stopIsolatedMongod(handle);
  }, 30_000);

  async function seedBill(stateId: string, party = "independent") {
    const governorId = new ObjectId();
    const nppId = new ObjectId();
    const billId = new ObjectId();
    const countryId = "US" as const;
    const voteKey = `npp_${nppId}`;
    const governor = { _id: governorId, countryId, name: "Test Governor", party };
    await handle.db.collection("characters").insertOne(governor);
    await handle.db.collection("npps").insertOne({
      _id: nppId,
      countryId,
      name: "Test Legislator",
      personality: { loyalty: 50, stubbornness: 50 },
    });
    await handle.db.collection("electedOfficials").insertMany([
      { countryId, officeType: "governor", state: stateId, characterId: governorId },
      { countryId, officeType: "stateSenate", state: stateId, isNPP: true, nppId, seatsHeld: 3 },
    ]);
    const officeBalance = handle.db.collection("governorOfficeState");
    await officeBalance.insertOne({ countryId, stateId, gubernatorialActions: 3 });
    const bills = handle.db.collection<StateBill>("stateBills");
    await bills.insertOne({
      _id: billId,
      countryId,
      stateId,
      status: "active",
      votingEndsOnTurn: 50,
      votes: { [voteKey]: "against", [new ObjectId().toHexString()]: "for" },
      votesFor: 2,
      votesAgainst: 3,
      votesAbstain: 0,
    } as StateBill);
    const balance = async () => (await officeBalance.findOne({ stateId }))?.gubernatorialActions;
    const getBill = async () => (await bills.findOne({ _id: billId }))!;
    const reachOut = async (roll: number) => {
      try {
        return await withAtomicEconomicCommand(handle.db, async (db) =>
          NextResponse.json(
            await contactLegislatorOnStateBill(db, {
              countryId,
              stateId,
              governorId,
              nppId,
              billId,
              direction: "for",
              roll,
              now: new Date(),
            })
          )
        );
      } catch (error) {
        return handleRouteError(error);
      }
    };
    return { balance, getBill, reachOut, governor, voteKey, nppId };
  }

  it("changes one weighted vote, reconciles the tally and charges one attempt across concurrent retries", async () => {
    const world = await seedBill("TX");
    expect(
      await getGovernorOutreachOptions(handle.db, "US", await world.getBill(), world.governor)
    ).toMatchObject({
      cost: 2,
      availableActions: 3,
      candidates: [{ id: String(world.nppId), chance: 38, vote: "against" }],
    });

    const responses = await Promise.all([world.reachOut(1), world.reachOut(99)]);
    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    const [first, second] = await Promise.all(responses.map((response) => response.json()));
    expect(first).toEqual(second);
    // Both concurrent clients receive the same receipt. Either transaction can acquire the fence first.
    const expectedVote = first.persuaded ? "for" : "against";
    expect(await world.getBill()).toMatchObject({
      votesFor: first.persuaded ? 5 : 2,
      votesAgainst: first.persuaded ? 0 : 3,
      votesAbstain: 0,
      votes: { [world.voteKey]: expectedVote },
      governorOutreach: { persuaded: first.persuaded },
    });
    expect(await world.balance()).toBe(1);
  });

  it("separates a successful persuasion from a declined request", async () => {
    const accepted = await seedBill("CA");
    expect(await (await accepted.reachOut(1)).json()).toMatchObject({ persuaded: true });
    expect(await accepted.getBill()).toMatchObject({ votesFor: 5, votesAgainst: 0 });
    const declined = await seedBill("WY");
    expect(await (await declined.reachOut(99)).json()).toMatchObject({ persuaded: false });
    expect(await declined.getBill()).toMatchObject({ votesFor: 2, votesAgainst: 3 });
    expect(await declined.balance()).toBe(1);
  });

  it("refuses a party-affiliated governor without charging the office", async () => {
    const world = await seedBill("OR", "1");
    expect((await world.reachOut(1)).status).toBe(403);
    expect(await world.balance()).toBe(3);
    expect((await world.getBill()).governorOutreach).toBeUndefined();
  });
});
