import { auctionEscrowRefundLocal } from "./rules/auctionEscrow";
import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  resolveCorpLiquidCurrencyCode,
  loadFxRatesRecord,
} from "@/lib/currency/corporationCapital";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation, Shareholder } from "@/lib/db/types/corporation";
import type {
  AuctionBid,
  AuctionBidHistoryEntry,
  NationalizationAuction,
} from "@/lib/db/types/nationalizationAuction";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import {
  atomicallyDebitCharacterCash,
  refundCharacterCash,
  atomicallyDebitCorpLiquidCapital,
  refundCorpLiquidCapital,
} from "@/lib/financialTxLog/atomicCashGuard";
import { cleanupShareMarketActivityForCorporations } from "@/lib/corporations/cleanupShareMarketActivity";
import { releaseCorporationHeldBondsToFloat } from "@/lib/corporations/releaseHeldBondsToFloat";
import { stampSubjectDeleted } from "@/lib/financialTxLog/stampDeleted";
import { createNotification } from "@/lib/notifications";
import { logWireEvent, wireHeadlineCorpPrivatized } from "@/lib/wireEvent";
import { resolveNationalCorporationForSector } from "./nationalCorporation";
import { creditTreasuryProceedsPaired } from "./treasury";
import {
  loadTreasuryCashContext,
  witnessTreasuryCash,
  type TreasuryCashFlow,
  type TreasuryCashOptions,
} from "./treasuryLedger";
import { deleteDissolvedCorporation } from "./dissolvedCorporation";
import { snapshotCorporationCurrency } from "@/lib/ledger/balanceSnapshot";
import { applyPrivatizationConsequences } from "./consequences/apply";
import { recordNationalizationLedger } from "./ledger";
import { notifyCountryResidents } from "./privatizationNotifications";
import {
  combineConstructionBorrowerTransferPlans,
  prepareConstructionBorrowerTransfers,
  settleConstructionBorrowerTransfers,
  type ConstructionBorrowerTransferPlan,
} from "@/lib/banking/constructionBorrowerTransfer";
import {
  releaseConstructionPropertyTransition,
  reserveSectorsForTransition,
} from "@/lib/corporations/securedConstructionProperty";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { nationalizationAuctionsCollection } from "@/lib/db/repositories/nationalizationAuctions";

/**
 * Witness escrow cash that landed on a bidder: a bid moves it into escrow, and a
 * refund or the winning amount moves it out, all under one escrow reason.
 */
async function witnessBidEscrow(
  db: Db,
  ledger: TreasuryCashOptions,
  bid: Pick<AuctionBid, "characterId" | "corporationId" | "escrowCurrency">,
  flow: Extract<TreasuryCashFlow, "privatization_bid_escrow" | "privatization_bid_refund">,
  amount: number,
  now: Date,
  site: string
): Promise<void> {
  const account = bid.corporationId
    ? {
        kind: "corporation" as const,
        corpId: bid.corporationId.toString(),
        currency: bid.escrowCurrency,
      }
    : bid.characterId
      ? {
          kind: "character" as const,
          characterId: bid.characterId.toString(),
          currency: bid.escrowCurrency,
        }
      : null;
  if (!account) return;
  await witnessTreasuryCash(db, ledger, {
    flow,
    account,
    amount,
    now,
    site: `privatizationAuction:${site}`,
  });
}

