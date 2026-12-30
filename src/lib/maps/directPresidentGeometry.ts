/**
 * Region shapes for the 2027 countries that elect a president nationally and
 * have no era-spanning shard of their own. Built by
 * `scripts/geo/build-direct-president-geo.mjs`; codes equal `states._id`.
 */
export const DIRECT_PRESIDENT_SHARDS = [
  {
    area: "iran",
    url: "/ir-regions.json",
    codes: ["IR_AZE", "IR_ISF", "IR_KHO", "IR_KHU", "IR_TEH"],
    baseCountryIds: ["IR"],
  },
  {
    area: "south-korea",
    url: "/kr-regions.json",
    codes: ["KR_BUS", "KR_CHU", "KR_GAN", "KR_GYE", "KR_JEO", "KR_SEO"],
    baseCountryIds: ["KR"],
  },
  {
    area: "mexico",
    url: "/mx-regions.json",
    codes: ["MX_CEN", "MX_NOR", "MX_OCC", "MX_PEN", "MX_SUR"],
    baseCountryIds: ["MX"],
  },
  {
    area: "taiwan",
    url: "/tw-regions.json",
    codes: ["TW_CEN", "TW_EAS", "TW_NOR", "TW_OFF", "TW_SOU"],
    baseCountryIds: ["TW"],
  },
] as const;
