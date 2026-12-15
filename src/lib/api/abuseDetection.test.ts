import { ObjectId, type Db } from "mongodb";
import { describe, it, expect, vi } from "vitest";
import {
  templatizePath,
  detectPolling,
  detectEnumeration,
  analyzeActor,
  detectAbuse,
  scanApiAbuse,
  actorOf,
  persistApiAbuseScan,
  getLatestApiAbuseScan,
  type AccessRow,
} from "./abuseDetection";

function row(over: Partial<AccessRow> & { timestamp: Date }): AccessRow {
  return {
    path: "/api/public/v1/elections",
    method: "GET",
    ip: "203.0.113.7",
    userId: null,
    keyId: null,
    ...over,
  };
}

describe("templatizePath", () => {
  it("collapses numeric and ObjectId segments to :id", () => {
    expect(templatizePath("/api/public/v1/elections/507f1f77bcf86cd799439011")).toBe(
      "/api/public/v1/elections/:id"
    );
    expect(templatizePath("/api/public/v1/character/42/career")).toBe(
      "/api/public/v1/character/:id/career"
    );
  });

  it("recognizes upper-case ObjectIds and decimal IDs of any length", () => {
    expect(templatizePath("/507F1F77BCF86CD799439011/1234567890123456789012345/")).toBe(
      "/:id/:id/"
    );
    expect(templatizePath("/123abc/17x/１２//")).toBe("/123abc/17x/１２//");
  });

  it("leaves id-free paths untouched", () => {
    expect(templatizePath("/api/public/v1/leaderboard")).toBe("/api/public/v1/leaderboard");
  });
});

describe("actorOf", () => {
  it("prefers userId, then keyId, then ip", () => {
    expect(actorOf(row({ userId: "u1", keyId: "k1", timestamp: new Date() }))).toEqual({
      actor: "u1",
      actorType: "user",
    });
    expect(actorOf(row({ keyId: "k1", timestamp: new Date() }))).toEqual({
      actor: "k1",
      actorType: "key",
    });
    expect(actorOf(row({ ip: "1.2.3.4", timestamp: new Date() }))).toEqual({
      actor: "1.2.3.4",
      actorType: "ip",
    });
  });
});

describe("detectPolling", () => {
  it("flags a near-constant cadence above the sample floor", () => {
    const base = 1_700_000_000_000;
    const ts = Array.from({ length: 30 }, (_, i) => base + i * 5000); // every 5s, exact
    const signal = detectPolling(ts);
    expect(signal).not.toBeNull();
    expect(signal!.intervalMs).toBe(5000);
    expect(signal!.coefficientOfVariation).toBeLessThanOrEqual(0.1);
  });

  it("ignores irregular human-like cadence", () => {
    const base = 1_700_000_000_000;
    const gaps = [1000, 9000, 300, 60_000, 2000, 45_000, 800, 30_000, 5000, 120_000];
    let t = base;
    const ts = [base, ...gaps.map((g) => (t += g))];
    // pad to clear the sample floor with more irregular gaps
    for (let i = 0; i < 20; i++) ts.push((t += 1000 + Math.round(Math.random() * 50_000)));
    expect(detectPolling(ts)).toBeNull();
  });

  it("returns null below the sample floor", () => {
    expect(detectPolling([1, 2, 3])).toBeNull();
  });

  it("returns null for a simultaneous burst (zero mean interval)", () => {
    const ts = Array.from({ length: 30 }, () => 1_700_000_000_000);
    expect(detectPolling(ts)).toBeNull();
  });
});

describe("detectEnumeration", () => {
  it("flags many distinct ids under one template", () => {
    const rows = Array.from({ length: 35 }, (_, i) =>
      row({ path: `/api/public/v1/elections/${i}`, timestamp: new Date() })
    );
    const signals = detectEnumeration(rows);
    expect(signals).toHaveLength(1);
    expect(signals[0].template).toBe("/api/public/v1/elections/:id");
    expect(signals[0].distinctIds).toBe(35);
  });

  it("does not flag a handful of ids", () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      row({ path: `/api/public/v1/elections/${i}`, timestamp: new Date() })
    );
    expect(detectEnumeration(rows)).toHaveLength(0);
  });
});

describe("analyzeActor / detectAbuse", () => {
  it("returns null when nothing fires", () => {
    const rows = [row({ timestamp: new Date() })];
    expect(analyzeActor(rows)).toBeNull();
  });

  it("flags high volume", () => {
    const rows = Array.from({ length: 600 }, () => row({ timestamp: new Date() }));
    const finding = analyzeActor(rows, { highVolume: 600 });
    expect(finding).not.toBeNull();
    expect(finding!.signals.some((s) => s.type === "high_volume")).toBe(true);
  });

  it("groups by actor and sorts by request count", () => {
    const base = 1_700_000_000_000;
    const enumerator = Array.from({ length: 35 }, (_, i) =>
      row({ userId: "heavy", path: `/api/public/v1/character/${i}`, timestamp: new Date(base + i) })
    );
    const quiet = [row({ userId: "light", timestamp: new Date(base) })];
    const findings = detectAbuse([...quiet, ...enumerator]);
    expect(findings).toHaveLength(1);
    expect(findings[0].actor).toBe("heavy");
    expect(findings[0].signals.some((s) => s.type === "id_enumeration")).toBe(true);
  });
});

