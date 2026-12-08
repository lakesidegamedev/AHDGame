import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { TreasuryTransaction } from "@/lib/db/types/treasuryTransaction";
import type { CountryId } from "@/lib/constants/countries";
import { emitTreasuryTransaction } from "@/lib/treasury/emit";
import type { OrgBuildFundingScope } from "@/lib/politicalStrength/buildOrgFunding";
import { witnessOrgBuildCharge, type OrgBuildLedgerOptions } from "@/lib/parties/orgBuildLedger";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";

/**
 * Cash side of the Build Org action, counterpart to `spendPoliticalStrength`.
 * Charges the treasury of the SAME tier that pays the PS: `state` debits
 * `statePartyOrg.treasury`, national debits `politicalParties.treasury`.
 * The price is computed elsewhere (`orgBuildCashPrice` /
 * `resolveOrgBuildFunding`); this only moves it.
 *
 * Never overdraws, never hard-fails: the pipeline subtracts
 * `min(amount, max(treasury, 0))`, so a treasury that fell below the price
 * pays what is left, and an overdrawn row is left as-is.
 *
 * Returns the amount ACTUALLY charged. Callers derive the funded fraction
 * from it (via `clampFundedFraction`). Not an ok/error union because by the
 * time it runs the PS is already spent and there is no failure to act on.
 */

export interface ChargeOrgBuildFundsInput {
  countryId: CountryId;
  /** Party's `sequentialId`-string identifier. */
  partyId: string;
  /** Which treasury pays. Mirrors the PS `SpendScope` for the same click. */
  scope: OrgBuildFundingScope;
  /** `StatePartyOrg._id` (e.g. `"US_CA_1"`). Required for `state` scope. */
  stateRowId?: string;
  /** Full price of the click. The charge is capped at the available balance. */
  amount: number;
  /** Short audit label, e.g. `"Build Org (California)"`. */
  memo: string;
  /** Actor metadata for the chair-facing audit row. */
  initiatedBy?: TreasuryTransaction["initiatedBy"];
  turn: number;
  now: Date;
}

export interface ChargeOrgBuildFundsResult {
  /** Cash actually debited. `0` when the row was missing or already overdrawn. */
  charged: number;
}

/** Subtract `min(amount, max(treasury, 0))` atomically, never past zero. */
function debitPipeline(amount: number, now: Date) {
  const available = { $max: [{ $ifNull: ["$treasury", 0] }, 0] };
  return [
    {
      $set: {
        treasury: {
          $subtract: [{ $ifNull: ["$treasury", 0] }, { $min: [amount, available] }],
        },
        updatedAt: now,
      },
    },
  ];
}

export async function chargeOrgBuildFunds(
  input: ChargeOrgBuildFundsInput,
  injectedDb?: Db,
  /** Preloaded accounting context for a sweep; omitted loads one per charge. */
  ledger?: OrgBuildLedgerOptions
): Promise<ChargeOrgBuildFundsResult> {
  const amount = input.amount;
  if (!Number.isFinite(amount) || amount <= 0) return { charged: 0 };

  const db = injectedDb ?? (await getDb());
  const isState = input.scope === "state";

  // Debit and read the PRE-update balance in one atomic op, so the amount we
  // report (and audit) is exactly what the pipeline took.
  let before: { _id: unknown; treasury?: number } | null;
  let holderId: string;
  if (isState) {
    if (!input.stateRowId) return { charged: 0 };
    holderId = input.stateRowId;
    // Scoped by country AND party, not by row id alone. The id is composite
    // (`US_CA_1`) so today's caller could not address a foreign row, but party
    // sequentialIds repeat across countries and a debit should fail
    // closed on a mismatch rather than rely on how its caller built the id.
    before = await statePartyOrgCollection(db).findOneAndUpdate(
      {
        _id: input.stateRowId,
        countryId: input.countryId,
        partyId: input.partyId,
      },
      debitPipeline(amount, input.now),
      { returnDocument: "before" }
    );
  } else {
    holderId = input.partyId;
    before = await politicalPartiesCollection(db).findOneAndUpdate(
      { countryId: input.countryId, sequentialId: Number(input.partyId) },
      debitPipeline(amount, input.now),
      { returnDocument: "before" }
    );
  }

  if (!before) return { charged: 0 };

  const charged = Math.min(amount, Math.max(before.treasury ?? 0, 0));
  if (charged <= 0) return { charged: 0 };

  await emitTreasuryTransaction({
    db,
    countryId: input.countryId,
    partyId: input.partyId,
    holderType: isState ? "state_party" : "party",
    holderId,
    category: "org_building",
    direction: "debit",
    amount: charged,
    memo: input.memo,
    initiatedBy: input.initiatedBy,
    turn: input.turn,
    now: input.now,
  });
  await witnessOrgBuildCharge(db, ledger, {
    scope: isState ? "state" : "national",
    accountRef: String(before._id),
    countryId: input.countryId,
    charged,
    turn: input.turn,
    now: input.now,
  });

  return { charged };
}
