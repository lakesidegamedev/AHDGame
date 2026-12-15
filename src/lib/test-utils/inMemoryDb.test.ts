import { describe, expect, it } from "vitest";
import { createInMemoryDb } from "./inMemoryDb";
import { plantCapacityDeltaPipeline } from "@/lib/corporations/plantLedger";
import { plantSizeUnits } from "@/lib/constants/facilityQuantum";

describe("inMemoryDb document paths", () => {
  it("compares string cursor keys lexically without matching numeric fields", async () => {
    const db = createInMemoryDb();
    db.seed("cursorRows", [{ _id: "tax:1" }, { _id: "tax:2" }, { _id: "tax:3" }, { _id: 2 }]);
    expect(
      (
        await db
          .collection("cursorRows")
          .find({ _id: { $gt: "tax:1", $lte: "tax:2" } })
          .toArray()
      ).map((row) => row._id)
    ).toEqual(["tax:2"]);
    expect(
      (
        await db
          .collection("cursorRows")
          .find({ _id: { $gte: "tax:2", $lt: "tax:3" } })
          .toArray()
      ).map((row) => row._id)
    ).toEqual(["tax:2"]);
  });
  it("upserts a capacity pipeline and replays it against the same identity", async () => {
    const db = createInMemoryDb();
    const filter = { stateId: "US-CA", sectorType: "manufacturing" };
    const pipeline = [
      { $set: { headroom: { $max: [0, { $subtract: [{ $ifNull: ["$headroom", 100] }, 20] }] } } },
      { $set: { revenue: { $multiply: ["$headroom", 10] } } },
    ];
    const collection = db.collection("pools");
    expect(await collection.updateOne(filter, pipeline, { upsert: true })).toMatchObject({
      matchedCount: 0,
      upsertedCount: 1,
    });
    expect(await collection.findOne(filter)).toMatchObject({
      ...filter,
      headroom: 80,
      revenue: 800,
    });
    expect(await collection.updateOne(filter, pipeline, { upsert: true })).toMatchObject({
      matchedCount: 1,
      upsertedCount: 0,
    });
    expect(await collection.findOne(filter)).toMatchObject({ headroom: 60, revenue: 600 });
    expect(collection.docs).toHaveLength(1);
  });

  it("evaluates each pipeline stage from its input for findOneAndUpdate upserts", async () => {
    const db = createInMemoryDb();
    const result = await db
      .collection("pools")
      .findOneAndUpdate(
        { _id: "pool", stock: 10 },
        [
          { $set: { stock: { $subtract: ["$stock", 3] }, openingStock: "$stock" } },
          { $set: { closingStock: "$stock" } },
        ],
        { upsert: true, returnDocument: "after" }
      );
    expect(result).toEqual({ _id: "pool", stock: 7, openingStock: 10, closingStock: 7 });
  });

  it("applies real capacity pipelines and derives the ledger from the updated stock", async () => {
    const db = createInMemoryDb();
    const quantum = plantSizeUnits("manufacturing");
    db.seed("sectors", [{ _id: "plant", capitalStock: quantum * 1.5 }]);
    await db
      .collection("sectors")
      .updateOne(
        { _id: "plant" },
        plantCapacityDeltaPipeline({ sectorType: "manufacturing" }, quantum * 1.25)
      );
    expect(db.collection("sectors").docs[0]).toMatchObject({
      capitalStock: quantum * 2.75,
      plantCount: 2,
      plantUnitRemainder: quantum * 0.75,
    });
    await db
      .collection("sectors")
      .updateOne(
        { _id: "plant" },
        plantCapacityDeltaPipeline({ sectorType: "manufacturing" }, -quantum * 2)
      );
    expect(db.collection("sectors").docs[0]).toMatchObject({
      capitalStock: quantum * 0.75,
      plantCount: 1,
      plantUnitRemainder: 0,
    });
    await db
      .collection("sectors")
      .updateOne(
        { _id: "plant" },
        plantCapacityDeltaPipeline({ sectorType: "manufacturing" }, -quantum)
      );
    expect(db.collection("sectors").docs[0]).toMatchObject({
      capitalStock: 0,
      plantCount: 0,
      plantUnitRemainder: 0,
    });
  });
  it("evaluates only the selected conditional branch", async () => {
    const db = createInMemoryDb();
    db.seed("ratios", [{ _id: "zero", divisor: 0 }]);
    await db.collection("ratios").updateOne({ _id: "zero" }, [
      {
        $set: {
          ratio: { $cond: [{ $eq: ["$divisor", 0] }, null, { $divide: [1, "$divisor"] }] },
        },
      },
    ]);
    expect(db.collection("ratios").docs[0].ratio).toBeNull();
  });
  it("sorts a find cursor before limiting the latest revision", async () => {
    const db = createInMemoryDb();
    db.seed("revisions", [
      { _id: "first", source: "CS", revision: 1 },
      { _id: "other", source: "YU", revision: 9 },
      { _id: "latest", source: "CS", revision: 3 },
      { _id: "second", source: "CS", revision: 2 },
    ]);
    expect(
      await db
        .collection("revisions")
        .find({ source: "CS" })
        .sort({ revision: -1 })
        .limit(1)
        .toArray()
    ).toEqual([{ _id: "latest", source: "CS", revision: 3 }]);
  });
  it("sorts equal dates by the next key and keeps missing values below dates", async () => {
    const db = createInMemoryDb();
    db.seed("events", [
      { _id: "later-tie", at: new Date(10), sequence: 2 },
      { _id: "missing", sequence: 0 },
      { _id: "earlier-tie", at: new Date(10), sequence: 1 },
      { _id: "newest", at: new Date(20), sequence: 3 },
    ]);
    expect(
      (await db.collection("events").find({}).sort({ at: -1, sequence: 1 }).toArray()).map(
        (row) => row._id
      )
    ).toEqual(["newest", "earlier-tie", "later-tie", "missing"]);
  });
  it("applies ordinary nested updates", async () => {
    const db = createInMemoryDb();
    db.seed("items", [{ _id: "one", nested: { value: 1 } }]);

    await db
      .collection("items")
      .updateOne({ _id: "one" }, { $set: { "nested.value": 2, "nested.extra": true } });

    expect(db.collection("items").docs[0]).toMatchObject({
      nested: { value: 2, extra: true },
    });
  });

  it("matches dotted paths into arrays when any element matches", async () => {
    const db = createInMemoryDb();
    db.seed("corps", [
      { _id: "holder", shareholders: [{ corporationId: "tgt", shares: 10 }] },
      { _id: "plain", shareholders: [{ corporationId: "other", shares: 5 }] },
    ]);

    expect(
      await db.collection("corps").countDocuments({ "shareholders.corporationId": "tgt" })
    ).toBe(1);
    expect(
      await db.collection("corps").countDocuments({ "shareholders.corporationId": "missing" })
    ).toBe(0);
  });

  it("pulls array elements by selector and treats a missing element as a no-op", async () => {
    const db = createInMemoryDb();
    db.seed("funds", [
      { _id: "f", holdings: [{ corporationId: "tgt" }, { corporationId: "kept" }] },
    ]);

    const pulled = await db
      .collection("funds")
      .updateOne({ _id: "f" }, { $pull: { holdings: { corporationId: "tgt" } } });
    expect(pulled.matchedCount).toBe(1);
    expect(db.collection("funds").docs[0]).toMatchObject({ holdings: [{ corporationId: "kept" }] });

    const repulled = await db
      .collection("funds")
      .updateOne({ _id: "f" }, { $pull: { holdings: { corporationId: "tgt" } } });
    expect(repulled.matchedCount).toBe(1);
    expect(db.collection("funds").docs[0]).toMatchObject({ holdings: [{ corporationId: "kept" }] });
  });

  it.each(["__proto__.polluted", "constructor.prototype.polluted"])(
    "rejects prototype-polluting update path %s",
    async (path) => {
      const db = createInMemoryDb();
      db.seed("items", [{ _id: "one" }]);

      await expect(
        db.collection("items").updateOne({ _id: "one" }, { $set: { [path]: true } })
      ).rejects.toThrow("unsafe document path");
      expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    }
  );
});

