import {
  loadHu2011ElectoralDecision,
  openHu2011ElectoralProposal,
  Hu2011ElectoralConflict,
} from "@/lib/countries/hu/electoralProposals2011";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { createHuElectoralProposalHandlers } from "../../proposalRequest";

const handlers = createHuElectoralProposalHandlers({
  kind: "system2011",
  loadDecision: loadHu2011ElectoralDecision,
  openProposal: openHu2011ElectoralProposal,
  Conflict: Hu2011ElectoralConflict,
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