async function refundAuctionEscrow(
  db: Db,
  bid: AuctionBid,
  forexEnabled: boolean,
  ledger: TreasuryCashOptions,
  now: Date,
  site: string
): Promise<void> {
  let amount = bid.amount;
  let currency = bid.escrowCurrency;
  if (bid.corporationId) {
    const corporation = await corporationsCollection(db).findOne({ _id: bid.corporationId });
    if (!corporation) throw new Error("Escrow refund requires its receiving corporation");
    currency = resolveCorpLiquidCurrencyCode(corporation) ?? bid.escrowCurrency;
    if (forexEnabled && currency !== bid.escrowCurrency) {
      const rates = await loadFxRatesRecord(db);
      const sourceRate = rates[bid.escrowCurrency],
        targetRate = rates[currency];
      amount = auctionEscrowRefundLocal(bid.amount, sourceRate ?? NaN, targetRate ?? NaN);
    }
  }
  if (!(amount > 0) || !Number.isFinite(amount)) throw new Error("Invalid auction escrow refund");
  const landed = bid.corporationId
    ? await refundCorpLiquidCapital(db, bid.corporationId, amount)
    : bid.characterId
      ? await refundCharacterCash(db, bid.characterId, currency, amount, forexEnabled)
      : false;
  if (!landed) throw new Error("Auction escrow refund was not delivered");
  await witnessBidEscrow(
    db,
    ledger,
    { ...bid, escrowCurrency: currency },
    "privatization_bid_refund",
    amount,
    now,
    site
  );
}

export interface PlaceBidParams {
  auctionId: ObjectId;
  /** The acting character (bidder, or the CEO placing a corp bid). */
  characterId: ObjectId;
  /** When set, bid on behalf of this corporation (the character must be its CEO). */
  asCorporationId?: ObjectId;
  amount: number;
  turn: number;
}

/**
 * Place or raise an escrowed bid on an open privatization auction (spec §13.3,
 * escrow-at-bid). Validates the ascending-auction rules (≥ reserve, strictly above
 * the current high), debits the new amount from the bidder (personal cash or corp
 * liquidCapital) atomically, then refunds the bidder's prior standing bid. One live
 * escrow per bidder. Throws on any rejection (the route maps it to a 400).
 */
export async function placeAuctionBid(db: Db, params: PlaceBidParams): Promise<void> {
  return withSessionDb(db, async (db) => {
    const refusal = await fenceEconomicTurn(db);
    if (refusal) throw new Error(refusal.error);
    const state = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1 } }
    );
    await placeAuctionBidInSession(db, { ...params, turn: state?.currentTurn ?? params.turn });
  });
}

