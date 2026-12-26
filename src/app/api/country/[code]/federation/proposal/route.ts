import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getCachedGameStateCore } from "@/lib/gameState";
import { getCountryConfig } from "@/lib/constants/countries";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { checkLegislationFreeze } from "@/lib/api/parliamentaryFreeze";
import { earliestFederationDecisionYear } from "@/lib/world/succession/availability";
import {
  defaultFederationParticipants,
  openDefaultFederationPoliticalProposal,
  type DefaultFederationSource,
} from "@/lib/world/succession/defaultProposal";
import { loadLiveSuccessionInventory } from "@/lib/world/succession/loadLiveInventory";
import {
  FederationProposalConflictError,
  type FederationPoliticalProposalRecord,
} from "@/lib/world/succession/politicalProposal";
import type { Bill } from "@/lib/db/types/legislation";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { billsCollection } from "@/lib/db/repositories/bills";
import { federationRatificationsCollection } from "@/lib/db/repositories/federationRatifications";
import { federationPoliticalProposalsCollection } from "@/lib/db/repositories/federationPoliticalProposals";

const bodySchema = z.object({
  negotiatedCustodians: z.record(z.string(), z.string()).default({}),
  assetSharesBps: z.record(z.string(), z.number().int().min(0).max(10_000)).optional(),
  debtSharesBps: z.record(z.string(), z.number().int().min(0).max(10_000)).optional(),
  revision: z.number().int().min(1).max(10_000).default(1),
});

function sourceForCode(code: string): DefaultFederationSource | null {
  const upper = code.toUpperCase();
  return countryHasFeature("csApi", upper) ||
    countryHasFeature("yuApi", upper) ||
    countryHasFeature("ruApi", upper)
    ? upper
    : null;
}

// GET shows the dated choice, existing bill and assets requiring negotiation.
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const sourceCountryId = sourceForCode((await params).code);
    if (!sourceCountryId) return errorResponse(404, "No federation decision here");
    const db = await getDb();
    const state = await getCachedGameStateCore(db);
    const year = earliestFederationDecisionYear(state?.preset ?? "", sourceCountryId);
    if (year === null)
      return NextResponse.json({
        available: false,
        reason: "This world has no federation decision.",
      });
    const proposal = (
      await federationPoliticalProposalsCollection<FederationPoliticalProposalRecord>(db)
        .find({ presetId: "1991-default", sourceEntityId: sourceCountryId })
        .sort({ revision: -1 })
        .limit(1)
        .toArray()
    )[0];
    const bill = proposal ? await billsCollection(db).findOne({ _id: proposal.billId }) : null;
    const consents = proposal
      ? await federationRatificationsCollection<Document>(db)
          .find(
            {
              presetId: "1991-default",
              sourceEntityId: sourceCountryId,
              settlementId: proposal.settlementId,
              revision: proposal.revision,
              termsHash: proposal.termsHash,
            },
            { projection: { _id: 0, entityId: 1, choice: 1, reason: 1 } }
          )
          .toArray()
      : [];
    const available = (state?.currentYear ?? 0) >= year;
    const canRevise = proposal && ["rejected", "withdrawn"].includes(proposal.status);
    const assets =
      available && (!proposal || canRevise)
        ? (await loadLiveSuccessionInventory(db, sourceCountryId)).custodyAssets
            .filter((asset) => asset.kind === "strategic-force" || asset.homeRegionId === null)
            .map(({ assetId, kind }) => ({ assetId, kind }))
        : [];
    return NextResponse.json({
      available,
      availableFromYear: year,
      participants: defaultFederationParticipants(sourceCountryId),
      sharedAssets: assets,
      proposal: proposal
        ? {
            status: proposal.status,
            revision: proposal.revision,
            canRevise: !!canRevise,
            consents,
            billId: proposal.billId.toString(),
            billStatus: bill?.status ?? null,
            termsHash: proposal.termsHash,
            financialTerms: {
              assetBasis: proposal.terms.assetBasis,
              debtBasis: proposal.terms.debtBasis,
              assetSharesBps: proposal.terms.assetWeights,
              debtSharesBps: proposal.terms.debtWeights,
            },
          }
        : null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// POST opens a normal bill for a seated federal legislator or administrator.
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const sourceCountryId = sourceForCode((await params).code);
    if (!sourceCountryId) return errorResponse(404, "No federation decision here");
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const limit = checkRateLimit(`federation:${auth.user.userId}`, 5, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    const state = await getCachedGameStateCore(db);
    const year = earliestFederationDecisionYear(state?.preset ?? "", sourceCountryId);
    const currentYear = state?.currentYear;
    if (year === null || typeof currentYear !== "number" || currentYear < year)
      return errorResponse(409, "The federation decision is not available yet.");
    const character = await getCharacterByUserId(db, auth.user.userId);
    const legislature = getCountryConfig(sourceCountryId, "1991-default").legislature;
    const chamberKeys = [legislature.lowerChamber.key];
    if (legislature.bicameral && legislature.upperChamber)
      chamberKeys.push(legislature.upperChamber.key);
    const officeTypes = chamberKeys.map((chamber) =>
      getOfficeTypeForChamber(sourceCountryId, chamber, "1991-default")
    );
    const official = character
      ? await electedOfficialsCollection<Document>(db).findOne({
          characterId: character._id,
          countryId: sourceCountryId,
          officeType: { $in: officeTypes },
        })
      : null;
    if (!official && auth.user.isAdmin !== true)
      return errorResponse(403, "A seated federal legislator must open this decision.");
    const freeze = await checkLegislationFreeze(sourceCountryId);
    if (!freeze.ok) return freeze.response;
    const sharedAssets = (
      await loadLiveSuccessionInventory(db, sourceCountryId)
    ).custodyAssets.filter(
      (asset) => asset.kind === "strategic-force" || asset.homeRegionId === null
    );
    const assigned = parsed.data.negotiatedCustodians;
    const participants = new Set(defaultFederationParticipants(sourceCountryId));
    for (const shares of [parsed.data.assetSharesBps, parsed.data.debtSharesBps]) {
      if (
        shares !== undefined &&
        (Object.keys(shares).length !== participants.size ||
          Object.keys(shares).some((id) => !participants.has(id)) ||
          Object.values(shares).reduce((sum, share) => sum + share, 0) !== 10_000)
      )
        return errorResponse(
          400,
          "Financial shares must name every successor and total 10,000 basis points."
        );
    }
    if (
      Object.keys(assigned).length !== sharedAssets.length ||
      sharedAssets.some(({ assetId }) => !participants.has(assigned[assetId]))
    )
      return errorResponse(
        400,
        "Choose a successor custodian for every shared or strategic asset."
      );
    const proposal = await openDefaultFederationPoliticalProposal({
      db,
      sourceCountryId,
      currentYear,
      now: new Date(),
      negotiatedCustodians: assigned,
      assetSharesBps: parsed.data.assetSharesBps,
      debtSharesBps: parsed.data.debtSharesBps,
      revision: parsed.data.revision,
      sponsorParty: typeof official?.party === "string" ? official.party : undefined,
    });
    return NextResponse.json(
      { billId: proposal.billId.toString(), status: proposal.status },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof FederationProposalConflictError) return errorResponse(409, error.message);
    return handleRouteError(error);
  }
}
