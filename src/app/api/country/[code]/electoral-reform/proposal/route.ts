import {
  loadHu1994ElectoralDecision,
  openHu1994ElectoralProposal,
  Hu1994ElectoralConflict,
} from "@/lib/countries/hu/electoralProposals1994";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { createHuElectoralProposalHandlers } from "../proposalRequest";

const handlers = createHuElectoralProposalHandlers({
  kind: "threshold1994",
  loadDecision: loadHu1994ElectoralDecision,
  openProposal: openHu1994ElectoralProposal,
  Conflict: Hu1994ElectoralConflict,
});

export const GET = handlers.GET;

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    if (!countryHasFeature("huApi", (await params).code.toUpperCase())) {
      return errorResponse(404, "No Hungarian electoral decision here");
    }
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    return handlers.handlePost(request, auth.user);
  } catch (error) {
    return handleRouteError(error);
  }
}