describe("inMemoryDb — driver surface used by bootstrapGameWorld", () => {
  it("findOneAndUpdate honours upsert and returns the new doc", async () => {
    const db = createInMemoryDb();
    const res = await db
      .collection("counters")
      .findOneAndUpdate(
        { _id: "party_US" },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: "after" }
      );
    expect(res).toMatchObject({ _id: "party_US", seq: 1 });

    const again = await db
      .collection("counters")
      .findOneAndUpdate(
        { _id: "party_US" },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: "after" }
      );
    expect(again).toMatchObject({ seq: 2 });
  });

  it("replaceOne swaps the body but keeps _id", async () => {
    const db = createInMemoryDb();
    db.seed("budgets", [{ _id: "US", fiscalYear: 1991, gdp: 1 }]);

    const res = await db
      .collection("budgets")
      .replaceOne({ _id: "US" }, { fiscalYear: 2019, gdp: 2 });

    expect(res.modifiedCount).toBe(1);
    expect(await db.collection("budgets").findOne({ _id: "US" })).toEqual({
      _id: "US",
      fiscalYear: 2019,
      gdp: 2,
    });
  });

  it("replaceOne upserts when asked and nothing matches", async () => {
    const db = createInMemoryDb();

    const res = await db
      .collection("budgets")
      .replaceOne({ _id: "UK" }, { gdp: 3 }, { upsert: true });

    expect(res.upsertedCount).toBe(1);
    expect(await db.collection("budgets").findOne({ _id: "UK" })).toEqual({ _id: "UK", gdp: 3 });
  });

  it("distinct returns unique values, filtered", async () => {
    const db = createInMemoryDb();
    db.seed("militaryUnits", [
      { _id: 1, countryId: "US", branch: "army" },
      { _id: 2, countryId: "US", branch: "army" },
      { _id: 3, countryId: "US", branch: "navy" },
      { _id: 4, countryId: "UK", branch: "raf" },
    ]);

    const branches = await db.collection("militaryUnits").distinct("branch", { countryId: "US" });

    expect([...branches].sort()).toEqual(["army", "navy"]);
  });

  it("indexes() resolves to an array so callers can .catch()", async () => {
    const db = createInMemoryDb();
    await expect(db.collection("crises").indexes()).resolves.toEqual([]);
  });

  it("drops both reference documents and their secondary indexes", async () => {
    const db = createInMemoryDb();
    const collection = db.seed("resources", [{ _id: "CA", oil: 100 }]);
    await collection.createIndex({ oil: 1 }, { name: "resource_ceiling" });
    await collection.drop();
    expect(await collection.countDocuments()).toBe(0);
    expect(await collection.indexes()).toEqual([]);
  });

  it("reports Mongo IndexNotFound metadata when a migration drops an absent index", async () => {
    const db = createInMemoryDb();
    await expect(db.collection("sectors").dropIndex("legacy_identity")).rejects.toMatchObject({
      code: 27,
      codeName: "IndexNotFound",
    });
    await db.collection("sectors").createIndex({ stateId: 1 }, { name: "legacy_identity" });
    await expect(db.collection("sectors").dropIndex("legacy_identity")).resolves.toBeUndefined();
    expect(await db.collection("sectors").indexes()).toEqual([]);
  });

  it("find() cursor is async-iterable", async () => {
    const db = createInMemoryDb();
    db.seed("users", [{ _id: 1 }, { _id: 2 }]);

    const seen: unknown[] = [];
    for await (const doc of db.collection("users").find({})) seen.push(doc);

    expect(seen).toHaveLength(2);
  });
});

