import type { CountryEraOverride } from "../../contract";

/**
 * UK, 1999. Generated override; regenerate via the gen-country-eras script.
 *
 * DIFFERENCES ONLY; unspecified fields come from base modules.
 *
 * No config override: the field is ABSENT, not {}, because getCountryConfig
 * merges shallowly and config: {} reads as an override supplying nothing.
 * No per-era orders of battle: falls back to the base set.
 */
export const UK_1999: CountryEraOverride = {
  preset: "1999-default",
  config: {
    legislature: {
      name: "Parliament",
      path: "/country/uk/legislature",
      bicameral: false,
      upperChamber: {
        key: "lords",
        name: "House of Lords",
        shortName: "Lords",
        seats: 784,
        description: "Appointed and hereditary peers. Revises and scrutinises legislation.",
      },
      lowerChamber: {
        key: "commons",
        name: "House of Commons",
        shortName: "Commons",
        seats: 659,
        description:
          "659 elected MPs from single-member constituencies (52nd Parliament, 1997-2005 boundaries).",
      },
    },
  },
};
