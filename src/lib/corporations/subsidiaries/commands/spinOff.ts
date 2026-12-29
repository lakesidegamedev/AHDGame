import { sectorTransferObligationRefusal } from "../sectorTransferObligations";
import { selectTransferSectors } from "../sectorTransferSelection";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import type { Db, ObjectId } from "mongodb";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { assertSubsidiaryWithinCap } from "@/lib/mechanicalLaws/guards";
import { isPrivateEnterpriseBlocked } from "@/lib/economy/queries/privateEnterpriseGate";
import { ObjectId as Oid } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";

import {
  CEO_INITIAL_SHARES,
  DEFAULT_SHARE_PRICE,
  type OperatingSectorType,
} from "@/lib/constants/corporations";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { getEraFounderShares } from "@/lib/constants/sectorSeedEra";
import { autoGrantedNodeIds } from "@/lib/techTree/rules/selectors";
import { STARTING_YEAR } from "@/lib/constants/turnTime";
import { resolveGameYear } from "@/lib/era/era";
import { getGameStateCore } from "@/lib/gameState";
import {
  generateTickerSymbol,
  insertCorporationWithTickerRetry,
} from "@/lib/corporations/tickerSymbol";
import { openCeoTenure } from "@/lib/corporations/ceoHistory";
import { randomBrandColor } from "@/lib/corporations/brandColor";
import { boardSeatCount, initialBoardSeats } from "@/lib/corporations/board/rules";
import { getDefaultLegalStructureId } from "@/lib/corporations/legalStructure";
import {
  anchorToCorpLiquidCapital,
  getCorpFxRate,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor, writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { atomicallyDebitCorpLiquidCapital } from "@/lib/financialTxLog/atomicCashGuard";
import { emitTx } from "@/lib/financialTxLog/emit";
import { creditTreasuryProceedsPaired } from "@/lib/nationalization/treasury";
import {
  isEligibleAsSubsidiaryParent,
  subsidiaryCeoBlockMessage,
  subsidiaryCeoBlockReason,
} from "../helpers";
import { collectSiblingSubsidiaryCeoUserIds, resolveParentCeoUserId } from "../parentContext";
import { pickOrCreateNppCeoForNewCorp } from "../nppCeoSelection";
import {
  SUBSIDIARY_CAPITAL_INJECTION_MAX_PCT_OF_PARENT_LIQUID,
  spinOffCooldownTurnsRemaining,
  spinOffCostAnchor,
} from "../constants";
import {
  parentClearedTechDecades,
  techTransferDecadeCommitments,
  techTransferFrontierResearch,
  techTransferMinimumAnchor,
  techTransferStrengthGrants,
  transferableTechNodesForTypes,
} from "../techTransfer";
import type { TechTreeNode } from "@/lib/constants/techTree/nodes";
import { fail, type SubsidiaryCommandResult } from "../commandTypes";
import {
  releaseConstructionPropertyTransition,
  reserveSectorsForTransition,
} from "@/lib/corporations/securedConstructionProperty";
import {
  prepareConstructionBorrowerTransfers,
  settleConstructionBorrowerTransfers,
} from "@/lib/banking/constructionBorrowerTransfer";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

// PLANTS-GATED: a spin-off only re-points `corporationId` on the existing row, so
// capitalStock, buildQueue, CIP and plantsStartTurn ride along untouched. There
// is no plant state to fold and nothing for plants to erase.
export interface SpinOffInput {
  parent: Corporation;
  callerUserId: ObjectId;
  /** The character the caller is playing as; a sibling character is not the parent CEO. */
  callerCharacterId?: string | null;
  /** Operating lane carved out (the vehicles lane moves only vehicle plants). */
  sectorType: OperatingSectorType;
  /** Additional operating lanes to include with the primary type. */
  sectorTypes?: OperatingSectorType[];
  sectorIds?: string[];
  name: string;
  tickerSymbol?: string;
  appointedCeoType: "character" | "npp";
  appointedCeoCharacterId?: ObjectId;
  forcedNppId?: string;
  /** Optional starting working capital transferred from parent into the new subsidiary. */
  startingCashLocal?: number;
  /** Parent-unlocked tech node ids left with the new subsidiary. */
  transferTechNodeIds?: string[];
  /** Optional premium above the minimum transfer price, in parent currency. */
  techTransferPremiumLocal?: number;
  turn: number;
  now: Date;
}

/**
 * Spin off one of a parent's sector types into a NEW, wholly parent-owned
 * PRIVATE corporation (no public float at creation — going public later uses the
 * existing IPO flow). The new corp is immediately a formalized subsidiary.
 */
export async function spinOff(
  db: Db,
  input: SpinOffInput
): Promise<SubsidiaryCommandResult<{ newCorporationId: string }>> {
  return withAtomicResult(db, (db) => spinOffInTransaction(db, input));
}

async function spinOffInTransaction(
  db: Db,
  input: SpinOffInput
): Promise<SubsidiaryCommandResult<{ newCorporationId: string }>> {
  const {
    parent,
    callerUserId,
    sectorType,
    name,
    tickerSymbol,
    appointedCeoType,
    appointedCeoCharacterId,
    forcedNppId,
    turn,
    now,
  } = input;

  // Authorize: caller is parent CEO.
  if (
    !isCeoActor(parent, {
      userId: callerUserId.toString(),
      activeCharacterId: input.callerCharacterId,
    })
  ) {
    return fail("You must be the CEO of the parent corporation.", 403);
  }
  const currentParent = await corporationsCollection(db).findOne(
    { _id: parent._id },
    { projection: { acquisitionSettlementId: 1 } }
  );
  if (currentParent?.acquisitionSettlementId)
    return fail("This company is settling an acquisition. Try again shortly.", 409);
  // Parent eligible (not national, not itself a subsidiary — no chaining).
  if (!isEligibleAsSubsidiaryParent(parent)) {
    return fail(
      "This corporation cannot spin off a subsidiary (national corporations and existing subsidiaries are excluded).",
      403
    );
  }
  // Cooldown.
  const cooldownRemaining = spinOffCooldownTurnsRemaining(parent.lastSpinOffTurn, turn);
  if (cooldownRemaining > 0) {
    return fail(`Spin-off is on cooldown for ${cooldownRemaining} more turn(s).`);
  }

  const nameTrimmed = name.trim();
  // A spin-off creates a brand-new PRIVATE corporation in the parent's country,
  // so it is a creation path and needs the same regime gate as founding and
  // privatization. Reachable today: the private corps still sitting inside
  // command economies awaiting remediation could each spin off more.
  if (await isPrivateEnterpriseBlocked(db, parent.countryId)) {
    return fail(
      "Private corporations cannot be founded in a command economy. The state controls all enterprise.",
      403
    );
  }

  if (!nameTrimmed) return fail("A corporation name is required.");

  const requestedTicker = tickerSymbol?.trim().toUpperCase() || undefined;
  if (requestedTicker) {
    const existingTicker = await corporationsCollection(db).findOne(
      { tickerSymbol: requestedTicker },
      { projection: { _id: 1 } }
    );
    if (existingTicker) {
      return fail(`Ticker symbol "${requestedTicker}" is already in use.`, 409);
    }
  }

  // The new company is headquartered in the parent's country.
  const capRejection = await assertSubsidiaryWithinCap(db, parent, parent.countryId);
  if (capRejection) return fail(capRejection.error, capRejection.status);

  const selected = await selectTransferSectors(db, {
    parentId: parent._id,
    sectorType,
    sectorTypes: input.sectorTypes,
    sectorIds: input.sectorIds,
  });
  if (!selected.ok) return selected;
  const sectors = selected.sectors;
  const movedTypes = [...new Set(sectors.map((sector) => sector.sectorType))];
  if ((input.sectorTypes?.length ?? 0) > 1 && !movedTypes.includes(sectorType))
    return fail("The selected sites must include the primary sector type.");
  if (movedTypes.length > 1) {
    const refusal = await sectorTransferObligationRefusal(db, parent._id, sectors);
    if (refusal) return fail(refusal, 409);
  }

  // Resolve the CEO identity up front (before any writes).
  let ceoId: ObjectId;
  let ceoUserId: ObjectId; // system placeholder for NPP-run corps
  let ceoTypeResolved: "character" | "npp";
  const SYSTEM_USER = new Oid("000000000000000000000000");
  if (appointedCeoType === "character") {
    if (!appointedCeoCharacterId) return fail("A character is required to appoint a human CEO.");
    const character = await charactersCollection(db).findOne(
      { _id: appointedCeoCharacterId },
      { projection: { userId: 1 } }
    );
    if (!character || !character.userId) {
      return fail("The selected character cannot serve as CEO (no owning player).");
    }
    const parentCeoUserId = await resolveParentCeoUserId(db, parent);
    const siblingCeoUserIds = await collectSiblingSubsidiaryCeoUserIds(db, parent._id, new Oid());
    const block = subsidiaryCeoBlockReason({
      candidateUserId: character.userId,
      parentOwnerUserId: parent.userId,
      parentCeoUserId,
      siblingSubsidiaryCeoUserIds: siblingCeoUserIds,
    });
    if (block) return fail(subsidiaryCeoBlockMessage(block), 403);
    ceoId = appointedCeoCharacterId;
    ceoUserId = character.userId;
    ceoTypeResolved = "character";
  } else {
    ceoId = await pickOrCreateNppCeoForNewCorp(
      db,
      parent.countryId,
      parent.headquartersState,
      forcedNppId,
      sectorType
    );
    ceoUserId = SYSTEM_USER; // fully-NPP-run corp — system placeholder, NOT parent
    ceoTypeResolved = "npp";
  }

  // Cost: base spin-off cost + per-sector transfer fee (₳), converted to the
  // parent's local currency. Scales with the number of sectors being moved.
  const parentFx = await getCorpFxRate(db, parent);
  const gameState = await getGameStateCore(db);
  const currentYear = resolveGameYear(gameState ?? {}) ?? STARTING_YEAR;
  const costLocal = Math.round(
    anchorToCorpLiquidCapital(spinOffCostAnchor(sectors.length), parent, parentFx)
  );
  const requestedStartingCash = input.startingCashLocal ?? 0;
  if (!Number.isFinite(requestedStartingCash) || requestedStartingCash < 0) {
    return fail("Starting working capital cannot be negative.");
  }
  const startingCashLocal = Math.round(requestedStartingCash);
  const parentPostFeeCash = Math.max(0, (parent.liquidCapital ?? 0) - costLocal);
  const maxStartingCashLocal = Math.floor(
    parentPostFeeCash * SUBSIDIARY_CAPITAL_INJECTION_MAX_PCT_OF_PARENT_LIQUID
  );
  if (startingCashLocal > maxStartingCashLocal) {
    return fail(
      `Starting working capital cannot exceed ${Math.round(
        SUBSIDIARY_CAPITAL_INJECTION_MAX_PCT_OF_PARENT_LIQUID * 100
      )}% of parent post-fee cash (${maxStartingCashLocal.toLocaleString()}).`
    );
  }
  // Optional technology transfer: the subsidiary buys the parent's researched
  // nodes for at least their research cost value plus any optional premium.
  const transferIds = [...new Set(input.transferTechNodeIds ?? [])];
  const rawPremiumLocal = input.techTransferPremiumLocal ?? 0;
  if (!Number.isFinite(rawPremiumLocal) || rawPremiumLocal < 0) {
    return fail("Technology transfer premium cannot be negative.");
  }
  const premiumLocal = Math.round(rawPremiumLocal);
  if (transferIds.length === 0 && premiumLocal > 0) {
    return fail("A technology transfer premium requires at least one technology to transfer.");
  }
  let transferNodes: TechTreeNode[] = [];
  if (transferIds.length > 0) {
    const transferable = transferableTechNodesForTypes(
      parent,
      [...new Set([sectorType, ...movedTypes])],
      currentYear
    );
    const byId = new Map(transferable.map((node) => [node.id, node]));
    if (transferIds.some((id) => !byId.has(id))) {
      return fail(
        "Only researched parent technology the new subsidiary can use may be transferred.",
        400
      );
    }
    transferNodes = transferIds.map((id) => byId.get(id)!);
  }
  const techMinimumLocal = Math.round(
    anchorToCorpLiquidCapital(techTransferMinimumAnchor(transferNodes), parent, parentFx)
  );
  const techPriceLocal = techMinimumLocal + premiumLocal;
  if (startingCashLocal < techPriceLocal) {
    return fail(
      `Starting working capital must cover the technology transfer price (${techPriceLocal.toLocaleString()}): ${techMinimumLocal.toLocaleString()} minimum cost plus ${premiumLocal.toLocaleString()} premium.`
    );
  }
  const totalDebitLocal = costLocal + startingCashLocal;
  const newCorpId = new Oid();
  const currencyCode =
    parent.liquidCurrencyCode ??
    (COUNTRY_CURRENCY_MAP[parent.countryId] as CurrencyCode | undefined);
  const parentCurrency = resolveCorpLiquidCurrencyCode(parent);

  // A secured construction loan follows its site into the subsidiary, which
  // becomes the borrower and services it from its own cash.
  const preparedTransfers = await prepareConstructionBorrowerTransfers(db, {
    sectors,
    toId: newCorpId,
    toCurrency: currencyCode,
    operationKey: `spin-off:${newCorpId.toHexString()}`,
    turn,
  });
  if (!preparedTransfers.ok) return fail(preparedTransfers.error);
  const constructionTransfers = preparedTransfers.plan;
  const transitionKeys = await reserveSectorsForTransition(
    db,
    sectors,
    "subsidiary_spin_off",
    `spin-off:${parent._id.toHexString()}:${new Oid().toHexString()}`,
    false,
    constructionTransfers
  );
  if (!transitionKeys) {
    await settleConstructionBorrowerTransfers(db, constructionTransfers);
    return fail("A sector changed or is in another ownership change. Try the spin-off again.");
  }
  const debit = await atomicallyDebitCorpLiquidCapital(db, parent._id, totalDebitLocal);
  if (!debit.ok) {
    await settleConstructionBorrowerTransfers(db, constructionTransfers);
    await Promise.all(
      sectors.map((sector, index) =>
        releaseConstructionPropertyTransition(db, sector._id, transitionKeys[index])
      )
    );
    return fail(
      `Insufficient parent corporate funds. Spin-off requires ${totalDebitLocal.toLocaleString()} ${
        resolveCorpLiquidCurrencyCode(parent) ?? "USD"
      }.`
    );
  }

  const transferredSectorIds: ObjectId[] = [];
  const subsidiaryShares = getEraFounderShares(
    CEO_INITIAL_SHARES,
    await getGameStatePresetOrDefault(db)
  );
  // Baseline tech for the passed decade, matching a newly founded corp. Without it moved sectors lose tech margin, build discount and bonuses on transfer.
  const baselineTechNodeIds = [
    ...new Set(
      [...new Set([sectorType, ...movedTypes])].flatMap((type) =>
        autoGrantedNodeIds(type, currentYear)
      )
    ),
  ];
  const techGrants = techTransferStrengthGrants(transferNodes);
  const techFrontierRd = techTransferFrontierResearch(transferNodes);
  const techCommitments = techTransferDecadeCommitments(parent, transferNodes, turn);
  const mergedTechNodeIds = [
    ...new Set([...baselineTechNodeIds, ...transferNodes.map((node) => node.id)]),
  ];
  // Create the wholly parent-owned private corp. Parent holds 100% of shares.
  const corpDoc: Omit<Corporation, "_id"> & { _id: ObjectId } = {
    _id: newCorpId,
    name: nameTrimmed,
    tickerSymbol: requestedTicker ?? (await generateTickerSymbol(db, nameTrimmed)),
    type: sectorType,
    ceoId,
    ceoType: ceoTypeResolved,
    ceoVacant: false,
    userId: ceoUserId,
    countryId: parent.countryId,
    headquartersState: parent.headquartersState,
    liquidCapital: startingCashLocal - techPriceLocal,
    liquidCurrencyCode: currencyCode,
    marketingBudget: 0,
    marketingStrength: techGrants.marketingStrength,
    logisticsBudget: 0,
    logisticsStrength: techGrants.logisticsStrength,
    rdBudget: 0,
    rdScore: 0,
    ceoSalary: 0,
    sequentialId: await getNextSequentialId(db, "corporation"),
    // Era share base: a fixed 10M shares at the flat DEFAULT_SHARE_PRICE
    // would open a 1953 subsidiary at a modern-sized market cap (~70x its
    // era). Deflating the base keeps the opening cap era-correct.
    totalShares: subsidiaryShares,
    boardSeatCount: boardSeatCount(subsidiaryShares),
    boardOfDirectors: initialBoardSeats(boardSeatCount(subsidiaryShares), turn),
    sharePrice: DEFAULT_SHARE_PRICE,
    shareholders: [{ corporationId: parent._id, shares: subsidiaryShares }],
    publicFloat: 0,
    // Its own colour, not the parent's. A spin-off is a separate company and
    // its cap table should not look like the one it came out of.
    brandColor: randomBrandColor(),
    dividendRate: 0,
    suspended: false,
    hiddenFromExchange: false,
    isPrivate: true,
    legalStructure: getDefaultLegalStructureId(parent.countryId, { isPrivate: true }),
    isSpinOff: true,
    spunOffFromCorpId: parent._id,
    spunOffAtTurn: turn,
    subsidiaryFormalizedAtTurn: turn,
    foundedAtTurn: turn,
    ...(mergedTechNodeIds.length > 0 ? { unlockedTechNodeIds: mergedTechNodeIds } : {}),
    ...(Object.keys(techCommitments.lanes).length > 0
      ? { techDecadeLane: techCommitments.lanes }
      : {}),
    ...(Object.keys(techCommitments.chosenTurns).length > 0
      ? { techDecadeChosenTurn: techCommitments.chosenTurns }
      : {}),
    ...(techFrontierRd > 0 ? { frontierResearchSpent: techFrontierRd } : {}),
    createdAt: now,
    updatedAt: now,
  };
  await insertCorporationWithTickerRetry(db, corpDoc as Corporation);
  await openCeoTenure(db, newCorpId, { holderId: ceoId, ceoType: ceoTypeResolved, turn });

  // Reassign sector docs to the new corp: only corporationId changes, so
  // capitalStock, buildQueue, mothballed and plantsStartTurn ride along.
  // The A-anchored capex fields (CIP, each order's costPaidAnchor) are already
  // A by contract and must NOT go through the readCorpEconomicAnchor/
  // writeCorpEconomicLocal round-trip applied to revenue below. Re-denominating
  // them on a cross-currency spin-out would restate the money by the FX rate
  // and let the subsidiary cancel inherited orders for an inflated refund.
  const newFx = parentFx; // same country/currency as parent
  for (const [index, sector] of sectors.entries()) {
    const revenueAnchor = readCorpEconomicAnchor(sector.revenue, parentCurrency, parentFx);
    const growthAnchor = readCorpEconomicAnchor(
      sector.currentGrowthCost ?? 0,
      parentCurrency,
      parentFx
    );
    const newRevenueLocal = Math.round(writeCorpEconomicLocal(revenueAnchor, currencyCode, newFx));
    const newGrowthLocal = Math.round(writeCorpEconomicLocal(growthAnchor, currencyCode, newFx));
    const moved = await corporateSectorsCollection(db).updateOne(
      {
        _id: sector._id,
        corporationId: parent._id,
        "constructionPropertyTransition.key": transitionKeys[index],
        ...constructionTransfers.claimFilterFor(sector),
      },
      {
        $set: {
          corporationId: newCorpId,
          ...constructionTransfers.setFor(sector._id),
          revenue: newRevenueLocal,
          currentGrowthCost: newGrowthLocal,
          updatedAt: now,
        },
      }
    );
    if (moved.matchedCount !== 1)
      throw new Error("A sector changed during the subsidiary spin-off");
    transferredSectorIds.push(sector._id);
  }

  // Anchor the parent's spin-off cooldown and move any transferred technology
  // out of the parent. The guard keeps both sides consistent if the parent's
  // tech set changed in the meantime.
  const parentObserved: Record<string, unknown> = { _id: parent._id };
  const parentSet: Record<string, unknown> = { lastSpinOffTurn: turn, updatedAt: now };
  const parentInc: Record<string, number> = {};
  const parentUnset: Record<string, ""> = {};
  const parentUpdate: Record<string, unknown> = { $set: parentSet };
  if (transferNodes.length > 0) {
    const transferNodeIds = transferNodes.map((node) => node.id);
    parentObserved.unlockedTechNodeIds = { $all: transferNodeIds };
    parentUpdate.$pull = { unlockedTechNodeIds: { $in: transferNodeIds } };
    if (techPriceLocal > 0) parentInc.liquidCapital = techPriceLocal;
    if (techGrants.marketingStrength > 0) {
      parentInc.marketingStrength = -Math.min(
        techGrants.marketingStrength,
        parent.marketingStrength ?? 0
      );
    }
    if (techGrants.logisticsStrength > 0) {
      parentInc.logisticsStrength = -Math.min(
        techGrants.logisticsStrength,
        parent.logisticsStrength ?? 0
      );
    }
    if (techFrontierRd > 0) {
      parentInc.frontierResearchSpent = -Math.min(
        techFrontierRd,
        parent.frontierResearchSpent ?? 0
      );
    }
    for (const decadeId of parentClearedTechDecades(parent, transferNodeIds)) {
      parentUnset[`techDecadeLane.${decadeId}`] = "";
      parentUnset[`techDecadeChosenTurn.${decadeId}`] = "";
    }
  }
  if (Object.keys(parentInc).length > 0) parentUpdate.$inc = parentInc;
  if (Object.keys(parentUnset).length > 0) parentUpdate.$unset = parentUnset;
  const parentUpdated = await corporationsCollection(db).updateOne(parentObserved, parentUpdate);
  if (parentUpdated.matchedCount !== 1) {
    throw new Error("Parent technology changed during the subsidiary spin-off");
  }

  // The incorporation fee is government revenue, not destroyed money: it goes
  // to the parent's country treasury, and both legs are ledgered for
  // money-conservation checks.
  const feeCurrency = (parentCurrency ?? "USD") as CurrencyCode;
  const feeToTreasury = await creditTreasuryProceedsPaired(db, {
    countryId: parent.countryId,
    amountLocal: costLocal,
    now,
    flow: "incorporation_fee",
    key: `spin-off-fee:${newCorpId.toHexString()}`,
    site: "spinOff.incorporationFee",
  });
  await Promise.all([
    emitTx(db, {
      type: "corp_capital_seed",
      turn,
      createdAt: now,
      subjectType: "corporation",
      subjectId: parent._id,
      subjectName: parent.name,
      amount: -costLocal,
      balanceAfter: debit.newBalance,
      currencyCode: feeCurrency,
      counterpartyType: "government",
      counterpartyName: `${parent.countryId} treasury`,
      meta: {
        kind: "spin_off",
        side: "incorporation_fee",
        sectorType,
        sectorTypes: movedTypes.join(","),
        newCorporationId: newCorpId.toString(),
        transferredSectors: transferredSectorIds.length,
      },
    }),
    feeToTreasury > 0
      ? emitTx(db, {
          type: "gov_tax_revenue",
          turn,
          createdAt: now,
          subjectType: "government",
          countryId: parent.countryId,
          subjectName: `${parent.countryId} treasury`,
          amount: feeToTreasury,
          currencyCode: feeCurrency,
          counterpartyType: "corporation",
          counterpartyId: parent._id,
          counterpartyName: parent.name,
          meta: { kind: "spin_off", side: "incorporation_fee" },
        })
      : Promise.resolve(),
    ...(startingCashLocal > 0
      ? [
          emitTx(db, {
            type: "corp_capital_injection",
            turn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: parent._id,
            subjectName: parent.name,
            amount: -startingCashLocal,
            balanceAfter: debit.newBalance,
            currencyCode: feeCurrency,
            counterpartyType: "corporation",
            counterpartyId: newCorpId,
            counterpartyName: nameTrimmed,
            meta: { kind: "spin_off_working_capital", newCorporationId: newCorpId.toString() },
          }),
          emitTx(db, {
            type: "corp_capital_injection",
            turn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: newCorpId,
            subjectName: nameTrimmed,
            amount: startingCashLocal,
            balanceAfter: startingCashLocal,
            currencyCode: (currencyCode ?? feeCurrency) as CurrencyCode,
            counterpartyType: "corporation",
            counterpartyId: parent._id,
            counterpartyName: parent.name,
            meta: { kind: "spin_off_working_capital" },
          }),
        ]
      : []),
    ...(transferNodes.length > 0 && techPriceLocal > 0
      ? [
          emitTx(db, {
            type: "corp_tech_transfer",
            turn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: parent._id,
            subjectName: parent.name,
            amount: techPriceLocal,
            balanceAfter: debit.newBalance + techPriceLocal,
            currencyCode: feeCurrency,
            counterpartyType: "corporation",
            counterpartyId: newCorpId,
            counterpartyName: nameTrimmed,
            meta: {
              kind: "spin_off_tech_transfer",
              side: "seller",
              newCorporationId: newCorpId.toString(),
              nodeIds: transferNodes.map((node) => node.id),
              minimumLocal: techMinimumLocal,
              premiumLocal,
            },
          }),
          emitTx(db, {
            type: "corp_tech_transfer",
            turn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: newCorpId,
            subjectName: nameTrimmed,
            amount: -techPriceLocal,
            balanceAfter: startingCashLocal - techPriceLocal,
            currencyCode: (currencyCode ?? feeCurrency) as CurrencyCode,
            counterpartyType: "corporation",
            counterpartyId: parent._id,
            counterpartyName: parent.name,
            meta: {
              kind: "spin_off_tech_transfer",
              side: "buyer",
              minimumLocal: techMinimumLocal,
              premiumLocal,
            },
          }),
        ]
      : []),
  ]);

  // A standing divestiture order (C3 merger remedy) is re-measured after the
  // spin-off. It does NOT discharge just because the business moved: the new
  // corp is wholly parent-owned, so the group's market share is unchanged.
  // This call is here so that the LATER sell-down settles the order promptly
  // via the same path, and so the parent sees an accurate state immediately.
  if (parent.pendingDivestiture) {
    try {
      const { settleDivestitureIfSatisfied } =
        await import("@/lib/corporations/mergerReview/divestiture");
      await settleDivestitureIfSatisfied(db, parent);
    } catch {
      // Best-effort: the turn sweep re-measures anyway.
    }
  }

  await settleConstructionBorrowerTransfers(db, constructionTransfers);
  await Promise.all(
    sectors.map((sector, index) =>
      releaseConstructionPropertyTransition(db, sector._id, transitionKeys[index])
    )
  );

  return { ok: true, newCorporationId: newCorpId.toString() };
}