async function placeAuctionBidInSession(db: Db, params: PlaceBidParams): Promise<void> {
  const auctions = nationalizationAuctionsCollection(db);
  const auction = await auctions.findOne({ _id: params.auctionId });
  if (!auction || auction.status !== "open") throw new Error("Auction is not open");
  if (params.turn > auction.closesAtTurn) throw new Error("Auction has closed");

  // Residency gate (spec §13.3): only residents of the auction's country may bid.
  // The acting character must be a resident — this covers personal bids and
  // CEO-on-behalf corp bids alike (the corp currency match is checked below).
  const actor = await charactersCollection(db).findOne({ _id: params.characterId });
  if (!actor || actor.countryId !== auction.countryId) {
    throw new Error(`Only residents of ${auction.countryId} may bid on this auction.`);
  }

  const amount = Math.round(params.amount);
  if (amount < auction.reservePrice) throw new Error("Bid is below the reserve price");
  const highest = auction.bids.reduce((m, b) => Math.max(m, b.amount), 0);
  if (amount <= highest) throw new Error("Bid must exceed the current highest bid");

  const currency = auction.reserveCurrency;
  const forexEnabled = await isForexEnabled();
  const isCorp = params.asCorporationId != null;

  if (isCorp) {
    const corp = await corporationsCollection(db).findOne({ _id: params.asCorporationId });
    if (!corp) throw new Error("Bidding corporation not found");
    if (corp.ceoVacant || corp.ceoId?.toString() !== params.characterId.toString()) {
      throw new Error("Only the CEO may bid on behalf of a corporation");
    }
    if ((corp.liquidCurrencyCode ?? "USD") !== currency) {
      throw new Error("Corporation currency does not match the auction currency");
    }
  }

  const isMine = (b: AuctionBid): boolean =>
    isCorp
      ? b.corporationId?.toString() === params.asCorporationId!.toString()
      : b.characterId?.toString() === params.characterId.toString();

  // Only the LEADING bid stays escrowed (spec §13.3): being outbid returns your
  // escrow immediately, so at most one bidder has money on the table. The bidder
  // posts only the *added* commitment — the full amount for a new bidder, or just
  // the delta over their own standing escrow when the current leader raises — so a
  // raise never requires re-funding money the bidder already has in escrow.
  const myPrior = auction.bids.filter(isMine).reduce((sum, b) => sum + b.amount, 0);
  const outbid = auction.bids.filter((b) => !isMine(b));
  const additional = amount - myPrior;
  const now = new Date();
  // A bid is a request: its cash lands in the turn the clock is accumulating.
  const ledger: TreasuryCashOptions = { context: await loadTreasuryCashContext(db) };
  const bidder = isCorp
    ? { corporationId: params.asCorporationId, escrowCurrency: currency }
    : { characterId: params.characterId, escrowCurrency: currency };

  // Debit the added commitment FIRST (atomic, gated). If it fails the bid is
  // rejected and every standing escrow is left untouched.
  const refundSelf = async (): Promise<void> => {
    const landed = isCorp
      ? await refundCorpLiquidCapital(db, params.asCorporationId!, additional)
      : await refundCharacterCash(db, params.characterId, currency, additional, forexEnabled);
    if (landed) {
      await witnessBidEscrow(
        db,
        ledger,
        bidder,
        "privatization_bid_refund",
        additional,
        now,
        "lostRace"
      );
    }
  };
  if (isCorp) {
    const r = await atomicallyDebitCorpLiquidCapital(db, params.asCorporationId!, additional);
    if (!r.ok) throw new Error(r.error);
  } else {
    const r = await atomicallyDebitCharacterCash(
      db,
      params.characterId,
      currency,
      additional,
      forexEnabled
    );
    if (!r.ok) throw new Error(r.error);
  }
  await witnessBidEscrow(db, ledger, bidder, "privatization_bid_escrow", -additional, now, "bid");

  const newBid: AuctionBid = {
    ...(isCorp ? { corporationId: params.asCorporationId } : { characterId: params.characterId }),
    amount,
    escrowCurrency: currency,
    placedAtTurn: params.turn,
  };
  // Append-only history records every bid/raise (the `bids` array only keeps the
  // current leading escrow); display-only, escrow logic uses `bids`.
  const historyEntry: AuctionBidHistoryEntry = {
    ...(isCorp ? { corporationId: params.asCorporationId } : { characterId: params.characterId }),
    amount,
    placedAtTurn: params.turn,
    placedAt: now,
  };
  // Only the new leader holds escrow now.
  const baseSet = { bids: [newBid], updatedAt: now };

  // Claim leadership ATOMICALLY, gated on the exact `bids` array our refund and
  // leadership decision was computed against. Two concurrent bids both read the
  // same snapshot; without this guard both would $set `bids:[newBid]` (the later
  // write clobbering the earlier bidder's escrow record — that debited cash is
  // then never returned at resolution = burn) and both would refund the displaced
  // leader below (= mint). The array-equality filter lets exactly one writer flip
  // the standing bids; a racer that read a now-stale snapshot misses, so we roll
  // back our own debit and reject. Only the winner reaches the outbid refunds.
  const claimFilter = { _id: auction._id, status: "open" as const, bids: auction.bids };
  let claim;
  if (auction.bidHistory) {
    claim = await auctions.updateOne(claimFilter, {
      $set: baseSet,
      $push: { bidHistory: historyEntry },
    });
  } else {
    // First append on an auction opened before the history log existed: seed it
    // from the current standing bids so no prior bid is lost, then add this one.
    const seeded: AuctionBidHistoryEntry[] = auction.bids.map((b) => ({
      ...(b.corporationId ? { corporationId: b.corporationId } : { characterId: b.characterId }),
      amount: b.amount,
      placedAtTurn: b.placedAtTurn,
      placedAt: now,
    }));
    claim = await auctions.updateOne(claimFilter, {
      $set: { ...baseSet, bidHistory: [...seeded, historyEntry] },
    });
  }
  if (claim.modifiedCount === 0) {
    // Lost the race (or the auction just closed): undo our debit, return nobody
    // else's escrow, and let the caller retry against the new standing bid.
    await refundSelf();
    throw new Error("Another bid landed first. Please try again.");
  }

  // We won the leadership transition → release every displaced escrow, exactly
  // once (only the writer that flipped `bids` reaches here). Uses each bid's
  // stored escrowCurrency so a refund can't drift from how it was taken.
  for (const o of outbid) await refundAuctionEscrow(db, o, forexEnabled, ledger, now, "outbid");
}

