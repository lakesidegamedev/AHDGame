import type { Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

const multiplier = vi.hoisted(() => ({ value: 1 }));
vi.mock("./refugeeAdmission", () => ({
  loadRefugeeAdmissionAuthorization: async () => ({
    basis: "humanitarian-response",
    admissionMultiplier: multiplier.value,
    laws: [],
  }),
}));
vi.mock("@/lib/demographics/worldEpoch", () => ({
  ensureDemographicWorldEpoch: async () => "epoch",
}));

import { completeWarRefuge, loadPendingWarRefuge, openWarRefuge } from "./warRefuge";

async function world(status = "active"): Promise<Db> {
  const db = createInMemoryDb() as unknown as Db;
  await db.collection("conflicts").insertOne({
    _id: "war-1" as never,
    status,
    hostCountry: "UKR",
    sideA: { countries: ["RU"] },
    sideB: { countries: ["UKR"] },
  });
  await db.collection("gameState").insertOne({ _id: "current" as never, currentTurn: 10 });
  await db.collection("states").insertMany([
    { _id: "host" as never, countryId: "FR", population: 1_000_000 },
    { _id: "origin" as never, countryId: "UKR", population: 1_000_000 },
  ]);
  await db.collection("federalBudget").insertOne({ countryId: "FR", gdp: 1e9 });
  return db;
}
const open = (db: Db, hostCountry = "FR") =>
  openWarRefuge(db, { conflictId: "war-1", hostCountry: hostCountry as never, scale: "open" });

describe("war refuge", () => {
  it("queues one bounded order and closes it when carried out", async () => {
    multiplier.value = 1;
    const db = await world();
    const opened = await open(db);
    expect(opened).toMatchObject({
      ok: true,
      order: { origin: "war", originCountryId: "UKR", requestedPeople: 3000, effectiveTurn: 11 },
    });
    expect(await loadPendingWarRefuge(db, "epoch", 10)).toHaveLength(0);
    const due = await loadPendingWarRefuge(db, "epoch", 11);
    expect(due).toHaveLength(1);
    expect(await open(db)).toMatchObject({ ok: false });
    await completeWarRefuge(db, due);
    expect(await loadPendingWarRefuge(db, "epoch", 12)).toHaveLength(0);
  });

  it("refuses belligerents, closed asylum law and finished wars", async () => {
    multiplier.value = 1;
    expect(await open(await world(), "RU")).toMatchObject({ ok: false });
    expect(await open(await world("resolved"))).toMatchObject({ ok: false });
    multiplier.value = 0;
    expect(await open(await world())).toMatchObject({ ok: false });
  });
});
