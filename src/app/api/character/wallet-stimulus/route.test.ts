import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { deriveLedgerEntries } from "@/lib/ledger/deriveFromTx";
import type { FinancialTxLogEntry } from "@/lib/db/types";
import { systemSettingsCollection } from "@/lib/db/repositories/systemSettings";
import { toMoneyHistoryRow } from "@/lib/character/moneyHistory/rules";
import { getTotalPersonalLiquidWealth } from "@/lib/currency/characterFunds";
import { GET, POST } from "./route";

const host = vi.hoisted(() => ({ db: undefined as Db | undefined, userId: "" }));
vi.mock("@/lib/mongodb", () => ({ getDb: async () => host.db }));
vi.mock("@/lib/api/requireAuth", () => {
  const authorize = async () =>
    host.userId
      ? { ok: true, user: { userId: host.userId } }
      : { ok: false, response: new Response(null, { status: 401 }) };
  return { requireBasicAuth: authorize, requireHumanSession: authorize };
});
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn(), recordAuditBulk: vi.fn() }));
vi.mock("@/lib/ledger/featureFlag", () => ({ isLedgerShadowEnabled: async () => false }));

const startsAt = "2027-01-01T00:00:00Z";
const userId = new ObjectId();
const characterId = new ObjectId();
let world: ReturnType<typeof createTransactionalMemoryDb>;
const claim = (stage: number, recipient = characterId, extra = {}) =>
  POST(
    new Request("http://localhost/api/character/wallet-stimulus", {
      method: "POST",
      body: JSON.stringify({ stage, characterId: recipient.toHexString(), ...extra }),
    })
  );

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(startsAt));
  vi.stubEnv("SINGLEPLAYER", "0");
  world = createTransactionalMemoryDb();
  host.db = world.db;
  host.userId = userId.toHexString();
  world.memory.seed("systemSettings", [{ _id: "walletStimulus", startsAt: new Date(startsAt) }]);
  world.memory.seed("users", [{ _id: userId, activeCharacterId: characterId }]);
  world.memory.seed("characters", [
    {
      _id: characterId,
      userId,
      countryId: "IE",
      name: "Test wallet",
      currencyBalances: { campaign: 400, personal: { EUR: 200 }, savings: { EUR: 50 } },
    },
  ]);
  world.memory.seed("gameState", [{ _id: "current", currentTurn: 25, preset: "2027-default" }]);
  world.memory.seed("exchangeRates", [
    { _id: "IE", currencyCode: "EUR", rate: 3 },
    { _id: "DE", currencyCode: "EUR", rate: 2 },
  ]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("shows private claim state and pays a racing claim once at the shared currency's rate", async () => {
  const response = await GET();
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect((await response.json()).stimulus.stages[0].status).toBe("available");
  const results = await Promise.all([claim(1), claim(1)]);
  expect(results.map((result) => result.status)).toEqual([200, 200]);
  for (const result of results) {
    expect((await result.json()).stimulus.stages[0].status).toBe("claimed");
  }

  const character = await world.db.collection("characters").findOne({ _id: characterId });
  expect(character?.currencyBalances).toEqual({
    campaign: 400,
    personal: { EUR: 50_000_200 },
    savings: { EUR: 50 },
  });
  const entries = await world.db.collection<FinancialTxLogEntry>("financialTxLog").find().toArray();
  expect(entries).toHaveLength(1);
  const [entry] = entries;
  const row = toMoneyHistoryRow(entry);
  expect(row).toMatchObject({
    kind: "wallet_stimulus",
    wallet: "personal",
    amount: 50_000_000,
    currencyCode: "EUR",
    balanceAfter: 50_000_200,
  });
  const balance = getTotalPersonalLiquidWealth(
    { countryId: "IE", currencyBalances: character?.currencyBalances },
    true,
    { EUR: 2 }
  );
  expect(balance).toBe((200 + row.amount) / 2);
  expect(entry.anchorAmount).toBe(balance - 100);
  expect(deriveLedgerEntries(entries)[0].legs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ account: "mint:wallet_stimulus:EUR" }),
      expect.objectContaining({ account: `character:${characterId}:EUR` }),
    ])
  );
});

it("rejects expired, future and altered claims while allowing a later stage", async () => {
  const stageTwo = Date.parse(startsAt) + 72 * 60 * 60 * 1000;
  vi.mocked(Date.now).mockReturnValue(stageTwo);
  expect((await claim(1)).status).toBe(409);
  expect((await claim(3)).status).toBe(409);
  expect((await claim(2, characterId, { amount: 123 })).status).toBe(400);
  const response = await claim(2);
  expect(response.status).toBe(200);
  expect((await response.json()).stimulus.stages.map((s: { status: string }) => s.status)).toEqual([
    "expired",
    "claimed",
    "upcoming",
  ]);
});

it("keeps claims per account across characters and credits the selected imperial Wallet", async () => {
  const imperial = new ObjectId();
  expect((await claim(1)).status).toBe(200);
  world.memory.seed("imperialCharacters", [
    {
      _id: imperial,
      userId,
      countryId: "IE",
      name: "Imperial wallet",
      cashOnHand: 100,
    },
  ]);
  await world.db.collection("users").updateOne(
    { _id: userId },
    {
      $set: { activeCharacterType: "imperial", activeImperialCharacterId: imperial },
    }
  );
  expect((await claim(1, imperial)).status).toBe(200);
  expect(world.memory.collection("imperialCharacters").docs[0].cashOnHand).toBe(100);
  vi.mocked(Date.now).mockReturnValue(Date.parse(startsAt) + 72 * 60 * 60 * 1000);
  expect((await claim(2)).status).toBe(409);
  expect((await claim(2, imperial)).status).toBe(200);
  expect(world.memory.collection("imperialCharacters").docs[0].cashOnHand).toBe(50_000_100);
});

it("rolls back both balance and claim when the financial receipt fails", async () => {
  const fault = withInjectedCrash(world.memory, {
    collection: "financialTxLog",
    op: "insertOne",
    onCall: 1,
    afterWrite: true,
  });
  Object.assign(fault.db, { client: world.db.client });
  host.db = fault.db;
  expect((await claim(1)).status).toBe(500);
  expect(world.memory.collection("users").docs[0].walletStimulusClaims).toBeUndefined();
  expect(world.memory.collection("characters").docs[0].currencyBalances).toMatchObject({
    personal: { EUR: 200 },
  });
  expect(world.memory.collection("financialTxLog").docs).toHaveLength(0);
  host.db = world.db;
  expect((await claim(1)).status).toBe(200);
});

it("disables the campaign until a valid launch time is configured", async () => {
  const settings = systemSettingsCollection<{ _id: "walletStimulus"; startsAt?: unknown }>(
    world.db
  );
  await settings.deleteOne({ _id: "walletStimulus" });
  expect(await (await GET()).json()).toEqual({ stimulus: null });
  await settings.insertOne({ _id: "walletStimulus", startsAt: "December" });
  expect(await (await GET()).json()).toEqual({ stimulus: null });
  expect((await claim(1)).status).toBe(404);
});

it("requires a signed-in account", async () => {
  host.userId = "";
  expect((await GET()).status).toBe(401);
  expect((await claim(1)).status).toBe(401);
});

it("keeps the multiplayer campaign disabled in singleplayer", async () => {
  vi.stubEnv("SINGLEPLAYER", "1");
  expect(await (await GET()).json()).toEqual({ stimulus: null });
  expect((await claim(1)).status).toBe(404);
});
