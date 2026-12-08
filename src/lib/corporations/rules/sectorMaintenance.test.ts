import { describe, expect, it } from "vitest";
import { splitSectorMaintenance } from "./sectorMaintenance";

describe("splitSectorMaintenance", () => {
  it.each([
    { gross: 120, wages: 35, upkeep: 85 },
    { gross: 20, wages: 35, upkeep: -15 },
  ])("reconciles gross maintenance of $gross with $wages in wages", ({ gross, wages, upkeep }) => {
    const { sectorLaborCost, maintenanceNet } = splitSectorMaintenance(gross, wages);
    expect(sectorLaborCost).toBe(wages);
    expect(maintenanceNet).toBe(upkeep);
    expect(sectorLaborCost + maintenanceNet).toBe(gross);
  });

  it.each([undefined, null, 0, -5, Number.NaN])(
    "keeps all maintenance as upkeep for labor cost %s",
    (wages) => {
      expect(splitSectorMaintenance(120, wages)).toEqual({
        sectorLaborCost: 0,
        maintenanceNet: 120,
      });
    }
  );
});
