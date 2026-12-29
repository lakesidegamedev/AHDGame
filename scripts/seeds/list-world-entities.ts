/** Prints every country in every starting year with its UN M49 map codes, as JSON. */
import { COUNTRY_TO_ISO_NUMERIC } from "@/lib/constants/countryIso";
import { getStartingYearForPreset } from "@/lib/constants/turnTime";
import { SHIPPING_PRESETS } from "@/lib/world/eraRoster";
import { getWorldEntityPresetManifest } from "@/lib/world/worldEntityManifest";

const eras = Object.fromEntries(
  SHIPPING_PRESETS.map((preset) => [
    preset,
    {
      year: getStartingYearForPreset(preset),
      entities: getWorldEntityPresetManifest(preset)
        .entries.filter((entry) => entry.status === "sovereign")
        .map((entry) => ({
          id: entry.entityId,
          name: entry.displayName,
          tier: entry.simulationTier,
          mapFeatureIds:
            entry.mapFeatureIds ??
            [COUNTRY_TO_ISO_NUMERIC[entry.entityId as keyof typeof COUNTRY_TO_ISO_NUMERIC]].filter(
              Boolean
            ),
        })),
    },
  ])
);
console.log(JSON.stringify(eras));
