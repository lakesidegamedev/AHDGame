import { ObjectId, type Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { LendLeaseTransferDoc } from "@/lib/db/types/diplomacy";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { lendLeaseTransfersCollection } from "@/lib/db/repositories/lendLeaseTransfers";
import { sanitizeDiplomaticText } from "@/lib/antagonist/rules/sanitizer";
import { logWireEvent } from "@/lib/wireEvent";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { getConflict } from "@/lib/db/collections/conflicts";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { convertLocal } from "@/lib/internationalOrganizations/organizationFund";
import { transferBetweenGovernments } from "@/lib/budget/governmentTransfer";
import { opposedBelligerents } from "@/lib/military/occupation";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";
import {
  lendLeaseDestination,
  validateLendLeaseAmount,
  type LendLeasePurpose,
} from "../rules/lendLease";
import { adjustBilateralStanding } from "./diplomaticThreads";
import { standingDeltaForResponse } from "../rules/diplomaticThreads";

/**
 * Send money from one treasury to another government. The donor names a dollar
 * value; each side is charged and paid in its own currency, and arms money goes
 * to the recipient's defence account where it can buy equipment.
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

  if (params.conflictId) {
    const conflict = await getConflict(db, params.conflictId);
    if (!conflict || isConflictConcluded(conflict.status))
      return { ok: false, error: "That war is already over." };
    const fighting = [...conflict.sideA.countries, ...conflict.sideB.countries];
    if (!fighting.includes(params.toCountry))
      return { ok: false, error: "That country is not fighting in this war." };
    if (opposedBelligerents(conflict, params.fromCountry, params.toCountry))
      return { ok: false, error: "You cannot fund a country you are at war with." };
  }

  const preset = await loadWorldPreset(db);
  const amountLocal = convertLocal("US", params.fromCountry, params.amountAnchor, preset);
  const validation = validateLendLeaseAmount({
    amountLocal,
    donorGdp: donor.gdp,
    donorSpendableCash: donor.treasuryBalance,
  });
  if (!validation.ok) return validation;

  const now = params.now ?? new Date();
  const transferId = new ObjectId();
  const sent = await withAtomicResult(db, async (tx) => {
    const moved = await transferBetweenGovernments(tx, {
      from: params.fromCountry,
      to: params.toCountry,
      amountLocal,
      destination: lendLeaseDestination(params.purpose),
      key: `lend-lease:${transferId.toHexString()}`,
      turn: params.currentTurn,
    });
    if (!moved.ok) return moved;
    const transfer: LendLeaseTransferDoc = {
      _id: transferId,
      fromCountry: params.fromCountry,
      toCountry: params.toCountry,
      ...(params.conflictId ? { conflictId: params.conflictId } : {}),
      amountAnchor: params.amountAnchor,
      debitedLocal: moved.debitedLocal,
      creditedLocal: moved.creditedLocal,
      purpose: params.purpose,
      note: noteCheck.sanitized,
      actorId: params.actorId,
      actorName: params.actorName,
      turn: params.currentTurn,
      createdAt: now,
    };
    await lendLeaseTransfersCollection<LendLeaseTransferDoc>(tx).insertOne(transfer);
    await adjustBilateralStanding(
      tx,
      params.fromCountry,
      params.toCountry,
      standingDeltaForResponse("assurance", "lend_lease"),
      params.currentTurn,
      { lendLeaseTransfers: 1 }
    );
    return { ok: true as const, transfer };
  });
  if (!sent.ok) return sent;

  const fromName = COUNTRY_CONFIGS[params.fromCountry]?.name ?? params.fromCountry;
  const toName = COUNTRY_CONFIGS[params.toCountry]?.name ?? params.toCountry;
  await logWireEvent(
    "country_brief",
    `${fromName} approved $${params.amountAnchor.toLocaleString("en-US")} in Lend-Lease (${params.purpose.replace(/_/g, " ")}) for ${toName}.`
  );

  return sent;
}
