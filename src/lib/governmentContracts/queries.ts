/** Country contract boards paginate ten public tenders; sealed bid values are projected out until closing. */
import { ObjectId, type Db, type Filter } from "mongodb";
import type { AuthUserWithCharacter } from "@/lib/auth";
import { managementAuthority } from "./authority";
import { ensureFederalBudget } from "@/lib/turn/ensureFederalBudget";
import { getGameState } from "@/lib/gameState";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { resolveDefenseLineFrom } from "@/lib/turn/defenseEnvelope";
import { defenceContractLotCaps } from "@/lib/military/defenceContractLimits";
import { tenderAwardInterest } from "./selfDealing";
import {
  CONTRACTS_PAGE_SIZE,
  tenderTab,
  visibleBids,
  visibleBidHistory,
  compareBids,
} from "./rules";
import { tenders } from "./persistence";
import { contractCurrencyQuotes, contractCapacityQuotes } from "./presentation";
import { viewerTenderIds } from "./viewerOpportunities";
import type { GovernmentTender, TenderTab, ContractType, TenderView } from "./types";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { defenceContractsCollection } from "@/lib/db/repositories/defenceContracts";
import { extractionContractsCollection } from "@/lib/db/repositories/extractionContracts";
import { contractLocalAmount } from "./rules/presentation";
import type { AwardedBoardSummary, ContractorStanding, MinisterAwardView } from "./types";