describe("inMemoryDb — query and update operators", () => {
  it("matches null and missing fields like Mongo equality, $eq, $in, and $ne", async () => {
    const db = createInMemoryDb();
    const coll = db.collection("items");
    coll.docs.push(
      { _id: "null", value: null },
      { _id: "missing" },
      { _id: "text", value: "present" },
      { _id: "empty-array", value: [] },
      { _id: "array-with-null", value: ["present", null] },
      { _id: "array-without-null", value: ["present"] }
    );

    expect((await coll.find({ value: null }).toArray()).map((row) => row._id)).toEqual([
      "null",
      "missing",
      "array-with-null",
    ]);
    expect((await coll.find({ value: { $eq: null } }).toArray()).map((row) => row._id)).toEqual([
      "null",
      "missing",
      "array-with-null",
    ]);
    expect((await coll.find({ value: { $in: [null] } }).toArray()).map((row) => row._id)).toEqual([
      "null",
      "missing",
      "array-with-null",
    ]);
    expect((await coll.find({ value: { $ne: null } }).toArray()).map((row) => row._id)).toEqual([
      "text",
      "empty-array",
      "array-without-null",
    ]);
  });

  it("$regex matches strings, honouring $options: 'i'", async () => {
    const db = createInMemoryDb();
    db.seed("parties", [
      { _id: 1, name: "Labour" },
      { _id: 2, name: "Conservative" },
    ]);

    expect(await db.collection("parties").findOne({ name: { $regex: "^Lab" } })).toMatchObject({
      _id: 1,
    });
    expect(
      await db.collection("parties").findOne({ name: { $regex: "^lab", $options: "i" } })
    ).toMatchObject({ _id: 1 });
    expect(await db.collection("parties").findOne({ name: { $regex: "^zz" } })).toBeNull();
    expect(await db.collection("parties").findOne({ name: { $regex: /^lab/i } })).toMatchObject({
      _id: 1,
    });
  });

  it("$not inverts a nested operator expression", async () => {
    const db = createInMemoryDb();
    db.seed("states", [
      { _id: "CA", houseDistricts: 52 },
      { _id: "WY", houseDistricts: 1 },
    ]);

    const rows = await db
      .collection("states")
      .find({ houseDistricts: { $not: { $gt: 10 } } })
      .toArray();

    expect(rows.map((r) => r._id)).toEqual(["WY"]);
  });

  it("$type matches BSON-ish aliases", async () => {
    const db = createInMemoryDb();
    db.seed("states", [{ _id: "CA", gdp: 3 }, { _id: "TX", gdp: "3" }, { _id: "NY" }]);

    const nums = await db
      .collection("states")
      .find({ gdp: { $type: "number" } })
      .toArray();
    const strs = await db
      .collection("states")
      .find({ gdp: { $type: "string" } })
      .toArray();

    expect(nums.map((r) => r._id)).toEqual(["CA"]);
    expect(strs.map((r) => r._id)).toEqual(["TX"]);
  });

  it("$mul multiplies, treating a missing field as 0", async () => {
    const db = createInMemoryDb();
    db.seed("states", [{ _id: "CA", gdp: 10 }, { _id: "NY" }]);

    await db.collection("states").updateMany({}, { $mul: { gdp: 2 } });

    expect(await db.collection("states").findOne({ _id: "CA" })).toMatchObject({ gdp: 20 });
    expect(await db.collection("states").findOne({ _id: "NY" })).toMatchObject({ gdp: 0 });
  });

  it("bulkWrite accepts replaceOne alongside updateOne and insertOne", async () => {
    const db = createInMemoryDb();
    db.seed("laws", [{ _id: 1, title: "old" }]);

    await db
      .collection("laws")
      .bulkWrite([
        { replaceOne: { filter: { _id: 1 }, replacement: { title: "new" } } },
        { insertOne: { document: { _id: 2, title: "second" } } },
      ]);

    expect(await db.collection("laws").findOne({ _id: 1 })).toEqual({ _id: 1, title: "new" });
    expect(await db.collection("laws").countDocuments()).toBe(2);
  });

  it("still throws on a genuinely unknown operator", async () => {
    // The file's contract: throw on the unrecognised rather than silently match
    // nothing, which is what would let a conservation test pass while lying.
    const db = createInMemoryDb();
    db.seed("x", [{ _id: 1, a: 1 }]);

    await expect(db.collection("x").findOne({ a: { $bogus: 1 } })).rejects.toThrow(
      /unsupported operator/
    );
  });
});

