/**
 * Extraction rights reserve a company's combined concessions before sharing the
 * remaining capacity among open-access operators. All of a company's sectors
 * share its allocation: see computeExtractionCapacityMultipliers.
 */
import type { ExtractableResource } from "@/lib/constants/commodities";
import { EXTRACTABLE_RESOURCES } from "@/lib/constants/commodities";
import type { StateResourceCapacity } from "@/lib/db/types/stateResourceCapacity";
import type { ExtractionContract } from "@/lib/db/types/extractionContract";
import { indexContractShares } from "@/lib/extraction/rules/contractShares";
import type { ObjectId } from "mongodb";

export interface ExtractionSectorInput {
  sectorId: string;
  stateId: string;
  corporationId: ObjectId;
  /**
   * Unconstrained revenue-based output per resource, in units on the DAILY basis
   * (derived from `sector.revenue`, which is daily). Not per game turn — see
   * StateResourceCapacity for the same note.
   */
  revenueBasedOutput: Partial<Record<ExtractableResource, number>>;
  /**
   * Plants only: what the sector actually digs of each resource, same units as
   * revenueBasedOutput. The deposit is shared by min(revenueBasedOutput, cap)
   * and the multiplier is the fraction of THAT desire granted. Absent or
   * non-finite: uncapped.
   */
  plantOutputCap?: Partial<Record<ExtractableResource, number>>;
}

function desiredOutput(sector: ExtractionSectorInput, resource: ExtractableResource): number {
  const output = sector.revenueBasedOutput[resource] ?? 0;
  const cap = sector.plantOutputCap?.[resource];
  return typeof cap === "number" && Number.isFinite(cap)
    ? Math.min(output, Math.max(0, cap))
    : output;
}

/**
 * Compute capacity multipliers (0.0–1.0) per sector per resource.
 *
 * Contract-holders reserve their allocated share of state capacity as a floor
 * and compete for the remaining open-access pool with any residual demand.
 * Each corporation's combined open-access claim across its sectors in a state
 * is capped at the size of the open-access pool so overbuilding past the
 * deposit cannot buy extra share over other miners.
 * States with no capacity document are uncapped (multiplier = 1).
 */
export function computeExtractionCapacityMultipliers(
  sectors: ExtractionSectorInput[],
  contracts: ExtractionContract[],
  capacities: StateResourceCapacity[]
): Map<string, Partial<Record<ExtractableResource, number>>> {
  const result = new Map<string, Partial<Record<ExtractableResource, number>>>();

  const capacityByState = new Map<string, StateResourceCapacity>();
  for (const cap of capacities) {
    capacityByState.set(cap.stateId, cap);
  }

  const contractIndex = indexContractShares(
    contracts.map((contract) => ({
      stateId: contract.stateId,
      corporationId: contract.corporationId.toString(),
      resource: contract.resource,
      share: contract.share,
      grantedBy: contract.grantedBy,
    }))
  );

  const sectorsByState = new Map<string, ExtractionSectorInput[]>();
  for (const sector of sectors) {
    if (!sectorsByState.has(sector.stateId)) sectorsByState.set(sector.stateId, []);
    sectorsByState.get(sector.stateId)!.push(sector);
  }

  for (const [stateId, stateSectors] of sectorsByState) {
    const capDoc = capacityByState.get(stateId);

    if (!capDoc) {
      for (const sector of stateSectors) {
        result.set(sector.sectorId, buildOnesMap(sector.revenueBasedOutput));
      }
      continue;
    }

    const contractsByResource = contractIndex.get(stateId);

    for (const resource of EXTRACTABLE_RESOURCES) {
      const totalCapacity = capDoc.resources[resource] ?? 0;

      if (totalCapacity <= 0) {
        for (const sector of stateSectors) {
          setMultiplier(result, sector.sectorId, resource, 0);
        }
        continue;
      }

      const contractsForResource = contractsByResource?.get(resource);
      const desiredByCorporation = new Map<string, number>();
      for (const sector of stateSectors) {
        const corporationId = sector.corporationId.toString();
        const output = desiredOutput(sector, resource);
        if (output > 0) {
          desiredByCorporation.set(
            corporationId,
            (desiredByCorporation.get(corporationId) ?? 0) + output
          );
        }
      }

      // A contract belongs to the corporation, not to each of its sectors.
      // Price the corporation's combined demand against its one allocation so
      // opening another sector cannot duplicate the same extraction rights.
      //
      // A lease is a reserved floor, not a ceiling: whatever a holder wants
      // beyond its reserved share competes for the open-access pool on the same
      // terms as everyone else. Paid concessions remain exclusive even when
      // unmined, whereas royalty-free finder's rights release unmined capacity
      // back to open access so small or idle discoverers do not strand ore.
      const reservedByCorporation = new Map<string, { allocated: number; desired: number }>();
      const exclusiveCapByCorporation = new Map<string, number>();
      let totalAllocated = 0;
      if (contractsForResource) {
        for (const [corporationId, bucket] of contractsForResource) {
          const exclusiveCap = totalCapacity * bucket.exclusiveShare;
          exclusiveCapByCorporation.set(corporationId, exclusiveCap);
          const totalShareCap = totalCapacity * (bucket.exclusiveShare + bucket.finderShare);
          const desired = desiredByCorporation.get(corporationId) ?? 0;
          const allocated = Math.min(desired, totalShareCap);
          totalAllocated += allocated;
          if (desired > 0) {
            reservedByCorporation.set(corporationId, { allocated, desired });
          }
        }
      }
      if (totalAllocated > totalCapacity) {
        const scale = totalCapacity / totalAllocated;
        for (const entry of reservedByCorporation.values()) {
          entry.allocated *= scale;
        }
      }
      // Lock capacity from the post-rescale allocations so a forced over-100%
      // grant cannot reserve more than the deposit.
      let totalLocked = 0;
      for (const [corporationId, exclusiveCap] of exclusiveCapByCorporation) {
        const allocated = reservedByCorporation.get(corporationId)?.allocated ?? 0;
        totalLocked += Math.max(allocated, exclusiveCap);
      }
      const openAccessPool = Math.max(0, totalCapacity - totalLocked);

      const residualOf = (sector: ExtractionSectorInput): number => {
        const output = desiredOutput(sector, resource);
        const reserved = reservedByCorporation.get(sector.corporationId.toString());
        if (!reserved) return output;
        if (!(reserved.desired > 0)) return 0;
        return output * (1 - reserved.allocated / reserved.desired);
      };
      // Cap each corporation's combined open-access claim weight at the open
      // pool itself: no company can extract more than the remaining deposit, so
      // overbuilding past it must not dilute disciplined miners or reward raw
      // plant-spam across one or multiple sectors.
      const corpOADemand = new Map<string, number>();
      for (const sector of stateSectors) {
        const res = residualOf(sector);
        if (res > 0) {
          const corporationId = sector.corporationId.toString();
          corpOADemand.set(corporationId, (corpOADemand.get(corporationId) ?? 0) + res);
        }
      }
      const effectiveClaimOf = (sector: ExtractionSectorInput): number => {
        const res = residualOf(sector);
        if (!(res > 0) || openAccessPool <= 0) return 0;
        const corpRes = corpOADemand.get(sector.corporationId.toString()) ?? 0;
        if (!(corpRes > openAccessPool)) return res;
        return res * (openAccessPool / corpRes);
      };
      const totalEffectiveOAClaims = stateSectors.reduce((sum, s) => sum + effectiveClaimOf(s), 0);
      const poolFill =
        openAccessPool <= 0 || totalEffectiveOAClaims <= 0
          ? 0
          : Math.min(1, openAccessPool / totalEffectiveOAClaims);

      for (const sector of stateSectors) {
        const corporationId = sector.corporationId.toString();
        const output = desiredOutput(sector, resource);
        const reserved = reservedByCorporation.get(corporationId);
        const hasContract = contractsForResource?.has(corporationId) ?? false;
        if (output <= 0) {
          setMultiplier(
            result,
            sector.sectorId,
            resource,
            openAccessPool <= 0 && !hasContract ? 0 : 1
          );
          continue;
        }
        const reservedUnits =
          reserved && reserved.desired > 0 ? output * (reserved.allocated / reserved.desired) : 0;
        const poolUnits = effectiveClaimOf(sector) * poolFill;
        setMultiplier(
          result,
          sector.sectorId,
          resource,
          Math.min(1, (reservedUnits + poolUnits) / output)
        );
      }
    }
  }

  return result;
}

