/**
 * NPC household deposit-capture arithmetic. The shell (`banking/deposits.ts`)
 * moves a player's savings pointer; the banking turn moves the household cash.
 */
import { clampWithUpperPriority as clamp } from "@/lib/numeric/rules";
import type { ConfidenceBand } from "@/lib/banking/rules/confidence";

/** Base share of externalBroadMoney at the average competitor's rate premium. */
export const NPC_DEPOSIT_BASE_SHARE = 0.08;

/** Per-bank cap on NPC deposit share of externalBroadMoney. */
export const NPC_DEPOSIT_MAX_SHARE_PER_BANK = 0.25;

/** Total NPC share captured by all private banks combined. */
export const NPC_DEPOSIT_MAX_TOTAL_SHARE = 0.6;

/** Floor on the peer-average premium so a near-zero spread cannot explode the ratio. */
export const NPC_DEPOSIT_APY_COMPARISON_FLOOR = 0.5;

/** Share multiplier by published confidence band; an unscored bank counts as green. */
export const NPC_DEPOSIT_CONFIDENCE_FACTOR: Readonly<Record<ConfidenceBand, number>> = {
  green: 1,
  amber: 0.5,
  red: 0,
};

export type NpcDepositBankInput = {
  bankId: string;
  effectiveDepositRatePercent: number;
  /** Published confidence band; a bank not yet scored counts as green. */
  confidenceBand?: ConfidenceBand;
};

export type NpcDepositShare = {
  bankId: string;
  /** Fraction of externalBroadMoney captured by this bank (0..MAX_SHARE_PER_BANK). */
  share: number;
};

/**
 * A bank's share grows with its deposit rate against the average competitor
 * premium over the CB savings APY, and shrinks with its confidence band:
 *
 *   share = clamp(0.08 * (1 + (rate - cbApy) / max(meanPremium, 0.5)) * band, 0, 0.25)
 *
 * The peer-average denominator keeps the comparison relative at any rate
 * level. Shares scale down proportionally above the total cap.
 */
export function computeNpcDepositShare(
  banks: readonly NpcDepositBankInput[],
  centralBankSavingsApyPercent: number
): NpcDepositShare[] {
  const cbApy = Number.isFinite(centralBankSavingsApyPercent) ? centralBankSavingsApyPercent : 0;
  const premiums = banks.map((bank) => {
    const rate = Number.isFinite(bank.effectiveDepositRatePercent)
      ? bank.effectiveDepositRatePercent
      : 0;
    return rate - cbApy;
  });
  const meanPremium =
    premiums.length > 0 ? premiums.reduce((sum, premium) => sum + premium, 0) / premiums.length : 0;
  const denom = Math.max(meanPremium, NPC_DEPOSIT_APY_COMPARISON_FLOOR);

  const raw: NpcDepositShare[] = banks.map((bank, index) => {
    const premiumRatio = premiums[index] / denom;
    const bandFactor = NPC_DEPOSIT_CONFIDENCE_FACTOR[bank.confidenceBand ?? "green"] ?? 1;
    const share = clamp(
      NPC_DEPOSIT_BASE_SHARE * (1 + premiumRatio) * bandFactor,
      0,
      NPC_DEPOSIT_MAX_SHARE_PER_BANK
    );
    return { bankId: bank.bankId, share };
  });

  const total = raw.reduce((sum, row) => sum + row.share, 0);
  if (total <= NPC_DEPOSIT_MAX_TOTAL_SHARE || total <= 0) {
    return raw;
  }

  const scale = NPC_DEPOSIT_MAX_TOTAL_SHARE / total;
  return raw.map((row) => ({
    bankId: row.bankId,
    share: row.share * scale,
  }));
}
