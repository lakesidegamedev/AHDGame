/**
 * Extraction concessions reserve capacity for a company in a region. Multiple
 * active concessions add together, and all of the company's sectors share that
 * allocation: see indexContractShares.
 */
import type { ExtractableResource } from "@/lib/constants/commodities";
import { PROSPECT_FINDER_RIGHTS_GRANTOR } from "@/lib/constants/prospecting";

export interface ContractShareBucket {
  /** Paid government or admin concessions that remain exclusive even when unmined. */
  exclusiveShare: number;
  /** Royalty-free prospecting finder's rights; unmined remainder spills to open access. */
  finderShare: number;
}

export function indexContractShares(
  contracts: readonly {
    stateId: string;
    corporationId: string;
    resource: ExtractableResource;
    share: number;
    grantedBy?: string;
  }[]
): Map<string, Map<ExtractableResource, Map<string, ContractShareBucket>>> {
  const result = new Map<string, Map<ExtractableResource, Map<string, ContractShareBucket>>>();
  for (const contract of contracts) {
    let resources = result.get(contract.stateId);
    if (!resources) result.set(contract.stateId, (resources = new Map()));
    let companies = resources.get(contract.resource);
    if (!companies) resources.set(contract.resource, (companies = new Map()));
    const bucket = companies.get(contract.corporationId) ?? { exclusiveShare: 0, finderShare: 0 };
    if (contract.grantedBy === PROSPECT_FINDER_RIGHTS_GRANTOR) {
      bucket.finderShare += contract.share;
    } else {
      bucket.exclusiveShare += contract.share;
    }
    companies.set(contract.corporationId, bucket);
  }
  return result;
}
