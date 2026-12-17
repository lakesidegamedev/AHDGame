import type { ProducerEconomyInput } from "./productionTypes";
import { ProtectedOperatingCashError } from "./protectedCashRules";

export async function freezeWithOperatingReserveRecovery<T>(
  production: ProducerEconomyInput,
  freeze: () => Promise<T>,
  warnings: string[]
): Promise<T> {
  try {
    return await freeze();
  } catch (error) {
    if (!(error instanceof ProtectedOperatingCashError)) throw error;
    const accounts = new Set(error.accounts);
    production.protectedOperatingReserves = production.protectedOperatingReserves?.filter(
      ({ corporationAccountId }) => !accounts.has(corporationAccountId)
    );
    warnings.push(
      `Skipped ${accounts.size} protected reserve draw(s) without enough eligible costs.`
    );
    return freeze();
  }
}
