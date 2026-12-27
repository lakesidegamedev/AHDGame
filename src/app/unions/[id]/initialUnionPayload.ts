import type {
  UnionBargainingCampaign,
  UnionBargainingEmployer,
} from "@/components/unions/UnionBargainingPanel";
import type { UnionPensionScheme } from "@/components/unions/UnionPensionSchemePanel";
import type {
  ActionableBill,
  EndorsementRow,
  SectorRow,
  UnionDetail,
  WorkforceSummary,
} from "./unionTypes";

export interface InitialUnionPayload {
  union?: UnionDetail | null;
  membershipStrength?: number;
  candidateEndorsements?: UnionDetail["candidateEndorsements"];
  endorsableElections?: UnionDetail["endorsableElections"];
  sectors?: SectorRow[];
  workforce?: WorkforceSummary | null;
  endorsements?: EndorsementRow[];
  actionableBills?: ActionableBill[];
  employerOptions?: UnionBargainingEmployer[];
  bargainingCampaigns?: UnionBargainingCampaign[];
  pensionScheme?: UnionPensionScheme | null;
}

export function buildInitialUnion(data: InitialUnionPayload | null): UnionDetail | null {
  if (!data?.union) return null;
  return {
    ...data.union,
    membershipStrength: data.membershipStrength,
    candidateEndorsements: data.candidateEndorsements ?? [],
    endorsableElections: data.endorsableElections ?? [],
  };
}
