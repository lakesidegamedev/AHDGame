import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { errorResponse } from "@/lib/api/errors";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { ALERT_POSTURES, type AlertPosture } from "@/lib/constants/orgPosture";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { getOrganizationPosturesCollection } from "@/lib/db/collections";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { INTERNATIONAL_ORGANIZATIONS } from "@/lib/constants/internationalOrganizations";
import { committingPostures, mutualDefenceBasis } from "@/lib/constants/mutualDefence";
import { resolveOrgCategory } from "@/lib/constants/orgCategory";
import {
  buildEmbargoPreview,
  buildPosturePreview,
  buildWarDeclarationPreview,
} from "@/lib/diplomacy/rules/diplomacyPreview";
import { getAllCountryAccess } from "@/lib/countryAccess";
import { loadMilitaryBlocRollForPreset } from "@/lib/military/blocLookup";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import type { DefencePact } from "@/lib/military/treatyDefence";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import type { ConflictDoc } from "@/lib/db/types/conflict";

const countrySchema = z
  .string()
  .trim()
  .min(2)
  .max(3)
  .transform((v) => v.toUpperCase())
  .refine((v): v is CountryId => v in COUNTRY_CONFIGS, "Invalid country code");

const previewSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("declare_war"),
    actorCountryId: countrySchema,
    targetCountryId: countrySchema,
  }),
  z.object({
    action: z.literal("impose_embargo"),
    actorCountryId: countrySchema,
    targetCountryId: countrySchema,
    commodity: z.string().trim().min(1).max(64).optional(),
  }),
  z.object({
    action: z.literal("set_posture"),
    organizationId: z.string().trim().min(1).max(64),
    posture: z.enum(ALERT_POSTURES as [AlertPosture, ...AlertPosture[]]),
  }),
]);

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(request, previewSchema);
  if (!parsed.success) {
    return errorResponse(parsed.status, parsed.error);
  }

  const data = parsed.data;
  if (data.action === "set_posture") {
    return NextResponse.json(
      buildPosturePreview({ organizationId: data.organizationId, posture: data.posture })
    );
  }

  const db = await getDb();
  const gs = await gameStateCollection<{
    _id: string;
    currentTurn?: number;
    currentYear?: number;
    preset?: string;
    coldWarEndedTurn?: number | null;
  }>(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1, currentYear: 1, preset: 1, coldWarEndedTurn: 1 } }
  );
  const currentTurn = gs?.currentTurn ?? 0;
  const currentYear = gs?.currentYear ?? 2027;
  const preset = gs?.preset ?? null;

  const pairEmbargoes = await tradeEmbargoesCollection<TradeEmbargo>(db)
    .find(
      {
        $or: [
          { sourceCountry: data.actorCountryId, targetCountry: data.targetCountryId },
          { sourceCountry: data.targetCountryId, targetCountry: data.actorCountryId },
        ],
      },
      { projection: { sourceCountry: 1, targetCountry: 1, commodity: 1, mode: 1, expiresTurn: 1 } }
    )
    .toArray();

  if (data.action === "impose_embargo") {
    return NextResponse.json(
      buildEmbargoPreview({
        actorCountryId: data.actorCountryId,
        targetCountryId: data.targetCountryId,
        commodity: data.commodity,
        currentTurn,
        currentYear,
        preset,
        pairEmbargoes,
      })
    );
  }

  const [postures, access, blocRoll, liveConflict] = await Promise.all([
    (await getOrganizationPosturesCollection(db))
      .find({ posture: { $in: committingPostures() } })
      .toArray(),
    getAllCountryAccess(db),
    loadMilitaryBlocRollForPreset(db, preset ?? DEFAULT_SEED_PRESET),
    conflictsCollection<Pick<ConflictDoc, "_id" | "sideA" | "sideB" | "status">>(db).findOne(
      {
        status: { $ne: "resolved" },
        $or: [
          { "sideA.countries": data.actorCountryId, "sideB.countries": data.targetCountryId },
          { "sideA.countries": data.targetCountryId, "sideB.countries": data.actorCountryId },
        ],
      },
      { projection: { _id: 1 } }
    ),
  ]);

  const postureByOrg = new Map(postures.map((r) => [r.organizationId, r.posture]));
  const chartered = Object.values(INTERNATIONAL_ORGANIZATIONS)
    .filter((def) => def.standingMutualDefence)
    .map((def) => def.id as string);
  const candidateIds = [...new Set<string>([...chartered, ...postureByOrg.keys()])];

  const pactsBase: Array<Omit<DefencePact, "memberJoinedTurn">> = [];
  const coldWarEnded = gs?.coldWarEndedTurn != null;
  for (const orgId of candidateIds) {
    const def = INTERNATIONAL_ORGANIZATIONS[orgId as keyof typeof INTERNATIONAL_ORGANIZATIONS];
    if (!def) continue;
    const category = resolveOrgCategory({
      organizationId: orgId,
      category: def.category,
      preset: preset ?? undefined,
      coldWarEnded,
    });
    const basis = mutualDefenceBasis({
      category,
      posture: postureByOrg.get(orgId),
      standingMutualDefence: def.standingMutualDefence,
    });
    if (basis) pactsBase.push({ organizationId: orgId, organizationName: def.name, basis });
  }

  const memberships =
    pactsBase.length > 0
      ? await organizationMembershipsCollection(db)
          .find(
            { organizationId: { $in: pactsBase.map((p) => p.organizationId) } },
            { projection: { organizationId: 1, countryId: 1, joinedTurn: 1 } }
          )
          .toArray()
      : [];

  const pacts: DefencePact[] = pactsBase.map((p) => ({
    ...p,
    memberJoinedTurn: new Map(
      memberships
        .filter((m) => m.organizationId === p.organizationId)
        .map((m) => [m.countryId as string, m.joinedTurn ?? 0])
    ),
  }));

  const enabled = new Set<string>(
    Object.entries(access)
      .filter(([, row]) => row.enabledForPlayers === true)
      .map(([id]) => id)
  );

  return NextResponse.json(
    buildWarDeclarationPreview({
      actorCountryId: data.actorCountryId,
      targetCountryId: data.targetCountryId,
      defenceContext: { pacts, blocs: blocRoll.blocs, enabled },
      currentTurn,
      currentYear,
      preset,
      pairEmbargoes,
      hasActiveWarBetweenPair: liveConflict != null,
    })
  );
}
