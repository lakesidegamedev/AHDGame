import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: () => ({ ok: true }) }));
vi.mock("@/lib/centralBank/helpers", () => ({
  getCentralBankScope: vi.fn(async () => ({ bankId: "US", memberCountries: ["US"] })),
}));
vi.mock("@/lib/cabinet/officeCompatibility", () => ({
  getIncompatibleOfficeHolders: vi.fn(async () => new Set()),
}));
vi.mock("@/lib/elections/executiveOffice", () => ({
  getExecutiveCharacterIds: vi.fn(async () => new Set()),
  isExecutiveOffice: vi.fn((office: { type?: string } | null) => office?.type === "president"),
  getExecutiveOfficeKeys: vi.fn(() => new Set(["president", "vicePresident"])),
}));
vi.mock("@/lib/gameState", () => ({ getGameState: vi.fn(async () => ({ currentTurn: 10 })) }));
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { POST } from "./route";

const president = new ObjectId();
const nominee = new ObjectId();
const nomineeUser = new ObjectId();
const fixture = () => {
  const f = createTransactionalMemoryDb();
  f.memory.seed("gameState", [{ _id: "current", isProcessing: false, currentTurn: 10 }]);
  f.memory.seed("centralBanks", [
    {
      _id: "US",
      countryId: "US",
      fomcBoard: [
        {
          seatId: "seat-1",
          isChair: true,
          occupantType: "vacant",
          characterId: null,
          nppId: null,
          appointedAtTurn: null,
        },
      ],
    },
  ]);
  f.memory.seed("electedOfficials", [
    { _id: new ObjectId(), countryId: "US", officeType: "president", characterId: president },
  ]);
  f.memory.seed("characters", [
    { _id: nominee, userId: nomineeUser, countryId: "US", name: "Nominee" },
  ]);
  f.memory.seed("users", [{ _id: nomineeUser, activeCharacterId: nominee }]);
  f.memory.seed("fomcNominations", []);
  vi.mocked(getDb).mockResolvedValue(f.db);
  return f;
};
const request = () =>
  new Request("http://localhost/api/country/US/fomc/nominate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      seatId: "seat-1",
      alignment: "hawk",
      nomineeCharacterId: nominee.toString(),
    }),
  });
const context = () => ({ params: Promise.resolve({ code: "US" }) });
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAuthWithCharacter).mockResolvedValue({
    ok: true,
    user: {
      userId: new ObjectId().toString(),
      character: {
        _id: president,
        countryId: "US",
        currentOffice: { type: "president" },
        name: "President",
      },
    },
  } as never);
});
it("admits one chair nomination even for simultaneous requests", async () => {
  const f = fixture();
  const replies = await Promise.all([POST(request(), context()), POST(request(), context())]);
  expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(f.memory.collection("fomcNominations").docs).toHaveLength(1);
  expect(f.memory.collection("fomcNominations").docs[0].makeChair).toBe(true);
});
it("refuses someone claiming the office who is not the seated president", async () => {
  const f = fixture();
  f.memory.collection("electedOfficials").docs.length = 0;
  expect((await POST(request(), context())).status).toBe(409);
  expect(f.memory.collection("fomcNominations").docs).toHaveLength(0);
});
it.each(["president", "cabinet"])("refuses an NPP already holding %s", async (office) => {
  const f = fixture();
  const npp = new ObjectId();
  f.memory.seed("npps", [
    { _id: npp, countryId: "US", retiredAt: null, currentOffice: null, name: "Nominee" },
  ]);
  if (office === "president")
    f.memory
      .collection("electedOfficials")
      .docs.push({ _id: new ObjectId(), countryId: "US", officeType: "president", nppId: npp });
  else f.memory.seed("cabinetMembers", [{ _id: new ObjectId(), countryId: "US", nppId: npp }]);
  const req = new Request("http://localhost/api/country/US/fomc/nominate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ seatId: "seat-1", alignment: "hawk", nomineeNppId: npp.toString() }),
  });
  expect((await POST(req, context())).status).toBe(400);
  expect(f.memory.collection("fomcNominations").docs).toHaveLength(0);
});

it("allows pre-expiry Fed Chair renewal and re-nominating the incumbent within 48 turns, while blocking earlier", async () => {
  const f = fixture();
  const incumbent = new ObjectId();
  const incumbentUser = new ObjectId();
  f.memory.collection("characters").docs.push({
    _id: incumbent,
    userId: incumbentUser,
    countryId: "US",
    name: "Sitting Chair",
  });
  f.memory.collection("users").docs.push({ _id: incumbentUser, activeCharacterId: incumbent });

  // Too early: term expires turn 100, currentTurn is 10 -> opens turn 52.
  f.memory.collection("centralBanks").docs[0].fomcBoard = [
    {
      seatId: "seat-1",
      isChair: true,
      occupantType: "player",
      characterId: incumbent,
      nppId: null,
      appointedAtTurn: 1,
      termExpiresAtTurn: 100,
    },
  ];
  const earlyRes = await POST(request(), context());
  expect(earlyRes.status).toBe(400);
  expect(await earlyRes.json()).toMatchObject({
    error: expect.stringContaining("turn 52"),
  });

  // Within the 48-turn renewal window (turn 10 vs expiry turn 40): re-nominating incumbent succeeds.
  f.memory.collection("centralBanks").docs[0].fomcBoard = [
    {
      seatId: "seat-1",
      isChair: true,
      occupantType: "player",
      characterId: incumbent,
      nppId: null,
      appointedAtTurn: 1,
      termExpiresAtTurn: 40,
    },
  ];
  const reNomReq = new Request("http://localhost/api/country/US/fomc/nominate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      seatId: "seat-1",
      alignment: "hawk",
      nomineeCharacterId: incumbent.toString(),
    }),
  });
  const okRes = await POST(reNomReq, context());
  expect(okRes.status).toBe(200);
  expect(f.memory.collection("fomcNominations").docs).toHaveLength(1);
});

it("always allows nominating a replacement over a caretaker NPP Fed Chair", async () => {
  const f = fixture();
  f.memory.collection("centralBanks").docs[0].fomcBoard = [
    {
      seatId: "seat-1",
      isChair: true,
      occupantType: "npp",
      characterId: null,
      nppId: new ObjectId(),
      appointedAtTurn: 5,
      termExpiresAtTurn: 197,
    },
  ];
  f.memory.collection("centralBanks").docs[0].chairMode = "npp";
  f.memory.collection("centralBanks").docs[0].chairTermExpiresAtTurn = 197;

  const res = await POST(request(), context());
  expect(res.status).toBe(200);
  expect(f.memory.collection("fomcNominations").docs).toHaveLength(1);
});
