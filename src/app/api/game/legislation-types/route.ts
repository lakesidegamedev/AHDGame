import { isLegacyIncomeTax } from "@/lib/budget/incomeTaxCatalog";
import { isUniversalTaxKey } from "@/lib/budget/rules/universalTaxes";
import { resolveUniversalTaxesEnabled } from "@/lib/budget/taxSuiteFlag";
import { NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { handleRouteError } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import type { LegislationType } from "@/lib/db/types/legislation";
import {
  annotateMinimumWageLawOptions,
  minimumWageLawOn,
  MINIMUM_WAGE_LAW_TYPE_IDS,
} from "@/lib/labour/rules/minimumWageLaw";
import { BILL_CATEGORIES, CATEGORY_TO_POLICY_DOMAINS } from "@shared/constants/legislation";
import { LEGISLATION_TYPES_CACHE_TAG } from "@/lib/legislation/cacheTag";
import { getEraContext } from "@/lib/era/context";
import { isLegislationTypeFileable, isNewThisEra } from "@/lib/era/legislationCatalog";
import { attachPoliticalLegislationEstimates } from "@/lib/politicalLegislation/estimates";
import { marketAtLeast } from "@/lib/market/featureFlag";
import { isMediaOwnershipBillAvailable } from "@/lib/mediaRegulation/rules";
import { loadUSMediaOutletDelivery } from "@/lib/mediaRegulation/turnData";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

// The full catalog is serialized for the law editor and proposal forms.
const fullProjection = {
  _id: 1,
  name: 1,
  description: 1,
  explanation: 1,
  policyDomain: 1,
  subCategory: 1,
  effectTarget: 1,
  positions: 1,
  policyOptions: 1,
  nationalOnly: 1,
  allowedScope: 1,
  administration: 1,
  effectTargets: 1,
  effectTargetsWeighted: 1,
  demographicEffects: 1,
  demographicTargeting: 1,
  budgetCost: 1,
  budgetCategory: 1,
  isGrant: 1,
  taxRateChange: 1,
  countryScope: 1,
  politicalMetricTargets: 1,
  taxSlider: 1,
  source: 1,
  isPermanent: 1,
  createdAt: 1,
  updatedAt: 1,
} satisfies Record<keyof LegislationType, 1>;

// Legislation types are near-static — written only by admin seed / law-type
// edit routes, never by gameplay or turn processing. We cache the read with a
// short TTL so player-facing reads stop hitting the DB; the admin editor passes
// `nocache=1` (see below) so an admin always sees their own edits immediately,
// and the few-minute TTL bounds how long other clients see a stale list.
async function fetchLegislationTypes(
  category: string | undefined,
  scope: string | undefined,
  country: string | undefined,
  minimal: boolean
): Promise<Record<string, unknown>[]> {
  const db = await getDb();
  const query: Record<string, unknown> = {};
  if (category && BILL_CATEGORIES.includes(category as (typeof BILL_CATEGORIES)[number])) {
    const domains = CATEGORY_TO_POLICY_DOMAINS[category as (typeof BILL_CATEGORIES)[number]];
    if (domains?.length) query.policyDomain = { $in: domains };
  }

  // Non-US countries scope to their own countryScope; US (and blank/unknown)
  // also catches legacy types with no countryScope.
  if (country && country !== "us") {
    query.countryScope = country === "wal" ? "wls" : country;
  } else {
    // US, or no country specified: US-scoped + legacy no-scope types.
    query.$or = [{ countryScope: "us" }, { countryScope: { $exists: false } }];
  }

  // Filter by scope if provided
  if (scope === "state") {
    // Include types that allow state scope (allowedScope: "state" or "both", or nationalOnly: false/undefined)
    const scopeConditions = [
      { allowedScope: "state" },
      { allowedScope: "both" },
      { allowedScope: { $exists: false }, nationalOnly: { $ne: true } },
    ];
    // Merge with existing $or if present (from country filter)
    if (query.$or) {
      const countryOr = query.$or as Record<string, unknown>[];
      delete query.$or;
      query.$and = [{ $or: countryOr }, { $or: scopeConditions }];
    } else {
      query.$or = scopeConditions;
    }
  } else if (scope === "national") {
    // Include types that allow national scope
    const scopeConditions = [
      { allowedScope: "national" },
      { allowedScope: "both" },
      { allowedScope: { $exists: false } },
    ];
    // Merge with existing $or if present (from country filter)
    if (query.$or) {
      const countryOr = query.$or as Record<string, unknown>[];
      delete query.$or;
      query.$and = [{ $or: countryOr }, { $or: scopeConditions }];
    } else {
      query.$or = scopeConditions;
    }
  }

  const projection = minimal
    ? {
        _id: 1,
        name: 1,
        policyDomain: 1,
        positions: 1,
        "taxRateChange.taxType": 1,
        "taxSlider.taxType": 1,
      }
    : fullProjection;
  const rows = await legislationTypesCollection(db)
    .find(query, { projection })
    .sort({ policyDomain: 1, subCategory: 1 })
    .toArray();
  const types = rows.filter((type) => !isLegacyIncomeTax(type));
  return minimal
    ? types.map(({ _id, name, policyDomain, positions }) => ({
        _id,
        name,
        policyDomain,
        positions,
      }))
    : types;
}

function getCachedLegislationTypes(
  category: string | undefined,
  scope: string | undefined,
  country: string | undefined,
  minimal: boolean
): Promise<Record<string, unknown>[]> {
  return unstable_cache(
    () => fetchLegislationTypes(category, scope, country, minimal),
    ["legislation-types", category ?? "", scope ?? "", country ?? "", minimal ? "minimal" : "full"],
    { revalidate: 300, tags: [LEGISLATION_TYPES_CACHE_TAG] }
  )();
}

// GET /api/game/legislation-types — Returns legislation types filtered by category, scope, and country.
// Auth: public
// Errors: (none)
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const category = searchParams.get("category")?.toLowerCase().trim();
    const scope = searchParams.get("scope")?.toLowerCase().trim(); // "state" or "national"
    const country = searchParams.get("country")?.toLowerCase().trim(); // "us" or "uk"
    const minimal = searchParams.get("minimal") === "1";
    const noCache = searchParams.get("nocache") === "1";
    const exactTax = searchParams.get("exactTax") === "1";

    // `nocache=1` (used by the admin editor) bypasses the read cache entirely so
    // edits are visible immediately even before tag revalidation propagates.
    const types = noCache
      ? await fetchLegislationTypes(category, scope, country, minimal)
      : await getCachedLegislationTypes(category, scope, country, minimal);

    // Era gate — MUST run OUTSIDE the cached fetch: getCachedLegislationTypes is
    // keyed by (category, scope, country, minimal), NOT year, so filtering inside
    // it would freeze one era's list across worlds. Null year (flag off) ⇒ no
    // change, byte-identical legacy.
    const db = await getDb();
    const {
      year: eraYear,
      currentTurn,
      incomeBandIndexByCountry,
      mediaRegulation,
    } = await getEraContext(db);
    const gated =
      eraYear == null
        ? types
        : types
            .filter((t) => isLegislationTypeFileable(String(t._id), eraYear))
            .map((t) => ({ ...t, eraNew: isNewThisEra(String(t._id), eraYear) }));
    const usLawPicker = country == null || country === "us";
    let mediaOwnershipBillAvailable = true;
    if (usLawPicker && gated.some((type) => String(type._id) === "us_media_communications")) {
      const regulationEnabled =
        mediaRegulation.enabled && marketAtLeast(mediaRegulation.marketSystemMode, "clearing");
      if (regulationEnabled) {
        mediaOwnershipBillAvailable = isMediaOwnershipBillAvailable(
          await loadUSMediaOutletDelivery(db, {
            currentTurn,
            currentYear: eraYear,
            commandEconomyEnabled: mediaRegulation.commandEconomyEnabled,
            includeSettledPolitical: true,
          })
        );
      }
    }
    const mediaGated = mediaOwnershipBillAvailable
      ? gated
      : gated.filter((type) => String(type._id) !== "us_media_communications");

    const isGatedUniversalTax = (type: Record<string, unknown>): boolean => {
      const sliderTax = (type.taxSlider as { taxType?: string } | undefined)?.taxType;
      if (typeof sliderTax === "string" && isUniversalTaxKey(sliderTax)) return true;
      const legacyTax = (type.taxRateChange as { taxType?: string } | undefined)?.taxType;
      return (
        typeof legacyTax === "string" &&
        isUniversalTaxKey(legacyTax) &&
        legacyTax !== "exciseDuty" &&
        legacyTax !== "stampDuty"
      );
    };
    const hasUniversalTaxType = mediaGated.some(isGatedUniversalTax);
    const universalTaxesActive = hasUniversalTaxType
      ? await resolveUniversalTaxesEnabled(db)
      : true;
    const taxGated = universalTaxesActive
      ? mediaGated
      : mediaGated.filter((type) => !isGatedUniversalTax(type));

    // Political-legislation v2 (spec §8): attach live fiscal estimates for
    // new-generation types. MUST run OUTSIDE the cached fetch — estimates
    // depend on live GDP/population/taxRates. `regionId` prices at regional
    // scope for regional proposals; otherwise the national rollup.
    const withEstimates = await attachPoliticalLegislationEstimates(
      db,
      taxGated,
      country,
      searchParams.get("regionId"),
      incomeBandIndexByCountry,
      exactTax
    );

    // minimumWageLawStage: national minimum wage law options state the wage
    // floor they set. Only read when such a law is in the list.
    const minimumWageLawListed = withEstimates.some((t) =>
      MINIMUM_WAGE_LAW_TYPE_IDS.includes(String(t._id))
    );
    const wageFloorConfig = minimumWageLawListed
      ? await gameConfigCollection(db).findOne(
          { _id: "default" },
          { projection: { minimumWageLawStage: 1 } }
        )
      : null;
    const body = minimumWageLawOn(wageFloorConfig?.minimumWageLawStage)
      ? annotateMinimumWageLawOptions(withEstimates)
      : withEstimates;

    return NextResponse.json(body, {
      headers: {
        "Cache-Control": noCache
          ? "no-store, no-cache, must-revalidate"
          : // Era gate is world-state-dependent; keep it private + short-lived
            // when the flag is on so a shared cache never serves one era's list
            // to another. Flag off keeps the original public caching.
            eraYear == null
            ? "public, max-age=3600, stale-while-revalidate=86400"
            : "private, max-age=30",
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
