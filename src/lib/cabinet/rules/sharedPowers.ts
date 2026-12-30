import {
  DEFAULT_ORDER_DURATION,
  type CabinetPositionMechanics,
  type TierOption,
} from "@/lib/constants/cabinetMechanicsTypes";
import { SHARED_CABINET_POWERS, type Stance } from "@/lib/constants/sharedCabinetPowers";

const stance = ([id, label, description, effects]: Stance): TierOption => ({
  id,
  label,
  description,
  effects,
});

/** Add the shared powers to a seat's own department, metrics and name. */
export function withSharedPowers(
  mechanics: Record<string, CabinetPositionMechanics>
): Record<string, CabinetPositionMechanics> {
  return Object.fromEntries(
    Object.entries(mechanics).map(([id, seat]) => {
      const powers = SHARED_CABINET_POWERS[id];
      if (!powers) return [id, seat];
      const [name, description, first, second] = powers.tier;
      // The defense budget reads this seat's stance by id and calls the middle one "standard".
      const neutral = stance(
        id === "minister_of_defence"
          ? ["standard", "Standard", "Keep normal readiness. No extra effects.", {}]
          : ["balanced", "Balanced", "Favor neither side. No extra effects.", {}]
      );
      const [regionName, regionDescription, regionEffects] = powers.region;
      const [emergencyName, emergencyDescription, emergencyEffects] = powers.emergency;
      return [
        id,
        {
          ...seat,
          regionalMetrics:
            seat.regionalMetrics.length > 0 ? seat.regionalMetrics : seat.nationalMetrics,
          tierSetting: {
            name,
            description,
            defaultTier: neutral.id,
            options: [stance(first), neutral, stance(second)],
          },
          regionalTarget: {
            name: regionName,
            description: regionDescription,
            effects: regionEffects,
          },
          emergency: {
            name: emergencyName,
            description: emergencyDescription,
            cost: 1,
            duration: DEFAULT_ORDER_DURATION,
            effects: emergencyEffects,
          },
          ...(powers.bondProfile ? { bondProfile: powers.bondProfile } : {}),
        },
      ];
    })
  );
}
