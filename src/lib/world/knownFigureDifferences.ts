import type { SeedPresetId } from "@/lib/constants/turnTime";
import type { KnownDifference } from "@/lib/seeds/contract/rules/sources";

/**
 * Core country figures more than 10% from their published source, with the
 * reason. Correcting a figure means deleting its row. The contract fails if a row
 * no longer matches, and `KNOWN_DIFFERENCE_LIMIT` stops the list growing.
 *
 * Only eras that start today are listed. The others already fail the contract.
 */
export const KNOWN_FIGURE_DIFFERENCES: Partial<Record<SeedPresetId, readonly KnownDifference[]>> = {
  "1979-default": [
    {
      countryId: "RU",
      field: "population",
      difference: -0.308,
      reason:
        "Ukraine, Belarus and the Baltics are separate countries in this era. The source counts the whole Soviet Union.",
    },
    {
      countryId: "RU",
      field: "gdp",
      difference: -0.78,
      reason: "Too small even without the separate republics. Not corrected yet.",
    },
    { countryId: "TR", field: "gdp", difference: -0.288, reason: "Not corrected yet." },
    { countryId: "UK", field: "gdp", difference: 0.187, reason: "Not corrected yet." },
    { countryId: "CN", field: "gdp", difference: 1.02, reason: "Not corrected yet." },
    {
      countryId: "BR",
      field: "gdp",
      difference: 7.584,
      reason: "More than eight times too large. Not corrected yet.",
    },
    { countryId: "NG", field: "gdp", difference: -0.189, reason: "Not corrected yet." },
  ],
  "1991-default": [
    {
      countryId: "RU",
      field: "gdp",
      difference: 0.304,
      reason: "Roubles are converted at the official rate. Not corrected yet.",
    },
    { countryId: "BR", field: "gdp", difference: -0.475, reason: "Not corrected yet." },
    { countryId: "NG", field: "population", difference: -0.108, reason: "Not corrected yet." },
  ],
  "2019-default": [
    {
      countryId: "US",
      field: "gdp",
      difference: 0.253,
      reason: "Holds a later year's GDP. Not corrected yet.",
    },
    {
      countryId: "UK",
      field: "gdp",
      difference: 0.338,
      reason: "Holds a later year's GDP. Not corrected yet.",
    },
    {
      countryId: "DE",
      field: "gdp",
      difference: 0.228,
      reason: "Holds a later year's GDP. Not corrected yet.",
    },
    {
      countryId: "BR",
      field: "gdp",
      difference: 0.164,
      reason: "Holds a later year's GDP. Not corrected yet.",
    },
    {
      countryId: "CN",
      field: "gdp",
      difference: 0.202,
      reason: "Holds a later year's GDP. Not corrected yet.",
    },
    {
      countryId: "NG",
      field: "gdp",
      difference: -0.861,
      reason: "2019 naira converted at a rate from after the 2023 devaluation. Not corrected yet.",
    },
  ],
  "2027-default": [
    {
      countryId: "NG",
      field: "gdp",
      difference: -0.107,
      reason: "The IMF's naira projection at the seeded exchange rate, which is a 2024 average.",
    },
    {
      countryId: "RU",
      field: "gdp",
      difference: -0.187,
      reason: "The published 2024 rouble figure. Campaign costs are calibrated to it.",
    },
    {
      countryId: "UKR",
      field: "population",
      difference: 0.14,
      reason: "Between the IMF (32.9 million) and the World Bank (39.0 million in 2025).",
    },
  ],
};
