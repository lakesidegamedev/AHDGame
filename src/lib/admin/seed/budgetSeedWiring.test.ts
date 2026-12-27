import { createHash } from "node:crypto";
import fs from "fs";
import path from "path";
import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import {
  generateDefaultEnactedLaws,
  getInitialNationalBudgetsForPreset,
} from "@/lib/seeds/reference/budgets";
import { getBasePolicies } from "@/lib/seeds/reference/basePolicies";
import { legislationTypes } from "@/lib/seeds/reference/legislationTypes";
import { SHIPPING_PRESETS } from "@/lib/world/eraRoster";

const SRC = path.join(process.cwd(), "src", "lib", "admin");

function read(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), "utf8");
}

describe("US budget seed wiring", () => {
  it("seedAllCountryData opts out of runSeed's budget pass", () => {
    const source = read("seedCountryData.ts");
    const call = source.split("await runSeed({")[1]?.split("})")[0];
    expect(call).toContain("includeBudgets: false");
  });

  it("bootstrap seeds the US budget bundle exactly once", () => {
    const source = read("bootstrapGameWorld.ts");
    expect(source.split("seedBudgets(db, resetReference, log, preset)")).toHaveLength(2);
  });

  it("runSeed still seeds budgets by default, for the standalone callers", () => {
    // POST /api/seed and scripts/seed/seed.ts pass no flag and never reach
    // bootstrapGameWorld, so they must keep rebuilding the US bundle.
    const source = read("seed/runCoreSeed.ts");
    expect(source).toContain("includeBudgets = true");
  });

  it("the surviving call runs after the command-economy gate write", () => {
    const source = read("bootstrapGameWorld.ts");
    const gate = source.indexOf("commandEconomyEnabledBy");
    const seed = source.indexOf('guarded("seedBudgets"');
    expect(gate).toBeGreaterThan(-1);
    expect(seed).toBeGreaterThan(-1);
    expect(seed).toBeGreaterThan(gate);
  });
});

const fiscalBookFingerprints = {
  "1953-default": {
    budgets: "5287a83870d12c28a79e6dcfe913cf8a21c0083b5f206572e218ab3d24e669fb",
    laws: "65291be0b823cace1f372863c0d3c2094e03c29228e7e2b0ba376a8473eb9f40",
  },
  "1979-default": {
    budgets: "a3d3acc4e771b727edebebceac34f360a8fe0af473c0e438afbe56454c0bc14c",
    laws: "1ef0705ff7d381859d726c091bb8b89127833d2c3a1d26821834d3088d8c1554",
  },
  "1991-default": {
    budgets: "7838c28b5ea50a499eb930a71d6f59775b43f08fe13d2e7b09233c0bb5032cc3",
    laws: "f2c5b2f12b3054fdf47778576ee47f4b42275eafeb5ed5d6406b16457a421641",
  },
  "1999-default": {
    budgets: "fcf5880e58e4379dd759f573019b71f4bbe81e4079956bee9673708ab5378b93",
    laws: "9d8671466c5b718835d94330f016c2f49706b35c50fb601021dcd80723418c36",
  },
  "2007-default": {
    budgets: "8fbd57bff0b3493c6c2caeba4025c0984b3da542a5571d0ffbd6ab2ec998d7ae",
    laws: "f6d6cf35b8d82e6e98b0127965ef00d84e4cb1647fd124f5b4afe9a508badf63",
  },
  "2019-default": {
    budgets: "583b28bd82c98ce6b76f5ab45d383934a6e8cb10128d5ec2e9d636eace6fd4f2",
    laws: "d031fa9ee5ecf70fe7cf977e0e791f7d6dc4b11ec4ece1469e73f524ce2ae52c",
  },
  "2023-default": {
    budgets: "e856438944df5c8043c0e71c682e7e4bdb9bf568eb87f95b1b1acd7768d88375",
    laws: "df9cb2dc9e6d476881dfc47e59d95d3aa1d3d4d5e5861d98301941f26a6d5983",
  },
  "2027-default": {
    budgets: "eb791e083397cc05e80551cb45bb39bce2e391680bc14ddf4ab6bd664a9a88d7",
    laws: "5cc1494e78b822af7c42dae18eb6fd9c6d76ea8c9e40ea5000b72b6e89db7556",
  },
};

const jpLocalTaxIds = ["jp_resident_tax", "jp_fixed_asset_tax"];
const presetsWithJpLocalTaxPolicies = new Set([
  "1953-default",
  "1979-default",
  "1991-default",
  "2019-default",
  "2027-default",
]);

function fingerprint(documents: unknown): string {
  // Keep field order and distinguish an absent key from an own key set to undefined.
  const json = JSON.stringify(documents, (_, value: unknown) => {
    if (value === undefined) return { $undefined: true };
    if (Object.is(value, -0)) return { $number: "-0" };
    if (typeof value === "number" && !Number.isFinite(value)) return { $number: String(value) };
    return value;
  });
  return createHash("sha256").update(json).digest("hex");
}

describe("preset fiscal books", () => {
  it("keeps Japan's resident and fixed asset taxes in the regional catalog", () => {
    const typesById = new Map(legislationTypes.map((type) => [type._id, type]));

    for (const id of jpLocalTaxIds) {
      expect(typesById.get(id)).toMatchObject({
        countryScope: "jp",
        allowedScope: "state",
        administration: {
          primaryPortfolioId: "finance",
          lawKind: "revenue",
          implementationMode: "regulation",
          allowedJurisdictionModes: ["regional_discretion"],
          defaultJurisdictionMode: "regional_discretion",
          rampProfileId: "standard",
          policyFamilyId: id,
        },
      });
    }
  });

  it.each(SHIPPING_PRESETS)(
    "%s preserves the ordered budget and enacted law documents",
    async (preset) => {
      const nationalBudgets = getInitialNationalBudgetsForPreset(preset);
      const enactedLaws = generateDefaultEnactedLaws(preset);
      expect(enactedLaws.some((law) => jpLocalTaxIds.includes(law.legislationTypeId))).toBe(false);
      const normalizedBudgets = nationalBudgets.map((budget) => {
        expect(budget.economicFactors.lastUpdated).toBeInstanceOf(Date);
        return {
          ...budget,
          economicFactors: { ...budget.economicFactors, lastUpdated: new Date(0) },
        };
      });
      const normalizedLaws = enactedLaws.map((law) => {
        expect(law._id).toBeInstanceOf(ObjectId);
        expect(law.enactedAt).toBeInstanceOf(Date);
        return { ...law, _id: ObjectId.createFromTime(0), enactedAt: new Date(0) };
      });
      expect({
        budgets: fingerprint(normalizedBudgets),
        laws: fingerprint(normalizedLaws),
      }).toEqual(fiscalBookFingerprints[preset]);

      const policies = await getBasePolicies(preset);
      const expectedScopes = presetsWithJpLocalTaxPolicies.has(preset) ? ["state"] : [];
      for (const id of jpLocalTaxIds) {
        const scopes = new Set(
          policies.filter((policy) => policy.legislationTypeId === id).map((policy) => policy.scope)
        );
        expect([...scopes], id).toEqual(expectedScopes);
      }
    }
  );
});
