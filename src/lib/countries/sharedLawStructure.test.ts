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
      json: "99b23eb12a0d717172755e10a2dd9da40a81d242f347fa30f46771f2ce5e79ac",
      ownProperties: "6e58dbbcbd08b7f9fecc0e5b13c15f46f6b3843c023ebcef6b79b79c52fdc66f",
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
      json: "0605f75cc9eafd08a0bbad66d538348995fe9abcc5cd236dc1583eb65e321c2e",
      ownProperties: "cbe1f64e4695d75733b2795bde9c3bbe8217f91a902220ae49e5b47ab5c47d1f",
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
      json: "99f91887f2ace270e9f4504e683f21cf1f7ee030ec6420ee18a071ef063a492b",
      ownProperties: "b5c36a1d6564aabe930ebf21a8e30e679a57161eafff941361ed1cf9b507ffc5",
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
