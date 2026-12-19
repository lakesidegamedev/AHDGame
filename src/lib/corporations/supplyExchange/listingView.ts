import type { Db, Document, Filter, ObjectId } from "mongodb";
import type { CommodityType } from "@/lib/constants/commodities";
import { COMMODITY_TYPES } from "@/lib/constants/commodities";
import type { Corporation } from "@/lib/db/types/corporation";
import type { SupplyListing, SupplyListingView } from "@/lib/db/types/supplyListing";
import {
  COMMODITIES_BY_NAME,
  COMMODITY_NAME_RANK_FIELD,
  offerSortSpec,
  type OfferKind,
  type OfferSort,
  type OfferSortDir,
} from "./offerOrdering";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { supplyListingsCollection } from "@/lib/db/repositories/supplyListings";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";

export type PublisherFields = Pick<
  Corporation,
  "_id" | "name" | "userId" | "ceoVacant" | "countryId" | "creditRatingSnapshot" | "logoUrl"
> &
  Partial<Pick<Corporation, "ceoId" | "ceoType">>;

export interface CeoDisplay {
  name: string;
  avatarUrl?: string;
  borderKey?: string | null;
  tintColor?: string | null;
}

export const PUBLISHER_PROJECTION = {
  _id: 1,
  name: 1,
  userId: 1,
  ceoVacant: 1,
  countryId: 1,
  creditRatingSnapshot: 1,
  logoUrl: 1,
  ceoId: 1,
  ceoType: 1,
} as const;

/**
 * Public shape of a listing, or null when the offer is stale: its publisher is
 * gone, has no CEO, or the CEO who posted it no longer runs the corporation.
 * A viewer's own listing is always shown so they can withdraw it.
 */
export function toListingView(
  row: SupplyListing,
  publisher: PublisherFields | undefined,
  viewerCorpIds: ReadonlySet<string>,
  ceo?: CeoDisplay
): SupplyListingView | null {
  const own = viewerCorpIds.has(row.corporationId.toString());
  if (!publisher) return null;
  const ai = row.aiListed === true;
  if (
    !own &&
    !ai &&
    (publisher.ceoVacant || publisher.userId?.toString() !== row.publishedByUserId)
  ) {
    return null;
  }
  return {
    id: row._id,
    corporationId: row.corporationId.toString(),
    corporationName: publisher.name,
    ...(publisher.countryId ? { corporationCountryId: publisher.countryId } : {}),
    ...(publisher.creditRatingSnapshot ? { creditRating: publisher.creditRatingSnapshot } : {}),
    slot: row.slot,
    own,
    ...(ai ? { ai: true } : {}),
    ...(publisher.logoUrl ? { corporationLogoUrl: publisher.logoUrl } : {}),
    ...(!ai && ceo ? { ceoName: ceo.name } : {}),
    ...(!ai && ceo?.avatarUrl ? { ceoAvatarUrl: ceo.avatarUrl } : {}),
    ...(!ai && ceo
      ? { ceoBorderKey: ceo.borderKey ?? null, ceoTintColor: ceo.tintColor ?? null }
      : {}),
    side: row.side,
    commodity: row.commodity,
    ...(row.stateId ? { stateId: row.stateId } : {}),
    volumeCap: row.volumeCap,
    pricePremium: row.pricePremium,
    ...(ai
      ? { sizingBasis: row.sizingBasis ?? (row.side === "sell" ? "spareCapacity" : "unmetOutput") }
      : {}),
    ...(row.durationTurns != null ? { durationTurns: row.durationTurns } : {}),
    expiresAtTurn: row.expiresAtTurn,
  };
}

/** Players first when both kinds are listed (an absent `aiListed` sorts before `true`). */
export function offerSort(
  sort: OfferSort,
  kind: OfferKind,
  dir?: OfferSortDir
): Record<string, 1 | -1> {
  return offerSortSpec(sort, kind, dir);
}

/** Mongo filter for open offers, shared by the page read and the count. */
export function openOffersFilter(args: {
  commodity?: CommodityType;
  commodities?: CommodityType[];
  kind?: OfferKind;
  side?: "buy" | "sell";
  turn: number;
}): Filter<SupplyListing> {
  const commodities = args.commodity ? [args.commodity] : (args.commodities ?? []);
  return {
    ...(commodities.length === 1
      ? { commodity: commodities[0] }
      : commodities.length > 1
        ? { commodity: { $in: commodities } }
        : // Only live commodities: a listing for a retired one must not surface.
          { commodity: { $in: [...COMMODITY_TYPES] } }),
    ...(args.side ? { side: args.side } : {}),
    ...(args.kind === "player"
      ? { aiListed: { $ne: true } }
      : args.kind === "npp"
        ? { aiListed: true }
        : {}),
    expiresAtTurn: { $gt: args.turn },
  };
}

