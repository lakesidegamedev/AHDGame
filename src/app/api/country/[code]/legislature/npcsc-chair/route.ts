import { getNpcComposition } from "@/lib/congress/npcComposition";
import { resolveNpcscChairElection } from "@/lib/congress/npcscChair/resolveElection";
import { handleNpcscChairAction } from "@/lib/congress/npcscChair/actions";
import { npcscChairNominationsCollection } from "@/lib/db/repositories/npcscChairNominations";
import { npcscChairElectionsCollection } from "@/lib/db/repositories/npcscChairElections";
import {
  handleChamberChairGet,
  handleChamberChairPost,
  type ChamberChairRouteConfig,
} from "@/lib/congress/leadership/chamberChairRoute";

const NPCSC_CONFIG: ChamberChairRouteConfig<Awaited<ReturnType<typeof getNpcComposition>>> = {
  feature: "cnApi",
  countryId: "CN",
  wrongCountryMessage: "NPCSC Chairman endpoint is CN-only",
  officeType: "npcDelegate",
  viewerSittingField: "isSittingDelegate",
  roleKey: "chair_npcsc",
  canRunField: "canRun",
  includeLeaderProfile: true,
  rateLimitPrefix: "api/country/[code]/legislature/npcsc-chair",
  getComposition: (db, partyMap) => getNpcComposition(db, partyMap),
  getElection: (db) => npcscChairElectionsCollection(db).findOne({ _id: "current" }),
  getNominations: (db) =>
    npcscChairNominationsCollection(db)
      .find({ status: { $in: ["open", "voting"] } })
      .sort({ votesFor: -1 })
      .toArray(),
  resolveElection: (db, partyMap) => resolveNpcscChairElection(db, partyMap),
  handleAction: ({ db, partyMap, compositionData, authUser, action, nominationId }) =>
    handleNpcscChairAction({
      db,
      partyMap,
      npc: compositionData,
      authUser,
      action,
      nominationId,
    }),
};

// GET - Returns current NPCSC Chairman, election state, and nominations.
// Auth: public
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return handleChamberChairGet(code, NPCSC_CONFIG);
}

// POST - declare | withdraw | vote | start_election | force_end
// Auth: requireBasicAuth
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return handleChamberChairPost(request, code, NPCSC_CONFIG);
}
