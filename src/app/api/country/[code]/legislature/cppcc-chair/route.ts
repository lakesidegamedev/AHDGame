import { getNpcComposition } from "@/lib/congress/npcComposition";
import { resolveCppccChairElection } from "@/lib/congress/cppccChair/resolveElection";
import { handleCppccChairAction } from "@/lib/congress/cppccChair/actions";
import { cppccChairNominationsCollection } from "@/lib/db/repositories/cppccChairNominations";
import { cppccChairElectionsCollection } from "@/lib/db/repositories/cppccChairElections";
import {
  handleChamberChairGet,
  handleChamberChairPost,
  type ChamberChairRouteConfig,
} from "@/lib/congress/leadership/chamberChairRoute";

const CPPCC_CONFIG: ChamberChairRouteConfig<Awaited<ReturnType<typeof getNpcComposition>>> = {
  feature: "cnApi",
  countryId: "CN",
  wrongCountryMessage: "CPPCC Chairman endpoint is CN-only",
  officeType: "npcDelegate",
  viewerSittingField: "isSittingDelegate",
  roleKey: "chair_cppcc",
  canRunField: "canRun",
  includeLeaderProfile: false,
  rateLimitPrefix: "api/country/[code]/legislature/cppcc-chair",
  getComposition: (db, partyMap) => getNpcComposition(db, partyMap),
  getElection: (db) => cppccChairElectionsCollection(db).findOne({ _id: "current" }),
  getNominations: (db) =>
    cppccChairNominationsCollection(db)
      .find({ status: { $in: ["open", "voting"] } })
      .sort({ votesFor: -1 })
      .toArray(),
  resolveElection: (db, partyMap) => resolveCppccChairElection(db, partyMap),
  handleAction: ({ db, partyMap, compositionData, authUser, action, nominationId }) =>
    handleCppccChairAction({
      db,
      partyMap,
      npc: compositionData,
      authUser,
      action,
      nominationId,
    }),
};

// GET - Returns current CPPCC Chairman, election state, and nominations.
// Auth: public
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return handleChamberChairGet(code, CPPCC_CONFIG);
}

// POST - declare | withdraw | vote | start_election | force_end
// Auth: requireBasicAuth
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return handleChamberChairPost(request, code, CPPCC_CONFIG);
}