export function boardFilter(
  countryId: string,
  tab: TenderTab,
  turn: number,
  type?: ContractType
): Filter<GovernmentTender> {
  const common = { countryId, ...(type ? { "terms.type": type } : {}) };
  if (tab === "awarded") return { ...common, status: "awarded" } as Filter<GovernmentTender>;
  if (tab === "contractors")
    return { ...common, _id: { $exists: false } } as Filter<GovernmentTender>;
  if (tab === "canceled")
    return {
      ...common,
      $or: [{ status: "canceled" }, { status: "open", awardDeadlineTurn: { $lte: turn } }],
    } as Filter<GovernmentTender>;
  if (tab === "active")
    return {
      ...common,
      status: "open",
      closesTurn: { $gt: turn },
      awardDeadlineTurn: { $gt: turn },
    } as Filter<GovernmentTender>;
  return {
    ...common,
    $or: [
      { status: "awarding" },
      { status: "open", closesTurn: { $lte: turn }, awardDeadlineTurn: { $gt: turn } },
    ],
  } as Filter<GovernmentTender>;
}
export async function tenderView(
  db: Db,
  t: GovernmentTender,
  turn: number,
  user?: AuthUserWithCharacter | null
): Promise<TenderView> {
  const presentation =
    t.terms.type === "extraction"
      ? {
          currencyQuote: (
            await contractCurrencyQuotes(
              db,
              t.countryId,
              (await getGameState(db))?.preset ?? DEFAULT_SEED_PRESET
            )
          ).government,
          capacityQuote: (await contractCapacityQuotes(db, t.countryId, [t])).get(t._id) ?? null,
        }
      : {};
  const ownedCorporationIds = new Set<string>();
  if (user && ObjectId.isValid(user.userId)) {
    const owned = await corporationsCollection(db)
      .find(
        { userId: new ObjectId(user.userId), ceoVacant: { $ne: true } },
        { projection: { _id: 1 } }
      )
      .toArray();
    for (const corporation of owned) ownedCorporationIds.add(corporation._id.toHexString());
  }
  const canManage =
    !!user && !!(await managementAuthority(db, t.countryId, t.terms, user, t.issuerLevel));
  const awardWarnings: NonNullable<TenderView["awardWarnings"]> = {};
  if (canManage && user && t.status === "open" && tenderTab(t, turn) === "closed") {
    const ids = Object.values(t.bids ?? {})
      .filter((b) => !b.withdrawn)
      .map((b) => new ObjectId(b.corporationId));
    const corporations = ids.length
      ? await corporationsCollection(db)
          .find(
            { _id: { $in: ids } },
            { projection: { userId: 1, shareholders: 1, totalShares: 1 } }
          )
          .toArray()
      : [];
    let tranche = 0;
    if (t.terms.type === "defence" && corporations.length) {
      const game = await getGameState(db);
      const budget = await ensureFederalBudget(
        db,
        t.countryId,
        game?.preset ?? DEFAULT_SEED_PRESET
      );
      tranche = defenceContractLotCaps(resolveDefenseLineFrom(budget), 1).procurementNotional;
    }
    for (const corp of corporations) {
      const id = corp._id.toHexString();
      const interest = tenderAwardInterest(t, corp, user, t.bids[id].amount, tranche);
      if (interest)
        awardWarnings[id] = {
          basis: interest.basis,
          stakeShare: interest.stakeShare,
          favorabilityPenalty: interest.favorabilityPenalty,
        };
    }
  }
  const publicInterest = t.preparedDefence?.selfDealing ?? t.awardSelfDealing;
  const {
    bids,
    bidHistory,
    awardSelfDealing: _awardInterest,
    preparedDefence: _prepared,
    preparedDefenseLine: _defenseLine,
    preparedStateOwned: _stateOwned,
    updatedAt: _updated,
    publishedBy: _publisher,
    awardAttemptId: _attempt,
    awardLeaseKey: _lease,
    awardLeaseRevision: _leaseRevision,
    awardLeaseUntil: _leaseUntil,
    ...rest
  } = t;
  return {
    ...rest,
    ...presentation,
    tab: tenderTab(t, turn),
    bidCount: Object.values(bids ?? {}).filter((b) => !b.withdrawn).length,
    bids: visibleBids({ ...t, bids: bids ?? {} }, turn, user?.userId, ownedCorporationIds)
      .sort((a, b) => compareBids(t.terms.type, a, b))
      .map(({ userId: _userId, ...bid }) => bid),
    bidHistory: visibleBidHistory(
      bidHistory ?? [],
      t.closesTurn,
      turn,
      user?.userId,
      ownedCorporationIds
    ).map(({ userId: _userId, ...bid }) => bid),
    ...(t.status === "awarded" && publicInterest
      ? {
          selfDealing: {
            ministerName: publicInterest.ministerName,
            favorabilityPenalty: publicInterest.favorabilityPenalty,
          },
        }
      : {}),
    canManage,
    ...(canManage ? { awardWarnings } : {}),
  };
}
export async function listGovernmentTenders(
  db: Db,
  countryId: string,
  tab: TenderTab,
  type: ContractType | undefined,
  page: number,
  turn: number,
  viewer?: { userId: string; corporationId?: string }
) {
  const filter = boardFilter(countryId, tab, turn, type);
  if (viewer) {
    const candidates = await tenders(db)
      .find(filter, { projection: { _id: 1, terms: 1, publishedTurn: 1 } })
      .toArray();
    filter._id = {
      $in: await viewerTenderIds(
        db,
        countryId as GovernmentTender["countryId"],
        candidates,
        turn,
        viewer.userId,
        viewer.corporationId
      ),
    };
  }
  const [total, rows] = await Promise.all([
    tenders(db).countDocuments(filter),
    tenders(db)
      .find(filter, {
        projection: {
          bids: 0,
          bidHistory: 0,
          preparedDefence: 0,
          preparedDefenseLine: 0,
          preparedStateOwned: 0,
          awardAttemptId: 0,
          awardLeaseKey: 0,
          awardLeaseRevision: 0,
          awardLeaseUntil: 0,
        },
      })
      .sort({ publishedTurn: -1, _id: -1 })
      .skip((page - 1) * CONTRACTS_PAGE_SIZE)
      .limit(CONTRACTS_PAGE_SIZE)
      .toArray(),
  ]);
  const awardedCorpIds = [
    ...new Set(
      rows
        .filter((r) => r.status === "awarded" && r.winningCorporationId)
        .map((r) => r.winningCorporationId as string)
    ),
  ];
  const corpNameById = new Map<string, string>();
  if (awardedCorpIds.length > 0) {
    const corps = await corporationsCollection(db)
      .find({ _id: { $in: awardedCorpIds.map((id) => new ObjectId(id)) } })
      .project({ _id: 1, name: 1 })
      .toArray();
    for (const c of corps) corpNameById.set(c._id.toString(), c.name ?? "Unknown");
  }
  const capacity = await contractCapacityQuotes(db, countryId, rows);
  const currencyQuote = rows.some((r) => r.terms.type === "extraction")
    ? (
        await contractCurrencyQuotes(
          db,
          countryId as GovernmentTender["countryId"],
          (await getGameState(db))?.preset ?? DEFAULT_SEED_PRESET
        )
      ).government
    : null;
  return {
    total,
    page,
    pageSize: CONTRACTS_PAGE_SIZE,
    totalPages: Math.max(1, Math.ceil(total / CONTRACTS_PAGE_SIZE)),
    tenders: rows.map(
      ({ publishedBy: _publisher, updatedAt: _updated, awardSelfDealing, ...t }) => ({
        ...t,
        ...(t.status === "awarded" && t.winningCorporationId
          ? { winningCorporationName: corpNameById.get(t.winningCorporationId) ?? "Unknown" }
          : {}),
        // The board discloses a minister's declared interest on the award itself. Only the
        // public half crosses the wire; the character id stays on the stored tender.
        ...(t.status === "awarded" && awardSelfDealing
          ? {
              selfDealing: {
                ministerName: awardSelfDealing.ministerName,
                favorabilityPenalty: awardSelfDealing.favorabilityPenalty,
              },
            }
          : {}),
        ...(t.terms.type === "extraction"
          ? { currencyQuote, capacityQuote: capacity.get(t._id) ?? null }
          : {}),
        tab: tenderTab(t, turn),
      })
    ),
    currentTurn: turn,
    // The awarded tab's leaderboard and disclosures span the whole country history,
    // not the ten rows on this page.
    ...(tab === "awarded" || tab === "contractors"
      ? { awardedSummary: await awardedBoardSummary(db, countryId, type) }
      : {}),
  };
}

