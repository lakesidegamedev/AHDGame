import { corporateCashArrearsAnchor } from "@/lib/bonds/corporateCredit";
import { corporateLiabilityTotal } from "./rules/liabilities";
import type { Bond } from "@/lib/db/types/bond";
import type { Corporation } from "@/lib/db/types/corporation";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { corpCapitalToAnchor, fxRateForCorpFromMap } from "@/lib/currency/corporationCapital";

function resolveBondCurrencyCode(
  bond: Pick<Bond, "currencyCode" | "countryId">
): CurrencyCode | undefined {
  return (bond.currencyCode ??
    (bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP
      ? COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
      : undefined)) as CurrencyCode | undefined;
}

export function computeBondPrincipalLiabilityAnchor(
  bond: Pick<Bond, "totalIssued" | "currencyCode" | "countryId">,
  fxByCurrency: Map<CurrencyCode, number>
): number {
  const currencyCode = resolveBondCurrencyCode(bond);
  const rate = currencyCode ? (fxByCurrency.get(currencyCode) ?? 1) : 1;
  return corpCapitalToAnchor(bond.totalIssued ?? 0, currencyCode, rate);
}

export function computeCorporationLiabilityValueAnchor(
  corporation: Pick<
    Corporation,
    | "_id"
    | "imfBailoutActive"
    | "imfFacilityPrincipalOutstanding"
    | "liquidCurrencyCode"
    | "countryId"
    | "operatingCashArrearsByCurrency"
    | "federalTaxArrearsAnchorByCountry"
    | "producerPayables"
  >,
  issuedBonds: Array<
    Pick<Bond, "corporationId" | "matured" | "totalIssued" | "currencyCode" | "countryId">
  >,
  fxByCurrency: Map<CurrencyCode, number>,
  loans: readonly { outstanding: number; currency: CurrencyCode }[] = []
): number {
  const bondLiability = issuedBonds.reduce((sum, bond) => {
    if (!bond.corporationId?.equals(corporation._id) || bond.matured) return sum;
    return sum + computeBondPrincipalLiabilityAnchor(bond, fxByCurrency);
  }, 0);

  return corporateLiabilityTotal({
    bonds: bondLiability,
    loans: loans.reduce(
      (sum, loan) =>
        sum +
        corpCapitalToAnchor(
          loan.outstanding,
          loan.currency,
          fxRateForCorpFromMap({ liquidCurrencyCode: loan.currency }, fxByCurrency)
        ),
      0
    ),
    arrears: corporateCashArrearsAnchor({
      producerPayables: corporation.producerPayables?.claims,
      operatingByCurrency: corporation.operatingCashArrearsByCurrency,
      federalTaxByCountryAnchor: corporation.federalTaxArrearsAnchorByCountry,
      fxByCurrency,
    }),
    imf: corporation.imfBailoutActive ? (corporation.imfFacilityPrincipalOutstanding ?? 0) : 0,
  });
}
