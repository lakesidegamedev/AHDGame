import { uniqueTurnHistory } from "@/lib/turn/rules/turnHistory";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { withNoStore } from "@/lib/api/withNoStore";
import { requireAuth } from "@/lib/api/requireAuth";
import { handleRouteError } from "@/lib/api/errors";
import { getRegisteredCountryIds } from "@/lib/country/registeredCountries";
import { COUNTRY_CONFIGS, getCountryDisplayName, type CountryId } from "@/lib/constants/countries";
import {
  COUNTRY_CURRENCY_MAP,
  getCountryIdForCurrency,
  getSeedCurrencyCode,
  type CurrencyCode,
} from "@/lib/constants/currencies";
import { currencyCentralBankUrl } from "@/lib/urls";
import { getBankId } from "@/lib/centralBank/helpers";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { savingsReadsAuthoritative } from "@/lib/banking/rules/policy";
import { lifecycleStage } from "@/lib/banking/rules/lifecycle";
import { effectiveBankRatesFromPrime } from "@/lib/banking/rates";
import { privateHolderSavingsApyPercent } from "@/lib/banking/rules/rates";
import { cashBackedDeposits } from "@/lib/banking/bankCash";
import { bankBalanceSheet } from "@/lib/banking/rules/balanceSheet";
import { borrowerCreditFlag, type BorrowerPenaltyFields } from "@/lib/banking/rules/loanRecourse";
import {
  classifyBorrowerCreditTier,
  normalizeRiskTierPolicy,
  type BorrowerCreditTier,
  type RiskTierLendingPolicy,
} from "@/lib/banking/rules/riskTierPolicy";
import { computeBankSolvencyRunway, type SolvencyRunway } from "@/lib/banking/rules/solvencyRunway";
import { getLendableHeadroom } from "@/lib/banking/reserves";
import { namedLoanAvailableCash, namedLoanHeadroom } from "@/lib/banking/rules/loans";
import { quoteSba } from "@/lib/banking/sbaLine";
import { loadSbaOffer } from "@/lib/banking/sbaOffer";
import { relatedSbaLender, SBA_STRESS_TERM } from "@/lib/banking/rules/sba";
import { namedLoanPaymentDue } from "@/lib/banking/rules/lendingMath";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { loadCorporateUnderwritingMetrics } from "@/lib/banking/corporateUnderwritingLoader";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { canDirectSubsidiaryAsParent } from "@/lib/corporations/subsidiaries/authorization";
import { defaultReserveRequirement } from "@/lib/banking/rules/reserves";
import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";
import {
  averageCorpIncomePerTurnByIds,
  characterIncomeByLoanCurrencies,
  listBorrowerFacingLoans,
} from "@/lib/banking/lending";
import {
  fxRateMapToRecord,
  loadFxRatesByCurrency,
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { getCachedGameStateCore } from "@/lib/gameState";
import { loadCountryNameOverrides } from "@/lib/country/countryIdentity";
import { corporationPathIdFromDoc } from "@/lib/api/corporations/resolveQuery";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { Corporation } from "@/lib/db/types/corporation";
import type { Character } from "@/lib/db/types/character";
import type { BankCharterType } from "@/lib/db/types/bank";
import { savingsApyPercent } from "@/lib/currency/rules/savingsInterest";
import { loadCentralBankPricingAdjustment } from "@/lib/monetaryPolicy/centralBankPricing";
import type { ObjectId } from "mongodb";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";

// GET /api/banking/hub - World banking hub payload (CBs, private banks, savings, loans).
// Auth: requireAuth
// Errors: 401

const roundRatePercent = (rate: number) => Math.round(rate * 100) / 100;

type HubCentralBank = {
  currency: CurrencyCode;
  bankName: string;
  countryId: CountryId;
  countryName: string;
  href: string;
  primeRate: number;
  savingsApyPercent: number;
  isPrimary: boolean;
};

type HubPrivateBank = {
  corporationId: string;
  sequentialId: number | null;
  name: string;
  countryId: CountryId;
  countryName: string;
  currency: CurrencyCode;
  operatorType: "player" | "npp";
  charterType: BankCharterType;
  /** The bank's posted deposit rate (prime + offset). */
  depositRatePercent: number;
  /** What a saver earns holding savings here: the posted rate as the turn pays it. */
  saverApyPercent: number;
  lendingRatePercent: number;
  warningBand: "green" | "amber" | "red" | null;
  confidence: number | null;
  totalDeposits: number;
  cashReserves: number;
  lendableHeadroom: number;
  requireApproval?: boolean;
  riskTierPolicy?: RiskTierLendingPolicy;
  solvencyRunway?: SolvencyRunway;
  logoUrl?: string;
  ceoName: string | null;
  ceoAvatarUrl: string | null;
  ceoBorderKey?: string | null;
  ceoTintColor?: string | null;
  href: string;
};

type SavingsOption = {
  holder: "centralBank" | string;
  label: string;
  depositRatePercent: number;
};

type HubSavingsRow = {
  currency: CurrencyCode;
  balance: number;
  currentHolder: "centralBank" | string;
  options: SavingsOption[];
};

async function handleGET() {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    // Runtime renames and pricing adjustments are independent of the bank list.
    const [policy, registered, gameState, banks, nameOverrides] = await Promise.all([
      loadBankingPolicy(db),
      getRegisteredCountryIds(db),
      getCachedGameStateCore(db),
      centralBanksCollection(db)
        .find({})
        .project<
          Pick<
            CentralBank,
            | "_id"
            | "countryId"
            | "primeRate"
            | "intorgId"
            | "bankReserveRequirement"
            | "inflationHistory"
          > & { name?: string }
        >({
          _id: 1,
          countryId: 1,
          name: 1,
          primeRate: 1,
          inflationHistory: 1,
          intorgId: 1,
          bankReserveRequirement: 1,
        })
        .toArray(),
      loadCountryNameOverrides(db),
    ]);
    const currentTurn = gameState?.currentTurn ?? 1;
    const centralBankPricing = await loadCentralBankPricingAdjustment(db, currentTurn);
    const countryName = (id: CountryId) =>
      nameOverrides[id] ?? getCountryDisplayName(id, gameState?.preset);

    const countryCurrency = (id: CountryId): CurrencyCode =>
      gameState?.preset !== undefined
        ? getSeedCurrencyCode(id, gameState.preset)
        : (COUNTRY_CURRENCY_MAP[id] ?? "USD");
    const privateEnabled = policy.privateBanking;
    const character = auth.user.character as Character | null | undefined;
    const primaryCountryId = (character?.countryId ?? "US") as CountryId;
    const primaryCurrency = countryCurrency(primaryCountryId);

    // One hub row per unique currency that a registered country uses.
    const currencies = new Set<CurrencyCode>();
    for (const id of registered) {
      const code = countryCurrency(id);
      if (code) currencies.add(code);
    }

    const bankById = new Map(banks.map((b) => [String(b._id), b]));
    // A currency's CB savings quote from the bank loaded above, priced as the
    // savings desk and savingsInterestTurn price it: half the real prime plus
    // the deposit bonus, rounded to the cent as the desk rounds it.
    const centralBankSavingsQuote = (currency: CurrencyCode) => {
      const bank = bankById.get(getBankId(getCountryIdForCurrency(currency)));
      const prime =
        typeof bank?.primeRate === "number" && Number.isFinite(bank.primeRate) ? bank.primeRate : 0;
      const latestInflation = uniqueTurnHistory(bank?.inflationHistory ?? []).at(-1)?.rate;
      const inflation =
        typeof latestInflation === "number" && Number.isFinite(latestInflation)
          ? latestInflation
          : 0;
      const apyPercent = roundRatePercent(
        savingsApyPercent(prime, inflation, centralBankPricing.depositBonusPercentPoints)
      );
      return { prime, inflation, apyPercent };
    };
    // What a saver earns with a private bank as holder, as the desk quotes it:
    // outside authoritative currencies the CB base still accrues on top of the
    // bank's premium.
    const privateHolderApyPercent = (currency: CurrencyCode, postedDepositRatePercent: number) => {
      const { prime, inflation, apyPercent } = centralBankSavingsQuote(currency);
      return roundRatePercent(
        privateHolderSavingsApyPercent(
          postedDepositRatePercent,
          savingsReadsAuthoritative(policy, currency),
          prime,
          inflation,
          apyPercent
        )
      );
    };
    const centralBanks: HubCentralBank[] = [];
    for (const currency of [...currencies].sort()) {
      const anchor = getCountryIdForCurrency(currency);
      if (
        !registered.includes(anchor) &&
        !registered.some((id) => countryCurrency(id) === currency)
      ) {
        continue;
      }
      const bankId = getBankId(anchor);
      const bank = bankById.get(bankId);
      const configRow = COUNTRY_CONFIGS[anchor];
      if (!configRow) continue;
      const quote = centralBankSavingsQuote(currency);
      centralBanks.push({
        currency,
        bankName: bank?.name ?? configRow.centralBank.name,
        countryId: anchor,
        countryName: countryName(anchor),
        href: currencyCentralBankUrl(currency),
        primeRate: quote.prime,
        savingsApyPercent: quote.apyPercent,
        isPrimary: currency === primaryCurrency,
      });
    }
    centralBanks.sort(
      (a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.bankName.localeCompare(b.bankName)
    );

    let privateBanks: HubPrivateBank[] = [];
    const savings: HubSavingsRow[] = [];
    let personalIncomeByCurrency: Partial<Record<CurrencyCode, number>> = {};
    let ceoCorporations: Array<{
      id: string;
      name: string;
      liquidCapital: number;
      incomePerTurn: number;
      currency: CurrencyCode;
    }> = [];
    let loans: Awaited<ReturnType<typeof listBorrowerFacingLoans>> = [];
    const personalCash: Partial<Record<CurrencyCode, number>> = {
      ...(character?.currencyBalances?.personal ?? {}),
    };
    if (
      character &&
      personalCash[primaryCurrency] == null &&
      !character.currencyBalances?.personal
    ) {
      personalCash[primaryCurrency] = character.cashOnHand ?? 0;
    }
    const savingsBalances: Partial<Record<CurrencyCode, number>> = {
      ...(character?.currencyBalances?.savings ?? {}),
    };
    let exchangeRates: Partial<Record<CurrencyCode, number>> = {};
    // Display-only FX for the hero totals: valuation rates back-fill the era
    // anchor for currencies with no live row, so the total never silently
    // drops a bloc-currency balance. Transaction paths keep the live map.
    const displayFxRates: Partial<Record<CurrencyCode, number>> = character
      ? fxRateMapToRecord(await loadValuationFxRates(db))
      : {};
    const isAdmin = auth.user.isAdmin === true;

    type CharteredCorp = Pick<
      Corporation,
      | "_id"
      | "sequentialId"
      | "name"
      | "countryId"
      | "ceoId"
      | "userId"
      | "shareholders"
      | "ceoType"
      | "ceoVacant"
      | "logoUrl"
      | "bankCharter"
    >;
    let chartered: CharteredCorp[] = [];
    // Always load active charters for the private-bank table (flag on) and for
    // admin unwind (flag off is a freeze; admins still need the escape hatch).
    if (privateEnabled || isAdmin) {
      chartered = (await corporationsCollection(db)
        .find({ "bankCharter.status": "active" })
        .project({
          _id: 1,
          sequentialId: 1,
          name: 1,
          countryId: 1,
          ceoId: 1,
          userId: 1,
          shareholders: 1,
          ceoType: 1,
          ceoVacant: 1,
          logoUrl: 1,
          bankCharter: 1,
        })
        .toArray()) as CharteredCorp[];

      const characterCeoIds = chartered
        .filter((corp) => corp.ceoType !== "npp" && corp.ceoType !== "imperial")
        .map((corp) => corp.ceoId);
      const nppCeoIds = chartered
        .filter((corp) => corp.ceoType === "npp")
        .map((corp) => corp.ceoId);
      const imperialCeoIds = chartered
        .filter((corp) => corp.ceoType === "imperial")
        .map((corp) => corp.ceoId);
      const [characterCeoDocs, nppCeoDocs, imperialCeoDocs] = await Promise.all([
        characterCeoIds.length
          ? charactersCollection(db)
              .find({ _id: { $in: characterCeoIds } })
              .project({ _id: 1, name: 1, avatarUrl: 1, userId: 1 })
              .toArray()
          : [],
        nppCeoIds.length
          ? nppsCollection(db)
              .find({ _id: { $in: nppCeoIds } })
              .project({ _id: 1, name: 1, avatarUrl: 1 })
              .toArray()
          : [],
        imperialCeoIds.length
          ? imperialCharactersCollection(db)
              .find({ _id: { $in: imperialCeoIds } })
              .project({ _id: 1, name: 1, avatarUrl: 1 })
              .toArray()
          : [],
      ]);
      const ceoBorderMap = await fetchBordersByUserIds(
        db,
        characterCeoDocs
          .map((ceo) => ceo.userId)
          .filter((id): id is NonNullable<typeof id> => Boolean(id))
      );
      const ceoById = new Map([
        ...characterCeoDocs.map((ceo) => {
          const border = ceo.userId ? ceoBorderMap.get(ceo.userId.toString()) : undefined;
          return [
            ceo._id.toString(),
            {
              name: ceo.name,
              avatarUrl: ceo.avatarUrl ?? null,
              borderKey: border?.borderKey ?? null,
              tintColor: border?.tintColor ?? null,
            },
          ] as const;
        }),
        ...nppCeoDocs.map(
          (ceo) =>
            [
              ceo._id.toString(),
              {
                name: ceo.name,
                avatarUrl: ceo.avatarUrl ?? null,
                borderKey: null,
                tintColor: null,
              },
            ] as const
        ),
        ...imperialCeoDocs.map(
          (ceo) =>
            [
              ceo._id.toString(),
              {
                name: ceo.name,
                avatarUrl: ceo.avatarUrl ?? null,
                borderKey: null,
                tintColor: null,
              },
            ] as const
        ),
      ]);

      // Rates and reserve ratios come from the central banks loaded above, so
      // the table costs no query per charter (same resolution as
      // getEffectiveBankRates / getReserveRequirement).
      const bankForCurrency = (currency: CurrencyCode) =>
        bankById.get(getBankId(getCountryIdForCurrency(currency)));
      let eraDefaultReserve: number | undefined;
      const reserveByCurrency = new Map<CurrencyCode, number>();
      for (const currency of new Set(chartered.map((corp) => corp.bankCharter!.currency))) {
        const stored = bankForCurrency(currency)?.bankReserveRequirement;
        if (typeof stored === "number" && Number.isFinite(stored)) {
          reserveByCurrency.set(currency, stored);
          continue;
        }
        eraDefaultReserve ??= defaultReserveRequirement(await loadWorldEraUnitScale(db));
        reserveByCurrency.set(currency, eraDefaultReserve);
      }
      privateBanks = chartered.map((corp) => {
        const charter = corp.bankCharter!;
        const rates = effectiveBankRatesFromPrime(
          charter,
          bankForCurrency(charter.currency)?.primeRate
        );
        const countryId = (corp.countryId ??
          getCountryIdForCurrency(charter.currency)) as CountryId;
        const reserveRatio = reserveByCurrency.get(charter.currency)!;
        const playerDepositsAreLiabilities = savingsReadsAuthoritative(policy, charter.currency);
        const sheet = bankBalanceSheet({
          charter,
          reserveRatio,
          playerDepositsAreLiabilities,
        });
        const solvencyRunway = computeBankSolvencyRunway({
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
        });
        return {
          corporationId: corp._id.toString(),
          sequentialId: corp.sequentialId ?? null,
          name: corp.name,
          countryId,
          countryName: countryName(countryId),
          currency: charter.currency,
          operatorType: corp.ceoType === "npp" ? "npp" : "player",
          charterType: charter.type,
          stage: lifecycleStage(charter),
          depositRatePercent: rates.depositRatePercent,
          saverApyPercent: privateHolderApyPercent(charter.currency, rates.depositRatePercent),
          lendingRatePercent: rates.lendingRatePercent,
          warningBand: charter.warningBand ?? null,
          confidence: typeof charter.confidence === "number" ? charter.confidence : null,
          totalDeposits: playerDepositsAreLiabilities
            ? cashBackedDeposits(charter, { playerDepositsAreLiabilities: true })
            : (charter.totalDeposits ?? 0),
          cashReserves: namedLoanAvailableCash(charter, reserveRatio, {
            playerDepositsAreLiabilities,
          }),
          lendableHeadroom:
            charter.type === "investment"
              ? namedLoanHeadroom(charter, reserveRatio, {
                  playerDepositsAreLiabilities,
                })
              : getLendableHeadroom(charter, reserveRatio, {
                  playerDepositsAreLiabilities,
                }),
          requireApproval: charter.requireApproval === true,
          riskTierPolicy: normalizeRiskTierPolicy(charter.riskTierPolicy),
          solvencyRunway,
          logoUrl: corp.logoUrl,
          ceoName: corp.ceoVacant ? null : (ceoById.get(corp.ceoId.toString())?.name ?? null),
          ceoAvatarUrl: corp.ceoVacant
            ? null
            : (ceoById.get(corp.ceoId.toString())?.avatarUrl ?? null),
          ceoBorderKey: corp.ceoVacant
            ? null
            : (ceoById.get(corp.ceoId.toString())?.borderKey ?? null),
          ceoTintColor: corp.ceoVacant
            ? null
            : (ceoById.get(corp.ceoId.toString())?.tintColor ?? null),
          href: `/corporation/${corporationPathIdFromDoc({
            _id: corp._id as ObjectId,
            sequentialId: corp.sequentialId,
          })}?tab=bank`,
        };
      });
      privateBanks.sort(
        (a, b) =>
          Number(a.operatorType === "npp") - Number(b.operatorType === "npp") ||
          a.name.localeCompare(b.name)
      );
    }

    if (privateEnabled && character) {
      exchangeRates = fxRateMapToRecord(await loadFxRatesByCurrency(db));
      const balances = character.currencyBalances?.savings ?? {};
      const holders = character.currencyBalances?.savingsHolder ?? {};
      const depositTakers = privateBanks.filter(
        (b) => b.charterType === "retail" || b.charterType === "universal"
      );

      for (const cb of centralBanks) {
        const balance = balances[cb.currency] ?? 0;
        const currentHolder = (holders[cb.currency] ?? "centralBank") as "centralBank" | string;
        if (balance <= 0 && currentHolder === "centralBank") {
          // Still list currencies the player might open; keep rows with any activity or primary.
          if (cb.currency !== primaryCurrency) continue;
        }
        const options: SavingsOption[] = [
          {
            holder: "centralBank",
            label: `${cb.bankName} (central bank)`,
            depositRatePercent: cb.savingsApyPercent,
          },
          ...depositTakers
            .filter((b) => b.currency === cb.currency)
            .map((b) => ({
              holder: b.corporationId,
              label: b.name,
              depositRatePercent: b.saverApyPercent,
            })),
        ];
        savings.push({
          currency: cb.currency,
          balance,
          currentHolder,
          options,
        });
      }

      const corpProjection = {
        _id: 1,
        name: 1,
        sequentialId: 1,
        liquidCapital: 1,
        liquidCurrencyCode: 1,
        countryId: 1,
        userId: 1,
        ceoId: 1,
        ceoType: 1,
        caretakerCeo: 1,
        ceoVacant: 1,
        suspended: 1,
        nppInsolventSinceTurn: 1,
        creditRatingSnapshot: 1,
        shareholders: 1,
        totalShares: 1,
        sharePrice: 1,
        bankCharter: 1,
        ownershipState: 1,
        superShareMultiplier: 1,
        subsidiaryFormalizedAtTurn: 1,
        countryOwnerId: 1,
        imfBailoutActive: 1,
        imfFacilityPrincipalOutstanding: 1,
        imfFacilityAnnualRate: 1,
        imfFacilityAmortizationTurnsRemaining: 1,
        imfFacilityIncomeCaptureFraction: 1,
        operatingCashArrearsByCurrency: 1,
        federalTaxArrearsAnchorByCountry: 1,
        loanDefaultCount: 1,
        loanDefaultCreditPenaltyUntilTurn: 1,
      };
      const rawOwned = await corporationsCollection(db)
        .find({ userId: character.userId })
        .project<Corporation>(corpProjection)
        .toArray();
      const directCeoCorps = rawOwned.filter((c) => isCeoActor(c, auth.user));
      const directCeoIds = directCeoCorps.map((c) => c._id);
      const rawDirectedCandidates =
        directCeoIds.length > 0
          ? await corporationsCollection(db)
              .find({
                _id: { $nin: directCeoIds },
                subsidiaryFormalizedAtTurn: { $exists: true },
                $or: [{ ceoVacant: true }, { ceoType: "npp" }],
                "shareholders.corporationId": { $in: directCeoIds },
              })
              .project<Corporation>(corpProjection)
              .toArray()
          : [];
      const directedFlags = await Promise.all(
        rawDirectedCandidates.map((sub) => canDirectSubsidiaryAsParent(db, auth.user, sub))
      );
      const directedSubs = rawDirectedCandidates.filter((_, i) => directedFlags[i]);
      const owned = [...directCeoCorps, ...directedSubs];
      const lendingCurrencies = [
        ...new Set(
          privateBanks
            .filter((b) => b.charterType === "retail" || b.charterType === "universal")
            .map((b) => b.currency)
        ),
      ];
      const [incomeByCorpId, borrowerLoans, borrowerIncomeByCurrency] = await Promise.all([
        averageCorpIncomePerTurnByIds(
          db,
          owned.map((c) => c._id),
          currentTurn
        ),
        listBorrowerFacingLoans(db, {
          characterId: character._id,
          characterName: character.name ?? "You",
          corporations: owned.map((c) => ({ id: c._id, name: c.name })),
        }),
        characterIncomeByLoanCurrencies(db, character, lendingCurrencies),
      ]);
      const underwritingByCorpId = new Map(
        await Promise.all(
          owned.map(async (c) => {
            const ccy = (resolveCorpLiquidCurrencyCode(c) ?? "USD") as CurrencyCode;
            const inc = incomeByCorpId.get(c._id.toString()) ?? 0;
            const [metrics, sba, line] = await Promise.all([
              loadCorporateUnderwritingMetrics(db, c, ccy, currentTurn, inc),
              loadSbaOffer(db, c, ccy, currentTurn),
              bankLoansCollection(db).findOne({
                _id: c._id,
                sbaLine: true,
                outstanding: { $gt: 0 },
              }),
            ]);
            if (sba)
              sba.excludedLenders = chartered
                .filter((bank) => relatedSbaLender(c, bank))
                .map((bank) => bank._id.toString());
            return [
              c._id.toString(),
              {
                ...metrics,
                sba,
                sbaLine:
                  sba && directCeoCorps.includes(c)
                    ? await quoteSba(db, c, currentTurn, { offer: sba, income: inc, metrics })
                    : undefined,
                linePayment: line
                  ? namedLoanPaymentDue(line.outstanding, line.ratePercent, SBA_STRESS_TERM)
                  : 0,
              },
            ] as const;
          })
        )
      );
      ceoCorporations = owned.map((c) => {
        const uw = underwritingByCorpId.get(c._id.toString());
        return {
          id: c._id.toString(),
          name: c.name,
          liquidCapital: c.liquidCapital ?? 0,
          incomePerTurn: incomeByCorpId.get(c._id.toString()) ?? 0,
          currency: (resolveCorpLiquidCurrencyCode(c) ?? "USD") as CurrencyCode,
          creditRating: c.creditRatingSnapshot ?? null,
          creditTier: classifyBorrowerCreditTier(
            borrowerCreditFlag(c as BorrowerPenaltyFields, currentTurn)
          ),
          sba: uw?.sba,
          sbaLine: uw?.sbaLine,
          pathId: corporationPathIdFromDoc(c),
          otherDebtServicePerTurn: (uw?.otherDebtServicePerTurn ?? 0) + (uw?.linePayment ?? 0),
          equityCap: uw?.equityCap,
          netBookEquity: uw?.netBookEquity,
          existingTotalDebt: uw?.existingTotalDebt,
        };
      });
      loans = borrowerLoans;
      personalIncomeByCurrency = borrowerIncomeByCurrency;
    }

    const characterCreditTier: BorrowerCreditTier = character
      ? classifyBorrowerCreditTier(
          borrowerCreditFlag(character as BorrowerPenaltyFields, currentTurn)
        )
      : "clean";

    return NextResponse.json({
      privateBankingEnabled: privateEnabled,
      isAdmin,
      characterId: character?._id?.toString() ?? null,
      characterCreditTier,
      primaryCountryId,
      primaryCurrency,
      centralBanks,
      privateBanks,
      savings,
      savingsBalances,
      personalCash,
      exchangeRates,
      displayFxRates,
      personalIncomeByCurrency,
      currentTurn,
      ceoCorporations,
      loans,
      lendingBanks: privateBanks.filter(
        (b) =>
          b.charterType === "retail" ||
          b.charterType === "universal" ||
          b.charterType === "investment"
      ),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