describe("bulkWrite update/delete many", () => {
  it("applies updateMany within a bulk batch", async () => {
    // seedUnions assigns representing unions with a bulk updateMany; without
    // this the whole bootstrap died there.
    const db = createInMemoryDb();
    const coll = db.collection("corporateSectors");
    await coll.insertOne({ countryId: "US", sectorType: "steel", representingUnionId: null });
    await coll.insertOne({ countryId: "US", sectorType: "steel", representingUnionId: null });
    await coll.insertOne({ countryId: "UK", sectorType: "steel", representingUnionId: null });

    const res = await coll.bulkWrite([
      {
        updateMany: {
          filter: { countryId: "US", sectorType: "steel", representingUnionId: null },
          update: { $set: { representingUnionId: "u1" } },
        },
      },
    ]);

    expect(res.modifiedCount).toBe(2);
    expect(res.matchedCount).toBe(2);
    expect(await coll.countDocuments({ representingUnionId: "u1" })).toBe(2);
    expect(await coll.countDocuments({ representingUnionId: null })).toBe(1);
  });

  it("applies deleteMany and deleteOne within a bulk batch", async () => {
    const db = createInMemoryDb();
    const coll = db.collection("things");
    await coll.insertOne({ tag: "a" });
    await coll.insertOne({ tag: "a" });
    await coll.insertOne({ tag: "b" });
    await coll.insertOne({ tag: "b" });

    await coll.bulkWrite([{ deleteMany: { filter: { tag: "a" } } }]);
    expect(await coll.countDocuments({})).toBe(2);

    await coll.bulkWrite([{ deleteOne: { filter: { tag: "b" } } }]);
    expect(await coll.countDocuments({ tag: "b" })).toBe(1);
  });

  it("still refuses an operation it does not model", async () => {
    // The file's invariant: throw rather than silently match nothing.
    const db = createInMemoryDb();
    await expect(
      db.collection("things").bulkWrite([{ replaceMany: { filter: {}, replacement: {} } } as never])
    ).rejects.toThrow(/unsupported bulk op/);
  });

  it("appends another collection's pipeline output with $unionWith", async () => {
    const db = createInMemoryDb();
    db.seed("history", [
      { corporationId: "a", turn: 10 },
      { corporationId: "a", turn: 2 },
      { corporationId: "b", turn: 1 },
    ]);
    const rows = await db
      .collection("history")
      .aggregate([
        { $match: { turn: { $gte: 5 } } },
        {
          $unionWith: {
            coll: "history",
            pipeline: [{ $match: { turn: { $lt: 5 } } }, { $sort: { turn: -1 } }, { $limit: 1 }],
          },
        },
        { $sort: { turn: -1 } },
      ])
      .toArray();
    expect(rows.map((r) => r.turn)).toEqual([10, 2]);
  });
});

