import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { getAuthUser } from "@/lib/auth";
import { getDb } from "@/lib/mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { GET } from "./handlers";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));

beforeEach(() => vi.mocked(getAuthUser).mockResolvedValue(null));

function setup() {
  const db = createInMemoryDb();
  const holder = new ObjectId();
  const ceo = new ObjectId();
  const privateCorp = new ObjectId();
  const publicCorp = new ObjectId();
  const privateSector = new ObjectId();
  db.seed("states", [{ _id: "TX", countryId: "US", name: "Texas" }]);
  db.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
  db.seed("corporations", [
    {
      _id: privateCorp,
      countryId: "US",
      name: "Private",
      isPrivate: true,
      userId: holder,
      ceoId: ceo,
    },
    { _id: publicCorp, countryId: "US", name: "Public" },
  ]);
  const sector = { stateId: "TX", countryId: "US", sectorType: "agriculture" };
  db.seed("corporateSectors", [
    { ...sector, _id: privateSector, corporationId: privateCorp, revenue: 800 },
    { ...sector, _id: new ObjectId(), corporationId: publicCorp, revenue: 200 },
  ]);
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const list = (dir: "desc" | "asc" = "desc") =>
    GET(new Request("http://localhost/api/sectors?sort=revenue&dir=" + dir));
  return { db, holder, ceo, privateSector, list };
}

it("redacts both revenue fields and makes outsider ordering independent of hidden revenue", async () => {
  const f = setup();
  const desc = await f.list();
  expect(desc.status).toBe(200);
  expect(desc.headers.get("Cache-Control")).toContain("no-store");
  const { sectors } = await desc.json();
  expect(sectors).toMatchObject([
    { corporationName: "Public", revenue: 200, revenueAnchor: 200 },
    { corporationName: "Private", revenue: 0, revenueAnchor: 0 },
  ]);
  const before = await (await f.list("asc")).json();
  await f.db
    .collection("corporateSectors")
    .updateOne({ _id: f.privateSector }, { $set: { revenue: 10 } });
  expect(await (await f.list()).json()).toMatchObject({ sectors });
  expect(await (await f.list("asc")).json()).toMatchObject({ sectors: before.sectors });
});

it("allows the active CEO to see and sort private revenue while redacting a sibling's view", async () => {
  const f = setup();
  const userId = f.holder.toHexString();
  vi.mocked(getAuthUser).mockResolvedValueOnce({
    userId,
    activeCharacterId: new ObjectId().toHexString(),
  } as never);
  const sibling = await (await f.list()).json();
  expect(sibling.sectors[1]).toMatchObject({
    corporationName: "Private",
    revenue: 0,
    revenueAnchor: 0,
  });

  vi.mocked(getAuthUser).mockResolvedValueOnce({
    userId,
    activeCharacterId: f.ceo.toHexString(),
  } as never);
  const owner = await (await f.list()).json();
  expect(owner.sectors[0]).toMatchObject({
    corporationName: "Private",
    revenue: 800,
    revenueAnchor: 800,
  });
});
