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
    budgets: "4929e053aae15ddc23210ae84665d34eca7b9d15777ecf5e68290b8707ce4895",
    laws: "4e6139c64ab236d069798c9562348ba09c78491857ea97cb6bddf87053d3b79c",
  },
  "1979-default": {
    budgets: "a3d3acc4e771b727edebebceac34f360a8fe0af473c0e438afbe56454c0bc14c",
    laws: "64351499a3f2c5b08ac14553e3bbf6bcc8e880757430ffefa31ec46ff20fee0c",
  },
  "1991-default": {
    budgets: "7838c28b5ea50a499eb930a71d6f59775b43f08fe13d2e7b09233c0bb5032cc3",
    laws: "f2c5b2f12b3054fdf47778576ee47f4b42275eafeb5ed5d6406b16457a421641",
  },
  "1999-default": {
    budgets: "fcf5880e58e4379dd759f573019b71f4bbe81e4079956bee9673708ab5378b93",
    laws: "d7e1a307657bc5a2794a772054e84e1cb1dfcf33d740ca535e5fbb501e2852eb",
  },
  "2007-default": {
    budgets: "8fbd57bff0b3493c6c2caeba4025c0984b3da542a5571d0ffbd6ab2ec998d7ae",
    laws: "3b8bd070fd5508feccd2bf0773aac089f51e771c778f08ba5900c21de9c4715c",
  },
  "2019-default": {
    budgets: "583b28bd82c98ce6b76f5ab45d383934a6e8cb10128d5ec2e9d636eace6fd4f2",
    laws: "06d37df08c45cecf6c522bfd3ed27c770212ed703ea6925f5b4318c4273e691f",
  },
  "2023-default": {
    budgets: "e856438944df5c8043c0e71c682e7e4bdb9bf568eb87f95b1b1acd7768d88375",
    laws: "d8457100682d1d501b0f0d76edd855155e9dedb3adfe56816946d1e828a50102",
  },
  "2027-default": {
    budgets: "07cf558a16bfac5dcacfcb32e845c4ab8b967b6b657497cab0fac05b9e80f6b4",
    laws: "3a4796cd9e55683b714b3947caab5004d3d5bd7d51afaf18cf066a6ba6e0e164",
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
