/** Country contract boards paginate ten public tenders; sealed bid values are projected out until closing. */
import { ObjectId, type Db, type Filter } from "mongodb";
import type { AuthUserWithCharacter } from "@/lib/auth";
import { managementAuthority } from "./authority";
import { ensureFederalBudget } from "@/lib/turn/ensureFederalBudget";
import { getGameStateCore } from "@/lib/gameState";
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
import type { DefenceContract } from "@/lib/db/types/defenceContract";
import type { ExtractionContract } from "@/lib/db/types/extractionContract";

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
              (await getGameStateCore(db))?.preset ?? DEFAULT_SEED_PRESET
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
      const game = await getGameStateCore(db);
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
          (await getGameStateCore(db))?.preset ?? DEFAULT_SEED_PRESET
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

type AwardedRow = {
  corporationId: string;
  value: number;
  turn: number;
  tenderId: string;
  title: string;
  selfDealing?: DefenceContract["selfDealing"];
};

function idString(value: ObjectId | string | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.toHexString();
}

/** Ranks contractors by the value of every contract signed in the country, tendered or not. */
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
  const awardedContractIds = new Set(
    awarded.map((t) => t.contractId).filter((id): id is string => !!id)
  );
  const contractObjectIds = [...awardedContractIds]
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));

  // Contracts signed before public tenders have no tenderId and no awarded tender points
  // at them, so a leaderboard read only through tenders showed nobody. Read them directly.
  const [defence, extraction] = await Promise.all([
    type === "extraction"
      ? Promise.resolve([] as DefenceContract[])
      : defenceContractsCollection(db)
          .find(
            {
              countryId: countryId as GovernmentTender["countryId"],
              $or: [{ _id: { $in: contractObjectIds } }, { tenderId: { $exists: false } }],
            },
            {
              projection: {
                corporationId: 1,
                lotsOrdered: 1,
                pricePerLot: 1,
                tenderId: 1,
                awardedTurn: 1,
                selfDealing: 1,
                programmeName: 1,
                status: 1,
              },
            }
          )
          .toArray(),
    type === "defence"
      ? Promise.resolve([] as ExtractionContract[])
      : extractionContractsCollection(db)
          .find(
            {
              countryId: countryId as GovernmentTender["countryId"],
              $or: [{ _id: { $in: contractObjectIds } }, { tenderId: { $exists: false } }],
            },
            {
              projection: {
                corporationId: 1,
                signingFeeAnchor: 1,
                tenderId: 1,
                grantedTurn: 1,
                activatedTurn: 1,
                status: 1,
              },
            }
          )
          .toArray(),
  ]);
  const defenceById = new Map(defence.map((c) => [c._id.toHexString(), c]));
  const extractionById = new Map(extraction.map((c) => [c._id.toHexString(), c]));

  // Signing fees are stored in anchor units while defence prices are local, so only
  // convert when a country has extraction awards to show.
  const hasExtractionFees = extraction.some((c) => !!c.signingFeeAnchor);
  const quote = hasExtractionFees
    ? (
        await contractCurrencyQuotes(
          db,
          countryId as GovernmentTender["countryId"],
          (await getGameStateCore(db))?.preset ?? DEFAULT_SEED_PRESET
        )
      ).government
    : null;
  const extractionValue = (fee: number | undefined) =>
    quote && fee ? Math.round(contractLocalAmount(fee, quote)) : 0;
  const defenceValue = (contract: Pick<DefenceContract, "lotsOrdered" | "pricePerLot">) =>
    Math.round(contract.lotsOrdered * contract.pricePerLot);

  const rows: AwardedRow[] = awarded.flatMap((t) => {
    const defenceContract = defenceById.get(t.contractId);
    const extractionContract = extractionById.get(t.contractId);
    const corporationId =
      t.winningCorporationId ??
      idString(
        t.terms.type === "defence"
          ? defenceContract?.corporationId
          : extractionContract?.corporationId
      );
    if (!corporationId) return [];
    const value =
      t.terms.type === "defence"
        ? defenceContract
          ? defenceValue(defenceContract)
          : (t.reservedAmount ?? 0)
        : extractionValue(extractionContract?.signingFeeAnchor);
    return [
      {
        corporationId,
        value,
        turn: t.awardedTurn ?? t.publishedTurn,
        tenderId: t._id,
        title: t.title,
        selfDealing: t.awardSelfDealing ?? undefined,
      },
    ];
  });

  // A contract whose tender awarded it is already counted above, whether or not the
  // contract stores the tender id. Only contracts with no tender are added here.
  for (const contract of defence) {
    const contractId = contract._id.toHexString();
    if (contract.tenderId || awardedContractIds.has(contractId) || contract.status === "declined")
      continue;
    const corporationId = idString(contract.corporationId);
    if (!corporationId) continue;
    rows.push({
      corporationId,
      value: defenceValue(contract),
      turn: contract.awardedTurn ?? 0,
      tenderId: contractId,
      title: contract.programmeName ?? "Defence contract",
      selfDealing: contract.selfDealing,
    });
  }
  for (const contract of extraction) {
    const contractId = contract._id.toHexString();
    if (
      contract.tenderId ||
      awardedContractIds.has(contractId) ||
      contract.status === "offered" ||
      contract.status === "declined"
    )
      continue;
    const corporationId = idString(contract.corporationId);
    if (!corporationId) continue;
    rows.push({
      corporationId,
      value: extractionValue(contract.signingFeeAnchor),
      turn: contract.activatedTurn ?? contract.grantedTurn,
      tenderId: contractId,
      title: "Extraction concession",
    });
  }
  if (!rows.length) return { contractors: [], ministerAwards: [], awards: [], awardedCount: 0 };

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
      corporationId: row.corporationId,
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
    awardedCount: rows.length,
  };
}
