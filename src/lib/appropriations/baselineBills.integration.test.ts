import { MongoClient, ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthUserWithCharacter } from "@/lib/auth";
import { takeStateBillGovernorAction } from "@/lib/legislature/commands/stateBillActions";
import { processStateBillTimers } from "@/lib/turn/billLifecycle/regionalEngine";
import { renewUnopposedSupply } from "./automatic";

vi.mock("@/lib/notifications", async (original) => ({
  ...(await original<typeof import("@/lib/notifications")>()),
  createNotifications: vi.fn(),
}));
vi.mock("@/lib/news", () => ({ generateBillSignedNews: vi.fn(), generateBillVetoedNews: vi.fn() }));
vi.mock("@/lib/discordWebhooks", async (original) => ({
  ...(await original<typeof import("@/lib/discordWebhooks")>()),
  sendCountryGameEvent: vi.fn(),
}));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));

const port = process.env.AHD_SUPPLY_TEST_MONGO_PORT;
describe.skipIf(!port)(
  "NPP baseline appropriations through the regional floor and executive desk",
  () => {
    const database = "supply_exec_test_" + new ObjectId().toHexString();
    let client: MongoClient;
    beforeAll(async () => {
      if (!/^\d{1,5}$/.test(port ?? "")) throw new Error("Provide a loopback test port.");
      client = await MongoClient.connect(`mongodb://127.0.0.1:${port}/?directConnection=true`, {
        serverSelectionTimeoutMS: 3000,
      });
      vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    });
    afterAll(async () => {
      try {
        await client?.db(database).dropDatabase();
      } finally {
        await client?.close();
        vi.unstubAllEnvs();
      }
    });
    it("sends a voted bill to each human governor, enacts the signed one and leaves the vetoed one unfunded", async () => {
      const db = client.db(database);
      const budgets = db.collection<{
        _id: string;
        countryId: string;
        legislativeSupply?: { revision: number };
      }>("stateBudgets");
      const officials = db.collection("electedOfficials");
      const regions = ["PA", "ME"].map((state) => ({
        state,
        governor: new ObjectId(),
        userId: new ObjectId(),
        nppId: new ObjectId(),
      }));
      await Promise.all([
        db
          .collection<{ _id: string; currentTurn: number; currentYear: number }>("gameState")
          .insertOne({ _id: "current", currentTurn: 28, currentYear: 2027 }),
        budgets.insertMany(regions.map((r) => ({ _id: r.state, countryId: "US" }))),
        db.collection("npps").insertMany(
          regions.map((r) => ({
            _id: r.nppId,
            name: r.state + " member",
            countryId: "US",
            party: "1",
            retiredAt: null,
          }))
        ),
        officials.insertMany(
          regions.flatMap((r) => [
            { officeType: "governor", countryId: "US", state: r.state, characterId: r.governor },
            {
              officeType: "stateSenate",
              countryId: "US",
              state: r.state,
              characterId: null,
              nppId: r.nppId,
              seatsHeld: 3,
              isNPP: true,
            },
          ])
        ),
        db.collection("characters").insertMany(
          regions.map((r) => ({
            _id: r.governor,
            userId: r.userId,
            name: r.state + " governor",
            countryId: "US",
            homeState: r.state,
          }))
        ),
      ]);
      const runs = await Promise.all([renewUnopposedSupply(db, 4), renewUnopposedSupply(db, 4)]);
      expect(runs[0] + runs[1]).toBe(2);
      const bills = db.collection("stateBills");
      expect(await bills.countDocuments({ status: "active" })).toBe(2);
      await processStateBillTimers(new Date(), undefined, { db, currentTurn: 28 });
      expect(await bills.countDocuments({ status: "passed" })).toBe(2);
      expect(await budgets.countDocuments({ legislativeSupply: { $exists: true } })).toBe(0);
      for (const r of regions) {
        const bill = await bills.findOne({ stateId: r.state });
        const auth = {
          userId: r.userId.toHexString(),
          isAdmin: false,
          character: { _id: r.governor, name: r.state + " governor" },
        } as AuthUserWithCharacter;
        const sign = r.state === "PA";
        const action = await takeStateBillGovernorAction(
          db,
          "US",
          r.state,
          bill!._id.toHexString(),
          auth,
          sign ? "signed" : "vetoed"
        );
        expect(action.status).toBe(200);
        expect((await budgets.findOne({ _id: r.state }))?.legislativeSupply?.revision).toBe(
          sign ? 1 : undefined
        );
        expect((await bills.findOne({ _id: bill!._id }))?.status).toBe(
          sign ? "enacted" : "veto_override"
        );
      }
      expect(await renewUnopposedSupply(db, 39)).toBe(0);
      expect(await bills.countDocuments({})).toBe(2);
    });
  }
);
