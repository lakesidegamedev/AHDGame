import type { CorporateSector } from "@/lib/db/types/corporationSector";

/**
 * What a site gave its company's other sites for nothing last turn, and what it
 * took from them, at market value in anchor money. Only companies that hand
 * goods over free have these; priced transfers are already in the accounts.
 */
export function freeOwnSupply(
  sector: Pick<CorporateSector, "producerSettlement">
): { given: number; taken: number } | null {
  const given = Math.max(0, sector.producerSettlement?.valuationCredit ?? 0);
  const taken = Math.max(0, sector.producerSettlement?.valuationCharge ?? 0);
  return given > 0 || taken > 0 ? { given, taken } : null;
}
