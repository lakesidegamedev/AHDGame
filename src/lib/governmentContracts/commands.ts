/**
 * Governments publish tenders and choose corporate bids after bidding closes.
 * Publishing holds budget or capacity; award and cancellation preserve the existing contracts' accounting.
 */
import { withSessionDb } from "@/lib/db/sessionDb";
import { isGovernmentContractsEnabled } from "./featureFlag";
import { GOVERNMENT_CONTRACTS_DISABLED_MESSAGE } from "./rules/featureGate";
import { automatedDefenceBids } from "./automatedBids";
import { notifyTenderBidders } from "./opportunityNotifications";
import { requireCeo } from "@/lib/api/corporations/resolveQuery";
import { ObjectId, type Db } from "mongodb";
import type { AuthUserWithCharacter } from "@/lib/auth";
import type { z } from "zod";
import type { ExtractionContract } from "@/lib/db/types/extractionContract";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import type { CountryId } from "@/lib/constants/countries";
import { DEFENSE_POSITION_BY_COUNTRY } from "@/lib/constants/military";
import { ensureFederalBudget } from "@/lib/turn/ensureFederalBudget";
import { getGameStateCore } from "@/lib/gameState";
import { maxTechTierForPreset } from "@/lib/admin/seed/seedMilitaryUnits";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { resolveDefenseLineFrom } from "@/lib/turn/defenseEnvelope";
import { tenderAwardInterest, discloseExtractionAward } from "./selfDealing";
import { defenceContractLotCaps } from "@/lib/military/defenceContractLimits";
import { defenceContractWindow } from "@/lib/military/defenceContractLimits";
import { isProcurementBlocked } from "@/lib/military/procurementGate";
import { militaryPriceAnchor } from "@/lib/military/procurement";
import { lotPrice } from "@/lib/military/arsenal";
import { loadDefencePriceRatios } from "@/lib/military/defencePriceRatios";
import { defenceLiveLotFloor } from "./defenceLiveFloor";
import { loadContractIssuanceSettings } from "@/lib/extraction/featureFlag";
import { computeContractedShare } from "@/lib/extraction/computeContractedShare";
import { GOVT_CONTRACT_MAX_TOTAL_SHARE } from "@/lib/constants/prospecting";
import { settleTenderSigningFee } from "./signingFee";
import { createNotifications } from "@/lib/notifications";
import { managementAuthority } from "./authority";
import { tenders } from "./persistence";
import {
  reserveDefenceTender,
  expireGovernmentTenders,
  topUpDefenceTenderReservation,
} from "./reservations";
import {
  canBid,
  tenderTab,
  canAward,
  validDeadlines,
  tenderDeadlines,
  tenderReservationValue,
  validContractCopy,
  defenceTenderDeliverabilityError,
} from "./rules";
import { validateBid, ContractError } from "./eligibility";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { activateDefenceBid } from "./defence";
import type { publishTenderSchema, bidSchema } from "./schemas";
import type { GovernmentTender, ContractBid } from "./types";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import type { Document } from "mongodb";
import { extractionContractsCollection } from "@/lib/db/repositories/extractionContracts";
import { logger } from "@/lib/observability/logger";

/**
 * When live plant floors rise past a frozen open-tender maximum (yen-scale GDP drift or
 * cost-index pressure), raise the maximum to the live floor and top up the reservation.
 */
