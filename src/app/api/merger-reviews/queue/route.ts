import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError } from "@/lib/api/errors";
import type { CountryId } from "@/lib/constants/countries";
import type { MergerReview } from "@/lib/db/types/mergerReview";
import { resolveMergerAuthority } from "@/lib/corporations/mergerReview/authority";
import { getCachedGameStateCore } from "@/lib/gameState";
import { getEnactedLevel } from "@/lib/politicalLegislation/enactedLevels";
import { getMechanicalLawLevels } from "@/lib/mechanicalLaws/levels";
import type { IndustryConcentrationSnapshot } from "@/lib/mechanicalLaws/concentrationHistory";
import { industryConcentrationHistoryCollection } from "@/lib/db/repositories/industryConcentrationHistory";
import { carriedLawIdFor } from "@/lib/politicalLegislation/carriedLaw";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import { loadCommandEconomyBlockedCountries } from "@/lib/economy/queries/commandEconomyMarketGate";
import {
  ANTITRUST_LAW_BY_COUNTRY,
  MERGER_REVIEW_BLOCK_MARGIN_PERCENT,
  MERGER_REVIEW_REMEDY_MARGIN_PERCENT,
  autoResolveDecision,
  thresholdForLevel,
} from "@/lib/corporations/mergerReview/constants";
import type { MergerReviewSummary } from "../route";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { mergerReviewsCollection } from "@/lib/db/repositories/mergerReviews";

/**
 * National referral queue for the officeholder's seat, plus referrals that
 * seat has already decided. Separate from the CEO endpoint so running a
 * corporation never reveals pending referrals against other firms.
 *
 * Authorization re-resolves the seat from `cabinetMembers` on every request;
 * whoever holds the seat now decides.
 *
 * Fails closed: no seat or a command economy yields `applies: false` so the
 * caller renders nothing rather than a misleading empty state.
 */