describe("scanApiAbuse", () => {
  function compare(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  it("streams a high-cardinality window with exact signal counts and ordering", async () => {
    const base = Date.now() - 60_000;
    const rows = [
      ...Array.from({ length: 1_600 }, (_, i) =>
        row({ userId: `quiet-${i}`, timestamp: new Date(base + i) })
      ),
      ...Array.from({ length: 1_800 }, (_, i) =>
        row({
          userId: "heavy",
          keyId: "ignored",
          path: i % 2 === 0 ? `/z/${i / 2}` : `/a/${Math.floor(i / 2) % 700}`,
          timestamp: new Date(base + i * 10 + (i % 2)),
        })
      ),
      ...Array.from({ length: 40 }, (_, i) =>
        row({ keyId: "shared", path: `/first/${i % 30}`, timestamp: new Date(base + i * 500) })
      ),
      ...Array.from({ length: 40 }, (_, i) =>
        row({ userId: "shared", ip: "", timestamp: new Date(base + 1 + i * 500) })
      ),
      ...Array.from({ length: 20 }, (_, i) =>
        row({ userId: "", keyId: "", ip: "", timestamp: new Date(base + i * 100) })
      ),
      ...Array.from({ length: 650 }, () => row({ ip: "burst", timestamp: new Date(base) })),
    ].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

    const groups = new Map<string, { _id: ObjectId; row: AccessRow }[]>();
    for (const access of rows) {
      const identity = actorOf(access);
      const key = `${identity.actorType}:${identity.actor}`;
      const entry = { _id: new ObjectId(), row: access };
      const group = groups.get(key);
      if (group) group.push(entry);
      else groups.set(key, [entry]);
    }

    async function* events() {
      for (const key of [...groups.keys()].sort(compare)) {
        const group = groups.get(key)!;
        const identity = actorOf(group[0].row);
        const firstAt = group[0].row.timestamp;
        const lastAt = group[group.length - 1].row.timestamp;
        const requestCount = group.length;

        for (const { _id, row } of group) {
          yield {
            _id,
            identity,
            firstAt,
            lastAt,
            requestCount,
            timestamp: row.timestamp,
            event: {},
          };
        }
        const paths = group
          .map(({ _id, row }) => ({
            _id,
            timestamp: row.timestamp,
            event: { path: row.path, template: templatizePath(row.path) },
          }))
          .filter(({ event }) => event.template.includes(":id"))
          .sort(
            (a, b) =>
              compare(a.event.template, b.event.template) || compare(a.event.path, b.event.path)
          );
        for (const path of paths) {
          yield { ...path, identity, firstAt, lastAt, requestCount };
        }
      }
    }

    const aggregate = vi.fn().mockImplementation(events);
    const db = { collection: () => ({ aggregate }) } as unknown as Db;
    const result = await scanApiAbuse(db);

    expect(result.scannedRows).toBe(rows.length);
    expect(result.findings).toEqual(detectAbuse(rows));
    expect(result.findings[0].signals).toContainEqual({
      type: "id_enumeration",
      template: "/a/:id",
      distinctIds: 700,
      threshold: 30,
    });
    expect(aggregate).toHaveBeenCalledOnce();
    expect(aggregate).toHaveBeenCalledWith(
      expect.arrayContaining([
        { $match: { timestamp: { $gte: expect.any(Date) } } },
        { $setWindowFields: expect.objectContaining({ partitionBy: "$identity" }) },
        {
          $sort: {
            "identity.actorType": 1,
            "identity.actor": 1,
            "event.template": 1,
            "event.path": 1,
            timestamp: 1,
            _id: 1,
          },
        },
      ]),
      { allowDiskUse: true, batchSize: 256, collation: { locale: "simple" } }
    );
  });
});

describe("persistence helpers", () => {
  function dbWith(insertOne: ReturnType<typeof vi.fn>) {
    const collections: Record<string, unknown> = {
      apiAccessLog: {
        aggregate: () => [],
      },
      apiAbuseScans: { insertOne },
    };
    return { collection: (name: string) => collections[name] } as never;
  }

  it("persistApiAbuseScan writes a scan summary doc", async () => {
    const insertOne = vi.fn().mockResolvedValue({ insertedId: "s1" });
    const scan = await persistApiAbuseScan(dbWith(insertOne));
    expect(insertOne).toHaveBeenCalledTimes(1);
    const doc = insertOne.mock.calls[0][0];
    expect(doc.detectedAt).toBeInstanceOf(Date);
    expect(doc.flaggedActors).toBe(0);
    expect(scan.findings).toEqual([]);
  });

  it("getLatestApiAbuseScan returns the most recent doc or null", async () => {
    const latestDoc = {
      detectedAt: new Date("2026-06-13T00:00:00Z"),
      windowMs: 3_600_000,
      scannedRows: 5,
      flaggedActors: 1,
      findings: [],
    };
    const db = {
      collection: () => ({
        find: () => ({ sort: () => ({ limit: () => ({ next: async () => latestDoc }) }) }),
      }),
    } as never;
    const result = await getLatestApiAbuseScan(db);
    expect(result?.flaggedActors).toBe(1);

    const emptyDb = {
      collection: () => ({
        find: () => ({ sort: () => ({ limit: () => ({ next: async () => null }) }) }),
      }),
    } as never;
    expect(await getLatestApiAbuseScan(emptyDb)).toBeNull();
  });
});
