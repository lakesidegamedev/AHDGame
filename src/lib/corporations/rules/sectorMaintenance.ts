/** Gross maintenance includes wages. Itemizing them preserves the same operating cost. */
export function splitSectorMaintenance(maintenance: number, laborCost: number | null | undefined) {
  const sectorLaborCost = typeof laborCost === "number" && laborCost > 0 ? laborCost : 0;
  return { sectorLaborCost, maintenanceNet: maintenance - sectorLaborCost };
}
