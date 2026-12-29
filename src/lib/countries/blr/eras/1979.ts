import type { CountryEraOverride } from "../../contract";

/**
 * BLR, 1979. Differences only: every other field comes from the base modules.
 * The rate is the reciprocal of INITIAL_RATES_1979, so stored local GDP
 * converts at the 1979 rate instead of the modern one.
 */
export const BLR_1979: CountryEraOverride = {
  preset: "1979-default",
  config: {
    usdExchangeRate: 1 / 2.22,
  },
};
