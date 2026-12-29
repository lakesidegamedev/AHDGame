import type { CountryEraOverride } from "../../contract";

/**
 * Japan, 1979. Phase D3.
 *
 * ⚠️ DIFFERENCES ONLY. Everything not named here comes from the base modules.
 *
 * The only config difference is the 1979 exchange rate.
 */
export const JP_1979: CountryEraOverride = {
  preset: "1979-default",
  // Reciprocal of INITIAL_RATES_1979, so stored local GDP converts at the 1979 rate.
  config: {
    usdExchangeRate: 1 / 219,
  },
  institutions: {
    military: {
      ordersOfBattle: [
        {
          branchId: "jgsdf",
          type: "Infantry Division",
          count: 6,
        },
        {
          branchId: "jgsdf",
          type: "Mechanized Brigade",
          count: 2,
        },
        {
          branchId: "jgsdf",
          type: "Artillery Regiment",
          count: 2,
        },
        {
          branchId: "jgsdf",
          type: "Air Defense Battalion",
          count: 2,
        },
        {
          branchId: "jmsdf",
          type: "Frigate Squadron",
          count: 5,
        },
        {
          branchId: "jmsdf",
          type: "Attack Submarine",
          count: 3,
        },
        {
          branchId: "jmsdf",
          type: "Guided-Missile Destroyer",
          count: 2,
        },
        {
          branchId: "jasdf",
          type: "Fighter Wing",
          count: 4,
        },
        {
          branchId: "jasdf",
          type: "Air Defense Wing",
          count: 2,
        },
        {
          branchId: "jasdf",
          type: "Airlift Wing",
          count: 1,
        },
      ],
    },
  },
};
