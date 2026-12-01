import type { Corporation } from "@/lib/db/types";
import { getControllingCorporateParent } from "./corporateOwnership";
import {
  corporationWithReservedHoldings,
  type ReservedCorporatePosition,
} from "./reservedCorporateHoldings";

/** Build once from a coherent corporation and reserved-holdings snapshot. */
export function foreignOperationsControlGraph(
  corporations: readonly Corporation[],
  reservedByTarget: ReadonlyMap<string, ReservedCorporatePosition[]>
): ReadonlyMap<string, string> {
  const parentOf = new Map<string, string>();
  for (const corp of corporations) {
    const id = corp._id.toString();
    const parent = getControllingCorporateParent(
      corporationWithReservedHoldings(corp, reservedByTarget.get(id) ?? [])
    );
    if (parent) parentOf.set(id, parent.corporationId.toString());
  }
  return parentOf;
}

/** A cycle or incomplete parent snapshot must not silently permit entry. */
export function foreignOperationsControllers(
  corporationId: string,
  parentOf: ReadonlyMap<string, string>,
  knownCorporations: ReadonlySet<string>
): string[] {
  const controllers: string[] = [];
  const seen = new Set<string>();
  let current: string | undefined = corporationId;
  while (current) {
    if (seen.has(current) || !knownCorporations.has(current))
      throw new Error("Invalid corporate control snapshot");
    seen.add(current);
    controllers.push(current);
    current = parentOf.get(current);
  }
  return controllers;
}
