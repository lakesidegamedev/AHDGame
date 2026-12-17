/**
 * Input shortages in the unified producer market (owner decision 2026-10-19).
 *
 * A plant short of an input makes do: output falls by that input's share of
 * the recipe's input cost times how short its order was filled. Missing 30%
 * of an input that is a fifth of the recipe's input cost cuts output by 6%,
 * not 30%. The cut applies to the plant's original plan using fill rates,
 * which do not depend on scale, so a supply chain with real shortages settles
 * at a proportional cut instead of shrinking itself to nothing, and there is
 * no fixed output floor.
 *
 * A minor input (a small share of the recipe's input cost) does not cut
 * output at all: the plant improvises the missing units and pays a premium for
 * them instead (minorInputShortfallCost). A plant whose only shortage is a
 * trace of local services runs its plan.
 *
 * Pure: original plan and per-input fill rates in, achievable output out.
 */

/** An input at or below this share of the recipe's input cost per unit is minor. */
export const MINOR_INPUT_COST_SHARE = 0.05;
/** Missing units of a minor input cost this multiple of the plant's bid limit. */
export const MINOR_INPUT_SHORTFALL_PREMIUM = 2;

export interface RecipeInputCost {
  /** Units of this input per unit of output in the recipe. */
  unitsPerOutput: number;
  /** Price weight for the input's share of recipe cost (any consistent unit). */
  unitValue: number;
}

/**
 * Which inputs are minor: each input's share of the recipe's input cost per
 * unit of output, against MINOR_INPUT_COST_SHARE. An unpriced recipe has no
 * minor inputs, and an input with no use in the recipe is never minor.
 */
export function minorInputs(inputs: readonly RecipeInputCost[]): boolean[] {
  return recipeCostShares(inputs, (item) => item.unitValue).minor;
}

/** Keep all recipe positions for reservations. Only positive inputs share the cost. */
export function recipeCostShares<T extends { unitsPerOutput: number }>(
  inputs: readonly T[],
  price: (item: T) => number
) {
  const shares = new Array<number>(inputs.length);
  const minor = new Array<boolean>(inputs.length);
  let total = 0;
  let count = 0;
  for (let k = 0; k < inputs.length; k++) {
    const item = inputs[k];
    if (item.unitsPerOutput > 0) {
      count++;
      shares[k] = item.unitsPerOutput * Math.max(0, price(item));
      total += shares[k];
    } else shares[k] = 0;
  }
  const priced = total > 0 && Number.isFinite(total);
  for (let k = 0; k < inputs.length; k++) {
    if (inputs[k].unitsPerOutput > 0) {
      shares[k] = total > 0 ? shares[k] / total : 1 / count;
      minor[k] = priced && shares[k] <= MINOR_INPUT_COST_SHARE;
    } else minor[k] = false;
  }
  return { shares, minor };
}

/**
 * What a plant pays for the units of a minor input it made without: the
 * shortfall at its bid limit times MINOR_INPUT_SHORTFALL_PREMIUM.
 */
export function minorInputShortfallCost(input: {
  produced: number;
  unitsPerOutput: number;
  available: number;
  maximumUnitPrice: number;
  /** Optional shortfall multiplier override (defaults to MINOR_INPUT_SHORTFALL_PREMIUM). */
  shortfallPremium?: number;
}): number {
  const missing = Math.max(
    0,
    Math.max(0, input.produced) * Math.max(0, input.unitsPerOutput) - Math.max(0, input.available)
  );
  const premium =
    typeof input.shortfallPremium === "number" &&
    Number.isFinite(input.shortfallPremium) &&
    input.shortfallPremium >= 1
      ? input.shortfallPremium
      : MINOR_INPUT_SHORTFALL_PREMIUM;
  const cost = missing * Math.max(0, input.maximumUnitPrice) * premium;
  return Number.isFinite(cost) ? cost : 0;
}

export interface MakeDoInput extends RecipeInputCost {
  /** Share of the plant's need for this input it actually has (0..1). */
  fill: number;
}

export function makeDoOutput(plan: number, inputs: readonly MakeDoInput[]): number {
  if (!(plan > 0)) return 0;
  const used = inputs.filter((i) => i.unitsPerOutput > 0);
  if (used.length === 0) return plan;
  const { shares, minor } = recipeCostShares(used, (item) => item.unitValue);
  let cut = 0;
  used.forEach((i, k) => {
    if (minor[k]) return;
    const share = shares[k];
    const fill = Number.isFinite(i.fill) ? Math.max(0, Math.min(1, i.fill)) : 0;
    cut += share * (1 - fill);
  });
  return plan * Math.max(0, 1 - Math.min(1, cut));
}