export async function raiseOpenDefenceTenderToLiveFloor(
  db: Db,
  t: GovernmentTender,
  now: Date = new Date()
): Promise<GovernmentTender> {
  return withSessionDb(db, async (db) => {
    const current = await tenders(db).findOne({ _id: t._id });
    if (!current) return t;
    t = current;
    if (t.status !== "open" || t.terms.type !== "defence") return t;
    const state = await getGameStateCore(db);
    const budget = await ensureFederalBudget(db, t.countryId, state?.preset ?? DEFAULT_SEED_PRESET);
    if (!budget) return t;
    const anchor = lotPrice(
      t.countryId,
      militaryPriceAnchor(budget.gdp, budget.militaryPriceBaselineGdp)
    );
    if (anchor == null || !Number.isFinite(anchor) || !(anchor > 0)) return t;
    const liveFloor = defenceLiveLotFloor({
      component: t.terms.component,
      grade: t.terms.grade,
      anchor,
      ratios: await loadDefencePriceRatios(db),
    });
    if (liveFloor == null || t.terms.maximumPricePerLot >= liveFloor) return t;
    const newMax = liveFloor;
    const newReserved = tenderReservationValue({
      ...t.terms,
      maximumPricePerLot: newMax,
    });
    if (newReserved == null || newReserved < t.reservedAmount) return t;
    const defenseLine = resolveDefenseLineFrom(budget);
    if (newReserved > t.reservedAmount) {
      if (!(await topUpDefenceTenderReservation(db, t, newReserved, defenseLine))) return t;
    }
    const updated = await tenders(db).findOneAndUpdate(
      {
        _id: t._id,
        status: "open",
        "terms.type": "defence",
        "terms.maximumPricePerLot": t.terms.maximumPricePerLot,
        reservedAmount: t.reservedAmount,
      },
      {
        $set: {
          "terms.maximumPricePerLot": newMax,
          reservedAmount: newReserved,
          updatedAt: now,
        },
        $inc: { revision: 1 },
      },
      { returnDocument: "after" }
    );
    if (!updated) throw new Error("Tender changed before its reservation was published");
    return updated;
  });
}

/** Refresh every open defence tender whose frozen maximum sits below the live floor. */
export async function refreshOpenDefenceTenderMaxima(
  db: Db,
  now: Date = new Date()
): Promise<number> {
  const open = await tenders(db).find({ status: "open", "terms.type": "defence" }).toArray();
  let raised = 0;
  for (const t of open) {
    const next = await raiseOpenDefenceTenderToLiveFloor(db, t, now);
    if (
      next.terms.type === "defence" &&
      t.terms.type === "defence" &&
      next.terms.maximumPricePerLot > t.terms.maximumPricePerLot
    )
      raised += 1;
  }
  return raised;
}