const AWARDED_LEADERBOARD_SIZE = 10;
const AWARDED_CHART_AWARDS = 40;

/** Ranks awarded contractors by the value of the contracts they signed. */
export async function awardedBoardSummary(
  db: Db,
  countryId: string,
  type?: ContractType
): Promise<AwardedBoardSummary> {
  const awarded = await tenders(db)
    .find(
      {
        countryId,
        status: "awarded",
        ...(type ? { "terms.type": type } : {}),
      } as Filter<GovernmentTender>,
      {
        projection: {
          title: 1,
          terms: 1,
          contractId: 1,
          winningCorporationId: 1,
          reservedAmount: 1,
          awardSelfDealing: 1,
          awardedTurn: 1,
          publishedTurn: 1,
        },
      }
    )
    .toArray();
  if (!awarded.length) return { contractors: [], ministerAwards: [], awards: [], awardedCount: 0 };

  const contractIds = awarded
    .map((t) => t.contractId)
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));
  const [defence, extraction] = await Promise.all([
    defenceContractsCollection(db)
      .find(
        { _id: { $in: contractIds } },
        { projection: { corporationId: 1, lotsOrdered: 1, pricePerLot: 1 } }
      )
      .toArray(),
    extractionContractsCollection(db)
      .find(
        { _id: { $in: contractIds } },
        { projection: { corporationId: 1, signingFeeAnchor: 1 } }
      )
      .toArray(),
  ]);
  const defenceById = new Map(defence.map((c) => [c._id.toHexString(), c]));
  const extractionById = new Map(extraction.map((c) => [c._id.toHexString(), c]));

  // Signing fees are stored in anchor units while defence prices are local, so only
  // convert when a country has extraction awards to show.
  const hasExtractionFees = awarded.some((t) => {
    const fee = extractionById.get(t.contractId)?.signingFeeAnchor;
    return t.terms.type === "extraction" && !!fee;
  });
  const quote = hasExtractionFees
    ? (
        await contractCurrencyQuotes(
          db,
          countryId as GovernmentTender["countryId"],
          (await getGameState(db))?.preset ?? DEFAULT_SEED_PRESET
        )
      ).government
    : null;

  const rows = awarded.flatMap((t) => {
    const contract = defenceById.get(t.contractId);
    const corporationId = t.winningCorporationId ?? contract?.corporationId?.toHexString();
    if (!corporationId) return [];
    const fee = extractionById.get(t.contractId)?.signingFeeAnchor ?? 0;
    const value =
      t.terms.type === "defence"
        ? contract
          ? Math.round(contract.lotsOrdered * contract.pricePerLot)
          : (t.reservedAmount ?? 0)
        : quote
          ? Math.round(contractLocalAmount(fee, quote))
          : 0;
    return [
      {
        corporationId,
        value,
        turn: t.awardedTurn ?? t.publishedTurn,
        tenderId: t._id,
        title: t.title,
        selfDealing: t.awardSelfDealing,
      },
    ];
  });

  const corpIds = [...new Set(rows.map((r) => r.corporationId))]
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));
  const corporations = await corporationsCollection(db)
    .find({ _id: { $in: corpIds } }, { projection: { name: 1 } })
    .toArray();
  const nameById = new Map(
    corporations.map((c) => [c._id.toHexString(), c.name ?? "Unknown corporation"])
  );

  const byCorporation = new Map<string, ContractorStanding>();
  for (const row of rows) {
    const standing = byCorporation.get(row.corporationId) ?? {
      corporationId: row.corporationId,
      name: nameById.get(row.corporationId) ?? "Unknown corporation",
      value: 0,
      orders: 0,
    };
    standing.value += row.value;
    standing.orders += 1;
    byCorporation.set(row.corporationId, standing);
  }
  const contractors = [...byCorporation.values()]
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
    .slice(0, AWARDED_LEADERBOARD_SIZE);

  const ministerAwards: MinisterAwardView[] = rows
    .filter((row) => row.selfDealing)
    .sort((a, b) => b.turn - a.turn)
    .slice(0, AWARDED_LEADERBOARD_SIZE)
    .map((row) => ({
      tenderId: row.tenderId,
      title: row.title,
      corporationName: nameById.get(row.corporationId) ?? "Unknown corporation",
      ministerName: row.selfDealing?.ministerName,
      favorabilityPenalty: row.selfDealing?.favorabilityPenalty ?? 0,
      value: row.value,
    }));

  return {
    contractors,
    ministerAwards,
    awards: rows
      .sort((a, b) => a.turn - b.turn)
      .slice(-AWARDED_CHART_AWARDS)
      .map((row) => ({
        turn: row.turn,
        value: row.value,
        name: nameById.get(row.corporationId) ?? "Unknown corporation",
      })),
    awardedCount: awarded.length,
  };
}
