import { withSessionDb } from "@/lib/db/sessionDb";
import type { CountryId } from "@/lib/constants/countries";
import type { Db, ObjectId } from "mongodb";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { buildOrderRevertPolicyFields } from "./revertPolicy";
import { applyTaxRateChange } from "@/lib/legislation/enactTaxRate";
import { orderTaxStillInForce } from "./orderTaxStillInForce";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { governorExecutiveOrdersCollection } from "@/lib/db/repositories/governorExecutiveOrders";

export interface RescindOrderInput {
  orderId: ObjectId;
  countryId: CountryId;
  stateId: string;
  /** Omitted when a court ruling, rather than a person, ended the order. */
  rescindedByCharacterId?: ObjectId;
}

/**
 * Rescind an active executive order.
 * - If the StatePolicy row still points at this order, revert it to the snapshot.
 * - If a bill came in mid-flight and replaced the policy, leave the bill's effect alone
 *   (mark the order superseded as a side-effect for accurate history).
 * - No AP refund on rescission.
 */
export async function rescindOrder(
  db: Db,
  input: RescindOrderInput
): Promise<{ status: number; body: { success?: boolean; error?: string } }> {
  if (!input.countryId || !input.stateId)
    return { status: 400, body: { error: "An authorized order jurisdiction is required." } };
  return withSessionDb(db, async (db) => {
    const order = await governorExecutiveOrdersCollection(db).findOne({
      _id: input.orderId,
      countryId: input.countryId,
      stateId: input.stateId,
    });
    if (!order) return { status: 404, body: { error: "Order not found." } };
    if (order.status !== "active") {
      return { status: 400, body: { error: `Order is already ${order.status}.` } };
    }

    const currentTurn = await getCurrentTurn(db);
    const now = new Date();
    const policy = await statePoliciesCollection(db).findOne({
      $or: [{ countryId: order.countryId.toUpperCase() }, { countryId: { $exists: false } }],
      stateId: order.stateId,
      legislationTypeId: order.legislationTypeId,
    });

    const policyMatchesOrder =
      policy?.enactedBy?.kind === "order" &&
      policy.enactedBy.id.toString() === order._id!.toString();

    if (policyMatchesOrder && policy) {
      // Revert StatePolicy to pre-order snapshot. Restore the original
      // policyOptionId + axis values from the order snapshot when present so
      // downstream consumers (current-policy comparison, duplicate-provision,
      // State Policy page which matches by axes) read the correct base option.
      // effectDirection comes from the type's own ladder (5-level new-generation
      // ladders center at 2 — the old hardcoded center-3 misdirects them).
      const legislationType = await legislationTypesCollection(db).findOne(
        { _id: order.legislationTypeId },
        { projection: { policyOptions: 1, taxSlider: 1, taxRateChange: 1, countryScope: 1 } }
      );
      await statePoliciesCollection(db).updateOne(
        { _id: policy._id, "enactedBy.kind": "order", "enactedBy.id": order._id },
        {
          $set: {
            ...buildOrderRevertPolicyFields(order, legislationType, currentTurn),
          },
        }
      );
      if (
        order.taxRateBefore !== undefined &&
        legislationType &&
        (legislationType.taxSlider || legislationType.taxRateChange) &&
        (await orderTaxStillInForce(db, order, legislationType))
      ) {
        await applyTaxRateChange(
          db,
          legislationType,
          order.taxRateBefore,
          order.stateId,
          0,
          order.countryId
        );
      }
    }
    // else: policy was overwritten by a bill; leave bill's effect in place.

    await governorExecutiveOrdersCollection(db).updateOne(
      { _id: order._id!, status: "active" },
      {
        $set: {
          status: policyMatchesOrder ? "rescinded" : "superseded",
          rescindedAtTurn: currentTurn,
          rescindedByCharacterId: input.rescindedByCharacterId,
          updatedAt: now,
        },
      }
    );

    return { status: 200, body: { success: true } };
  });
}
