import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { badRequest, handleRouteError, notFound } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import type { Character } from "@/lib/db/types/character";
import {
  findUkConstituency,
  getConstituenciesForUkRegion,
} from "@/lib/countries/uk/data/ukWestminster2024";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

type CommonsOffice = {
  type: "commons";
  state: string;
  seatsHeld?: number;
  constituency?: string;
  constituencyId?: string;
};

type PrimeMinisterOffice = {
  type: "primeMinister";
  state?: string;
  constituency?: string;
  constituencyId?: string;
};

type UkConstituencyOffice = CommonsOffice | PrimeMinisterOffice;

type UkCabinetOffice = { type: "ukCabinet"; positionId: string };

const selectConstituencySchema = z.object({
  constituencyId: z.string().trim().min(1, "Choose a constituency"),
});

function isCommonsOffice(office: Character["currentOffice"]): office is CommonsOffice {
  return (
    !!office && office.type === "commons" && "state" in office && typeof office.state === "string"
  );
}

function isPrimeMinisterOffice(office: Character["currentOffice"]): office is PrimeMinisterOffice {
  // Prime Minister `state` is optional and omitted by admin appointments,
  // so eligibility must not require it. The claimable region resolves from
  // office.state, else the holder's homeState.
  return !!office && office.type === "primeMinister";
}

function resolveClaimRegion(office: UkConstituencyOffice, homeState: unknown): string | undefined {
  if ("state" in office && typeof office.state === "string" && office.state) {
    return office.state;
  }
  return typeof homeState === "string" && homeState ? homeState : undefined;
}

function isUkCabinetOffice(office: Character["currentOffice"]): office is UkCabinetOffice {
  return !!office && office.type === "ukCabinet";
}

// Cabinet ministers keep their Commons seat: the electedOfficials record is
// retained while currentOffice points at the cabinet post, and it is restored
// when they leave cabinet. The constituency lives on that retained record.
async function findRetainedCommonsSeat(characterId: ObjectId) {
  const db = await getDb();
  const official = await electedOfficialsCollection(db).findOne({
    officeType: "commons",
    countryId: "UK",
    characterId,
  });
  if (!official || typeof official.state !== "string" || !official.state) return null;
  return official;
}

function isUkConstituencyOffice(
  office: Character["currentOffice"]
): office is UkConstituencyOffice {
  return isCommonsOffice(office) || isPrimeMinisterOffice(office);
}

