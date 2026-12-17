import type { OperatingSectorType } from "@/lib/constants/corporationsClient";

/** A host country's restriction on one legal entity in one industry. */
export interface ForeignOperationsRestriction {
  hostCountryId: string;
  corporationId: string;
  sectorType: OperatingSectorType;
}

/** Existing sites and additions to their capacity remain under their current operator. */
export type ForeignOperationChange =
  "new_site" | "convert_industry" | "acquire_site" | "existing_site";

type AdmissionChange =
  | { change: ForeignOperationChange }
  | { change: "spin_off"; priorSiteControllerIds: readonly string[] };

export function blocksForeignOperation(
  input: {
    restrictions: readonly ForeignOperationsRestriction[];
    /** Includes the acting corporation and its current controlling ancestors. */
    controlledByCorporationIds: readonly string[];
    hostCountryId: string;
    sectorType: OperatingSectorType;
  } & AdmissionChange
): boolean {
  if (input.change === "existing_site") return false;
  return input.restrictions.some(
    (row) =>
      row.hostCountryId === input.hostCountryId &&
      input.controlledByCorporationIds.includes(row.corporationId) &&
      row.sectorType === input.sectorType &&
      (input.change !== "spin_off" || !input.priorSiteControllerIds.includes(row.corporationId))
  );
}
