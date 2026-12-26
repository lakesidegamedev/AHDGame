import { getDb } from "@/lib/mongodb";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { politicalGroupMembershipsCollection } from "@/lib/db/repositories/politicalGroups";
import { syncCountryPoliticalGroups } from "@/lib/pacs/sync";
import { listPoliticalGroupCards } from "@/lib/pacs/queries";
import { loadPacPriceContext, pacLocalPerAnchor } from "@/lib/pacs/pricing";
import { anchorToLocalAmount, pacRulesForCountry } from "@/lib/pacs/rules/config";
import type { PacListResponse } from "@/components/pacs/types";

export class InvalidPacCountryError extends Error {
  constructor() {
    super("Invalid country code");
  }
}

/** Shared server loader for the `/pacs` directory page and `GET /api/pacs`. */
export async function loadPacsPageData(requestedCountry?: string | null): Promise<PacListResponse> {
  const viewer = await getAuthUserWithCharacter().catch(() => null);
  const countryId = requestedCountry?.toUpperCase() || viewer?.character?.countryId || "US";
  if (!COUNTRY_CONFIGS[countryId as CountryId]) {
    throw new InvalidPacCountryError();
  }
  const db = await getDb();
  if (viewer?.character?._id) {
    await syncCountryPoliticalGroups(db, countryId as CountryId, new Date(), {
      includeSponsored: true,
    });
  }
  const [groups, pricing, viewerMembership] = await Promise.all([
    listPoliticalGroupCards(db, countryId, viewer?.character?._id ?? null),
    loadPacPriceContext(db),
    viewer?.character?._id
      ? politicalGroupMembershipsCollection(db).findOne(
          { characterId: viewer.character._id },
          { projection: { groupId: 1 } }
        )
      : Promise.resolve(null),
  ]);
  const rules = pacRulesForCountry(countryId);
  const localPerAnchor = pacLocalPerAnchor(pricing, countryId);
  return {
    countryId,
    viewerCharacterId: viewer?.character?._id?.toString() ?? null,
    viewerGroupId: viewerMembership?.groupId.toString() ?? null,
    groups,
    rules: {
      enabled: rules.enabled,
      charterCost: anchorToLocalAmount(rules.charterCostAnchor, localPerAnchor),
      charterActions: rules.charterActionCost,
      defaultActionBudget: rules.defaultActionBudget,
      actionBudgetCap: rules.actionBudgetCap,
      actionBudgetRegenPerTurn: rules.actionBudgetRegenPerTurn,
      scrutinyThreshold: rules.scrutinyThreshold,
      minContribution: anchorToLocalAmount(rules.minContributionAnchor, localPerAnchor),
      maxContribution: anchorToLocalAmount(rules.maxContributionAnchor, localPerAnchor),
      perRaceSpendCap: anchorToLocalAmount(rules.perRaceSpendCapAnchor, localPerAnchor),
      minSwayOffer: anchorToLocalAmount(rules.minSwayOfferAnchor, localPerAnchor),
      maxSwayOffer: anchorToLocalAmount(rules.maxSwayOfferAnchor, localPerAnchor),
      maxSwayOffersPerBill: rules.maxSwayOffersPerBill,
    },
  };
}
