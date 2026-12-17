/**
 * Direct CEO compliance actions for a standing Competition Act / merger-review
 * `pendingDivestiture` order (Suggestion S#494):
 *  - `list_for_sale`: list whole sites in the ordered country/sector
 *    for sale at 85% book value.
 *  - `abandon`: abandon whole sites until the group's share drops
 *    strictly below the ordered threshold, clearing the order immediately.
 *  - `spin_off_local_gov`: spin off whole sites into a standalone local
 *    corporation in the ordered country with a 20% local government stake and
 *    independent NPP management, removing them from the parent's control group
 *    and clearing the order immediately.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { ObjectId } from "mongodb";
import { z } from "zod";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CorporateSector } from "@/lib/db/types";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import {
  CEO_INITIAL_SHARES,
  DEFAULT_SHARE_PRICE,
  type OperatingSectorType,
} from "@/lib/constants/corporations";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { controlGroups, type ControlRow } from "@/lib/mechanicalLaws/enforcementRules";
import { ensurePrimaryNationalCorporation } from "@/lib/nationalization/nationalCorporation";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { getGameState } from "@/lib/gameState";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { getEraFounderShares } from "@/lib/constants/sectorSeedEra";
import { autoGrantedNodeIds } from "@/lib/techTree/rules/selectors";
import { STARTING_YEAR } from "@/lib/constants/turnTime";
import { resolveGameYear } from "@/lib/era/era";
import {
  generateTickerSymbol,
  insertCorporationWithTickerRetry,
} from "@/lib/corporations/tickerSymbol";
import { openCeoTenure } from "@/lib/corporations/ceoHistory";
import { randomBrandColor } from "@/lib/corporations/brandColor";
import { boardSeatCount, initialBoardSeats } from "@/lib/corporations/board/rules";
import { getDefaultLegalStructureId } from "@/lib/corporations/legalStructure";
import { pickOrCreateNppCeoForNewCorp } from "@/lib/corporations/subsidiaries/nppCeoSelection";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

export const ANTITRUST_SPINOFF_LOCAL_GOV_STAKE_PCT = 20;

export const antitrustComplySchema = z.object({
  mode: z.enum(["list_for_sale", "abandon", "spin_off_local_gov"]),
});

export type AntitrustComplyMode = z.infer<typeof antitrustComplySchema>["mode"];

export type AntitrustComplyResult =
  | {
      ok: true;
      mode: AntitrustComplyMode;
      affectedCount: number;
      cleared: boolean;
      spunOffCorporationId?: string;
      spunOffCorporationName?: string;
    }
  | { ok: false; status: 400 | 403 | 409; error: string };

export interface ExcessSectorRow {
  id: string;
  revenue: number;
  bookValueAnchor: number;
}

/**
 * Select contributing sites, smallest first, until the group's projected share
 * falls strictly below the threshold or there are no eligible sites left.
 *
 * When `destroysSupply` is true (`abandon`), removed revenue leaves BOTH the
 * numerator and the industry denominator; when false (`list_for_sale` /
 * `spin_off_local_gov`), plants remain in the market under a new owner so the
 * industry denominator stays unchanged.
 */
export function selectExcessSectorsForOrder(input: {
  corpSectors: readonly ExcessSectorRow[];
  groupRevenue: number;
  industryTotalRevenue: number;
  thresholdPercent: number;
  destroysSupply: boolean;
}): { selected: ExcessSectorRow[]; meetsThresholdAfter: boolean } {
  const { groupRevenue, industryTotalRevenue, thresholdPercent, destroysSupply } = input;
  if (!(industryTotalRevenue > 0) || !(groupRevenue > 0)) {
    return { selected: [], meetsThresholdAfter: true };
  }
  const threshold = Math.max(0, Math.min(100, thresholdPercent)) / 100;
  if (groupRevenue / industryTotalRevenue < threshold) {
    return { selected: [], meetsThresholdAfter: true };
  }

  // Sort smallest-first so core flagship sites are preserved where possible.
  const sorted = input.corpSectors
    .filter((site) => site.revenue > 0)
    .sort((a, b) => a.revenue - b.revenue || (a.id < b.id ? -1 : 1));
  const selected: ExcessSectorRow[] = [];
  let removed = 0;

  for (const row of sorted) {
    selected.push(row);
    removed += row.revenue;
    const remGroup = Math.max(0, groupRevenue - removed);
    const remTotal = destroysSupply
      ? Math.max(0, industryTotalRevenue - removed)
      : industryTotalRevenue;
    if (remGroup === 0 || (remTotal > 0 && remGroup / remTotal < threshold)) {
      return { selected, meetsThresholdAfter: true };
    }
  }

  const finalGroup = Math.max(0, groupRevenue - removed);
  const finalTotal = destroysSupply
    ? Math.max(0, industryTotalRevenue - removed)
    : industryTotalRevenue;
  return {
    selected,
    meetsThresholdAfter:
      finalGroup === 0 || (finalTotal > 0 && finalGroup / finalTotal < threshold),
  };
}

