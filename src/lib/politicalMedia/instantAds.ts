/** Passes money from ads that take effect at purchase on to the companies that sell airtime. */
import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import { logger } from "@/lib/observability/logger";
import { fundPoliticalMediaOrder } from "./journal";
import type { PoliticalMediaPayer } from "./settlementMoves";

/**
 * Call once the purchase has committed. The buyer already has the effect, so a
 * failure here is logged and never undoes or fails the purchase.
 */
export async function placeInstantAdOrder(
  db: Db,
  order: {
    source: "advertise" | "pac_ad";
    turn: number;
    countryId: string;
    stateId: string;
    payer: PoliticalMediaPayer;
  }
): Promise<string | null> {
  if (!(order.payer.amountLocal > 0)) return null;
  const orderId = randomUUID();
  try {
    const funded = await fundPoliticalMediaOrder(db, {
      orderId,
      source: order.source,
      createdTurn: order.turn,
      countryId: order.countryId,
      targetStateId: order.stateId,
      payer: order.payer,
      prepaid: true,
      details: { effect: { kind: "none" } },
    });
    if (funded.status === "rejected") throw new Error(funded.error ?? "Ad order rejected");
    return orderId;
  } catch (error) {
    logger.error("politicalMedia", `Could not place a ${order.source} order`, error);
    return null;
  }
}
