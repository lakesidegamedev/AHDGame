import type { LegislationType } from "@/lib/db/types/legislation";
import { HOUSE_SIZE_LAW_ID, US_HOUSE_TOTAL_SEATS } from "../elections/rules/houseSize";

export const houseApportionmentLegislation: LegislationType = {
  _id: HOUSE_SIZE_LAW_ID,
  countryScope: "us",
  name: "House Apportionment Act",
  description: "Sets how many seats the census apportions to the House of Representatives.",
  explanation:
    "The next census applies the enacted sizing rule, then apportions the seats among represented states by population. Each represented state retains at least one seat.",
  policyDomain: "governance",
  subCategory: "Elections",
  nationalOnly: true,
  allowedScope: "national",
  positions: [],
  policyOptions: [
    {
      id: `${HOUSE_SIZE_LAW_ID}_fixed`,
      name: `Apportion ${US_HOUSE_TOTAL_SEATS} seats`,
      explanation: `The next census distributes a fixed total of ${US_HOUSE_TOTAL_SEATS} seats.`,
      stance: "center",
      economic: 0,
      social: 0,
      effectDirection: -1,
    },
    {
      id: `${HOUSE_SIZE_LAW_ID}_cube_root`,
      name: "Size the House by the cube root of population",
      explanation:
        "The next census rounds the cube root of the represented states' total population to the nearest whole seat.",
      stance: "center",
      economic: 0,
      social: 0,
      effectDirection: 1,
    },
  ],
};
