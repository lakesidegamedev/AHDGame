import type { CountryId } from "@/lib/constants/countries";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { getMechanicalLawLevels } from "@/lib/mechanicalLaws/levels";
import {
  SMALL_BUSINESS_MAX_SECTORS,
  isSmallBusinessQualifier,
  smallBusinessCreditMultiplierForLevel,
  smallBusinessLoanSubsidyPpForLevel,
} from "@/lib/mechanicalLaws/rules";

import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { getCountryIdForCurrency, type CurrencyCode } from "@/lib/constants/currencies";
import { getBankId } from "@/lib/centralBank/helpers";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporateBenchmark, type SbaOffer } from "./rules/sba";
import { effectiveBankRatesFromPrime } from "./rules/rates";

export async function sbaMarkets(db: Db, turn: number, currencies: CurrencyCode[]) {
  const [loans, banks, authorities] = await Promise.all([
    bankLoansCollection(db)
      .find(
        {
          currency: { $in: currencies },
          borrowerType: "corporation",
          status: { $in: ["current", "arrears", "defaulted", "repaid"] },
          originatedTurn: { $gte: turn - 24, $lt: turn },
          constructionCollateral: { $exists: false },
          sbaCountry: { $exists: false },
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

export async function loadSbaOffer(
  db: Db,
  corp: Corporation,
  currency: CurrencyCode,
  currentTurn: number
): Promise<SbaOffer | undefined> {
  if (corp.countryId && !isStateOwned(corp) && !getControllingCorporateParent(corp)) {
    const mechLevels = await getMechanicalLawLevels(db, corp.countryId as CountryId);
    if (!corp.bankCharter && !corp.imfBailoutActive) {
      const corpSectors = await corporateSectorsCollection(db)
        .find(
          { corporationId: corp._id, countryId: corp.countryId },
          { projection: { sectorType: 1, revenue: 1 } }
        )
        .toArray();
      if (corpSectors.length > 0 && corpSectors.length <= SMALL_BUSINESS_MAX_SECTORS) {
        let maxNationalSharePercent = 0;
        const sectorTypes = [...new Set(corpSectors.map((s) => s.sectorType).filter(Boolean))];
        if (sectorTypes.length > 0) {
          const peers = await corporateSectorsCollection(db)
            .find(
              { countryId: corp.countryId, sectorType: { $in: sectorTypes } },
              { projection: { corporationId: 1, sectorType: 1, revenue: 1 } }
            )
            .toArray();
          const totalByType = new Map<string, number>();
          const ownByType = new Map<string, number>();
          const corpIdHex = corp._id.toString();
          for (const row of peers) {
            const rev = typeof row.revenue === "number" && row.revenue > 0 ? row.revenue : 0;
            if (!(rev > 0)) continue;
            totalByType.set(row.sectorType, (totalByType.get(row.sectorType) ?? 0) + rev);
            if (row.corporationId?.toString() === corpIdHex) {
              ownByType.set(row.sectorType, (ownByType.get(row.sectorType) ?? 0) + rev);
            }
          }
          for (const st of sectorTypes) {
            const total = totalByType.get(st) ?? 0;
            if (total > 0) {
              const share = ((ownByType.get(st) ?? 0) / total) * 100;
              if (share > maxNationalSharePercent) maxNationalSharePercent = share;
            }
          }
        }
        if (
          isSmallBusinessQualifier({
            isStateOwned: false,
            hasControllingParent: false,
            sectorCount: corpSectors.length,
            maxNationalSharePercent,
          })
        ) {
          const level = mechLevels.smallBusinessLending;
          return {
            country: corp.countryId,
            benchmark: (await sbaMarkets(db, currentTurn, [currency])).get(currency)!,
            relief: smallBusinessLoanSubsidyPpForLevel(level),
            multiplier: smallBusinessCreditMultiplierForLevel(level),
          };
        }
      }
    }
  }
}
