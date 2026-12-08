import { ObjectId, type Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { Corporation } from "@/lib/db/types/corporation";
import type { SavingsHolder } from "@/lib/db/types/bank";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
import { isBlockedDepositor } from "@/lib/banking/blacklist";
import { getBankDepositCeiling } from "@/lib/banking/capacityAllocation";
import { charterMay } from "@/lib/banking/rules/capabilities";
import { lifecycleRefusal } from "@/lib/banking/rules/lifecycle";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { getCurrentTurn } from "@/lib/currentTurn";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { runSavingsCommand } from "@/lib/savings/accountsShell";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";

export type MoveCharacterSavingsResult =
  { ok: true; holder: SavingsHolder } | { ok: false; error: string };

export {
  NPC_DEPOSIT_BASE_SHARE,
  NPC_DEPOSIT_MAX_SHARE_PER_BANK,
  NPC_DEPOSIT_MAX_TOTAL_SHARE,
  NPC_DEPOSIT_APY_COMPARISON_FLOOR,
  computeNpcDepositShare,
  type NpcDepositBankInput,
  type NpcDepositShare,
} from "@/lib/banking/rules/deposits";
export {
  NPC_DEPOSIT_MAX_EQUITY_LEVERAGE,
  equityCappedDepositCeiling,
} from "@/lib/banking/rules/balanceSheet";

/**
 * Move a character's whole savings balance for `currency` between the central
 * bank and a private bank. Pointer-only: `currencyBalances.savings` is never
 * read or written. Idempotent single updateOne.
 */
export async function moveCharacterSavings(
  db: Db,
  characterId: ObjectId,
  currency: CurrencyCode,
  holder: SavingsHolder
): Promise<MoveCharacterSavingsResult> {
  // Once accounts are authoritative the holder change is a real transfer of
  // backing cash and liability, decided and settled by the account command;
  // the pointer on the character becomes a projection of it.
  const policy = await loadBankingPolicy(db);
  if (policy.savingsAccounts === "authoritative") {
    if (!policy.privateBanking) return { ok: false, error: "Private banking is not enabled" };
    if (holder !== "centralBank" && (!ObjectId.isValid(holder) || holder.length !== 24)) {
      return { ok: false, error: "Invalid bank corporation id" };
    }
    const moved = await runSavingsCommand(db, characterId, currency, {
      type: "transfer_holder",
      to: holder,
    });
    if (!moved.ok) {
      // Moving to where the savings already are is a no-op for the player.
      if (moved.refusal?.code === "same_holder") return { ok: true, holder };
      return { ok: false, error: moved.error };
    }
    return { ok: true, holder: moved.account.holder };
  }
  const result = await moveCharacterSavingsInner(db, characterId, currency, holder);
  emitBankingAuditEvent(
    {
      kind: "account.holder_changed",
      command: "savings.holder.change",
      turn: await getCurrentTurn(db),
      outcome: result.ok ? "ok" : "rejected",
      ...(result.ok ? {} : { reason: result.error }),
      currency,
      ...(holder !== "centralBank" ? { bankId: holder } : {}),
      subjectType: "character",
      subjectId: characterId.toString(),
      ...(result.ok ? { statusBefore: result.previousHolder, statusAfter: holder } : {}),
    },
    db
  );
  return result.ok ? { ok: true, holder: result.holder } : result;
}

async function moveCharacterSavingsInner(
  db: Db,
  characterId: ObjectId,
  currency: CurrencyCode,
  holder: SavingsHolder
): Promise<
  { ok: true; holder: SavingsHolder; previousHolder: string } | { ok: false; error: string }
> {
  if (!(await isPrivateBankingEnabled())) {
    return { ok: false, error: "Private banking is not enabled" };
  }

  let targetBank: Corporation | null = null;
  if (holder !== "centralBank") {
    if (!ObjectId.isValid(holder) || holder.length !== 24) {
      return { ok: false, error: "Invalid bank corporation id" };
    }

    targetBank = await corporationsCollection(db).findOne({
      _id: new ObjectId(holder),
    });
    if (!targetBank) {
      return { ok: false, error: "Bank corporation not found" };
    }
    const targetCharter = targetBank.bankCharter;
    if (!targetCharter || !charterMay(targetCharter, "acceptPlayerDeposits")) {
      return {
        ok: false,
        error: "Target bank must have an active retail or universal charter",
      };
    }
    const staged = lifecycleRefusal(targetCharter, "takeDeposits");
    if (staged) return { ok: false, error: staged.message };
    if (targetCharter.currency !== currency) {
      return {
        ok: false,
        error: `Bank charter currency is ${targetCharter.currency}, not ${currency}`,
      };
    }
    if (isBlockedDepositor(targetCharter, characterId.toString())) {
      return { ok: false, error: "Character is blacklisted by this bank" };
    }
  }

  const character = await charactersCollection(db).findOne(
    { _id: characterId },
    {
      projection: {
        _id: 1,
        [`currencyBalances.savings.${currency}`]: 1,
        [`currencyBalances.savingsHolder.${currency}`]: 1,
      },
    }
  );
  if (!character) {
    return { ok: false, error: "Character not found" };
  }

  // Cap accepted player deposits at the bank's capacity ceiling. Already-held
  // balances at this bank are grandfathered (idempotent pointer refresh).
  // Moving away from a private bank is always allowed.
  if (holder !== "centralBank" && targetBank) {
    const currentHolder = character.currencyBalances?.savingsHolder?.[currency];
    if (currentHolder !== holder) {
      const ceiling = await getBankDepositCeiling(db, targetBank);
      const myBalance = Math.max(0, character.currencyBalances?.savings?.[currency] ?? 0);
      const peerRows = await charactersCollection(db)
        .aggregate<{ total: number }>([
          {
            $match: {
              [`currencyBalances.savingsHolder.${currency}`]: holder,
              _id: { $ne: characterId },
            },
          },
          {
            $group: {
              _id: null,
              total: { $sum: `$currencyBalances.savings.${currency}` },
            },
          },
        ])
        .toArray();
      const peerPlayerDeposits = peerRows[0]?.total ?? 0;
      const peerSafe =
        typeof peerPlayerDeposits === "number" && Number.isFinite(peerPlayerDeposits)
          ? Math.max(0, peerPlayerDeposits)
          : 0;
      if (peerSafe + myBalance > ceiling + 1e-9) {
        return {
          ok: false,
          error: "Bank deposit ceiling reached; cannot accept additional player deposits",
        };
      }
    }
  }

  // Pointer-only: never touch currencyBalances.savings.<CODE>.
  const holderPath = `currencyBalances.savingsHolder.${currency}`;
  const previousHolder = character.currencyBalances?.savingsHolder?.[currency] ?? "centralBank";
  await charactersCollection(db).updateOne(
    { _id: characterId },
    {
      $set: {
        [holderPath]: holder,
        updatedAt: new Date(),
      },
    }
  );

  return { ok: true, holder, previousHolder };
}