/**
 * Reverse an unsold carve-out (spec §13.3 pass-in): move the shell's sectors back
 * into the country's National Corporation(s) (routed per type, re-stamping
 * `absorbedAtTurn` so the re-privatization cooldown reattaches), move any residual
 * `liquidCapital` to the primary NatCorp, then dissolve the empty shell. No
 * shareholder payout — the shell is wholly state-held and bidders are escrow-only
 * (refunded separately by the resolver).
 */
export async function reabsorbSpunOutCorp(
  db: Db,
  shell: Corporation,
  primaryNationalCorporationId: ObjectId,
  turn: number,
  ledger?: TreasuryCashOptions
): Promise<void> {
  const now = new Date();
  const sectors = corporateSectorsCollection(db);
  const shellSectors = await sectors.find({ corporationId: shell._id }).toArray();

  // Route each sector back to the NatCorp that owns its type.
  const destByType = new Map<string, ObjectId>();
  const destDocs = new Map<string, Corporation>();
  for (const s of shellSectors) {
    if (!destByType.has(s.sectorType)) {
      const dest = await resolveNationalCorporationForSector(db, shell.countryId, s.sectorType);
      destByType.set(s.sectorType, dest._id);
      destDocs.set(dest._id.toHexString(), dest);
    }
  }

  // A financed site goes back with its construction loan; its National
  // Corporation becomes the borrower.
  const transferPlans: ConstructionBorrowerTransferPlan[] = [];
  const operationKey = `reabsorb:${shell._id.toHexString()}:${turn}`;
  for (const [destHex, dest] of destDocs) {
    const prepared = await prepareConstructionBorrowerTransfers(db, {
      sectors: shellSectors.filter((s) => destByType.get(s.sectorType)!.toHexString() === destHex),
      toId: dest._id,
      toCurrency: dest.liquidCurrencyCode,
      operationKey,
      turn,
    });
    if (!prepared.ok) {
      await settleConstructionBorrowerTransfers(
        db,
        combineConstructionBorrowerTransferPlans(transferPlans)
      );
      throw new Error(prepared.error);
    }
    transferPlans.push(prepared.plan);
  }
  const constructionTransfers = combineConstructionBorrowerTransferPlans(transferPlans);
  const transitionKeys = await reserveSectorsForTransition(
    db,
    shellSectors,
    "privatization_reabsorption",
    operationKey,
    false,
    constructionTransfers
  );
  if (!transitionKeys) {
    await settleConstructionBorrowerTransfers(db, constructionTransfers);
    throw new Error("A sector of this corporation is in another ownership change");
  }
  const transitionKeyBySectorId = new Map(
    shellSectors.map((sector, index) => [sector._id.toHexString(), transitionKeys[index]])
  );
  const moves = shellSectors.map((sector) => {
    const transitionKey = transitionKeyBySectorId.get(sector._id.toHexString());
    if (!transitionKey) throw new Error("A secured sector reservation was lost");
    return {
      updateOne: {
        filter: {
          _id: sector._id,
          corporationId: shell._id,
          "constructionPropertyTransition.key": transitionKey,
          ...constructionTransfers.claimFilterFor(sector),
        },
        update: {
          $set: {
            corporationId: destByType.get(sector.sectorType)!,
            ...constructionTransfers.setFor(sector._id),
            absorbedAtTurn: turn,
            updatedAt: now,
          },
        },
      },
    };
  });
  const moved = moves.length > 0 ? await sectors.bulkWrite(moves) : { matchedCount: 0 };
  if (moved.matchedCount !== moves.length) {
    await settleConstructionBorrowerTransfers(db, constructionTransfers);
    throw new Error("A sector changed during the National Corporation reabsorption");
  }
  await settleConstructionBorrowerTransfers(db, constructionTransfers);

  // Residual cash → the primary NatCorp (money conservation).
  const shellCash = shell.liquidCapital ?? 0;
  const shellReserve = shell.operatingReserveBalance ?? 0;
  if (shellCash > 0 || shellReserve > 0) {
    const primary = await corporationsCollection(db).findOneAndUpdate(
      { _id: primaryNationalCorporationId },
      {
        $inc: {
          liquidCapital: shellCash,
          ...(shellReserve > 0 && { operatingReserveBalance: shellReserve }),
        },
        $set: { updatedAt: now },
      },
      { projection: { liquidCurrencyCode: 1 } }
    );
    if (primary) {
      await witnessTreasuryCash(db, ledger, {
        flow: "corporation_liquidation",
        account: {
          kind: "corporation",
          corpId: primaryNationalCorporationId.toString(),
          currency: snapshotCorporationCurrency(primary),
        },
        amount: shellCash + shellReserve,
        now,
        site: "privatizationAuction:reabsorb",
      });
    }
  }

  // Dissolve the empty shell (no payout).
  const forexEnabled = await isForexEnabled();
  await cleanupShareMarketActivityForCorporations(db, [shell._id], now, forexEnabled);
  // Return any corporate bonds the shell held as a creditor to issuer float so
  // no surviving issuer is left with a holder entry pointing at the deleted shell.
  await releaseCorporationHeldBondsToFloat(db, shell._id, now);
  await stampSubjectDeleted(db, shell._id, { sequentialId: shell.sequentialId, deletedAt: now });
  await deleteDissolvedCorporation(
    db,
    shell._id,
    ledger,
    now,
    "privatizationAuction:dissolveShell",
    { reason: "privatization_reabsorbed", successorId: primaryNationalCorporationId }
  );
  await Promise.all(
    shellSectors.map((sector) =>
      releaseConstructionPropertyTransition(
        db,
        sector._id,
        transitionKeyBySectorId.get(sector._id.toHexString())!
      )
    )
  );
}

