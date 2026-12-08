// GET /api/country/[code]/national-corporations
// Roster of a country's National Corporations (primary + split-offs) for the
// State Enterprises panel on the finance-minister office page. Spec §24.
// Auth: public read (mutating reorg/CEO routes enforce authority)
// Errors: 400
import { NextResponse } from "next/server";
import { sectorEconomicRevenue } from "@/lib/corporations/sectorRevenueBasis";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporations";
import type { Character } from "@/lib/db/types/character";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

interface RouteParams {
  params: Promise<{ code: string }>;
}

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const db = await getDb();
    const corps = await corporationsCollection(db)
      .find({ countryOwnerId: countryId })
      .project<
        Pick<
          Corporation,
          | "_id"
          | "name"
          | "isPrimaryNationalCorporation"
          | "assignedSectorTypes"
          | "liquidCapital"
          | "liquidCurrencyCode"
          | "ceoVacant"
          | "ceoId"
        >
      >({
        _id: 1,
        name: 1,
        isPrimaryNationalCorporation: 1,
        assignedSectorTypes: 1,
        liquidCapital: 1,
        liquidCurrencyCode: 1,
        ceoVacant: 1,
        ceoId: 1,
      })
      .toArray();

    const corpIds = corps.map((c) => c._id);
    const sectors =
      corpIds.length > 0
        ? await corporateSectorsCollection(db)
            .find({ corporationId: { $in: corpIds } })
            .project<{
              corporationId: CorporateSector["corporationId"];
              sectorType: CorporateSector["sectorType"];
              revenue: CorporateSector["revenue"];
              realizedRevenue: CorporateSector["realizedRevenue"];
              workers: CorporateSector["workers"];
            }>({
              corporationId: 1,
              sectorType: 1,
              revenue: 1,
              realizedRevenue: 1,
              workers: 1,
            })
            .toArray()
        : [];
    // Per-corp performance roll-up (cheap — from the sectors already loaded).
    const sectorCount = new Map<string, number>();
    const revenuePerTurn = new Map<string, number>();
    const workers = new Map<string, number>();
    for (const s of sectors) {
      const key = String(s.corporationId);
      sectorCount.set(key, (sectorCount.get(key) ?? 0) + 1);
      revenuePerTurn.set(
        key,
        (revenuePerTurn.get(key) ?? 0) + Math.round(sectorEconomicRevenue(s))
      );
      workers.set(key, (workers.get(key) ?? 0) + Math.round(s.workers ?? 0));
    }

    const ceoIds = corps.filter((c) => !c.ceoVacant && c.ceoId).map((c) => c.ceoId);
    const ceos =
      ceoIds.length > 0
        ? await charactersCollection(db)
            .find({ _id: { $in: ceoIds } })
            .project<{ _id: Character["_id"]; name: string }>({ _id: 1, name: 1 })
            .toArray()
        : [];
    const ceoNameById = new Map(ceos.map((c) => [String(c._id), c.name]));

    // Sector types the minister can split off = those the PRIMARY National
    // Corporation actually holds (fully or partially nationalized). A split moves
    // the primary's sectors of that type into a new corp, so types already split
    // off or never nationalized are excluded (the primary holds none).
    // Ordering by OPERATING_SECTOR_TYPES gives a stable dropdown. Sorted on _id
    // so a data bug carrying two flagged primaries still yields one
    // deterministic answer; `mergeNationalCorporations` is the real collapse.
    const primaryId = corps
      .filter((c) => c.isPrimaryNationalCorporation)
      .sort((a, b) => a._id.toString().localeCompare(b._id.toString()))[0]?._id;
    const primaryHeldTypes = new Set<string>();
    if (primaryId) {
      for (const s of sectors) {
        if (String(s.corporationId) === String(primaryId)) {
          primaryHeldTypes.add(s.sectorType);
        }
      }
    }
    const splittableSectorTypes = OPERATING_SECTOR_TYPES.filter((t) => primaryHeldTypes.has(t));

    const corporations = corps
      .map((c) => ({
        id: String(c._id),
        name: c.name,
        isPrimary: !!c.isPrimaryNationalCorporation,
        assignedSectorTypes: c.assignedSectorTypes ?? [],
        sectorCount: sectorCount.get(String(c._id)) ?? 0,
        revenuePerTurn: revenuePerTurn.get(String(c._id)) ?? 0,
        workers: workers.get(String(c._id)) ?? 0,
        liquidCapital: Math.round(c.liquidCapital ?? 0),
        currency: c.liquidCurrencyCode ?? "USD",
        ceoVacant: !!c.ceoVacant,
        ceoName: c.ceoVacant ? null : (ceoNameById.get(String(c.ceoId)) ?? null),
      }))
      .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.name.localeCompare(b.name));

    return NextResponse.json({ corporations, splittableSectorTypes });
  } catch (error) {
    return handleRouteError(error);
  }
}
