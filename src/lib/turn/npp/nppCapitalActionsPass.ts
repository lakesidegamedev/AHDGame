/**
 * Bounded post-decision pass for NPP corporate capital actions:
 *  - working-capital bank loans (via `originateLoan`);
 *  - ordinary corporate bond issues (funded from bond market pool);
 *  - acquiring listed sectors on the secondary market (M&A);
 *  - share buybacks (into equity market pool) and parent-safe share issuance.
 *
 * All reads are batched upfront with strict projections, all caps are small
 * constants per turn, and every money leg conserves cash through the existing
 * bank/pool/atomic-cash primitives.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import type { CorporateSector, Corporation, TxThresholds } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getLogisticsSupportedSectorCount } from "@/lib/constants/corporations";
import {
  BOND_ISSUANCE_COOLDOWN_TURNS,
  MAX_BOND_ISSUANCE_FRACTION,
  calculateCreditScore,
  getBondCouponRate,
} from "@/lib/constants/bonds";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import {
  corporateOwnershipRows,
  getControllingCorporateParent,
} from "@/lib/corporations/corporateOwnership";
import { glutStaggerEligible, glutStaggerFilter } from "@/lib/turn/npp/cohort";
import { operatorPermissionsFor } from "@/lib/turn/npp/operatorPermissions";
import { operatorMay } from "@/lib/corporations/rules/operatorPolicy";
import { getNppCashFloorAnchor } from "@/lib/turn/npp/nppCashReserve";
import {
  anchorToCorpCapital,
  corpCapitalToAnchor,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { atomicallyDebitCorpLiquidCapital } from "@/lib/financialTxLog/atomicCashGuard";
import { emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { changeSba } from "@/lib/banking/sbaLine";
import { originateLoan } from "@/lib/banking/lending";
import { isNamedLendingCharter } from "@/lib/banking/charterKinds";
import { debitBondPoolGated, refundBondPoolDebit } from "@/lib/bonds/marketPool";
import { creditEquityPoolsBatch, equityPoolCurrency } from "@/lib/equities/marketPool";
import {
  prepareEquityPrimaryPlacement,
  refundPreparedEquityPlacement,
} from "@/lib/equities/primaryMarket";
import { resolveShareExecutionPrice } from "@/lib/corporations/marketExecution";
import { buildPrimeRateByCountry } from "@/lib/centralBank/helpers";
import { hasProtectedConstructionProperty } from "@/lib/corporations/securedConstructionProperty";
import { ceoCompetenceProfile } from "@/lib/corporations/rules/ceoCompetence";
import {
  selectNppListedSectorPurchase,
  selectNppOrdinaryBondIssue,
  selectNppShareBuyback,
  selectNppShareIssuance,
  selectNppWorkingCapitalLoan,
  type ListedSectorCandidate,
} from "@/lib/turn/npp/rules/nppCapitalActions";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { equityMarketPoolsCollection } from "@/lib/db/repositories/equityMarketPools";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationVotesCollection } from "@/lib/db/repositories/corporationVotes";

const MAX_WORKING_CAPITAL_LOANS_PER_TURN = 6;
const MAX_ORDINARY_BONDS_PER_TURN = 4;
const MAX_SECTOR_ACQUISITIONS_PER_TURN = 4;
const MAX_SHARE_BUYBACKS_PER_TURN = 6;
const MAX_SHARE_ISSUES_PER_TURN = 4;
const SHARE_ISSUANCE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export interface NppCapitalActionsResult {
  workingCapitalLoans: number;
  ordinaryBonds: number;
  sectorAcquisitions: number;
  shareBuybacks: number;
  shareIssues: number;
}

export async function processNppCapitalActions(
  db: Db,
  turn: number,
  now: Date,
  references?: {
    exchangeRates?: ReadonlyMap<CurrencyCode, number>;
    thresholds?: TxThresholds;
  }
): Promise<NppCapitalActionsResult> {
  const result: NppCapitalActionsResult = {
    workingCapitalLoans: 0,
    ordinaryBonds: 0,
    sectorAcquisitions: 0,
    shareBuybacks: 0,
    shareIssues: 0,
  };

  let attempts = 0;
  const allNppCorps = await corporationsCollection(db)
    .find(
      { ceoType: "npp", suspended: { $ne: true }, ...glutStaggerFilter(turn) },
      {
        projection: {
          name: 1,
          type: 1,
          secondaryType: 1,
          countryId: 1,
          countryOwnerId: 1,
          ownershipState: 1,
          ceoType: 1,
          ceoId: 1,
          ceoPay: 1,
          caretakerCeo: 1,
          operatorPolicy: 1,
          groupDirection: 1,
          subsidiaryFormalizedAtTurn: 1,
          parentCorporationId: 1,
          nppStrategy: 1,
          liquidCapital: 1,
          liquidCurrencyCode: 1,
          logisticsStrength: 1,
          earningsHistory: 1,
          sharePrice: 1,
          totalShares: 1,
          publicFloat: 1,
          isPrivate: 1,
          corporateShareholders: 1,
          reservedCorporateHoldings: 1,
          pendingShareIssuance: 1,
          lastShareIssuanceAt: 1,
          financialDistressSinceTurn: 1,
          nppInsolventSinceTurn: 1,
          operatingCashArrearsByCurrency: 1,
          federalTaxArrearsAnchorByCountry: 1,
          imfBailoutActive: 1,
          bankCharter: 1,
        },
      }
    )
    .toArray();
  const cohortCorps = allNppCorps.filter(
    (c) =>
      !isStateOwned(c) &&
      c.caretakerCeo?.mandate !== "passive" &&
      glutStaggerEligible(c._id.toString(), turn) &&
      Boolean(resolveCorpLiquidCurrencyCode(c))
  );
  if (cohortCorps.length === 0) return result;

  const cohortIds = cohortCorps.map((c) => c._id);
  const [
    cohortSectors,
    listedSectors,
    existingBonds,
    bondPools,
    equityPools,
    lenderBanks,
    centralBanks,
    openVotes,
  ] = await Promise.all([
    corporateSectorsCollection(db)
      .find(
        { corporationId: { $in: cohortIds } },
        {
          projection: {
            corporationId: 1,
            stateId: 1,
            countryId: 1,
            sectorType: 1,
            capitalStock: 1,
            capacityBookAnchor: 1,
          },
        }
      )
      .toArray(),
    corporateSectorsCollection(db)
      .find(
        { forSale: { $ne: null }, "forSale.foreclosed": { $ne: true } },
        {
          projection: {
            _id: 1,
            corporationId: 1,
            stateId: 1,
            countryId: 1,
            sectorType: 1,
            capitalStock: 1,
            capacityBookAnchor: 1,
            profitMargin: 1,
            forSale: 1,
            constructionFinancing: 1,
            constructionPropertyTransition: 1,
          },
        }
      )
      .limit(200)
      .toArray(),
    bondsCollection(db)
      .find(
        { corporationId: { $in: cohortIds } },
        {
          projection: {
            corporationId: 1,
            matured: 1,
            defaulted: 1,
            totalIssued: 1,
            couponRate: 1,
            issuedAtTurn: 1,
          },
        }
      )
      .toArray(),
    bondMarketPoolsCollection<{ _id: CurrencyCode; cashLocal?: number }>(db)
      .find({}, { projection: { _id: 1, cashLocal: 1 } })
      .toArray(),
    equityMarketPoolsCollection<{ _id: CurrencyCode; cashLocal?: number }>(db)
      .find({}, { projection: { _id: 1, cashLocal: 1 } })
      .toArray(),
    corporationsCollection(db)
      .find(
        {
          "bankCharter.status": "active",
          suspended: { $ne: true },
          liquidCapital: { $gt: 0 },
        },
        {
          projection: {
            _id: 1,
            countryId: 1,
            liquidCurrencyCode: 1,
            liquidCapital: 1,
            bankCharter: 1,
          },
        }
      )
      .limit(80)
      .toArray(),
    centralBanksCollection(db)
      .find({}, { projection: { _id: 1, countryId: 1, primeRate: 1 } })
      .toArray(),
    corporationVotesCollection(db)
      .find(
        { corporationId: { $in: cohortIds }, status: "open" },
        { projection: { corporationId: 1 } }
      )
      .toArray(),
  ]);

  const exchangeRates = references?.exchangeRates ?? new Map<CurrencyCode, number>();
  const rateOf = (currency: CurrencyCode) => {
    const r = exchangeRates.get(currency);
    return r && r > 0 ? r : 1;
  };
  const floorAnchor = getNppCashFloorAnchor(undefined, 1);
  const primeByCountry = buildPrimeRateByCountry(centralBanks);
  const openVoteCorpIds = new Set(openVotes.map((v) => v.corporationId.toString()));

  const sectorsByCorp = new Map<string, CorporateSector[]>();
  for (const s of cohortSectors) {
    const key = s.corporationId.toString();
    const list = sectorsByCorp.get(key) ?? [];
    list.push(s);
    sectorsByCorp.set(key, list);
  }

  const bondsByCorp = new Map<
    string,
    { activeDebtLocal: number; perTurnInterestLocal: number; lastIssuedTurn: number }
  >();
  for (const b of existingBonds) {
    if (!b.corporationId) continue;
    const key = b.corporationId.toString();
    const row = bondsByCorp.get(key) ?? {
      activeDebtLocal: 0,
      perTurnInterestLocal: 0,
      lastIssuedTurn: -Infinity,
    };
    if ((b.issuedAtTurn ?? -Infinity) > row.lastIssuedTurn) {
      row.lastIssuedTurn = b.issuedAtTurn ?? -Infinity;
    }
    if (!b.matured && !b.defaulted) {
      row.activeDebtLocal += Math.max(0, b.totalIssued ?? 0);
      row.perTurnInterestLocal += ((b.totalIssued ?? 0) * ((b.couponRate ?? 0) / 100)) / 48;
    }
    bondsByCorp.set(key, row);
  }

  const bondPoolCash = new Map<CurrencyCode, number>(
    bondPools.map((p) => [p._id, Math.max(0, p.cashLocal ?? 0)])
  );
  const equityPoolCash = new Map<CurrencyCode, number>(
    equityPools.map((p) => [p._id, Math.max(0, p.cashLocal ?? 0)])
  );

  // Index lending banks by currency (largest liquid reserves first).
  const banksByCurrency = new Map<CurrencyCode, Corporation[]>();
  for (const bank of lenderBanks) {
    if (!isNamedLendingCharter(bank.bankCharter)) continue;
    const cur = resolveCorpLiquidCurrencyCode(bank);
    if (!cur) continue;
    const list = banksByCurrency.get(cur) ?? [];
    list.push(bank);
    banksByCurrency.set(cur, list);
  }
  for (const list of banksByCurrency.values()) {
    list.sort(
      (a, b) =>
        (a.bankCharter?.lendingOffset ?? 0) - (b.bankCharter?.lendingOffset ?? 0) ||
        (b.liquidCapital ?? 0) - (a.liquidCapital ?? 0)
    );
  }

  // Load seller corporations for listed sectors in one batch (for FX credit & root check).
  const sellerIds = [
    ...new Set(
      listedSectors
        .filter((s) => !hasProtectedConstructionProperty(s) && s.forSale?.priceAnchor)
        .map((s) => s.corporationId.toString())
    ),
  ].map((id) => new ObjectId(id));
  const sellerDocs =
    sellerIds.length > 0
      ? await corporationsCollection(db)
          .find(
            { _id: { $in: sellerIds } },
            {
              projection: {
                _id: 1,
                name: 1,
                countryId: 1,
                countryOwnerId: 1,
                ownershipState: 1,
                liquidCurrencyCode: 1,
                shareholders: 1,
                totalShares: 1,
                superShareMultiplier: 1,
                groupDirection: 1,
              },
            }
          )
          .toArray()
      : [];
  const sellerById = new Map(sellerDocs.map((c) => [c._id.toString(), c]));
  const availableListings: ListedSectorCandidate[] = [];
  const listedSectorDocById = new Map<string, CorporateSector>();
  for (const s of listedSectors) {
    if (hasProtectedConstructionProperty(s) || !s.forSale || !(s.forSale.priceAnchor > 0)) continue;
    const seller = sellerById.get(s.corporationId.toString());
    if (!seller || isStateOwned(seller)) continue;
    const sid = s._id.toString();
    listedSectorDocById.set(sid, s);
    availableListings.push({
      sectorId: sid,
      sellerCorpId: s.corporationId.toString(),
      sellerRootId:
        seller.groupDirection?.rootId ??
        getControllingCorporateParent(seller)?.corporationId.toString(),
      stateId: s.stateId,
      countryId: s.countryId ?? seller.countryId,
      sectorType: s.sectorType,
      priceAnchor: s.forSale.priceAnchor,
      bookValueAnchor: Math.max(s.capacityBookAnchor ?? 0, s.forSale.npvAnchor ?? 0),
      capitalStock: s.capitalStock ?? 0,
      profitMargin: s.profitMargin ?? 0,
      foreclosed: s.forSale.foreclosed,
    });
  }
  const claimedListingIds = new Set<string>();

  const corpBulkOps: AnyBulkWriteOperation<Corporation>[] = [];
  const sectorBulkOps: AnyBulkWriteOperation<CorporateSector>[] = [];
  const newBonds: Bond[] = [];
  const equityPoolCredits: Array<{ currency: CurrencyCode; amountLocal: number }> = [];
  const txEntries: TxInput[] = [];

  for (const corp of cohortCorps) {
    const corpId = corp._id.toString();
    const currencyCode = resolveCorpLiquidCurrencyCode(corp);
    if (!currencyCode) continue;
    const fx = rateOf(currencyCode);
    const cashFloorLocal = anchorToCorpCapital(floorAnchor, currencyCode, fx);
    let cashLocal = corp.liquidCapital ?? 0;
    const operator = operatorPermissionsFor(corp);
    const corpSectors = sectorsByCorp.get(corpId) ?? [];
    const lastDailyEarnings = corp.earningsHistory?.[corp.earningsHistory.length - 1] ?? 0;
    const trailingProfitPerTurn = lastDailyEarnings / TURNS_PER_DAY;
    const distressed =
      cashLocal < 0 ||
      corp.financialDistressSinceTurn != null ||
      corp.nppInsolventSinceTurn != null ||
      corp.imfBailoutActive === true ||
      Object.values(corp.operatingCashArrearsByCurrency ?? {}).some((v) => (v ?? 0) > 0) ||
      Object.values(corp.federalTaxArrearsAnchorByCountry ?? {}).some((v) => (v ?? 0) > 0);
    const debtInfo = bondsByCorp.get(corpId) ?? {
      activeDebtLocal: 0,
      perTurnInterestLocal: 0,
      lastIssuedTurn: -Infinity,
    };
    const bookAssetAnchor = corpSectors.reduce(
      (sum, s) => sum + Math.max(0, s.capacityBookAnchor ?? 0),
      0
    );
    const totalEquityLocal =
      Math.max(0, cashLocal) +
      anchorToCorpCapital(bookAssetAnchor, currencyCode, fx) -
      debtInfo.activeDebtLocal;
    const allowInvestment = corp.groupDirection?.allowInvestment !== false;

    // 1. Working-capital bank loan when profitable but below cash floor.
    if (result.workingCapitalLoans < MAX_WORKING_CAPITAL_LOANS_PER_TURN) {
      const loanPlan = selectNppWorkingCapitalLoan({
        borrowAllowed: operatorMay(operator, "borrow"),
        isStateOwned: false,
        passive: false,
        distressed,
        cashLocal,
        cashFloorLocal,
        trailingProfitPerTurnLocal: trailingProfitPerTurn,
        existingDebtServicePerTurnLocal: debtInfo.perTurnInterestLocal,
      });
      const candidateBank = loanPlan
        ? banksByCurrency
            .get(currencyCode)
            ?.find((b) => !b.bankCharter?.requireApproval && !b._id.equals(corp._id))
        : undefined;
      if (loanPlan && candidateBank && !candidateBank._id.equals(corp._id)) {
        const originated = await originateLoan(
          db,
          candidateBank._id,
          { type: "corporation", id: corp._id },
          loanPlan.principalLocal,
          loanPlan.termTurns
        );
        if (originated.ok && !originated.pending) {
          cashLocal += loanPlan.principalLocal;
          result.workingCapitalLoans += 1;
          continue;
        }
      }
      if (loanPlan && attempts < MAX_WORKING_CAPITAL_LOANS_PER_TURN) {
        attempts++;
        const line = await changeSba(
          db,
          corp._id,
          turn,
          (c) =>
            c.ceoType === "npp" &&
            c.caretakerCeo?.mandate !== "passive" &&
            operatorMay(operatorPermissionsFor(c), "borrow"),
          Math.floor(loanPlan.principalLocal)
        );
        if ("amount" in line) {
          result.workingCapitalLoans++;
          continue;
        }
      }
    }

    // 2. Ordinary corporate bond issuance for expanding, low-leverage firms.
    if (!corp.acquisitionSettlementId && result.ordinaryBonds < MAX_ORDINARY_BONDS_PER_TURN) {
      const poolCash = bondPoolCash.get(currencyCode) ?? 0;
      const maxBondCapacityLocal = Math.max(
        0,
        totalEquityLocal * MAX_BOND_ISSUANCE_FRACTION - debtInfo.activeDebtLocal
      );
      const bondPlan = selectNppOrdinaryBondIssue({
        borrowAllowed: operatorMay(operator, "borrow"),
        allowInvestment,
        isStateOwned: false,
        passive: false,
        distressed,
        strategy: corp.nppStrategy?.id ?? "expand",
        marginPct: corp.nppStrategy?.lastScore ?? 0,
        cashLocal,
        cashFloorLocal,
        totalEquityLocal,
        existingDebtLocal: debtInfo.activeDebtLocal,
        availableBondCapacityLocal: maxBondCapacityLocal,
        poolCashLocal: poolCash,
        cooldownClear: turn - debtInfo.lastIssuedTurn >= BOND_ISSUANCE_COOLDOWN_TURNS,
      });
      if (bondPlan) {
        const debit = await debitBondPoolGated(
          db,
          currencyCode,
          bondPlan.amountLocal,
          "issuanceOut",
          now
        );
        if (debit.ok) {
          const totalUnits = Math.floor(bondPlan.amountLocal / BOND_UNIT_FACE_VALUE);
          if (totalUnits > 0) {
            const actualAmountLocal = totalUnits * BOND_UNIT_FACE_VALUE;
            const refundExcess = bondPlan.amountLocal - actualAmountLocal;
            if (refundExcess > 0) {
              await refundBondPoolDebit(db, currencyCode, refundExcess, "issuanceOut", now);
            }
            const primeRate = primeByCountry.get(corp.countryId) ?? 4;
            const totalDebtAfter = debtInfo.activeDebtLocal + actualAmountLocal;
            const annualIncome = Math.max(0, lastDailyEarnings * 2);
            const annualInterest =
              debtInfo.perTurnInterestLocal * 48 + actualAmountLocal * (primeRate / 100);
            const credit = calculateCreditScore(
              Math.max(0, cashLocal),
              totalDebtAfter,
              annualIncome,
              annualInterest,
              Math.max(1, totalEquityLocal)
            );
            const couponRate = getBondCouponRate(primeRate, credit.rating, bondPlan.maturityTurns);
            const bondId = new ObjectId();
            const bondDoc: Bond = {
              _id: bondId,
              issuerType: "corporation",
              corporationId: corp._id,
              countryId: corp.countryId,
              issuerName: corp.name,
              currencyCode,
              faceValue: BOND_UNIT_FACE_VALUE,
              totalIssued: actualAmountLocal,
              publicFloat: totalUnits,
              couponRate,
              marketPrice: 1,
              maturityTurns: bondPlan.maturityTurns,
              issuedAtTurn: turn,
              maturityTurn: turn + bondPlan.maturityTurns,
              holders: [],
              matured: false,
              defaulted: false,
              defaultedAtTurn: null,
              createdAt: now,
              updatedAt: now,
            };
            newBonds.push(bondDoc);
            corpBulkOps.push({
              updateOne: {
                filter: { _id: corp._id },
                update: { $inc: { liquidCapital: actualAmountLocal }, $set: { updatedAt: now } },
              },
            });
            cashLocal += actualAmountLocal;
            bondPoolCash.set(currencyCode, Math.max(0, poolCash - actualAmountLocal));
            txEntries.push({
              type: "bond_issuance",
              turn,
              createdAt: now,
              subjectType: "corporation",
              subjectId: corp._id,
              subjectName: corp.name,
              amount: actualAmountLocal,
              balanceAfter: cashLocal,
              currencyCode,
              counterpartyType: "system",
              counterpartyName: "Bond market",
              meta: {
                bondId: bondId.toString(),
                couponRate,
                maturityTurns: bondPlan.maturityTurns,
                nppOrdinaryBond: true,
              },
            });
            result.ordinaryBonds += 1;
            continue;
          }
          await refundBondPoolDebit(db, currencyCode, bondPlan.amountLocal, "issuanceOut", now);
        }
      }
    }

    // 3. M&A: acquire a discounted listed sector instead of greenfield building.
    if (result.sectorAcquisitions < MAX_SECTOR_ACQUISITIONS_PER_TURN) {
      const competence = ceoCompetenceProfile(
        corp.ceoPay?.level,
        corp.ceoPay?.alignment,
        corp.operatorPolicy?.compensationTier
      );
      const supported = getLogisticsSupportedSectorCount(corp.logisticsStrength);
      const existingBuckets = new Set(corpSectors.map((s) => `${s.stateId}:${s.sectorType}`));
      const pick = selectNppListedSectorPurchase({
        buyerCorpId: corpId,
        buyerRootId:
          corp.groupDirection?.rootId ??
          getControllingCorporateParent(corp)?.corporationId.toString(),
        buyerCountryId: corp.countryId,
        primaryType: corp.type,
        secondaryType: corp.secondaryType,
        primaryIndustryOnly: corp.groupDirection?.primaryIndustryOnly === true,
        allowedRegions: corp.groupDirection?.regions?.length ? corp.groupDirection.regions : null,
        allowedSectorTypes: operator.sectorTypes,
        allowedCountryIds: operator.countryIds,
        equityAllowed: operatorMay(operator, "equity"),
        foundAllowed: operatorMay(operator, "found"),
        allowInvestment,
        isStateOwned: false,
        passive: false,
        cashAboveFloorAnchor: corpCapitalToAnchor(
          Math.max(0, cashLocal - cashFloorLocal),
          currencyCode,
          fx
        ),
        hasLogisticsSlot: corpSectors.length < supported,
        maxReplacementRatio: competence.mnaMaxReplacementRatio,
        existingBuckets,
        listings: availableListings.filter((l) => !claimedListingIds.has(l.sectorId)),
      });
      if (pick) {
        const sectorDoc = listedSectorDocById.get(pick.sectorId);
        const seller = sellerById.get(pick.sellerCorpId);
        if (sectorDoc && seller) {
          const buyerCostLocal = Math.round(
            anchorToCorpCapital(pick.priceAnchor, currencyCode, fx)
          );
          const sellerCurrency = resolveCorpLiquidCurrencyCode(seller);
          if (
            buyerCostLocal > 0 &&
            sellerCurrency &&
            cashLocal - buyerCostLocal >= cashFloorLocal
          ) {
            const debited = await atomicallyDebitCorpLiquidCapital(db, corp._id, buyerCostLocal);
            if (debited.ok) {
              const claimedSector = await claimListedSectorForNpp(
                db,
                sectorDoc._id,
                seller._id,
                corp._id,
                now
              );
              if (!claimedSector) {
                await refundCorpLiquidCapital(db, corp._id, buyerCostLocal, now);
                continue;
              }
              const sellerProceedsLocal = Math.round(
                anchorToCorpCapital(pick.priceAnchor, sellerCurrency, rateOf(sellerCurrency))
              );
              claimedListingIds.add(pick.sectorId);
              corpBulkOps.push({
                updateOne: {
                  filter: { _id: seller._id },
                  update: {
                    $inc: { liquidCapital: sellerProceedsLocal },
                    $set: { updatedAt: now },
                  },
                },
              });
              cashLocal = debited.newBalance;
              txEntries.push(
                {
                  type: "corp_sector_purchase",
                  turn,
                  createdAt: now,
                  subjectType: "corporation",
                  subjectId: corp._id,
                  subjectName: corp.name,
                  amount: -buyerCostLocal,
                  balanceAfter: cashLocal,
                  currencyCode,
                  counterpartyType: "corporation",
                  counterpartyId: seller._id,
                  counterpartyName: seller.name,
                  meta: { sectorId: pick.sectorId, priceAnchor: pick.priceAnchor, nppMna: true },
                },
                {
                  type: "corp_sector_sale",
                  turn,
                  createdAt: now,
                  subjectType: "corporation",
                  subjectId: seller._id,
                  subjectName: seller.name,
                  amount: sellerProceedsLocal,
                  balanceAfter: sellerProceedsLocal,
                  currencyCode: sellerCurrency,
                  counterpartyType: "corporation",
                  counterpartyId: corp._id,
                  counterpartyName: corp.name,
                  meta: { sectorId: pick.sectorId, priceAnchor: pick.priceAnchor, nppMna: true },
                }
              );
              result.sectorAcquisitions += 1;
              continue;
            }
          }
        }
      }
    }

    // 4. Share buybacks for cash-rich public NPP companies.
    if (result.shareBuybacks < MAX_SHARE_BUYBACKS_PER_TURN) {
      const totalShares = corp.totalShares ?? 0;
      const sharePriceLocal = resolveShareExecutionPrice(corp);
      const bookValuePerShareLocal =
        totalShares > 0 && totalEquityLocal > 0 ? totalEquityLocal / totalShares : 0;
      const buyback = selectNppShareBuyback({
        equityAllowed: operatorMay(operator, "equity"),
        isStateOwned: false,
        isPrivate: corp.isPrivate === true,
        passive: false,
        profitable: lastDailyEarnings > 0,
        cashLocal,
        cashFloorLocal,
        totalShares,
        publicFloat: corp.publicFloat ?? 0,
        sharePriceLocal,
        bookValuePerShareLocal,
      });
      if (buyback) {
        const debited = await atomicallyDebitCorpLiquidCapital(db, corp._id, buyback.costLocal);
        if (debited.ok) {
          const shareUpdated = await claimNppShareBuyback(db, corp._id, buyback.shares, now);
          if (!shareUpdated) {
            await refundCorpLiquidCapital(db, corp._id, buyback.costLocal, now);
            continue;
          }
          equityPoolCredits.push({
            currency: equityPoolCurrency(corp),
            amountLocal: buyback.costLocal,
          });
          cashLocal = debited.newBalance;
          txEntries.push({
            type: "share_buyout_buyback",
            turn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: corp._id,
            subjectName: corp.name,
            amount: -buyback.costLocal,
            balanceAfter: cashLocal,
            currencyCode,
            counterpartyType: "system",
            counterpartyName: "Equity market",
            meta: { shares: buyback.shares, pricePerShare: sharePriceLocal, nppBuyback: true },
          });
          result.shareBuybacks += 1;
          continue;
        }
      }
    }

    // 5. Parent-safe share issuance for non-subsidiary expanding public NPP firms.
    if (result.shareIssues < MAX_SHARE_ISSUES_PER_TURN) {
      const totalShares = corp.totalShares ?? 0;
      const maxCorpFraction = maxCorporateHolderFraction(corp, totalShares);
      const eqCurrency = equityPoolCurrency(corp);
      const poolCash = equityPoolCash.get(eqCurrency) ?? 0;
      const sharePriceLocal = resolveShareExecutionPrice(corp);
      const lastIssuedMs = corp.lastShareIssuance?.getTime() ?? 0;
      const issuePlan = selectNppShareIssuance({
        equityAllowed: operatorMay(operator, "equity"),
        allowInvestment,
        isStateOwned: false,
        isPrivate: corp.isPrivate === true,
        isFormalizedSubsidiary: corp.subsidiaryFormalizedAtTurn != null,
        maxCorporateHolderShareFraction: maxCorpFraction,
        passive: false,
        distressed,
        hasOpenVoteOrPendingIssuance:
          openVoteCorpIds.has(corpId) || (corp.pendingShareIssuance?.remainingShares ?? 0) > 0,
        cooldownClear: now.getTime() - lastIssuedMs >= SHARE_ISSUANCE_COOLDOWN_MS,
        strategy: corp.nppStrategy?.id ?? "expand",
        profitable: lastDailyEarnings > 0,
        marginPct: corp.nppStrategy?.lastScore ?? 0,
        cashLocal,
        cashFloorLocal,
        totalShares,
        sharePriceLocal,
        poolCashLocal: poolCash,
      });
      if (issuePlan) {
        const placement = await prepareEquityPrimaryPlacement(
          db,
          corp,
          issuePlan.newShares,
          sharePriceLocal,
          now,
          { turn }
        );
        if (placement.poolActive && placement.placedShares > 0 && placement.paidLocal > 0) {
          const placedShares = placement.placedShares;
          const paidLocal = placement.paidLocal;
          const issued = await applyNppShareIssuance(db, corp._id, placedShares, paidLocal, now);
          if (!issued) {
            await refundPreparedEquityPlacement(db, placement, now);
            continue;
          }
          cashLocal += paidLocal;
          equityPoolCash.set(eqCurrency, Math.max(0, poolCash - paidLocal));
          txEntries.push({
            type: "ipo_proceeds",
            turn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: corp._id,
            subjectName: corp.name,
            amount: paidLocal,
            balanceAfter: cashLocal,
            currencyCode,
            counterpartyType: "system",
            counterpartyName: "Equity market",
            meta: {
              shares: placedShares,
              pricePerShare: sharePriceLocal,
              nppShareIssuance: true,
            },
          });
          result.shareIssues += 1;
        } else if (placement.poolActive && placement.paidLocal > 0) {
          await refundPreparedEquityPlacement(db, placement, now);
        }
      }
    }
  }

  // Commit all batched writes in one pass.
  if (newBonds.length > 0) {
    await bondsCollection(db).insertMany(newBonds, { ordered: false });
  }
  if (sectorBulkOps.length > 0) {
    await corporateSectorsCollection(db).bulkWrite(sectorBulkOps, { ordered: false });
  }
  if (corpBulkOps.length > 0) {
    await corporationsCollection(db).bulkWrite(corpBulkOps, { ordered: false });
  }
  if (equityPoolCredits.length > 0) {
    await creditEquityPoolsBatch(db, equityPoolCredits, "purchasesIn", now);
  }
  if (txEntries.length > 0) {
    const thresholds = references?.thresholds ?? (await loadTxThresholds(db));
    await emitTxBulk(db, txEntries, thresholds, { ratesByCurrency: exchangeRates });
  }

  return result;
}

async function refundCorpLiquidCapital(
  db: Db,
  corpId: ObjectId,
  amountLocal: number,
  now: Date
): Promise<void> {
  await corporationsCollection(db).updateOne(
    { _id: corpId },
    { $inc: { liquidCapital: amountLocal }, $set: { updatedAt: now } }
  );
}

async function claimNppShareBuyback(
  db: Db,
  corpId: ObjectId,
  shares: number,
  now: Date
): Promise<boolean> {
  const res = await corporationsCollection(db).updateOne(
    { _id: corpId, publicFloat: { $gte: shares } },
    { $inc: { publicFloat: -shares, totalShares: -shares }, $set: { updatedAt: now } }
  );
  return res.matchedCount === 1;
}

async function applyNppShareIssuance(
  db: Db,
  corpId: ObjectId,
  placedShares: number,
  paidLocal: number,
  now: Date
): Promise<boolean> {
  const res = await corporationsCollection(db).updateOne(
    { _id: corpId, subsidiaryFormalizedAtTurn: { $exists: false } },
    {
      $inc: {
        totalShares: placedShares,
        publicFloat: placedShares,
        liquidCapital: paidLocal,
      },
      $set: { lastShareIssuance: now, updatedAt: now },
    }
  );
  return res.matchedCount === 1;
}

async function claimListedSectorForNpp(
  db: Db,
  sectorId: ObjectId,
  sellerId: ObjectId,
  buyerId: ObjectId,
  now: Date
): Promise<boolean> {
  const claimed = await corporateSectorsCollection(db).findOneAndUpdate(
    {
      _id: sectorId,
      corporationId: sellerId,
      forSale: { $ne: null },
      constructionPropertyTransition: { $exists: false },
      "constructionFinancing.foreclosure": { $exists: false },
    },
    { $set: { corporationId: buyerId, forSale: null, updatedAt: now } },
    { returnDocument: "after", projection: { _id: 1 } }
  );
  return claimed !== null;
}

function maxCorporateHolderFraction(corp: Corporation, totalShares: number): number {
  if (!(totalShares > 0)) return 0;
  let maxShares = 0;
  for (const row of corporateOwnershipRows(corp)) {
    if (row.shares > maxShares) maxShares = row.shares;
  }
  return maxShares / totalShares;
}
