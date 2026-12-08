import { withAdminRoute } from "@/lib/api/withAdminAuth";
/**
 * GET    /api/admin/tariffs?countryId=US — List all tariffs for a country.
 * POST   /api/admin/tariffs — Force-set a tariff (bypass legislation).
 * DELETE /api/admin/tariffs?id=<tariffId> — Remove a tariff document.
 * Auth: requireAdmin
 * Errors: 400, 403
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { badRequest, notFound, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { z } from "zod";
import type { Tariff } from "@/lib/db/types/tariff";
import { ZOD_COUNTRY_ENUM, type CountryId } from "@/lib/constants/countries";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";

const upsertSchema = z.object({
  countryId: z.enum(ZOD_COUNTRY_ENUM),
  scopeType: z.enum(["economy_wide", "sector", "origin_country", "corporation"]),
  targetSectorType: z.string().optional(),
  targetOriginCountryId: z.enum(ZOD_COUNTRY_ENUM).optional(),
  targetCorporationId: z.string().optional(),
  rate: z.number().min(0).max(100),
});

export const GET = withAdminRoute(async (_auth, request: Request) => {
  const { searchParams } = new URL(request.url);
  const countryId = searchParams.get("countryId") as CountryId | null;
  if (!countryId) throw badRequest("countryId required");

  const db = await getDb();
  const tariffs = await tariffsCollection(db).find({ countryId }).toArray();
  return NextResponse.json({ tariffs });
});

export const POST = withAdminRoute(async (_auth, request: Request) => {
  const parsed = await parseJsonBody(request, upsertSchema);
  if (!parsed.success) return errorResponse(parsed.status, parsed.error);

  const {
    countryId,
    scopeType,
    targetSectorType,
    targetOriginCountryId,
    targetCorporationId,
    rate,
  } = parsed.data;
  const db = await getDb();
  const now = new Date();

  const adminBillId = new ObjectId(); // sentinel for admin-set tariffs
  const filter: Record<string, unknown> = {
    countryId,
    scopeType,
    targetSectorType: targetSectorType ?? null,
    targetOriginCountryId: targetOriginCountryId ?? null,
    targetCorporationId: targetCorporationId ? new ObjectId(targetCorporationId) : null,
  };

  await tariffsCollection(db).updateOne(
    filter,
    {
      $set: { rate, sourceBillId: adminBillId, updatedAt: now },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true }
  );

  return NextResponse.json({ success: true });
});

export const DELETE = withAdminRoute(async (_auth, request: Request) => {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!id || id.length !== 24) throw badRequest("Valid tariff id required");

  const db = await getDb();
  const result = await tariffsCollection(db).deleteOne({ _id: new ObjectId(id) });
  if (result.deletedCount === 0) throw notFound("Tariff not found");

  return NextResponse.json({ success: true });
});
