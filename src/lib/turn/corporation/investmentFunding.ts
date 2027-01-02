import type { CommodityType } from "@/lib/constants/commodities";
import type { Corporation } from "@/lib/db/types";
import {
  companyServicesBuyerFunding,
  type ProjectPayment,
} from "@/lib/market/producerMarket/companyServicesBuyerRules";
import {
  groupAdvisoryBuyerFunding,
  mergeCountryFundingRows,
} from "@/lib/market/producerMarket/groupAdvisoryBuyerRules";
import {
  investmentBuyerFunding,
  type BuildingSector,
} from "@/lib/market/producerMarket/capitalSpendRules";

/**
 * What each country's builders spend this turn: construction work on queued
 * orders plus conglomerate advisory and company services. Shadow books resolve
 * before the final merge, so lines that share a `(commodity, book)` lane become
 * one order.
 */
export function buildTurnInvestmentFunding(input: {
  buildingSectors: readonly BuildingSector[];
  corporations: readonly Corporation[];
  overheadByCountry: ReadonlyMap<string, number>;
  projectPayments: readonly ProjectPayment[];
  turn: number;
  fallbackBasket: Readonly<Partial<Record<CommodityType, number>>>;
  budgetCountries: ReadonlySet<string>;
  shadowBook: (book: string, commodity: string, countryId: string) => string;
}) {
  const investmentFunding = mergeCountryFundingRows(
    mergeCountryFundingRows(
      investmentBuyerFunding(input.buildingSectors, input.turn, input.fallbackBasket),
      [
        ...groupAdvisoryBuyerFunding(input.corporations, input.turn),
        ...companyServicesBuyerFunding({
          overheadByCountry: input.overheadByCountry,
          payments: input.projectPayments,
          turn: input.turn,
        }),
      ]
    )
      .filter((f) => input.budgetCountries.has(f.countryId))
      .map((f) => ({
        ...f,
        lines: f.lines.map((l) => ({
          ...l,
          book: input.shadowBook(l.book, l.commodity, f.countryId),
        })),
      })),
    []
  );
  const investmentFundingTotal = investmentFunding.reduce((s, f) => s + f.fundingLocal, 0);
  return { investmentFunding, investmentFundingTotal };
}
