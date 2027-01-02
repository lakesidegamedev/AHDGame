import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import {
  castConstitutionalChallengeVote,
  fileConstitutionalChallenge,
  listConstitutionalChallenges,
  settlePendingConstitutionalChallenges,
} from "./constitutionalChallenge";
import type { ConstitutionalChallenge } from "@/lib/db/types/constitutionalChallenge";

const mocks = vi.hoisted(() => ({
  challenges: [] as ConstitutionalChallenge[],
  seats: [] as Record<string, unknown>[],
  orders: [] as Record<string, unknown>[],
  legTypes: [] as Record<string, unknown>[],
  parties: [] as Record<string, unknown>[],
  officials: [] as Record<string, unknown>[],
  leaders: [] as Record<string, unknown>[],
  groups: [] as Record<string, unknown>[],
  gameState: { _id: "current", currentTurn: 100, pacContributionLawsByCountry: {} } as Record<
    string,
    unknown
  >,
  rescindOrder: vi.fn().mockResolvedValue({ status: 200, body: { success: true } }),
  createSystemNewsPost: vi.fn().mockResolvedValue(undefined),
  sendNewsEvent: vi.fn().mockResolvedValue(undefined),
}));

function matchesFilter(doc: Record<string, unknown>, filter: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(filter)) {
    if (key === "$or" && Array.isArray(value)) {
      if (!value.some((sub) => matchesFilter(doc, sub as Record<string, unknown>))) return false;
      continue;
    }
    const docValue = doc[key];
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      !(value instanceof ObjectId)
    ) {
      const op = value as Record<string, unknown>;
      if ("$in" in op && Array.isArray(op.$in)) {
        if (!op.$in.includes(docValue)) return false;
        continue;
      }
      if ("$exists" in op) {
        if (Boolean(docValue !== undefined) !== Boolean(op.$exists)) return false;
        continue;
      }
    }
    if (docValue instanceof ObjectId && value instanceof ObjectId) {
      if (!docValue.equals(value)) return false;
      continue;
    }
    if (docValue !== value) return false;
  }
  return true;
}

function setByPath(target: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split(".");
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    if (!cursor[key] || typeof cursor[key] !== "object") cursor[key] = {};
    cursor = cursor[key] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1]!] = value;
}

function unsetByPath(target: Record<string, unknown>, path: string) {
  const parts = path.split(".");
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    if (!cursor[key] || typeof cursor[key] !== "object") return;
    cursor = cursor[key] as Record<string, unknown>;
  }
  delete cursor[parts[parts.length - 1]!];
}

function makeCol(getRows: () => Record<string, unknown>[]) {
  return {
    findOne: vi.fn(
      async (filter: Record<string, unknown>, opts?: { sort?: Record<string, number> }) => {
        const hits = getRows().filter((r) => matchesFilter(r, filter));
        if (opts?.sort && hits.length > 1) {
          const [field, dir] = Object.entries(opts.sort)[0]!;
          hits.sort((a, b) => (Number(a[field] ?? 0) - Number(b[field] ?? 0)) * dir);
        }
        return hits[0] ?? null;
      }
    ),
    find: vi.fn((filter: Record<string, unknown> = {}) => {
      let rows = getRows().filter((r) => matchesFilter(r, filter));
      const chain = {
        sort(spec: Record<string, number>) {
          const entries = Object.entries(spec);
          rows = [...rows].sort((a, b) => {
            for (const [field, dir] of entries) {
              const av =
                a[field] instanceof Date ? (a[field] as Date).getTime() : Number(a[field] ?? 0);
              const bv =
                b[field] instanceof Date ? (b[field] as Date).getTime() : Number(b[field] ?? 0);
              if (av !== bv) return (av - bv) * dir;
            }
            return 0;
          });
          return chain;
        },
        limit(n: number) {
          rows = rows.slice(0, n);
          return chain;
        },
        toArray: async () => rows,
      };
      return chain;
    }),
    insertOne: vi.fn(async (doc: Record<string, unknown>) => {
      getRows().push(doc);
      return { insertedId: doc._id };
    }),
    updateOne: vi.fn(
      async (
        filter: Record<string, unknown>,
        update: { $set?: Record<string, unknown>; $unset?: Record<string, unknown> }
      ) => {
        const row = getRows().find((r) => matchesFilter(r, filter));
        if (!row) return { matchedCount: 0, modifiedCount: 0 };
        if (update.$set) {
          for (const [k, v] of Object.entries(update.$set)) {
            if (k.includes(".")) setByPath(row, k, v);
            else row[k] = v;
          }
        }
        if (update.$unset) {
          for (const k of Object.keys(update.$unset)) {
            if (k.includes(".")) unsetByPath(row, k);
            else delete row[k];
          }
        }
        return { matchedCount: 1, modifiedCount: 1 };
      }
    ),
  };
}

