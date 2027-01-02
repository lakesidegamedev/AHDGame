import type { OpeningLawReference } from "@/lib/resetLegislation/openingLaw";
import {
  buildResetLawOpeningBoard,
  type ResetLawOpeningBoard,
} from "@/lib/resetLegislation/rules/openingBoard";
import { resetLawFamilies, type LawFamilyDefinition } from "@/lib/resetLegislation/catalog";
import { fundingSeatForLaw, fundingNameForLaw1991 } from "@/lib/resetLegislation/fundingOwner";
import { regionalStateBudgetCategory } from "@/lib/resetLegislation/rules/regionalBudgetCategory";
import profiles from "@/lib/resetLegislation/provisionalBalanceProfiles.json";
import type { ModeledOpeningCountry as ResetOpeningCountry } from "../rules";
import { groupOpeningDepartmentClaims } from "@/lib/resetFinance/rules/departmentOpening";
import type { ResetDepartmentOpeningBoard } from "@/lib/resetFinance/rules/departmentBoard";
import type { ResetRegionalOpeningBoard } from "@/lib/resetFinance/rules/regionalOpeningBoard";
import type { RegionalOpeningClaim } from "@/lib/resetFinance/rules/regionalOpeningAllocation";
import { largestRemainderAllocate } from "@/lib/redistricting/budget";

const REGIONAL_FAMILY_SHARE = 0.65;
const FALLBACK_CATEGORY_WEIGHTS: Readonly<Record<string, number>> = {
  education: 0.35,
  healthcare: 0.25,
  transportation: 0.15,
  publicSafety: 0.12,
  other: 0.13,
};

const familyDesignWeight = new Map<string, number>(
  (
    profiles as readonly {
      familyId: string;
      baseCostFractionOfGdp: number;
      allocationFactors: readonly number[];
    }[]
  ).map((profile) => [
    profile.familyId,
    Math.max(
      1,
      Math.round(profile.baseCostFractionOfGdp * (profile.allocationFactors[2] ?? 1) * 1e9)
    ),
  ])
);

function buildRegionModeledClaims(input: {
  country: ResetOpeningCountry;
  regionId: string;
  spending: number;
  spendingByCategory?: Record<string, number>;
  regionalFamilies: readonly LawFamilyDefinition[];
}): {
  allocatedClaims: RegionalOpeningClaim[];
  allocatedByFamily: Map<
    string,
    { sourceId: string; family: LawFamilyDefinition; annualBooked: number }
  >;
  familyOwned: number;
  otherExistingServices: number;
  remainingByCategory: Record<string, number> | undefined;
} {
  const { country, regionId, spending, spendingByCategory, regionalFamilies } = input;
  const hasCategories =
    spendingByCategory !== undefined &&
    Object.values(spendingByCategory).reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0) > 0;
  const baseCategories: Record<string, number> = hasCategories
    ? { ...spendingByCategory }
    : spending > 0
      ? Object.fromEntries(
          Object.entries(FALLBACK_CATEGORY_WEIGHTS).map(([cat, share]) => [cat, spending * share])
        )
      : {};
  const categoryKeys = Object.keys(baseCategories);
  const familiesByPool = new Map<string, LawFamilyDefinition[]>();
  for (const family of regionalFamilies) {
    const realCat = regionalStateBudgetCategory(family);
    const poolKey = Object.hasOwn(baseCategories, realCat)
      ? realCat
      : Object.hasOwn(baseCategories, "other")
        ? "other"
        : (categoryKeys[0] ?? "other");
    const list = familiesByPool.get(poolKey) ?? [];
    list.push(family);
    familiesByPool.set(poolKey, list);
  }

  const remainingByCategory = hasCategories ? { ...spendingByCategory } : undefined;
  const allocatedClaims: RegionalOpeningClaim[] = [];
  const allocatedByFamily = new Map<
    string,
    { sourceId: string; family: LawFamilyDefinition; annualBooked: number }
  >();
  let familyOwned = 0;

  for (const [poolKey, families] of familiesByPool) {
    const catAmount = Math.max(0, baseCategories[poolKey] ?? 0);
    const targetPool = Math.floor(catAmount * REGIONAL_FAMILY_SHARE);
    if (targetPool <= 0 || families.length === 0) continue;
    const weights = families.map((f) => familyDesignWeight.get(f.id) ?? 1);
    const shares = largestRemainderAllocate(targetPool, weights);
    let poolUsed = 0;
    for (let i = 0; i < families.length; i++) {
      const annualBooked = shares[i] ?? 0;
      if (annualBooked <= 0) continue;
      const family = families[i]!;
      const sourceId = `modeled:${country}:${regionId}:${family.id}`;
      allocatedClaims.push({ sourceId, familyId: family.id, annualBooked });
      allocatedByFamily.set(family.id, { sourceId, family, annualBooked });
      poolUsed += annualBooked;
    }
    familyOwned += poolUsed;
    if (remainingByCategory && Object.hasOwn(remainingByCategory, poolKey)) {
      remainingByCategory[poolKey] = Math.max(0, remainingByCategory[poolKey]! - poolUsed);
    }
  }

  const otherExistingServices = Math.max(0, spending - familyOwned);
  if (remainingByCategory) {
    const remSum = Object.values(remainingByCategory).reduce((sum, n) => sum + n, 0);
    const diff = otherExistingServices - remSum;
    if (Math.abs(diff) > 1e-6) {
      const adjustKey = Object.hasOwn(remainingByCategory, "other")
        ? "other"
        : (Object.keys(remainingByCategory)[0] ?? "other");
      remainingByCategory[adjustKey] = Math.max(0, (remainingByCategory[adjustKey] ?? 0) + diff);
    }
  }
  return {
    allocatedClaims,
    allocatedByFamily,
    familyOwned,
    otherExistingServices,
    remainingByCategory,
  };
}