/**
 * The whole filter-and-order read as one aggregation: match the open offers,
 * rank commodities by display name when sorting by name, order, then page.
 * Ordering on the server keeps every page of a long list in one sequence.
 */
export function openOffersPipeline(args: {
  commodity?: CommodityType;
  commodities?: CommodityType[];
  kind?: OfferKind;
  side?: "buy" | "sell";
  sort?: OfferSort;
  dir?: OfferSortDir;
  turn: number;
  skip: number;
  limit: number;
}): Document[] {
  const sort = args.sort ?? "newest";
  return [
    { $match: openOffersFilter(args) },
    ...(sort === "commodity"
      ? [
          {
            $addFields: {
              [COMMODITY_NAME_RANK_FIELD]: { $indexOfArray: [COMMODITIES_BY_NAME, "$commodity"] },
            },
          },
        ]
      : []),
    { $sort: offerSort(sort, args.kind ?? "all", args.dir) },
    ...(args.skip > 0 ? [{ $skip: args.skip }] : []),
    { $limit: args.limit },
  ];
}

export interface OpenOffersPage {
  offers: SupplyListingView[];
  /** More rows exist past this page (before stale offers are dropped). */
  hasMore: boolean;
}

/**
 * Open, non-stale offers with publishers resolved in one batch read. Without a
 * commodity it spans every commodity. `page` is 1-based; stale offers are
 * dropped after the page is read, so a page can come back a little short.
 */
export async function loadOpenOffers(
  db: Db,
  args: {
    commodity?: CommodityType;
    commodities?: CommodityType[];
    kind?: OfferKind;
    side?: "buy" | "sell";
    sort?: OfferSort;
    dir?: OfferSortDir;
    turn: number;
    viewerCorpIds: ReadonlySet<string>;
    limit: number;
    page?: number;
  }
): Promise<OpenOffersPage> {
  const page = Math.max(1, args.page ?? 1);
  const found = await supplyListingsCollection(db)
    .aggregate<SupplyListing>(
      openOffersPipeline({ ...args, skip: (page - 1) * args.limit, limit: args.limit + 1 })
    )
    .toArray();
  const hasMore = found.length > args.limit;
  const rows = hasMore ? found.slice(0, args.limit) : found;
  if (rows.length === 0) return { offers: [], hasMore: false };
  const publishers = await corporationsCollection(db)
    .find({ _id: { $in: rows.map((r) => r.corporationId) } })
    .project<PublisherFields>(PUBLISHER_PROJECTION)
    .toArray();
  const byId = new Map(publishers.map((c) => [c._id.toString(), c]));
  const ceoIds = publishers
    .filter((c) => c.ceoId && (c.ceoType ?? "character") === "character")
    .map((c) => c.ceoId!);
  const characters =
    ceoIds.length === 0
      ? []
      : await charactersCollection(db)
          .find({ _id: { $in: ceoIds } })
          .project<{ _id: ObjectId; name: string; avatarUrl?: string; userId?: ObjectId }>({
            name: 1,
            avatarUrl: 1,
            userId: 1,
          })
          .toArray();
  const borderMap = await fetchBordersByUserIds(
    db,
    characters.map((c) => c.userId).filter((id): id is NonNullable<typeof id> => Boolean(id))
  );
  const ceoById = new Map<string, CeoDisplay>(
    characters.map((c) => {
      const border = c.userId ? borderMap.get(c.userId.toString()) : undefined;
      return [
        c._id.toString(),
        {
          name: c.name,
          avatarUrl: c.avatarUrl,
          borderKey: border?.borderKey ?? null,
          tintColor: border?.tintColor ?? null,
        },
      ];
    })
  );
  const offers = rows
    .map((row) => {
      const publisher = byId.get(row.corporationId.toString());
      const ceo = publisher?.ceoId ? ceoById.get(publisher.ceoId.toString()) : undefined;
      return toListingView(row, publisher, args.viewerCorpIds, ceo);
    })
    .filter((view): view is SupplyListingView => view !== null);
  return { offers, hasMore };
}
