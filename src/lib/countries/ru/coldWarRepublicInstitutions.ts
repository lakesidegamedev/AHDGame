import type { CountryConfig } from "@/lib/constants/countriesTables";

/** Use the complete Soviet chambers only for worlds that seeded the republics. */
export function coldWarRepublicInstitutions(
  config: CountryConfig,
  preset: string | undefined,
  enabled: boolean | undefined
): CountryConfig {
  if (!enabled || (preset !== "1953-default" && preset !== "1979-default")) return config;
  const seats = preset === "1953-default" ? 708 : 750;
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
      upperChamber: { ...upper, seats: 640 },
    },
  };
}
