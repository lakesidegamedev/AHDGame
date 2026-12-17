import type { CountryId } from "@/lib/constants/countries";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { getMechanicalLawLevels } from "@/lib/mechanicalLaws/levels";
import {
  type SmallBusinessRank,
  isSmallBusinessQualifier,
  smallBusinessCreditMultiplierForLevel,
  smallBusinessLoanSubsidyPpForLevel,
} from "@/lib/mechanicalLaws/rules";

import type { BankLoan } from "@/lib/db/types/bank";
import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { getCountryIdForCurrency, type CurrencyCode } from "@/lib/constants/currencies";
import { getBankId } from "@/lib/centralBank/helpers";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { loadSbaRanks } from "@/lib/mechanicalLaws/sbaSize";
import { corporateBenchmark, type SbaOffer } from "./rules/sba";
import { effectiveBankRatesFromPrime } from "./rules/rates";

export async function sbaMarkets(db: Db, turn: number, currencies: CurrencyCode[]) {
  const [loans, banks, authorities] = await Promise.all([
    bankLoansCollection<Pick<BankLoan, "principal" | "ratePercent" | "currency">>(db)
      .find(
        {
          currency: { $in: currencies },
          borrowerType: "corporation",
          status: { $in: ["current", "arrears", "defaulted", "repaid"] },
          originatedTurn: { $gte: turn - 24, $lt: turn },
          // Null equality makes the partial index eligible. The existence
          // checks still exclude explicit nulls from both fields.
          constructionCollateral: { $eq: null, $exists: false },
          sbaCountry: { $eq: null, $exists: false },
        },
        { projection: { principal: 1, ratePercent: 1, currency: 1 } }
      )
      .toArray(),
    corporationsCollection(db)
      .find(
        { "bankCharter.status": "active", "bankCharter.currency": { $in: currencies } },
        {
          projection: {
            "bankCharter.currency": 1,
            "bankCharter.lendingOffset": 1,
            "bankCharter.depositOffset": 1,
          },
        }
      )
      .toArray(),
    centralBanksCollection(db)
      .find(
        { _id: { $in: currencies.map((cur) => getBankId(getCountryIdForCurrency(cur))) } },
        { projection: { primeRate: 1 } }
      )
      .toArray(),
  ]);
  return new Map(
    currencies.map((currency) => {
      const prime =
        authorities.find((a) => a._id === getBankId(getCountryIdForCurrency(currency)))
          ?.primeRate ?? 0;
      const quotes = banks.flatMap((b) =>
        b.bankCharter?.currency === currency
          ? [effectiveBankRatesFromPrime(b.bankCharter, prime).lendingRatePercent + 0.5]
          : []
      );
      return [
        currency,
        corporateBenchmark(
          loans.filter((l) => l.currency === currency),
          quotes,
          prime
        ),
      ] as const;
    })
  );
}

export function sbaCreditBlock(corp: Corporation, size: SmallBusinessRank | undefined) {
  if (isStateOwned(corp)) return "State-owned companies cannot use SBA credit.";
  if (getControllingCorporateParent(corp)) return "Another corporation controls this company.";
  if (corp.bankCharter) return "Companies with a bank charter cannot use SBA credit.";
  if (corp.imfBailoutActive) return "SBA credit is unavailable during IMF restructuring.";
  if (!corp.countryId || !size) return "No active market cap ranking is available.";
  return isSmallBusinessQualifier({ isStateOwned: false, hasControllingParent: false, size })
    ? null
    : "This company is above the SBA market cap cutoff.";
}
export async function loadSbaSize(db: Db, corp: Corporation) {
  const id = corp._id.toString();
  const ranks = await loadSbaRanks(db, corp.ceoType === "npp" ? "npp" : "player", id);
  return ranks.get(id);
}
export async function loadSbaOffer(
  db: Db,
  corp: Corporation,
  currency: CurrencyCode,
  currentTurn: number,
  ranking?: { size: SmallBusinessRank | undefined }
): Promise<SbaOffer | undefined> {
  const size = ranking ? ranking.size : await loadSbaSize(db, corp);
  if (!corp.countryId || sbaCreditBlock(corp, size)) return;
  const level = (await getMechanicalLawLevels(db, corp.countryId as CountryId))
    .smallBusinessLending;
  return {
    country: corp.countryId,
    benchmark: (await sbaMarkets(db, currentTurn, [currency])).get(currency)!,
    relief: smallBusinessLoanSubsidyPpForLevel(level),
    multiplier: smallBusinessCreditMultiplierForLevel(level),
  };
}