async function handleGET() {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);

    const [character, gameState] = await Promise.all([
      charactersCollection(db).findOne({ userId }, { projection: { _id: 1, countryId: 1 } }),
      getCachedGameStateCore(db),
    ]);
    if (!character?.countryId) return NextResponse.json({ applies: false });

    const authority = await resolveMergerAuthority(
      db,
      character.countryId,
      gameState?.currentYear ?? null
    );
    // No seat in this country, or not in this era: nothing to surface.
    if (!authority) return NextResponse.json({ applies: false });

    // The seat, re-resolved server-side, is the whole authorization.
    const holdsSeat = Boolean(
      authority.holderCharacterId && authority.holderCharacterId.equals(character._id)
    );
    if (!holdsSeat) return NextResponse.json({ applies: false });

    // Command economy: the state already owns production, so there is nothing
    // to referee and no queue to work.
    const blocked = await loadCommandEconomyBlockedCountries(db, [
      authority.countryId as CountryId,
    ]);
    if (blocked.has(authority.countryId as CountryId)) return NextResponse.json({ applies: false });

    const reviews = mergerReviewsCollection<MergerReview>(db);
    const [pendingDocs, decidedDocs] = await Promise.all([
      reviews
        .find({ status: "pending", countryId: authority.countryId })
        .sort({ decideByTurn: 1 })
        .toArray(),
      reviews
        .find({ countryId: authority.countryId, status: { $ne: "pending" } })
        .sort({ resolvedAtTurn: -1, createdAt: -1 })
        .limit(25)
        .toArray(),
    ]);

    // At "No Enforcement" nothing new can be referred. The surface still opens
    // if referrals opened under a stricter law are still pending, so repealing
    // the law never strands a referral with nobody able to decide it.
    // Same carried-law resolution the gate uses: a merge survivor can hold an
    // absorbed state's competition statute with no entry of its own, and this
    // surface must read the law that actually armed the referrals — otherwise
    // the authority who can decide them is told enforcement is dead.
    const ownLawId = ANTITRUST_LAW_BY_COUNTRY[authority.countryId as CountryId];
    const lawId =
      ownLawId ??
      (await carriedLawIdFor(db, authority.countryId, Object.values(ANTITRUST_LAW_BY_COUNTRY)));
    const mechLevels = await getMechanicalLawLevels(db, authority.countryId as CountryId);
    const level = !lawId
      ? 0
      : ownLawId
        ? mechLevels.competition
        : await getEnactedLevel(db, authority.countryId as LawCountryId, lawId);
    const enforcementLive = thresholdForLevel(level) != null;

    // Load latest two concentration snapshot turns for this country so the
    // authority can track HHI / Cross-Own MHHI over time.
    const histCol = industryConcentrationHistoryCollection<IndustryConcentrationSnapshot>(db);
    const latestDoc = await histCol.findOne(
      { countryId: authority.countryId },
      { sort: { turn: -1 }, projection: { turn: 1 } }
    );
    let concentrationWatchlist: Array<{
      sectorType: string;
      hhi: number;
      mhhi: number;
      mhhiDelta: number | null;
      top1SharePct: number;
      topGroupName: string;
      groupCount: number;
      turn: number;
    }> = [];
    if (latestDoc) {
      const prevDoc = await histCol.findOne(
        { countryId: authority.countryId, turn: { $lt: latestDoc.turn } },
        { sort: { turn: -1 }, projection: { turn: 1 } }
      );
      const [latestRows, prevRows] = await Promise.all([
        histCol.find({ countryId: authority.countryId, turn: latestDoc.turn }).toArray(),
        prevDoc
          ? histCol.find({ countryId: authority.countryId, turn: prevDoc.turn }).toArray()
          : Promise.resolve([] as IndustryConcentrationSnapshot[]),
      ]);
      const prevBySector = new Map(prevRows.map((r) => [r.sectorType, r.mhhi]));
      const rootIds = [...new Set(latestRows.map((r) => r.topGroupRootId).filter(Boolean))].filter(
        (id) => ObjectId.isValid(id)
      );
      const rootDocs =
        rootIds.length > 0
          ? await corporationsCollection(db)
              .find(
                { _id: { $in: rootIds.map((id) => new ObjectId(id)) } },
                { projection: { _id: 1, name: 1 } }
              )
              .toArray()
          : [];
      const nameById = new Map(rootDocs.map((c) => [c._id.toString(), c.name]));
      concentrationWatchlist = latestRows
        .filter((r) => r.mhhi >= 1800 || r.top1SharePct >= 30)
        .sort((a, b) => b.mhhi - a.mhhi)
        .map((r) => {
          const prev = prevBySector.get(r.sectorType);
          return {
            sectorType: r.sectorType,
            hhi: r.hhi,
            mhhi: r.mhhi,
            mhhiDelta: prev != null ? r.mhhi - prev : null,
            top1SharePct: r.top1SharePct,
            topGroupName: nameById.get(r.topGroupRootId) ?? r.topGroupRootId,
            groupCount: r.groupCount,
            turn: r.turn,
          };
        });
    }

    const toSummary = (review: MergerReview): MergerReviewSummary => ({
      id: review._id.toString(),
      acquirerName: review.acquirerName,
      targetName: review.targetName,
      countryId: review.countryId,
      seatName: authority.seatName,
      leadSectorType: review.leadSectorType,
      combinedSharePercent: review.combinedSharePercent,
      thresholdPercent: review.thresholdPercent,
      ...(review.reason ? { reason: review.reason } : {}),
      ...(review.crossOwnership
        ? {
            crossOwnership: {
              maxShares: review.crossOwnership.maxShares,
              totalShares: review.crossOwnership.totalShares,
            },
          }
        : {}),
      status: review.status,
      ...(review.resolvedBy ? { resolvedBy: review.resolvedBy } : {}),
      openedAtTurn: review.openedAtTurn,
      decideByTurn: review.decideByTurn,
      defaultDecision: review.crossOwnership
        ? "pending"
        : autoResolveDecision(review.combinedSharePercent, review.thresholdPercent),
      ...(review.remedySectorType ? { remedySectorType: review.remedySectorType } : {}),
      ...(review.decisionNote ? { decisionNote: review.decisionNote } : {}),
    });

    return NextResponse.json({
      applies: true,
      seatName: authority.seatName,
      countryId: authority.countryId,
      enforcementLive,
      lawLevels: {
        competition: level,
        subsidiaryLimits: mechLevels.subsidiaryLimits,
        foreignInvestment: mechLevels.foreignInvestment,
        smallBusinessTax: mechLevels.smallBusinessTax,
        smallBusinessLending: mechLevels.smallBusinessLending,
      },
      concentrationWatchlist,
      pending: pendingDocs.map(toSummary),
      decided: decidedDocs.map(toSummary),
      bands: {
        remedyMarginPercent: MERGER_REVIEW_REMEDY_MARGIN_PERCENT,
        blockMarginPercent: MERGER_REVIEW_BLOCK_MARGIN_PERCENT,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
