import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError } from "@/lib/api/errors";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { requireCeo, resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { getCachedGameStateCore } from "@/lib/gameState";
import { getAuthUser } from "@/lib/auth";
import { viewerHoldsShares } from "@/lib/corporations/viewerShareholding";
import { loadCorporationDetailView } from "@/lib/corporations/queries/corporationDetail";
import {
  activeCorporateOfficer,
  canAppointCorporateOfficers,
  CORPORATE_OFFICER_ROLES,
  isCorporateOfficer,
} from "@/lib/corporations/rules/corporateOfficers";
import { loadCorporationDefenceContracts } from "@/lib/corporations/queries/corporationDefenceContracts";
import { resolveGameYear } from "@/lib/era/era";
import {
  shouldRedactCorporation,
  isAdminOnlyView,
  redactPrivateCorporation,
  redactPrivateSectorRow,
} from "@/lib/corporations/redaction";

import { corporationWikiSlug } from "@/lib/wiki/playerPages";
import {
  booksAreExposed,
  getFogFactor,
  applyFogToFinancials,
  applyFogToBalanceSheet,
  applyFogToSectorPhysicals,
  getSectorPhysicalsFogFactors,
  buildQuarterlySnapshot,
  FINANCIAL_FOG_QUARTER_TURNS,
  FINANCIAL_FOG_MAX_DEVIATION,
} from "@/lib/corporations/financialFogOfWar";
import type { FinancialFogMeta } from "@/lib/corporations/financialFogOfWar";

import { FINANCIAL_DISTRESS_GRACE_TURNS } from "@/lib/nationalization/constants";
import { isContractIssuanceEnabled } from "@/lib/extraction/featureFlag";
import { buildCorpNationalizationThreat } from "@/lib/nationalization/corpNationalizationThreat";
import { buildCorpNationalizationStatus } from "@/lib/nationalization/corpNationalizationStatus";
import { marketAtLeast, getMarketSystemMode } from "@/lib/market/featureFlag";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { isConglomerateScopeEnabled } from "@/lib/stores/rules/stock/conglomerateScope";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { wikiPagesCollection } from "@/lib/db/repositories/wikiPages";
import { corporationPrivatizationVotesCollection } from "@/lib/db/repositories/corporationPrivatizationVotes";
import { corporationVotesCollection } from "@/lib/db/repositories/corporationVotes";
import { bondsCollection } from "@/lib/db/repositories/bonds";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/** Narrow an untyped payload value to a finite number, else null. */
function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export interface CorporationDetailLoadSuccess {
  ok: true;
  modViewEnabled: boolean;
  payload: Record<string, unknown>;
}

export type CorporationDetailLoadResult =
  CorporationDetailLoadSuccess | { ok: false; response: NextResponse };

/**
 * Load the corporation detail payload shared by GET /api/corporations/[id]
 * and the /corporation/[id] Server Component so auth, redaction, fog-of-war,
 * and secondary hints stay identical on both paths.
 */
export async function loadCorporationDetailPayload(
  id: string,
  options?: { modView?: boolean }
): Promise<CorporationDetailLoadResult> {
  const db = await getDb();
  const [gameState, config, resolved, authUser] = await Promise.all([
    getCachedGameStateCore(db),
    // Private supply-agreements gate - a governor-set gameConfig flag ("default"
    // doc), surfaced on the corp payload so the CEO panel can show/hide without
    // an extra round-trip.
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          supplyAgreementsEnabled: 1,
          contractIssuanceEnabled: 1,
          mediaEditorialEnabled: 1,
          marketSystemMode: 1,
          productLinesV2Enabled: 1,
          retailV2Enabled: 1,
          conglomerateScopeStage: 1,
          mediaOperatingModelsEnabled: 1,
          mediaProductSlatesEnabled: 1,
          brandLoyaltyEnabled: 1,
          brandLoyaltySliceEnabled: 1,
          qualityPremiumPricingEnabled: 1,
        },
      }
    ),
    resolveCorporation(db, id),
    getAuthUser().catch(() => null),
  ]);
  const currentTurn = gameState?.currentTurn ?? 0;
  const techTreesEnabled = true;
  const supplyAgreementsEnabled = config?.supplyAgreementsEnabled === true;
  // Extraction-contract gate - surfaced on the corp payload so the Contracts
  // tab (offers / active contracts) can show/hide without an extra round-trip.
  if (!resolved.ok) return { ok: false, response: resolved.response };
  const { corporation } = resolved;
  const needsCorpActionCheck = !!authUser && !requireCeo(corporation, authUser);
  const [contractIssuanceEnabled, marketSystemMode, corpActionsBlocked] = await Promise.all([
    isContractIssuanceEnabled(config),
    getMarketSystemMode(config),
    needsCorpActionCheck ? requireCorporationActionsEnabled(db) : Promise.resolve(true),
  ]);
  const productLinesV2Enabled =
    config?.productLinesV2Enabled === true && marketAtLeast(marketSystemMode, "plants");
  const canManageCorporation = needsCorpActionCheck && !corpActionsBlocked;
  const canManageAcquisitions = canManageCorporation;
  const mediaEditorialEnabled = config?.mediaEditorialEnabled === true;
  const mediaOperatingModelsEnabled = config?.mediaOperatingModelsEnabled === true;
  const mediaProductSlatesEnabled =
    config?.mediaProductSlatesEnabled === true &&
    mediaOperatingModelsEnabled &&
    config.brandLoyaltyEnabled === true &&
    config.brandLoyaltySliceEnabled === true &&
    config.qualityPremiumPricingEnabled === true &&
    marketAtLeast(marketSystemMode, "clearing");
  const modViewEnabled =
    !authUser?.isAdmin && authUser?.isModerator === true && options?.modView === true;
  const detail = (await loadCorporationDetailView({
    db,
    corporation,
    currentTurn,
    viewerUserId: authUser?.userId ?? null,
    viewerCharacterId: authUser?.activeCharacterId ?? null,
  })) as Record<string, unknown>;
  const hasFinancialSector =
    Array.isArray(detail.sectors) &&
    (detail.sectors as Array<{ sectorType?: string }>).some(
      (sector) => sector.sectorType === "financial"
    );
  // Matches GET /api/banking/corporation/[id] (requires auth, then financial sector or active charter).
  const showBankTab =
    !!authUser && (hasFinancialSector || corporation.bankCharter?.status === "active");
  (detail.corporation as Record<string, unknown>).showBankTab = showBankTab;
  const hasMediaSector =
    corporation.type === "media" ||
    corporation.secondaryType === "media" ||
    (Array.isArray(detail.sectors) &&
      (detail.sectors as Array<{ sectorType?: string }>).some(
        (sector) => sector.sectorType === "media"
      ));
  const canEditEditorialStance =
    canManageCorporation &&
    mediaEditorialEnabled &&
    Array.isArray(detail.sectors) &&
    (detail.sectors as Array<{ sectorType?: string }>).some(
      (sector) => sector.sectorType === "media"
    );
  (detail.corporation as Record<string, unknown>).canEditEditorialStance = canEditEditorialStance;

  const viewerManagesCorporateOfficers =
    !!authUser &&
    (canAppointCorporateOfficers(corporation, authUser) ||
      CORPORATE_OFFICER_ROLES.some((role) => isCorporateOfficer(corporation, authUser, role)));
  const corporateOfficerSummaries = CORPORATE_OFFICER_ROLES.flatMap((role) => {
    const officer = activeCorporateOfficer(corporation, role);
    return officer
      ? [{ role, name: officer.name, characterId: officer.characterId.toString() }]
      : [];
  });
  (detail.corporation as Record<string, unknown>).canManageAcquisitions = canManageAcquisitions;
  (detail.corporation as Record<string, unknown>).showCorporateOfficers =
    viewerManagesCorporateOfficers;
  (detail.corporation as Record<string, unknown>).officers = corporateOfficerSummaries;

  const wikiSlug =
    corporation.sequentialId != null ? corporationWikiSlug(corporation.sequentialId) : null;
  const parentInfo = (detail.corporation as Record<string, unknown>).parentCorporation as
    { _id: string } | null | undefined;
  const needsParentCheck = Boolean(
    authUser?.userId && parentInfo?._id && ObjectId.isValid(parentInfo._id)
  );

  const [
    editorial,
    openVote,
    wikiDoc,
    nationalizationThreat,
    nationalizationStatusSummary,
    openVotesCount,
    activeBonds,
    parentCorp,
    viewerIsShareholder,
    defence,
  ] = await Promise.all([
    mediaEditorialEnabled && hasMediaSector
      ? corporationsCollection(db).findOne(
          { _id: corporation._id },
          { projection: { editorialStance: 1 } }
        )
      : Promise.resolve(null),
    // Surface any open privatization vote so the corp page can mount the panel.
    corporationPrivatizationVotesCollection(db).findOne(
      { corporationId: corporation._id, status: "open" },
      { projection: { _id: 1 } }
    ),
    // The hero links to `/wiki/corp-<sequentialId>`, which only renders published, non-private pages.
    wikiSlug
      ? wikiPagesCollection(db).findOne(
          { slug: wikiSlug, status: "published", private: { $ne: true } },
          { projection: { _id: 1 } }
        )
      : Promise.resolve(null),
    // Public legislative-nationalization threat (non-state corps).
    corporation.countryOwnerId
      ? Promise.resolve(null)
      : buildCorpNationalizationThreat(db, corporation, currentTurn),
    // Public hint so clients skip /nationalization-status when empty.
    buildCorpNationalizationStatus(db, corporation, currentTurn),
    // Public hint so clients skip /votes?status=open when empty.
    corporationVotesCollection(db).countDocuments({
      corporationId: corporation._id,
      status: "open",
    }),
    // Lightweight bond summary so Overview skips /bonds and /bond-default when unneeded.
    bondsCollection(db)
      .find(
        { corporationId: corporation._id, matured: false },
        { projection: { defaulted: 1, maturityTurn: 1 } }
      )
      .toArray(),
    needsParentCheck
      ? corporationsCollection(db).findOne(
          { _id: new ObjectId(parentInfo!._id) },
          { projection: { userId: 1, ceoId: 1, ceoType: 1, caretakerCeo: 1, ceoVacant: 1 } }
        )
      : Promise.resolve(null),
    viewerHoldsShares(db, corporation, authUser?.userId),
    loadCorporationDefenceContracts(
      db,
      corporation._id,
      resolveGameYear(gameState ?? {}) ?? 0,
      currentTurn
    ),
  ]);

  const hasNationalizationStatus = nationalizationStatusSummary.hasStatus;
  let activeBondCount = 0;
  let hasDefaultedBond = false;
  let soonestMaturityTurn: number | null = null;
  for (const bond of activeBonds) {
    if (bond.defaulted) {
      hasDefaultedBond = true;
    } else {
      activeBondCount += 1;
      if (
        typeof bond.maturityTurn === "number" &&
        (soonestMaturityTurn === null || bond.maturityTurn < soonestMaturityTurn)
      ) {
        soonestMaturityTurn = bond.maturityTurn;
      }
    }
  }
  const bondSummary = {
    activeCount: activeBondCount,
    hasDefaulted: hasDefaultedBond,
    soonestMaturityTurn,
  };

  if (editorial?.editorialStance) corporation.editorialStance = editorial.editorialStance;

  const openPrivatizationVoteId = openVote?._id?.toString() ?? null;
  (detail.corporation as Record<string, unknown>).openPrivatizationVoteId = openPrivatizationVoteId;
  (detail.corporation as Record<string, unknown>).openVotesCount = openVotesCount;
  (detail.corporation as Record<string, unknown>).hasNationalizationStatus =
    hasNationalizationStatus;
  (detail.corporation as Record<string, unknown>).bondSummary = bondSummary;

  const wikiPagePublished = wikiDoc != null;
  (detail.corporation as Record<string, unknown>).wikiPagePublished = wikiPagePublished;

  // Public nationalization-risk surface (player corps only).
  const sinceTurn = corporation.financialDistressSinceTurn;
  const nationalizationRisk =
    sinceTurn != null && corporation.userId != null && !corporation.countryOwnerId
      ? {
          sinceTurn,
          turnsUntilEligible: Math.max(
            0,
            FINANCIAL_DISTRESS_GRACE_TURNS - (currentTurn - sinceTurn)
          ),
        }
      : null;
  (detail.corporation as Record<string, unknown>).nationalizationRisk = nationalizationRisk;
  (detail.corporation as Record<string, unknown>).nationalizationThreat = nationalizationThreat;
  (detail.corporation as Record<string, unknown>).techTreesEnabled = techTreesEnabled;
  (detail.corporation as Record<string, unknown>).supplyAgreementsEnabled = supplyAgreementsEnabled;
  (detail.corporation as Record<string, unknown>).contractIssuanceEnabled = contractIssuanceEnabled;
  (detail.corporation as Record<string, unknown>).mediaEditorialEnabled = mediaEditorialEnabled;
  (detail.corporation as Record<string, unknown>).mediaOperatingModelsEnabled =
    mediaOperatingModelsEnabled;
  (detail.corporation as Record<string, unknown>).mediaProductSlatesEnabled =
    mediaProductSlatesEnabled;
  if (mediaEditorialEnabled && hasMediaSector) {
    (detail.corporation as Record<string, unknown>).editorialStance =
      corporation.editorialStance ?? { economic: 0, social: 0 };
  }
  (detail.corporation as Record<string, unknown>).productLinesV2Enabled = productLinesV2Enabled;
  (detail.corporation as Record<string, unknown>).retailV2Enabled =
    config?.retailV2Enabled === true;
  // State-owned corporations run at full cost whatever they own.
  (detail.corporation as Record<string, unknown>).singleIndustryCreditEnabled =
    isConglomerateScopeEnabled(config) && !isStateOwned(corporation);

  let redact = shouldRedactCorporation(
    corporation,
    authUser?.userId ?? undefined,
    authUser?.isAdmin === true,
    modViewEnabled,
    authUser?.activeCharacterId ?? null
  );

  const viewerIsControllingParentCeo =
    parentCorp != null && authUser != null && isCeoActor(parentCorp, authUser);

  if (redact && viewerIsControllingParentCeo) {
    redact = false;
  }

  if (redact && viewerIsShareholder) {
    redact = false;
  }
  (detail.corporation as Record<string, unknown>).viewerIsShareholder = viewerIsShareholder;
  (detail.corporation as Record<string, unknown>).viewerIsControllingParentCeo =
    viewerIsControllingParentCeo;
  // Same account only: lets a non-CEO character point at the sibling that runs it.
  (detail.corporation as Record<string, unknown>).viewerAccountRunsCorporation =
    !!authUser?.userId &&
    corporation.ceoVacant !== true &&
    corporation.userId?.toString() === authUser.userId;

  if (redact) {
    // Sensitive financial fields live nested under `corporation`, `financials`,
    // `sectors`, and `balanceSheet`. Strip each appropriately rather than the
    // top-level wrapper. Reflects the same redaction rule used by the directory.
    const innerCorp = (detail.corporation as Record<string, unknown>) ?? {};
    const sectors = Array.isArray(detail.sectors)
      ? (detail.sectors as Array<Record<string, unknown>>).map((s) => redactPrivateSectorRow(s))
      : [];
    return {
      ok: true,
      modViewEnabled,
      payload: {
        corporation: {
          ...redactPrivateCorporation(innerCorp),
          viewerIsControllingParentCeo,
          viewerIsShareholder,
          canManageAcquisitions: false,
          canEditEditorialStance: false,
          showBankTab,
          showCorporateOfficers: viewerManagesCorporateOfficers,
          officers: viewerManagesCorporateOfficers ? corporateOfficerSummaries : [],
          openPrivatizationVoteId,
          openVotesCount,
          hasNationalizationStatus,
          bondSummary,
          nationalizationRisk,
          nationalizationThreat,
          techTreesEnabled,
          supplyAgreementsEnabled,
          contractIssuanceEnabled,
          mediaEditorialEnabled,
          mediaOperatingModelsEnabled,
          mediaProductSlatesEnabled,
          ...(mediaEditorialEnabled && hasMediaSector
            ? { editorialStance: corporation.editorialStance ?? { economic: 0, social: 0 } }
            : {}),
        },
        ceo: detail.ceo,
        ceoIsInactive: detail.ceoIsInactive,
        // Drop entire financials and balance sheet: they are pure financial signal.
        financials: null,
        sectors,
        balanceSheet: null,
        isPrivate: true,
      },
    };
  }

  // Financial fog of war — public corps only, non-insider viewers.
  // CEO and CEO of controlling parent see live data; everyone else gets the
  // last quarterly snapshot ± a deterministic ±0-10% estimate.
  const isNatcorp = !!corporation.countryOwnerId;
  const isPublicCorp = !corporation.isPrivate && !isNatcorp;

  let financialFogMeta: FinancialFogMeta | null = null;
  // Hoisted beside the fog meta: the payload below reports it so the page can
  // say WHY an outsider is seeing exact figures.
  let booksExposed = false;

  if (isPublicCorp) {
    const isInsider =
      authUser?.isAdmin === true ||
      (authUser != null && isCeoActor(corporation, authUser)) ||
      viewerIsControllingParentCeo;

    // A leaked corporation's books are OUT: the fog is skipped for everyone
    // until the exposure lapses. Expressed as a turn so it expires on its own
    // and nothing has to remember to clear it.
    booksExposed = booksAreExposed(corporation, currentTurn);

    if (!isInsider && !booksExposed) {
      // Last completed quarter boundary turn (turns divisible by FINANCIAL_FOG_QUARTER_TURNS).
      const quarterBoundaryTurn =
        Math.floor(currentTurn / FINANCIAL_FOG_QUARTER_TURNS) * FINANCIAL_FOG_QUARTER_TURNS;
      const fogSourceTurn = Math.max(0, quarterBoundaryTurn - FINANCIAL_FOG_QUARTER_TURNS);

      // Fetch the quarterly history snapshot (most recent turn <= fogSourceTurn).
      const historySnap =
        fogSourceTurn > 0
          ? await corporationHistoryCollection(db).findOne(
              { corporationId: corporation._id, turn: { $lte: fogSourceTurn } },
              {
                sort: { turn: -1 },
                projection: {
                  turn: 1,
                  revenue: 1,
                  income: 1,
                  totalCosts: 1,
                  liquidCapital: 1,
                  marketingStrength: 1,
                  logisticsStrength: 1,
                  currencyCode: 1,
                  perTurnBondCouponIncome: 1,
                  perTurnBondInterestExpense: 1,
                  perTurnBondDragOnNetIncome: 1,
                  dividendIncomeReceived: 1,
                  dividendPaidPerTurn: 1,
                  bondCouponFxFees: 1,
                  settledBondCouponIncome: 1,
                  settledBondInterestPaid: 1,
                  settledBankLoanInterestPaid: 1,
                  settledImfInterestPaid: 1,
                  settledImfInterestReceived: 1,
                  imfSettlementUnavailable: 1,
                },
              }
            )
          : null;

      const factor = getFogFactor(corporation._id.toString(), currentTurn);
      // C3: produced/sold get their own independent draws — see
      // `getSectorPhysicalsFogFactors`.
      const physicalFactors = getSectorPhysicalsFogFactors(corporation._id.toString(), currentTurn);
      const quarterly = buildQuarterlySnapshot(historySnap);

      financialFogMeta = {
        isFinancialFogOfWar: true,
        fogSourceTurn: quarterly.turn,
        // C3: the multiplier itself is never published — only its envelope.
        maxDeviation: FINANCIAL_FOG_MAX_DEVIATION,
        lastQuarterly: quarterly,
      };

      // Replace live financials and balance sheet with fogged estimates.
      if (detail.financials) {
        detail.financials = applyFogToFinancials(
          detail.financials as Parameters<typeof applyFogToFinancials>[0],
          factor
        );
      }
      if (detail.balanceSheet) {
        detail.balanceSheet = applyFogToBalanceSheet(
          detail.balanceSheet as Parameters<typeof applyFogToBalanceSheet>[0],
          factor
        );
      }
      // Also fog the liquidCapital shown on the corporation summary.
      const corpObj = detail.corporation as Record<string, unknown>;
      if (corpObj && typeof corpObj.liquidCapital === "number") {
        corpObj.liquidCapital = Math.round(corpObj.liquidCapital * factor);
      }

      // Plants tier: physical figures are financials too. Capacity, output,
      // sales and construction-in-progress get the same quarterly perturbation as
      // money lines, else a rival reads exact capacity while revenue is fogged.
      //
      // Fill rate is stripped, not perturbed: it is a ratio, so uniform fog leaves
      // it exact, and it reveals the incumbent cannot defend. Outsiders keep only
      // the coarse band.
      //
      // buildQueueSummary is dropped, not perturbed: its raw per-order unitsOrdered
      // sits next to the fogged corp-level unitsOnOrder, so summing rows recovers the
      // fog factor and every other fogged number. It also leaks exact delivery turns.
      // Insiders (CEO, controlling parent, admin) skip this branch and keep it.
      const foggedSectors = detail.sectors as Record<string, unknown>[] | undefined;
      if (Array.isArray(foggedSectors)) {
        for (const row of foggedSectors) {
          const fogged = applyFogToSectorPhysicals(
            {
              capacityUnits: numberOrNull(row.capacityUnits),
              producedUnits: numberOrNull(row.producedUnits),
              soldUnits: numberOrNull(row.soldUnits),
              mediaAdvertisingCampaignUnits: numberOrNull(row.mediaAdvertisingCampaignUnits),
              constructionInProgressAnchor: numberOrNull(row.constructionInProgressAnchor),
            },
            physicalFactors
          );
          Object.assign(row, fogged);
          row.buildQueueSummary = null;
          // A ratio: the uniform money fog cancels out of it, so perturbing
          // is pointless and publishing it exact hands an outsider the
          // profit-to-cost position the fog exists to blur. Insider-only,
          // like the exact fill rate.
          row.fillAdjustedMarginPct = null;
          // Also a ratio, and the same class of intel as the exact fill rate:
          // it names which of this corp's plants cannot reach their market.
          row.deliveryLimitedFraction = null;
          // Same class of intel: who a rival's output goes to.
          row.ownSiteShare = null;
          row.ownTruckHaulTeu = null;
          row.managementProfit = null;
          row.siteStatement = null;
          row.ownSiteMemoValue = null;
          row.companyWorth = null;
        }
      }
      const corpPhysical = corpObj?.physical as Record<string, unknown> | null | undefined;
      if (corpPhysical) {
        Object.assign(
          corpPhysical,
          applyFogToSectorPhysicals(
            {
              capacityUnits: numberOrNull(corpPhysical.capacityUnits),
              producedUnits: numberOrNull(corpPhysical.producedUnits),
              soldUnits: numberOrNull(corpPhysical.soldUnits),
              constructionInProgressAnchor: numberOrNull(corpPhysical.constructionInProgressAnchor),
            },
            physicalFactors
          )
        );
        corpPhysical.ownSiteShare = null;
        // Own draw again: sharing `base` with capacity/CIP would publish the
        // exact on-order-to-capacity ratio.
        corpPhysical.unitsOnOrder = Math.round(
          (numberOrNull(corpPhysical.unitsOnOrder) ?? 0) *
            getFogFactor(corporation._id.toString(), currentTurn, "onOrder")
        );
      }
    }
  }

  // Procurement position: what the state has contracted this corporation to build, and
  // the grade ceiling its R&D puts on what it can deliver. PUBLIC, like the rest of the
  // detail payload — a nation's arms suppliers are not a secret, and the CEO's own view
  // of it is what makes the defence tech tree worth investing in.

  if (
    isAdminOnlyView(corporation, authUser ?? null, {
      isParentCeo: viewerIsControllingParentCeo,
      booksExposed,
    })
  ) {
    (detail.corporation as Record<string, unknown>).adminView = true;
  }

  return {
    ok: true,
    modViewEnabled,
    payload: {
      ...detail,
      isPrivate: corporation.isPrivate ?? false,
      financialFogOfWar: financialFogMeta,
      // Only present when it means something. Sending `null` on every response
      // would change the payload shape for every corporation in the game to
      // carry a field that is empty virtually always.
      ...(booksExposed ? { booksExposedUntilTurn: corporation.booksExposedUntilTurn } : {}),
      defenceContracts: defence,
    },
  };
}

// GET /api/corporations/[id] - Return the corporation detail payload for the corporation page.
// Auth: public
// Errors: 400, 404
// Per-viewer fields (management capabilities, viewer ids) must never be
// cached across users.
export const GET = withNoStore(async function GET(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const modView = new URL(request.url).searchParams.get("modView") === "1";
    const result = await loadCorporationDetailPayload(id, { modView });
    if (!result.ok) return result.response;
    return NextResponse.json(result.payload);
  } catch (error) {
    return handleRouteError(error, { request, route: "/api/corporations/[id]" });
  }
});
