/**
 * How much a site's owner lets it pay for inputs. The market's own limit
 * (inputBidRules) leaves room for ordinary price moves. An owner can hold the
 * bill to a share of what the goods sell for, which protects the margin and
 * lets the run fall when inputs get dear, or bid past the limit to keep the
 * plants supplied.
 *
 * Pure: recipe, prices and the setting in, a bid limit per input out.
 */
import { MAX_INPUT_BID_REFERENCE_MULTIPLE } from "./inputBidRules";

export const INPUT_BUYING = ["strict", "careful", "normal", "extra", "any"] as const;
export type InputBuying = (typeof INPUT_BUYING)[number];

/** Most of the sales value a full basket of inputs may cost under the two protective settings. */
export const INPUT_BUYING_SALES_SHARE = { strict: 0.5, careful: 0.7 } as const;
/** Times today's market price the two supply-first settings will pay. */
export const INPUT_BUYING_PRICE_MULTIPLE = {
  extra: 2.5,
  any: MAX_INPUT_BID_REFERENCE_MULTIPLE,
} as const;

export interface InputBuyingLine {
  unitsPerOutput: number;
  /** Today's market price. */
  referenceUnitPrice: number;
  /** The market rule's limit, which the normal setting keeps. */
  maximumUnitPrice: number;
}

/**
 * Bid limit per input, in order. A protective setting gives each input the
 * room left in the basket once the others are bought at today's price, and
 * never bids above the normal limit. With the basket already over its share,
 * every input is held below today's price by the same proportion, so the site
 * buys only what is cheap enough.
 */
export function inputBuyingLimits(
  setting: InputBuying | undefined,
  inputs: readonly InputBuyingLine[],
  salesValuePerOutput: number
): number[] {
  const standard = inputs.map((line) => line.maximumUnitPrice);
  if (setting === undefined || setting === "normal") return standard;
  if (setting === "extra" || setting === "any") {
    const multiple = INPUT_BUYING_PRICE_MULTIPLE[setting];
    return inputs.map((line) =>
      Math.max(line.maximumUnitPrice, line.referenceUnitPrice * multiple)
    );
  }
  const basket = inputs.reduce((sum, i) => sum + i.unitsPerOutput * i.referenceUnitPrice, 0);
  if (!(basket > 0) || !(salesValuePerOutput > 0)) return standard;
  const room = salesValuePerOutput * INPUT_BUYING_SALES_SHARE[setting] - basket;
  return inputs.map((line) => {
    if (!(line.unitsPerOutput > 0)) return line.maximumUnitPrice;
    const limit =
      room >= 0
        ? line.referenceUnitPrice + room / line.unitsPerOutput
        : line.referenceUnitPrice * ((basket + room) / basket);
    return Math.min(line.maximumUnitPrice, limit);
  });
}
