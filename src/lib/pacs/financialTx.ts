import type { ObjectId } from "mongodb";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";

export type PacContributionTxInput = {
  characterId: ObjectId;
  characterName: string;
  amount: number;
  countryId: string;
  turn: number;
  createdAt: Date;
  groupId: ObjectId;
  groupName: string;
  memo?: string;
};

export function makePacContributionTx(
  input: PacContributionTxInput
): Omit<FinancialTxLogEntry, "_id" | "expiresAt" | "flagged"> {
  const currencyCode = (COUNTRY_CURRENCY_MAP[
    input.countryId as keyof typeof COUNTRY_CURRENCY_MAP
  ] ?? "USD") as CurrencyCode;
  return {
    type: "pac_contribution",
    turn: input.turn,
    createdAt: input.createdAt,
    subjectType: "character",
    subjectId: input.characterId,
    subjectName: input.characterName,
    amount: input.amount,
    currencyCode,
    counterpartyType: "system",
    counterpartyName: input.groupName,
    meta: {
      groupId: input.groupId.toString(),
      groupName: input.groupName,
      source: "pac",
      ...(input.memo ? { memo: input.memo } : {}),
    },
  };
}