vi.mock("@/lib/db/repositories/constitutionalChallenges", () => ({
  constitutionalChallengesCollection: () =>
    makeCol(() => mocks.challenges as unknown as Record<string, unknown>[]),
}));
vi.mock("@/lib/db/repositories/supremeCourtSeats", () => ({
  supremeCourtSeatsCollection: () => makeCol(() => mocks.seats),
}));
vi.mock("@/lib/db/repositories/governorExecutiveOrders", () => ({
  governorExecutiveOrdersCollection: () => makeCol(() => mocks.orders),
}));
vi.mock("@/lib/db/repositories/legislationTypes", () => ({
  legislationTypesCollection: () => makeCol(() => mocks.legTypes),
}));
vi.mock("@/lib/db/repositories/politicalParties", () => ({
  politicalPartiesCollection: () => makeCol(() => mocks.parties),
}));
vi.mock("@/lib/db/repositories/electedOfficials", () => ({
  electedOfficialsCollection: () => makeCol(() => mocks.officials),
}));
vi.mock("@/lib/db/repositories/congressLeaders", () => ({
  congressLeadersCollection: () => makeCol(() => mocks.leaders),
}));
vi.mock("@/lib/db/repositories/politicalGroups", () => ({
  politicalGroupsCollection: () => makeCol(() => mocks.groups),
}));
vi.mock("@/lib/db/repositories/gameState", () => ({
  gameStateCollection: () => makeCol(() => [mocks.gameState]),
}));
vi.mock("@/lib/governorOffice/orders/rescindOrder", () => ({
  rescindOrder: mocks.rescindOrder,
}));
vi.mock("@/lib/turn/currentTurn", () => ({
  getCurrentTurn: async () => 100,
}));
vi.mock("@/lib/news", () => ({
  createSystemNewsPost: mocks.createSystemNewsPost,
}));
vi.mock("@/lib/discordWebhooks", () => ({
  sendNewsEvent: mocks.sendNewsEvent,
  DISCORD_COLORS: { scotusRuling: 12345 },
}));

