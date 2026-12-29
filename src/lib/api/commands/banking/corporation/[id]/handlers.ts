import { isCeoActor } from "@/lib/corporations/ceoActor";
import { borrowerCreditFlag, type BorrowerPenaltyFields } from "@/lib/banking/rules/loanRecourse";
import {
  classifyBorrowerCreditTier,
  normalizeRiskTierPolicy,
} from "@/lib/banking/rules/riskTierPolicy";
import { computeBankSolvencyRunway } from "@/lib/banking/rules/solvencyRunway";
import { allowedPropOpeningAssets } from "@/lib/banking/rules/propAssets";
import { unbookedSovereignAssetIncome } from "@/lib/banking/rules/sovereignClaims";
import { unbookedNamedLoanOriginationFees } from "@/lib/banking/rules/namedOriginationFees";
import { NextResponse } from "next/server";
import { ObjectId, type WithId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { getDb } from "@/lib/mongodb";
import { withNoStore } from "@/lib/api/withNoStore";
import { requireAuth } from "@/lib/api/requireAuth";
import { handleRouteError } from "@/lib/api/errors";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { savingsReadsAuthoritative } from "@/lib/banking/rules/policy";
import { lifecycleStage, stageActions } from "@/lib/banking/rules/lifecycle";
import {
  checkCharterEligibility,
  previewCharterSwitch,
  loadCharterCapitalRequirements,
  isChairOfCurrencyBank,
} from "@/lib/banking/charter";
import { getLegalCharterTypes } from "@/lib/banking/separationLaw";
import { getRateCorridors } from "@/lib/banking/regulationQ";
import { getEffectiveBankRates } from "@/lib/banking/rates";
import { getReserveRequirement } from "@/lib/banking/reserves";
import {
  DEFAULT_BRANCH_CAPACITY_SHARE,
  getBankDepositCeiling,
  getBranchCapacityShare,
} from "@/lib/banking/capacityAllocation";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import {
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { loadSovereignCouponIssuerArrears } from "@/lib/banking/sovereignCouponIssuerArrears";
import { getAllFundDefinitions } from "@/lib/indexFunds/fundDefinitions";
import {
  cashBackedDeposits,
  getCashReserves,
  requiredReserves,
  upstreamCapacity,
} from "@/lib/banking/bankCash";
import { buildRiskReadout } from "@/lib/banking/rules/riskReadout";
import { bankBalanceSheet, explainBankCaps } from "@/lib/banking/rules/balanceSheet";
import { buildBankOutlook } from "@/lib/banking/outlook";
import { isDepositTakingCharter } from "@/lib/banking/charterKinds";
import { charterMay } from "@/lib/banking/rules/capabilities";
import { getCurrentTurn } from "@/lib/currentTurn";
import { loanCharterEpochFilter } from "@/lib/banking/loanEpoch";
import { getBankDepositorBook } from "@/lib/banking/depositorBook";
import { getBankTreasuryOverview } from "@/lib/banking/bankTreasury";
import {
  CREDIT_BANDS,
  DEFAULT_LENDING_PROFILE,
  LEGACY_BAND,
  bandOriginationTargets,
  bandsForProfile,
  getCreditBand,
} from "@/lib/banking/rules/creditBands";

import type { BankCharter, BankCharterType, BankLoan } from "@/lib/db/types/bank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { interbankLoansCollection } from "@/lib/db/repositories/interbankLoans";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * The household loan book grouped by credit band, best credit first.
 *
 * Every band the profile is open to appears even at zero outstanding, so the
 * table shows the shape of the book the bank is building rather than only the
 * rows that happen to be non-empty — a band sitting at zero because it has not
 * ramped yet reads very differently from one that is closed.
 *
 * Tranches originated before the split carry no band and are reported under
 * `LEGACY_BAND` with `isLegacy`, so the console can say plainly that those are
 * running off at their original rate rather than pretending they were rated.
 */
function buildHouseholdBook(
  bulk: BankLoan[],
  charter: BankCharter | null | undefined,
  inputs?: { lendingRatePercent: number; fundingCapacity: number }
) {
  // Where the next banking turn steers each band, from the same helper the
  // turn enforces: an open band at zero with a positive target is building, a
  // closed band with a balance is running off, and the gap between outstanding
  // and target is what the CEO's stance is doing.
  const targets =
    inputs !== undefined
      ? new Map(
          bandOriginationTargets({
            fundingCapacity: inputs.fundingCapacity,
            lendingRatePercent: inputs.lendingRatePercent,
            profile: charter?.lendingProfile,
          }).map((t) => [t.band, t] as const)
        )
      : null;
  const openBands = new Set(bandsForProfile(charter?.lendingProfile).map((b) => b.id));

  const rows = CREDIT_BANDS.map((band) => {
    const banded = bulk.filter((loan) => loan.creditBand === band.id);
    const legacy = band.id === LEGACY_BAND ? bulk.filter((loan) => !loan.creditBand) : [];
    const outstanding =
      banded.reduce((sum, l) => sum + Math.max(0, l.outstanding ?? 0), 0) +
      legacy.reduce((sum, l) => sum + Math.max(0, l.outstanding ?? 0), 0);

    // Weighted by outstanding: an average that ignored size would let a nearly
    // repaid tranche drag the reported rate as hard as the whole book.
    const all = [...banded, ...legacy];
    const weightedRate =
      outstanding > 0
        ? all.reduce((sum, l) => sum + Math.max(0, l.outstanding ?? 0) * (l.ratePercent ?? 0), 0) /
          outstanding
        : null;

    return {
      band: band.id,
      outstanding,
      ratePercent: weightedRate,
      expectedDefaultRatePercent: band.defaultRatePercent,
      demandShare: band.demandShare,
      open: openBands.has(band.id),
      /** Outstanding the next turns steer this band toward; null when not computable. */
      target: targets?.get(band.id)?.target ?? null,
      isLegacy: legacy.length > 0,
      tranches: all.length,
    };
  });

  const total = rows.reduce((sum, r) => sum + r.outstanding, 0);
  return {
    rows,
    total,
    lendingProfile: charter?.lendingProfile ?? DEFAULT_LENDING_PROFILE,
    // Blended cost of the book, for the one-line summary above the table.
    blendedRatePercent:
      total > 0
        ? rows.reduce((sum, r) => sum + r.outstanding * (r.ratePercent ?? 0), 0) / total
        : null,
    blendedExpectedDefaultPercent:
      total > 0
        ? rows.reduce(
            (sum, r) => sum + r.outstanding * getCreditBand(r.band).defaultRatePercent,
            0
          ) / total
        : null,
  };
}

// GET /api/banking/corporation/[id] - Bank console payload for a corporation.
// Auth: requireAuth
// Errors: 401, 404
async function handleGET(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const db = await getDb();
    const resolved = await resolveCorporation(db, id, {
      bankPropForexFee: 0,
      bankPropForexVolume: 0,
    });
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const policy = await loadBankingPolicy(db);
    const privateEnabled = policy.privateBanking;
    const propTradingEnabled = policy.propTrading;

    const ownsFinancial = !!(await corporateSectorsCollection(db).findOne(
      { corporationId: corporation._id, sectorType: "financial" },
      { projection: { _id: 1 } }
    ));

    const charter = corporation.bankCharter;
    const hasActiveCharter = charter?.status === "active";
    const unbookedBankAssetIncome = charter
      ? unbookedSovereignAssetIncome(charter)
      : { couponIncome: 0, realizedGain: 0 };
    const unbookedNamedFees = charter ? unbookedNamedLoanOriginationFees(charter) : 0;
    const visible = ownsFinancial || hasActiveCharter;

    if (!visible) {
      return NextResponse.json({
        privateBankingEnabled: privateEnabled,
        bankPropTradingEnabled: propTradingEnabled,
        primaryUnderwritingEnabled: policy.primaryUnderwriting === true,
        ...(policy.primaryUnderwriting
          ? { underwritingReceipts: corporation.bankUnderwritingReceipts ?? [] }
          : {}),
        bankTreasuryEnabled: policy.bankTreasury,
        bankTreasury: null,
        bankPropForexFeesEnabled: policy.propForexFees,
        ...(policy.advancedCharters
          ? { propAssetOptions: allowedPropOpeningAssets(true, corporation.ceoType) }
          : {}),
        visible: false,
        isCeo: false,
        isAdmin: auth.user.isAdmin === true,
        isChair: false,
        canMutate: false,
        canIssueCharter: false,
        canRevoke: false,
        corporation: {
          id: corporation._id.toString(),
          name: corporation.name,
          liquidCapital: corporation.liquidCapital ?? 0,
          liquidCurrencyCode: resolveCorpLiquidCurrencyCode(corporation) ?? "USD",
          countryId: corporation.countryId,
          ownsFinancial,
        },
        currency: resolveCorpLiquidCurrencyCode(corporation) ?? "USD",
        legalCharterTypes: [],
        switchableTypes: [],
        eligibleTypes: [],
        eligibilityReasons: [],
        capitalRequirement: 0,
        corridors: null,
        reserveRatio: null,
        charter: null,
        rates: null,
        loans: [],
        interbankLoans: [],
        depositCeiling: null,
        primeRate: null,
        outlook: null,
      });
    }

    const currentTurn = await getCurrentTurn(db);
    const currency = (charter?.currency ??
      resolveCorpLiquidCurrencyCode(corporation) ??
      "USD") as CurrencyCode;
    // Prop-book coupons the issuer has not paid yet, by issuer country, so the
    // console can say who is behind rather than only how much was received.
    const sovereignCouponArrears =
      hasActiveCharter && charter
        ? await loadSovereignCouponIssuerArrears({
            db,
            corporationId: corporation._id.toString(),
            currentTurn,
            displayCurrency: currency,
            rates: await loadFxRatesByCurrency(db),
            propBookOnly: true,
          })
        : [];
    const bankTreasury =
      policy.bankTreasury && hasActiveCharter && charter
        ? await getBankTreasuryOverview(db, corporation._id, policy, currentTurn)
        : null;
    const countryId = getCountryIdForCurrency(currency);
    const legalTypes = await getLegalCharterTypes(db, countryId);
    // Per type: an investment charter posts a fraction of the retail bar,
    // because it has no depositors for that capital to stand in front of.
    const capitalRequirements = await loadCharterCapitalRequirements(db, currency);
    const { retail: retailRequirement, investment: investmentRequirement } = capitalRequirements;
    const capitalRequirement = retailRequirement;
    const corridors = await getRateCorridors(db, countryId);
    const reserveRatio = await getReserveRequirement(db, currency);
    // Once the currency's savings accounts are the book of record, player
    // deposits held here are cash-backed liabilities and every line below
    // (reserves, headroom, ceiling, the run line) counts them.
    const sheetOptions = {
      playerDepositsAreLiabilities: savingsReadsAuthoritative(policy, currency),
    };

    const ceoAuth = await requireCeoOrDirectingParent(db, corporation, auth.user);
    const isCeo = ceoAuth.ok;
    const isAdmin = auth.user.isAdmin === true;
    let isChair = false;
    if (auth.user.character && hasActiveCharter && charter) {
      isChair = await isChairOfCurrencyBank(db, auth.user.character._id, charter.currency);
    }

    const depositorBook =
      hasActiveCharter && charter && isDepositTakingCharter(charter)
        ? await getBankDepositorBook(db, corporation._id, currency, policy, {
            isCeo,
            isAdmin,
            isChair,
          })
        : null;

    let eligibilityReasons: string[] = [];
    const eligibleTypes: BankCharterType[] = [];
    if (!hasActiveCharter && privateEnabled) {
      for (const type of legalTypes) {
        const result = await checkCharterEligibility(db, corporation, type, currency, {
          capitalRequirements,
        });
        if (result.eligible) {
          eligibleTypes.push(type);
        } else if (eligibilityReasons.length === 0) {
          eligibilityReasons = result.reasons;
        }
      }
    }

    const switchableTypes: BankCharterType[] = [];
    if (hasActiveCharter && isCeo && privateEnabled) {
      for (const type of legalTypes) {
        const preview = await previewCharterSwitch(db, corporation, type, currentTurn, {
          capitalRequirements,
        });
        if (preview.allowed) switchableTypes.push(type);
      }
    }

    let rates: { depositRatePercent: number; lendingRatePercent: number } | null = null;
    if (hasActiveCharter && charter) {
      rates = await getEffectiveBankRates(db, charter);
    }

    let loans: BankLoan[] = [];
    let householdLoans: BankLoan[] = [];
    if (hasActiveCharter && charter) {
      const bankLoans = bankLoansCollection(db);
      const charterLoans = {
        bankCorporationId: corporation._id,
        ...loanCharterEpochFilter(charter.charteredTurn),
      };
      // The history list has a page limit. Outstanding household tranches can
      // stay active long after their origination falls outside that list.
      [loans, householdLoans] = await Promise.all([
        bankLoans.find(charterLoans).sort({ originatedTurn: -1 }).limit(200).toArray(),
        bankLoans
          .find({
            ...charterLoans,
            borrowerType: "npcBulk",
            status: { $in: ["current", "arrears"] },
          })
          .toArray(),
      ]);
    }

    const interbankLoans =
      hasActiveCharter && propTradingEnabled
        ? await interbankLoansCollection(db)
            .find({
              $or: [
                { lenderCorporationId: corporation._id },
                { borrowerCorporationId: corporation._id },
              ],
              status: "current",
            })
            .sort({ originatedTurn: -1 })
            .limit(100)
            .toArray()
        : [];

    // Live capacity x equity cap, not the cached turn stamp. The cached ceiling can be stale until the next bankingTurn, so the console must show the number the next turn will use.
    const sheet =
      hasActiveCharter && charter
        ? bankBalanceSheet({
            charter,
            reserveRatio: reserveRatio ?? 0,
            capacityCeiling: await getBankDepositCeiling(db, corporation),
            ...sheetOptions,
          })
        : null;
    const depositCeiling = sheet ? sheet.depositCeiling : null;

    const canSeeLoanBook = isCeo || isAdmin || isChair;
    const viewerCharacterId = auth.user.character?._id;
    const corporateBorrowerIds = new Set(
      loans
        .filter((loan) => loan.borrowerType === "corporation" && loan.borrowerId)
        .map((loan) => loan.borrowerId!.toString())
    );
    for (const loan of interbankLoans) {
      corporateBorrowerIds.add(loan.borrowerCorporationId.toString());
    }
    const borrowerCorporations =
      !canSeeLoanBook && corporateBorrowerIds.size > 0 && ObjectId.isValid(auth.user.userId)
        ? await corporationsCollection(db)
            .find({
              _id: { $in: [...corporateBorrowerIds].map((id) => new ObjectId(id)) },
              userId: new ObjectId(auth.user.userId),
            })
            .project<
              WithId<
                Pick<Corporation, "userId" | "ceoId" | "ceoType" | "ceoVacant" | "caretakerCeo">
              >
            >({ userId: 1, ceoId: 1, ceoType: 1, ceoVacant: 1, caretakerCeo: 1 })
            .toArray()
        : [];
    const viewerCorporationIds = new Set(
      borrowerCorporations
        .filter((borrower) => isCeoActor(borrower, auth.user))
        .map((borrower) => borrower._id.toString())
    );
    const visibleLoans = canSeeLoanBook
      ? loans
      : loans.filter(
          (loan) =>
            loan.borrowerId &&
            ((loan.borrowerType === "character" && loan.borrowerId.equals(viewerCharacterId)) ||
              (loan.borrowerType === "corporation" &&
                viewerCorporationIds.has(loan.borrowerId.toString())))
        );
    const visibleInterbankLoans = canSeeLoanBook
      ? interbankLoans
      : interbankLoans.filter((loan) =>
          viewerCorporationIds.has(loan.borrowerCorporationId.toString())
        );

    // The UI prints borrower and blacklist names, not raw ObjectId hex.
    // Resolve names once here so both surfaces render people and companies.
    const blacklistVisible = isCeo || isAdmin || isChair;
    const rawBlacklist = charter?.blacklist;
    const characterIdsToName = new Set<string>();
    const corporationIdsToName = new Set<string>();
    for (const loan of visibleLoans) {
      if (!loan.borrowerId) continue;
      if (loan.borrowerType === "character") characterIdsToName.add(loan.borrowerId.toString());
      if (loan.borrowerType === "corporation") corporationIdsToName.add(loan.borrowerId.toString());
    }
    if (blacklistVisible && rawBlacklist) {
      for (const id of rawBlacklist.characterIds ?? []) characterIdsToName.add(id);
      for (const id of rawBlacklist.corporationIds ?? []) corporationIdsToName.add(id);
    }
    for (const loan of visibleInterbankLoans) {
      corporationIdsToName.add(loan.lenderCorporationId.toString());
      corporationIdsToName.add(loan.borrowerCorporationId.toString());
    }

    const [namedCharacters, namedCorporations] = await Promise.all([
      characterIdsToName.size > 0
        ? charactersCollection(db)
            .find(
              { _id: { $in: [...characterIdsToName].map((id) => new ObjectId(id)) } },
              {
                projection: {
                  name: 1,
                  sequentialId: 1,
                  loanDefaultCreditPenaltyUntilTurn: 1,
                  loanDefaultCount: 1,
                },
              }
            )
            .toArray()
        : Promise.resolve([]),
      corporationIdsToName.size > 0
        ? corporationsCollection(db)
            .find(
              { _id: { $in: [...corporationIdsToName].map((id) => new ObjectId(id)) } },
              {
                projection: {
                  name: 1,
                  sequentialId: 1,
                  tickerSymbol: 1,
                  creditRatingSnapshot: 1,
                  loanDefaultCreditPenaltyUntilTurn: 1,
                  loanDefaultCount: 1,
                },
              }
            )
            .toArray()
        : Promise.resolve([]),
    ]);
    const characterNames = new Map(namedCharacters.map((c) => [c._id.toString(), c]));
    const corporationNames = new Map(namedCorporations.map((c) => [c._id.toString(), c]));

    // Cross-bank outstanding debt load per named borrower in visibleLoans,
    // powering the Borrower Credit Dossier during loan review.
    const namedBorrowerFilterClauses: Array<Record<string, unknown>> = [];
    const dossierCharIds = [
      ...new Set(
        visibleLoans
          .filter((l) => l.borrowerType === "character" && l.borrowerId)
          .map((l) => l.borrowerId!.toString())
      ),
    ];
    const dossierCorpIds = [
      ...new Set(
        visibleLoans
          .filter((l) => l.borrowerType === "corporation" && l.borrowerId)
          .map((l) => l.borrowerId!.toString())
      ),
    ];
    if (dossierCharIds.length > 0) {
      namedBorrowerFilterClauses.push({
        borrowerType: "character",
        borrowerId: { $in: dossierCharIds.map((id) => new ObjectId(id)) },
      });
    }
    if (dossierCorpIds.length > 0) {
      namedBorrowerFilterClauses.push({
        borrowerType: "corporation",
        borrowerId: { $in: dossierCorpIds.map((id) => new ObjectId(id)) },
      });
    }
    const borrowerDebtByKey = new Map<
      string,
      { outstandingDebtLoad: number; activeLoanCount: number }
    >();
    if (namedBorrowerFilterClauses.length > 0) {
      try {
        const activeDebtLoans = await bankLoansCollection(db)
          .find(
            {
              status: { $in: ["current", "arrears", "defaulted"] },
              sbaLine: { $ne: true },
              $or: namedBorrowerFilterClauses,
            },
            { projection: { borrowerType: 1, borrowerId: 1, outstanding: 1 } }
          )
          .toArray();
        for (const row of activeDebtLoans) {
          if (!row.borrowerId) continue;
          const key = `${row.borrowerType}:${row.borrowerId.toString()}`;
          const prev = borrowerDebtByKey.get(key) ?? { outstandingDebtLoad: 0, activeLoanCount: 0 };
          prev.outstandingDebtLoad += Math.max(
            0,
            Number.isFinite(row.outstanding) ? row.outstanding : 0
          );
          prev.activeLoanCount += 1;
          borrowerDebtByKey.set(key, prev);
        }
      } catch {
        // Fallback cleanly to visible loans below if mock DB omits secondary find.
      }
    }

    function describeParty(
      type: string,
      id: string | null
    ): { id: string; name: string; sequentialId: number | null; ticker?: string | null } | null {
      if (!id) return null;
      if (type === "character") {
        const c = characterNames.get(id);
        return c ? { id, name: c.name, sequentialId: c.sequentialId ?? null } : null;
      }
      const c = corporationNames.get(id);
      return c
        ? {
            id,
            name: c.name,
            sequentialId: c.sequentialId ?? null,
            ticker: c.tickerSymbol ?? null,
          }
        : null;
    }

    // Who a bank refuses is its own business, not a public shaming list. Only
    // the CEO, an admin, or the chartering currency's chair sees the entries.
    const fundNames = new Map(getAllFundDefinitions().map((f) => [f.slug, f.name]));
    const blacklist =
      blacklistVisible && rawBlacklist
        ? {
            corporations: (rawBlacklist.corporationIds ?? []).map(
              (id) =>
                describeParty("corporation", id) ?? { id, name: "Unknown", sequentialId: null }
            ),
            characters: (rawBlacklist.characterIds ?? []).map(
              (id) => describeParty("character", id) ?? { id, name: "Unknown", sequentialId: null }
            ),
            indexFunds: (rawBlacklist.indexFundIds ?? []).map((slug) => ({
              slug,
              name: fundNames.get(slug) ?? slug,
            })),
          }
        : null;

    // Funding the per-band targets from the same base the turn uses: the
    // cash-backed deposit base after the reserve requirement, less everything
    // already lent outside the household book. The turn reads live depositors;
    // the console reads the balance sheet, so this is the same derivation from
    // console-visible inputs, not a second formula.
    const npcOutstanding = householdLoans.reduce(
      (sum, loan) => sum + Math.max(0, loan.outstanding ?? 0),
      0
    );
    const householdTargetInputs =
      sheet && rates
        ? {
            lendingRatePercent: rates.lendingRatePercent,
            fundingCapacity: Math.max(
              0,
              sheet.cashBackedDeposits * (1 - (reserveRatio ?? 0)) -
                Math.max(0, sheet.totalLoans - npcOutstanding)
            ),
          }
        : undefined;

    // The household book, by rating, best credit first. This is what the
    // console used to be unable to show: the book was one lump with one rate,
    // so "NPC bulk outstanding (implied)" was genuinely all there was to say.
    // Per-band targets mirror the turn's funding derivation (deposit base
    // after reserves, less non-household loans) from console-visible inputs,
    // so each row shows where the stance is steering it, not just where it is.
    const householdBook = buildHouseholdBook(householdLoans, charter, householdTargetInputs);

    // What is about to kill this bank, and which lever moves it. Only
    // meaningful for a charter that actually takes deposits.
    const risk =
      hasActiveCharter && charter && isDepositTakingCharter(charter)
        ? buildRiskReadout({
            cashReserves: sheet?.cashReserves ?? 0,
            liquidSecurities: Math.max(0, charter.sovereignTreasuryMarkValue ?? 0),
            cashBackedDeposits: sheet?.cashBackedDeposits ?? 0,
            totalLoans: sheet?.totalLoans ?? 0,
            reserveRatioRequired: reserveRatio ?? 0,
            confidence: charter.confidence ?? 1,
            band: charter.warningBand ?? "green",
          })
        : null;

    // Next turn if the CEO changes nothing, replayed from the rule modules.
    // Additive presentation: the turn pipeline never reads this object.
    const weakestTerm =
      risk && risk.terms.length > 0
        ? risk.terms.reduce((a, b) =>
            a.max > 0 && b.max > 0 ? (a.contribution / a.max <= b.contribution / b.max ? a : b) : a
          )
        : null;
    const outlook =
      hasActiveCharter && charter && rates && sheet
        ? await buildBankOutlook(db, {
            corporationIdHex: corporation._id.toString(),
            charter,
            currency,
            currentTurn,
            reserveRatio: reserveRatio ?? 0,
            rates,
            sheet,
            loans: [...loans.filter((loan) => loan.borrowerType !== "npcBulk"), ...householdLoans],
            interbankLoans,
            weakestTermLever: weakestTerm
              ? { key: weakestTerm.key, lever: weakestTerm.lever }
              : null,
            currentBand: charter.warningBand ?? "green",
            playerDepositsAreLiabilities: sheetOptions.playerDepositsAreLiabilities,
          })
        : null;

    const normalizedRiskTierPolicy = normalizeRiskTierPolicy(charter?.riskTierPolicy);
    const solvencyRunway =
      hasActiveCharter && charter && sheet
        ? computeBankSolvencyRunway({
            cashReserves: sheet.cashReserves,
            liquidSecurities: Math.max(0, charter.sovereignTreasuryMarkValue ?? 0),
            requiredReserves: sheet.requiredReserves,
            bookEquity: sheet.bookEquity,
            npcDeposits: charter.npcDeposits ?? 0,
            lastBankingIncome: charter.lastBankingIncome ?? 0,
            warningBand: charter.warningBand ?? "green",
            confidence: charter.confidence ?? 1,
            insolventSinceTurn: charter.insolventSinceTurn ?? null,
            undercapitalizedSinceTurn: charter.undercapitalizedSinceTurn ?? null,
            currentTurn,
          })
        : null;

    return NextResponse.json({
      privateBankingEnabled: privateEnabled,
      bankPropTradingEnabled: propTradingEnabled,
      primaryUnderwritingEnabled: policy.primaryUnderwriting === true,
      ...(policy.primaryUnderwriting
        ? { underwritingReceipts: corporation.bankUnderwritingReceipts ?? [] }
        : {}),
      bankTreasuryEnabled: policy.bankTreasury,
      bankTreasury,
      bankPropForexFeesEnabled: policy.propForexFees,
      ...(policy.advancedCharters
        ? { propAssetOptions: allowedPropOpeningAssets(true, corporation.ceoType) }
        : {}),
      visible: true,
      depositorBook,
      isCeo,
      isAdmin,
      isChair,
      canMutate: isCeo && privateEnabled,
      canIssueCharter: isCeo && privateEnabled && eligibleTypes.length > 0,
      canRevoke:
        (isAdmin || (isChair && corporation.userId?.toString() !== auth.user.userId)) &&
        privateEnabled &&
        hasActiveCharter,
      corporation: {
        id: corporation._id.toString(),
        name: corporation.name,
        liquidCapital: corporation.liquidCapital ?? 0,
        liquidCurrencyCode: resolveCorpLiquidCurrencyCode(corporation) ?? "USD",
        countryId: corporation.countryId,
        ownsFinancial,
      },
      currency,
      ...(sovereignCouponArrears.length > 0 ? { sovereignCouponArrears } : {}),
      // Drives the charter-switch cooldown countdown in the console.
      currentTurn,
      legalCharterTypes: legalTypes,
      switchableTypes,
      eligibleTypes,
      eligibilityReasons,
      capitalRequirement,
      capitalRequirementByType: {
        retail: retailRequirement,
        universal: retailRequirement,
        investment: investmentRequirement,
      },
      corridors,
      reserveRatio,
      depositCeiling,
      defaultBranchCapacityShare: DEFAULT_BRANCH_CAPACITY_SHARE,
      // Catalog for the blacklist fund picker, so the CEO chooses a fund by
      // name instead of typing its slug.
      blacklistableFunds: blacklistVisible
        ? getAllFundDefinitions()
            .map((f) => ({ slug: f.slug, name: f.name }))
            .sort((a, b) => a.name.localeCompare(b.name))
        : undefined,
      charter:
        hasActiveCharter && charter
          ? {
              type: charter.type,
              status: charter.status,
              currency: charter.currency,
              charteredTurn: charter.charteredTurn,
              postedCapital: charter.postedCapital,
              depositOffset: charter.depositOffset,
              lendingOffset: charter.lendingOffset,
              // Inside the read cohort the deposit total is the live sum of the
              // two cash-backed books rather than the per-turn aggregate, which
              // lags every holder change until the next banking pass.
              totalDeposits: sheetOptions.playerDepositsAreLiabilities
                ? cashBackedDeposits(charter, sheetOptions)
                : (charter.totalDeposits ?? 0),
              totalLoans: charter.totalLoans ?? 0,
              npcDeposits: charter.npcDeposits ?? 0,
              playerDeposits: charter.playerDeposits ?? 0,
              pointerDeposits: sheet ? sheet.pointerDeposits : null,
              cashBackedDeposits: sheet ? sheet.cashBackedDeposits : null,
              capacityCeiling: sheet ? sheet.capacityCeiling : null,
              equityCeiling: sheet ? sheet.equityCeiling : null,
              depositCeilingBinds: sheet ? sheet.depositCeilingBinds : null,
              bookEquity: sheet ? sheet.bookEquity : null,
              fundingCapacity: householdTargetInputs?.fundingCapacity ?? null,
              cashReserves: getCashReserves(charter),
              sovereignTreasuryMarkValue: charter.sovereignTreasuryMarkValue ?? 0,
              lastBankingIncome:
                (charter.lastBankingIncome ?? 0) +
                unbookedBankAssetIncome.couponIncome +
                unbookedBankAssetIncome.realizedGain +
                unbookedNamedFees,
              lastBankingIncomeTurn: charter.lastBankingIncomeTurn ?? null,
              // Per-turn split behind the net: magnitudes in charter currency,
              // stamped by the same banking pass. Absent on charters last
              // processed before the split existed: read as zero, never null,
              // so the console can always do arithmetic.
              lastBankingDepositInterest: charter.lastBankingDepositInterest ?? 0,
              lastBankingLoanInterest: charter.lastBankingLoanInterest ?? 0,
              lastBankingSovereignCouponIncome:
                (charter.lastBankingSovereignCouponIncome ?? 0) +
                unbookedBankAssetIncome.couponIncome,
              lastBankingTreasuryRealizedGain:
                (charter.lastBankingTreasuryRealizedGain ?? 0) +
                unbookedBankAssetIncome.realizedGain,
              lastBankingLoanOriginationFees:
                (charter.lastBankingLoanOriginationFees ?? 0) + unbookedNamedFees,
              lastBankingNamedLoanOriginationFees:
                (charter.lastBankingNamedLoanOriginationFees ?? 0) + unbookedNamedFees,
              lastBankingUnderwritingFees: charter.lastBankingUnderwritingFees ?? 0,
              loanOriginationFeesLifetime: charter.loanOriginationFeesLifetime ?? 0,
              autoUpstreamPercent: charter.autoUpstreamPercent ?? 0,
              lastBankingInterbankInterestPaid: charter.lastBankingInterbankInterestPaid ?? 0,
              lastBankingInterbankInterestReceived:
                charter.lastBankingInterbankInterestReceived ?? 0,
              lastBankingFacilityInterest: charter.lastBankingFacilityInterest ?? 0,
              lastBankingInsurancePremium: charter.lastBankingInsurancePremium ?? 0,
              lastBankingWriteoffs: charter.lastBankingWriteoffs ?? 0,
              requiredReserves: requiredReserves(charter, reserveRatio ?? 0, sheetOptions),
              upstreamCapacity: upstreamCapacity(charter, reserveRatio ?? 0, sheetOptions),
              lendingProfile: charter.lendingProfile ?? DEFAULT_LENDING_PROFILE,
              riskTierPolicy: normalizedRiskTierPolicy,
              insolventSinceTurn: charter.insolventSinceTurn ?? null,
              undercapitalizedSinceTurn: charter.undercapitalizedSinceTurn ?? null,
              discountWindowDebt: charter.discountWindowDebt ?? 0,
              discountWindowArrears: charter.discountWindowArrears ?? 0,
              cbMarginArrears: charter.cbMarginArrears ?? 0,
              capitalStanding: charter.capitalStanding ?? null,
              capitalRatio: charter.capitalRatio ?? null,
              stressedCapitalRatio: charter.stressedCapitalRatio ?? null,
              appliedStressLossFraction: charter.appliedStressLossFraction ?? null,
              charterSwitchCooldownUntilTurn: charter.charterSwitchCooldownUntilTurn ?? null,
              confidence: charter.confidence ?? null,
              warningBand: charter.warningBand ?? null,
              panicTurns: charter.panicTurns ?? 0,
              branchCapacityShare: charterMay(charter, "branchNetwork")
                ? getBranchCapacityShare(charter)
                : 0,
              requireApproval: charter.requireApproval === true,
              depositCeiling: depositCeiling ?? 0,
              interbankDebt: charter.interbankDebt ?? 0,
              cbMarginDebt: charter.cbMarginDebt ?? 0,
              propBookMarkValue: charter.propBookMarkValue ?? 0,
              propBook: (charter.propBook ?? []).map((p) => ({
                asset: p.asset,
                ref: p.ref,
                units: p.units,
                costBasis: p.costBasis,
                markValue: p.markValue ?? null,
              })),
              blacklist,
            }
          : null,
      // Every cap a player can hit, with the formula and the numbers currently
      // in it. Tickets 1090, 1111 and 1113 are all the same complaint: the
      // console showed a number that blocked an action and never said where the
      // number came from, so the only way to learn a cap was to hit it. These
      // come from the same computation that enforces them, so the explanation
      // cannot drift from the rule.
      caps: sheet
        ? explainBankCaps(sheet, { depositTaking: isDepositTakingCharter(charter) })
        : null,
      rates,
      loans: visibleLoans.map((loan) => {
        const borrowerIdStr = loan.borrowerId?.toString() ?? null;
        const borrowerDoc:
          (BorrowerPenaltyFields & { creditRatingSnapshot?: string | null }) | undefined =
          borrowerIdStr && loan.borrowerType === "character"
            ? (characterNames.get(borrowerIdStr) as BorrowerPenaltyFields | undefined)
            : borrowerIdStr && loan.borrowerType === "corporation"
              ? (corporationNames.get(borrowerIdStr) as
                  (BorrowerPenaltyFields & { creditRatingSnapshot?: string | null }) | undefined)
              : undefined;
        const isNamed = loan.borrowerType === "character" || loan.borrowerType === "corporation";
        const flag = isNamed ? borrowerCreditFlag(borrowerDoc, currentTurn) : null;
        const creditTier = flag ? classifyBorrowerCreditTier(flag) : null;
        const debtSummary =
          isNamed && borrowerIdStr
            ? (borrowerDebtByKey.get(`${loan.borrowerType}:${borrowerIdStr}`) ?? {
                outstandingDebtLoad:
                  loan.status === "current" ||
                  loan.status === "arrears" ||
                  loan.status === "defaulted"
                    ? Math.max(0, loan.outstanding ?? 0)
                    : 0,
                activeLoanCount:
                  loan.status === "current" ||
                  loan.status === "arrears" ||
                  loan.status === "defaulted"
                    ? 1
                    : 0,
              })
            : null;
        const penaltyTurnsRemaining =
          flag?.active && flag.penaltyUntilTurn != null
            ? Math.max(0, flag.penaltyUntilTurn - currentTurn)
            : 0;
        const tierSpreadAddOnPp = creditTier
          ? normalizedRiskTierPolicy[creditTier].spreadAddOnPp
          : 0;
        return {
          id: loan._id.toString(),
          borrowerType: loan.borrowerType,
          borrower: describeParty(loan.borrowerType, borrowerIdStr),
          creditBand: loan.creditBand ?? null,
          principal: loan.principal,
          outstanding: loan.outstanding,
          ratePercent: loan.ratePercent,
          originatedTurn: loan.originatedTurn,
          termTurns: loan.termTurns,
          status: loan.status,
          arrearsTurns: loan.arrearsTurns ?? 0,
          defaultedAtTurn: loan.defaultedAtTurn ?? null,
          defaultReason: loan.defaultReason ?? null,
          writtenOffAmount: loan.writtenOffAmount ?? null,
          writtenOffAtTurn: loan.writtenOffAtTurn ?? null,
          restructuredAtTurn: loan.restructuredAtTurn ?? null,
          borrowerCreditFlag: flag,
          borrowerDossier:
            isNamed && flag && creditTier && debtSummary
              ? {
                  creditTier,
                  defaultCount: flag.defaultCount,
                  activePenalty: flag.active,
                  penaltyUntilTurn: flag.penaltyUntilTurn,
                  penaltyTurnsRemaining,
                  outstandingDebtLoad: Math.round(debtSummary.outstandingDebtLoad),
                  activeLoanCount: debtSummary.activeLoanCount,
                  quotedRiskAdjustedApr: loan.ratePercent,
                  tierSpreadAddOnPp,
                  creditRating:
                    loan.borrowerType === "corporation"
                      ? (borrowerDoc?.creditRatingSnapshot ?? null)
                      : null,
                }
              : null,
        };
      }),
      solvencyRunway,
      // The household book, best credit first. Per-band targets mirror the turn's funding derivation (deposit base after reserves, less non-household loans), so each row shows where the stance is steering it, not just where it is.
      householdBook,
      // Where the charter is in its life and what that admits. The console
      // shows the stage and disables what the stage refuses, so a player is
      // told "impaired: no new exposure" rather than finding out from an error.
      lifecycle: {
        stage: lifecycleStage(charter),
        actions: stageActions(lifecycleStage(charter)),
      },
      risk,
      primeRate: outlook?.primeRate ?? null,
      outlook,
      interbankLoans: visibleInterbankLoans.map((loan) => ({
        id: loan._id.toString(),
        lenderCorporationId: loan.lenderCorporationId.toString(),
        borrowerCorporationId: loan.borrowerCorporationId.toString(),
        counterparty: describeParty(
          "corporation",
          loan.lenderCorporationId.equals(corporation._id)
            ? loan.borrowerCorporationId.toString()
            : loan.lenderCorporationId.toString()
        ),
        principal: loan.principal,
        outstanding: loan.outstanding,
        ratePercent: loan.ratePercent,
        originatedTurn: loan.originatedTurn,
        status: loan.status,
        role: loan.lenderCorporationId.equals(corporation._id)
          ? ("lender" as const)
          : ("borrower" as const),
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