it("reports only newly inserted bulk ids on mixed upsert and replay", async () => {
  const db = createInMemoryDb();
  db.seed("history", [{ _id: "existing", amount: 10 }]);
  const operations = [
    {
      updateOne: {
        filter: { _id: "existing" },
        update: { $setOnInsert: { amount: 999 } },
        upsert: true,
      },
    },
    {
      updateOne: {
        filter: { _id: "build" },
        update: { $setOnInsert: { amount: -20 } },
        upsert: true,
      },
    },
    { updateOne: { filter: { _id: "absent-no-upsert" }, update: { $set: { amount: 5 } } } },
    { replaceOne: { filter: { _id: "replacement" }, replacement: { amount: -30 }, upsert: true } },
  ];
  const first = await db.collection("history").bulkWrite(operations);
  expect(first.upsertedIds).toEqual({ 1: "build", 3: "replacement" });
  expect(first.upsertedCount).toBe(2);
  expect(first.matchedCount).toBe(1);
  expect(first.modifiedCount).toBe(1);
  const replay = await db.collection("history").bulkWrite(operations);
  expect(replay.upsertedIds).toEqual({});
  expect(replay.upsertedCount).toBe(0);
  expect(await db.collection("history").countDocuments()).toBe(3);
  expect(await db.collection("history").findOne({ _id: "existing" })).toMatchObject({ amount: 10 });
});

