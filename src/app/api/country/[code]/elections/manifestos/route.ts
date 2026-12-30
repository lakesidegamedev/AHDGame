/**
 * Batch manifesto read for the elections page.
 *
 * GET /api/country/[code]/elections/manifestos?electionIds=<id>,<id>,…
 *   → { catalog, pledgeCount, isPartyLeader, party, manifestos } where
 *     `manifestos` is keyed by election id, `null` where the caller's party has
 *     not written one.
 *
 * The page renders one ManifestoFlavorBar per contested race, and each used to
 * fetch its own manifesto and repeat the session/party lookups plus the
 * identical `catalog`/`party`/`isPartyLeader`. This answers the whole page in
 * two queries. The per-election route stays for POST (save/lock).
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getCurrentTurn } from "@/lib/currentTurn";
import { getDb } from "@/lib/mongodb";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { withNoStore } from "@/lib/api/withNoStore";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { pledgeCatalogFor } from "@/lib/countries/uk/manifesto/pledgeCatalog";
import {
  getManifestosCollection,
  getManifestosForElections,
} from "@/lib/db/collections/manifestos";
import { MANIFESTO_PLEDGE_COUNT, MAX_MANIFESTO_ELECTION_IDS } from "@/lib/db/types/manifesto";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { loadGoverningManifestoRecord } from "@/lib/elections/manifestos/deliveryRecord";
import { brokenPledgeElectionMultiplier } from "@/lib/countries/uk/manifesto/manifestoPopularity";
import { manifestoCampaignId } from "@/lib/elections/manifestos/campaignId";
import {
  supportsManifestos,
  usesNationalManifesto,
  usesPublicCampaignManifestos,
} from "@/lib/elections/manifestos/campaigns";

// withNoStore: the body is per-user (your party, your pledges). The header also
// carries `no-transform`, which stops Cloudflare re-compressing the JSON with
// zstd — an encoding some Android System WebView builds cannot decode, which
// surfaces to the client fetch() as a thrown "Network error" and would make the
// manifesto bars vanish on exactly those devices.
export const GET = withNoStore(
  async (request: Request, { params }: { params: Promise<{ code: string }> }) => {
    try {
      const { code } = await params;
      const countryId = code.toUpperCase() as CountryId;
      if (!COUNTRY_CONFIGS[countryId]) {
        return errorResponse(400, "Invalid country");
      }
      if (!supportsManifestos(countryId)) {
        return errorResponse(400, "Manifestos are not available in this country");
      }

      const raw = new URL(request.url).searchParams.get("electionIds");
      if (!raw) {
        return errorResponse(400, "electionIds is required");
      }
      const requested = raw.split(",").filter(Boolean);
      if (requested.length === 0) {
        return errorResponse(400, "electionIds is required");
      }
      if (requested.length > MAX_MANIFESTO_ELECTION_IDS) {
        return errorResponse(400, `At most ${MAX_MANIFESTO_ELECTION_IDS} elections per request`);
      }
      if (!requested.every((id) => ObjectId.isValid(id))) {
        return errorResponse(400, "Invalid electionId");
      }
      // De-duplicate, and remember each id's canonical (lowercase) form against
      // the caller's own spelling. `ObjectId.isValid` accepts uppercase hex,
      // which round-trips to a different string, so replying with
      // `String(row.electionId)` would leave the caller's key null and add one
      // it never asked for. Every key we answer with is a key we were given.
      const originalByCanonical = new Map<string, string>();
      for (const id of requested) originalByCanonical.set(id.toLowerCase(), id);
      const ids = [...originalByCanonical.values()];

      const auth = await requireHumanSessionWithCharacter(request);
      if (!auth.ok) return auth.response;

      const db = await getDb();
      const party = await politicalPartiesCollection(db).findOne(
        {
          countryId,
          chairId: auth.user.character._id,
        },
        { projection: { name: 1, sequentialId: 1 } }
      );

      const catalog = pledgeCatalogFor(countryId).map((e) => ({
        id: e.id,
        label: e.label,
        blurb: e.blurb,
        policyDomain: e.policyDomain,
      }));

      // Every requested election gets a key, so the client can tell "no manifesto
      // yet" from "not asked for". Only the current chair gets their own draft.
      const manifestos: Record<string, ManifestoView | null> = Object.fromEntries(
        ids.map((id) => [id, null])
      );

      const publishCampaigns = usesPublicCampaignManifestos(countryId);
      const published: Record<string, PublishedManifestoView[]> = {};
      if (party || publishCampaigns) {
        const entries: { key: string; campaignId: ObjectId }[] = [];
        if (usesNationalManifesto(countryId)) {
          const elections = await electionsCollection(db)
            .find(
              { _id: { $in: ids.map((id) => new ObjectId(id)) }, countryId },
              { projection: { _id: 1, electionType: 1, endTurn: 1, endTime: 1 } }
            )
            .toArray();
          for (const election of elections) {
            const campaignId = manifestoCampaignId(countryId, election);
            const key = originalByCanonical.get(election._id.toHexString());
            if (campaignId && key) entries.push({ key, campaignId });
          }
        } else {
          for (const key of ids) entries.push({ key, campaignId: new ObjectId(key) });
        }
        const campaignIds = new Map(
          entries.map(({ campaignId }) => [campaignId.toHexString(), campaignId])
        );
        const [ownRows, publicRows] = await Promise.all([
          party
            ? getManifestosForElections(
                db,
                countryId,
                [...campaignIds.values()],
                String(party.sequentialId)
              )
            : [],
          publishCampaigns && campaignIds.size > 0
            ? getManifestosCollection(db)
                .find(
                  {
                    countryId,
                    electionId: { $in: [...campaignIds.values()] },
                    lockedAt: { $type: "date" },
                  },
                  { projection: { electionId: 1, party: 1, pledges: 1 } }
                )
                .toArray()
            : [],
        ]);
        const manifestosByCampaign = new Map(ownRows.map((row) => [String(row.electionId), row]));
        const publicPartyIds = [
          ...new Set(publicRows.map((row) => Number(row.party)).filter(Number.isSafeInteger)),
        ];
        const publicParties = publicPartyIds.length
          ? await politicalPartiesCollection(db)
              .find(
                { countryId, sequentialId: { $in: publicPartyIds } },
                { projection: { name: 1, sequentialId: 1 } }
              )
              .toArray()
          : [];
        const names = new Map(publicParties.map((row) => [String(row.sequentialId), row.name]));
        const publicByCampaign = new Map<string, PublishedManifestoView[]>();
        for (const row of publicRows) {
          const campaign = String(row.electionId);
          const partyName = names.get(row.party);
          if (!partyName || !row.pledges?.length) continue;
          const entry = {
            partyId: row.party,
            partyName,
            pledges: row.pledges.map((p) => p.catalogEntryId),
          };
          const current = publicByCampaign.get(campaign);
          if (current) current.push(entry);
          else publicByCampaign.set(campaign, [entry]);
        }
        for (const { key, campaignId } of entries) {
          if (publishCampaigns) published[key] = publicByCampaign.get(String(campaignId)) ?? [];
          const row = manifestosByCampaign.get(campaignId.toHexString());
          if (!row) continue;
          manifestos[key] = {
            // A row missing its pledges used to break one bar; batching would
            // make it 500 the whole page, so degrade to "no pledges" instead.
            pledges: (row.pledges ?? []).map((p) => p.catalogEntryId),
            locked: Boolean(row.lockedAt),
            lockedAt: row.lockedAt ? new Date(row.lockedAt).toISOString() : null,
          };
        }
      }

      const record = publishCampaigns
        ? await loadGoverningManifestoRecord(db, countryId, await getCurrentTurn(db))
        : null;
      const recordParty = record
        ? await politicalPartiesCollection(db).findOne(
            { countryId, sequentialId: Number(record.party) },
            { projection: { name: 1 } }
          )
        : null;
      const governingRecord: GoverningRecordView | null =
        record && recordParty
          ? {
              partyName: recordParty.name,
              kept: record.delivery.kept,
              total: record.delivery.total,
              pledges: record.delivery.perPledge.map(({ catalogEntryId, kept }) => ({
                id: catalogEntryId,
                kept,
              })),
              voteLossPct:
                Math.round((1 - brokenPledgeElectionMultiplier(record.delivery)) * 1000) / 10,
            }
          : null;

      return NextResponse.json({
        catalog,
        pledgeCount: MANIFESTO_PLEDGE_COUNT,
        isPartyLeader: Boolean(party),
        party: party ? { id: String(party.sequentialId), name: party.name } : null,
        manifestos,
        ...(publishCampaigns ? { published, governingRecord } : {}),
      });
    } catch (err) {
      return handleRouteError(err);
    }
  }
);

interface ManifestoView {
  pledges: string[];
  locked: boolean;
  lockedAt: string | null;
}

interface GoverningRecordView {
  partyName: string;
  kept: number;
  total: number;
  pledges: { id: string; kept: boolean }[];
  voteLossPct: number;
}

interface PublishedManifestoView {
  partyId: string;
  partyName: string;
  pledges: string[];
}
