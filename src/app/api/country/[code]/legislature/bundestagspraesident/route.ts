import { getBundestagComposition } from "@/lib/congress/bundestagComposition";
import { resolveBundestagspraesidentElection } from "@/lib/congress/bundestagspraesident/resolveElection";
import { handleBundestagspraesidentAction } from "@/lib/congress/bundestagspraesident/actions";
import { bundestagspraesidentNominationsCollection } from "@/lib/db/repositories/bundestagspraesidentNominations";
import { bundestagspraesidentElectionsCollection } from "@/lib/db/repositories/bundestagspraesidentElections";
import {
  handleChamberChairGet,
  handleChamberChairPost,
  type ChamberChairRouteConfig,
} from "@/lib/congress/leadership/chamberChairRoute";

const BUNDESTAG_CONFIG: ChamberChairRouteConfig<
  Awaited<ReturnType<typeof getBundestagComposition>>
> = {
  feature: "deApi",
  countryId: "DE",
  wrongCountryMessage: "Bundestagspräsident endpoint is DE-only",
  officeType: "bundestag",
  viewerSittingField: "isSittingMdB",
  roleKey: "speaker_of_the_bundestag",
  canRunField: "canRunForBundestagspraesident",
  includeLeaderProfile: true,
  rateLimitPrefix: "api/country/[code]/legislature/bundestagspraesident",
  getComposition: (db, partyMap) => getBundestagComposition(db, partyMap),
  getElection: (db) => bundestagspraesidentElectionsCollection(db).findOne({ _id: "current" }),
  getNominations: (db) =>
    bundestagspraesidentNominationsCollection(db)
      .find({ status: { $in: ["open", "voting"] } })
      .sort({ votesFor: -1 })
      .toArray(),
  resolveElection: (db, partyMap) => resolveBundestagspraesidentElection(db, partyMap),
  handleAction: ({ db, partyMap, compositionData, authUser, action, nominationId }) =>
    handleBundestagspraesidentAction({
      db,
      partyMap,
      bundestag: compositionData,
      authUser,
      action,
      nominationId,
    }),
};

// GET - Returns current Bundestagspräsident, election state, and nominations.
// Auth: public
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return handleChamberChairGet(code, BUNDESTAG_CONFIG);
}

// POST - declare | withdraw | vote | start_election | force_end
// Auth: requireBasicAuth
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return handleChamberChairPost(request, code, BUNDESTAG_CONFIG);
}
