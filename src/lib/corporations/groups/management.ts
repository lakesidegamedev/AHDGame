import { groupCapabilities } from "./rules/capabilities";
import { COMMODITY_LABELS, COMMODITY_UNITS, type CommodityType } from "@/lib/constants/commodities";
import { loadGroupBondSummaries } from "./financialComparison";
import { clampGroupDiscount } from "./rules/discounts";
import { estimateGroupSupply } from "./rules/forecast";
import { groupOperator } from "./operator";
export { groupOperator } from "./operator";
import { randomUUID } from "node:crypto";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import { groupHistoryInAnchor } from "./rules/financialHistory";
import type { Corporation, CorporationOperatorPolicy } from "@/lib/db/types/corporation";
import type { CorporateSector } from "@/lib/db/types/corporationSector";
import { respondToCeoPayDemand } from "../commands/ceoPay";
import { appointSubsidiaryCeo } from "../subsidiaries/commands/appointSubsidiaryCeo";
import { requireCeo, type CeoActor } from "@/lib/api/corporations/resolveQuery";
import { resolveFormalizedGroups } from "./groupMembership";
import { canActOnCorporationAsParent } from "../subsidiaries/authorization";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { scheduleGroupReceiving, effectiveGroupReceiving } from "./rules/participation";
import type { GroupManagementCommand } from "./managementSchema";
import type { GroupManagement } from "./managementTypes";
import {
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  fxRateForSectorHostFromMap,
  loadValuationFxRates,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { spinOffCooldownTurnsRemaining } from "../subsidiaries/constants";
import {
  GROUP_MERGE_COOLDOWN_TURNS,
  GROUP_TRANSFER_COOLDOWN_TURNS,
  activeAdvisorySpendPerTurn,
  groupCooldownRemaining,
  groupRestructuringMarginPenalty,
} from "../subsidiaries/rules/restructuring";
import { TYPE_SWITCH_PENALTY_TURNS } from "@/lib/constants/corporationsTables";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { listPendingSubsidiarySalesForParent } from "../commands/acquisitions/acquisitionOffers";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { corporationLane } from "@/lib/corporations/caretakerCeo";
import {
  ceoLevel,
  ceoNextLevelGate,
  ceoOverheadDiscountPp,
  ceoProfitShareCap,
} from "@/lib/corporations/rules/nppCeoCareer";
import { ceoCompetenceProfile } from "@/lib/corporations/rules/ceoCompetence";
import {
  DEFAULT_CEO_ALIGNMENT,
  archetypeMandateFit,
  ceoAlignmentEffects,
  clampKpiTargetValue,
  derivedDebtRatioPct,
  effectiveSubsidiaryGovernanceGrade,
  type MandateKpiTarget,
} from "@/lib/corporations/rules/subsidiaryGovernance";
import { deriveCeoArchetype } from "@/lib/npp/ceoArchetype";

export const defaultGroupManagement = (root: Corporation): GroupManagement => ({
  name: root.name,
  supplyPolicy: "independent",
  ...root.groupManagement,
  supplyDiscount: clampGroupDiscount(root.groupManagement?.supplyDiscount),
});
/** The account id alone is accepted for account-level callers. */
type ManagementActor = CeoActor | string;
const asActor = (actor: ManagementActor): CeoActor =>
  typeof actor === "string" ? { userId: actor } : actor;

export async function loadGroupManagement(
  db: Db,
  corporation: Corporation,
  actorInput: ManagementActor
) {
  const actor = asActor(actorInput);
  const membership = await resolveFormalizedGroups(db, {
    includeReserved: true,
    includeControl: true,
  });
  const corpIdHex = corporation._id.toString();
  let rootId = membership.rootByCorpId.get(corpIdHex);
  const formalizedIds = rootId ? membership.membersByRootId.get(rootId) : undefined;
  // Also discover unformalized majority-controlled subsidiaries (>50% voting)
  // so companies like partially-owned banks appear on the Subsidiary Group page.
  if (!formalizedIds) {
    const ctrlParent = membership.parentControlByCorpId.get(corpIdHex);
    if (ctrlParent) {
      rootId = membership.rootByCorpId.get(ctrlParent.corporationId) ?? ctrlParent.corporationId;
    } else {
      rootId = corpIdHex;
    }
  }
  const memberIdSet = new Set<string>(formalizedIds ?? (rootId ? [rootId] : []));
  if (rootId) {
    // Include multi-tier majority-controlled descendants even if not yet formalized.
    let grew = true;
    while (grew) {
      grew = false;
      for (const [childId, ctrl] of membership.parentControlByCorpId) {
        if (memberIdSet.has(ctrl.corporationId) && !memberIdSet.has(childId)) {
          memberIdSet.add(childId);
          grew = true;
        }
      }
    }
  }
  const ids = [...memberIdSet];
  if (!rootId || ids.length < 2) return null;
  const [corps, world, config, regions] = await Promise.all([
    corporationsCollection(db)
      .find(
        { _id: { $in: ids.map((id) => new ObjectId(id)) } },
        {
          projection: {
            name: 1,
            tickerSymbol: 1,
            sequentialId: 1,
            countryId: 1,
            type: 1,
            secondaryType: 1,
            isPrivate: 1,
            brandColor: 1,
            liquidCapital: 1,
            liquidCurrencyCode: 1,
            sharePrice: 1,
            publicFloat: 1,
            ceoId: 1,
            ceoHistory: 1,
            ceoType: 1,
            ceoSalary: 1,
            ceoPay: 1,
            operatorPolicy: 1,
            nppStrategy: 1,
            nppLastDecision: 1,
            userId: 1,
            ceoVacant: 1,
            suspended: 1,
            caretakerCeo: 1,
            countryOwnerId: 1,
            bankCharter: 1,
            managementOverheadPp: 1,
            parentDividendFloorPct: 1,
            lastSpinOffTurn: 1,
            lastGroupMergeTurn: 1,
            lastGroupTransferTurn: 1,
            typeSwitchTurn: 1,
            typeSwitchCooldownUntilTurn: 1,
            groupRestructuringPenalty: 1,
            pendingGroupTransitions: 1,
            groupAdvisorySchedules: 1,
            groupManagement: 1,
            groupReceiving: 1,
            groupDirection: 1,
            groupSupplyBasis: 1,
            groupFundedSupplySummary: 1,
            logoUrl: 1,
            shareholders: 1,
            totalShares: 1,
            superShareMultiplier: 1,
            subsidiaryFormalizedAtTurn: 1,
            imfFacilityPrincipalOutstanding: 1,
            imfBailoutActive: 1,
            boardOfDirectors: 1,
            boardReputation: 1,
            boardScandals: 1,
            governanceRating: 1,
            dividendRate: 1,
            creditRatingComponents: 1,
          },
        }
      )
      .toArray(),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          groupSupplyCoordinationEnabled: 1,
          marketSystemMode: 1,
          supplyAgreementsEnabled: 1,
          producerMarketLiveFromTurn: 1,
        },
      }
    ),
    statesCollection(db)
      .find({}, { projection: { name: 1, countryId: 1 } })
      .toArray(),
  ]);
  const root = corps.find((c) => c._id.toString() === rootId);
  if (!root) return null;
  const parent =
    !requireCeo(root, actor) &&
    root.ceoType !== "npp" &&
    !root.suspended &&
    !!root.ceoId &&
    !root.countryOwnerId &&
    root.subsidiaryFormalizedAtTurn == null;
  const turn = world?.currentTurn ?? 0;
  const fundedMarketActive =
    config?.producerMarketLiveFromTurn != null && turn >= config.producerMarketLiveFromTurn;
  return {
    root,
    parentControlByCorpId: membership.parentControlByCorpId,
    corps,
    turn,
    parent,
    regions,
    ...groupCapabilities({
      marketSystemMode: config?.marketSystemMode,
      groupSupplyCoordinationEnabled: config?.groupSupplyCoordinationEnabled,
      fundedMarketActive,
    }),
    supplyAgreementsEnabled: config?.supplyAgreementsEnabled === true,
  };
}
export async function groupManagementView(
  db: Db,
  corporation: Corporation,
  actorInput: ManagementActor
) {
  const actor = asActor(actorInput);
  const ctx = await loadGroupManagement(db, corporation, actor);
  if (!ctx) return null;
  const rootId = ctx.root._id.toString();
  const privateIds = ctx.corps
    .filter(
      (c) => ctx.parent || (!requireCeo(c, actor) && c.ceoType !== "npp" && !c.countryOwnerId)
    )
    .map((c) => c._id);
  const nppCeoIds = ctx.corps.filter((c) => c.ceoType === "npp" && c.ceoId).map((c) => c.ceoId!);
  const [history, bondSummariesByCorp, memberSectors, fxRates, pendingSubsidiarySales, nppCeos] =
    await Promise.all([
      privateIds.length
        ? corporationHistoryCollection(db)
            .find(
              {
                corporationId: { $in: privateIds },
                turn: { $gte: Math.max(0, ctx.turn - 48), $lte: ctx.turn },
              },
              {
                projection: {
                  corporationId: 1,
                  turn: 1,
                  revenue: 1,
                  totalCosts: 1,
                  income: 1,
                  liquidCapital: 1,
                  currencyCode: 1,
                  fxRateAtWrite: 1,
                },
              }
            )
            .sort({ turn: -1 })
            .limit(privateIds.length * 49)
            .toArray()
        : [],
      loadGroupBondSummaries(db, privateIds),
      corporateSectorsCollection(db)
        .find(
          { corporationId: { $in: ctx.corps.map((c) => c._id) } },
          {
            projection: {
              _id: 1,
              corporationId: 1,
              sectorType: 1,
              stateId: 1,
              countryId: 1,
              displayName: 1,
              revenue: 1,
              realizedRevenue: 1,
              capacity: 1,
              plantCount: 1,
              mothballed: 1,
            },
          }
        )
        .toArray(),
      loadValuationFxRates(db),
      ctx.parent ? listPendingSubsidiarySalesForParent(db, ctx.root._id, ctx.turn) : [],
      nppCeoIds.length
        ? nppsCollection(db)
            .find(
              { _id: { $in: nppCeoIds } },
              { projection: { sequentialId: 1, name: 1, personality: 1, ceoTrackRecord: 1 } }
            )
            .toArray()
        : [],
    ]);
  const nppCeoById = new Map(nppCeos.map((n) => [n._id.toString(), n]));
  const sectorsByCorpId = new Map<string, CorporateSector[]>();
  for (const s of memberSectors) {
    const key = s.corporationId.toString();
    const list = sectorsByCorpId.get(key) ?? [];
    list.push(s as CorporateSector);
    sectorsByCorpId.set(key, list);
  }
  const activeAdvisoryPerTurnAnchor = activeAdvisorySpendPerTurn(
    ctx.root.groupAdvisorySchedules,
    ctx.turn
  );
  const advisorySchedulesByTransitionId = new Map<
    string,
    Array<{ startTurn: number; endTurn: number; perTurnAnchor: number }>
  >();
  for (const s of ctx.root.groupAdvisorySchedules ?? []) {
    const list = advisorySchedulesByTransitionId.get(s.id) ?? [];
    list.push({
      startTurn: s.startTurn,
      endTurn: s.endTurn,
      perTurnAnchor: s.perTurnAnchor,
    });
    advisorySchedulesByTransitionId.set(s.id, list);
  }
  const rootFx = fxRateForCorpFromMap(ctx.root, fxRates);
  const parentCashAnchor = corpLiquidCapitalToAnchor(ctx.root.liquidCapital ?? 0, ctx.root, rootFx);
  const historyByCorp = new Map<string, NonNullable<ReturnType<typeof groupHistoryInAnchor>>[]>();
  for (const row of history) {
    const converted = groupHistoryInAnchor(row);
    if (!converted) continue;
    const key = row.corporationId.toString(),
      rows = historyByCorp.get(key) ?? [];
    rows.push(converted);
    historyByCorp.set(key, rows);
  }
  const basis = ctx.root.groupSupplyBasis;
  const formalizedForForecast = ctx.corps.filter(
    (c) => c._id.equals(ctx.root._id) || c.subsidiaryFormalizedAtTurn != null
  );
  const forecast =
    ctx.supplyEngineEnabled &&
    basis?.rootId === rootId &&
    basis.turn <= ctx.turn &&
    ctx.turn - basis.turn <= 1
      ? estimateGroupSupply(
          basis,
          formalizedForForecast.map((c) => ({
            ...groupOperator(c, rootId),
            preference: c.groupReceiving,
            supplyDiscount: ctx.root.groupManagement?.supplyDiscount,
            cashAvailableAnchor: basis.cashByMember[c._id.toString()] ?? 0,
          })),
          ctx.turn + 1
        )
      : null;
  const visibleIds = new Set(privateIds.map((id) => id.toString()));
  const rawFundedSummary = ctx.root.groupFundedSupplySummary;
  const fundedSupplySummary =
    ctx.fundedGroupSupplyEnabled && rawFundedSummary?.rootId === rootId
      ? {
          ...rawFundedSummary,
          totals: ctx.parent ? rawFundedSummary.totals : null,
          flows: ctx.parent
            ? rawFundedSummary.flows.map((f) => ({
                ...f,
                commodityLabel: COMMODITY_LABELS[f.commodity as CommodityType] ?? f.commodity,
                unit: COMMODITY_UNITS[f.commodity as CommodityType] ?? "",
              }))
            : [],
          flowCount: ctx.parent ? rawFundedSummary.flowCount : null,
          blockedLanes: ctx.parent
            ? rawFundedSummary.blockedLanes.map((b) => ({
                ...b,
                commodityLabel: COMMODITY_LABELS[b.commodity as CommodityType] ?? b.commodity,
              }))
            : [],
          byMember: rawFundedSummary.byMember.filter((m) => visibleIds.has(m.memberId)),
        }
      : null;
  return {
    forecast: forecast
      ? {
          ...forecast,
          total: ctx.parent ? forecast.total : null,
          connections: ctx.parent
            ? forecast.connections.map((c) => ({
                ...c,
                commodityLabel: COMMODITY_LABELS[c.commodity as CommodityType] ?? c.commodity,
                unit: COMMODITY_UNITS[c.commodity as CommodityType] ?? "",
              }))
            : [],
          connectionCount: ctx.parent ? forecast.connectionCount : null,
          corporations: forecast.corporations.filter((c) => visibleIds.has(c.id)),
        }
      : null,
    fundedSupplySummary,
    rootId,
    settings: defaultGroupManagement(ctx.root),
    currentTurn: ctx.turn,
    canManage: ctx.parent,
    parentCashAnchor: ctx.parent ? Math.round(parentCashAnchor) : null,
    parentCurrencyCode: ctx.parent ? (ctx.root.liquidCurrencyCode ?? null) : null,
    parentCountryId: ctx.parent ? (ctx.root.countryId ?? null) : null,
    managementOverheadPp: ctx.root.managementOverheadPp ?? 0,
    spinOffCooldownLeft: spinOffCooldownTurnsRemaining(ctx.root.lastSpinOffTurn, ctx.turn),
    pendingSubsidiarySales: ctx.parent ? pendingSubsidiarySales : [],
    pendingTransitions: ctx.parent
      ? (ctx.root.pendingGroupTransitions ?? []).map((t) => ({
          ...t,
          advisorySchedules: advisorySchedulesByTransitionId.get(t.id) ?? [],
        }))
      : [],
    activeAdvisoryPerTurnAnchor: ctx.parent ? Math.round(activeAdvisoryPerTurnAnchor) : 0,
    /** No economic activation is implied by saving a direction or participation preference. */
    supplyEngineEnabled: ctx.supplyEngineEnabled,
    fundedGroupSupplyEnabled: ctx.fundedGroupSupplyEnabled,
    directionsEnabled: ctx.directionsEnabled,
    internalSupplyEnabled: ctx.internalSupplyEnabled,
    supplyAgreementsEnabled: ctx.supplyAgreementsEnabled,
    regions: ctx.regions.map((r) => ({ id: String(r._id), name: r.name, countryId: r.countryId })),
    members: ctx.corps.map((c) => {
      const own = !requireCeo(c, actor) && c.ceoType !== "npp" && !c.countryOwnerId;
      const privateAccess = ctx.parent || own;
      const operator = groupOperator(c, rootId);
      const preference = c.groupReceiving;
      const validPreference =
        preference?.rootId === rootId &&
        preference.ceoId === operator.ceoId &&
        preference.ceoTenureKey === operator.ceoTenureKey &&
        preference.userId === operator.userId;
      const direction =
        c.groupDirection?.rootId === rootId &&
        c.groupDirection.ceoId === operator.ceoId &&
        c.groupDirection.ceoTenureKey === operator.ceoTenureKey
          ? c.groupDirection
          : undefined;
      const cFx = fxRateForCorpFromMap(c, fxRates);
      const cashAnchor = corpLiquidCapitalToAnchor(c.liquidCapital ?? 0, c, cFx);
      const mcapLocal = Math.max(0, (c.sharePrice ?? 0) * (c.totalShares ?? 0));
      const mcapAnchor = corpLiquidCapitalToAnchor(mcapLocal, c, cFx);
      const cSectors = sectorsByCorpId.get(c._id.toString()) ?? [];
      const focusPenaltyLeft =
        c.typeSwitchTurn != null
          ? Math.max(0, c.typeSwitchTurn + TYPE_SWITCH_PENALTY_TURNS - ctx.turn)
          : 0;
      const focusCooldownLeft =
        c.typeSwitchCooldownUntilTurn != null
          ? Math.max(0, c.typeSwitchCooldownUntilTurn - ctx.turn)
          : 0;
      const parentEquityShares = (c.shareholders ?? [])
        .filter((h) => h.corporationId?.equals(ctx.root._id) && h.shares > 0)
        .reduce((sum, h) => sum + h.shares, 0);
      const parentEquityPct = c._id.equals(ctx.root._id)
        ? 100
        : (c.totalShares ?? 0) > 0
          ? Math.min(100, (parentEquityShares / c.totalShares) * 100)
          : 0;
      const bondSummary = bondSummariesByCorp.get(c._id.toString());
      const imfDebtLocal = Math.max(0, c.imfFacilityPrincipalOutstanding ?? 0);
      const imfDebtAnchor =
        imfDebtLocal > 0 ? Math.round(corpLiquidCapitalToAnchor(imfDebtLocal, c, cFx)) : 0;
      const nppCeo =
        c.ceoType === "npp" && c.ceoId ? nppCeoById.get(c.ceoId.toString()) : undefined;
      const lane = corporationLane(c);
      const laneRec = lane ? nppCeo?.ceoTrackRecord?.[lane] : undefined;
      const resolvedCeoLevel = c.ceoType === "npp" ? (c.ceoPay?.level ?? ceoLevel(laneRec)) : null;
      const ceoArchetype = nppCeo ? deriveCeoArchetype(nppCeo.personality) : null;
      const ceoCompTier = c.operatorPolicy?.compensationTier ?? "market";
      const ceoAlignment =
        c.ceoType === "npp" ? (c.ceoPay?.alignment ?? DEFAULT_CEO_ALIGNMENT) : null;
      const alignEffects =
        ceoAlignment != null ? ceoAlignmentEffects(ceoAlignment, ceoCompTier) : null;
      const ceoCompProfile =
        resolvedCeoLevel != null
          ? ceoCompetenceProfile(resolvedCeoLevel, ceoAlignment ?? undefined, ceoCompTier)
          : null;
      const ceoTrackLanes = nppCeo?.ceoTrackRecord
        ? Object.entries(nppCeo.ceoTrackRecord)
            .filter(([, rec]) => rec && (rec.turns ?? 0) > 0)
            .map(([laneKey, rec]) => ({
              lane: laneKey,
              level: ceoLevel(rec),
              turns: rec.turns ?? 0,
              relMarginPp: Math.round((rec.relMarginPp ?? 0) * 10) / 10,
              kpisMet: rec.kpisMet ?? 0,
              kpisMissed: rec.kpisMissed ?? 0,
            }))
            .sort((a, b) => b.level - a.level || b.turns - a.turns || a.lane.localeCompare(b.lane))
        : [];
      const ceoStats =
        privateAccess && resolvedCeoLevel != null && ceoCompProfile && alignEffects
          ? {
              overheadDiscountPp:
                Math.round(
                  ceoOverheadDiscountPp(resolvedCeoLevel, c.managementOverheadPp ?? 0) * 100
                ) / 100,
              maxOverheadDiscountPct: Math.min(100, (resolvedCeoLevel - 1) * 10),
              frictionOverheadPp: alignEffects.frictionOverheadPp,
              pricingSpeedPct: Math.round(ceoCompProfile.pricingStepScale * 100),
              logisticsHeadroom: ceoCompProfile.logisticsHeadroomTarget,
              reinvestMult: Math.round(ceoCompProfile.reinvestDisciplineMult * 100) / 100,
              strategyCadenceDelta: ceoCompProfile.strategyCadenceDelta,
              trackRecordSpeedMult: alignEffects.trackRecordMult,
              profitShareCapPct: Math.round(ceoProfitShareCap(resolvedCeoLevel) * 100),
              payDemandMultPct: Math.round((alignEffects.payDemandMult - 1) * 100),
              nextGate: ceoNextLevelGate(resolvedCeoLevel),
            }
          : null;
      const boardSeats = c.boardOfDirectors ?? [];
      const governanceGrade = effectiveSubsidiaryGovernanceGrade({
        storedRating: c.governanceRating,
        boardSeatsFilled: boardSeats.filter((s) => s.directorCharacterId != null).length,
        boardSeatTotal: boardSeats.length,
        boardReputation: c.boardReputation,
        boardScandals: c.boardScandals,
        kpisMet: laneRec?.kpisMet,
        kpisMissed: laneRec?.kpisMissed,
      });
      const archetypeFit =
        c.ceoType === "npp"
          ? archetypeMandateFit(ceoArchetype, direction?.objective, direction?.allowInvestment)
          : null;
      return {
        id: c._id.toString(),
        pathId: String(c.sequentialId ?? c._id),
        name: c.name,
        tickerSymbol: c.tickerSymbol,
        countryId: c.countryId,
        primaryType: c.type,
        secondaryType: c.secondaryType ?? null,
        isPrivate: c.isPrivate === true,
        isFormalized: c.subsidiaryFormalizedAtTurn != null,
        brandColor: c.brandColor ?? null,
        parentControl: ctx.parentControlByCorpId.get(c._id.toString()) ?? null,
        parentEquityPct,
        logoUrl: c.logoUrl,
        liquidCapitalAnchor: privateAccess ? Math.round(cashAnchor) : null,
        marketCapAnchor: Math.round(mcapAnchor),
        parentDividendFloorPct: c.parentDividendFloorPct ?? 0,
        bankCharter:
          c.bankCharter?.status === "active"
            ? {
                type: c.bankCharter.type,
                currency: c.bankCharter.currency,
                postedCapital: c.bankCharter.postedCapital ?? 0,
                totalDeposits: c.bankCharter.totalDeposits ?? 0,
                totalLoans: c.bankCharter.totalLoans ?? 0,
                cashReserves: c.bankCharter.cashReserves ?? 0,
              }
            : null,
        lastGroupMergeTurn: c.lastGroupMergeTurn ?? null,
        mergeCooldownLeft: groupCooldownRemaining(
          c.lastGroupMergeTurn,
          GROUP_MERGE_COOLDOWN_TURNS,
          ctx.turn
        ),
        transferCooldownLeft: groupCooldownRemaining(
          c.lastGroupTransferTurn,
          GROUP_TRANSFER_COOLDOWN_TURNS,
          ctx.turn
        ),
        focusCooldownLeft,
        focusPenaltyLeft,
        restructuringMarginPenaltyPts: groupRestructuringMarginPenalty(
          c.groupRestructuringPenalty,
          ctx.turn
        ),
        sectors: cSectors.map((s) => {
          const hostCurrency = resolveSectorHostCurrencyCode(s, c);
          const hostFx = fxRateForSectorHostFromMap(s, c, fxRates);
          return {
            id: s._id.toString(),
            name: s.displayName?.trim() || `${s.stateId} ${s.sectorType}`,
            sectorType: s.sectorType,
            stateId: s.stateId,
            countryId: s.countryId,
            revenueAnchor: Math.round(
              readCorpEconomicAnchor(s.realizedRevenue ?? s.revenue ?? 0, hostCurrency, hostFx)
            ),
            mothballed: s.mothballed === true,
          };
        }),
        currentDebtAnchor: privateAccess ? (bondSummary?.debtAnchor ?? null) : null,
        outstandingBondCount: privateAccess ? (bondSummary?.bondCount ?? 0) : null,
        bondPayoffAnchor: privateAccess
          ? bondSummary?.netPayoffAnchor != null
            ? Math.round(bondSummary.netPayoffAnchor)
            : null
          : null,
        imfDebtAnchor: privateAccess ? imfDebtAnchor : null,
        imfBailoutActive: c.imfBailoutActive === true,
        history: privateAccess ? (historyByCorp.get(c._id.toString()) ?? []) : null,
        operator: operator.operator,
        ceoId: c.ceoId ? c.ceoId.toString() : null,
        ceoSequentialId: nppCeo?.sequentialId ?? null,
        ceoName: nppCeo?.name ?? null,
        ceoStyle: ceoArchetype,
        ceoLevel: resolvedCeoLevel,
        ceoLane: lane ?? null,
        ceoLaneTurns: laneRec?.turns ?? 0,
        ceoLaneRelMarginPp: laneRec ? Math.round((laneRec.relMarginPp ?? 0) * 10) / 10 : null,
        ceoPersonality:
          privateAccess && nppCeo?.personality
            ? {
                loyalty: Math.round(nppCeo.personality.loyalty ?? 50),
                ambition: Math.round(nppCeo.personality.ambition ?? 50),
                stubbornness: Math.round(nppCeo.personality.stubbornness ?? 50),
              }
            : null,
        ceoTrackRecord: privateAccess ? ceoTrackLanes : [],
        ceoStats,
        ceoAlignment: privateAccess ? ceoAlignment : null,
        ceoAlignmentBand: privateAccess ? (alignEffects?.band ?? null) : null,
        ceoFrictionOverheadPp: privateAccess ? (alignEffects?.frictionOverheadPp ?? 0) : 0,
        ceoCompensationTier: privateAccess && c.ceoType === "npp" ? ceoCompTier : null,
        governanceGrade,
        mandateFit: privateAccess ? archetypeFit : null,
        ceoKpisMet: laneRec?.kpisMet ?? 0,
        ceoKpisMissed: laneRec?.kpisMissed ?? 0,
        payDemandFrozen: privateAccess
          ? (c.ceoPay?.payDemandFrozenUntilTurn ?? 0) >= ctx.turn
          : false,
        forCauseWindowActive: privateAccess
          ? (c.ceoPay?.forCauseRemovalUntilTurn ?? 0) >= ctx.turn
          : false,
        ceoSalary: privateAccess ? (c.ceoSalary ?? null) : null,
        ceoPay: privateAccess && c.ceoPay ? c.ceoPay : null,
        operatorPolicy: privateAccess ? (c.operatorPolicy ?? null) : null,
        nppStrategy: privateAccess ? (c.nppStrategy ?? null) : null,
        nppLastDecision: privateAccess ? (c.nppLastDecision ?? null) : null,
        isRoot: c._id.equals(ctx.root._id),
        canEdit: own && !operator.vacant,
        receiving: privateAccess ? effectiveGroupReceiving(operator, preference, ctx.turn) : null,
        requested:
          privateAccess && validPreference ? preference.enabled : privateAccess ? false : null,
        effectiveTurn: privateAccess && validPreference ? preference.effectiveTurn : null,
        direction: privateAccess ? direction : null,
      };
    }),
  };
}
export async function updateGroupManagement(
  db: Db,
  corporation: Corporation,
  actorInput: ManagementActor,
  command: GroupManagementCommand
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const deny = (error: string, status = 403) => ({ ok: false as const, status, error });
  const paused = await requireCorporationActionsEnabled(db);
  if (paused) return deny("Corporation actions are paused.", 409);
  const actor = asActor(actorInput);
  const { userId } = actor;
  const ctx = await loadGroupManagement(db, corporation, actor);
  if (!ctx) return deny("Subsidiary group management is unavailable.", 409);
  const rootId = ctx.root._id.toString(),
    now = new Date();
  const own =
    !requireCeo(corporation, actor) &&
    corporation.ceoType !== "npp" &&
    !corporation.suspended &&
    !!corporation.ceoId &&
    !corporation.countryOwnerId;
  if (command.action === "participation") {
    if (!own) return deny("Only this corporation's player CEO can change receiving participation.");
    if (defaultGroupManagement(ctx.root).supplyPolicy !== "members")
      return deny("Apply Group members first before changing participation.", 409);
    const preference = scheduleGroupReceiving(
      groupOperator(corporation, rootId),
      corporation.groupReceiving,
      command.enabled,
      ctx.turn
    );
    const result = await corporationsCollection(db).updateOne(
      {
        _id: corporation._id,
        userId: new ObjectId(userId),
        ceoId: corporation.ceoId,
        ceoVacant: { $ne: true },
        suspended: { $ne: true },
      },
      { $set: { groupReceiving: preference, updatedAt: now } }
    );
    return result.matchedCount
      ? { ok: true }
      : deny("The corporation's CEO changed. Refresh and try again.", 409);
  }
  if (command.action === "respond") {
    if (!own) return deny("Only this corporation's player CEO can respond.");
    const direction = corporation.groupDirection;
    if (
      !direction ||
      direction.rootId !== rootId ||
      direction.revision !== command.revision ||
      direction.ceoId !== corporation.ceoId?.toString() ||
      direction.ceoTenureKey !== groupOperator(corporation, rootId).ceoTenureKey
    )
      return deny("This suggestion is no longer current.", 409);
    const result = await corporationsCollection(db).updateOne(
      {
        _id: corporation._id,
        userId: new ObjectId(userId),
        ceoId: corporation.ceoId,
        "groupDirection.revision": command.revision,
        "groupDirection.rootId": rootId,
        ceoVacant: { $ne: true },
        suspended: { $ne: true },
      },
      { $set: { "groupDirection.response": command.response, updatedAt: now } }
    );
    return result.matchedCount
      ? { ok: true }
      : deny("The suggestion changed. Refresh and try again.", 409);
  }
  if (!ctx.parent) return deny("Only the parent corporation's player CEO can manage the group.");
  const loadTrailingMarginPctByCorpId = async (
    corpIds: ObjectId[]
  ): Promise<Map<string, number>> => {
    const map = new Map<string, number>();
    if (corpIds.length === 0) return map;
    const rows = await corporationHistoryCollection(db)
      .find(
        {
          corporationId: { $in: corpIds },
          turn: { $gt: Math.max(0, ctx.turn - 24), $lte: ctx.turn },
        },
        { projection: { corporationId: 1, revenue: 1, incomePreDividends: 1, income: 1 } }
      )
      .toArray();
    const totals = new Map<string, { rev: number; inc: number }>();
    for (const r of rows) {
      const key = r.corporationId.toString();
      const cur = totals.get(key) ?? { rev: 0, inc: 0 };
      const profit = r.incomePreDividends ?? r.income;
      cur.rev += Number.isFinite(r.revenue) ? r.revenue : 0;
      cur.inc += Number.isFinite(profit) ? profit : 0;
      totals.set(key, cur);
    }
    for (const [key, t] of totals) {
      if (t.rev > 0) {
        const pct = Math.max(-100, Math.min(100, (t.inc / t.rev) * 100));
        map.set(key, Math.round(pct * 10) / 10);
      }
    }
    return map;
  };

  const buildKpiTarget = async (
    target: Corporation,
    kpiInput:
      | {
          kind: "margin" | "growth" | "dividends" | "stability";
          targetValue: number;
          durationTurns?: 24 | 48;
          bonusSharePct?: number;
        }
      | null
      | undefined,
    existingKpi: MandateKpiTarget | undefined,
    plantCountByCorpId?: ReadonlyMap<string, number>,
    marginPctByCorpId?: ReadonlyMap<string, number>
  ): Promise<MandateKpiTarget | undefined> => {
    if (kpiInput === null) return undefined;
    if (kpiInput === undefined) return existingKpi;
    let baselineValue = 0;
    if (kpiInput.kind === "growth") {
      if (plantCountByCorpId) {
        baselineValue = plantCountByCorpId.get(target._id.toString()) ?? 0;
      } else {
        const secs = await corporateSectorsCollection(db)
          .find({ corporationId: target._id }, { projection: { plantCount: 1 } })
          .toArray();
        baselineValue = secs.reduce(
          (sum, s) => sum + (Number.isFinite(s.plantCount) ? (s.plantCount as number) : 0),
          0
        );
      }
    } else if (kpiInput.kind === "margin") {
      const key = target._id.toString();
      const fromHistory = marginPctByCorpId
        ? marginPctByCorpId.get(key)
        : (await loadTrailingMarginPctByCorpId([target._id])).get(key);
      if (fromHistory !== undefined) {
        baselineValue = fromHistory;
      } else if (
        typeof target.nppStrategy?.lastScore === "number" &&
        Number.isFinite(target.nppStrategy.lastScore)
      ) {
        baselineValue =
          Math.round(Math.max(-100, Math.min(100, target.nppStrategy.lastScore)) * 10) / 10;
      }
    } else if (kpiInput.kind === "dividends") {
      baselineValue = Math.round(target.dividendRate ?? 0);
    } else if (kpiInput.kind === "stability") {
      baselineValue = Math.round(derivedDebtRatioPct(target));
    }
    const duration = kpiInput.durationTurns ?? (kpiInput.kind === "growth" ? 48 : 24);
    return {
      id: randomUUID(),
      kind: kpiInput.kind,
      targetValue: clampKpiTargetValue(kpiInput.kind, kpiInput.targetValue),
      baselineValue,
      startTurn: ctx.turn,
      endTurn: ctx.turn + duration,
      ...(kpiInput.bonusSharePct != null ? { bonusSharePct: kpiInput.bonusSharePct } : {}),
    };
  };

  if (command.action === "direction") {
    if (command.regions.some((id) => !ctx.regions.some((r) => String(r._id) === id)))
      return deny("Choose a valid region.", 400);
    const target = ctx.corps.find((c) => c._id.toString() === command.memberId);
    if (!target || target._id.equals(ctx.root._id))
      return deny("Choose a current subsidiary.", 400);
    if (!(await canActOnCorporationAsParent(db, actor, target)))
      return deny("You no longer control this subsidiary.");
    const sameTenure =
      target.groupDirection?.rootId === rootId &&
      target.groupDirection.ceoId === target.ceoId?.toString() &&
      target.groupDirection.ceoTenureKey === groupOperator(target, rootId).ceoTenureKey;
    const nextKpi =
      target.ceoType === "npp"
        ? await buildKpiTarget(
            target,
            command.kpi,
            sameTenure ? target.groupDirection?.kpi : undefined
          )
        : undefined;
    const result = await corporationsCollection(db).updateOne(
      {
        _id: target._id,
        ceoId: target.ceoId,
        suspended: { $ne: true },
        subsidiaryFormalizedAtTurn: { $exists: true },
      },
      {
        $set: {
          groupDirection: {
            revision: randomUUID(),
            ceoTenureKey: groupOperator(target, rootId).ceoTenureKey,
            rootId,
            objective: command.objective,
            regions: [...new Set(command.regions)],
            allowInvestment: command.allowInvestment,
            primaryIndustryOnly:
              command.primaryIndustryOnly ??
              (sameTenure ? (target.groupDirection?.primaryIndustryOnly ?? false) : false),
            ...(nextKpi ? { kpi: nextKpi } : {}),
            setTurn: ctx.turn,
            response: "pending",
            ceoId: target.ceoId?.toString() ?? "",
          },
          updatedAt: now,
        },
      }
    );
    return result.matchedCount
      ? { ok: true }
      : deny("The subsidiary changed. Refresh and try again.", 409);
  }
  if (command.action === "mandate" || command.action === "bulkMandate") {
    if (
      command.direction &&
      command.direction.regions.some((id) => !ctx.regions.some((r) => String(r._id) === id))
    ) {
      return deny("Choose a valid region.", 400);
    }
    const targetIds =
      command.action === "mandate" ? [command.memberId] : [...new Set(command.memberIds)];
    const targets: Corporation[] = [];
    for (const id of targetIds) {
      const target = ctx.corps.find((c) => c._id.toString() === id);
      if (!target || target._id.equals(ctx.root._id)) {
        return deny("Choose a current subsidiary.", 400);
      }
      if (target.subsidiaryFormalizedAtTurn == null) {
        return deny("Formalize this subsidiary before setting a group mandate.", 409);
      }
      if (!(await canActOnCorporationAsParent(db, actor, target))) {
        return deny("You no longer control this subsidiary.");
      }
      targets.push(target);
    }

    const buildOperatorPolicyDoc = (
      existing: CorporationOperatorPolicy | undefined,
      patch: NonNullable<typeof command.operatorPolicy>
    ): CorporationOperatorPolicy => {
      const nextActions = patch.actions
        ? { ...(existing?.actions ?? {}), ...patch.actions }
        : existing?.actions;
      const doc: CorporationOperatorPolicy = {
        ...(nextActions && Object.keys(nextActions).length > 0 ? { actions: nextActions } : {}),
        setTurn: ctx.turn,
      };
      const sectorTypes =
        patch.sectorTypes === undefined
          ? existing?.sectorTypes
          : patch.sectorTypes && patch.sectorTypes.length > 0
            ? [...new Set(patch.sectorTypes)]
            : undefined;
      if (sectorTypes?.length) doc.sectorTypes = sectorTypes;
      const countryIds =
        patch.countryIds === undefined
          ? existing?.countryIds
          : patch.countryIds && patch.countryIds.length > 0
            ? [...new Set(patch.countryIds)]
            : undefined;
      if (countryIds?.length) doc.countryIds = countryIds;
      const autoAccept =
        patch.ceoPayAutoAcceptShare === undefined
          ? existing?.ceoPayAutoAcceptShare
          : (patch.ceoPayAutoAcceptShare ?? undefined);
      if (autoAccept != null) doc.ceoPayAutoAcceptShare = autoAccept;
      const compTier =
        patch.compensationTier === undefined ? existing?.compensationTier : patch.compensationTier;
      if (compTier != null) doc.compensationTier = compTier;
      return doc;
    };

    const growthKpiTargets =
      command.direction?.kpi?.kind === "growth" ? targets.map((t) => t._id) : [];
    const marginKpiTargets =
      command.direction?.kpi?.kind === "margin" ? targets.map((t) => t._id) : [];
    const plantCountByCorpId = new Map<string, number>();
    if (growthKpiTargets.length > 0) {
      const secs = await corporateSectorsCollection(db)
        .find(
          { corporationId: { $in: growthKpiTargets } },
          { projection: { corporationId: 1, plantCount: 1 } }
        )
        .toArray();
      for (const s of secs) {
        const key = s.corporationId.toString();
        plantCountByCorpId.set(
          key,
          (plantCountByCorpId.get(key) ?? 0) +
            (Number.isFinite(s.plantCount) ? (s.plantCount as number) : 0)
        );
      }
    }
    const marginPctByCorpId =
      marginKpiTargets.length > 0
        ? await loadTrailingMarginPctByCorpId(marginKpiTargets)
        : undefined;

    const ops: AnyBulkWriteOperation<Corporation>[] = [];
    for (const target of targets) {
      const setFields: Record<string, unknown> = { updatedAt: now };
      const unsetFields: Record<string, ""> = {};
      if (command.clearDirection) {
        unsetFields.groupDirection = "";
      } else if (command.direction) {
        const tenureKey = groupOperator(target, rootId).ceoTenureKey;
        const nextKpi =
          target.ceoType === "npp"
            ? await buildKpiTarget(
                target,
                command.direction.kpi,
                target.groupDirection?.ceoId === target.ceoId?.toString()
                  ? target.groupDirection?.kpi
                  : undefined,
                plantCountByCorpId,
                marginPctByCorpId
              )
            : undefined;
        setFields.groupDirection = {
          revision: randomUUID(),
          ceoTenureKey: tenureKey,
          rootId,
          objective: command.direction.objective,
          regions: [...new Set(command.direction.regions)],
          allowInvestment: command.direction.allowInvestment,
          primaryIndustryOnly: command.direction.primaryIndustryOnly ?? false,
          ...(nextKpi ? { kpi: nextKpi } : {}),
          setTurn: ctx.turn,
          response: "pending",
          ceoId: target.ceoId?.toString() ?? "",
        };
      }
      if (command.operatorPolicy === null) {
        unsetFields.operatorPolicy = "";
      } else if (command.operatorPolicy !== undefined && target.ceoType === "npp") {
        setFields.operatorPolicy = buildOperatorPolicyDoc(
          target.operatorPolicy,
          command.operatorPolicy
        );
      }
      if (command.dividendFloorPct !== undefined) {
        setFields.parentDividendFloorPct = Math.round(command.dividendFloorPct);
        setFields.parentDividendFloorSetByCorpId = ctx.root._id;
      }
      const updateDoc: Record<string, unknown> = { $set: setFields };
      if (Object.keys(unsetFields).length > 0) updateDoc.$unset = unsetFields;
      ops.push({
        updateOne: {
          filter: {
            _id: target._id,
            suspended: { $ne: true },
            subsidiaryFormalizedAtTurn: { $exists: true },
          },
          update: updateDoc,
        },
      });
    }
    const res = await corporationsCollection(db).bulkWrite(ops, { ordered: false });
    return res.matchedCount > 0
      ? { ok: true }
      : deny("The subsidiary changed. Refresh and try again.", 409);
  }
  if (command.action === "ceoPayRespond") {
    const target = ctx.corps.find((c) => c._id.toString() === command.memberId);
    if (!target || target._id.equals(ctx.root._id)) {
      return deny("Choose a current subsidiary.", 400);
    }
    if (!(await canActOnCorporationAsParent(db, actor, target))) {
      return deny("You no longer control this subsidiary.");
    }
    if (command.decision === "replace" && command.forcedNppId) {
      const replaced = await appointSubsidiaryCeo(db, {
        sub: target,
        callerUserId: new ObjectId(userId),
        callerCharacterId: actor.activeCharacterId,
        ceoType: "npp",
        forcedNppId: command.forcedNppId,
        preserveDirection: command.preserveDirection ?? true,
        turn: ctx.turn,
        now,
      });
      return replaced.ok ? { ok: true } : deny(replaced.error, replaced.status);
    }
    const response =
      command.decision === "accept"
        ? ({ action: "accept" } as const)
        : command.decision === "counter"
          ? ({ action: "counter", amount: command.counterSalary ?? 0 } as const)
          : ({ action: "replace" } as const);
    const result = await respondToCeoPayDemand(db, target, response, ctx.turn, now);
    return result.ok ? { ok: true } : deny(result.error, result.status);
  }
  const update =
    command.action === "identity"
      ? { "groupManagement.name": command.name }
      : command.action === "discount"
        ? { "groupManagement.supplyDiscount": command.discount }
        : { "groupManagement.supplyPolicy": command.policy };
  const result = await corporationsCollection(db).updateOne(
    {
      _id: ctx.root._id,
      userId: new ObjectId(userId),
      ceoId: ctx.root.ceoId,
      ceoVacant: { $ne: true },
      suspended: { $ne: true },
      countryOwnerId: ctx.root.countryOwnerId,
      $or: [
        { subsidiaryFormalizedAtTurn: { $exists: false } },
        { subsidiaryFormalizedAtTurn: { $type: "null" } },
      ],
    },
    { $set: { ...update, updatedAt: now } }
  );
  return result.matchedCount
    ? { ok: true }
    : deny("The parent CEO changed. Refresh and try again.", 409);
}
