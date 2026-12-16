import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";

const baseline = {
  CN: {
    structure: {
      length: 104,
      json: "72f58f7ff3f7174d9fbbffe7c9ae6abd639f0e2301c0f8a515d1a4bd562e3c75",
      ownProperties: "b01df3a6b4dbcf3a3eef429d822beb36163a02103f3fefe18bee4c474602b19b",
    },
    laws: {
      length: 110,
      json: "c41395de8a91810caf8ca70bd7e0fca54b18b399b9e6ee26f40a52cc6d8fb059",
      ownProperties: "260ecf53d94b9829355972cefdf28531009b54b648126563090c47e020aaa6d9",
    },
    catalog: {
      length: 151,
      json: "05792cb7b5a8e3837a07d5ca79731befba49773bf0601812ce6942ed722e8b54",
      ownProperties: "1e2b6242087dd11cf1f2a3bc0f39f09172f9b7c0f61f4618c703e7734c0ba7da",
    },
  },
  DE: {
    structure: {
      length: 104,
      json: "7d53fbc0a05a52f094275d2c1446bf5f9092ac0a4c1b1dd4067046c6c69b2cc4",
      ownProperties: "6fdfbef5091e01d12b42e25a164425d75440dfb39320dfcfa53258297743da1e",
    },
    laws: {
      length: 110,
      json: "64587aae742db4dd7f407e52164aa5ccdf2dad3e7e8737018962c62b57b2ecb1",
      ownProperties: "c52b16b74af73b0eeef92c132bb19769d7e8f568e7fee3f71fe252b99ebdc3f1",
    },
    catalog: {
      length: 151,
      json: "c4b539cd5193d22f4a0aa6dc1413a02e0c5a8f59d7eab4abe7bc5443c7e42950",
      ownProperties: "e88b509afee92f0aeb5f2d9c806a911f3a7eaeef132e302c607c10266d4c45ea",
    },
  },
  JP: {
    structure: {
      length: 104,
      json: "b6900e9c767a55eb4d697f51df62e1029fb3929dcdff169e048b9be40a74c152",
      ownProperties: "8157094cb4a2e6889a7242846f3fa0b109b61afc4ee4a6bd36b701458fadbb4d",
    },
    laws: {
      length: 110,
      json: "e8f8c2adc38a12d957b0b0ea9467de212729f85d22b68ad20df61c18dc78b689",
      ownProperties: "15f88540fa5b0e450794d7c727cfd1ca46562030ba83f112e45e28454194a4c5",
    },
    catalog: {
      length: 151,
      json: "a2500859b722929e9cd003523a75b6e123b1ec30f5705f590f4a1759256491f0",
      ownProperties: "d2fe9151d638c83c37734587684e046f8b50fb4302f8b986684b83f314fdab10",
    },
  },
};

function captureOwnProperties(value: unknown): unknown {
  if (value === undefined) return ["undefined"];
  if (typeof value === "number") return ["number", Object.is(value, -0) ? "-0" : String(value)];
  if (value === null || typeof value !== "object") return value;

  const ownKeys = Reflect.ownKeys(value);
  return [
    Array.isArray(value),
    Object.keys(value),
    ownKeys.map((key) => [key, captureOwnProperties(Reflect.get(value, key))]),
  ];
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function expectBaseline(
  label: string,
  value: readonly unknown[],
  expected: { length: number; json: string; ownProperties: string }
) {
  expect(value, label).toHaveLength(expected.length);
  expect(digest(JSON.stringify(value)), `${label} JSON`).toBe(expected.json);
  expect(digest(JSON.stringify(captureOwnProperties(value))), `${label} own keys and values`).toBe(
    expected.ownProperties
  );
}

it("preserves the CN, DE, and JP law structures and catalogs", async () => {
  // The registry adds anchors to the imported laws, so check the raw exports first.
  vi.resetModules();
  const { CN_LAW_STRUCTURE } = await import("./cn/data/cnLawStructure");
  const { DE_LAW_STRUCTURE } = await import("./de/data/deLawStructure");
  const { JP_LAW_STRUCTURE } = await import("./jp/data/jpLawStructure");
  const { CN_LAWS } = await import("./cn/data/cnLaws");
  const { DE_LAWS } = await import("./de/data/deLaws");
  const { JP_LAWS } = await import("./jp/data/jpLaws");
  const countries = [
    { id: "CN", structure: CN_LAW_STRUCTURE, laws: CN_LAWS },
    { id: "DE", structure: DE_LAW_STRUCTURE, laws: DE_LAWS },
    { id: "JP", structure: JP_LAW_STRUCTURE, laws: JP_LAWS },
  ] as const;

  for (const { id, structure, laws } of countries) {
    expectBaseline(`${id} structure`, structure, baseline[id].structure);
    expectBaseline(`${id} laws`, laws, baseline[id].laws);
  }

  const { getCatalog } = await import("@/lib/politicalLegislation/catalog");
  for (const { id } of countries) {
    expectBaseline(`${id} catalog`, getCatalog(id), baseline[id].catalog);
  }
});