export interface ModeledLawSource {
  id: string;
  title: string;
  optionIndex: number;
  annualCost: number;
  grant: boolean;
  familyId?: string;
}

export function buildModeledFiscalOpening(input: {
  worldId: string;
  turn: number;
  preset: string;
  year: number;
  references: readonly OpeningLawReference[];
  countries: readonly {
    country: ResetOpeningCountry;
    operating: number;
    grants: number;
    sources: readonly ModeledLawSource[];
    regions: readonly {
      id: string;
      spending: number;
      spendingByCategory?: Record<string, number>;
    }[];
  }[];
}) {
  const laws: ResetLawOpeningBoard[] = [];
  const regional: ResetRegionalOpeningBoard[] = [];
  const departments: ResetDepartmentOpeningBoard[] = [];
  for (const country of input.countries) {
    if (
      !Number.isSafeInteger(country.operating) ||
      country.operating < country.grants ||
      country.grants < 0
    )
      throw new Error(`Invalid modeled fiscal envelope ${country.country}`);
    const sourceById = new Map(country.sources.map((s) => [s.id, s]));
    const owned = new Set<string>();
    const references = input.references
      .filter((r) => r.country === country.country)
      .map((r): OpeningLawReference => ({
        ...r,
        status: "modeled-game-seed",
        currentLaw: `${input.preset} modeled ${r.familyId} opening`,
        legalNote:
          "Mapped from the selected game seed. Unmapped spending remains a continuity obligation.",
        sourceComponents: [
          ...r.sourceComponents,
          ...country.sources
            .filter((source) => source.familyId === r.familyId && r.scope === "national")
            .map((source) => ({
              sourceId: source.id,
              fiscalRole: "single-booked-owner",
              fiscalOwner: r.familyId,
            })),
        ].flatMap((s) => {
          const source = sourceById.get(s.sourceId);
          if (!source || r.scope !== "national") return [];
          const owner =
            s.fiscalRole === "single-booked-owner" && !owned.has(source.id) && !source.grant;
          if (owner) owned.add(source.id);
          return [
            {
              ...s,
              selectedOption: source.title,
              optionIndex: source.optionIndex,
              historicalDisposition: "retained-legal-lineage",
              annualBooked: owner ? Math.max(0, Math.round(source.annualCost)) : 0,
              treatment: `Modeled ${input.preset} seed mapping`,
              replacementRestriction: source.grant ? ("protected-transfer" as const) : undefined,
            },
          ];
        }),
      }));
    for (const reference of references) {
      const titles = [
        ...new Set(reference.sourceComponents.map((source) => source.selectedOption)),
      ];
      if (titles.length)
        reference.currentLaw = `${input.preset} modeled opening using ${titles.join(" + ")}`;
      else {
        reference.status = "modeled-unmapped";
        reference.currentLaw = `${input.preset}: no mapped seed law for ${reference.familyId}`;
        reference.legalNote =
          "Unsupported opening detail: the selected seed has no mapped law for this family and scope. This is not a claim that no real law exists. Any unmapped spending remains in continuity.";
      }
    }
    const funded = references.flatMap((r) => r.sourceComponents.filter((s) => s.annualBooked > 0));
    const requested = funded.reduce((sum, s) => sum + s.annualBooked, 0);
    const available = country.operating - country.grants;
    if (requested > available) {
      const allocations = largestRemainderAllocate(
        available,
        funded.map((s) => s.annualBooked)
      );
      funded.forEach((s, i) => {
        s.annualBooked = allocations[i]!;
      });
    }
    const national = references.filter((r) => r.scope === "national");
    const familyAmounts = new Map(
      national.map((r) => [
        r.familyId,
        r.sourceComponents.reduce((sum, s) => sum + s.annualBooked, 0),
      ])
    );
    const familyTotal = [...familyAmounts.values()].reduce((sum, amount) => sum + amount, 0);
    const enabled = new Set(input.year >= 1980 ? ["secretary_of_education"] : []);
    const claims = resetLawFamilies
      .filter((f) => f.availability.national.includes(country.country))
      .map((family) => ({
        familyId: family.id,
        seatId: fundingSeatForLaw(family, country.country, enabled, input.year),
        agencyName: fundingNameForLaw1991(family, country.country, enabled, input.year),
        annualAmount: familyAmounts.get(family.id) ?? 0,
      }));
    departments.push({
      _id: country.country,
      countryId: country.country,
      worldId: input.worldId,
      sourceTurn: input.turn,
      operating: country.operating,
      ...groupOpeningDepartmentClaims(country.operating, claims, country.operating - familyTotal),
    });
    laws.push(
      buildResetLawOpeningBoard({
        worldId: input.worldId,
        sourceTurn: input.turn,
        countryId: country.country,
        references: national,
        modeled: true,
        modeledOpening: { preset: input.preset, year: input.year },
      })
    );
    const regionalFamilies = resetLawFamilies.filter((f) =>
      f.availability.regional.includes(country.country)
    );
    const regionalFamilyIds = new Set(regionalFamilies.map((f) => f.id));
    const baseRegionalReferences = references.filter((r) => r.scope === "regional");
    for (const region of country.regions) {
      if (!Number.isFinite(region.spending) || region.spending < 0)
        throw new Error(`Invalid regional spending ${region.id}`);
      const regionClaims = buildRegionModeledClaims({
        country: country.country,
        regionId: region.id,
        spending: region.spending,
        spendingByCategory: region.spendingByCategory,
        regionalFamilies,
      });
      const regionReferences: OpeningLawReference[] = baseRegionalReferences.map((r) => {
        const allocated = regionClaims.allocatedByFamily.get(r.familyId);
        if (allocated) {
          const centerLevel = allocated.family.levels[2]!;
          return {
            ...r,
            status: "modeled-game-seed",
            currentLaw: `${input.preset} modeled ${r.familyId} opening (${centerLevel.title})`,
            legalNote:
              "Proportional baseline allocation derived from the region's opening service budget.",
            sourceComponents: [
              {
                sourceId: allocated.sourceId,
                selectedOption: centerLevel.title,
                optionIndex: 3,
                historicalDisposition: "retained-legal-lineage",
                fiscalOwner: r.familyId,
                fiscalRole: "single-booked-owner",
                annualBooked: allocated.annualBooked,
                treatment: `Modeled ${input.preset} regional seed mapping`,
              },
            ],
          };
        }
        if (!regionalFamilyIds.has(r.familyId) && r.familyId.startsWith("L")) {
          return {
            ...r,
            status: "not-offered",
            currentLaw: "Not a proposed law at this level",
            legalNote: "This family is not offered at the regional level in this country.",
            sourceComponents: [],
          };
        }
        return { ...r, sourceComponents: [...r.sourceComponents] };
      });
      laws.push(
        buildResetLawOpeningBoard({
          worldId: input.worldId,
          sourceTurn: input.turn,
          countryId: country.country,
          regionId: region.id,
          references: regionReferences,
          modeled: true,
          modeledOpening: { preset: input.preset, year: input.year },
        })
      );
      regional.push({
        _id: `${country.country}:${region.id}`,
        countryId: country.country,
        regionId: region.id,
        worldId: input.worldId,
        sourceTurn: input.turn,
        annualSpending: region.spending,
        familyOwned: regionClaims.familyOwned,
        otherExistingServices: regionClaims.otherExistingServices,
        ...(input.preset === "2027-default" && regionClaims.remainingByCategory
          ? { existingServicesByCategory: regionClaims.remainingByCategory }
          : {}),
        allocatedClaims: regionClaims.allocatedClaims,
        estimateKind: "proportional-source-pool",
      });
    }
  }
  return { laws, regional, departments };
}