export async function publishTender(
  db: Db,
  countryId: CountryId,
  input: z.infer<typeof publishTenderSchema>,
  user: AuthUserWithCharacter,
  turn: number,
  now: Date
): Promise<string> {
  if (!(await isGovernmentContractsEnabled(db)))
    throw new ContractError(GOVERNMENT_CONTRACTS_DISABLED_MESSAGE, 503);
  const level = await managementAuthority(db, countryId, input.terms, user);
  if (!level)
    throw new ContractError("You do not hold the authority to publish this contract.", 403);
  if (!validContractCopy(input.title + input.description))
    throw new ContractError("Use plain hyphens in contract text.", 400);
  let defenseLine = 0;
  const window =
    input.terms.type === "defence" ? defenceContractWindow(countryId, turn) : undefined;
  const { biddingTurns, ...tenderInput } = input;
  const deadlines =
    input.closesTurn == null
      ? tenderDeadlines(turn, biddingTurns)
      : { closesTurn: input.closesTurn, awardDeadlineTurn: input.awardDeadlineTurn! };
  if (!validDeadlines(turn, deadlines.closesTurn, deadlines.awardDeadlineTurn))
    throw new ContractError(
      "Bidding must last 6 to 48 turns, followed by a 24-turn award window.",
      400
    );
  if (input.terms.type === "defence") {
    const gate = await isProcurementBlocked(db, countryId, turn);
    if (gate.blocked) throw new ContractError(gate.reason ?? "Procurement is paused.");
    const state = await getGameStateCore(db);
    if (input.terms.grade > maxTechTierForPreset(state?.preset ?? DEFAULT_SEED_PRESET))
      throw new ContractError("This equipment grade is not available in the current world.", 400);
    const budget = await ensureFederalBudget(db, countryId, state?.preset ?? DEFAULT_SEED_PRESET);
    if (!budget) throw new ContractError("No national budget is available.");
    const anchor = lotPrice(
      countryId,
      militaryPriceAnchor(budget.gdp, budget.militaryPriceBaselineGdp)
    );
    if (anchor == null || !Number.isFinite(anchor) || !(anchor > 0))
      throw new ContractError("Defence lot prices are unavailable for this national budget.");
    const ratios = await loadDefencePriceRatios(db);
    const minimumPrice = defenceLiveLotFloor({
      component: input.terms.component,
      grade: input.terms.grade,
      anchor,
      ratios,
    });
    if (minimumPrice == null)
      throw new ContractError(
        "No usable defence lot prices are available for this component and grade."
      );
    if (input.terms.maximumPricePerLot < minimumPrice)
      throw new ContractError(
        `The maximum price per lot must be at least ${minimumPrice} in national budget units for this component and grade.`,
        400
      );
    defenseLine = resolveDefenseLineFrom(budget);
    const procurementNotional = defenceContractLotCaps(
      defenseLine,
      minimumPrice
    ).procurementNotional;
    const domesticSuppliers = await corporationsCollection(db)
      .find({ countryId }, { projection: { countryOwnerId: 1, ownershipState: 1 } })
      .toArray();
    const undeliverable = defenceTenderDeliverabilityError({
      lots: input.terms.lots,
      floorPricePerLot: minimumPrice,
      procurementNotional,
      stateOwnedEligible: domesticSuppliers.some((c) => isStateOwned(c)),
    });
    if (undeliverable) throw new ContractError(undeliverable, 400);
  } else {
    const config = await loadContractIssuanceSettings(db);
    if (!config.contractIssuanceEnabled)
      throw new ContractError("Extraction contract issuance is disabled.");
    const capacity = await stateResourceCapacityCollection<Document>(db).findOne({
      stateId: input.terms.stateId,
      countryId,
    });
    if (!(capacity?.resources?.[input.terms.resource] > 0))
      throw new ContractError("This resource is not available in this country's selected state.");
  }
  const amount = tenderReservationValue(input.terms);
  if (amount == null) throw new ContractError("The contract value is too large.", 400);
  const t: GovernmentTender = {
    _id: new ObjectId().toHexString(),
    countryId,
    ...tenderInput,
    ...deadlines,
    issuerLevel: level,
    ...(input.terms.type === "defence"
      ? { issuerPositionId: DEFENSE_POSITION_BY_COUNTRY[countryId] ?? undefined }
      : {}),
    publishedBy: user.character?._id.toHexString() ?? "admin",
    publishedTurn: turn,
    status: "publishing",
    bids: {},
    revision: 0,
    contractId: new ObjectId().toHexString(),
    allocationWindowId: window?.id,
    reservedAmount: amount,
    updatedAt: now,
  };
  await tenders(db).insertOne(t);
  try {
    if (t.terms.type === "defence") {
      if (!(await reserveDefenceTender(db, t, defenseLine)))
        throw new ContractError(
          "The uncommitted defence appropriation or quarterly allocation cannot cover this tender."
        );
    } else {
      const total = await computeContractedShare(db, t.terms.stateId, t.terms.resource, countryId);
      if (total > GOVT_CONTRACT_MAX_TOTAL_SHARE + 1e-9)
        throw new ContractError("This tender exceeds the 75% contracted capacity cap.");
    }
    const automated = await automatedDefenceBids(db, t);
    const opened = await tenders(db).updateOne(
      { _id: t._id, status: "publishing" },
      { $set: { status: "open", bids: automated, bidHistory: Object.values(automated) } }
    );
    if (!opened.modifiedCount)
      throw new ContractError("The tender was canceled or expired before publishing finished.");
    try {
      await notifyTenderBidders(db, { ...t, status: "open" }, turn, now);
    } catch (notificationError) {
      // Discovery is a non-fatal side effect after the tender is durably open.
      logger.warn("government-contract-opportunities", "Notification delivery failed", {
        error: notificationError,
      });
    }
    return t._id;
  } catch (error) {
    await tenders(db).updateOne(
      { _id: t._id, status: "publishing" },
      {
        $set: {
          status: "canceled",
          cancellationReason: "The tender could not reserve its requirements.",
        },
      }
    );
    await tenders(db).updateOne(
      { _id: t._id, status: "canceled" },
      { $unset: { reservationReleased: "" } }
    );
    await expireGovernmentTenders(db, turn);
    throw error;
  }
}
export async function submitBid(
  db: Db,
  t: GovernmentTender,
  input: z.infer<typeof bidSchema>,
  user: AuthUserWithCharacter,
  turn: number,
  now: Date
): Promise<void> {
  if (!input.withdraw && !(await isGovernmentContractsEnabled(db)))
    throw new ContractError(GOVERNMENT_CONTRACTS_DISABLED_MESSAGE, 503);
  if (!canBid(t, turn)) throw new ContractError("Bidding is closed.");
  if (
    !input.withdraw &&
    t.terms.type === "extraction" &&
    !(await loadContractIssuanceSettings(db)).contractIssuanceEnabled
  )
    throw new ContractError("Extraction contract issuance is disabled.");
  const previous = t.bids[input.corporationId];
  const ownRevision = previous?.revision ?? 0;
  if (input.expectedRevision !== ownRevision)
    throw new ContractError("Your bid changed. Refresh before submitting again.");
  if (!input.withdraw && t.terms.type === "defence") {
    t = await raiseOpenDefenceTenderToLiveFloor(db, t, now);
  }
  const proposed = {
    corporationId: input.corporationId,
    sectorId: input.withdraw ? previous?.sectorId : input.sectorId,
    amount: input.withdraw ? (previous?.amount ?? 0) : Math.round(input.amount),
    userId: user.userId,
  };
  const withdrawingCorp = input.withdraw
    ? await corporationsCollection(db).findOne({ _id: new ObjectId(input.corporationId) })
    : null;
  if (input.withdraw && (!withdrawingCorp || requireCeo(withdrawingCorp, user)))
    throw new ContractError("Only the CEO may withdraw this bid.", 403);
  const validated =
    input.withdraw && withdrawingCorp
      ? { corp: withdrawingCorp }
      : await validateBid(db, t, proposed, turn, user);
  if (input.withdraw && !previous) throw new ContractError("There is no bid to withdraw.");
  const bid: ContractBid = {
    ...proposed,
    corporationName: validated.corp.name,
    submittedTurn: turn,
    revision: ownRevision + 1,
    withdrawn: input.withdraw === true,
  };
  const path = `bids.${input.corporationId}`;
  const result = await tenders(db).updateOne(
    {
      _id: t._id,
      status: "open",
      closesTurn: { $gt: turn },
      ...(previous ? { [`${path}.revision`]: ownRevision } : { [path]: { $exists: false } }),
    },
    { $set: { [path]: bid, updatedAt: now }, $inc: { revision: 1 }, $push: { bidHistory: bid } }
  );
  if (!result.modifiedCount)
    throw new ContractError("Bidding closed or your bid changed. Refresh and try again.");
}
export async function cancelTender(
  db: Db,
  t: GovernmentTender,
  reason: string,
  user: AuthUserWithCharacter,
  turn: number
) {
  if (!(await managementAuthority(db, t.countryId, t.terms, user, t.issuerLevel)))
    throw new ContractError("You cannot cancel this tender.", 403);
  if (!validContractCopy(reason))
    throw new ContractError("Use plain hyphens in contract text.", 400);
  if (tenderTab(t, turn) === "canceled") {
    await expireGovernmentTenders(db, turn);
    return;
  }
  const result = await tenders(db).updateOne(
    { _id: t._id, status: { $in: ["open", "publishing"] } },
    { $set: { status: "canceled", cancellationReason: reason } }
  );
  if (!result.matchedCount)
    throw new ContractError(
      "An award is already in progress or complete. Use the awarded contract's termination controls."
    );
  await expireGovernmentTenders(db, turn);
}
export async function awardTender(
  db: Db,
  t: GovernmentTender,
  corporationId: string,
  reason: string,
  user: AuthUserWithCharacter,
  turn: number,
  now: Date,
  acknowledgeConflict = false
) {
  const current = await tenders(db).findOne({ _id: t._id, countryId: t.countryId });
  if (!current) throw new ContractError("Contract tender not found.", 404);
  await requireAwardAuthorityAndState(db, current, corporationId, user, turn);
  if (current.status === "awarded") return current.contractId;

  const leaseKey = new ObjectId().toHexString();
  const lock = await tenders(db).findOneAndUpdate(
    {
      _id: current._id,
      countryId: current.countryId,
      status: current.status,
      revision: current.revision,
      $or: [{ awardLeaseUntil: { $exists: false } }, { awardLeaseUntil: { $lte: now } }],
    },
    {
      $set: { awardLeaseKey: leaseKey, awardLeaseUntil: new Date(now.getTime() + 120000) },
      $inc: { awardLeaseRevision: 1 },
    },
    { returnDocument: "after" }
  );
  if (!lock)
    throw new ContractError("An award is already being processed. Refresh before retrying.");
  try {
    return await awardLocked(db, lock, corporationId, reason, user, turn, now, acknowledgeConflict);
  } finally {
    await tenders(db).updateOne(
      { _id: t._id, awardLeaseKey: leaseKey },
      { $unset: { awardLeaseKey: "", awardLeaseUntil: "" } }
    );
  }
}

