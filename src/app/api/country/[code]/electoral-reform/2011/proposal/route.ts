import {
  loadHu2011ElectoralDecision,
  openHu2011ElectoralProposal,
  Hu2011ElectoralConflict,
} from "@/lib/countries/hu/electoralProposals2011";
import { createHuElectoralProposalHandlers } from "../../proposalRequest";

const handlers = createHuElectoralProposalHandlers({
  kind: "system2011",
  loadDecision: loadHu2011ElectoralDecision,
  openProposal: openHu2011ElectoralProposal,
  Conflict: Hu2011ElectoralConflict,
});

export const GET = handlers.GET;
export const POST = handlers.POST;