/**
 * Resolve one due auction (spec §13.3). An atomic status claim (`open` → terminal)
 * prevents double settlement. **Sold** (highest bid ≥ reserve): refund losers,
 * credit the treasury the winning amount (the winner's escrow already left the
 * bidder), transfer the non-golden share block to the winner (character → CEO;
 * corporation → controlling shareholder), un-suspend, stamp `privatizedAtTurn`.
 * **Passed-in** (no qualifying bid): refund all bids and re-absorb the carve-out.
 */
export async function resolveNationalizationAuction(
  db: Db,
  auction: NationalizationAuction,
  turn: number
): Promise<"sold" | "passedIn"> {
  return withSessionDb(db, async (db) => {
    const current = await nationalizationAuctionsCollection(db).findOne({ _id: auction._id });
    if (!current) throw new Error("Auction no longer exists");
    if (current.status === "sold" || current.status === "passedIn") return current.status;
    return resolveAuctionInSession(db, current, turn);
  });
}

async function resolveAuctionInSession(
  db: Db,
  auction: NationalizationAuction,
  turn: number
): Promise<"sold" | "passedIn"> {
  const auctions = nationalizationAuctionsCollection(db);
  const corps = corporationsCollection(db);
  const now = new Date();
  const forexEnabled = await isForexEnabled();

  const shell = await corps.findOne({ _id: auction.corporationId });
  const winner = shell
    ? ([...auction.bids]
        .sort((a, b) => b.amount - a.amount)
        .find((b) => b.amount >= auction.reservePrice) ?? null)
    : null;
  const finalStatus: "sold" | "passedIn" = winner ? "sold" : "passedIn";

  // Atomic claim — only the resolver that flips open→terminal runs the effects.
  const claim = await auctions.updateOne(
    { _id: auction._id, status: "open" },
    {
      $set: {
        status: finalStatus,
        resolvedAtTurn: turn,
        updatedAt: now,
        ...(winner
          ? {
              winningAmount: winner.amount,
              ...(winner.characterId ? { winningBidderCharacterId: winner.characterId } : {}),
              ...(winner.corporationId ? { winningBidderCorporationId: winner.corporationId } : {}),
            }
          : {}),
      },
    }
  );
  if (claim.matchedCount === 0) return finalStatus; // a concurrent sweep already settled it

  const ledger: TreasuryCashOptions = { context: await loadTreasuryCashContext(db, turn) };
  const refund = (b: AuctionBid) =>
    refundAuctionEscrow(db, b, forexEnabled, ledger, now, "resolve");

  if (!winner || !shell) {
    // Pass-in (or the shell vanished): refund everyone; re-absorb if it still exists.
    for (const b of auction.bids) await refund(b);
    if (shell) {
      await reabsorbSpunOutCorp(db, shell, auction.primaryNationalCorporationId, turn, ledger);
      await afterCommit(db, () =>
        notifyCountryResidents(unboundDb(db), auction.countryId, {
          type: "corp_privatization_resolved",
          title: "Auction passed in",
          message: `${shell.name} did not sell at auction — it returned to state ownership.`,
          metadata: { href: `/country/${auction.countryId.toLowerCase()}/nationalization` },
        })
      );
    }
    return "passedIn";
  }

  // ── Sold: refund losers, credit the treasury, transfer ownership. ──
  const isWinningBid = (b: AuctionBid): boolean =>
    (winner.characterId != null && b.characterId?.toString() === winner.characterId.toString()) ||
    (winner.corporationId != null &&
      b.corporationId?.toString() === winner.corporationId.toString());
  for (const b of auction.bids) {
    if (!isWinningBid(b)) await refund(b);
  }

  // The winner's escrow already left the bidder → credit the treasury that amount.
  await creditTreasuryProceedsPaired(db, {
    countryId: auction.countryId,
    now,
    flow: "privatization_auction_proceeds",
    key: `privatization-auction:${auction._id.toHexString()}`,
    site: "privatizationAuction:resolve",
    amountLocal: winner.amount,
    ledger,
  });

  // Transfer the non-golden block from the state to the winner.
  const goldenShares = Math.round(shell.totalShares * auction.goldenSharePercent);
  const saleBlock = shell.totalShares - goldenShares;
  const winnerEntry: Shareholder = winner.corporationId
    ? { corporationId: winner.corporationId, shares: saleBlock }
    : { characterId: winner.characterId!, shares: saleBlock };
  const shareholders: Shareholder[] = [
    ...(goldenShares > 0
      ? [{ corporationId: auction.primaryNationalCorporationId, shares: goldenShares }]
      : []),
    winnerEntry,
  ];

  let ceoFields: Partial<Corporation> = { ceoVacant: true };
  let winnerUserId: ObjectId | undefined;
  // HQ relocates to the buyer's home region on sale (spec §13.3): a character
  // winner → their homeState; a corporation winner → the buying corp's HQ. Both
  // are guaranteed in-country by the residency gate. Falls back to the shell's
  // existing HQ when the buyer's region is somehow absent (data-safe).
  let hqState: string | undefined;
  if (winner.characterId) {
    const winnerChar = await charactersCollection(db).findOne({ _id: winner.characterId });
    winnerUserId = winnerChar?.userId;
    hqState = winnerChar?.homeState;
    // `ceoType` is stamped, not inherited: a state shell may carry ceoType:"npp"
    // (privatizeAsset sets it for NPP-run assets), and corporationDetail resolves
    // the CEO from the collection that field names — a stale "npp" would render
    // the newly-sold corp as "CEO Vacant" despite a live character in `ceoId`.
    ceoFields = {
      ceoId: winner.characterId,
      ceoType: "character",
      ceoVacant: false,
      ...(winnerChar?.userId ? { userId: winnerChar.userId } : {}),
    };
  } else if (winner.corporationId) {
    const buyer = await corps.findOne({ _id: winner.corporationId });
    hqState = buyer?.headquartersState;
  }

  await corps.updateOne(
    { _id: shell._id },
    {
      $set: {
        shareholders,
        suspended: false,
        hiddenFromExchange: false,
        isPrivate: true,
        privatizedAtTurn: turn,
        ...ceoFields,
        ...(hqState ? { headquartersState: hqState } : {}),
        updatedAt: now,
      },
    }
  );

  // Privatization politics (spec §12.1) — the auction completes (privatizes) at sale.
  const consequence = await applyPrivatizationConsequences(db, {
    countryId: auction.countryId,
    turn,
  });

  // The public register commits with the ownership transfer.
  {
    const soldSectors = await corporateSectorsCollection(db)
      .find({ corporationId: shell._id }, { projection: { sectorType: 1 } })
      .toArray();
    await recordNationalizationLedger(db, {
      countryId: auction.countryId,
      nationalCorporationId: auction.primaryNationalCorporationId,
      kind: "privatize_auction",
      triggers: [],
      valuationAnchor: 0, // proceeds settle in local currency; no ₳ value recorded
      compensationAnchor: 0,
      sectorTypes: [...new Set(soldSectors.map((s) => s.sectorType))],
      newCorpName: shell.name,
      foreignOwnerCountryId: null,
      confidenceBefore: consequence?.confidenceBefore,
      confidenceAfter: consequence?.confidenceAfter,
      legitimacyDelta: consequence?.legitimacyDelta,
      turn,
    });
  }

  await afterCommit(db, () =>
    logWireEvent("corporation_privatized", wireHeadlineCorpPrivatized(shell.name), {
      href: `/corporation/${shell.sequentialId ?? shell._id}`,
    })
  );
  // Tell the country's residents the auction settled.
  await afterCommit(db, () =>
    notifyCountryResidents(unboundDb(db), auction.countryId, {
      type: "corp_privatization_resolved",
      title: "Auction sold",
      message: `${shell.name} was sold at auction and is now privately held.`,
      metadata: { href: `/corporation/${shell.sequentialId ?? shell._id}` },
    })
  );
  if (winnerUserId) {
    await afterCommit(db, () =>
      createNotification({
        userId: winnerUserId,
        type: "ceo_vote_offer",
        title: "Auction won",
        message: `You won the privatization auction for ${shell.name}.`,
        metadata: { corporationId: shell._id.toString(), corporationName: shell.name },
      })
    );
  }
  return "sold";
}

/** Corp-turn sweep: resolve every due auction with per-item error isolation. */
export async function processNationalizationAuctions(
  db: Db,
  currentTurn: number
): Promise<{ sold: number; passedIn: number }> {
  const due = await nationalizationAuctionsCollection(db)
    .find({ status: "open", closesAtTurn: { $lte: currentTurn } })
    .toArray();
  let sold = 0;
  let passedIn = 0;
  for (const auction of due) {
    try {
      const r = await resolveNationalizationAuction(db, auction, currentTurn);
      if (r === "sold") sold++;
      else passedIn++;
    } catch (err) {
      console.error(
        `[nationalizationAuction] failed to resolve ${auction._id.toString()}:`,
        err instanceof Error ? err.message : err
      );
    }
  }
  return { sold, passedIn };
}