async function requireAwardAuthorityAndState(
  db: Db,
  t: GovernmentTender,
  corporationId: string,
  user: AuthUserWithCharacter,
  turn: number
) {
  if (!(await managementAuthority(db, t.countryId, t.terms, user, t.issuerLevel)))
    throw new ContractError("You cannot award this tender.", 403);
  if (t.status === "awarded") {
    if (t.winningCorporationId !== corporationId)
      throw new ContractError("This tender has already been awarded to another bidder.");
  } else if (t.status === "awarding") {
    if (t.winningCorporationId !== corporationId)
      throw new ContractError("Another bid has already been selected. Resume that award.");
  } else if (!canAward(t, turn)) {
    throw new ContractError("The tender is not in its award window.");
  }
}

async function awardLocked(
  db: Db,
  t: GovernmentTender,
  corporationId: string,
  reason: string,
  user: AuthUserWithCharacter,
  turn: number,
  now: Date,
  acknowledgeConflict: boolean
) {
  await requireAwardAuthorityAndState(db, t, corporationId, user, turn);
  const contractsEnabled = await isGovernmentContractsEnabled(db);
  if (t.status !== "awarding" && !contractsEnabled)
    throw new ContractError(GOVERNMENT_CONTRACTS_DISABLED_MESSAGE, 503);
  if (!validContractCopy(reason))
    throw new ContractError("Use plain hyphens in contract text.", 400);
  const bid = t.bids[corporationId];
  if (!bid || bid.withdrawn) throw new ContractError("Select a current bid.");
  if (t.status !== "awarding") {
    if (
      t.terms.type === "extraction" &&
      !(await loadContractIssuanceSettings(db)).contractIssuanceEnabled
    )
      throw new ContractError("Extraction contract issuance is disabled.");
    const validation = await validateBid(db, t, bid, turn);
    const awardSelfDealing = tenderAwardInterest(
      t,
      validation.corp,
      user,
      bid.amount,
      defenceContractLotCaps(resolveDefenseLineFrom(validation.budget), 1).procurementNotional
    );
    if (awardSelfDealing && !acknowledgeConflict)
      throw new ContractError(
        `You own or hold a significant stake in this corporation. This award will be publicly disclosed and cost ${awardSelfDealing.favorabilityPenalty} favorability. Acknowledge the conflict before awarding.`,
        409
      );
    const awardAttemptId = new ObjectId().toHexString();
    const claim = await tenders(db).updateOne(
      {
        _id: t._id,
        status: "open",
        revision: t.revision,
        closesTurn: { $lte: turn },
        awardDeadlineTurn: { $gt: turn },
      },
      {
        $set: {
          status: "awarding",
          winningCorporationId: corporationId,
          awardSelfDealing,
          awardAttemptId,
          awardReason: reason,
          awardedBy: user.character?._id.toHexString() ?? "admin",
          awardedTurn: turn,
          updatedAt: now,
        },
      }
    );
    if (!claim.modifiedCount)
      throw new ContractError("The tender changed. Refresh before awarding.");
    t = {
      ...t,
      awardAttemptId,
      status: "awarding",
      winningCorporationId: corporationId,
      awardSelfDealing,
      awardReason: reason,
      awardedBy: user.character?._id.toHexString() ?? "admin",
      awardedTurn: turn,
    };
  }
  if (t.terms.type === "defence") {
    await activateDefenceBid(db, t, bid, user, turn, now);
  } else {
    const settings = await loadContractIssuanceSettings(db);
    const col = extractionContractsCollection(db);
    let contract = await col.findOne({ _id: new ObjectId(t.contractId) });
    if (!contractsEnabled && !contract)
      throw new ContractError(GOVERNMENT_CONTRACTS_DISABLED_MESSAGE, 503);
    if (!settings.contractIssuanceEnabled && !contract)
      throw new ContractError("Extraction contract issuance is disabled.");
    if (!contract) {
      await validateBid(db, t, bid, turn);
      const created: ExtractionContract = {
        _id: new ObjectId(t.contractId),
        tenderId: t._id,
        countryId: t.countryId,
        corporationId: new ObjectId(bid.corporationId),
        stateId: t.terms.stateId,
        resource: t.terms.resource,
        share: t.terms.share,
        grantedBy: t.issuerLevel === "national" ? t.countryId : t.terms.stateId,
        grantedByLevel: t.issuerLevel,
        grantedTurn: t.awardedTurn ?? turn,
        status: "offered",
        signingFeeAnchor: bid.amount,
        royaltyRatePerTurn: t.terms.royaltyRatePerTurn,
        termTurns: t.terms.termTurns,
        signingFeeAttemptKey: t.awardAttemptId,
        updatedAt: now,
      };
      try {
        await col.insertOne(created);
      } catch (e) {
        if ((e as { code?: number }).code !== 11000) throw e;
      }
      contract = await col.findOne({ _id: created._id });
    }
    if (!contract) throw new ContractError("The award could not be prepared.", 500);
    if (contract.signingFeeAttemptKey !== t.awardAttemptId)
      throw new ContractError(
        "A different award attempt owns this payment. Refresh before retrying."
      );
    const offered = contract;
    const reopenFailedAward = async () => {
      const removed = await col.deleteOne({
        _id: offered._id,
        status: "offered",
        signingFeeAttemptKey: t.awardAttemptId,
        signingFeeSettled: { $ne: true },
      });
      const remaining = removed.deletedCount
        ? null
        : await col.findOne({ _id: offered._id }, { projection: { _id: 1 } });
      if (!remaining)
        await tenders(db).updateOne(
          { _id: t._id, status: "awarding", awardLeaseKey: t.awardLeaseKey },
          {
            $set: { status: "open" },
            $unset: {
              winningCorporationId: "",
              awardReason: "",
              awardedBy: "",
              awardedTurn: "",
              awardAttemptId: "",
              awardSelfDealing: "",
            },
          }
        );
    };
    if (!contract.signingFeeSettled || contract.status !== "active") {
      const corp = await corporationsCollection(db).findOne({ _id: contract.corporationId });
      if (!corp) {
        await reopenFailedAward();
        throw new ContractError("The selected corporation no longer exists.");
      }
      const result = await settleTenderSigningFee(
        db,
        contract,
        corp,
        turn,
        now,
        settings.treasuryCashLedgerEnabled === true,
        settings.contractIssuanceEnabled === true && contractsEnabled
      );
      if (!result.ok) {
        await reopenFailedAward();
        throw new ContractError(result.error ?? "The signing fee was refused.", 402);
      }
    }
  }
  await discloseExtractionAward(db, t);
  await tenders(db).updateOne(
    { _id: t._id, status: "awarding", winningCorporationId: corporationId },
    { $set: { status: "awarded", updatedAt: now } }
  );
  // At-most-once notification claim; financial work is complete independently.
  const notification = await tenders(db).updateOne(
    { _id: t._id, notificationSent: { $ne: true } },
    { $set: { notificationSent: true } }
  );
  if (notification.modifiedCount && !bid.system)
    await createNotifications([
      {
        userId: new ObjectId(bid.userId),
        type: "government_contract_awarded",
        title: "Government Contract Awarded",
        message: `${COUNTRY_CONFIGS[t.countryId].name} awarded your corporation ${t.title}. Your accepted bid is now a contract.`,
        metadata: {
          tenderId: t._id,
          contractId: t.contractId,
          countryId: t.countryId,
          corporationId: bid.corporationId,
          corporationName: bid.corporationName,
        },
      },
    ]);
  return t.contractId;
}
