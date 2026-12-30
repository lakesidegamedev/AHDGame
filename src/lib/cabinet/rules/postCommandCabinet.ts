import type {
  CabinetPositionMechanics,
  MinisterialOrderConfig,
  TierSettingConfig,
} from "@/lib/constants/cabinetMechanicsTypes";
import {
  POST_COMMAND_SEAT_TEXT,
  POST_COMMAND_YEAR,
  type SeatText,
  type SeatWords,
} from "@/lib/constants/postCommandCabinet";

/** The seat title band for 1992 on, or none when the older title still fits. */
export function postCommandNameBand(
  positionId: string
): ReadonlyArray<{ from: number; name: string }> {
  const name = POST_COMMAND_SEAT_TEXT[positionId]?.name;
  return name ? [{ from: POST_COMMAND_YEAR, name }] : [];
}

/** Adds the 1992 department band to a seat, after any bands it already has. */
export function withPostCommandDepartment(
  mechanics: CabinetPositionMechanics
): CabinetPositionMechanics {
  const department = POST_COMMAND_SEAT_TEXT[mechanics.positionId]?.department;
  if (!department || mechanics.departmentByYear?.some((band) => band.from >= POST_COMMAND_YEAR))
    return mechanics;
  return {
    ...mechanics,
    departmentByYear: [
      ...(mechanics.departmentByYear ?? []),
      { from: POST_COMMAND_YEAR, name: department },
    ],
  };
}

const COUNTRIES = new Set(["RU", "UKR", "BLR", "BAL", "PL", "CS", "HU", "RO", "BG", "YU"]);

function seatText(countryId: string, positionId: string, year: number | null): SeatText | null {
  if (year === null || year < POST_COMMAND_YEAR || !COUNTRIES.has(countryId)) return null;
  return POST_COMMAND_SEAT_TEXT[positionId] ?? null;
}

function reword<T extends { name: string; description: string }>(value: T, text?: SeatWords): T {
  return text ? { ...value, name: text[0], description: text[1] } : value;
}

function rewordTier(tier: TierSettingConfig, text: SeatText): TierSettingConfig {
  return {
    ...reword(tier, text.tier),
    options: tier.options.map((option) => {
      const words = text.options?.[option.id];
      return words ? { ...option, label: words[0], description: words[1] } : option;
    }),
  };
}

/** A seat's levers with the wording for this year. Ids and effects never change. */
export function mechanicsForYear(
  countryId: string,
  mechanics: CabinetPositionMechanics,
  year: number | null
): CabinetPositionMechanics {
  const text = seatText(countryId, mechanics.positionId, year);
  if (!text) return mechanics;
  return {
    ...mechanics,
    nationalMetrics: mechanics.nationalMetrics.map((metric) => {
      const label = text.metrics?.[metric.metricId];
      return label ? { ...metric, label } : metric;
    }),
    ...(mechanics.tierSetting ? { tierSetting: rewordTier(mechanics.tierSetting, text) } : {}),
    ...(mechanics.regionalTarget
      ? { regionalTarget: reword(mechanics.regionalTarget, text.region) }
      : {}),
    ...(mechanics.emergency ? { emergency: reword(mechanics.emergency, text.emergency) } : {}),
  };
}

/** A seat's orders with the wording for this year. Ids and effects never change. */
export function ordersForYear(
  countryId: string,
  positionId: string,
  orders: MinisterialOrderConfig[],
  year: number | null
): MinisterialOrderConfig[] {
  const text = seatText(countryId, positionId, year);
  if (!text?.orders) return orders;
  return orders.map((order) => reword(order, text.orders?.[order.id]));
}

/** From 1992 the council reads as an ordinary cabinet; older name bands stay. */
export function withPostCommandNames<
  T extends { id: string; namesByYear?: ReadonlyArray<{ from: number; name: string }> },
>(positions: ReadonlyArray<T>): ReadonlyArray<T> {
  return positions.map((position) => {
    const band = postCommandNameBand(position.id);
    if (band.length === 0) return position;
    return { ...position, namesByYear: [...(position.namesByYear ?? []), ...band] };
  });
}
