import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { getAuthUser } from "@/lib/auth";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getCachedGameStateCore } from "@/lib/gameState";
import { getExecutiveOfficialFilter } from "@/lib/elections/executiveOfficeFilters";
import { governorOfficialFilter } from "@/lib/db/electedOfficialScope";
import { loadImpeachmentFilingWindow } from "@/lib/impeachment/filingWindow";
import { resolvePartyImpeachmentSponsor } from "@/lib/impeachment/partySponsor";
import { fileArticlesOfImpeachment } from "@/lib/impeachment/fileArticles";
import {
  countChamberSeats,
  houseImpeachmentVotesNeeded,
  senateConvictionVotesNeeded,
  impeachmentStageChamberOfficeType,
} from "@/lib/impeachment/impeachmentTally";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { impeachmentsCollection } from "@/lib/db/repositories/impeachments";

/** The all-seats bar a player needs to read a vote in progress. */
export interface ImpeachmentChamberInfo {
  seats: number;
  needed: number;
}

const fileSchema = z.object({
  countryId: z.string().min(1),
  proposeViaPartyNpp: z.boolean().optional().default(false),
  office: z
    .enum(["president", "governor", "vicePresident", "cabinet"])
    .optional()
    .default("president"),
  state: z.string().optional(),
  targetNppId: z
    .string()
    .refine((v) => ObjectId.isValid(v), "Invalid NPP id")
    .optional(),
  targetCabinetMemberId: z
    .string()
    .refine((v) => ObjectId.isValid(v), "Invalid cabinet appointment")
    .optional(),
  // Required for president; optional for governor (resolved from state).
  targetCharacterId: z
    .string()
    .refine((v) => ObjectId.isValid(v), "Invalid character id")
    .optional(),
});

