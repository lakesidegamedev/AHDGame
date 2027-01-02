import { ObjectId } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { fileJapanCourtCase, voteJapanCourtCase } from "./commands";
import { resolveJapanCourtTurn } from "./turn";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/country/countryTier", () => ({ getFullSimulationCountryIds: async () => ["JP"] }));

describe("Japan’s Supreme Court docket", () => {
  it("vacates a challenged national law once when a Grand Bench majority votes for relief", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const petitioner = { _id: new ObjectId(), countryId: "JP", name: "Petitioner" };
    const judges = Array.from({ length: 9 }, (_, i) => ({
      _id: new ObjectId(),
      countryId: "JP",
      name: `Justice ${i + 1}`,
      currentOffice: null,
    }));
    const lawId = new ObjectId();
    const foreignLawId = new ObjectId();
    const earlierLawId = new ObjectId();
    const [billId, earlierBillId] = [new ObjectId(), new ObjectId()];
    memory.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
    memory.seed("characters", judges);
    memory.seed("enactedLaws", [
      {
        _id: lawId,
        billId,
        title: "National program",
        countryId: "JP",
        scope: "national",
        legislationTypeId: "jp.program",
        policyOptionIndex: 2,
      },
      {
        _id: earlierLawId,
        billId: earlierBillId,
        title: "Earlier program",
        countryId: "JP",
        scope: "national",
        legislationTypeId: "jp.program",
        policyOptionIndex: 0,
        repealedAt: new Date("2026-12-01T00:00:00Z"),
      },
      { _id: foreignLawId, title: "Foreign program", countryId: "US", scope: "national" },
    ]);
    memory.seed("legislationTypes", [
      {
        _id: "jp.program",
        policyOptions: [0, 1, 2].map((i) => ({
          id: `level-${i}`,
          economic: i,
          social: 0,
          effectDirection: i - 1,
        })),
      },
    ]);
    memory.seed("statePolicies", [
      {
        _id: new ObjectId(),
        stateId: "jp_national",
        countryId: "JP",
        legislationTypeId: "jp.program",
        policyOptionId: "level-2",
        policyOptionIndex: 2,
        economic: 2,
        enactedBy: { kind: "bill", id: billId },
      },
    ]);
    memory.seed("japanSupremeCourt", [
      {
        _id: "bench",
        kind: "bench",
        members: Object.fromEntries(
          judges.map((judge, i) => [
            String(i + 1),
            { characterId: judge._id, name: judge.name, appointedTurn: 1 },
          ])
        ),
      },
    ]);

    const grounds =
      "The challenged measure exceeds the statutory authority granted to the government.";
    await expect(
      fileJapanCourtCase(db, petitioner, { kind: "law", targetId: foreignLawId, grounds })
    ).rejects.toThrow();
    const filed = await fileJapanCourtCase(db, petitioner, {
      kind: "law",
      targetId: lawId,
      grounds,
    });
    await expect(
      fileJapanCourtCase(db, petitioner, { kind: "law", targetId: lawId, grounds })
    ).rejects.toThrow();
    for (const judge of judges) await voteJapanCourtCase(db, judge, filed.id, "vacate");
    const now = new Date("2026-12-17T01:00:00Z");
    expect(await resolveJapanCourtTurn(db, filed.closesTurn, now)).toBe(1);
    expect(await resolveJapanCourtTurn(db, filed.closesTurn, now)).toBe(0);
    expect(await db.collection("enactedLaws").findOne({ _id: lawId })).toMatchObject({
      repealedAt: now,
    });
    expect(await db.collection("enactedLaws").findOne({ _id: earlierLawId })).not.toHaveProperty(
      "repealedAt"
    );
    expect(memory.collection("statePolicies").docs[0]).toMatchObject({
      policyOptionId: "level-0",
      policyOptionIndex: 0,
      economic: 0,
      effectDirection: -1,
    });
    expect(await db.collection("enactedLaws").findOne({ _id: foreignLawId })).not.toHaveProperty(
      "repealedAt"
    );
    const decided = await db
      .collection<{ _id: string }>("japanSupremeCourt")
      .findOne({ _id: filed.id });
    expect(decided).toMatchObject({ status: "decided", result: { judgment: "vacated" } });
  });
});
