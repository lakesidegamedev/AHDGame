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
      json: "cb02ab88376b2142dc2cec055274c1530ab3d9cbdb04cebe4d12f63c09bc06eb",
      ownProperties: "45b725f2c7ee8280c13f6b1fafc4decd07c7b88d88dad0ea8ae95ba14edbe662",
    },
    catalog: {
      length: 151,
      json: "b59ed4e7157d40e3b94d3012f012ac8a5fc5d5e09383f6732de7db14ba4b3711",
      ownProperties: "26ebe23727748bbc639c1a61753eecac221fcfaf9d6ada6f298ded8b4615c327",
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
      json: "37c286d23a5630f0a0fed928d0e48940d6de104af1fe225ab3b6b3386ad82ea3",
      ownProperties: "2d607d08fe8a6178be15bba123a6fb197ef4718eaf2ab415e4c82e3b8f430ba8",
    },
    catalog: {
      length: 151,
      json: "ceea5290c14ef1382300de559b24baa494196469ead910f966a535125abef01a",
      ownProperties: "7e7380fe663d39ba6dbc7e191aefbfa6589a78477327ddcfbe078cea4c1867b4",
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
      json: "29b416e7bf85c9d0b71b6b07ea186c93fe5844fc7655596b2059e643796cf5a4",
      ownProperties: "0bac0b55789df1b157fae22986ff03dd1daf7f9b79820e6897a5dd67ef820280",
    },
    catalog: {
      length: 151,
      json: "1ed57db49cbf650d73adff289c0d4358d28f5203c824be1ed90a6c16912bd94c",
      ownProperties: "caf3068a5ab3dec4667abf9c57fe7461f3bdcb0d5a5be900048047343febab42",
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