// GET /api/impeachments?countryId=US[&targetCharacterId=...] — list recent
// impeachments for a country (most recent first). Public read.
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const countryId = url.searchParams.get("countryId");
    if (!countryId || !(countryId in COUNTRY_CONFIGS)) {
      return errorResponse(400, "Unknown or missing countryId");
    }
    const targetCharacterId = url.searchParams.get("targetCharacterId");
    const targetNppId = url.searchParams.get("targetNppId");
    const query: Record<string, unknown> = { countryId };
    if (targetNppId && ObjectId.isValid(targetNppId)) query.targetNppId = new ObjectId(targetNppId);
    if (targetCharacterId && ObjectId.isValid(targetCharacterId)) {
      query.targetCharacterId = new ObjectId(targetCharacterId);
    }
    // Governor cases are looked up by state + office (the client need not know
    // the sitting governor's characterId).
    const office = url.searchParams.get("office");
    const state = url.searchParams.get("state");
    if (office && ["president", "governor", "vicePresident", "cabinet"].includes(office))
      query.targetOffice = office;
    const targetCabinetMemberId = url.searchParams.get("targetCabinetMemberId");
    if (office === "cabinet" && targetCabinetMemberId && ObjectId.isValid(targetCabinetMemberId))
      query.targetCabinetMemberId = new ObjectId(targetCabinetMemberId);
    if (state) query.state = state;

    const db = await getDb();
    const impeachments = await impeachmentsCollection(db)
      .find(query)
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();

    // Attach the all-seats bar (chamber size + ayes needed) for every open
    // case so the panel can show what passage actually takes. Seat counts are
    // memoized per chamber; most requests touch one or two. Cache the PROMISE,
    // not the resolved count: these callbacks all run to their first await
    // before any of them resolves, so caching the number would let every case
    // in the same chamber issue its own duplicate seat scan.
    const seatCache = new Map<string, Promise<number>>();
    const chambers = await Promise.all(
      impeachments.map(async (imp): Promise<ImpeachmentChamberInfo | null> => {
        if (imp.stage !== "house" && imp.stage !== "senate") return null;
        const officeType = impeachmentStageChamberOfficeType(imp);
        if (!officeType) return null;
        // The chamber frozen on the case when this stage opened is the one the
        // verdict is measured against; fall back to the live roster for legacy
        // cases that carry no snapshot.
        const frozen = imp.stage === "house" ? imp.houseChamber : imp.senateChamber;
        let seats: number;
        if (frozen) {
          seats = frozen.seats;
        } else {
          const stateScope = imp.targetOffice === "governor" ? (imp.state ?? "") : "";
          const cacheKey = `${officeType}|${stateScope}`;
          let pending = seatCache.get(cacheKey);
          if (!pending) {
            pending = countChamberSeats(db, imp.countryId, officeType, stateScope || undefined);
            seatCache.set(cacheKey, pending);
          }
          seats = await pending;
        }
        return {
          seats,
          needed:
            imp.stage === "house"
              ? houseImpeachmentVotesNeeded(seats)
              : senateConvictionVotesNeeded(seats),
        };
      })
    );

    // Resolve the viewer so each case can carry THEIR pre-whip ballot, and so
    // the raw whippedFromVote map never leaves the server: it names every
    // member a party force-voted, which is nobody else's business.
    const viewer = await getAuthUser().catch(() => null);
    const viewerCharacter = viewer ? await getCharacterByUserId(db, viewer.userId) : null;
    const viewerCharacterId = viewerCharacter?._id.toString() ?? null;
    const partyAccess =
      viewerCharacter && countryId in COUNTRY_CONFIGS
        ? await resolvePartyImpeachmentSponsor(
            db,
            countryId as CountryId,
            viewerCharacter,
            office === "governor" ? "governor" : "president",
            state?.toUpperCase()
          )
        : null;

    const official = await electedOfficialsCollection(db).findOne(
      office === "governor"
        ? governorOfficialFilter(countryId as CountryId, state?.toUpperCase() ?? "")
        : getExecutiveOfficialFilter(countryId as CountryId, "president"),
      { projection: { characterId: 1 } }
    );
    const target =
      office === "vicePresident" || office === "cabinet"
        ? null
        : official?.characterId
          ? await charactersCollection(db).findOne(
              { _id: official.characterId },
              { projection: { careerHistory: 1 } }
            )
          : null;
    const filingWindow = target
      ? await loadImpeachmentFilingWindow(
          db,
          target,
          countryId as CountryId,
          office === "governor" ? "governor" : "president",
          state?.toUpperCase(),
          (await getCachedGameStateCore(db))?.currentTurn ?? 0
        )
      : null;

    return NextResponse.json({
      filingWindow,
      canFileViaPartyNpp: Boolean(partyAccess?.authorized && partyAccess.npp),
      impeachments: impeachments.map((imp, i) => {
        const { whippedFromVote, ...rest } = imp;
        return {
          ...rest,
          chamber: chambers[i],
          myWhippedFromOriginal: viewerCharacterId
            ? (whippedFromVote?.[viewerCharacterId] ?? null)
            : null,
        };
      }),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// POST /api/impeachments — file articles of impeachment against the sitting president.
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, fileSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const {
      countryId,
      office,
      state,
      targetCharacterId,
      targetCabinetMemberId,
      targetNppId,
      proposeViaPartyNpp,
    } = parsed.data;
    if (!(countryId in COUNTRY_CONFIGS)) {
      return errorResponse(400, "Unknown countryId");
    }

    const db = await getDb();
    const character = await getCharacterByUserId(db, auth.user.userId);
    if (!character) {
      return errorResponse(400, "No character");
    }

    const result = await fileArticlesOfImpeachment(
      db,
      countryId as CountryId,
      character,
      auth.user.isAdmin === true,
      {
        office,
        targetNppId: targetNppId ? new ObjectId(targetNppId) : undefined,
        targetCabinetMemberId: targetCabinetMemberId
          ? new ObjectId(targetCabinetMemberId)
          : undefined,
        state: state?.toUpperCase(),
        proposeViaPartyNpp,
        targetCharacterId: targetCharacterId ? new ObjectId(targetCharacterId) : undefined,
      }
    );
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return handleRouteError(error);
  }
}
