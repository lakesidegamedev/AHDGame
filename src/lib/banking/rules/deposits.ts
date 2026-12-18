/**
 * NPC household deposit-capture arithmetic. The shell (`banking/deposits.ts`)
 * moves a player's savings pointer; the banking turn moves the household cash.
 */
import { clampWithUpperPriority as clamp } from "@/lib/numeric/rules";

/**
 * Base share of externalBroadMoney each deposit-taking bank attracts when its
 * deposit rate carries exactly the average competitor premium over the
 * central-bank savings APY.
 */
export const NPC_DEPOSIT_BASE_SHARE = 0.08;

/** Per-bank cap on NPC deposit share of externalBroadMoney. */
export const NPC_DEPOSIT_MAX_SHARE_PER_BANK = 0.25;

/** Total NPC share captured by all private banks combined. */
export const NPC_DEPOSIT_MAX_TOTAL_SHARE = 0.6;

/**
 * Floor (percentage points) on the peer-average premium used as the premium
 * ratio denominator, so a near-zero spread across banks cannot explode the
 * share multiplier.
 */
export const NPC_DEPOSIT_APY_COMPARISON_FLOOR = 0.5;

export type NpcDepositBankInput = {
  bankId: string;
  effectiveDepositRatePercent: number;
};

export type NpcDepositShare = {
  bankId: string;
  /** Fraction of externalBroadMoney captured by this bank (0..MAX_SHARE_PER_BANK). */
  share: number;
};

/**
 * Each bank's raw share scales with its deposit-rate premium over the CB
 * savings APY, measured against the average premium its competitors offer:
 *
 *   premium_i = depositRate_i - cbApy
 *   meanPremium = mean(premium_i) across the currency's deposit takers
 *   share_i = clamp(0.08 * (1 + premium_i / max(meanPremium, 0.5)), 0, 0.25)
 *
 * The premium is divided by the peer average, not by the CB APY itself. When
 * the CB savings APY sits near its floor, dividing by it made every bank that
 * beat it by a point or two hit the per-bank cap, so every bank received the
 * same share and deposit rates stopped competing. Measuring against the peer
 * average keeps the comparison relative at any rate level: a bank paying more
 * than its competitors takes a larger share, one paying less takes a smaller
 * share, and one paying below the CB APY takes none once its ratio passes -1.
 *
 * When the sum across banks exceeds {@link NPC_DEPOSIT_MAX_TOTAL_SHARE}, every
 * share is scaled down proportionally.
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
    const share = clamp(
      NPC_DEPOSIT_BASE_SHARE * (1 + premiumRatio),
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