function sectorRevenueOf(s: Pick<CorporateSector, "revenue" | "realizedRevenue">): number {
  const r =
    typeof s.realizedRevenue === "number" && s.realizedRevenue > 0 ? s.realizedRevenue : s.revenue;
  return typeof r === "number" && Number.isFinite(r) && r > 0 ? r : 0;
}

export async function complyWithAntitrustOrder(
  db: Db,
  corporation: Corporation,
  callerUserId: ObjectId,
  callerCharacterId: string | null | undefined,
  mode: AntitrustComplyMode,
  turn: number,
  now: Date
): Promise<AntitrustComplyResult> {
  if (
    !isCeoActor(corporation, {
      userId: callerUserId.toString(),
      activeCharacterId: callerCharacterId,
    })
  ) {
    return {
      ok: false,
      status: 403,
      error: "Only the corporation's CEO can respond to antitrust orders.",
    };
  }

  const order = corporation.pendingDivestiture;
  if (!order) {
    return {
      ok: false,
      status: 400,
      error: "There is no active antitrust divestiture order on this corporation.",
    };
  }

  const [allCorps, marketSectors] = await Promise.all([
    corporationsCollection(db)
      .find({}, { projection: { _id: 1, countryId: 1, shareholders: 1, totalShares: 1 } })
      .toArray(),
    corporateSectorsCollection(db)
      .find(
        {
          countryId: order.countryId as CountryId,
          sectorType: order.sectorType,
          mothballed: { $ne: true },
        },
        {
          projection: {
            _id: 1,
            corporationId: 1,
            stateId: 1,
            revenue: 1,
            realizedRevenue: 1,
            capacityBookAnchor: 1,
            capitalStock: 1,
          },
        }
      )
      .toArray(),
  ]);

  const rows: ControlRow[] = allCorps.map((c) => {
    const total = c.totalShares ?? 0;
    let parentId: string | undefined;
    if (total > 0 && Array.isArray(c.shareholders)) {
      for (const sh of c.shareholders) {
        if (sh.corporationId && sh.shares / total > 0.5) {
          parentId = sh.corporationId.toString();
          break;
        }
      }
    }
    return { id: c._id.toString(), countryId: c.countryId, ...(parentId ? { parentId } : {}) };
  });
  const { rootByCorpId } = controlGroups(rows);
  const myRootId = rootByCorpId.get(corporation._id.toString()) ?? corporation._id.toString();

  let industryTotalRevenue = 0;
  let groupRevenue = 0;
  const ownSectors: Array<ExcessSectorRow & { oid: ObjectId; stateId: string }> = [];

  for (const s of marketSectors) {
    const rev = sectorRevenueOf(s);
    industryTotalRevenue += rev;
    const ownerId = s.corporationId.toString();
    const ownerRoot = rootByCorpId.get(ownerId) ?? ownerId;
    if (ownerRoot === myRootId) {
      groupRevenue += rev;
    }
    if (ownerId === corporation._id.toString()) {
      const book =
        typeof s.capacityBookAnchor === "number" && s.capacityBookAnchor > 0
          ? s.capacityBookAnchor
          : Math.max(1000, rev * 10);
      ownSectors.push({
        id: s._id.toString(),
        oid: s._id,
        stateId: s.stateId,
        revenue: rev,
        bookValueAnchor: book,
      });
    }
  }

  const { selected, meetsThresholdAfter } = selectExcessSectorsForOrder({
    corpSectors: ownSectors,
    groupRevenue,
    industryTotalRevenue,
    thresholdPercent: order.thresholdPercent,
    destroysSupply: mode === "abandon",
  });

  if (selected.length === 0) {
    if (!meetsThresholdAfter) {
      return {
        ok: false,
        status: 409,
        error:
          "The group is still over the limit, but none of this company's directly owned sites would reduce its share. The order remains in effect.",
      };
    }
    await corporationsCollection(db).updateOne(
      { _id: corporation._id },
      { $unset: { pendingDivestiture: "" } }
    );
    return { ok: true, mode, affectedCount: 0, cleared: true };
  }

  const selectedIds = selected.map((s) => new ObjectId(s.id));

  if (mode === "list_for_sale") {
    const byId = new Map(selected.map((s) => [s.id, s]));
    const ops: AnyBulkWriteOperation<CorporateSector>[] = selectedIds.map((oid) => {
      const row = byId.get(oid.toString())!;
      const priceAnchor = Math.max(1, Math.round(row.bookValueAnchor * 0.85));
      return {
        updateOne: {
          filter: { _id: oid, corporationId: corporation._id },
          update: {
            $set: {
              forSale: {
                priceAnchor,
                npvAnchor: Math.round(row.bookValueAnchor),
                listedTurn: turn,
                listedAt: now,
              },
              updatedAt: now,
            },
          },
        },
      };
    });
    await corporateSectorsCollection(db).bulkWrite(ops);
    return { ok: true, mode, affectedCount: selected.length, cleared: false };
  }

  if (mode === "abandon") {
    await corporateSectorsCollection(db).deleteMany({
      _id: { $in: selectedIds },
      corporationId: corporation._id,
    });
    if (meetsThresholdAfter) {
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $unset: { pendingDivestiture: "" } }
      );
    }
    return {
      ok: true,
      mode,
      affectedCount: selected.length,
      cleared: meetsThresholdAfter,
    };
  }

  // mode === "spin_off_local_gov": create a standalone independent local corporation
  // in order.countryId with a 20% local government stake and 80% public float.
  const hostCountry = order.countryId as CountryId;
  const hostCurrency = (COUNTRY_CURRENCY_MAP[hostCountry] ?? "USD") as CurrencyCode;
  const gameState = await getGameState(db);
  const preset = await getGameStatePresetOrDefault(db);
  const year = resolveGameYear(gameState ?? {}) ?? STARTING_YEAR;
  const totalShares = getEraFounderShares(CEO_INITIAL_SHARES, preset);
  const govShares = Math.round(totalShares * (ANTITRUST_SPINOFF_LOCAL_GOV_STAKE_PCT / 100));
  const publicFloat = totalShares - govShares;
  const governmentHolder = await ensurePrimaryNationalCorporation(db, hostCountry);

  const sectorLabel = order.sectorType.split("_").join(" ");
  const spunOffName = `${corporation.name} ${hostCountry} ${sectorLabel}`.slice(0, 60);
  const hqState =
    ownSectors.find((s) => s.id === selected[0]?.id)?.stateId ?? corporation.headquartersState;
  const nppCeoId = await pickOrCreateNppCeoForNewCorp(
    db,
    hostCountry,
    hqState,
    undefined,
    order.sectorType as OperatingSectorType
  );
  const sequentialId = await getNextSequentialId(db, "corporation");
  const seatCount = boardSeatCount(totalShares);
  const ticker = await generateTickerSymbol(db, spunOffName);
  const newCorpId = new ObjectId();
  const baselineTechNodeIds = autoGrantedNodeIds(order.sectorType as OperatingSectorType, year);

  const newCorpDoc: Corporation = {
    _id: newCorpId,
    sequentialId,
    name: spunOffName,
    tickerSymbol: ticker,
    type: order.sectorType as OperatingSectorType,
    countryId: hostCountry,
    headquartersState: hqState,
    liquidCurrencyCode: hostCurrency,
    liquidCapital: 0,
    totalShares,
    publicFloat,
    sharePrice: DEFAULT_SHARE_PRICE,
    dividendRate: 0,
    marketingBudget: 0,
    marketingStrength: 0,
    logisticsBudget: 0,
    logisticsStrength: 0,
    rdBudget: 0,
    rdScore: 0,
    ceoSalary: 0,
    brandColor: randomBrandColor(),
    suspended: false,
    hiddenFromExchange: false,
    isPrivate: false,
    legalStructure: getDefaultLegalStructureId(hostCountry, { isPrivate: false }),
    ceoType: "npp",
    ceoId: nppCeoId,
    ceoVacant: false,
    userId: new ObjectId("000000000000000000000000"),
    shareholders: [{ corporationId: governmentHolder._id, shares: govShares }],
    boardSeatCount: seatCount,
    boardOfDirectors: initialBoardSeats(seatCount, turn),
    isSpinOff: true,
    spunOffFromCorpId: corporation._id,
    spunOffAtTurn: turn,
    foundedAtTurn: turn,
    ...(baselineTechNodeIds.length > 0 ? { unlockedTechNodeIds: baselineTechNodeIds } : {}),
    createdAt: now,
    updatedAt: now,
  };

  await insertCorporationWithTickerRetry(db, newCorpDoc);
  await openCeoTenure(db, newCorpId, { holderId: nppCeoId, ceoType: "npp", turn });

  await corporateSectorsCollection(db).updateMany(
    { _id: { $in: selectedIds }, corporationId: corporation._id },
    {
      $set: { corporationId: newCorpId, updatedAt: now },
      $unset: { forSale: "" },
    }
  );

  if (meetsThresholdAfter) {
    await corporationsCollection(db).updateOne(
      { _id: corporation._id },
      { $unset: { pendingDivestiture: "" } }
    );
  }

  return {
    ok: true,
    mode,
    affectedCount: selected.length,
    cleared: meetsThresholdAfter,
    spunOffCorporationId: newCorpId.toString(),
    spunOffCorporationName: spunOffName,
  };
}
