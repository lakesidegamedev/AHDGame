/** Producer-market wallet identities (households, public and construction buyers, operating payees). */
import { ZOD_CURRENCY_ENUM, type CurrencyCode } from "@/lib/constants/currencies";
import type { ProducerEconomyAccount } from "@/lib/db/types/producerEconomy";

export interface ProducerWalletScope {
  kind: ProducerEconomyAccount["kind"];
  countryId: string;
  stateId?: string;
  currency: CurrencyCode;
}

export function producerWalletId(worldEpoch: string, scope: ProducerWalletScope): string {
  if (
    !worldEpoch ||
    !scope.countryId ||
    ![
      "households",
      "publicBuyer",
      "investmentBuyer",
      "operatingPayee",
      "backgroundEconomy",
      "wideEconomy",
      "tariffCollector",
    ].includes(scope.kind) ||
    !ZOD_CURRENCY_ENUM.includes(scope.currency)
  )
    throw new Error("Invalid producer wallet scope");
  return JSON.stringify([
    worldEpoch,
    scope.kind,
    scope.countryId,
    scope.stateId ?? null,
    scope.currency,
  ]);
}

/**
 * Extracts `stateId` from a serialized canonical household wallet id
 * (`[worldEpoch, "households", countryId, stateId, currency]`) when replaying
 * a move whose currency or scope no longer appears in the current turn's map.
 */
export function parseHouseholdWalletStateId(
  walletId: string,
  expectedWorldEpoch?: string
): string | undefined {
  if (!walletId.startsWith("[")) return undefined;
  try {
    const parsed: unknown = JSON.parse(walletId);
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 5 ||
      parsed[1] !== "households" ||
      typeof parsed[3] !== "string" ||
      parsed[3].length === 0
    )
      return undefined;
    if (expectedWorldEpoch !== undefined && parsed[0] !== expectedWorldEpoch) return undefined;
    return parsed[3];
  } catch {
    return undefined;
  }
}
