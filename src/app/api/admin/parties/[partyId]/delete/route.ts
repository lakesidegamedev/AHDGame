/**
 * POST /api/admin/parties/[partyId]/delete?country=XX
 *   — Delete a party and all associated state parties
 *
 * partyId is the party's sequentialId (e.g. "3"). country query param scopes
 * the lookup — sequentialId is only unique within a country.
 */
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { NationalPartyElection } from "@/lib/db/types/nationalPartyElection";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PartyBudget } from "@/lib/db/types/partyBudget";
import type { StatePartyElection } from "@/lib/db/types/statePartyElection";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { notifyGovernorOfSenateVacancy } from "@/lib/governors/senateVacancy";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { nationalPartyElectionsCollection } from "@/lib/db/repositories/nationalPartyElections";
import { statePartyElectionsCollection } from "@/lib/db/repositories/statePartyElections";
import { partyBudgetCollection } from "@/lib/db/repositories/partyBudget";

export async function POST(request: Request, { params }: { params: Promise<{ partyId: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { partyId } = await params;

    const url = new URL(request.url);
    const countryRaw = url.searchParams.get("country")?.toUpperCase();
    if (!countryRaw || !COUNTRY_CONFIGS[countryRaw as CountryId]) {
      return errorResponse(400, "country query param is required (US, UK, CA, DE, JP)");
    }
    const countryId = countryRaw as CountryId;

    const partySeqId = Number(partyId);
    if (!Number.isFinite(partySeqId)) {
      return errorResponse(400, "Invalid party id");
    }

    const db = await getDb();

    // Resolve party by (sequentialId, countryId) — the canonical unique key.
    const party = await politicalPartiesCollection(db).findOne({
      sequentialId: partySeqId,
      countryId,
    });
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    // Don't allow deleting default/major parties
    if (party.isDefault) {
      return errorResponse(400, "Cannot delete a default (major) party");
    }

    const partySeqIdStr = String(party.sequentialId);
    const partyCountryId = party.countryId ?? "US";

    // Cascade-clean the party's NPPs: pull them out of active/upcoming
    // candidacies and held seats, then retire them. Otherwise they are left
    // orphaned, holding seats and running for a party that no longer exists.
    const partyNpps = await nppsCollection(db)
      .find({ countryId: partyCountryId, party: partySeqIdStr, retiredAt: null })
      .project<{ _id: NPP["_id"] }>({ _id: 1 })
      .toArray();
    const partyNppIds = partyNpps.map((n) => n._id);

    let nppCandidateRowsDeleted = 0;
    let nppOfficialRowsDeleted = 0;
    let nppsRetired = 0;

    if (partyNppIds.length > 0) {
      // Pull from active/upcoming election candidate lists (matches the pattern
      // in src/app/api/admin/npps/lib/remove.ts — completed elections are left
      // alone for historical accuracy).
      const liveElections = await electionsCollection(db)
        .find({ countryId: partyCountryId, status: { $in: ["upcoming", "active"] } })
        .project<{ _id: Election["_id"] }>({ _id: 1 })
        .toArray();
      const liveElectionIds = liveElections.map((e) => e._id);

      if (liveElectionIds.length > 0) {
        const candRes = await electionCandidatesCollection(db).deleteMany({
          electionId: { $in: liveElectionIds },
          nppId: { $in: partyNppIds },
        });
        nppCandidateRowsDeleted = candRes.deletedCount;
      }

      // Vacate held seats. House/stateSenate vacancies are derived from totals,
      // not stored as rows (see src/app/api/admin/officials/cleanup/route.ts),
      // so deletion — not nulling — is the correct cleanup for every officeType.
      // Read rows first so we can fire senate-vacancy notifications to governors,
      // matching the convention in /api/officials/[id]/resign.
      const heldOfficials = await electedOfficialsCollection(db)
        .find({ nppId: { $in: partyNppIds } })
        .toArray();

      if (heldOfficials.length > 0) {
        const offRes = await electedOfficialsCollection(db).deleteMany({
          _id: { $in: heldOfficials.map((o) => o._id) },
        });
        nppOfficialRowsDeleted = offRes.deletedCount;

        for (const o of heldOfficials) {
          if (o.officeType === "senate") {
            await notifyGovernorOfSenateVacancy(db, o.state, o.senateClass);
          }
        }
      }

      // Retire the NPPs themselves.
      const now = new Date();
      const retireRes = await nppsCollection(db).updateMany(
        { _id: { $in: partyNppIds } },
        { $set: { retiredAt: now, currentOffice: null, updatedAt: now } }
      );
      nppsRetired = retireRes.modifiedCount;
    }

    // Delete all associated state party organizations (must match both partyId AND countryId)
    const statePartyResult = await statePartyOrgCollection(db).deleteMany({
      partyId: partySeqIdStr,
      countryId: partyCountryId,
    });

    // Delete all party budgets (must match both partyId AND countryId)
    const budgetResult = await partyBudgetCollection(db).deleteMany({
      partyId: partySeqIdStr,
      countryId: partyCountryId,
    });

    // Delete all party leadership elections (both national and state)
    // National elections have countryId
    const nationalElectionResult = await nationalPartyElectionsCollection(db).deleteMany({
      partyId: partySeqIdStr,
      countryId: partyCountryId,
    });

    // StatePartyElection doesn't have countryId — resolve via states collection
    const countryStates = await statesCollection<Document>(db)
      .find({ countryId: partyCountryId })
      .project({ _id: 1 })
      .toArray();
    const countryStateIds = countryStates.map((s) => s._id as string);
    const stateElectionResult = await statePartyElectionsCollection(db).deleteMany({
      partyId: partySeqIdStr,
      stateId: { $in: countryStateIds },
    });

    // Delete the national party by its ObjectId _id — the canonical primary key.
    await politicalPartiesCollection(db).deleteOne({ _id: party._id });

    return NextResponse.json({
      success: true,
      message:
        `Deleted party "${party.name}" and ${statePartyResult.deletedCount} state party organizations` +
        (nppsRetired > 0
          ? ` (retired ${nppsRetired} NPPs, freed ${nppOfficialRowsDeleted} held seats, withdrew ${nppCandidateRowsDeleted} candidacies)`
          : ""),
      details: {
        statePartiesDeleted: statePartyResult.deletedCount,
        budgetsDeleted: budgetResult.deletedCount,
        nationalElectionsDeleted: nationalElectionResult.deletedCount,
        stateElectionsDeleted: stateElectionResult.deletedCount,
        nppsRetired,
        nppCandidateRowsDeleted,
        nppOfficialRowsDeleted,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
