/** Parent CEOs configure automatic per-turn funding of a subsidiary (suggestion 525). */
import type { Db, ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { resolveControllingCorporateParent } from "@/lib/corporations/reservedCorporateHoldings";
import { canActOnCorporationAsParent } from "../authorization";
import { fail, type SubsidiaryCommandResult } from "../commandTypes";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import type { ParentAutoFundConfig } from "../autoFund";

export interface SetParentAutoFundInput {
  sub: Corporation;
  callerUserId: ObjectId;
  /** The character the caller is playing as; a sibling character is not the parent CEO. */
  callerCharacterId?: string | null;
  enabled: boolean;
  mode: "fixed" | "profitShare";
  /** Parent-native whole units per turn (mode `fixed`). */
  fixedAmount?: number;
  /** Percent (0-100) of the parent's turn profit (mode `profitShare`). */
  profitSharePct?: number;
  /** Also top the subsidiary up when it ends a turn with negative cash. */
  keepOutOfDebt?: boolean;
  now: Date;
}

const MAX_PROFIT_SHARE_PCT = 100;

/**
 * Parent sets or updates the subsidiary's automatic funding rule. Stored as
 * `parentAutoFund` on the subsidiary and applied once per turn by
 * `applySubsidiaryAutoFunding`; only honored while `setByCorpId` still
 * controls >50% voting power, and cleared with the dividend floor when
 * control lapses.
 */
export async function setParentAutoFund(
  db: Db,
  input: SetParentAutoFundInput
): Promise<SubsidiaryCommandResult<{ parentAutoFund: ParentAutoFundConfig }>> {
  const { sub, callerUserId, now } = input;

  if (
    !(await canActOnCorporationAsParent(
      db,
      { userId: callerUserId.toString(), activeCharacterId: input.callerCharacterId },
      sub
    ))
  ) {
    return fail("You are not authorized to manage this subsidiary.", 403);
  }

  const controllingParent = await resolveControllingCorporateParent(db, sub);
  if (!controllingParent) return fail("This corporation is no longer a subsidiary.", 409);

  let fixedAmount: number | undefined;
  let profitSharePct: number | undefined;
  if (input.enabled) {
    if (input.mode === "fixed") {
      const amount = input.fixedAmount;
      if (!Number.isFinite(amount) || Math.floor(amount ?? NaN) !== amount || (amount ?? 0) < 1) {
        return fail("Enter a whole number of at least 1 for the per-turn amount.");
      }
      fixedAmount = amount;
    } else {
      const pct = input.profitSharePct;
      if (pct == null || !Number.isFinite(pct)) {
        return fail("Enter the profit share as a percentage.");
      }
      profitSharePct = Math.max(0, Math.min(MAX_PROFIT_SHARE_PCT, Math.round(pct)));
    }
  }

  const parentAutoFund: ParentAutoFundConfig = {
    setByCorpId: controllingParent.corporationId,
    enabled: input.enabled,
    mode: input.mode,
    ...(fixedAmount != null ? { fixedAmount } : {}),
    ...(profitSharePct != null ? { profitSharePct } : {}),
    ...(input.keepOutOfDebt ? { keepOutOfDebt: true } : {}),
  };

  await corporationsCollection(db).updateOne(
    { _id: sub._id },
    { $set: { parentAutoFund, updatedAt: now } }
  );

  return { ok: true, parentAutoFund };
}
