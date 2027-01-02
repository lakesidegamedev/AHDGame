import { ObjectId, type Db } from "mongodb";
import { afterCommit } from "@/lib/db/sessionDb";
import type { Corporation } from "@/lib/db/types/corporation";
import { computeIpoIssuance } from "../../ipoIssuance";
import { IPO_COOLDOWN_TURNS } from "@/lib/constants/corporations";
import { hasSuperShares, isValidSuperShareMultiplier } from "../../superShares";
import { recordAudit } from "@/lib/audit/recordAudit";
import { issuanceDilutionFactorExpr } from "@/lib/corporations/shareConsolidation";
import { emitTx } from "@/lib/financialTxLog/emit";
import {
  planEquityPrimaryPlacement,
  prepareEquityPrimaryPlacement,
  recordCappedPrimaryPlacement,
  refundPreparedEquityPlacement,
} from "@/lib/equities/primaryMarket";
import { primaryPlacementNotice } from "@/lib/equities/cashoutLimits";
import { equityPoolCurrency } from "@/lib/equities/marketPool";
import {
  settlePrimaryUnderwritingFill,
  type PrimaryUnderwritingFillInput,
} from "@/lib/banking/underwritingSettlement";
import type { ResolvedPrimaryUnderwritingOffer } from "@/lib/banking/underwritingOffer";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { resizeBoardForMode, type BoardMode } from "@/lib/corporations/board/boardMode";
import {
  controllingParentOnlyNonCeoHolder,
  nonCeoShareholders,
  resolveValidListingParentApproval,
} from "@/lib/corporations/listingParentApproval";

export interface GoPublicInput {
  db: Db;
  corporation: Corporation;
  floatPct: number;
  currentTurn: number;
  /**
   * Dual-class IPO: the founder's pre-IPO shares become supershares carrying
   * this many votes each, and the float cap rises to SUPERSHARE_IPO_MAX_FLOAT_PCT.
   */
  superShareMultiplier?: number;
  /** Frozen same-currency investment-bank quote selected by this issuer. */
  underwriting?: ResolvedPrimaryUnderwritingOffer;
  /** Optional board governance mode chosen at IPO. */
  boardMode?: BoardMode;
}

export type GoPublicResult =
  | { ok: false; error: string; status: number }
  | {
      ok: true;
      newShares: number;
      listedShares: number;
      requestedShares: number;
      pendingShares: number;
      proceeds: number;
      totalSharesAfter: number;
      grossPlacedLocal?: number;
      underwritingFeeLocal?: number;
      issuerNetLocal?: number;
      /** Plain explanation when the equity cashout limits changed the placement. */
      placementNotice?: string;
    };

/**
 * Convert a private corp to public by issuing new shares to the public float at
 * the current sharePrice. The market pays the treasury only for shares it places.
 *
 * Cooldown anchor: `lastPrivatizationTurn` only. The cooldown exists to prevent
 * rapid public↔private oscillation; a corp that has never been public (founded
 * private, never went private after IPO) has nothing to oscillate, so founding
 * turn is not an anchor — going public immediately after founding private is
 * equivalent to founding as a public IPO.
 */