it("evaluates $type and $not in $expr like the server", async () => {
  // The provider-identity index preflight counts users whose link fields hold an
  // unexpected BSON type; a reset over a world with accounts runs it.
  const db = createInMemoryDb();
  db.seed("users", [
    { _id: "a", googleId: "g-1" },
    { _id: "b", googleId: null },
    { _id: "c" },
    { _id: "d", googleId: 42 },
  ]);
  const invalid = await db.collection("users").countDocuments({
    $expr: { $not: { $in: [{ $type: "$googleId" }, ["string", "missing", "null"]] } },
  });
  expect(invalid).toBe(1);
});

describe("inMemoryDb set union expressions", () => {
  it("pulls matching primitive members using a query operator", async () => {
    const db = createInMemoryDb();
    db.seed("nodes", [{ _id: "company", values: ["keep", "remove", "remove"] }]);
    await db
      .collection("nodes")
      .updateOne({ _id: "company" }, { $pull: { values: { $in: ["remove"] } } });
    expect(db.collection("nodes").docs[0].values).toEqual(["keep"]);
  });
  it("deduplicates stored receipt keys and remains unchanged on replay", async () => {
    const db = createInMemoryDb();
    db.seed("receipts", [{ _id: "event", keys: ["old", "old"] }]);
    const update = [{ $set: { keys: { $setUnion: ["$keys", ["new", "new"]] } } }];
    await db.collection("receipts").updateOne({ _id: "event" }, update);
    expect(db.collection("receipts").docs[0].keys).toEqual(["old", "new"]);
    await db.collection("receipts").updateOne({ _id: "event" }, update);
    expect(db.collection("receipts").docs[0].keys).toEqual(["old", "new"]);
  });
  it("compares nested arrays and documents by value without flattening them", async () => {
    const db = createInMemoryDb();
    db.seed("sets", [{ _id: "nested" }]);
    await db.collection("sets").updateOne({ _id: "nested" }, [
      {
        $set: {
          values: {
            $setUnion: [
              [[1, 2], { key: "x" }],
              [[1, 2], { key: "x" }, 3],
            ],
          },
        },
      },
    ]);
    expect(db.collection("sets").docs[0].values).toEqual([[1, 2], { key: "x" }, 3]);
  });
  it("rejects non-array inputs", async () => {
    const db = createInMemoryDb();
    db.seed("sets", [{ _id: "invalid" }]);
    await expect(
      db
        .collection("sets")
        .updateOne({ _id: "invalid" }, [{ $set: { values: { $setUnion: [[1], "invalid"] } } }])
    ).rejects.toThrow("expected arrays for $setUnion");
  });
});

it("models the numeric type predicate without coercing strings or null", async () => {
  const db = createInMemoryDb();
  db.seed("numbers", [{ _id: "one", number: -10, text: "10", nullable: null }]);
  await db.collection("numbers").updateOne({ _id: "one" }, [
    {
      $set: {
        numeric: { $isNumber: "$number" },
        textNumeric: { $isNumber: "$text" },
        nullNumeric: { $isNumber: "$nullable" },
        absentNumeric: { $isNumber: "$absent" },
      },
    },
  ]);
  expect(db.collection("numbers").docs[0]).toMatchObject({
    numeric: true,
    textNumeric: false,
    nullNumeric: false,
    absentNumeric: false,
  });
});

it("round-trips object entries without changing negative numbers or null", async () => {
  const db = createInMemoryDb();
  db.seed("objects", [{ _id: "one", source: { negative: -5, nullable: null } }]);
  await db
    .collection("objects")
    .updateOne({ _id: "one" }, [
      { $set: { copy: { $arrayToObject: { $objectToArray: "$source" } } } },
    ]);
  expect(db.collection("objects").docs[0].copy).toEqual({ negative: -5, nullable: null });
});

