import { conservedAllocation } from "@/lib/corporations/rules/conservedAllocation";
import { applySettlementPayouts } from "@/lib/corporations/applySettlementPayouts";
import {
  quoteDissolutionBankLoanPayoff,
  repayDissolutionBankLoans,
} from "@/lib/corporations/dissolutionBankLoanPayoff";
import { assertDissolutionClaimsSettled } from "@/lib/corporations/assertDissolutionClaimsSettled";
import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
import type { Db, AnyBulkWriteOperation } from "mongodb";
import { recordCorporationExit } from "@/lib/corporations/exits/recordCorporationExit";
import { retireDissolvedCorporationCash } from "./dissolutionCash";
import { ObjectId } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CorporationExitReason } from "@/lib/db/types/corporationExit";
import type { ImperialCharacter } from "@/lib/db/types/imperialCharacter";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { buildPersonalBalanceInc, getHomeCurrency } from "@/lib/currency/characterFunds";
import {
  anchorToCorpLiquidCapital,
  corpCapitalToAnchor,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadValuationFxRates,
  loadFxRatesByCurrency,
  requireCurrencyRate,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { bondPoolCurrency, creditBondPool, debitBondPoolUpTo } from "@/lib/bonds/marketPool";
import {
  allocateShareholderPool,
  buildPrimeRateMap,
  computeSectorNpvSum,
  effectiveDissolutionSalvageFraction,
  previewDissolveSettlement,
  type ShareholderPayoutRow,
  type CorporateShareholderPayoutRow,
  type PublicFloatPayoutRow,
} from "@/lib/bonds/corporateBondDefault";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { lawLever } from "@/lib/resetLegislation/rules/lawLevers";
import { getBankId } from "@/lib/centralBank/helpers";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { getGameState } from "@/lib/gameState";
import { sumSectorBookValueAnchor } from "@/lib/corporations/sectorProfitBasis";
import { writeGovBudgetLocal } from "@/lib/currency/govBudgetFields";
import {
  cleanupShareMarketActivityForCorporations,
  cleanupShareMarketActivityForCorporationTargets,
} from "@/lib/corporations/cleanupShareMarketActivity";
import { logWireEvent, wireHeadlineCorpDissolved } from "@/lib/wireEvent";
import { badRequest } from "@/lib/api/errors";
import { releaseCorporationHeldSharesToFloat } from "@/lib/corporations/releaseHeldSharesToFloat";
import { distributeCrossEquityInKind } from "@/lib/corporations/distributeCrossEquityInKind";
import {
  payFundShareholderRows,
  payNppShareholderRows,
} from "@/lib/corporations/payFundShareholders";
import { writeOffFundHoldingsInDissolvedCorporation } from "@/lib/indexFunds/fundHoldingWriteOff";
import { disposeLeavingSectors } from "@/lib/corporations/nppPickup";
import { emitTxBulk, loadTxThresholds } from "@/lib/financialTxLog/emit";
import { stampSubjectDeleted } from "@/lib/financialTxLog/stampDeleted";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";
import { reserveSectorsForRestore } from "@/lib/corporations/securedConstructionProperty";
import { SETTLEMENT_HISTORY_EXCLUDED } from "@/lib/banking/settlementHistory";
import {
  addInstitutionalBondPayout,
  emptyInstitutionalBondPayouts,
  assertNoBankTreasuryHolders,
  payInstitutionalBondHolders,
  selfHeldBondUnits,
} from "@/lib/bonds/payInstitutionalBondHolders";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import type { Document } from "mongodb";
import { bondHistoryCollection } from "@/lib/db/repositories/bondHistory";

export interface CorporationDissolutionResult {
  bondRecoveryPool: number;
  shareholderPool: number;
  shareholderPayouts: ShareholderPayoutRow[];
  /** Pro-rata payouts to corporate equity shareholders (credited to liquidCapital). */
  corporateShareholderPayouts: CorporateShareholderPayoutRow[];
  /** Pro-rata payout for the publicFloat slice (credited to the country's central bank reserve). */
  publicFloatPayout: PublicFloatPayoutRow | null;
  totalPayoutToPeople: number;
}

/**
 * Full bond-default dissolution: pay bondholders and shareholders from LC + sector NPV,
 * delete bonds/sectors/corporation, cancel orders. Shared by CEO dissolve and admin force-liquidate.
 */
export async function executeCorporationBondDefaultDissolution(
  db: Db,
  corporation: Corporation,
  options: {
    requireDefaultedBonds: boolean;
    exitReason?: CorporationExitReason;
    cooldownExempt?: boolean;
    turn?: number;
    forexEnabled?: boolean;
    confirmedBankLoanPayoff?: number;
  }
): Promise<CorporationDissolutionResult> {
  return withSessionDb(db, (transactionDb) =>
    settleInTransaction(transactionDb, corporation, options)
  );
}

async function settleInTransaction(
  db: Db,
  corporation: Corporation,
  options: {
    requireDefaultedBonds: boolean;
    exitReason?: CorporationExitReason;
    cooldownExempt?: boolean;
    turn?: number;
    forexEnabled?: boolean;
    confirmedBankLoanPayoff?: number;
  }
): Promise<CorporationDissolutionResult> {
  const settleBankLoans =
    options.exitReason === "shareholder_vote" || options.confirmedBankLoanPayoff !== undefined;
  corporation = await assertDissolutionClaimsSettled(db, corporation, { settleBankLoans });
  if (corporation.countryOwnerId) {
    throw badRequest("National corporations cannot be dissolved here");
  }

  const bonds = await bondsCollection(db)
    .find({ corporationId: corporation._id, matured: false })
    .toArray();

  if (options.requireDefaultedBonds && !bonds.some((b) => b.defaulted)) {
    throw badRequest("Bond default dissolution requires at least one defaulted bond");
  }

  const sectors = await corporateSectorsCollection(db)
    .find({ corporationId: corporation._id })
    .toArray();
  if (!(await reserveSectorsForRestore(db, sectors))) {
    throw badRequest(
      "A site of this corporation carries a construction loan, and dissolving would return the site to the market with no buyer to repay the lender. Sell the site or wait until the loan is repaid."
    );
  }

  const now = new Date();
  const currentTurn = options.turn ?? (await getCurrentTurn(db));
  const forexEnabled = options.forexEnabled ?? (await isForexEnabled());

  const fxByCurrency = forexEnabled
    ? await loadFxRatesByCurrency(db)
    : await loadValuationFxRates(db);

  await cleanupShareMarketActivityForCorporations(db, [corporation._id], now, forexEnabled);
  await cleanupShareMarketActivityForCorporationTargets(db, [corporation._id], now, forexEnabled);

  // Cash out any non-matured bonds the dissolving corp held as a creditor.
  // These are assets on the corp's balance sheet that must roll into liquidCapital
  // before the settlement snapshot so shareholders receive their full book value.
  const heldCreditorBonds = await bondsCollection(db)
    .find({ "holders.corporationId": corporation._id, matured: false })
    .toArray();

  const corpFxRateEarly = fxRateForCorpFromMap(corporation, fxByCurrency);
  let assetLiquidationInc = 0;

  // Sell non-matured bonds held as a creditor to the market pool at the
  // current price, for whatever the pool can pay. Pre-pool this credited face
  // value from nowhere.
  const heldBondOps: AnyBulkWriteOperation<import("@/lib/db/types/bond").Bond>[] = [];
  if (heldCreditorBonds.length > 0) {
    for (const bond of heldCreditorBonds) {
      if (bond.corporationId.toString() === corporation._id.toString()) continue;
      const units = bond.holders
        .filter((holder) => holder.corporationId?.toString() === corporation._id.toString())
        .reduce((sum, holder) => sum + holder.units, 0);
      if (units <= 0) continue;
      const bondCcy = (bond.currencyCode ?? undefined) as CurrencyCode | undefined;
      const bondRate = bondCcy ? requireCurrencyRate(bondCcy, fxByCurrency.get(bondCcy)) : 1;
      const poolCurrency = bondPoolCurrency(bond);
      const poolRate = requireCurrencyRate(poolCurrency, fxByCurrency.get(poolCurrency));
      const saleAnchor = corpCapitalToAnchor(
        units * BOND_UNIT_FACE_VALUE * (bond.marketPrice ?? 1),
        bondCcy,
        bondRate
      );
      const paidLocal = await debitBondPoolUpTo(
        db,
        poolCurrency,
        saleAnchor * poolRate,
        "estateOut",
        now
      );
      const paidAnchor = corpCapitalToAnchor(paidLocal, poolCurrency, poolRate);
      assetLiquidationInc += anchorToCorpLiquidCapital(paidAnchor, corporation, corpFxRateEarly);

      // Return the liquidated units to the issuer's public float so the
      // issuer's debt stays consistent (publicFloat + holderUnits ==
      // totalIssued/face). Pre-fix the $pull dropped the holder without
      // restoring float, orphaning the units on the surviving issuer.
      heldBondOps.push({
        updateOne: {
          filter: {
            _id: bond._id,
            sovereignMaturityClaim: { $exists: false },
            holders: bond.holders,
          },
          update: {
            $pull: { holders: { corporationId: corporation._id } },
            $inc: { publicFloat: units },
            $set: { updatedAt: now },
          },
        },
      });
    }
  }

  if (heldBondOps.length) {
    const released = await bondsCollection(db).bulkWrite(heldBondOps);
    if (released.matchedCount !== heldBondOps.length)
      throw new Error("Bond custody changed during dissolution");
  }

  if (assetLiquidationInc > 0) {
    await applySettlementPayouts(corporationsCollection(db), [
      {
        updateOne: {
          filter: { _id: corporation._id },
          update: { $inc: { liquidCapital: assetLiquidationInc }, $set: { updatedAt: now } },
        },
      },
    ]);
  }

  await distributeCrossEquityInKind(db, corporation, now, currentTurn);

  const refreshedCorporation =
    (await corporationsCollection(db).findOne({ _id: corporation._id })) ?? corporation;

  const [centralBanks, budgetDoc] = await Promise.all([
    centralBanksCollection(db).find({}).toArray(),
    sectors.length > 0
      ? federalBudgetCollection(db).findOne(
          { _id: getNationalBudgetId(refreshedCorporation.countryId as CountryId) },
          { projection: { lawLevers: 1 } }
        )
      : Promise.resolve(null),
  ]);
  const defaultRecoveryMult = lawLever(budgetDoc?.lawLevers, "defaultRecoveryMult");
  const primeMap = buildPrimeRateMap(centralBanks);
  // D11: under plants the settlement basis is replacement-cost book, not NPV.
  const plantsEnabled = marketAtLeast(await getMarketSystemModeForDb(db), "plants");
  // Only read the year on the path that prices capacity — the legacy NPV path
  // must not take a dependency (or an extra query) it never had.
  const dissolveGameState = plantsEnabled ? await getGameState(db) : null;
  const sectorNpv = computeSectorNpvSum(sectors, primeMap, refreshedCorporation, fxByCurrency, {
    plantsEnabled,
  });
  const sectorBookAnchor = plantsEnabled
    ? sumSectorBookValueAnchor(
        sectors,
        dissolveGameState?.currentYear,
        await loadWorldEraUnitScale(db)
      )
    : 0;
  const corpFxRate = fxRateForCorpFromMap(refreshedCorporation, fxByCurrency);
  let remainingCash = refreshedCorporation.liquidCapital;
  let salvageUsed = 0;
  if (settleBankLoans) {
    const { total: bankPayoff } = await quoteDissolutionBankLoanPayoff(db, refreshedCorporation);
    if (bankPayoff > refreshedCorporation.liquidCapital && bankPayoff > 0) {
      const salvageAnchor =
        effectiveDissolutionSalvageFraction(defaultRecoveryMult) *
        Math.max(0, plantsEnabled ? sectorBookAnchor : sectorNpv);
      const salvageAvailable = anchorToCorpLiquidCapital(salvageAnchor, corporation, corpFxRate);
      const shortfall = bankPayoff - refreshedCorporation.liquidCapital;
      if (salvageAvailable < shortfall)
        throw badRequest("Cash and asset proceeds are insufficient to repay bank loans in full.");
      salvageUsed = shortfall;
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: { liquidCapital: bankPayoff, updatedAt: now } }
      );
    }
    await repayDissolutionBankLoans(
      db,
      { ...refreshedCorporation, liquidCapital: refreshedCorporation.liquidCapital + salvageUsed },
      currentTurn,
      options.confirmedBankLoanPayoff
    );
    if (bankPayoff > 0) {
      const estate = await corporationsCollection(db).findOne(
        { _id: corporation._id },
        { projection: { liquidCapital: 1 } }
      );
      if (!estate) throw new Error("Dissolution estate disappeared after loan payoff");
      remainingCash = estate.liquidCapital;
    }
  }

  const liquidCapitalAnchor = corpLiquidCapitalToAnchor(
    remainingCash +
      (refreshedCorporation.shareEscrowBalance ?? 0) +
      (refreshedCorporation.operatingReserveBalance ?? 0),
    refreshedCorporation,
    corpFxRate
  );

  // A bond the issuer holds itself is a claim on itself: it cancels, so it
  // neither dilutes the other creditors nor takes a share of the pool.
  const bondsNetOfSelfHeld = bonds.map((b) => {
    const selfUnits = selfHeldBondUnits(b);
    return selfUnits > 0
      ? { ...b, totalIssued: Math.max(0, b.totalIssued - selfUnits * BOND_UNIT_FACE_VALUE) }
      : b;
  });
  const dissolvePreview = previewDissolveSettlement(
    refreshedCorporation,
    sectorNpv,
    bondsNetOfSelfHeld,
    liquidCapitalAnchor,
    fxByCurrency,
    {
      plantsEnabled,
      sectorBookAnchor,
      sectorSalvageUsedAnchor: corpLiquidCapitalToAnchor(salvageUsed, corporation, corpFxRate),
      defaultRecoveryMult,
    }
  );
  const { bondRecoveryPool, shareholderPool, totalBondClaims } = dissolvePreview;

  // Fetch names for character, imperial, and corporate equity shareholders.
  const regularShareholderIds = (refreshedCorporation.shareholders ?? [])
    .map((s) => s.characterId)
    .filter((id): id is ObjectId => id !== undefined);
  const imperialShareholderIds = (refreshedCorporation.shareholders ?? [])
    .map((s) => s.imperialCharacterId)
    .filter((id): id is ObjectId => id !== undefined);
  const corpShareholderIds = (refreshedCorporation.shareholders ?? [])
    .map((s) => s.corporationId)
    .filter((id): id is ObjectId => id !== undefined);

  const [shareholderChars, imperialShareholderChars, corpShareholderDocs] = await Promise.all([
    regularShareholderIds.length > 0
      ? charactersCollection(db)
          .find({ _id: { $in: regularShareholderIds } }, { projection: { _id: 1, name: 1 } })
          .toArray()
      : [],
    imperialShareholderIds.length > 0
      ? imperialCharactersCollection(db)
          .find({ _id: { $in: imperialShareholderIds } }, { projection: { _id: 1, name: 1 } })
          .toArray()
      : [],
    corpShareholderIds.length > 0
      ? corporationsCollection(db)
          .find(
            { _id: { $in: corpShareholderIds } },
            { projection: { _id: 1, name: 1, liquidCurrencyCode: 1, countryId: 1 } }
          )
          .toArray()
      : [],
  ]);

  const nameById = new Map<string, string>([
    ...shareholderChars.map((c) => [c._id.toString(), c.name] as const),
    ...imperialShareholderChars.map((c) => [c._id.toString(), c.name] as const),
    ...corpShareholderDocs.map((c) => [c._id.toString(), c.name] as const),
  ]);
  const corpShareholderById = new Map(corpShareholderDocs.map((c) => [c._id.toString(), c]));
  const allocation = allocateShareholderPool(refreshedCorporation, shareholderPool, nameById);
  const shareholderRows = allocation.characterRows;
  // Ratio is unitless (₳ / ₳ post-A5 fix). Each bond's per-unit face value is
  // denominated in its own `currencyCode` (LOCAL), so convert face to ₳ before
  // multiplying — otherwise `pay` lands in bond-local and the downstream
  // `anchorToLocal(pay, holder.home)` would treat bond-local as ₳, producing
  // ~(bondFxRate × holderFxRate)× over-payment. For a US holder of a defaulted
  // JP corp's bonds that is ~104× the intended payout.
  const claimWeights = bonds.flatMap((bond) => {
    const rate = bond.currencyCode ? fxByCurrency.get(bond.currencyCode) : 1;
    return [
      ...bond.holders.map((holder) =>
        holder.corporationId?.toString() === refreshedCorporation._id.toString()
          ? 0
          : corpCapitalToAnchor(
              holder.units * BOND_UNIT_FACE_VALUE,
              bond.currencyCode,
              rate ?? Number.NaN
            )
      ),
      corpCapitalToAnchor(
        (bond.publicFloat ?? 0) * BOND_UNIT_FACE_VALUE,
        bond.currencyCode,
        rate ?? Number.NaN
      ),
    ];
  });
  const creditorPayouts = conservedAllocation(bondRecoveryPool, claimWeights);
  let payoutIndex = 0;

  const charBondPay = new Map<string, number>();
  const imperialBondPay = new Map<string, number>();
  const corpBondPay = new Map<string, number>();
  const institutionalBondPay = emptyInstitutionalBondPayouts();

  for (const bond of bonds) {
    assertNoBankTreasuryHolders([bond]);
    for (const h of bond.holders) {
      const pay = creditorPayouts[payoutIndex++];
      if (pay <= 0) continue;
      if (addInstitutionalBondPayout(institutionalBondPay, h, pay)) continue;
      if (h.characterId) {
        const k = h.characterId.toString();
        charBondPay.set(k, (charBondPay.get(k) ?? 0) + pay);
      } else if (h.imperialCharacterId) {
        const k = h.imperialCharacterId.toString();
        imperialBondPay.set(k, (imperialBondPay.get(k) ?? 0) + pay);
      } else if (
        h.corporationId &&
        h.corporationId.toString() !== refreshedCorporation._id.toString()
      ) {
        const k = h.corporationId.toString();
        corpBondPay.set(k, (corpBondPay.get(k) ?? 0) + pay);
      } else {
        throw new Error("Bondholder payment account is missing");
      }
    }
    // The market pool is a creditor like any other for the units it holds.
    // `totalBondClaims` already counts them (it sums `totalIssued`), so this
    // share of the recovery pool was being burned before.
    const poolPayAnchor = creditorPayouts[payoutIndex++];
    if (bond.publicFloat > 0) {
      if (poolPayAnchor > 0) {
        await creditBondPool(
          db,
          bondPoolCurrency(bond),
          poolPayAnchor *
            requireCurrencyRate(bondPoolCurrency(bond), fxByCurrency.get(bondPoolCurrency(bond))),
          "recoveriesIn",
          now,
          { exactAmount: true }
        );
      }
    }
  }

  const charSharePay = new Map<string, number>();
  const imperialSharePay = new Map<string, number>();
  for (const row of shareholderRows) {
    if (row.payout > 0) {
      if (row.isImperial) {
        imperialSharePay.set(row.characterId, row.payout);
      } else {
        charSharePay.set(row.characterId, row.payout);
      }
    }
  }

  const charAll = new Set<string>([...charBondPay.keys(), ...charSharePay.keys()]);
  const imperialAll = new Set<string>([...imperialBondPay.keys(), ...imperialSharePay.keys()]);

  // Payouts are now truly ₳-denominated: ratio is unitless; each bond's face
  // is anchor-normalized per-bond via its own `currencyCode` in the loop above.
  // Pre-forex characters hold a single ₳ `cashOnHand` balance — raw amount is
  // correct. Post-forex characters hold per-currency `currencyBalances.personal.<code>`
  // denominated in local currency — convert ₳ → holder's home currency before $inc,
  // mirroring the corp-to-corp creditor path below (anchorToCorpLiquidCapital).
  const anchorToLocal = (amtAnchor: number, currency: string): number => {
    return amtAnchor * requireCurrencyRate(currency, fxByCurrency.get(currency as CurrencyCode));
  };

  // Batch one bond_dissolution_payout tx per bondholder and one
  // corp_dissolution_distribution tx per shareholder, keyed by counterparty
  // back at the defaulting corp so admin queries can pair the two sides.
  const dissolutionTxEntries: Omit<FinancialTxLogEntry, "_id" | "expiresAt" | "flagged">[] = [];

  if (charAll.size > 0) {
    const charIds = [...charAll].map((id) => new ObjectId(id));
    const charDocs = await charactersCollection(db)
      .find({ _id: { $in: charIds } })
      .project<Pick<Character, "_id" | "countryId">>({ _id: 1, countryId: 1 })
      .toArray();
    const charCurrencyMap = new Map(
      charDocs.map((c) => [c._id.toString(), getHomeCurrency(c as Character)])
    );

    const charOps = [...charAll].map((charIdStr) => {
      const bondPayAnchor = charBondPay.get(charIdStr) ?? 0;
      const sharePayAnchor = charSharePay.get(charIdStr) ?? 0;
      const amtAnchor = bondPayAnchor + sharePayAnchor;
      const currency = forexEnabled ? (charCurrencyMap.get(charIdStr) ?? "USD") : "USD";
      // Only convert for post-forex holders — pre-forex still credits ₳ `cashOnHand`.
      const amt = forexEnabled ? anchorToLocal(amtAnchor, currency) : amtAnchor;

      if (bondPayAnchor > 0) {
        const bondPayLocal = forexEnabled ? anchorToLocal(bondPayAnchor, currency) : bondPayAnchor;
        dissolutionTxEntries.push({
          type: "bond_dissolution_payout",
          turn: currentTurn,
          createdAt: now,
          subjectType: "character",
          subjectId: new ObjectId(charIdStr),
          subjectName: nameById.get(charIdStr) ?? "(holder)",
          amount: Math.round(bondPayLocal * 100) / 100,
          currencyCode: currency,
          counterpartyType: "corporation",
          counterpartyId: refreshedCorporation._id,
          counterpartyName: refreshedCorporation.name,
          meta: { side: "bondholder", bondPayAnchor: Math.round(bondPayAnchor * 100) / 100 },
        });
      }
      if (sharePayAnchor > 0) {
        const sharePayLocal = forexEnabled
          ? anchorToLocal(sharePayAnchor, currency)
          : sharePayAnchor;
        dissolutionTxEntries.push({
          type: "corp_dissolution_distribution",
          turn: currentTurn,
          createdAt: now,
          subjectType: "character",
          subjectId: new ObjectId(charIdStr),
          subjectName: nameById.get(charIdStr) ?? "(holder)",
          amount: Math.round(sharePayLocal * 100) / 100,
          currencyCode: currency,
          counterpartyType: "corporation",
          counterpartyId: refreshedCorporation._id,
          counterpartyName: refreshedCorporation.name,
          meta: { side: "shareholder", sharePayAnchor: Math.round(sharePayAnchor * 100) / 100 },
        });
      }

      return {
        updateOne: {
          filter: { _id: new ObjectId(charIdStr) },
          update: {
            $inc: buildPersonalBalanceInc(amt, currency, forexEnabled),
            $set: { updatedAt: now },
          },
        },
      };
    });
    await applySettlementPayouts(charactersCollection(db), charOps);
  }

  // Merge imperial bond + share payouts and write to imperialCharacters
  if (imperialAll.size > 0) {
    const imperialIds = [...imperialAll].map((id) => new ObjectId(id));
    const imperialDocs = await imperialCharactersCollection(db)
      .find({ _id: { $in: imperialIds } })
      .project<Pick<ImperialCharacter, "_id" | "countryId">>({ _id: 1, countryId: 1 })
      .toArray();
    const imperialCurrencyMap = new Map(
      imperialDocs.map((c) => [c._id.toString(), getHomeCurrency(c as ImperialCharacter)])
    );

    const imperialOps = [...imperialAll].map((imperialIdStr) => {
      const bondPayAnchor = imperialBondPay.get(imperialIdStr) ?? 0;
      const sharePayAnchor = imperialSharePay.get(imperialIdStr) ?? 0;
      const amtAnchor = bondPayAnchor + sharePayAnchor;
      const currency = forexEnabled ? (imperialCurrencyMap.get(imperialIdStr) ?? "USD") : "USD";
      const amt = forexEnabled ? anchorToLocal(amtAnchor, currency) : amtAnchor;

      if (bondPayAnchor > 0) {
        const bondPayLocal = forexEnabled ? anchorToLocal(bondPayAnchor, currency) : bondPayAnchor;
        dissolutionTxEntries.push({
          type: "bond_dissolution_payout",
          turn: currentTurn,
          createdAt: now,
          subjectType: "character",
          subjectId: new ObjectId(imperialIdStr),
          subjectName: nameById.get(imperialIdStr) ?? "(imperial holder)",
          amount: Math.round(bondPayLocal * 100) / 100,
          currencyCode: currency,
          counterpartyType: "corporation",
          counterpartyId: refreshedCorporation._id,
          counterpartyName: refreshedCorporation.name,
          meta: {
            side: "bondholder",
            imperial: true,
            bondPayAnchor: Math.round(bondPayAnchor * 100) / 100,
          },
        });
      }
      if (sharePayAnchor > 0) {
        const sharePayLocal = forexEnabled
          ? anchorToLocal(sharePayAnchor, currency)
          : sharePayAnchor;
        dissolutionTxEntries.push({
          type: "corp_dissolution_distribution",
          turn: currentTurn,
          createdAt: now,
          subjectType: "character",
          subjectId: new ObjectId(imperialIdStr),
          subjectName: nameById.get(imperialIdStr) ?? "(imperial holder)",
          amount: Math.round(sharePayLocal * 100) / 100,
          currencyCode: currency,
          counterpartyType: "corporation",
          counterpartyId: refreshedCorporation._id,
          counterpartyName: refreshedCorporation.name,
          meta: {
            side: "shareholder",
            imperial: true,
            sharePayAnchor: Math.round(sharePayAnchor * 100) / 100,
          },
        });
      }

      return {
        updateOne: {
          filter: { _id: new ObjectId(imperialIdStr) },
          update: {
            $inc: buildPersonalBalanceInc(amt, currency, forexEnabled),
            $set: { updatedAt: now },
          },
        },
      };
    });
    await applySettlementPayouts(imperialCharactersCollection<Document>(db), imperialOps);
  }

  if (corpBondPay.size > 0) {
    const creditorIds = [...corpBondPay.keys()].map((id) => new ObjectId(id));
    const creditorDocs = await corporationsCollection(db)
      .find({ _id: { $in: creditorIds } }, { projection: SETTLEMENT_HISTORY_EXCLUDED })
      .toArray();
    const creditorMap = new Map(creditorDocs.map((c) => [c._id.toString(), c]));
    const corpOps = [...corpBondPay.entries()].map(([corpIdStr, amt]) => {
      const creditor = creditorMap.get(corpIdStr);
      const fxRate = fxRateForCorpFromMap(creditor ?? {}, fxByCurrency);
      const amtInCapital = anchorToCorpLiquidCapital(amt, creditor ?? {}, fxRate);

      // bond_dissolution_payout for corp creditors. Currency is the
      // creditor corp's home currency (matches the liquidCapital write).
      const creditorCurrency = (creditor?.liquidCurrencyCode ??
        COUNTRY_CURRENCY_MAP[creditor?.countryId as keyof typeof COUNTRY_CURRENCY_MAP] ??
        "USD") as CurrencyCode;
      dissolutionTxEntries.push({
        type: "bond_dissolution_payout",
        turn: currentTurn,
        createdAt: now,
        subjectType: "corporation",
        subjectId: new ObjectId(corpIdStr),
        subjectName: creditor?.name ?? "(creditor corp)",
        amount: Math.round(amtInCapital * 100) / 100,
        currencyCode: creditorCurrency,
        counterpartyType: "corporation",
        counterpartyId: refreshedCorporation._id,
        counterpartyName: refreshedCorporation.name,
        meta: {
          side: "bondholder",
          bondPayAnchor: Math.round(amt * 100) / 100,
        },
      });

      return {
        updateOne: {
          filter: { _id: new ObjectId(corpIdStr) },
          update: {
            $inc: { liquidCapital: amtInCapital },
            $set: { updatedAt: now },
          },
        },
      };
    });
    await applySettlementPayouts(corporationsCollection(db), corpOps);
  }

  dissolutionTxEntries.push(
    ...(await payInstitutionalBondHolders(db, institutionalBondPay, {
      turn: currentTurn,
      now,
      source: "default_dissolution_payout",
      issuerId: refreshedCorporation._id,
      issuerName: refreshedCorporation.name,
      txType: "bond_dissolution_payout",
    }))
  );

  // Pro-rata payout to corporate equity shareholders, whose share of the pool
  // was previously dropped (skipped in allocation while still counted in the denominator).
  if (allocation.corporationRows.length > 0) {
    const equityOps = allocation.corporationRows
      .filter((row) => row.payout > 0)
      .map((row) => {
        const creditor = corpShareholderById.get(row.corporationId);
        const creditorCurrency = (creditor?.liquidCurrencyCode ??
          COUNTRY_CURRENCY_MAP[creditor?.countryId as keyof typeof COUNTRY_CURRENCY_MAP] ??
          "USD") as CurrencyCode;
        const creditorFxRate = requireCurrencyRate(
          creditorCurrency,
          fxByCurrency.get(creditorCurrency)
        );
        const amtInCapital = anchorToCorpLiquidCapital(row.payout, creditor ?? {}, creditorFxRate);

        dissolutionTxEntries.push({
          type: "corp_dissolution_distribution",
          turn: currentTurn,
          createdAt: now,
          subjectType: "corporation",
          subjectId: new ObjectId(row.corporationId),
          subjectName: row.name,
          amount: Math.round(amtInCapital * 100) / 100,
          currencyCode: creditorCurrency,
          counterpartyType: "corporation",
          counterpartyId: refreshedCorporation._id,
          counterpartyName: refreshedCorporation.name,
          meta: {
            side: "shareholder",
            sharePayAnchor: Math.round(row.payout * 100) / 100,
          },
        });

        return {
          updateOne: {
            filter: { _id: new ObjectId(row.corporationId) },
            update: {
              $inc: { liquidCapital: amtInCapital },
              $set: { updatedAt: now },
            },
          },
        };
      });
    if (equityOps.length > 0) {
      await applySettlementPayouts(corporationsCollection(db), equityOps);
    }
  }

  // fix: publicFloat slice escheats to the country's central bank
  // reserve. Pre-fix, this allocation was silently destroyed.
  if (allocation.publicFloatRow && allocation.publicFloatRow.payout > 0) {
    const cbId = getBankId(refreshedCorporation.countryId);
    const floatCurrency =
      COUNTRY_CURRENCY_MAP[refreshedCorporation.countryId as keyof typeof COUNTRY_CURRENCY_MAP] ??
      "USD";
    const floatRate = requireCurrencyRate(floatCurrency, fxByCurrency.get(floatCurrency));
    const floatLocal = writeGovBudgetLocal(
      allocation.publicFloatRow.payout,
      floatCurrency,
      floatRate
    );
    await applySettlementPayouts(centralBanksCollection(db), [
      {
        updateOne: {
          filter: { _id: cbId },
          update: { $inc: { reserveBalance: floatLocal }, $set: { updatedAt: now } },
        },
      },
    ]);

    dissolutionTxEntries.push({
      type: "corp_dissolution_distribution",
      turn: currentTurn,
      createdAt: now,
      subjectType: "government",
      countryId: refreshedCorporation.countryId,
      subjectName: `${cbId} central bank reserve`,
      amount: Math.round(floatLocal * 100) / 100,
      currencyCode: floatCurrency,
      counterpartyType: "corporation",
      counterpartyId: refreshedCorporation._id,
      counterpartyName: refreshedCorporation.name,
      meta: {
        side: "publicFloat",
        treasuryCashMovement: false,
        sharePayAnchor: Math.round(allocation.publicFloatRow.payout * 100) / 100,
        floatShares: allocation.publicFloatRow.shares,
        centralBankId: cbId,
      },
    });
  }

  // Index funds are a shareholder bucket: pay the fund its pool slice and
  // drop its holding, matching the dissolve and nationalization flows.
  // Otherwise the corp is deleted with dangling fund holdings left behind.
  if (allocation.fundRows.length > 0) {
    // Book each fund credit with the same corp_dissolution_distribution type
    // as other shareholder buckets so the shadow ledger sees a two-sided transfer.
    const { txEntries: fundTxEntries } = await payFundShareholderRows(
      db,
      allocation.fundRows,
      refreshedCorporation._id,
      now,
      {
        ledger: {
          turn: currentTurn,
          txType: "corp_dissolution_distribution",
          counterpartyId: refreshedCorporation._id,
          counterpartyName: refreshedCorporation.name,
        },
      }
    );
    dissolutionTxEntries.push(...fundTxEntries);
  }
  await payNppShareholderRows(db, allocation.nppRows, now);

  // Emit the bond_default tx (subject side) BEFORE deleting the corp doc so
  // admin queries still resolve counterparty; recipient rows already carry
  // _id + name. Amount is gross bondRecoveryPool in the corp's home currency.
  // Only emitted when the corp actually had bonds: this executor is also the
  // generic insolvency wind-down, and a bond-less dissolution has no default
  // event. Real defaults log once (corp is deleted here, cannot re-emit),
  // including 100%-haircut defaults with a zero pool but non-zero claims.
  const corpHomeCurrency = (refreshedCorporation.liquidCurrencyCode ??
    COUNTRY_CURRENCY_MAP[refreshedCorporation.countryId as keyof typeof COUNTRY_CURRENCY_MAP] ??
    "USD") as CurrencyCode;
  const bondPoolInCorpCapital = anchorToCorpLiquidCapital(
    bondRecoveryPool,
    refreshedCorporation,
    corpFxRate
  );
  const totalCharShareAnchor = [...charAll].reduce(
    (s, id) => s + (charBondPay.get(id) ?? 0) + (charSharePay.get(id) ?? 0),
    0
  );
  const totalCorpShareAnchor = allocation.corporationRows.reduce((s, r) => s + r.payout, 0);
  const totalFloatShareAnchor = allocation.publicFloatRow?.payout ?? 0;
  const totalSharePayoutAnchor =
    totalCharShareAnchor + totalCorpShareAnchor + totalFloatShareAnchor;

  if (bonds.length > 0) {
    dissolutionTxEntries.push({
      type: "bond_default",
      turn: currentTurn,
      createdAt: now,
      subjectType: "corporation",
      subjectId: refreshedCorporation._id,
      subjectName: refreshedCorporation.name,
      amount: -Math.round(bondPoolInCorpCapital * 100) / 100,
      currencyCode: corpHomeCurrency,
      counterpartyType: "system",
      counterpartyName: "Bond default settlement",
      meta: {
        bondRecoveryPoolAnchor: Math.round(bondRecoveryPool * 100) / 100,
        ledgerOwnedBySettlement: true,
        shareholderPoolAnchor: Math.round(shareholderPool * 100) / 100,
        totalBondClaimsAnchor: Math.round(totalBondClaims * 100) / 100,
        totalPayoutToPeopleAnchor: Math.round(totalCharShareAnchor * 100) / 100,
        totalCorpShareAnchor: Math.round(totalCorpShareAnchor * 100) / 100,
        totalFloatShareAnchor: Math.round(totalFloatShareAnchor * 100) / 100,
        totalSharePayoutAnchor: Math.round(totalSharePayoutAnchor * 100) / 100,
      },
    });
  }

  if (dissolutionTxEntries.length > 0) {
    const thresholds = await loadTxThresholds(db);
    // The transaction batch also emits the shadow-ledger rows. Await it so the
    // end-of-turn snapshot and reconciler cannot race ahead of a dissolution
    // that has already changed and deleted authoritative balance accounts.
    await emitTxBulk(db, dissolutionTxEntries, thresholds);
  }

  const bondIds = bonds.map((b) => b._id);
  if (bondIds.length > 0) {
    await bondHistoryCollection<Document>(db).deleteMany({ bondId: { $in: bondIds } });
  }

  // NPP successors take the sectors over so their plants keep producing; only
  // what they cannot take stops producing.
  const disposal = await disposeLeavingSectors(db, refreshedCorporation, sectors, now);
  await bondsCollection(db).deleteMany({ corporationId: refreshedCorporation._id });
  await releaseCorporationHeldSharesToFloat(db, refreshedCorporation._id, now);

  // A zero-pool wind-down pays funds nothing, so payFundShareholderRows never
  // pulled their holdings. Drop them now instead of leaving a stale mark in
  // NAV until each fund's next constituent rebalance.
  await writeOffFundHoldingsInDissolvedCorporation(db, refreshedCorporation._id, now);

  // Stamp tx history before deleting the corp so the bond_default +
  // bond_dissolution_payout rows emitted earlier in this function still
  // resolve a non-orphaned subjectId on admin forensic queries.
  await stampSubjectDeleted(db, refreshedCorporation._id, {
    sequentialId: refreshedCorporation.sequentialId,
    deletedAt: now,
  });

  const retiredCurrency = resolveCorpLiquidCurrencyCode(refreshedCorporation) ?? "USD";
  await retireDissolvedCorporationCash(db, {
    corporation: refreshedCorporation._id.toHexString(),
    currency: retiredCurrency,
    rate: requireCurrencyRate(retiredCurrency, fxByCurrency.get(retiredCurrency)),
    liquidCapital: remainingCash,
    pendingOperatingCash: refreshedCorporation.pendingOperatingCash ?? 0,
    assetLiquidationCredit: assetLiquidationInc + salvageUsed,
    turn: currentTurn,
    now,
  });
  await corporationsCollection(db).deleteOne({ _id: refreshedCorporation._id });
  await recordCorporationExit(db, refreshedCorporation, {
    reason:
      options.exitReason ?? (options.requireDefaultedBonds ? "bond_default" : "forced_liquidation"),
    successorIds: disposal.recipientIds,
    turn: currentTurn,
    now,
    cooldownExempt: options.cooldownExempt,
  });

  const totalPayoutToPeople = [...charAll].reduce(
    (s, id) => s + (charBondPay.get(id) ?? 0) + (charSharePay.get(id) ?? 0),
    0
  );

  await afterCommit(db, () =>
    logWireEvent(
      "corporation_dissolved",
      wireHeadlineCorpDissolved(refreshedCorporation.name, Math.round(totalPayoutToPeople))
    )
  );

  return {
    bondRecoveryPool,
    shareholderPool,
    shareholderPayouts: shareholderRows,
    corporateShareholderPayouts: allocation.corporationRows,
    publicFloatPayout: allocation.publicFloatRow,
    totalPayoutToPeople,
  };
}