export async function goPublic(input: GoPublicInput): Promise<GoPublicResult> {
  const { db, corporation, floatPct, currentTurn, superShareMultiplier, underwriting, boardMode } =
    input;
  const boardUpdate = boardMode
    ? resizeBoardForMode({
        existing: (corporation.boardOfDirectors ?? []).map((seat) => ({
          ...seat,
          directorCharacterId: seat.directorCharacterId ?? null,
          directorName: seat.directorName ?? null,
          votesReceived: seat.votesReceived ?? 0,
          upForElection: seat.upForElection ?? false,
        })),
        mode: boardMode,
        totalShares: corporation.totalShares,
        currentTurn,
      })
    : null;

  if (!corporation.isPrivate) {
    return { ok: false, error: "Corporation is already public", status: 400 };
  }

  if (superShareMultiplier !== undefined) {
    if (!isValidSuperShareMultiplier(superShareMultiplier)) {
      return { ok: false, error: "Invalid supershare vote multiplier", status: 400 };
    }
    if (hasSuperShares(corporation)) {
      return {
        ok: false,
        error: "Corporation already has a dual-class supershare structure",
        status: 400,
      };
    }
    if ((corporation.ceoType ?? "character") !== "character") {
      return {
        ok: false,
        error: "Only corporations with a player character CEO can adopt supershares",
        status: 400,
      };
    }
    // The founder's pre-IPO holding becomes the supershare class. Any holder
    // outside the CEO would keep common stock, so the dual-class terms would
    // not apply to the whole company.
    if (nonCeoShareholders(corporation).length > 0) {
      return {
        ok: false,
        error:
          "Weighted voting rights (dual-class supershares) need the CEO to own every share before the IPO",
        status: 400,
      };
    }
  }

  // Refuse if the private corp has minority holders. The IPO would dilute them
  // without consent: they took their position while the corp was private. The
  // exception is a controlling corporate parent that is the ONLY non-CEO
  // shareholder: it is diluting itself, so its CEO may approve the listing.
  if (nonCeoShareholders(corporation).length > 0) {
    const onlyParent = controllingParentOnlyNonCeoHolder(corporation);
    if (!onlyParent) {
      return {
        ok: false,
        error:
          "This corporation has minority shareholders. Buy them out before going public — IPO without consent would dilute them.",
        status: 400,
      };
    }
    const parentApproval = await resolveValidListingParentApproval(db, corporation);
    if (!parentApproval) {
      return {
        ok: false,
        error:
          "The controlling parent corporation must approve this listing before the corporation can go public. Its CEO can approve it from the corporation's Structure tab.",
        status: 400,
      };
    }
  }

  if (corporation.lastPrivatizationTurn !== undefined) {
    const turnsSincePrivatization = currentTurn - corporation.lastPrivatizationTurn;
    if (turnsSincePrivatization < IPO_COOLDOWN_TURNS) {
      return {
        ok: false,
        error: `IPO cooldown active — wait ${IPO_COOLDOWN_TURNS - turnsSincePrivatization} more turns`,
        status: 400,
      };
    }
  }

  let ipo;
  try {
    ipo = computeIpoIssuance({
      existingShares: corporation.totalShares,
      pricePerShare: corporation.sharePrice,
      floatPct,
      withSuperShares: superShareMultiplier !== undefined,
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Invalid IPO terms", status: 400 };
  }
  const now = new Date();
  const plannedUnderwrittenPlacement = underwriting
    ? await planEquityPrimaryPlacement(db, corporation, ipo.newShares, corporation.sharePrice, {
        turn: currentTurn,
      })
    : null;
  const placement = plannedUnderwrittenPlacement
    ? {
        ...plannedUnderwrittenPlacement,
        paidLocal: plannedUnderwrittenPlacement.plannedGrossLocal,
      }
    : await prepareEquityPrimaryPlacement(
        db,
        corporation,
        ipo.newShares,
        corporation.sharePrice,
        now,
        { turn: currentTurn }
      );
  const underwritten = !!underwriting && placement.poolActive && placement.placedShares > 0;
  if (underwriting && !underwritten) {
    return {
      ok: false,
      error:
        primaryPlacementNotice(placement.cashoutLimits, 0, ipo.newShares) ??
        "The selected underwriter cannot fund an IPO fill from this market pool right now",
      status: 409,
    };
  }
  const issuedShares = underwritten ? placement.placedShares : ipo.newShares;
  const pendingShares = underwritten
    ? ipo.newShares - placement.placedShares
    : placement.unsoldShares;
  const underwritingId = underwritten ? new ObjectId() : undefined;
  const underwritingOffer =
    underwritingId && underwriting
      ? { ...underwriting.offer, instrumentId: underwritingId }
      : undefined;
  const underwritingFeeLocal = underwritten
    ? Math.round(placement.paidLocal * underwriting!.offer.feeRate * 100) / 100
    : 0;
  const issuerNetLocal = placement.paidLocal - underwritingFeeLocal;
  const proceeds = underwritten
    ? issuerNetLocal
    : Math.round(placement.poolActive ? placement.paidLocal : ipo.proceeds);

  let updateRes;
  try {
    if (underwritten && underwriting && underwritingOffer && underwritingId) {
      const pending = pendingShares > 0;
      const shareUpdate = [
        {
          $set: {
            isPrivate: false,
            hiddenFromExchange: false,
            lastIpoTurn: currentTurn,
            totalShares: { $add: [{ $ifNull: ["$totalShares", 0] }, issuedShares] },
            publicFloat: { $add: [{ $ifNull: ["$publicFloat", 0] }, issuedShares] },
            shareIssuanceProceeds: {
              $add: [{ $ifNull: ["$shareIssuanceProceeds", 0] }, placement.paidLocal],
            },
            sharePrice: {
              $round: [
                {
                  $multiply: [
                    { $ifNull: ["$sharePrice", 0] },
                    issuanceDilutionFactorExpr(issuedShares),
                  ],
                },
                4,
              ],
            },
            fundamentalSharePrice: {
              $round: [
                {
                  $multiply: [
                    { $ifNull: ["$fundamentalSharePrice", { $ifNull: ["$sharePrice", 0] }] },
                    issuanceDilutionFactorExpr(issuedShares),
                  ],
                },
                4,
              ],
            },
            ...(boardUpdate ? boardUpdate : {}),
            ...(pending
              ? {
                  pendingShareIssuance: {
                    remainingShares: pendingShares,
                    requestedShares: ipo.newShares,
                    source: "ipo",
                    issuedUpfront: false,
                    createdAtTurn: currentTurn,
                    initialPriceLocal: corporation.sharePrice,
                    underwriting: underwritingOffer,
                  },
                }
              : {}),
            updatedAt: now,
          },
        },
        { $unset: "listingParentApproval" },
      ];
      const settlementInput: PrimaryUnderwritingFillInput = {
        bank: underwriting.bank,
        issuer: corporation,
        issuerCurrencyCode: underwriting.offer.currencyCode,
        offer: underwritingOffer,
        instrumentId: underwritingId,
        grossPlacedLocal: placement.paidLocal,
        turn: currentTurn,
        now,
        poolCollection: "equityMarketPools",
        instrumentProjection: {
          collection: "corporations",
          filter: { _id: corporation._id, isPrivate: true },
          pipelineUpdate: shareUpdate,
          note: "Publish only funded IPO shares and the underwritten pending remainder",
        },
      };
      const settled = await settlePrimaryUnderwritingFill(db, settlementInput);
      if (settled.status !== "applied" && settled.status !== "replayed") {
        return {
          ok: false,
          error: "The funded IPO is settling; retry after its journal completes",
          status: settled.status === "partial" ? 202 : 409,
        };
      }
      void emitTx(db, {
        type: "ipo_proceeds",
        turn: currentTurn,
        createdAt: now,
        subjectType: "corporation",
        subjectId: corporation._id,
        subjectName: corporation.name,
        amount: issuerNetLocal,
        currencyCode: underwriting.offer.currencyCode,
        meta: {
          grossPlacedLocal: placement.paidLocal,
          underwritingFeeLocal,
          sharesPlaced: issuedShares,
          sharesRequested: ipo.newShares,
          sharesPending: pendingShares,
          counterparty: "equity_market_pool",
        },
      });
      updateRes = { matchedCount: 1 };
    } else if (!placement.poolActive) {
      updateRes = await corporationsCollection(db).updateOne(
        { _id: corporation._id, isPrivate: true },
        {
          $set: {
            isPrivate: false,
            hiddenFromExchange: false,
            lastIpoTurn: currentTurn,
            ...(boardUpdate ? boardUpdate : {}),
            updatedAt: now,
          },
          $inc: {
            totalShares: placement.placedShares,
            publicFloat: placement.placedShares,
          },
          $unset: { listingParentApproval: "" },
        }
      );
    } else {
      updateRes = await corporationsCollection(db).updateOne(
        { _id: corporation._id, isPrivate: true },
        [
          {
            $set: {
              isPrivate: false,
              // Auction-created shells are hidden until they have an owner. A later
              // IPO must clear that flag or the now-public corporation stays absent
              // from every exchange snapshot indefinitely.
              hiddenFromExchange: false,
              lastIpoTurn: currentTurn,
              ...(boardUpdate ? boardUpdate : {}),
              totalShares: {
                $add: [{ $ifNull: ["$totalShares", 0] }, ipo.newShares],
              },
              publicFloat: {
                $add: [{ $ifNull: ["$publicFloat", 0] }, ipo.newShares],
              },
              ...(placement.poolActive
                ? {
                    liquidCapital: {
                      $add: [{ $ifNull: ["$liquidCapital", 0] }, placement.paidLocal],
                    },
                    shareIssuanceProceeds: {
                      $add: [{ $ifNull: ["$shareIssuanceProceeds", 0] }, placement.paidLocal],
                    },
                  }
                : {}),
              sharePrice: {
                $round: [
                  {
                    $multiply: [
                      { $ifNull: ["$sharePrice", 0] },
                      issuanceDilutionFactorExpr(ipo.newShares),
                    ],
                  },
                  4,
                ],
              },
              fundamentalSharePrice: {
                $round: [
                  {
                    $multiply: [
                      { $ifNull: ["$fundamentalSharePrice", { $ifNull: ["$sharePrice", 0] }] },
                      issuanceDilutionFactorExpr(ipo.newShares),
                    ],
                  },
                  4,
                ],
              },
              ...(placement.unsoldShares > 0
                ? {
                    pendingShareIssuance: {
                      remainingShares: placement.unsoldShares,
                      requestedShares: ipo.newShares,
                      source: "ipo",
                      issuedUpfront: true,
                      createdAtTurn: currentTurn,
                      initialPriceLocal: corporation.sharePrice,
                    },
                  }
                : {}),
              updatedAt: now,
            },
          },
          { $unset: "listingParentApproval" },
        ]
      );
    }
  } catch (error) {
    if (!underwritten) await refundPreparedEquityPlacement(db, placement, now);
    throw error;
  }

  if (updateRes.matchedCount === 0) {
    if (!underwritten) await refundPreparedEquityPlacement(db, placement, now);
    return { ok: false, error: "Corporation state changed; retry", status: 409 };
  }

  await recordCappedPrimaryPlacement(db, corporation._id, placement);

  if (!underwritten && placement.poolActive && placement.paidLocal > 0) {
    void emitTx(db, {
      type: "ipo_proceeds",
      turn: currentTurn,
      createdAt: now,
      subjectType: "corporation",
      subjectId: corporation._id,
      subjectName: corporation.name,
      amount: placement.paidLocal,
      currencyCode: equityPoolCurrency(corporation),
      meta: {
        sharesPlaced: placement.placedShares,
        sharesRequested: placement.requestedShares,
        sharesPending: placement.unsoldShares,
        counterparty: "equity_market_pool",
      },
    });
  }

  if (superShareMultiplier !== undefined) {
    // Dual-class IPO: stamp the multiplier and designate the founder's pre-IPO
    // shares (their entire entry — the corp was 100% CEO-owned) as supershares.
    // The $exists guard keeps this idempotent against a concurrent adoption.
    await corporationsCollection(db).updateOne(
      { _id: corporation._id, superShareMultiplier: { $exists: false } },
      [
        {
          $set: {
            superShareMultiplier,
            superSharesAdoptedAtTurn: currentTurn,
            updatedAt: new Date(),
            shareholders: {
              $map: {
                input: { $ifNull: ["$shareholders", []] },
                in: {
                  $cond: [
                    { $eq: ["$$this.characterId", corporation.ceoId] },
                    { $mergeObjects: ["$$this", { superShares: "$$this.shares" }] },
                    "$$this",
                  ],
                },
              },
            },
          },
        },
      ]
    );
  }

  recordAudit({
    source: "api",
    action: "corp.goPublic",
    category: "corp",
    turn: currentTurn,
    subject: { type: "corporation", id: corporation._id, name: corporation.name },
    amount: proceeds,
    refs: { corporationId: corporation._id },
    outcome: "ok",
    meta: {
      floatPct,
      requestedShares: ipo.newShares,
      newShares: issuedShares,
      listedShares: issuedShares,
      pendingShares,
      superShareMultiplier,
    },
  });

  const placementNotice = primaryPlacementNotice(
    placement.cashoutLimits,
    placement.placedShares,
    placement.requestedShares
  );
  if (corporation.ceoId) {
    await afterCommit(db, async () => {
      try {
        const { awardAchievement, resolveUserIdFromCharacter } = await import("@/lib/achievements");
        const ceoUserId = await resolveUserIdFromCharacter(corporation.ceoId);
        if (ceoUserId) {
          await awardAchievement(ceoUserId, "ipo_bell", corporation.ceoId);
        }
      } catch {
        // Best-effort achievement hook.
      }
    });
  }
  return {
    ok: true,
    newShares: ipo.newShares,
    listedShares: issuedShares,
    requestedShares: ipo.newShares,
    pendingShares,
    proceeds,
    totalSharesAfter: corporation.totalShares + issuedShares,
    ...(underwritten
      ? {
          grossPlacedLocal: placement.paidLocal,
          underwritingFeeLocal,
          issuerNetLocal,
        }
      : {}),
    ...(placementNotice ? { placementNotice } : {}),
  };
}
