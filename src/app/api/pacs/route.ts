import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { politicalGroupMembershipsCollection } from "@/lib/db/repositories/politicalGroups";
import { syncCountryPoliticalGroups } from "@/lib/pacs/sync";
import { listPoliticalGroupCards } from "@/lib/pacs/queries";
import { loadPacPriceContext, pacLocalPerAnchor } from "@/lib/pacs/pricing";
import { anchorToLocalAmount, pacRulesForCountry } from "@/lib/pacs/rules/config";
import { createPoliticalGroup } from "@/lib/pacs/commands/groups";

const createGroupSchema = z.object({
  name: z.string().trim().min(2).max(60),
  policyArea: z.string().trim().min(2).max(40),
  description: z.string().trim().max(240).optional(),
});

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const viewer = await getAuthUserWithCharacter().catch(() => null);
    const requestedCountry = params.get("country")?.toUpperCase();
    const countryId = requestedCountry ?? viewer?.character?.countryId ?? "US";
    if (!COUNTRY_CONFIGS[countryId as CountryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const db = await getDb();
    await syncCountryPoliticalGroups(db, countryId as CountryId, new Date(), {
      includeSponsored: true,
    });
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
    return NextResponse.json({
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
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, createGroupSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const headerKey = request.headers.get("Idempotency-Key");
    if (headerKey !== null && (headerKey.length === 0 || headerKey.length > 128)) {
      return errorResponse(400, "Invalid Idempotency-Key header");
    }
    const db = await getDb();
    const { group, duplicate } = await createPoliticalGroup(db, auth.user.character, {
      ...parsed.data,
      idempotencyKey: headerKey ?? undefined,
    });
    return NextResponse.json({
      success: true,
      duplicate,
      group: {
        id: group._id.toString(),
        name: group.name,
        kind: group.kind,
        policyArea: group.policyArea,
        countryId: group.countryId,
        treasury: group.treasury,
        actionBudget: group.actionBudget,
        headCharacterId: group.headCharacterId?.toString() ?? null,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
