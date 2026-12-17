/**
 * Pure rules for same-currency Bank Charter Consolidation when two corporations
 * that both operate active banks merge. Cross-currency consolidations stay
 * blocked; unsettled escrows or funding legs stay blocked.
 */
import type { BankCharter, BankCharterType, PropPosition } from "@/lib/db/types/bank";
import type { Corporation } from "@/lib/db/types";

type BankConflictTarget = Pick<
  Corporation,
  | "name"
  | "bankCharter"
  | "bankSovereignEscrows"
  | "bankPropForexFee"
  | "bankConstructionFunding"
  | "bankPrimaryFunding"
  | "bankUnderwritingFunding"
>;

function hasActiveSovereignEscrow(corp: Pick<Corporation, "bankSovereignEscrows">): boolean {
  return Object.values(corp.bankSovereignEscrows ?? {}).some(
    (escrow) => !Number.isFinite(escrow.amountLocal) || escrow.amountLocal !== 0
  );
}

function unsettledBankBlock(corp: BankConflictTarget): string | null {
  if (corp.bankPrimaryFunding)
    return `Cannot consolidate ${corp.name} while sovereign primary funding is settling.`;
  if (corp.bankConstructionFunding)
    return `Cannot consolidate ${corp.name} while construction funding or deposit return is settling.`;
  if (corp.bankUnderwritingFunding)
    return `Cannot consolidate ${corp.name} while an underwriting placement is settling.`;
  if (corp.bankPropForexFee)
    return `Cannot consolidate ${corp.name} while a forex fee is settling.`;
  if (hasActiveSovereignEscrow(corp))
    return `Cannot consolidate ${corp.name} while funded sovereign bank payments remain unsettled.`;
  return null;
}

/**
 * Returns a player-facing block reason when consolidating two bank charters is
 * not allowed, or null when the merge can proceed (including when only one or
 * neither side operates an active bank).
 */
export function bankConsolidationConflict(
  target: BankConflictTarget,
  acquirer: BankConflictTarget
): string | null {
  const targetBlock = unsettledBankBlock(target);
  if (targetBlock) return targetBlock;
  const acquirerBlock = unsettledBankBlock(acquirer);
  if (acquirerBlock) return acquirerBlock;

  const targetActive = target.bankCharter?.status === "active";
  const acquirerActive = acquirer.bankCharter?.status === "active";
  if (targetActive && acquirerActive) {
    if (target.bankCharter!.currency !== acquirer.bankCharter!.currency) {
      return `Cannot consolidate ${target.name} (${target.bankCharter!.currency}) into ${acquirer.name} (${acquirer.bankCharter!.currency}): banks must operate in the same currency.`;
    }
  }
  return null;
}

/** Resolves the combined charter type: universal dominates, and retail + investment upgrades to universal. */
export function combinedBankCharterType(
  targetType: BankCharterType,
  acquirerType: BankCharterType
): BankCharterType {
  if (targetType === "universal" || acquirerType === "universal") return "universal";
  if (targetType !== acquirerType) return "universal";
  return acquirerType;
}

const finiteNum = (v: number | undefined): number =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;