describe("constitutionalChallenge commands", () => {
  const db = {} as Db;

  beforeEach(() => {
    mocks.challenges = [];
    mocks.seats = [];
    mocks.orders = [];
    mocks.legTypes = [];
    mocks.parties = [];
    mocks.officials = [];
    mocks.leaders = [];
    mocks.groups = [];
    mocks.gameState = {
      _id: "current",
      currentTurn: 100,
      pacContributionLawsByCountry: {},
    };
    mocks.rescindOrder.mockClear();
    mocks.createSystemNewsPost.mockClear();
    mocks.sendNewsEvent.mockClear();
  });

  it("rejects filing without standing", async () => {
    const res = await fileConstitutionalChallenge(
      db,
      { _id: new ObjectId(), name: "Citizen" },
      { targetType: "pac_contribution_law", targetId: "US" }
    );
    expect(res).toMatchObject({ ok: false, status: 403 });
  });

  it("files a challenge for an eligible governor and blocks duplicates", async () => {
    const govId = new ObjectId();
    const orderId = new ObjectId();
    mocks.officials.push({ characterId: govId, countryId: "US", officeType: "governor" });
    mocks.orders.push({
      _id: orderId,
      countryId: "US",
      stateId: "CA",
      issuedByName: "Gov Smith",
      issuedAtTurn: 95,
      expiresAtTurn: 119,
      legislationTypeId: "tax_rate",
      effectDirection: 1,
      policyOptionIndexBefore: 1,
      policyOptionIndexAfter: 2,
      status: "active",
    });
    mocks.legTypes.push({ _id: "tax_rate", name: "Income Tax", taxRateChange: true });

    const first = await fileConstitutionalChallenge(
      db,
      { _id: govId, name: "Gov Challenger" },
      { targetType: "governor_executive_order", targetId: orderId.toString() }
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.challenge.status).toBe("pending");
    expect(first.challenge.filedByRole).toBe("governor");
    expect(mocks.createSystemNewsPost).toHaveBeenCalledTimes(1);

    // Cooldown triggers for same filer
    const dup = await fileConstitutionalChallenge(
      db,
      { _id: govId, name: "Gov Challenger" },
      { targetType: "governor_executive_order", targetId: orderId.toString() }
    );
    expect(dup).toMatchObject({ ok: false, status: 409 });
  });

  it("rescinds governor order when SCOTUS strikes it down", async () => {
    const chairId = new ObjectId();
    const orderId = new ObjectId();
    const j1 = new ObjectId();
    const j2 = new ObjectId();
    mocks.parties.push({ countryId: "US", chairId });
    mocks.orders.push({
      _id: orderId,
      countryId: "US",
      stateId: "TX",
      issuedByName: "Gov Texas",
      issuedAtTurn: 98,
      expiresAtTurn: 122,
      legislationTypeId: "reg_law",
      effectDirection: -1,
      policyOptionIndexBefore: 2,
      policyOptionIndexAfter: 1,
      status: "active",
    });
    mocks.seats.push(
      {
        seatNumber: 1,
        countryId: "US",
        justiceMode: "character",
        justiceCharacterId: j1,
        justiceName: "Justice One",
        seatedAt: new Date("2026-01-01T00:00:00Z"),
        economicLean: 2,
        socialLean: 0,
      },
      {
        seatNumber: 2,
        countryId: "US",
        justiceMode: "character",
        justiceCharacterId: j2,
        justiceName: "Justice Two",
        seatedAt: new Date("2026-01-01T00:00:00Z"),
        economicLean: 3,
        socialLean: 0,
      },
      {
        seatNumber: 3,
        countryId: "US",
        justiceMode: "npp",
        justiceNppId: new ObjectId(),
        justiceName: "Justice NPP",
        economicLean: 4,
        socialLean: 0,
      }
    );

    const filed = await fileConstitutionalChallenge(
      db,
      { _id: chairId, name: "Party Chair" },
      { targetType: "governor_executive_order", targetId: orderId.toString() }
    );
    expect(filed.ok).toBe(true);
    if (!filed.ok) return;

    const v1 = await castConstitutionalChallengeVote(
      db,
      { _id: j1, name: "Justice One" },
      filed.challenge._id.toString(),
      "strike_down"
    );
    expect(v1.ok).toBe(true);
    if (!v1.ok) return;
    expect(v1.challenge.status).toBe("struck_down");
    expect(mocks.rescindOrder).toHaveBeenCalledTimes(1);
    expect(mocks.rescindOrder).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        orderId,
        countryId: "US",
        stateId: "TX",
        rescindedByCharacterId: j1,
      })
    );
  });

  it("clears pacContributionLawsByCountry.US when PAC law is struck down", async () => {
    const pacHeadId = new ObjectId();
    const j1 = new ObjectId();
    mocks.groups.push({ countryId: "US", headCharacterId: pacHeadId });
    mocks.gameState.pacContributionLawsByCountry = {
      US: {
        minContributionAnchor: 100,
        maxContributionAnchor: 50_000,
        perCycleContributionCapAnchor: 100_000,
        allowPersonalPacContributions: true,
        allowCampaignFundPacContributions: true,
        allowCorporatePacContributions: false,
      },
    };
    mocks.seats.push({
      seatNumber: 1,
      countryId: "US",
      justiceMode: "character",
      justiceCharacterId: j1,
      justiceName: "Chief Justice",
      seatedAt: new Date("2026-01-01T00:00:00Z"),
      economicLean: 4,
      socialLean: 0,
    });

    const filed = await fileConstitutionalChallenge(
      db,
      { _id: pacHeadId, name: "PAC Head" },
      { targetType: "pac_contribution_law", targetId: "US" }
    );
    expect(filed.ok).toBe(true);
    if (!filed.ok) return;

    const voted = await castConstitutionalChallengeVote(
      db,
      { _id: j1, name: "Chief Justice" },
      filed.challenge._id.toString(),
      "strike_down"
    );
    expect(voted.ok).toBe(true);
    if (!voted.ok) return;
    expect(voted.challenge.status).toBe("struck_down");
    const pacLaws = mocks.gameState.pacContributionLawsByCountry as Record<string, unknown>;
    expect(pacLaws.US).toBeUndefined();

    const list = await listConstitutionalChallenges(db, "US");
    expect(list).toHaveLength(1);
    expect(list[0]?.status).toBe("struck_down");
  });

  it("settles without any player vote when the bench is automated or voting has closed", async () => {
    const chairId = new ObjectId();
    mocks.parties.push({ countryId: "US", chairId });
    mocks.gameState.pacContributionLawsByCountry = { US: { maxContributionAnchor: 1 } };
    const npp = (seatNumber: number) => ({
      seatNumber,
      countryId: "US",
      justiceMode: "npp",
      justiceNppId: new ObjectId(),
      economicLean: 0,
      socialLean: 0,
    });
    const player = {
      seatNumber: 3,
      countryId: "US",
      justiceMode: "character",
      justiceCharacterId: new ObjectId(),
      seatedAt: new Date("2026-01-01T00:00:00Z"),
      economicLean: 0,
      socialLean: 0,
    };
    mocks.seats.push(player);
    const filed = await fileConstitutionalChallenge(
      db,
      { _id: chairId, name: "Party Chair" },
      { targetType: "pac_contribution_law", targetId: "US" }
    );
    expect(filed.ok).toBe(true);
    const now = new Date();
    expect(await settlePendingConstitutionalChallenges(db, 101, now)).toBe(0);
    expect(mocks.challenges[0].status).toBe("pending");
    expect(await settlePendingConstitutionalChallenges(db, 124, now)).toBe(1);
    expect(mocks.challenges[0].status).toBe("upheld");

    mocks.challenges[0].status = "pending";
    mocks.seats.splice(0, mocks.seats.length, npp(1), npp(2));
    expect(await settlePendingConstitutionalChallenges(db, 101, now)).toBe(1);
  });
});
