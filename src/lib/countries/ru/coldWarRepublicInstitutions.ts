import type { CountryConfig } from "@/lib/constants/countriesTables";

/**
 * Deputies in each Soviet chamber. The real chambers of 1979 seated 750 and 640
 * with Ukraine, which is its own country in that preset and takes 143 and 25.
 */
const CHAMBERS = {
  "1953-default": { union: 708, nationalities: 640 },
  "1979-default": { union: 607, nationalities: 615 },
} as const;

/** Use the complete Soviet chambers only for worlds that seeded the republics. */
export function coldWarRepublicInstitutions(
  config: CountryConfig,
  preset: string | undefined,
  enabled: boolean | undefined
): CountryConfig {
  if (!enabled || (preset !== "1953-default" && preset !== "1979-default")) return config;
  const { union: seats, nationalities } = CHAMBERS[preset];
  const upper = config.legislature.upperChamber;
  if (!upper) throw new Error("The Soviet Nationalities chamber is missing");
  return {
    ...config,
    coalitionThreshold: Math.floor(seats / 2) + 1,
    legislature: {
      ...config.legislature,
      lowerChamber: {
        ...config.legislature.lowerChamber,
        seats,
        description: `${seats} deputies elected by population to the Soviet of the Union.`,
      },
      upperChamber: { ...upper, seats: nationalities },
    },
  };
}
