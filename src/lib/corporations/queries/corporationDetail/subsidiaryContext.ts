import { ObjectId, type Db } from "mongodb";
import { viewerRunsCorporation } from "@/lib/corporations/ceoActor";
import type { Corporation } from "@/lib/db/types/corporation";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import {
  acquirerOwnershipPercent,
  HOSTILE_TAKEOVER_PREMIUM_RATE,
  getControllingCorporateParent,
  HOSTILE_TAKEOVER_OWNERSHIP_THRESHOLD_PERCENT,
  SUBSIDIARY_OWNERSHIP_THRESHOLD_PERCENT,
} from "@/lib/corporations/corporateOwnership";
import {
  canActOnCorporationAsParent,
  isAiRunCorporation,
} from "@/lib/corporations/subsidiaries/authorization";
import {
  activeParentDividendFloorPct,
  isEligibleAsSubsidiary,
  isEligibleAsSubsidiaryParent,
  isFormalizedSubsidiary as isFormalizedSubsidiaryHelper,
} from "@/lib/corporations/subsidiaries/helpers";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadValuationFxRates,
} from "@/lib/currency/corporationCapital";
import {
  corporationWithReservedHoldings,
  loadReservedPositionsPlacedBy,
} from "@/lib/corporations/reservedCorporateHoldings";
import { MAX_DIVIDEND_RATE } from "@/lib/constants/corporations";
import {
  STRENGTH_UPKEEP_STAGE,
  loadStrengthUpkeepStage,
  strengthUpkeepActive,
} from "@/lib/corporations/strengthUpkeep";
import { spinOffCooldownTurnsRemaining } from "@/lib/corporations/subsidiaries/constants";
import { loadTakeoverLenders } from "@/lib/corporations/commands/takeovers/takeoverFinancing";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { hasPendingGroupTransitionBetween } from "@/lib/corporations/subsidiaries/groupTransitionGuard";
import {
  controllingParentOnlyNonCeoHolder,
  listingParentApprovalMatches,
} from "@/lib/corporations/listingParentApproval";

async function buildHostileTakeoverEligibility(
  db: Db,
  corporation: Corporation,
  viewerUserId: string | null | undefined,
  sharedValuationFx?: Map<import("@/lib/constants/currencies").CurrencyCode, number>
) {
  if (!viewerUserId || corporation.countryOwnerId) return null;

  const myCorps = await corporationsCollection(db)
    .find({
      userId: new ObjectId(viewerUserId),
      ceoVacant: { $ne: true },
      countryOwnerId: { $exists: false },
    })
    .project({ _id: 1 })
    .toArray();

  // Valuation map, not the settlement map: this value is DISPLAYED and RANKED.
  // The settlement map leaves the six bloc currencies (PLZ/CSK/HUF/YUD/BGL/ROL,
  // 102 corps) missing on purpose, which converted them at 1.0. See
  // corporationCapital.ts.
  const fxByCurrency = sharedValuationFx ?? (await loadValuationFxRates(db));
  for (const mc of myCorps) {
    const acqPct = acquirerOwnershipPercent(mc._id, corporation);
    if (acqPct > HOSTILE_TAKEOVER_OWNERSHIP_THRESHOLD_PERCENT) {
      const [outstandingBonds, parentCorp] = await Promise.all([
        bondsCollection(db)
          .find(
            { corporationId: corporation._id, matured: false },
            { projection: { _id: 1, totalIssued: 1 } }
          )
          .toArray(),
        corporationsCollection(db).findOne(
          { _id: mc._id },
          {
            projection: {
              _id: 1,
              liquidCapital: 1,
              liquidCurrencyCode: 1,
              countryId: 1,
              pendingGroupTransitions: 1,
            },
          }
        ),
      ]);
      const outstandingBondDebt = outstandingBonds.reduce((sum, b) => sum + b.totalIssued, 0);
      const parentFx = parentCorp ? fxRateForCorpFromMap(parentCorp, fxByCurrency) : 1;
      const parentLiquidAnchor = parentCorp
        ? corpLiquidCapitalToAnchor(parentCorp.liquidCapital, parentCorp, parentFx)
        : 0;
      const parentCurrency = parentCorp
        ? (COUNTRY_CURRENCY_MAP[parentCorp.countryId] ?? "USD")
        : "USD";
      const mergeBlockedByPendingGroupTransition = parentCorp
        ? await hasPendingGroupTransitionBetween(db, parentCorp, corporation)
        : false;

      const lenders =
        parentCorp && !mergeBlockedByPendingGroupTransition
          ? await loadTakeoverLenders(db, parentCorp, corporation._id)
          : [];
      const outsideShares = (corporation.shareholders ?? [])
        .filter((holder) => !holder.corporationId?.equals(mc._id))
        .reduce((sum, holder) => sum + Math.max(0, holder.shares ?? 0), 0);
      const costAnchor = corpLiquidCapitalToAnchor(
        outsideShares * corporation.sharePrice * (1 + HOSTILE_TAKEOVER_PREMIUM_RATE),
        corporation,
        fxRateForCorpFromMap(corporation, fxByCurrency)
      );

      return {
        lenders,
        /** Before any floor a bank's or the balance sheet's book value sets. */
        estimatedCostLocal: Math.ceil(anchorToCorpLiquidCapital(costAnchor, parentCorp, parentFx)),
        parentCashLocal: parentCorp?.liquidCapital ?? 0,
        parentCorporationId: mc._id.toString(),
        ownershipPct: Math.round(acqPct * 100) / 100,
        outstandingBonds: outstandingBonds.length,
        outstandingBondDebt,
        parentLiquidCapital: parentLiquidAnchor,
        parentLiquidCurrencyCode: parentCurrency,
        mergeBlockedByPendingGroupTransition,
      };
    }
  }

  return null;
}

