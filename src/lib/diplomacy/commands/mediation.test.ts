import { ObjectId, type Db } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

const acceptPeace = vi.hoisted(() => vi.fn());
const players = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/military/acceptPeace", () => ({ acceptPeace }));
vi.mock("@/lib/api/headOfGovernment", () => ({
  getHeadOfGovernmentCharacterId: async (_db: unknown, country: string) =>
    players.has(country) ? "leader" : null,
}));
vi.mock("@/lib/wireEvent", () => ({ logWireEvent: vi.fn() }));

import { proposeMediationSummit, respondToMediation } from "./mediation";

const war = {
  _id: "war-1",
  conflictId: 1,
  name: "Test war",
  status: "active",
  hostCountry: "UKR",
  sideA: { label: "A", countries: ["RU"], kind: "state" },
  sideB: { label: "B", countries: ["UKR"], kind: "state" },
  control: 82,
  controlStart: 82,
  startTurn: 1,
};

async function world(exhaustion = 0): Promise<Db> {
  const db = createInMemoryDb() as unknown as Db;
  await db.collection("conflicts").insertOne(structuredClone(war) as never);
  await db.collection("governmentApprovals").insertMany(
    ["RU", "UKR"].map((countryId) => ({
      _id: countryId as never,
      countryId,
      warExhaustion: exhaustion,
    }))
  );
  return db;
}

const propose = (db: Db, mediatorCountry = "TR") =>
  proposeMediationSummit(db, {
    conflictId: "war-1",
    mediatorCountry: mediatorCountry as never,
    actorId: "a",
    actorName: "Mediator",
    clauses: [{ kind: "white_peace" }],
    summary: "Stop the fighting now",
    currentTurn: 10,
  });

beforeEach(() => {
  players.clear();
  acceptPeace.mockReset().mockResolvedValue({ applied: true, resolved: true });
});

describe("mediation", () => {
  it("ends the war once both player governments sign", async () => {
    players.add("RU").add("UKR");
    const db = await world();
    const opened = await propose(db);
    if (!opened.ok) throw new Error(opened.error);
    const mediationId = opened.mediation._id.toHexString();
    const answer = (countryId: string) =>
      respondToMediation(db, {
        mediationId,
        countryId: countryId as never,
        action: "accept",
        currentTurn: 11,
      });

    expect(await answer("RU")).toMatchObject({ ok: true, warResolved: false });
    expect(acceptPeace).not.toHaveBeenCalled();
    expect(await answer("UKR")).toMatchObject({ ok: true, warResolved: true });
    expect(acceptPeace).toHaveBeenCalledTimes(1);
    expect(acceptPeace.mock.calls[0][1]).toMatchObject({
      _id: new ObjectId(mediationId),
      term: { kind: "white_peace" },
    });
    expect(await answer("UKR")).toMatchObject({ ok: false });
  });

  it("does not let one government sign for the other, or an outsider sign at all", async () => {
    players.add("RU").add("UKR");
    const db = await world();
    const opened = await propose(db);
    if (!opened.ok) throw new Error(opened.error);
    const mediationId = opened.mediation._id.toHexString();
    const accept = { mediationId, action: "accept" as const, currentTurn: 11 };
    await respondToMediation(db, { ...accept, countryId: "RU" as never });
    await respondToMediation(db, { ...accept, countryId: "RU" as never });
    expect(acceptPeace).not.toHaveBeenCalled();
    expect(await respondToMediation(db, { ...accept, countryId: "US" as never })).toMatchObject({
      ok: false,
    });
  });

  it("lets computer governments answer at once", async () => {
    expect(await propose(await world())).toMatchObject({
      ok: true,
      mediation: { status: "rejected", rejectedBy: "RU" },
    });
    expect(acceptPeace).not.toHaveBeenCalled();
    expect(await propose(await world(-10))).toMatchObject({ ok: true, warResolved: true });
  });

  it("refuses a belligerent mediator and a second package too soon", async () => {
    const db = await world();
    expect(await propose(db, "RU")).toMatchObject({ ok: false });
    await propose(db);
    expect(await propose(db)).toMatchObject({ ok: false });
  });

  it("does not open a package that has lapsed", async () => {
    players.add("RU").add("UKR");
    const db = await world();
    const opened = await propose(db);
    if (!opened.ok) throw new Error(opened.error);
    expect(
      await respondToMediation(db, {
        mediationId: opened.mediation._id.toHexString(),
        countryId: "RU" as never,
        action: "accept",
        currentTurn: 46,
      })
    ).toMatchObject({ ok: false });
  });
});
