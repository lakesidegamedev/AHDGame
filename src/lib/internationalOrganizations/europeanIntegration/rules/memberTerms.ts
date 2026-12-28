/**
 * What the treaties in force change between their members: tariffs, how readily
 * their goods cross borders, whether they may act against each other, and how
 * long each currency has been held steady. Pure; `memberTermsService` loads it.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import {
  TREATY_BLOCS,
  poolingSince,
  treatyJoinTurns,
  treatyMembers,
  type IntegrationLadder,
} from "./integrationLadder";

/** The goods the Coal and Steel Community pools. */
const POOLED_GOODS: ReadonlySet<CommodityType> = new Set(["coal", "iron", "steel"]);
/** Share of a tariff that Economic Community members still charge each other. */
export const COMMUNITY_TARIFF_SHARE = 0.5;

export interface EuropeanTradeTerms {
  coalSteel: ReadonlySet<string>;
  economicCommunity: ReadonlySet<string>;
  singleMarket: ReadonlySet<string>;
  jointPlanning: ReadonlySet<string>;
}

export function europeanTradeTerms(ladder: IntegrationLadder): EuropeanTradeTerms {
  return {
    coalSteel: new Set(treatyMembers(ladder, "coal_steel")),
    economicCommunity: new Set(treatyMembers(ladder, "economic_community")),
    singleMarket: new Set(treatyMembers(ladder, "single_market")),
    jointPlanning: new Set(treatyMembers(ladder, "joint_planning")),
  };
}

const both = (members: ReadonlySet<string>, a: string, b: string) =>
  members.has(a) && members.has(b);

/** Share of the importer's normal tariff still owed on this route, 0 to 1. */
export function europeanTariffShare(
  terms: EuropeanTradeTerms | null | undefined,
  commodity: CommodityType,
  exporter: string,
  importer: string
): number {
  if (!terms) return 1;
  if (POOLED_GOODS.has(commodity) && both(terms.coalSteel, exporter, importer)) return 0;
  return both(terms.economicCommunity, exporter, importer) ? COMMUNITY_TARIFF_SHARE : 1;
}

/** Members of one market, common or planned, buy from each other as readily as one bloc. */
export function sharesSingleMarket(
  terms: EuropeanTradeTerms | null | undefined,
  a: string,
  b: string
): boolean {
  return !!terms && (both(terms.singleMarket, a, b) || both(terms.jointPlanning, a, b));
}

/** Countries that share defence or foreign policy may not fight each other. */
export function europeanPartners(ladder: IntegrationLadder, countryId: string): string[] {
  const partners = new Set<string>();
  for (const bloc of TREATY_BLOCS) {
    for (const power of ["defence", "foreign_policy"] as const) {
      const members = poolingSince(ladder, power, bloc);
      if (!members.has(countryId)) continue;
      for (const member of members.keys()) if (member !== countryId) partners.add(member);
    }
  }
  return [...partners].sort();
}

/** A shared foreign policy leaves no room for an embargo between its members. */
export function sharesForeignPolicy(ladder: IntegrationLadder, a: string, b: string): boolean {
  return TREATY_BLOCS.some((bloc) => {
    const members = poolingSince(ladder, "foreign_policy", bloc);
    return members.has(a) && members.has(b);
  });
}

/** Turn each monetary system member began holding its currency steady. */
export function steadyCurrencySince(ladder: IntegrationLadder): ReadonlyMap<string, number> {
  return treatyJoinTurns(ladder, "monetary_system");
}