export interface ParentCorporationPayload {
  _id: string;
  sequentialId?: number;
  name: string;
  ownershipPct: number;
}

export interface SubsidiaryPayload {
  _id: string;
  sequentialId?: number;
  name: string;
  ownershipPct: number;
}

/**
 * Parent-consent path for a private corporation's listing when the controlling
 * corporate parent is its only non-CEO shareholder (the parent is diluting
 * itself). Null when the parent is not the sole non-CEO holder.
 */
export interface ListingParentApprovalPayload {
  /** A valid approval from the parent's current CEO is recorded. */
  approved: boolean;
  /** Turn the current approval was recorded, when approved. */
  approvedAtTurn?: number;
  /** Viewer is the controlling parent's CEO and may approve or withdraw it. */
  canApprove: boolean;
}

export interface SubsidiaryContextResult {
  parentCorporationPayload: ParentCorporationPayload | null;
  listingParentApproval: ListingParentApprovalPayload | null;
  subsidiariesPayload: SubsidiaryPayload[];
  isFormalizedSub: boolean;
  activeFloorPct: number;
  canManageAsParent: boolean;
  /** The viewer, as controlling parent CEO, may retool and rebrand this AI-run subsidiary. */
  canDirectAsParent: boolean;
  canFormalizeAsSubsidiary: boolean;
  canSpinOff: boolean;
  /** Turns left before this corporation may spin off again; 0 when ready. */
  spinOffCooldownTurnsRemaining: number;
  hostileTakeoverEligibility: Awaited<ReturnType<typeof buildHostileTakeoverEligibility>>;
  /**
   * Present only for the CEO of a group leader whose group runs under
   * strength upkeep. The leader pays each formalized subsidiary part of the
   * strength it gains, so the CEO tab's own projection (which counts only the
   * budget's growth and the decay) is incomplete without saying so.
   */
  groupStrengthTransfer: { subsidiaryCount: number } | null;
}

/**
 * Parent / subsidiary / takeover / spin-off context for the detail view.
 *
 * The parent-corp lookup, the subsidiary-candidates query, and the hostile-
 * takeover eligibility build are independent, so they fan out in one round
 * trip instead of three sequential awaits. Control is VOTING power everywhere
 * (dual-class corps carry superShareMultiplier through the same helper the
 * takeover path uses).
 */