describe("inMemoryDb indexed lookups and projections", () => {
  it("applies inclusion, exclusion, dotted, and _id projections on find and findOne", async () => {
    const db = createInMemoryDb();
    db.seed("profiles", [
      { _id: "p1", name: "Ada", secret: "x", nested: { keep: 1, drop: 2 } },
      { _id: "p2", name: "Grace", secret: "y", nested: { keep: 3, drop: 4 } },
    ]);

    expect(
      await db
        .collection("profiles")
        .find({ _id: "p1" })
        .project({ name: 1, "nested.keep": 1 })
        .toArray()
    ).toEqual([{ _id: "p1", name: "Ada", nested: { keep: 1 } }]);

    expect(
      await db
        .collection("profiles")
        .findOne({ _id: "p2" }, { projection: { _id: 0, secret: 0, "nested.drop": 0 } })
    ).toEqual({ name: "Grace", nested: { keep: 3 } });

    db.seed("journals", [
      {
        _id: "j-1",
        status: "partial",
        legs: [
          { applied: true, refusal: null, extra: "drop" },
          { applied: false, refusal: "shortfall", extra: "drop" },
        ],
        projections: [],
      },
    ]);
    expect(
      await db.collection("journals").findOne(
        { _id: "j-1" },
        {
          projection: {
            status: 1,
            "legs.applied": 1,
            "legs.refusal": 1,
            "projections.applied": 1,
          },
        }
      )
    ).toEqual({
      _id: "j-1",
      status: "partial",
      legs: [
        { applied: true, refusal: null },
        { applied: false, refusal: "shortfall" },
      ],
      projections: [],
    });

    expect(
      await db.collection("journals").findOne(
        { _id: "j-1" },
        {
          projection: {
            status: 1,
            legs: { $slice: [1, 1] },
          },
        }
      )
    ).toEqual({
      _id: "j-1",
      status: "partial",
      legs: [{ applied: false, refusal: "shortfall", extra: "drop" }],
    });

    expect(
      await db
        .collection("journals")
        .findOne({ _id: "j-1" }, { projection: { legs: { $slice: -1 } } })
    ).toEqual({
      _id: "j-1",
      status: "partial",
      legs: [{ applied: false, refusal: "shortfall", extra: "drop" }],
      projections: [],
    });
  });

  it("matches ObjectId and 24-hex string ids and invalidates field indexes on writes", async () => {
    const { ObjectId } = await import("mongodb");
    const oid = new ObjectId();
    const hex = oid.toHexString();
    const db = createInMemoryDb();
    const rows = Array.from({ length: 30 }, (_, i) => ({
      _id: i === 0 ? oid : `id-${i}`,
      group: i % 3 === 0 ? "alpha" : "beta",
      retiredAt: i % 2 === 0 ? null : new Date(1000),
    }));
    db.seed("items", rows);

    expect(await db.collection("items").findOne({ _id: hex })).toMatchObject({ group: "alpha" });
    expect(
      (
        await db
          .collection("items")
          .find({ _id: { $in: [hex, "id-1", "id-2", "id-3"] } })
          .toArray()
      ).map((d) => d._id).length
    ).toBe(4);

    // Trigger field indexes, then mutate an indexed field and verify freshness.
    expect(await db.collection("items").countDocuments({ group: "alpha", retiredAt: null })).toBe(
      5
    );
    await db.collection("items").updateOne({ _id: "id-6" }, { $set: { group: "gamma" } });
    expect(await db.collection("items").countDocuments({ group: "alpha", retiredAt: null })).toBe(
      4
    );

    // Direct docs array mutation must invalidate indexes.
    db.collection("items").docs.push({ _id: "id-extra", group: "alpha", retiredAt: null });
    expect(await db.collection("items").countDocuments({ group: "alpha", retiredAt: null })).toBe(
      5
    );
    expect(await db.collection("items").findOne({ _id: "id-extra" })).toMatchObject({
      group: "alpha",
    });

    // Deleting a row keeps indexes consistent.
    await db.collection("items").deleteOne({ _id: "id-extra" });
    expect(await db.collection("items").findOne({ _id: "id-extra" })).toBeNull();
  });
});