/**
 * Plants corp phase (#4503): re-express multipliers computed against capped
 * desire as the fraction of each sector's FULL revenueBasedOutput granted. The
 * plants hard-min reads utilization over full output and divides by the active
 * fraction, so a bound mine then digs exactly its grant. An unbound resource
 * stays 1; sectors without a cap are returned unchanged.
 */
/**
 * Plants hard-min factor over the resources the state can actually supply.
 *
 * `utilization` (revenue-weighted over the full recipe) charges a sector for
 * resources its state does not hold at all, while the producer planner already
 * scales output by the available-resource yield share. That value share would
 * be charged twice. This re-expresses the grant over the resources present in
 * the state: 1 means the deposits grant everything the available mix wants,
 * below 1 means the deposit quantity itself binds.
 */
export function availableResourceGrantShare(
  outputUnits: Partial<Record<ExtractableResource, number>> | undefined,
  multipliers: Partial<Record<ExtractableResource, number>> | undefined,
  isAvailable: (resource: ExtractableResource) => boolean
): number {
  let total = 0;
  let granted = 0;
  for (const resource of EXTRACTABLE_RESOURCES) {
    if (!isAvailable(resource)) continue;
    const units = outputUnits?.[resource] ?? 0;
    if (!(units > 0)) continue;
    const raw = multipliers?.[resource] ?? 1;
    const mult = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 1;
    total += units;
    granted += units * mult;
  }
  return total > 0 ? granted / total : 1;
}

export function fullOutputMultipliers(
  sectors: ExtractionSectorInput[],
  multipliers: Map<string, Partial<Record<ExtractableResource, number>>>
): Map<string, Partial<Record<ExtractableResource, number>>> {
  const result = new Map(multipliers);
  for (const sector of sectors) {
    const mults = multipliers.get(sector.sectorId);
    if (!sector.plantOutputCap || !mults) continue;
    const full: Partial<Record<ExtractableResource, number>> = { ...mults };
    for (const [resource, mult] of Object.entries(mults) as [ExtractableResource, number][]) {
      const output = sector.revenueBasedOutput[resource] ?? 0;
      if (mult < 1 && output > 0)
        full[resource] = (mult * desiredOutput(sector, resource)) / output;
    }
    result.set(sector.sectorId, full);
  }
  return result;
}

function setMultiplier(
  map: Map<string, Partial<Record<ExtractableResource, number>>>,
  sectorId: string,
  resource: ExtractableResource,
  multiplier: number
): void {
  if (!map.has(sectorId)) map.set(sectorId, {});
  map.get(sectorId)![resource] = multiplier;
}

function buildOnesMap(
  output: Partial<Record<ExtractableResource, number>>
): Partial<Record<ExtractableResource, number>> {
  const result: Partial<Record<ExtractableResource, number>> = {};
  for (const resource of Object.keys(output) as ExtractableResource[]) {
    result[resource] = 1;
  }
  return result;
}
