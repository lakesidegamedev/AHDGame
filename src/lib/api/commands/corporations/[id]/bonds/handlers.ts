import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { parseJsonBody } from "@/lib/api/validate";
import { corporateCreditSchema } from "@/lib/api/schemas/bonds";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getCachedGameStateCore, getGameStateCore } from "@/lib/gameState";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import type { Bond } from "@/lib/db/types/bond";
import type { Corporation } from "@/lib/db/types/corporation";
import { getTurnReferenceData } from "@/lib/corporations/turnReferenceData";
import { afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { wholeBondUnits } from "@/lib/bonds/rules/issuanceUnits";
import { bondPoolCurrency } from "@/lib/bonds/marketPool";
import {
  CORPORATE_PRIMARY_COMMIT_SHARE,
  corporateUnderwritingCapacityLocal,
  debitPoolForPrimary,
  planCorporateUnderwriting,
  readPoolForPrimary,
  UNSOLD_PLACEMENT_SHARE_PER_TURN,
} from "@/lib/bonds/primaryMarket";
import type { BondMaturityTurns } from "@/lib/db/types/bond";
import {
  BOND_ISSUANCE_COOLDOWN_TURNS,
  BOND_ISSUANCE_COOLDOWN_TURNS_PRIVATE,
  BOND_ISSUANCE_MIN_HEADROOM,
  MAX_BOND_ISSUANCE_FRACTION,
  MAX_BOND_ISSUANCE_EXIT_EQUITY_FRACTION,
  MAX_BOND_ISSUANCE_REVENUE_FRACTION,
  MIN_BOND_ISSUANCE_PER_ISSUE,
  effectiveBondIssuanceWindow,
  calculateCreditScore,
  deflationCreditSpreadPct,
  getBondCouponRate,
} from "@/lib/constants/bonds";
import { loadCountryExpectedInflationForBonds } from "@/lib/bonds/expectedInflationSpread";
import { indexFundOwnershipFraction } from "@/lib/corporations/indexOwnership";
import {
  computeCorporateCreditAtTurn,
  corporateBondMaturityLiquidity,
  corporateCashArrearsAnchor,
  sumCorporateSectorNpv,
  sumCorporateSectorPerTurnIncome,
  sumCorporateSectorAnnualRevenue,
  sumCorporateSectorConstructionInProgress,
} from "@/lib/bonds/corporateCredit";
import {
  ceoOwnershipFraction,
  insiderConcentrationPenaltyApplies,
} from "@/lib/corporations/ceoOwnership";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { isBondDefaultCreditPenaltyActive } from "@/lib/bonds/corporateBondDefault";
import { loadCorpExitEquityAnchor } from "@/lib/bonds/corpExitEquity";
import { logWireEvent, wireHeadlineBond } from "@/lib/wireEvent";
import { shouldRedactCorporation } from "@/lib/corporations/redaction";
import { isSittingCeoOfControllingParent } from "@/lib/corporations/reservedCorporateHoldings";
import { canDirectSubsidiaryAsParent } from "@/lib/corporations/subsidiaries/authorization";
import { changeSba, sbaCreditDetails } from "@/lib/banking/sbaLine";
import { namedLoanInstalment } from "@/lib/banking/rules/loans";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import type { BankLoan } from "@/lib/db/types/bank";
import { BOND_MATURITY_LABELS } from "@/lib/db/types/bond";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getBankId, resolveDefaultPrimeRate } from "@/lib/centralBank/helpers";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  anchorToCorpCapital,
  corpCapitalToAnchor,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { sumNonMaturedBondPrincipal } from "@/lib/bonds/corporateBondDefault";
