import {
  loadHu1994ElectoralDecision,
  openHu1994ElectoralProposal,
  Hu1994ElectoralConflict,
} from "@/lib/countries/hu/electoralProposals1994";
import { createHuElectoralProposalHandlers } from "../proposalRequest";

const handlers = createHuElectoralProposalHandlers({
  kind: "threshold1994",
  loadDecision: loadHu1994ElectoralDecision,
  openProposal: openHu1994ElectoralProposal,
  Conflict: Hu1994ElectoralConflict,
});

export const GET = handlers.GET;
export const POST = handlers.POST;