export async function loadSubsidiaryContext(
  db: Db,
  corporationForControl: Corporation,
  corporation: Corporation,
  viewerUserId: string | null | undefined,
  currentTurn: number,
  viewerCharacterId?: string | null,
  options?: {
    valuationFxByCurrency?: Map<import("@/lib/constants/currencies").CurrencyCode, number>;
    reservedPlaced?: Awaited<ReturnType<typeof loadReservedPositionsPlacedBy>>;
  }
): Promise<SubsidiaryContextResult> {
  const controllingParent = getControllingCorporateParent(corporationForControl);
  // The parent-corp lookup, the subsidiary-candidates query, and the hostile-
  // takeover eligibility build are independent - fan them out in one round
  // trip instead of three sequential awaits.
  const [pDoc, subsidiaryCandidates, hostileTakeoverEligibility, reservedPlacedByThisCorp] =
    await Promise.all([
      controllingParent
        ? corporationsCollection(db).findOne(
            { _id: controllingParent.corporationId },
            {
              projection: {
                _id: 1,
                name: 1,
                sequentialId: 1,
                userId: 1,
                ceoId: 1,
                ceoType: 1,
                ceoVacant: 1,
                caretakerCeo: 1,
              },
            }
          )
        : Promise.resolve(null),
      corporationsCollection(db)
        .find({
          shareholders: {
            $elemMatch: {
              corporationId: corporation._id,
              shares: { $gt: 0 },
            },
          },
        })
        // superShareMultiplier is required: control is voting power, and a
        // dual-class corp's voting total differs from its share total.
        .project<
          Pick<
            Corporation,
            | "_id"
            | "name"
            | "sequentialId"
            | "totalShares"
            | "shareholders"
            | "superShareMultiplier"
            | "subsidiaryFormalizedAtTurn"
          >
        >({
          _id: 1,
          name: 1,
          sequentialId: 1,
          totalShares: 1,
          shareholders: 1,
          superShareMultiplier: 1,
          subsidiaryFormalizedAtTurn: 1,
        })
        .toArray(),
      buildHostileTakeoverEligibility(
        db,
        corporation,
        viewerUserId,
        options?.valuationFxByCurrency
      ),
      options?.reservedPlaced
        ? Promise.resolve(options.reservedPlaced)
        : loadReservedPositionsPlacedBy(db, corporation._id),
    ]);

  let parentCorporationPayload: ParentCorporationPayload | null = null;
  if (controllingParent && pDoc) {
    parentCorporationPayload = {
      _id: pDoc._id.toString(),
      sequentialId: pDoc.sequentialId,
      name: pDoc.name,
      ownershipPct: controllingParent.ownershipPct,
    };
  }

  const subsidiariesPayload: SubsidiaryPayload[] = [];
  // Counted for the group payment disclosure below: only formalized
  // subsidiaries are group members that the leader pays for.
  let formalizedSubsidiaryCount = 0;
  const reservedSharesByTarget = new Map(
    reservedPlacedByThisCorp.map((r) => [r.targetCorpId.toString(), r.shares])
  );
  const candidateIds = new Set(subsidiaryCandidates.map((s) => s._id.toString()));
  const missingReservedIds = reservedPlacedByThisCorp
    .map((r) => r.targetCorpId)
    .filter((id) => !candidateIds.has(id.toString()));
  if (missingReservedIds.length > 0) {
    const extraSubs = await corporationsCollection(db)
      .find({ _id: { $in: missingReservedIds } })
      .project<
        Pick<
          Corporation,
          | "_id"
          | "name"
          | "sequentialId"
          | "totalShares"
          | "shareholders"
          | "superShareMultiplier"
          | "subsidiaryFormalizedAtTurn"
        >
      >({
        _id: 1,
        name: 1,
        sequentialId: 1,
        totalShares: 1,
        shareholders: 1,
        superShareMultiplier: 1,
        subsidiaryFormalizedAtTurn: 1,
      })
      .toArray();
    subsidiaryCandidates.push(...extraSubs);
  }
  for (const sub of subsidiaryCandidates) {
    const reservedShares = reservedSharesByTarget.get(sub._id.toString()) ?? 0;
    const subForControl = corporationWithReservedHoldings(sub as Corporation, [
      { corporationId: corporation._id, shares: reservedShares },
    ]);
    const total = subForControl.totalShares ?? 0;
    if (total <= 0) continue;
    // Control is VOTING power everywhere else in the subsidiary model
    // (getControllingCorporateParent, the formalize guard, the hostile
    // threshold). Listing by raw share percent made a dual-class corp appear
    // in, or vanish from, the parent's subsidiary list while the actions on it
    // disagreed. Same helper the takeover path uses.
    const pct = acquirerOwnershipPercent(corporation._id, subForControl);
    if (pct > SUBSIDIARY_OWNERSHIP_THRESHOLD_PERCENT) {
      if (sub.subsidiaryFormalizedAtTurn != null) formalizedSubsidiaryCount += 1;
      subsidiariesPayload.push({
        _id: sub._id.toString(),
        sequentialId: sub.sequentialId,
        name: sub.name,
        ownershipPct: Math.round(pct * 100) / 100,
      });
    }
  }

  // Subsidiary corporations: derive management/formalization eligibility for
  // the viewer + honor the parent dividend floor.
  const isFormalizedSub = isFormalizedSubsidiaryHelper(corporation, controllingParent);
  // The budget line shows growth bought less the 5% decay, not the
  // strength the leader transfers to subsidiaries. Flag the incomplete figure
  // so a rising forecast is not read against a falling total. Only the group
  // leader pays, so only its CEO needs this note.
  const viewerIsCeoOfThisCorp = viewerRunsCorporation(corporation, viewerUserId, viewerCharacterId);
  // Parent listing consent: only when the controlling parent is the sole non-CEO
  // shareholder. The parent's own CEO sees the approve/withdraw action; this
  // corporation's CEO sees whether approval is in place for the IPO card.
  let listingParentApproval: ListingParentApprovalPayload | null = null;
  if (corporation.isPrivate && !corporation.countryOwnerId) {
    const onlyParent = controllingParentOnlyNonCeoHolder(corporation);
    if (
      onlyParent &&
      pDoc &&
      controllingParent &&
      onlyParent.parentCorporationId.equals(controllingParent.corporationId)
    ) {
      const approved = listingParentApprovalMatches(corporation, pDoc);
      listingParentApproval = {
        approved,
        ...(approved && corporation.listingParentApproval
          ? { approvedAtTurn: corporation.listingParentApproval.approvedAtTurn }
          : {}),
        canApprove:
          viewerUserId != null && viewerRunsCorporation(pDoc, viewerUserId, viewerCharacterId),
      };
    }
  }
  const groupStrengthTransfer =
    viewerIsCeoOfThisCorp &&
    !isFormalizedSub &&
    formalizedSubsidiaryCount > 0 &&
    strengthUpkeepActive(await loadStrengthUpkeepStage(db), STRENGTH_UPKEEP_STAGE.SYNERGY_TRANSFER)
      ? { subsidiaryCount: formalizedSubsidiaryCount }
      : null;
  const activeFloorPct = activeParentDividendFloorPct({
    parentDividendFloorPct: corporation.parentDividendFloorPct,
    parentAutoFund: corporation.parentAutoFund,
    parentDividendFloorSetByCorpId: corporation.parentDividendFloorSetByCorpId,
    controllingParent,
    maxRate: MAX_DIVIDEND_RATE,
  });
  let canManageAsParent = false;
  let canFormalizeAsSubsidiary = false;
  // Viewer (as CEO of this corp) may spin off a subsidiary when the corp is
  // eligible to act as a parent. The command re-checks cooldown + sector count.
  const canSpinOff = viewerIsCeoOfThisCorp && isEligibleAsSubsidiaryParent(corporation);
  // The command enforces this cooldown, so the page counts it down from the
  // same helper instead of showing a button that is guaranteed to fail.
  const spinOffCooldownRemaining = spinOffCooldownTurnsRemaining(
    corporation.lastSpinOffTurn,
    currentTurn
  );
  if (viewerUserId) {
    canManageAsParent = await canActOnCorporationAsParent(
      db,
      { userId: viewerUserId, activeCharacterId: viewerCharacterId },
      corporation
    );
    // Viewer may formalize iff they are CEO of the corp controlling >50% of this
    // target, both corps are eligible, and it is not already formalized. Cycle
    // safety is enforced authoritatively by the formalize command.
    if (
      !isFormalizedSub &&
      controllingParent != null &&
      pDoc != null &&
      isEligibleAsSubsidiary(corporation) &&
      corporation.subsidiaryFormalizedAtTurn == null
    ) {
      const parentDoc = await corporationsCollection(db).findOne(
        { _id: controllingParent.corporationId },
        {
          projection: {
            userId: 1,
            ceoId: 1,
            ceoType: 1,
            caretakerCeo: 1,
            ceoVacant: 1,
            countryOwnerId: 1,
            subsidiaryFormalizedAtTurn: 1,
          },
        }
      );
      canFormalizeAsSubsidiary =
        parentDoc != null &&
        viewerRunsCorporation(parentDoc, viewerUserId, viewerCharacterId) &&
        isEligibleAsSubsidiaryParent(parentDoc);
    }
  }

  return {
    parentCorporationPayload,
    listingParentApproval,
    subsidiariesPayload,
    isFormalizedSub,
    activeFloorPct,
    canManageAsParent,
    canDirectAsParent: canManageAsParent && isAiRunCorporation(corporation),
    canFormalizeAsSubsidiary,
    canSpinOff,
    spinOffCooldownTurnsRemaining: spinOffCooldownRemaining,
    hostileTakeoverEligibility,
    groupStrengthTransfer,
  };
}