import { sumBondAnnualInterestAnchor } from "@/lib/bonds/bondPrincipalSum";
import { emitTx } from "@/lib/financialTxLog/emit";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { resolvePrimaryUnderwritingOffer } from "@/lib/banking/underwritingOffer";
import { settlePrimaryUnderwritingFill } from "@/lib/banking/underwritingSettlement";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/corporations/[id]/bonds
 * List all bonds issued by this corporation, plus the corp's credit rating.
 */
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const db = await getDb();

    const [resolved, gameState] = await Promise.all([
      resolveCorporation(db, id),
      getCachedGameStateCore(db),
    ]);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;
    const currentTurn = gameState?.currentTurn ?? 1;

    // Load bonds + sectors + per-turn reference data in parallel.
    // centralBanks come from the shared per-turn cache so a burst of corp-
    // detail requests in the same turn shares a single DB round-trip.
    const [bonds, sectors, refData, fxByCurrency, marketMode, rawCorpLoans, expectedInflation] =
      await Promise.all([
        bondsCollection(db)
          .find({ corporationId: corporation._id })
          .sort({ createdAt: -1 })
          .toArray(),
        corporateSectorsCollection(db).find({ corporationId: corporation._id }).toArray(),
        getTurnReferenceData(db, currentTurn),
        loadValuationFxRates(db),
        getMarketSystemModeForDb(db),
        bankLoansCollection(db)
          .find({
            borrowerType: "corporation",
            borrowerId: corporation._id,
            status: { $in: ["pending", "current", "arrears", "defaulted"] },
          })
          .sort({ originatedTurn: -1 })
          .toArray(),
        loadCountryExpectedInflationForBonds(db, corporation.countryId),
      ]);
    const { centralBanks } = refData;
    // This GET is the PREVIEW for the POST below (it quotes the coupon the CEO
    // is about to lock in for the bond's whole life). Both halves read the mode
    // and feed the identical basis into the credit scorer.
    const plantsEnabled = marketAtLeast(marketMode, "plants");
    const primeRateByCountry = new Map(
      centralBanks.map((bank) => [bank.countryId, bank.primeRate])
    );
    const sectorNPV = sumCorporateSectorNpv(
      sectors,
      corporation._id,
      primeRateByCountry,
      corporation,
      fxByCurrency,
      plantsEnabled
    );

    const corpFxRate = await getCorpFxRate(db, corporation);
    const liquidCapitalAnchor = corpLiquidCapitalToAnchor(
      corporation.liquidCapital,
      corporation,
      corpFxRate
    );

    // Compute income live from current sector state so the credit display
    // reflects the CEO's current growth/strategy settings rather than the
    // last saved turn snapshot (which can be stale and misdenominated after
    // a high-growth period that has since been cut back).
    const incomePerTurn = sumCorporateSectorPerTurnIncome(
      sectors,
      corporation._id,
      primeRateByCountry,
      corporation,
      fxByCurrency,
      plantsEnabled
    );

    const penaltyActive = isBondDefaultCreditPenaltyActive(corporation, currentTurn);
    const cashArrearsAnchor = corporateCashArrearsAnchor({
      operatingByCurrency: corporation.operatingCashArrearsByCurrency,
      federalTaxByCountryAnchor: corporation.federalTaxArrearsAnchorByCountry,
      fxByCurrency,
    });
    const bankLoanDebtAnchor = rawCorpLoans.reduce((sum, loan) => {
      if (!["current", "arrears", "defaulted"].includes(loan.status) || !(loan.outstanding > 0)) {
        return sum;
      }
      return (
        sum +
        corpCapitalToAnchor(loan.outstanding, loan.currency, fxByCurrency.get(loan.currency) ?? 1)
      );
    }, 0);
    const imfDebtAnchor =
      corporation.imfBailoutActive === true
        ? Math.max(0, corporation.imfFacilityPrincipalOutstanding ?? 0)
        : 0;
    const otherLiabilitiesAnchor = cashArrearsAnchor + bankLoanDebtAnchor + imfDebtAnchor;

    const creditPack = computeCorporateCreditAtTurn({
      liquidCapitalAnchor,
      incomePerTurn,
      sectorNpv: sectorNPV,
      // P3a: capitalized build spend is an asset. The turn processor's credit
      // pass already adds it; without it here the displayed rating and the
      // rating the turn writes disagree for any mid-build corp.
      constructionInProgressAnchor: sumCorporateSectorConstructionInProgress(
        sectors,
        corporation._id,
        currentTurn
      ),
      bonds,
      corporationId: corporation._id,
      currentTurn,
      otherLiabilitiesAnchor,
      bondDefaultCreditPenaltyUntilTurn: corporation.bondDefaultCreditPenaltyUntilTurn,
      // Ticket #1138: this route DISPLAYS, it does not advance the model. Passing
      // the stored snapshot as `previousCompositeScore` blended it a second time
      // and reported a score the turn never wrote. Use it verbatim instead.
      persistedCompositeScore: corporation.creditCompositeSnapshot ?? undefined,
      fxByCurrency,
      // Suggestion #62: same index-inclusion upgrade the turn's credit pass
      // applies, for the same reason the CIP leg above is duplicated here: the
      // rating this route displays has to be the rating the turn writes.
      // `isPrivate` rides along because the upgrade is gated on it.
      indexFundOwnershipFraction: indexFundOwnershipFraction(corporation),
      // Insider-concentration notch, same argument. The turn processor passes
      // these, so without them the live screens (Overview / Bonds / Credit
      // Rating tabs) showed a concentrated public corp one notch above the
      // rating the turn persisted and the header + Financials tab display.
      ceoOwnershipFraction: ceoOwnershipFraction(corporation),
      isPrivate: corporation.isPrivate ?? false,
    });
    const creditRating = creditPack.creditRating;
    const totalDebt = creditPack.totalDebt;
    const totalEquity = creditPack.totalEquity;
    const annualIncome = creditPack.annualIncome;
    const annualInterest = creditPack.annualCouponObligations;

    // Get prime rate for HQ country
    const countryId = corporation.countryId;
    const preset = await getGameStatePresetOrDefault(db);
    const bankId = getBankId(countryId, preset);
    const centralBank = centralBanks.find((bank) => String(bank._id) === bankId);
    const primeRate = centralBank?.primeRate ?? resolveDefaultPrimeRate(countryId, preset);
    const deflationSpreadPct = deflationCreditSpreadPct(expectedInflation);
    const effectiveCouponRate = getBondCouponRate(
      primeRate,
      creditRating.rating,
      96,
      expectedInflation
    );
    const couponRatesByDuration = {
      96: effectiveCouponRate,
      240: getBondCouponRate(primeRate, creditRating.rating, 240, expectedInflation),
      336: getBondCouponRate(primeRate, creditRating.rating, 336, expectedInflation),
    };

    // Check if user is CEO or directing parent CEO (for debt/loan management UI)
    let isCeo = false;
    let canManageDebt = false;
    const user = await getAuthUser();
    if (user) {
      isCeo = isCeoActor(corporation, user);
      canManageDebt = isCeo || (await canDirectSubsidiaryAsParent(db, user, corporation));
    }
    const modViewEnabled =
      !user?.isAdmin &&
      user?.isModerator === true &&
      new URL(request.url).searchParams.get("modView") === "1";

    // Fog of war: private corps redact bond amounts to non-CEO viewers.
    // Existence (count, maturity, defaulted status) stays visible so the bond
    // market can still display them; amounts and credit diagnostics are hidden.
    // Controlling parent CEO is an insider of a private subsidiary (same rule
    // as GET /api/corporations/[id]): otherwise the overview tab receives a
    // rating-only creditRating and crashes on effectiveCouponRate.toFixed.
    let redact = shouldRedactCorporation(
      corporation,
      user?.userId,
      user?.isAdmin === true,
      modViewEnabled,
      user?.activeCharacterId
    );
    if (redact && user?.userId) {
      redact = !(await isSittingCeoOfControllingParent(
        db,
        corporation,
        user.userId,
        user.activeCharacterId
      ));
    }
    if (redact) {
      return NextResponse.json({
        isPrivate: true,
        bonds: bonds.map((b) => ({
          _id: b._id.toString(),
          maturityTurns: b.maturityTurns,
          maturityTurn: b.maturityTurn,
          turnsRemaining: Math.max(0, b.maturityTurn - currentTurn),
          defaulted: b.defaulted,
          matured: b.matured,
        })),
        creditRating: { rating: creditRating.rating },
        currentTurn,
      });
    }

    // Calculate cooldown remaining (private corps have a halved cooldown).
    const effectiveCooldown = corporation.isPrivate
      ? BOND_ISSUANCE_COOLDOWN_TURNS_PRIVATE
      : BOND_ISSUANCE_COOLDOWN_TURNS;
    let cooldownTurnsRemaining = 0;
    if (bonds.length > 0) {
      const latestBond = bonds[0]; // sorted by createdAt desc
      const issuedTurn = latestBond.issuedAtTurn;
      const cooldownEnd = issuedTurn + effectiveCooldown;
      cooldownTurnsRemaining = Math.max(0, cooldownEnd - currentTurn);
    }

    // Find bonds this corporation HOLDS in other companies
    const heldBonds = await bondsCollection(db)
      .find({
        "holders.corporationId": corporation._id,
        corporationId: { $ne: corporation._id },
      })
      .toArray();

    // Resolve issuer names for held bonds
    const issuerIds = [...new Set(heldBonds.map((b) => b.corporationId.toString()))];
    const issuers =
      issuerIds.length > 0
        ? await corporationsCollection(db)
            .find({ _id: { $in: issuerIds.map((i) => new ObjectId(i)) } })
            .project<Pick<Corporation, "_id" | "name" | "sequentialId">>({
              _id: 1,
              name: 1,
              sequentialId: 1,
            })
            .toArray()
        : [];
    const issuerMap = new Map(issuers.map((i) => [i._id.toString(), i]));

    const holdings = heldBonds.map((b) => {
      const holding = b.holders.find(
        (h) => h.corporationId?.toString() === corporation._id.toString()
      );
      const issuer = issuerMap.get(b.corporationId.toString());
      // The bond's marketPrice/face value are denominated in the bond's own
      // currencyCode; normalize the holding value to ₳ so JPY/GBP-denominated
      // holdings aren't reported at order-of-magnitude wrong values. See the
      // Bond.currencyCode docstring for the governing convention.
      const bondCcy = (b.currencyCode ?? undefined) as CurrencyCode | undefined;
      const bondRate = bondCcy ? (fxByCurrency.get(bondCcy) ?? 1) : 1;
      const valueLocal = (holding?.units ?? 0) * BOND_UNIT_FACE_VALUE * b.marketPrice;
      const valueAnchor = corpCapitalToAnchor(valueLocal, bondCcy, bondRate);
      return {
        bondId: b._id.toString(),
        issuerName: issuer?.name ?? "Unknown",
        issuerSequentialId: issuer?.sequentialId,
        couponRate: b.couponRate,
        marketPrice: b.marketPrice,
        units: holding?.units ?? 0,
        faceValue: BOND_UNIT_FACE_VALUE,
        value: Math.round(valueAnchor * 100) / 100,
        turnsRemaining: Math.max(0, b.maturityTurn - currentTurn),
        defaulted: b.defaulted,
        matured: b.matured,
      };
    });

    const debtToEquityRatio = creditPack.debtToEquityRatio;
    const interestCoverageRatio = creditPack.interestCoverageRatio;

    const annualRevenueGet = sumCorporateSectorAnnualRevenue(
      sectors,
      corporation._id,
      corporation,
      fxByCurrency
    );
    const maxPerIssuance = Math.max(
      MIN_BOND_ISSUANCE_PER_ISSUE,
      annualRevenueGet * MAX_BOND_ISSUANCE_REVENUE_FRACTION
    );
    // Effective ceiling is capped by realizable (exit-basis) equity,
    // so headroom cannot exceed what filterInsolventCorps would count.
    const exitEquityPack = await loadCorpExitEquityAnchor(db, {
      liquidCapitalAnchor,
      sectors,
      corporationId: corporation._id,
      corp: corporation,
      fxByCurrency,
      primeRateByCountry,
      plantsEnabled,
      currentTurn,
    });
    const exitEquityAnchor = exitEquityPack.exitEquityAnchor;

    const lenderBankIds = [
      ...new Set(rawCorpLoans.map((loan) => loan.bankCorporationId.toString())),
    ].map((hex) => new ObjectId(hex));
    const lenderBanks =
      lenderBankIds.length > 0
        ? await corporationsCollection(db)
            .find({ _id: { $in: lenderBankIds } })
            .project<Pick<Corporation, "_id" | "name" | "sequentialId">>({
              _id: 1,
              name: 1,
              sequentialId: 1,
            })
            .toArray()
        : [];
    const lenderBankMap = new Map(lenderBanks.map((bank) => [bank._id.toString(), bank]));

    const bankLoans = rawCorpLoans
      .filter((l) => !l.sbaLine)
      .map((loan: BankLoan) => {
        const bank = lenderBankMap.get(loan.bankCorporationId.toString());
        const instalment =
          loan.status === "current" || loan.status === "arrears"
            ? namedLoanInstalment(loan, currentTurn + 1)
            : null;
        const loanFx = fxByCurrency.get(loan.currency) ?? 1;
        const outstandingAnchor = corpCapitalToAnchor(loan.outstanding, loan.currency, loanFx);
        return {
          id: loan._id.toString(),
          bankCorporationId: loan.bankCorporationId.toString(),
          bankName: bank?.name ?? "Private bank",
          bankSequentialId: bank?.sequentialId ?? null,
          currency: loan.currency,
          principal: loan.principal,
          outstanding: loan.outstanding,
          outstandingAnchor: Math.round(outstandingAnchor * 100) / 100,
          unpaidInterest: loan.unpaidInterest ?? 0,
          ratePercent: loan.ratePercent,
          originatedTurn: loan.originatedTurn,
          requestedTurn: loan.requestedTurn ?? null,
          termTurns: loan.termTurns,
          turnsRemaining:
            loan.status === "pending"
              ? loan.termTurns
              : (instalment?.remainingTurns ??
                Math.max(0, loan.originatedTurn + loan.termTurns - currentTurn)),
          maturityTurn: loan.originatedTurn + loan.termTurns,
          perTurnInterest: instalment ? Math.round(instalment.interestDue * 100) / 100 : 0,
          perTurnPrincipal: instalment ? Math.round(instalment.principalDue * 100) / 100 : 0,
          perTurnPayment: instalment ? Math.round(instalment.paymentDue * 100) / 100 : 0,
          status: loan.status,
          arrearsTurns: loan.arrearsTurns ?? 0,
          isConstruction: !!loan.constructionCollateral,
        };
      });
    const bondDebtAnchor = Math.max(0, totalDebt - otherLiabilitiesAnchor);

    // Effective issuance window enforced by POST: the flat minimum is
    // clamped to corp headroom so min never exceeds max.
    // bondsAvailable is false below the dust floor.
    const {
      maxAllowed: maxAllowedIssuance,
      effectiveMin: minIssuance,
      available: bondsAvailable,
      limitedBy: issuanceLimitedBy,
    } = effectiveBondIssuanceWindow({
      maxPerIssuance,
      totalEquity,
      existingDebt: totalDebt,
      exitEquity: exitEquityAnchor,
    });

    // Remaining debt-ceiling room before the per-issuance cap: the lower
    // of the two ceilings POST enforces, sent so the client renders the
    // enforced number instead of re-deriving a rule and drifting.
    const debtHeadroom = Math.max(
      0,
      Math.min(
        totalEquity * MAX_BOND_ISSUANCE_FRACTION - totalDebt,
        exitEquityAnchor * MAX_BOND_ISSUANCE_EXIT_EQUITY_FRACTION - totalDebt
      )
    );

    // What the currency's bond market pool would fund at issuance. The slider
    // ceiling above is a legal borrowing limit, not cash the pool has: an issue
    // larger than this places the remainder over later turns, and the CEO is
    // told which is which before they start the cooldown.
    const bondCurrencyCode = resolveCorpLiquidCurrencyCode(corporation);
    const poolCurrency = bondPoolCurrency({ currencyCode: bondCurrencyCode ?? undefined });
    const primaryPool = await readPoolForPrimary(db, poolCurrency);
    const primaryCapacityLocal = primaryPool
      ? corporateUnderwritingCapacityLocal({
          poolCashLocal: primaryPool.cashLocal,
          poolM2Local: primaryPool.m2Local,
          poolLiquidityTargetLocal: primaryPool.liquidityTargetLocal,
          rating: creditRating.rating,
        })
      : null;
    // Whole ₳1,000 units, then into the corp's capital units: the same rounding
    // POST applies, so the quote is not a figure the issue cannot reach.
    const primaryMarket = {
      hasPool: primaryPool !== null,
      poolCurrency,
      // Total pool cash in the corp's capital units, so the UI can distinguish
      // total pool size from the single-issue upfront slice.
      poolCashAnchor:
        primaryPool === null
          ? null
          : Math.round(
              corpCapitalToAnchor(Math.max(0, primaryPool.cashLocal), bondCurrencyCode, corpFxRate)
            ),
      // Null means no pool for this currency, in which case POST funds the
      // whole issue at par.
      fundableNowAnchor:
        primaryCapacityLocal === null
          ? null
          : Math.round(
              corpCapitalToAnchor(
                Math.floor(primaryCapacityLocal / BOND_UNIT_FACE_VALUE) * BOND_UNIT_FACE_VALUE,
                bondCurrencyCode,
                corpFxRate
              )
            ),
      singleIssueShare: CORPORATE_PRIMARY_COMMIT_SHARE,
      unsoldPlacementSharePerTurn: UNSOLD_PLACEMENT_SHARE_PER_TURN,
    };

    const imfBailoutActive = corporation.imfBailoutActive === true;
    const imfFacility = imfBailoutActive
      ? {
          principalOutstanding: corporation.imfFacilityPrincipalOutstanding ?? 0,
          annualRatePercent: corporation.imfFacilityAnnualRate ?? 0,
          amortizationTurnsRemaining: corporation.imfFacilityAmortizationTurnsRemaining ?? 0,
          incomeCapturePercent:
            corporation.imfFacilityIncomeCaptureFraction != null
              ? Math.round(corporation.imfFacilityIncomeCaptureFraction * 1000) / 10
              : 35,
        }
      : null;

    return NextResponse.json({
      imfFacility,
      bonds: bonds.map((b) => {
        // `totalIssued` is denominated in the BOND's currencyCode, which is not
        // necessarily the issuer's current one: a relocation runs
        // convertCorpCurrency over liquidCapital and share price but leaves
        // outstanding bonds in the currency they were issued in. Summing or
        // formatting those raw locals against the corp's present currency
        // mixes units, so publish the ₳ mirror alongside, on the same basis
        // the holdings list above is already normalized on.
        const bondCcy = (b.currencyCode ?? undefined) as CurrencyCode | undefined;
        const bondRate = bondCcy ? (fxByCurrency.get(bondCcy) ?? 1) : 1;
        return {
          _id: b._id.toString(),
          faceValue: b.faceValue,
          couponRate: b.couponRate,
          maturityTurns: b.maturityTurns,
          issuedAtTurn: b.issuedAtTurn,
          maturityTurn: b.maturityTurn,
          marketPrice: b.marketPrice,
          totalIssued: b.totalIssued,
          currencyCode: bondCcy,
          totalIssuedAnchor:
            Math.round(corpCapitalToAnchor(b.totalIssued, bondCcy, bondRate) * 100) / 100,
          publicFloat: b.publicFloat,
          defaulted: b.defaulted,
          matured: b.matured,
          turnsRemaining: Math.max(0, b.maturityTurn - currentTurn),
          holders: b.holders.length,
          defaultedAtTurn: b.defaultedAtTurn,
          defaultCure: b.defaultCure,
        };
      }),
      holdings,
      creditRating: {
        ...creditRating,
        effectiveCouponRate,
        couponRatesByDuration,
        primeRate,
        ...(expectedInflation !== undefined
          ? { expectedInflation, deflationCreditSpreadPct: deflationSpreadPct }
          : {}),
      },
      creditDiagnostics: {
        totalEquity,
        annualIncome,
        annualCouponObligations: annualInterest,
        debtToEquityRatio,
        interestCoverageRatio,
      },
      bondDefaultCreditPenalty: {
        active: penaltyActive,
        untilTurn: corporation.bondDefaultCreditPenaltyUntilTurn ?? null,
      },
      totalDebt,
      ...(isCeo ? await sbaCreditDetails(db, corporation, currentTurn) : { sbaLine: null }),
      bankLoans,
      debtBreakdown: {
        bonds: Math.round(bondDebtAnchor),
        loans: Math.round(bankLoanDebtAnchor),
        arrears: Math.round(cashArrearsAnchor),
        imf: Math.round(imfDebtAnchor),
      },
      exitEquityBreakdown: {
        cashNetOfArrears: Math.round(exitEquityPack.cashAfterLiabilitiesAnchor),
        sectorAssets: Math.round(
          exitEquityPack.sectorExitAnchor + exitEquityPack.constructionInProgressAnchor
        ),
        heldBonds: Math.round(exitEquityPack.heldBondFaceAnchor),
        total: Math.round(exitEquityAnchor),
      },
      maxPerIssuance: Math.round(maxPerIssuance),
      maxAllowedIssuance: Math.round(maxAllowedIssuance),
      minIssuance: Math.round(minIssuance),
      bondsAvailable,
      // What the corp could realize by selling up, and the remaining
      // debt-ceiling room derived from it. `issuanceLimitedBy` names which of
      // the three rules is currently binding.
      exitEquity: Math.round(exitEquityAnchor),
      debtHeadroom: Math.round(debtHeadroom),
      bondUnitFaceAnchor: corpCapitalToAnchor(BOND_UNIT_FACE_VALUE, bondCurrencyCode, corpFxRate),
      issuanceLimitedBy,
      primaryMarket,
      isCeo,
      canManageDebt,
      cooldownTurnsRemaining,
      currentTurn,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

/**
 * POST /api/corporations/[id]/bonds
 * Manage the company SBA line or issue a bond as CEO.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/corporations/[id]/bonds:${auth.user.userId}`, 20, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(request, corporateCreditSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();

    // Issuing corporate bonds is a corporation action: blocked while an admin
    // has paused corporation actions.
    const pausedGuard = await requireCorporationActionsEnabled(db);
    if (pausedGuard) return pausedGuard;

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    // CEO check
    const ceoCheck = requireCeo(corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    if ("action" in parsed.data) {
      const state = await getGameStateCore(db);
      if (!state) return errorResponse(409, "Cannot confirm current turn.");
      const result = await changeSba(
        db,
        corporation._id,
        state.currentTurn,
        (c) => isCeoActor(c, auth.user),
        parsed.data
      );
      if ("error" in result) return errorResponse(409, result.error!);
      return NextResponse.json(result);
    }
    const { faceValue, maturityTurns } = parsed.data;
    const turnGuard = await rejectDuringTurn(db);
    if (turnGuard) return turnGuard;

    return await withAtomicEconomicCommand(db, async (db) => {
      const freshResolved = await resolveCorporation(db, id);
      if (!freshResolved.ok) return freshResolved.response;
      const corporation = freshResolved.corporation;
      const freshCeoCheck = requireCeo(corporation, auth.user);
      if (freshCeoCheck) return freshCeoCheck;

      if (corporation.acquisitionSettlementId) {
        return errorResponse(409, "Wait for the acquisition to settle before issuing bonds.");
      }
      // Serialize concurrent bond issuances on this corporation row so retries
      // re-evaluate cooldown, debt ceilings, and risk pricing from committed state.
      const issuer = await corporationsCollection(db).updateOne(
        { _id: corporation._id, acquisitionSettlementId: { $exists: false } },
        { $inc: { currencySettlementRevision: 1 } }
      );
      if (issuer.matchedCount !== 1) {
        return errorResponse(409, "Wait for the acquisition to settle before issuing bonds.");
      }
      if (corporation.imfBailoutActive) {
        return errorResponse(
          400,
          "Cannot issue corporate bonds while an IMF restructuring program is active for this corporation"
        );
      }

      const gameState = await getGameStateCore(db);
      const currentTurn = gameState?.currentTurn ?? 1;

      // Check cooldown (private corps have a halved cooldown).
      const postEffectiveCooldown = corporation.isPrivate
        ? BOND_ISSUANCE_COOLDOWN_TURNS_PRIVATE
        : BOND_ISSUANCE_COOLDOWN_TURNS;
      const latestBond = await bondsCollection(db).findOne(
        { corporationId: corporation._id },
        { sort: { issuedAtTurn: -1 } }
      );
      if (latestBond) {
        const cooldownEnd = latestBond.issuedAtTurn + postEffectiveCooldown;
        if (currentTurn < cooldownEnd) {
          return errorResponse(
            400,
            `Bond issuance on cooldown. ${cooldownEnd - currentTurn} turns remaining.`
          );
        }
      }

      // The minimum-vs-maximum validation is deferred until after the corp's
      // equity ceiling is known (below): the flat ₳100,000 minimum is clamped down
      // to a small corp's own headroom so it is never larger than the maximum it
      // can issue (ticket #1083).

      // Calculate existing debt (includes defaulted bonds — they still count toward
      // leverage). All inputs to `calculateCreditScore` normalized to ₳ so the
      // debt/equity and interest-coverage sub-scores compare coherent units. Pre-fix
      // this route passed LOCAL bond sums alongside ₳ liquidCapitalAnchor, producing
      // wildly inflated credit-score drift on new non-USD bond issuances and
      // setting the wrong coupon rate for the bond's entire lifetime.
      const [
        existingBonds,
        sectors,
        refData,
        fxByCurrency,
        postMarketMode,
        postCorpLoans,
        postExpectedInflation,
      ] = await Promise.all([
        bondsCollection(db).find({ corporationId: corporation._id, matured: false }).toArray(),
        corporateSectorsCollection(db).find({ corporationId: corporation._id }).toArray(),
        getTurnReferenceData(db, currentTurn),
        loadValuationFxRates(db),
        getMarketSystemModeForDb(db),
        bankLoansCollection<Pick<BankLoan, "outstanding" | "currency" | "status">>(db)
          .find(
            {
              borrowerType: "corporation",
              borrowerId: corporation._id,
              status: { $in: ["current", "arrears", "defaulted"] },
            },
            { projection: { outstanding: 1, currency: 1, status: 1 } }
          )
          .toArray(),
        loadCountryExpectedInflationForBonds(db, corporation.countryId),
      ]);
      const { centralBanks } = refData;
      // Same mode + same basis the GET preview quoted — the equity headroom the
      // CEO was shown is the equity headroom enforced here.
      const postPlantsEnabled = marketAtLeast(postMarketMode, "plants");
      const primeRateByCountry = new Map(
        centralBanks.map((bank) => [bank.countryId, bank.primeRate])
      );
      const sectorNPV = sumCorporateSectorNpv(
        sectors,
        corporation._id,
        primeRateByCountry,
        corporation,
        fxByCurrency,
        postPlantsEnabled
      );
      const postCorpFxRate = await getCorpFxRate(db, corporation);
      const postLiquidCapitalAnchor = corpLiquidCapitalToAnchor(
        corporation.liquidCapital,
        corporation,
        postCorpFxRate
      );
      const postBankLoanDebtAnchor = postCorpLoans.reduce((sum, loan) => {
        if (!(loan.outstanding > 0)) return sum;
        return (
          sum +
          corpCapitalToAnchor(loan.outstanding, loan.currency, fxByCurrency.get(loan.currency) ?? 1)
        );
      }, 0);
      const postCashArrearsAnchor = corporateCashArrearsAnchor({
        operatingByCurrency: corporation.operatingCashArrearsByCurrency,
        federalTaxByCountryAnchor: corporation.federalTaxArrearsAnchorByCountry,
        fxByCurrency,
      });
      const existingDebt =
        sumNonMaturedBondPrincipal(existingBonds, fxByCurrency) +
        postBankLoanDebtAnchor +
        postCashArrearsAnchor;
      // Mirrors `computeCorporateCreditAtTurn`'s equity identity (liquid + NPV +
      // CIP) that the GET preview reports. Pre-fix this line dropped the CIP leg,
      // so a mid-build corp was quoted a debt ceiling it could not actually use.
      const totalEquity =
        postLiquidCapitalAnchor +
        sectorNPV +
        sumCorporateSectorConstructionInProgress(sectors, corporation._id, currentTurn);

      // Per-issuance cap: 25% of annual revenue, never below MIN_BOND_ISSUANCE_PER_ISSUE
      const annualRevenuePost = sumCorporateSectorAnnualRevenue(
        sectors,
        corporation._id,
        corporation,
        fxByCurrency
      );
      const maxPerIssuancePost = Math.max(
        MIN_BOND_ISSUANCE_PER_ISSUE,
        annualRevenuePost * MAX_BOND_ISSUANCE_REVENUE_FRACTION
      );
      if (faceValue > maxPerIssuancePost) {
        return errorResponse(
          400,
          `Issuance of ₳${faceValue.toLocaleString()} exceeds per-issuance cap of ₳${Math.round(maxPerIssuancePost).toLocaleString()} (25% of annual revenue, floor ₳${MIN_BOND_ISSUANCE_PER_ISSUE.toLocaleString()})`
        );
      }

      // The flat ₳100,000 minimum is clamped to the corp's own ceiling (the smallest
      // of the three ceilings below), so a small corp is never locked out by
      // min > max. Below the dust floor, bonds are unavailable entirely.
      //
      // Same exit-equity cap the GET preview quotes, recomputed here rather than
      // trusted from the client, from the same post-lock corp snapshot this
      // handler uses.
      const { exitEquityAnchor: exitEquityPost } = await loadCorpExitEquityAnchor(db, {
        liquidCapitalAnchor: postLiquidCapitalAnchor,
        sectors,
        corporationId: corporation._id,
        corp: corporation,
        fxByCurrency,
        primeRateByCountry,
        plantsEnabled: postPlantsEnabled,
        currentTurn,
      });

      const {
        maxAllowed: maxAllowedIssuance,
        effectiveMin: effectiveMinIssuance,
        available: bondsAvailablePost,
        limitedBy,
      } = effectiveBondIssuanceWindow({
        maxPerIssuance: maxPerIssuancePost,
        totalEquity,
        existingDebt,
        exitEquity: exitEquityPost,
      });
      if (!bondsAvailablePost) {
        const shortfallReason =
          limitedBy === "exitEquity"
            ? "Its realizable assets do not support any more debt"
            : "It needs more equity headroom";
        return errorResponse(
          400,
          `This corporation is too small to issue bonds yet. ${shortfallReason} (currently ₳${Math.round(maxAllowedIssuance).toLocaleString()}, minimum ₳${BOND_ISSUANCE_MIN_HEADROOM.toLocaleString()}).`
        );
      }
      if (faceValue < effectiveMinIssuance) {
        return errorResponse(
          400,
          `Minimum issuance is ₳${Math.round(effectiveMinIssuance).toLocaleString()}`
        );
      }

      // Max debt: 2x going-concern equity (all ₳)
      if (existingDebt + faceValue > totalEquity * MAX_BOND_ISSUANCE_FRACTION) {
        return errorResponse(
          400,
          `Total debt would exceed ${MAX_BOND_ISSUANCE_FRACTION}x equity. Current debt: ₳${existingDebt.toLocaleString()}, equity: ₳${Math.round(totalEquity).toLocaleString()}`
        );
      }

      // Never more than the corp could realize by selling up. Without this a CEO
      // could borrow against going-concern value that the insolvency test does not
      // recognise, then be liquidated for it.
      //
      // `exitEquityPost` excludes the proceeds of THIS issuance, even though they
      // land in `liquidCapital` and lift exit equity by the face value a moment
      // later. Counting them makes the rule circular: an assetless shell could
      // borrow any amount, since the cash it was handed would cover the debt that
      // created it. The test is whether what the corp ALREADY owns covers what it
      // will owe.
      if (existingDebt + faceValue > exitEquityPost * MAX_BOND_ISSUANCE_EXIT_EQUITY_FRACTION) {
        return errorResponse(
          400,
          `Total debt would exceed what this corporation could realize by selling up. Current debt: ₳${Math.round(existingDebt).toLocaleString()}, realizable assets: ₳${Math.round(exitEquityPost).toLocaleString()}. Building capacity, holding cash, or buying bonds all raise that figure.`
        );
      }

      // Calculate credit rating and coupon rate using live sector income (₳)
      // so issuance terms reflect current settings, not a potentially stale
      // or misdenominated history snapshot.
      const issueIncomePerTurn = sumCorporateSectorPerTurnIncome(
        sectors,
        corporation._id,
        primeRateByCountry,
        corporation,
        fxByCurrency,
        postPlantsEnabled
      );
      const annualIncome = issueIncomePerTurn * TURNS_PER_YEAR;
      const annualInterest = sumBondAnnualInterestAnchor(existingBonds, fxByCurrency);

      const penaltyActive = isBondDefaultCreditPenaltyActive(corporation, currentTurn);

      // Same option set as the GET preview above and the turn processor's credit
      // pass. Dropping the smoothing prior or the concentration notch here quoted
      // the CEO a coupon the preview never showed them.
      const creditResult = calculateCreditScore(
        postLiquidCapitalAnchor,
        existingDebt + faceValue,
        annualIncome,
        annualInterest,
        totalEquity,
        {
          bondDefaultCreditPenaltyActive: penaltyActive,
          nearTermLiquidityScore:
            corporateBondMaturityLiquidity({
              bonds: existingBonds,
              liquidCapitalAnchor: postLiquidCapitalAnchor,
              incomePerTurn: issueIncomePerTurn,
              annualCouponObligations: annualInterest,
              currentTurn,
              fxByCurrency,
            }).liquidityScore ?? undefined,
          // This route displays, it does not advance the model. The stored
          // snapshot is passed verbatim as previousCompositeScore; blending it
          // again would report a score the turn never wrote.
          persistedCompositeScore: corporation.creditCompositeSnapshot ?? undefined,
          insiderConcentrationPenalty: insiderConcentrationPenaltyApplies(corporation),
        }
      );

      const countryId = corporation.countryId;
      const preset = await getGameStatePresetOrDefault(db);
      const bankId = getBankId(countryId, preset);
      const centralBank = centralBanks.find((bank) => String(bank._id) === bankId);
      const primeRate = centralBank?.primeRate ?? resolveDefaultPrimeRate(countryId, preset);
      const couponRate = getBondCouponRate(
        primeRate,
        creditResult.rating,
        maturityTurns as BondMaturityTurns,
        postExpectedInflation
      );

      const now = new Date();
      // `faceValue` from the request is in ₳ by convention. The stored bond's
      // `totalIssued` must be LOCAL to match its `currencyCode` tag.
      const corpCurrencyCode = resolveCorpLiquidCurrencyCode(corporation);
      const faceValueLocal = anchorToCorpCapital(faceValue, corpCurrencyCode, postCorpFxRate);
      const totalUnits = wholeBondUnits(faceValueLocal, BOND_UNIT_FACE_VALUE);
      const actualFaceValueLocal = totalUnits * BOND_UNIT_FACE_VALUE;
      // ₳ mirror for wire + response payload (matches request's faceValue units).
      const actualFaceValueAnchor = corpLiquidCapitalToAnchor(
        actualFaceValueLocal,
        corporation,
        postCorpFxRate
      );

      // Primary market: the currency's bond market pool underwrites what it can
      // afford and wants at par. The corp is funded for those units only; the
      // rest places turn by turn as the pool's cash allows. A world with no pool
      // for this currency (seeds, pre-migration) keeps the old full funding.
      const poolCurrency = bondPoolCurrency({ currencyCode: corpCurrencyCode ?? undefined });
      const pool = await readPoolForPrimary(db, poolCurrency);
      const underwritingResolution = corporation.primaryUnderwritingMandate
        ? await resolvePrimaryUnderwritingOffer(
            db,
            await loadBankingPolicy(db),
            corporation,
            (corpCurrencyCode ?? "USD") as CurrencyCode,
            "corporate_bond",
            currentTurn
          )
        : null;
      const underwritingOffer = underwritingResolution?.offer;
      let placedUnits = totalUnits;
      if (pool) {
        const plan = planCorporateUnderwriting({
          requestedUnits: totalUnits,
          poolCashLocal: pool.cashLocal,
          poolM2Local: pool.m2Local,
          poolLiquidityTargetLocal: pool.liquidityTargetLocal,
          rating: creditResult.rating,
          pricePerUnitLocal: BOND_UNIT_FACE_VALUE,
        });
        placedUnits = plan.placedUnits;
        if (placedUnits > 0 && !underwritingOffer) {
          const paid = await debitPoolForPrimary(
            db,
            poolCurrency,
            placedUnits,
            BOND_UNIT_FACE_VALUE,
            now
          );
          if (paid <= 0) placedUnits = 0;
        }
      }
      const unsoldUnits = totalUnits - placedUnits;
      const placedFaceValueLocal = placedUnits * BOND_UNIT_FACE_VALUE;
      const primaryFillRatio = totalUnits > 0 ? placedUnits / totalUnits : 1;
      const underwrittenBondId = underwritingOffer ? new ObjectId() : undefined;
      const frozenUnderwritingOffer =
        underwritingOffer && underwrittenBondId
          ? { ...underwritingOffer, instrumentId: underwrittenBondId }
          : undefined;

      const bondDoc: Omit<Bond, "_id"> = {
        corporationId: corporation._id,
        faceValue: BOND_UNIT_FACE_VALUE,
        couponRate,
        maturityTurns: maturityTurns as BondMaturityTurns,
        issuedAtTurn: currentTurn,
        maturityTurn: currentTurn + maturityTurns,
        marketPrice: 1.0, // Issued at par
        totalIssued: placedFaceValueLocal,
        publicFloat: placedUnits,
        requestedUnits: totalUnits,
        unsoldUnits,
        ...(frozenUnderwritingOffer ? { primaryUnderwriting: frozenUnderwritingOffer } : {}),
        primaryFillRatio,
        holders: [],
        defaulted: false,
        defaultedAtTurn: null,
        matured: false,
        // Corporate bonds denominate in the issuing corp's home currency.
        currencyCode: corpCurrencyCode,
        restructureHaircutPercent: null,
        restructureExtendedMaturityTurn: null,
        originalMaturityTurn: null,
        originalTotalIssued: null,
        createdAt: now,
        updatedAt: now,
      };

      // Proceeds for the placed units go to liquidCapital, which is itself LOCAL.
      const faceValueInCorpCapital = placedFaceValueLocal;

      let insertedBondId: ObjectId;
      let underwritingFill: { gross: number; fee: number; net: number } | null = null;
      if (underwritingOffer && underwritingResolution && placedUnits > 0 && pool) {
        insertedBondId = underwrittenBondId!;
        const frozenOffer = frozenUnderwritingOffer!;
        const publishedBond = {
          _id: insertedBondId,
          ...bondDoc,
          primaryUnderwriting: frozenOffer,
        };
        const settlement = await settlePrimaryUnderwritingFill(db, {
          bank: underwritingResolution.bank,
          issuer: corporation,
          issuerCurrencyCode: (corpCurrencyCode ?? "USD") as CurrencyCode,
          offer: frozenOffer,
          instrumentId: insertedBondId,
          grossPlacedLocal: placedFaceValueLocal,
          turn: currentTurn,
          now,
          poolCollection: "bondMarketPools",
          instrumentProjection: {
            collection: "bonds",
            insert: publishedBond,
            note: "Publish only the corporate bond units funded by the primary fill",
          },
        });
        if (settlement.status !== "applied" && settlement.status !== "replayed") {
          return errorResponse(
            settlement.status === "partial" ? 202 : 409,
            "The funded bond placement is settling. Retry after its journal completes.",
            { extra: { settlementStatus: settlement.status } }
          );
        }
        underwritingFill = {
          gross: placedFaceValueLocal,
          fee: Math.round(placedFaceValueLocal * underwritingOffer.feeRate * 100) / 100,
          net:
            placedFaceValueLocal -
            Math.round(placedFaceValueLocal * underwritingOffer.feeRate * 100) / 100,
        };
      } else {
        const insertResult = underwrittenBondId
          ? await bondsCollection(db).insertOne({ _id: underwrittenBondId, ...bondDoc })
          : await bondsCollection(db).insertOne(bondDoc as Bond);
        insertedBondId = insertResult.insertedId;
        if (faceValueInCorpCapital > 0) {
          await corporationsCollection(db).updateOne(
            { _id: corporation._id },
            { $inc: { liquidCapital: faceValueInCorpCapital }, $set: { updatedAt: now } }
          );
        }
      }

      afterCommit(db, () => {
        void emitTx(unboundDb(db), {
          type: "bond_issuance",
          turn: currentTurn,
          createdAt: now,
          subjectType: "corporation",
          subjectId: corporation._id,
          subjectName: corporation.name,
          amount: underwritingFill?.net ?? faceValueInCorpCapital,
          currencyCode: (corpCurrencyCode ?? "USD") as CurrencyCode,
          meta: {
            bondId: insertedBondId.toString(),
            units: placedUnits,
            requestedUnits: totalUnits,
            unsoldUnits,
            couponRate,
            maturityTurns,
            ...(underwritingFill
              ? {
                  grossPlacedLocal: underwritingFill.gross,
                  underwritingFeeLocal: underwritingFill.fee,
                  issuerNetLocal: underwritingFill.net,
                }
              : {}),
          },
        });

        const matLabel =
          BOND_MATURITY_LABELS[maturityTurns as BondMaturityTurns] ?? `${maturityTurns}T`;
        logWireEvent(
          "bond_issued",
          wireHeadlineBond(
            corporation.name,
            actualFaceValueAnchor,
            matLabel,
            couponRate.toFixed(1)
          ),
          { href: `/corporation/${corporation.sequentialId ?? corporation._id}` }
        );
      });

      return NextResponse.json({
        success: true,
        bondId: insertedBondId.toString(),
        faceValue: actualFaceValueAnchor,
        couponRate,
        maturityTurns,
        maturityTurn: currentTurn + maturityTurns,
        creditRating: creditResult.rating,
        units: totalUnits,
        unitsPlaced: placedUnits,
        unitsUnsold: unsoldUnits,
        fillRatio: Math.round(primaryFillRatio * 10_000) / 10_000,
        proceeds: underwritingFill?.net ?? placedFaceValueLocal,
        ...(underwritingFill
          ? {
              grossPlacedLocal: underwritingFill.gross,
              underwritingFeeLocal: underwritingFill.fee,
              issuerNetLocal: underwritingFill.net,
            }
          : {}),
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
