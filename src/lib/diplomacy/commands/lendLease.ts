import { ObjectId, type Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { LendLeaseTransferDoc } from "@/lib/db/types/diplomacy";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { lendLeaseTransfersCollection } from "@/lib/db/repositories/lendLeaseTransfers";
import { sanitizeDiplomaticText } from "@/lib/antagonist/rules/sanitizer";
import { logWireEvent } from "@/lib/wireEvent";
import { validateLendLeaseAmount, type LendLeasePurpose } from "../rules/lendLease";
import { adjustBilateralStanding } from "./diplomaticThreads";
import { standingDeltaForResponse } from "../rules/diplomaticThreads";

/**
 * Execute a real Treasury-backed Lend-Lease / defense financing transfer from
 * donor to recipient (replacing description-only flat aid stubs).
 */
export async function executeLendLeaseTransfer(
  db: Db,
  params: {
    fromCountry: CountryId;
    toCountry: CountryId;
    amountAnchor: number;
    purpose: LendLeasePurpose;
    note: string;
    actorId: string;
    actorName: string;
    currentTurn: number;
    conflictId?: string;
    now?: Date;
  }
): Promise<{ ok: true; transfer: LendLeaseTransferDoc } | { ok: false; error: string }> {
  if (params.fromCountry === params.toCountry) {
    return { ok: false, error: "A country cannot issue Lend-Lease to itself." };
  }
  const noteCheck = sanitizeDiplomaticText(params.note, { minLength: 1, maxLength: 400 });
  if (!noteCheck.ok) {
    return {
      ok: false,
      error: `Invalid Lend-Lease note (${noteCheck.rejectedReason ?? "safety"}).`,
    };
  }

  const budgets = federalBudgetCollection<{
    countryId: string;
    gdp?: number;
    treasuryBalance?: number;
  }>(db);
  const [donor, recipient] = await Promise.all([
    budgets.findOne(
      { countryId: params.fromCountry },
      { projection: { gdp: 1, treasuryBalance: 1 } }
    ),
    budgets.findOne({ countryId: params.toCountry }, { projection: { countryId: 1 } }),
  ]);
  if (!donor) return { ok: false, error: "Donor federal budget not found." };
  if (!recipient) return { ok: false, error: "Recipient federal budget not found." };

  const validation = validateLendLeaseAmount({
    amountAnchor: params.amountAnchor,
    donorGdp: donor.gdp,
    donorSpendableCash: donor.treasuryBalance,
  });
  if (!validation.ok) return validation;

  const debited = await budgets.updateOne(
    { countryId: params.fromCountry, treasuryBalance: { $gte: params.amountAnchor } },
    { $inc: { treasuryBalance: -params.amountAnchor } }
  );
  if (debited.modifiedCount !== 1) {
    return { ok: false, error: "Insufficient donor Treasury balance at transfer time." };
  }

  await budgets.updateOne(
    { countryId: params.toCountry },
    { $inc: { treasuryBalance: params.amountAnchor } }
  );

  const now = params.now ?? new Date();
  const transfer: LendLeaseTransferDoc = {
    _id: new ObjectId(),
    fromCountry: params.fromCountry,
    toCountry: params.toCountry,
    ...(params.conflictId ? { conflictId: params.conflictId } : {}),
    amountAnchor: params.amountAnchor,
    purpose: params.purpose,
    note: noteCheck.sanitized,
    actorId: params.actorId,
    actorName: params.actorName,
    turn: params.currentTurn,
    createdAt: now,
  };
  await lendLeaseTransfersCollection<LendLeaseTransferDoc>(db).insertOne(transfer);
  await adjustBilateralStanding(
    db,
    params.fromCountry,
    params.toCountry,
    standingDeltaForResponse("assurance", "lend_lease"),
    params.currentTurn,
    { lendLeaseTransfers: 1 }
  );

  const fromName = COUNTRY_CONFIGS[params.fromCountry]?.name ?? params.fromCountry;
  const toName = COUNTRY_CONFIGS[params.toCountry]?.name ?? params.toCountry;
  await logWireEvent(
    "country_brief",
    `${fromName} approved ${params.amountAnchor.toLocaleString()} in Lend-Lease (${params.purpose.replace(/_/g, " ")}) for ${toName}.`
  );

  return { ok: true, transfer };
}