// GET /api/character/constituency — Returns the current constituency choices for a UK Commons MP, cabinet minister or Prime Minister.
// Auth: requireAuthWithCharacter
// Errors: 401
async function handleGET() {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const office = auth.user.character.currentOffice;
    if (isUkCabinetOffice(office)) {
      const seat = await findRetainedCommonsSeat(new ObjectId(auth.user.character._id));
      if (!seat) {
        return NextResponse.json({
          eligible: false,
          constituencies: [],
          selected: null,
        });
      }
      return NextResponse.json({
        eligible: true,
        officeType: "commons",
        regionId: seat.state,
        selected: seat.constituencyId
          ? { id: seat.constituencyId, name: seat.constituency ?? seat.constituencyId }
          : null,
        constituencies: getConstituenciesForUkRegion(seat.state!),
      });
    }
    if (!isUkConstituencyOffice(office)) {
      return NextResponse.json({
        eligible: false,
        constituencies: [],
        selected: null,
      });
    }

    const regionId = resolveClaimRegion(office, auth.user.character.homeState);
    if (!regionId) {
      return NextResponse.json({
        eligible: false,
        constituencies: [],
        selected: null,
      });
    }
    const constituencies = getConstituenciesForUkRegion(regionId);
    // Other countries also have a "primeMinister" office, but Westminster
    // constituency data exists only for UK regions. No constituencies for the
    // region means there is nothing to pick, so the picker stays hidden.
    if (constituencies.length === 0) {
      return NextResponse.json({
        eligible: false,
        constituencies: [],
        selected: null,
      });
    }
    return NextResponse.json({
      eligible: true,
      officeType: office.type,
      regionId,
      selected: office.constituencyId
        ? { id: office.constituencyId, name: office.constituency ?? office.constituencyId }
        : null,
      constituencies,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);

// POST /api/character/constituency — Updates a UK Commons MP's, cabinet minister's or Prime Minister's constituency within their current region.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 404
export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, selectConstituencySchema);
    if (!parsed.success) {
      return NextResponse.json(badRequest("Choose a constituency").toJson(), { status: 400 });
    }
    const { constituencyId } = parsed.data;

    const character = auth.user.character;
    const office = character.currentOffice;
    if (isUkCabinetOffice(office)) {
      return selectCabinetMinisterConstituency(new ObjectId(character._id), constituencyId);
    }
    if (!isUkConstituencyOffice(office)) {
      return NextResponse.json(
        badRequest("Only sitting UK MPs and Prime Ministers can choose a constituency").toJson(),
        { status: 400 }
      );
    }

    const regionId = resolveClaimRegion(office, character.homeState);
    if (!regionId) {
      return NextResponse.json(
        badRequest("That constituency is not in your current UK region").toJson(),
        { status: 400 }
      );
    }
    const constituency = findUkConstituency(regionId, constituencyId);
    if (!constituency) {
      return NextResponse.json(
        badRequest("That constituency is not in your current UK region").toJson(),
        { status: 400 }
      );
    }

    const db = await getDb();
    const characterId = new ObjectId(character._id);

    // Check no other official already holds this constituency
    const existing = await electedOfficialsCollection(db).findOne({
      countryId: "UK",
      constituencyId,
      characterId: { $ne: characterId },
    });
    if (existing) {
      return NextResponse.json(
        badRequest(`${constituency.name} is already represented by another player`).toJson(),
        { status: 400 }
      );
    }

    const nextOffice: UkConstituencyOffice = {
      ...office,
      constituency: constituency.name,
      constituencyId: constituency.id,
    };
    const officeLabel = getOfficeLabel(nextOffice, "UK");
    const now = new Date();

    if (isCommonsOffice(office)) {
      // Commons: update the electedOfficials record then the character
      const officialUpdate = await electedOfficialsCollection(db).updateOne(
        {
          officeType: "commons",
          countryId: "UK",
          state: office.state,
          characterId,
        },
        {
          $set: {
            constituency: constituency.name,
            constituencyId: constituency.id,
            updatedAt: now,
          },
        }
      );
      if (officialUpdate.matchedCount === 0) {
        return NextResponse.json(notFound("Commons seat not found").toJson(), { status: 404 });
      }

      await charactersCollection(db).updateOne(
        { _id: characterId },
        {
          $set: {
            currentOffice: nextOffice,
            updatedAt: now,
          },
        }
      );

      await charactersCollection(db).updateOne(
        {
          _id: characterId,
          careerHistory: {
            $elemMatch: {
              type: "elected",
              "office.type": "commons",
              "office.state": office.state,
            },
          },
        },
        {
          $set: {
            "careerHistory.$[event].office.constituency": constituency.name,
            "careerHistory.$[event].office.constituencyId": constituency.id,
            "careerHistory.$[event].officeLabel": officeLabel,
            updatedAt: now,
          },
        },
        {
          arrayFilters: [
            {
              "event.type": "elected",
              "event.office.type": "commons",
              "event.office.state": office.state,
            },
          ],
        }
      );
    } else {
      // Prime Minister: no electedOfficials record — update character directly
      await charactersCollection(db).updateOne(
        { _id: characterId },
        {
          $set: {
            currentOffice: nextOffice,
            updatedAt: now,
          },
        }
      );

      await charactersCollection(db).updateOne(
        {
          _id: characterId,
          careerHistory: {
            $elemMatch: {
              type: "appointed",
              "office.type": "primeMinister",
            },
          },
        },
        {
          $set: {
            "careerHistory.$[event].office.constituency": constituency.name,
            "careerHistory.$[event].office.constituencyId": constituency.id,
            "careerHistory.$[event].officeLabel": officeLabel,
            updatedAt: now,
          },
        },
        {
          arrayFilters: [
            {
              "event.type": "appointed",
              "event.office.type": "primeMinister",
            },
          ],
        }
      );
    }

    return NextResponse.json({
      success: true,
      selected: { id: constituency.id, name: constituency.name },
      officeLabel,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// Cabinet minister: write the constituency to the retained Commons seat and the
// elected career entry only. currentOffice (the cabinet post) is left untouched;
// restoreCharacterOfficeAfterCabinet carries the constituency back on exit.
async function selectCabinetMinisterConstituency(characterId: ObjectId, constituencyId: string) {
  const seat = await findRetainedCommonsSeat(characterId);
  if (!seat) {
    return NextResponse.json(
      badRequest("Only sitting UK MPs and Prime Ministers can choose a constituency").toJson(),
      { status: 400 }
    );
  }
  const regionId = seat.state!;
  const constituency = findUkConstituency(regionId, constituencyId);
  if (!constituency) {
    return NextResponse.json(
      badRequest("That constituency is not in your current UK region").toJson(),
      { status: 400 }
    );
  }

  const db = await getDb();
  const existing = await electedOfficialsCollection(db).findOne({
    countryId: "UK",
    constituencyId,
    characterId: { $ne: characterId },
  });
  if (existing) {
    return NextResponse.json(
      badRequest(`${constituency.name} is already represented by another player`).toJson(),
      { status: 400 }
    );
  }

  const seatOffice: CommonsOffice = {
    type: "commons",
    state: regionId,
    constituency: constituency.name,
    constituencyId: constituency.id,
  };
  const officeLabel = getOfficeLabel(seatOffice, "UK");
  const now = new Date();

  const officialUpdate = await electedOfficialsCollection(db).updateOne(
    { officeType: "commons", countryId: "UK", state: regionId, characterId },
    {
      $set: {
        constituency: constituency.name,
        constituencyId: constituency.id,
        updatedAt: now,
      },
    }
  );
  if (officialUpdate.matchedCount === 0) {
    return NextResponse.json(notFound("Commons seat not found").toJson(), { status: 404 });
  }

  await charactersCollection(db).updateOne(
    {
      _id: characterId,
      careerHistory: {
        $elemMatch: { type: "elected", "office.type": "commons", "office.state": regionId },
      },
    },
    {
      $set: {
        "careerHistory.$[event].office.constituency": constituency.name,
        "careerHistory.$[event].office.constituencyId": constituency.id,
        "careerHistory.$[event].officeLabel": officeLabel,
        updatedAt: now,
      },
    },
    {
      arrayFilters: [
        {
          "event.type": "elected",
          "event.office.type": "commons",
          "event.office.state": regionId,
        },
      ],
    }
  );

  return NextResponse.json({
    success: true,
    selected: { id: constituency.id, name: constituency.name },
    officeLabel,
  });
}