function mergePropBooks(
  acquirerBook: readonly PropPosition[] | undefined,
  targetBook: readonly PropPosition[] | undefined
): PropPosition[] | undefined {
  const a = acquirerBook ?? [];
  const b = targetBook ?? [];
  if (a.length === 0 && b.length === 0) return undefined;
  const byKey = new Map<string, PropPosition>();
  for (const pos of [...a, ...b]) {
    const key = `${pos.asset}|${pos.ref}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...pos });
      continue;
    }
    existing.units = finiteNum(existing.units) + finiteNum(pos.units);
    existing.costBasis = finiteNum(existing.costBasis) + finiteNum(pos.costBasis);
    if (existing.markValue !== undefined || pos.markValue !== undefined) {
      existing.markValue = finiteNum(existing.markValue) + finiteNum(pos.markValue);
    }
  }
  return [...byKey.values()];
}

/**
 * Pure consolidation of two active same-currency bank charters into the
 * surviving acquirer's charter subdocument. Balance-sheet figures add cleanly;
 * confidence is deposit-weighted; surviving charteredTurn & currency stay anchored.
 */
export function consolidateBankCharterFields(
  target: BankCharter,
  acquirer: BankCharter
): BankCharter {
  if (target.currency !== acquirer.currency) {
    throw new Error("Cannot consolidate bank charters with different currencies");
  }
  const acqDeposits = Math.max(0, finiteNum(acquirer.totalDeposits));
  const tgtDeposits = Math.max(0, finiteNum(target.totalDeposits));
  const totalDepWeight = acqDeposits + tgtDeposits;
  const acqConf = acquirer.confidence ?? 1;
  const tgtConf = target.confidence ?? 1;
  const confidence =
    totalDepWeight > 0
      ? (acqConf * acqDeposits + tgtConf * tgtDeposits) / totalDepWeight
      : (acqConf + tgtConf) / 2;

  const propBook = mergePropBooks(acquirer.propBook, target.propBook);
  const combinedPropMark =
    finiteNum(acquirer.propBookMarkValue) + finiteNum(target.propBookMarkValue);

  const blacklistCorps = [
    ...new Set([
      ...(acquirer.blacklist?.corporationIds ?? []),
      ...(target.blacklist?.corporationIds ?? []),
    ]),
  ];
  const blacklistChars = [
    ...new Set([
      ...(acquirer.blacklist?.characterIds ?? []),
      ...(target.blacklist?.characterIds ?? []),
    ]),
  ];
  const blacklistFunds = [
    ...new Set([
      ...(acquirer.blacklist?.indexFundIds ?? []),
      ...(target.blacklist?.indexFundIds ?? []),
    ]),
  ];
  const hasBlacklist =
    blacklistCorps.length > 0 || blacklistChars.length > 0 || blacklistFunds.length > 0;

  return {
    ...acquirer,
    type: combinedBankCharterType(target.type, acquirer.type),
    status: "active",
    postedCapital: finiteNum(acquirer.postedCapital) + finiteNum(target.postedCapital),
    ...(finiteNum(acquirer.publicRescueCapital) + finiteNum(target.publicRescueCapital) > 0
      ? {
          publicRescueCapital:
            finiteNum(acquirer.publicRescueCapital) + finiteNum(target.publicRescueCapital),
        }
      : {}),
    cashReserves: finiteNum(acquirer.cashReserves) + finiteNum(target.cashReserves),
    npcDeposits: finiteNum(acquirer.npcDeposits) + finiteNum(target.npcDeposits),
    playerDeposits: finiteNum(acquirer.playerDeposits) + finiteNum(target.playerDeposits),
    totalDeposits: acqDeposits + tgtDeposits,
    totalLoans: finiteNum(acquirer.totalLoans) + finiteNum(target.totalLoans),
    interbankDebt: finiteNum(acquirer.interbankDebt) + finiteNum(target.interbankDebt),
    cbMarginDebt: finiteNum(acquirer.cbMarginDebt) + finiteNum(target.cbMarginDebt),
    cbLiquidityAdvanceDebt:
      finiteNum(acquirer.cbLiquidityAdvanceDebt) + finiteNum(target.cbLiquidityAdvanceDebt),
    discountWindowDebt:
      finiteNum(acquirer.discountWindowDebt) + finiteNum(target.discountWindowDebt),
    discountWindowArrears:
      finiteNum(acquirer.discountWindowArrears) + finiteNum(target.discountWindowArrears),
    cbMarginArrears: finiteNum(acquirer.cbMarginArrears) + finiteNum(target.cbMarginArrears),
    sovereignTreasuryMarkValue:
      finiteNum(acquirer.sovereignTreasuryMarkValue) + finiteNum(target.sovereignTreasuryMarkValue),
    confidence: Math.max(0, Math.min(1, confidence)),
    ...(propBook ? { propBook, propBookMarkValue: combinedPropMark } : {}),
    ...(hasBlacklist
      ? {
          blacklist: {
            ...(blacklistCorps.length ? { corporationIds: blacklistCorps } : {}),
            ...(blacklistChars.length ? { characterIds: blacklistChars } : {}),
            ...(blacklistFunds.length ? { indexFundIds: blacklistFunds } : {}),
          },
        }
      : {}),
  };
}
