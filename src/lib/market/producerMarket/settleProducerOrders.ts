import { directSupplyShares } from "./wholePurchaseReservations";
import { electricityMarketAdapter } from "@/lib/electricityNetwork/rules/marketAdapter";
import type { ProducerMarketResult } from "@/lib/market/producerMarket/rules";
import type {
  ProducerOffer,
  ProducerTradeReceipt,
  PurchaseOrder,
} from "@/lib/market/producerMarket/producerQuotes";
import { eligibleSetOf, compareId } from "@/lib/market/producerMarket/producerQuotes";
import { ProducerSupplyPool } from "@/lib/market/producerMarket/supplyPoolRules";
import { bookKey } from "@/lib/market/producerMarket/bookKey";
import { reconcileWholeHouseholdPurchases } from "./wholeHouseholdPurchases";
import { curveSegments, type CurveSegment } from "@/lib/market/producerMarket/curveSegments";

const FAIR_DUST_EPS = 1e-11;

import { sortFundedCountryBookRows } from "@/lib/market/producerMarket/fundedBookRules";
import type {
  SettleProducerMarketStageContext,
  RoutedPool,
} from "@/lib/market/producerMarket/rules";

export function settleProducerOrders(
  context: SettleProducerMarketStageContext
): ProducerMarketResult {
  const electricity = electricityMarketAdapter(context);
  if (electricity && context.input.ownSitesFirst)
    electricity.clear(
      context.orders.filter(
        (o) =>
          o.commodity === "energy" &&
          !o.supplierOfferId &&
          o.contractUnitPrice == null &&
          !o.quantityGroup &&
          !context.marketFirst.has(o.accountId)
      ),
      true
    );
  const clearFairGroup = (group: readonly PurchaseOrder[]): void => {
    type AcctBox = { id: string; cash: number; budget: number; floor: number };
    const acctById = new Map<string, AcctBox>();
    const uniqueAccts: AcctBox[] = [];
    const acctLimitById = new Map<string, number>();
    const spendLimitById = new Map<string, number>();
    const qtyLimitById = new Map<string, number>();
    let nextLimitIdx = group.length;
    const members = new Array<{
      order: PurchaseOrder;
      eligible: ReadonlySet<string> | null | undefined;
      quantityGroup:
        | {
            accountId: string;
            commodity: string;
            book: string;
            maximumUnits: number;
            countryId?: string;
            remaining: number;
          }
        | undefined;
      wanted: number;
      orderLimitIdx: number;
      acctLimitIdx: number;
      spendLimitIdx: number;
      qtyLimitIdx: number;
      acct: AcctBox;
      spendBox: { left: number } | undefined;
      orderResult: ProducerMarketResult["orders"][number];
      orderBudget: number;
      capAtOpen: number;
      capStamp: number;
    }>(group.length);

    const commodity = group[0].commodity;
    const book = group[0].book;
    const key = bookKey(commodity, book);
    const ownOwners = context.ownByBook.get(key);
    const hasOwnOwners = ownOwners !== undefined && ownOwners.size > 0;
    let maxMemberLimitPrice = -Infinity;
    let initialWanted = 0;
    for (let i = 0; i < group.length; i++) {
      const order = group[i];
      const quantityGroup = order.quantityGroup
        ? context.quantityGroups.get(order.quantityGroup.id)
        : undefined;
      const carriedOrder = context.carried.get(order.id);
      let wanted = carriedOrder
        ? carriedOrder.wanted
        : Math.min(order.units, quantityGroup?.remaining ?? order.units);
      if (hasOwnOwners && wanted > FAIR_DUST_EPS && ownOwners.has(order.accountId)) {
        const ownTake = (0, context.fillOwnStock)(order, wanted);
        const remWanted = wanted - ownTake;
        wanted = remWanted > FAIR_DUST_EPS ? remWanted : 0;
        if (quantityGroup && ownTake > 0)
          quantityGroup.remaining = Math.max(0, quantityGroup.remaining - ownTake);
      }

      let acct = acctById.get(order.accountId);
      if (!acct) {
        acct = {
          id: order.accountId,
          cash: context.cash.get(order.accountId)!,
          budget: context.budgets.get(order.accountId)!,
          floor: context.floors.get(order.accountId) ?? 0,
        };
        acctById.set(order.accountId, acct);
        uniqueAccts.push(acct);
      }
      let acctLimitIdx = acctLimitById.get(order.accountId);
      if (acctLimitIdx === undefined) {
        acctLimitIdx = nextLimitIdx++;
        acctLimitById.set(order.accountId, acctLimitIdx);
      }
      let spendLimitIdx = -1;
      let spendBox: { left: number } | undefined;
      if (order.spendGroup) {
        const sgId = order.spendGroup.id;
        spendBox = context.spendGroupBoxes.get(sgId);
        let idx = spendLimitById.get(sgId);
        if (idx === undefined) {
          idx = nextLimitIdx++;
          spendLimitById.set(sgId, idx);
        }
        spendLimitIdx = idx;
      }
      let qtyLimitIdx = -1;
      if (order.quantityGroup) {
        const qgId = order.quantityGroup.id;
        let idx = qtyLimitById.get(qgId);
        if (idx === undefined) {
          idx = nextLimitIdx++;
          qtyLimitById.set(qgId, idx);
        }
        qtyLimitIdx = idx;
      }
      members[i] = {
        order,
        eligible: eligibleSetOf(order),
        quantityGroup,
        wanted,
        orderLimitIdx: i,
        acctLimitIdx,
        spendLimitIdx,
        qtyLimitIdx,
        acct,
        spendBox,
        orderResult: context.orderResults.get(order.id)!,
        orderBudget: carriedOrder
          ? carriedOrder.orderBudget
          : (order.maximumSpend ?? Number.MAX_VALUE),
        capAtOpen: 0,
        capStamp: 0,
      };
      if (wanted > FAIR_DUST_EPS) {
        initialWanted += wanted;
        if (order.maximumUnitPrice > maxMemberLimitPrice)
          maxMemberLimitPrice = order.maximumUnitPrice;
      }
    }
    type Member = (typeof members)[number];
    if (!(initialWanted > FAIR_DUST_EPS)) return;
    let priceRow = context.prices.get(key);
    let priceRowInserted = priceRow !== undefined;
    if (!priceRow) {
      priceRow = { commodity, book, units: 0, value: 0, unitPrice: 0 };
    }
    const pairRouted =
      context.hasAnyRestrictions && members.some((m) => context.hasRestrictions(m.order));
    const routed = pairRouted || members.some((m) => m.eligible);
    // Reachability depends on route classes, not the number of plants sharing
    // each class. Reuse member cohorts across every supplier and price level.
    const classes: (ReadonlySet<string> | null | undefined)[] = [];
    const classOf = new Map<ReadonlySet<string> | null | undefined, number>();
    const membersByClass: Member[][] = [];
    for (let i = 0; i < members.length; i++) {
      const m = members[i];
      let ci = classOf.get(m.eligible);
      if (ci === undefined) {
        ci = classes.length;
        classes.push(m.eligible);
        classOf.set(m.eligible, ci);
        membersByClass.push([]);
      }
      membersByClass[ci].push(m);
    }
    const cohortMembers = new Map<string, Member[]>();
    const reachability = new Map<string, { key: string; live: Member[] }>();
    const reachable = (supplier: ProducerOffer) => {
      let result = reachability.get(supplier.id);
      if (!result) {
        const matchedClasses: number[] = [];
        for (let i = 0; i < classes.length; i++) {
          const set = classes[i];
          if (!set || set.has(supplier.id)) matchedClasses.push(i);
        }
        if (pairRouted) {
          const eligibleMembers: Member[] = [];
          const ids: string[] = [];
          for (let ci = 0; ci < matchedClasses.length; ci++) {
            const bucket = membersByClass[matchedClasses[ci]];
            for (let j = 0; j < bucket.length; j++) {
              const m = bucket[j];
              if (context.mayTrade(m.order, supplier)) {
                eligibleMembers.push(m);
                ids.push(m.order.id);
              }
            }
          }
          const cKey = ids.join(",");
          let live = cohortMembers.get(cKey);
          if (!live) {
            live = eligibleMembers;
            cohortMembers.set(cKey, live);
          }
          result = { key: cKey, live };
        } else {
          const cKey = matchedClasses.join(",");
          let live = cohortMembers.get(cKey);
          if (!live) {
            live = [];
            for (let ci = 0; ci < matchedClasses.length; ci++) {
              const bucket = membersByClass[matchedClasses[ci]];
              for (let j = 0; j < bucket.length; j++) live.push(bucket[j]);
            }
            cohortMembers.set(cKey, live);
          }
          result = { key: cKey, live };
        }
        reachability.set(supplier.id, result);
      }
      return result;
    };
    // With the seller preference curve on, the group first draws each
    // (price, preference) seller group by its curve share; the cheapest-first
    // levels then clear whatever the members could not take there (budgets and
    // limit prices differ per member, and routes limit who reaches whom).
    const pools = context.sortedPoolsByBook.get(key) ?? [];
    const curveFirst = context.input.demandCurve
      ? curveSegments({
          pools,
          offersByPool: context.offersByPool,
          remaining: context.remaining,
          wanted: initialWanted,
          maximumUnitPrice: maxMemberLimitPrice,
          budget: Number.MAX_VALUE,
          curve: context.input.demandCurve,
          ...(routed
            ? { reachable: (offer: ProducerOffer) => reachable(offer).live.length > 0 }
            : {}),
        })
      : null;
    const segments = [
      ...(curveFirst ?? []).map((segment) => ({
        price: segment.price,
        pool: segment.pool,
        curve: segment as CurveSegment | undefined,
      })),
      ...pools.map(([price, pool]) => ({ price, pool, curve: undefined })),
    ];

    // Pre-allocated flat buffers for zero-allocation pro-rata & shared-cap rounds.
    const segmentLimitIdx = nextLimitIdx;
    const totalLimitSlots = nextLimitIdx + 1;
    const limitTotals = new Float64Array(totalLimitSlots);
    const limitCaps = new Float64Array(totalLimitSlots);
    const limitStamp = new Int32Array(totalLimitSlots);
    const touchedLimits = new Int32Array(totalLimitSlots);
    const openIdx = new Int32Array(members.length);
    const liveCaps = new Float64Array(members.length);
    const liveBuf: Member[] = new Array(members.length);

    let propCap = Math.max(members.length, 64);
    let propMembers: Member[] = new Array(propCap);
    let propSuppliers: (readonly ProducerOffer[] | undefined)[] = new Array(propCap);
    let propRouted: (RoutedPool | undefined)[] = new Array(propCap);
    let propUnits = new Float64Array(propCap);
    let propShares = new Float64Array(propCap);
    const ensurePropCapacity = (needed: number) => {
      if (needed <= propCap) return;
      while (propCap < needed) propCap *= 2;
      const nextMembers = new Array<Member>(propCap);
      const nextSuppliers = new Array<readonly ProducerOffer[] | undefined>(propCap);
      const nextRouted = new Array<RoutedPool | undefined>(propCap);
      const nextUnits = new Float64Array(propCap);
      const nextShares = new Float64Array(propCap);
      for (let i = 0; i < propMembers.length; i++) {
        nextMembers[i] = propMembers[i];
        nextSuppliers[i] = propSuppliers[i];
        nextRouted[i] = propRouted[i];
      }
      nextUnits.set(propUnits);
      nextShares.set(propShares);
      propMembers = nextMembers;
      propSuppliers = nextSuppliers;
      propRouted = nextRouted;
      propUnits = nextUnits;
      propShares = nextShares;
    };

    let roundStamp = 0;
    let activeMembers: Member[] = members;

    for (let segIdx = 0; segIdx < segments.length; segIdx++) {
      const { price, pool, curve } = segments[segIdx];
      context.input.checkBudget?.();
      if (!(pool.total > FAIR_DUST_EPS)) continue;
      if (!curve && price > maxMemberLimitPrice) break;
      let anyEligibleAtPrice = false;
      let anyWantedLeft = false;
      for (let i = 0; i < activeMembers.length; i++) {
        const m = activeMembers[i];
        if (m.wanted > FAIR_DUST_EPS) {
          anyWantedLeft = true;
          if (price <= m.order.maximumUnitPrice) {
            anyEligibleAtPrice = true;
          }
        }
      }
      if (!anyWantedLeft) break;
      if (!anyEligibleAtPrice) continue;
      const invPrice = price > 0 ? 1 / price : 0;
      const capOf = (m: Member): number => {
        if (!(m.wanted > FAIR_DUST_EPS) || price > m.order.maximumUnitPrice) return 0;
        const units = m.quantityGroup ? Math.min(m.wanted, m.quantityGroup.remaining) : m.wanted;
        if (!(units > FAIR_DUST_EPS)) return 0;
        if (!(price > 0)) return units;
        const sb = m.spendBox ? m.spendBox.left : Number.MAX_VALUE;
        let budget = m.acct.budget;
        if (m.orderBudget < budget) budget = m.orderBudget;
        if (sb < budget) budget = sb;
        if (!(budget > 0)) return 0;
        const maxUnits = budget / price;
        const out = maxUnits < units ? maxUnits : units;
        return out > FAIR_DUST_EPS ? out : 0;
      };
      // Unrestricted books retain their lazy pooled path. With routes, propose
      // shares at each reachable supplier simultaneously, so the first buyer
      // cannot drain a supplier before another eligible buyer gets its share.
      // Sellers reachable by the same buyers are interchangeable at this price.
      // Group them once rather than retaining an order-by-supplier fill matrix.
      const cohorts = new Map<string, { suppliers: ProducerOffer[]; live: Member[] }>();
      if (routed) {
        const segOffers = curve ? curve.offers : (context.offersByPool.get(pool) ?? []);
        for (let i = 0; i < segOffers.length; i++) {
          const supplier = segOffers[i];
          const { key: cKey, live } = reachable(supplier);
          if (live.length === 0) continue;
          let cohort = cohorts.get(cKey);
          if (!cohort) {
            cohort = { suppliers: [], live };
            cohorts.set(cKey, cohort);
          }
          cohort.suppliers.push(supplier);
        }
      }
      const levels: {
        suppliers: readonly ProducerOffer[] | undefined;
        live: Member[];
        routedPool: RoutedPool | undefined;
      }[] = routed
        ? [...cohorts.values()].map((c) => ({
            suppliers: c.suppliers,
            live: c.live,
            routedPool: undefined,
          }))
        : [
            {
              suppliers: curve && !curve.wholePool ? curve.offers : undefined,
              live: activeMembers,
              routedPool: undefined,
            },
          ];
      // Within one price/reachability cohort every purchase draws the same
      // pro-rata seller mix. Use the existing lazy stock primitive instead of
      // walking every seller for every buyer. Flush once before another price
      // or group can observe this stock. Country totals share the same mix;
      // same-owner management values retain their individual site legs.
      let hasRoutedSuppliers = false;
      const EMPTY_INTERNAL = new Map<string, { offer: ProducerOffer; units: number }[]>();
      for (let li = 0; li < levels.length; li++) {
        const level = levels[li];
        const suppliers = level.suppliers;
        if (!suppliers && !context.tracked) continue;
        if (suppliers) hasRoutedSuppliers = true;
        const sellers = suppliers ?? context.offersByPool.get(pool) ?? [];
        const stock = suppliers ? new ProducerSupplyPool() : pool;
        const countries = context.tracked
          ? new Map<string | undefined, { offer: ProducerOffer; units: number }>()
          : undefined;
        const internal = context.tracked
          ? new Map<string, { offer: ProducerOffer; units: number }[]>()
          : EMPTY_INTERNAL;
        for (let si = 0; si < sellers.length; si++) {
          const offer = sellers[si];
          const units = context.remaining.get(offer.id);
          if (suppliers) stock.addUnchecked(offer.id, units);
          if (countries) {
            const row = countries.get(offer.countryId) ?? { offer, units: 0 };
            row.units += units;
            countries.set(offer.countryId, row);
          }
          if (context.tracked && units > 0 && (offer.internalUnitPrice ?? 0) > 0) {
            let owned = internal.get(offer.accountId);
            if (!owned) {
              owned = [];
              internal.set(offer.accountId, owned);
            }
            owned.push({ offer, units });
          }
        }
        level.routedPool = {
          stock,
          total: stock.total,
          countries: countries ? [...countries.values()] : [],
          internal,
        };
      }
      // A curve segment sells at most its curve share. Every proposal at this
      // level shares that cap, so routed cohorts split it the same way they
      // split a level's stock today.
      let segmentLeft = curve ? curve.units : Infinity;
      const hasSegmentLimit = curve !== undefined;
      const maxRounds = members.length + cohorts.size;
      for (let round = 0; round <= maxRounds; round++) {
        roundStamp++;
        const stamp = roundStamp;
        let propCount = 0;
        for (let li = 0; li < levels.length; li++) {
          const level = levels[li];
          const rp = level.routedPool;
          const poolAvail = level.suppliers ? rp!.stock.total : pool.total;
          const supply = poolAvail < segmentLeft ? poolAvail : segmentLeft;
          if (!(supply > FAIR_DUST_EPS)) continue;
          const candidates = level.live;
          let liveCount = 0;
          for (let ci = 0; ci < candidates.length; ci++) {
            const m = candidates[ci];
            if (!(m.wanted > FAIR_DUST_EPS)) continue;
            let cap: number;
            if (m.capStamp === stamp) {
              cap = m.capAtOpen;
            } else {
              cap = capOf(m);
              m.capAtOpen = cap;
              m.capStamp = stamp;
            }
            if (cap > 0) {
              liveBuf[liveCount] = m;
              liveCaps[liveCount] = cap;
              openIdx[liveCount] = liveCount;
              liveCount++;
            }
          }
          if (liveCount === 0) continue;
          ensurePropCapacity(propCount + liveCount);
          const base = propCount;
          for (let k = 0; k < liveCount; k++) {
            propMembers[base + k] = liveBuf[k];
            propSuppliers[base + k] = level.suppliers;
            propRouted[base + k] = rp;
            propUnits[base + k] = 0;
          }
          // Inline zero-allocation water-filling proRataShares matching publicFairShareRules.ts
          let left = supply;
          let openCount = liveCount;
          while (openCount > 0 && left > 0) {
            let weight = 0;
            for (let k = 0; k < openCount; k++) weight += liveBuf[openIdx[k]].wanted;
            let nextOpen = 0;
            let anyCapped = false;
            for (let k = 0; k < openCount; k++) {
              const idx = openIdx[k];
              const cap = liveCaps[idx];
              if ((left * liveBuf[idx].wanted) / weight >= cap) {
                propUnits[base + idx] = cap;
                left = Math.max(0, left - cap);
                anyCapped = true;
              } else {
                openIdx[nextOpen++] = idx;
              }
            }
            if (!anyCapped) {
              for (let k = 0; k < openCount; k++) {
                const idx = openIdx[k];
                propUnits[base + idx] = (left * liveBuf[idx].wanted) / weight;
              }
              break;
            }
            openCount = nextOpen;
          }
          propCount += liveCount;
        }
        if (propCount === 0) break;

        // Inline zero-allocation capSharedShares using dense limit indices.
        let touchedCount = 0;
        const addLimit = (idx: number, share: number, cap: number) => {
          if (limitStamp[idx] !== stamp) {
            limitStamp[idx] = stamp;
            limitTotals[idx] = share;
            limitCaps[idx] = cap;
            touchedLimits[touchedCount++] = idx;
          } else {
            limitTotals[idx] += share;
            if (cap < limitCaps[idx]) limitCaps[idx] = cap;
          }
        };
        for (let i = 0; i < propCount; i++) {
          const m = propMembers[i];
          const share = propUnits[i];
          addLimit(m.orderLimitIdx, share, m.capAtOpen);
          addLimit(m.acctLimitIdx, share, price > 0 ? m.acct.budget / price : Infinity);
          if (m.spendLimitIdx >= 0) {
            addLimit(
              m.spendLimitIdx,
              share,
              price > 0 ? (m.spendBox ? m.spendBox.left : 0) / price : Infinity
            );
          }
          if (m.qtyLimitIdx >= 0) {
            addLimit(m.qtyLimitIdx, share, m.quantityGroup!.remaining);
          }
          if (hasSegmentLimit) {
            addLimit(segmentLimitIdx, share, segmentLeft);
          }
        }
        let fits = true;
        for (let t = 0; t < touchedCount; t++) {
          const idx = touchedLimits[t];
          if (limitTotals[idx] > limitCaps[idx]) {
            fits = false;
            break;
          }
        }
        if (fits) {
          for (let i = 0; i < propCount; i++) propShares[i] = propUnits[i];
        } else {
          for (let i = 0; i < propCount; i++) {
            const m = propMembers[i];
            let scale = 1;
            let total = limitTotals[m.orderLimitIdx];
            if (total > 0) {
              const r = Math.max(0, limitCaps[m.orderLimitIdx]) / total;
              if (r < scale) scale = r;
            }
            total = limitTotals[m.acctLimitIdx];
            if (total > 0) {
              const r = Math.max(0, limitCaps[m.acctLimitIdx]) / total;
              if (r < scale) scale = r;
            }
            if (m.spendLimitIdx >= 0) {
              total = limitTotals[m.spendLimitIdx];
              if (total > 0) {
                const r = Math.max(0, limitCaps[m.spendLimitIdx]) / total;
                if (r < scale) scale = r;
              }
            }
            if (m.qtyLimitIdx >= 0) {
              total = limitTotals[m.qtyLimitIdx];
              if (total > 0) {
                const r = Math.max(0, limitCaps[m.qtyLimitIdx]) / total;
                if (r < scale) scale = r;
              }
            }
            if (hasSegmentLimit) {
              total = limitTotals[segmentLimitIdx];
              if (total > 0) {
                const r = Math.max(0, limitCaps[segmentLimitIdx]) / total;
                if (r < scale) scale = r;
              }
            }
            propShares[i] = propUnits[i] * scale;
          }
        }

        let short = false;
        let moved = 0;
        const canInlineUnrouted =
          levels.length === 1 &&
          !levels[0].suppliers &&
          !levels[0].routedPool &&
          !context.tracked &&
          context.input.omitReceiptFills === true;
        if (canInlineUnrouted) {
          for (let i = 0; i < propCount; i++) {
            const m = propMembers[i];
            if (m.order.wholeUnits) {
              const poolAvail = pool.total;
              const supply = poolAvail < segmentLeft ? poolAvail : segmentLeft;
              const cap = capOf(m);
              let take = propShares[i];
              if (cap < take) take = cap;
              if (supply < take) take = supply;
              if (take < propUnits[i] - 1e-9 * Math.max(1, propUnits[i])) short = true;
              if (!(take > FAIR_DUST_EPS)) continue;
              const amount = (0, context.buyFromPoolFair)(
                m.order,
                m.orderResult,
                m.acct,
                m.spendBox,
                price,
                pool,
                priceRow,
                take,
                undefined,
                supply,
                undefined
              );
              if (!priceRowInserted) {
                context.prices.set(key, priceRow);
                priceRowInserted = true;
              }
              moved += take;
              if (hasSegmentLimit) {
                const nextSeg = segmentLeft - take;
                segmentLeft = nextSeg > FAIR_DUST_EPS ? nextSeg : 0;
              }
              const nextWanted = m.wanted - take;
              m.wanted = nextWanted > FAIR_DUST_EPS ? nextWanted : 0;
              if (m.quantityGroup)
                m.quantityGroup.remaining = Math.max(0, m.quantityGroup.remaining - take);
              m.orderBudget = Math.max(0, m.orderBudget - amount);
              continue;
            }
            const units = propUnits[i];
            const poolAvail = pool.total;
            const supply = poolAvail < segmentLeft ? poolAvail : segmentLeft;
            const cap = capOf(m);
            let take = propShares[i];
            if (cap < take) take = cap;
            if (supply < take) take = supply;
            if (take < units - 1e-9 * Math.max(1, units)) short = true;
            if (!(take > FAIR_DUST_EPS)) continue;
            const amount = take * price;
            if (!Number.isFinite(amount)) throw new Error("Non-finite trade value");
            context.tradeCount += pool.activeCount;
            pool.take(take);
            m.acct.budget = Math.max(0, m.acct.budget - amount);
            if (m.spendBox && amount > 0) m.spendBox.left = Math.max(0, m.spendBox.left - amount);
            m.acct.cash = Math.max(m.acct.floor, m.acct.cash - amount);
            m.orderResult.deliveredUnits += take;
            m.orderResult.cost += amount;
            priceRow.units += take;
            priceRow.value += amount;
            priceRow.unitPrice = priceRow.value / priceRow.units;
            if (!priceRowInserted) {
              context.prices.set(key, priceRow);
              priceRowInserted = true;
            }
            moved += take;
            if (hasSegmentLimit) {
              const nextSeg = segmentLeft - take;
              segmentLeft = nextSeg > FAIR_DUST_EPS ? nextSeg : 0;
            }
            const nextWanted = m.wanted - take;
            m.wanted = nextWanted > FAIR_DUST_EPS ? nextWanted : 0;
            if (m.quantityGroup)
              m.quantityGroup.remaining = Math.max(0, m.quantityGroup.remaining - take);
            m.orderBudget = Math.max(0, m.orderBudget - amount);
          }
        } else {
          for (let i = 0; i < propCount; i++) {
            const m = propMembers[i];
            const suppliers = propSuppliers[i];
            const rp = propRouted[i];
            const units = propUnits[i];
            const poolAvail = suppliers ? rp!.stock.total : pool.total;
            const supply = poolAvail < segmentLeft ? poolAvail : segmentLeft;
            const cap = capOf(m);
            let take = propShares[i];
            if (cap < take) take = cap;
            if (supply < take) take = supply;
            if (take < units - 1e-9 * Math.max(1, units)) short = true;
            if (!(take > FAIR_DUST_EPS)) continue;
            const amount = (0, context.buyFromPoolFair)(
              m.order,
              m.orderResult,
              m.acct,
              m.spendBox,
              price,
              pool,
              priceRow,
              take,
              suppliers,
              supply,
              rp
            );
            if (!priceRowInserted) {
              context.prices.set(key, priceRow);
              priceRowInserted = true;
            }
            moved += take;
            if (hasSegmentLimit) {
              const nextSeg = segmentLeft - take;
              segmentLeft = nextSeg > FAIR_DUST_EPS ? nextSeg : 0;
            }
            const nextWanted = m.wanted - take;
            m.wanted = nextWanted > FAIR_DUST_EPS ? nextWanted : 0;
            if (m.quantityGroup)
              m.quantityGroup.remaining = Math.max(0, m.quantityGroup.remaining - take);
            m.orderBudget = Math.max(0, m.orderBudget - amount);
          }
        }
        if (!short || !(moved > FAIR_DUST_EPS)) break;
      }
      if (hasRoutedSuppliers) {
        // Flush buyer cash debits before crediting sellers in routedPools.
        for (let i = 0; i < uniqueAccts.length; i++) {
          const a = uniqueAccts[i];
          context.cash.set(a.id, a.cash);
        }
        for (let li = 0; li < levels.length; li++) {
          const suppliers = levels[li].suppliers;
          const lazy = levels[li].routedPool;
          if (!suppliers || !lazy) continue;
          for (let si = 0; si < suppliers.length; si++) {
            const units = lazy.stock.pooledSoldAt(si);
            if (!(units > 0)) continue;
            const offer = suppliers[si];
            context.remaining.set(
              offer.id,
              Math.min(context.remaining.get(offer.id), lazy.stock.remainingAt(si))
            );
            const seller = context.offerResults.get(offer.id)!;
            const amount = units * price;
            seller.soldUnits += units;
            seller.deliveredUnits += units;
            seller.revenue += amount;
            const nextCash = (0, context.credited)(offer.accountId, amount);
            context.cash.set(offer.accountId, nextCash);
            const buyerBox = acctById.get(offer.accountId);
            if (buyerBox) buyerBox.cash = nextCash;
          }
        }
      }
      // Compact activeMembers (and routed cohort member arrays) so exhausted members
      // are skipped on later levels.
      if (activeMembers.length > 0) {
        let alive = 0;
        for (let i = 0; i < activeMembers.length; i++) {
          if (activeMembers[i].wanted > FAIR_DUST_EPS && activeMembers[i].orderBudget > 0) alive++;
        }
        if (alive < activeMembers.length) {
          const compacted: Member[] = new Array(alive);
          let w = 0;
          for (let i = 0; i < activeMembers.length; i++) {
            const m = activeMembers[i];
            if (m.wanted > FAIR_DUST_EPS && m.orderBudget > 0) compacted[w++] = m;
          }
          activeMembers = compacted;
          if (routed && cohortMembers.size > 0) {
            for (const list of cohortMembers.values()) {
              let cw = 0;
              for (let j = 0; j < list.length; j++) {
                const m = list[j];
                if (m.wanted > FAIR_DUST_EPS && m.orderBudget > 0) list[cw++] = m;
              }
              list.length = cw;
            }
          }
        }
      }
      void invPrice;
    }

    // Flush cached account budgets and cash back to context Maps once on exit.
    for (let i = 0; i < uniqueAccts.length; i++) {
      const a = uniqueAccts[i];
      context.cash.set(a.id, a.cash);
      context.budgets.set(a.id, a.budget);
    }
  };
  // Phase 2: the ordinary book pass over every order at its residual target.
  const clearOrder = (order: PurchaseOrder): void => {
    context.input.checkBudget?.();
    const fairGroup = context.fairGroupOf.get(order);
    if (electricity && order.commodity === "energy") {
      if (!fairGroup || fairGroup[0] === order) electricity.clear(fairGroup ?? [order]);
      return;
    }
    if (fairGroup) {
      // The whole group clears at its first member's place in the queue.
      if (fairGroup[0] === order) clearFairGroup(fairGroup);
      return;
    }
    const quantityGroup = order.quantityGroup && context.quantityGroups.get(order.quantityGroup.id);
    const carriedOrder = context.carried.get(order.id);
    let wanted = carriedOrder
      ? carriedOrder.wanted
      : Math.min(order.units, quantityGroup?.remaining ?? order.units);
    let orderBudget = carriedOrder
      ? carriedOrder.orderBudget
      : (order.maximumSpend ?? Number.MAX_VALUE);
    const eligible = eligibleSetOf(order) ?? null;
    const key = bookKey(order.commodity, order.book);
    if (
      !eligible &&
      !order.supplierOfferId &&
      order.contractUnitPrice == null &&
      !context.hasRestrictions(order)
    ) {
      const ownTake = (0, context.fillOwnStock)(order, wanted);
      wanted = Math.max(0, wanted - ownTake);
      if (quantityGroup && ownTake > 0)
        quantityGroup.remaining = Math.max(0, quantityGroup.remaining - ownTake);
      const pools = context.sortedPoolsByBook.get(key) ?? [];
      const curve =
        context.input.demandCurve && wanted > 0
          ? curveSegments({
              pools,
              offersByPool: context.offersByPool,
              remaining: context.remaining,
              wanted,
              maximumUnitPrice: order.maximumUnitPrice,
              budget: Math.min(
                context.budgets.get(order.accountId)!,
                orderBudget,
                (0, context.groupBudget)(order)
              ),
              curve: context.input.demandCurve,
            })
          : null;
      if (curve) {
        for (const segment of curve) {
          const take = Math.min(segment.units, wanted);
          if (!(take > 0)) continue;
          const amount = segment.wholePool
            ? (0, context.buyFromPool)(order, segment.price, segment.pool, take)
            : (0, context.buyFromPool)(
                order,
                segment.price,
                segment.pool,
                take,
                segment.offers,
                segment.total
              );
          wanted = Math.max(0, wanted - take);
          if (quantityGroup) quantityGroup.remaining = Math.max(0, quantityGroup.remaining - take);
          orderBudget = Math.max(0, orderBudget - amount);
        }
        return;
      }
      for (const [price, pool] of pools) {
        if (!(wanted > 0) || price > order.maximumUnitPrice) break;
        const budget = Math.min(
          context.budgets.get(order.accountId)!,
          orderBudget,
          (0, context.groupBudget)(order)
        );
        const take = Math.min(wanted, pool.total, price > 0 ? budget / price : wanted);
        if (!(take > 0)) continue;
        const amount = (0, context.buyFromPool)(order, price, pool, take);
        wanted = Math.max(0, wanted - take);
        if (quantityGroup) quantityGroup.remaining = Math.max(0, quantityGroup.remaining - take);
        orderBudget = Math.max(0, orderBudget - amount);
      }
      return;
    }
    if (!order.supplierOfferId && order.contractUnitPrice == null) {
      const ownTake = (0, context.fillOwnStock)(order, wanted);
      wanted = Math.max(0, wanted - ownTake);
      if (quantityGroup && ownTake > 0)
        quantityGroup.remaining = Math.max(0, quantityGroup.remaining - ownTake);
      if (!(wanted > 0)) return;
      const pools = context.sortedPoolsByBook.get(key) ?? [];
      for (let pi = 0; pi < pools.length; pi++) {
        const [price, pool] = pools[pi];
        if (!(wanted > 0) || price > order.maximumUnitPrice) break;
        if (!(pool.total > 0)) continue;
        const poolOffers = context.offersByPool.get(pool) ?? [];
        const group: ProducerOffer[] = [];
        let total = 0;
        for (let oi = 0; oi < poolOffers.length; oi++) {
          const offer = poolOffers[oi];
          if (offer.accountId === order.accountId) continue;
          if (!context.mayTrade(order, offer)) continue;
          if (eligible && !eligible.has(offer.id)) continue;
          const avail = context.remaining.get(offer.id)!;
          if (!(avail > 0)) continue;
          group.push(offer);
          total += avail;
        }
        if (!(total > 0)) continue;
        const budget = Math.min(
          context.budgets.get(order.accountId)!,
          orderBudget,
          (0, context.groupBudget)(order)
        );
        const take = Math.min(wanted, total, price === 0 ? wanted : budget / price);
        if (!(take > 0)) continue;
        const fill = context.fillsWithCountries(
          order,
          {
            orderId: order.id,
            kind: "sale",
            unitPrice: price,
            units: take,
          },
          group
        );
        context.fills.push(fill);
        if (order.wholeUnits) {
          context.wholePurchases.record(order, fill, () =>
            directSupplyShares(group, context.remaining.get, total)
          );
        }
        for (let gi = 0; gi < group.length; gi++) {
          const offer = group[gi];
          const available = context.remaining.get(offer.id)!;
          const units = Math.min(available, (take / total) * available);
          if (!(units > 0)) continue;
          (0, context.recordDelivery)(offer, order, units);
          const amount = units * price;
          if (!Number.isFinite(amount)) throw new Error("Non-finite trade value");
          context.tradeCount++;
          const observed = context.prices.get(key) ?? {
            commodity: order.commodity,
            book: order.book,
            units: 0,
            value: 0,
            unitPrice: 0,
          };
          observed.units += units;
          observed.value += amount;
          observed.unitPrice = observed.value / observed.units;
          context.prices.set(key, observed);
          wanted = Math.max(0, wanted - units);
          if (quantityGroup) quantityGroup.remaining = Math.max(0, quantityGroup.remaining - units);
          context.remaining.set(offer.id, Math.max(0, available - units));
          orderBudget = Math.max(0, orderBudget - amount);
          context.budgets.set(
            order.accountId,
            Math.max(0, context.budgets.get(order.accountId)! - amount)
          );
          (0, context.spendFromGroup)(order, amount);
          (0, context.debit)(order.accountId, amount);
          context.cash.set(offer.accountId, (0, context.credited)(offer.accountId, amount));
          const buyer = context.orderResults.get(order.id)!;
          buyer.deliveredUnits += units;
          buyer.cost += amount;
          const seller = context.offerResults.get(offer.id)!;
          seller.soldUnits += units;
          seller.deliveredUnits += units;
          seller.revenue += amount;
        }
      }
      return;
    }
    const rows = (context.byBook.get(key) ?? []).filter(
      (offer) =>
        (offer.accountId === order.accountId ||
          (order.contractUnitPrice ?? offer.unitPrice) <= order.maximumUnitPrice) &&
        (!order.supplierOfferId || order.supplierOfferId === offer.id) &&
        context.mayTrade(order, offer) &&
        (!eligible || eligible.has(offer.id))
    );
    const tiers = new Map<number, ProducerOffer[]>();
    for (const offer of rows) {
      const price =
        offer.accountId === order.accountId ? 0 : (order.contractUnitPrice ?? offer.unitPrice);
      const tier = tiers.get(price) ?? [];
      tier.push(offer);
      tiers.set(price, tier);
    }
    for (const [, tier] of [...tiers].sort(([a], [b]) => a - b)) {
      // At an identical price, using owned stock needs no outside financing.
      // Outside suppliers at that price split the remaining purchase pro rata.
      for (const internal of [true, false]) {
        const group = tier.filter((o) => (o.accountId === order.accountId) === internal);
        const total = group.reduce((n, o) => n + context.remaining.get(o.id)!, 0);
        const price = order.contractUnitPrice ?? group[0]?.unitPrice ?? 0;
        const budget = Math.min(
          context.budgets.get(order.accountId)!,
          orderBudget,
          (0, context.groupBudget)(order)
        );
        const take = Math.min(wanted, total, internal || price === 0 ? wanted : budget / price);
        if (!(take > 0) || !(total > 0)) continue;
        const fill = context.fillsWithCountries(
          order,
          {
            orderId: order.id,
            kind: internal ? "internalTransfer" : "sale",
            unitPrice: internal ? 0 : price,
            units: take,
          },
          group
        );
        context.fills.push(fill);
        if (!internal && order.wholeUnits) {
          context.wholePurchases.record(order, fill, () =>
            directSupplyShares(group, context.remaining.get, total)
          );
        }
        for (const offer of group) {
          const available = context.remaining.get(offer.id)!;
          const units = Math.min(available, (take / total) * available);
          if (!(units > 0)) continue;
          (0, context.recordDelivery)(offer, order, units);
          // Moving owned goods between sites is a physical transfer. It cannot
          // create a sale, an acquisition asset or profit for the corporation.
          const unitPrice = internal ? 0 : price;
          const amount = units * unitPrice;
          if (!Number.isFinite(amount)) throw new Error("Non-finite trade value");
          context.tradeCount++;
          if (!internal) {
            const key = bookKey(order.commodity, order.book);
            const observed = context.prices.get(key) ?? {
              commodity: order.commodity,
              book: order.book,
              units: 0,
              value: 0,
              unitPrice: 0,
            };
            observed.units += units;
            observed.value += amount;
            observed.unitPrice = observed.value / observed.units;
            context.prices.set(key, observed);
          }
          wanted = Math.max(0, wanted - units);
          if (quantityGroup) quantityGroup.remaining = Math.max(0, quantityGroup.remaining - units);
          context.remaining.set(offer.id, Math.max(0, available - units));
          if (!internal) {
            orderBudget = Math.max(0, orderBudget - amount);
            context.budgets.set(
              order.accountId,
              Math.max(0, context.budgets.get(order.accountId)! - amount)
            );
            (0, context.spendFromGroup)(order, amount);
            (0, context.debit)(order.accountId, amount);
            context.cash.set(offer.accountId, (0, context.credited)(offer.accountId, amount));
          }
          const buyer = context.orderResults.get(order.id)!;
          buyer.deliveredUnits += units;
          buyer.cost += amount;
          const seller = context.offerResults.get(offer.id)!;
          if (internal) {
            seller.internalDeliveredUnits += units;
            (0, context.recordInternal)(offer, order, units);
            buyer.internalDeliveredUnits = (buyer.internalDeliveredUnits ?? 0) + units;
          } else seller.soldUnits += units;
          seller.deliveredUnits += units;
          seller.revenue += amount;
        }
      }
      if (!(wanted > 0)) break;
    }
  };
  // Market-first companies buy last, so outside buyers clear their output first.
  // A site that opted to sell outside first defers its company's orders the same way.
  const outsideFirstAccounts = new Set(
    context.input.ownSitesFirst
      ? context.input.offers
          .filter((offer) => offer.sellOutsideFirst)
          .map((offer) => offer.accountId)
      : []
  );
  const isDeferredStateFreight = (order: PurchaseOrder): boolean =>
    Boolean(
      order.stateFirstAfterHigherPriority &&
      order.commodity === "freight" &&
      order.stateId &&
      !order.afterMarket
    );
  const runStateFreightPass = (orders: readonly PurchaseOrder[]): void => {
    for (const freightOrder of orders) {
      const quantityGroup =
        freightOrder.quantityGroup && context.quantityGroups.get(freightOrder.quantityGroup.id);
      const prior = context.carried.get(freightOrder.id);
      const wanted = prior
        ? prior.wanted
        : Math.min(freightOrder.units, quantityGroup?.remaining ?? freightOrder.units);
      context.carried.set(
        freightOrder.id,
        context.fillStateFreight(
          freightOrder,
          wanted,
          prior?.orderBudget ?? freightOrder.maximumSpend ?? Number.MAX_VALUE
        )
      );
    }
  };
  const deferredFreightByPriority = new Map<number, PurchaseOrder[]>();
  for (const order of context.orders) {
    if (isDeferredStateFreight(order)) {
      const p = order.priority ?? 0;
      const list = deferredFreightByPriority.get(p) ?? [];
      list.push(order);
      deferredFreightByPriority.set(p, list);
    }
  }
  const ranDeferredFreightPriority = new Set<number>();
  const deferred: PurchaseOrder[] = [];
  let maxDeferredFreightPriority = -Infinity;
  const waitingStateFreightByPriority = new Map<number, PurchaseOrder[]>();
  const afterMarket: PurchaseOrder[] = [];
  for (const order of context.orders) {
    if (order.afterMarket) {
      afterMarket.push(order);
      continue;
    }
    if (deferredFreightByPriority.size > 0) {
      const p = order.priority ?? 0;
      const waitForDeferredFactory = maxDeferredFreightPriority > p;
      if (
        !waitForDeferredFactory &&
        deferredFreightByPriority.has(p) &&
        !ranDeferredFreightPriority.has(p)
      ) {
        ranDeferredFreightPriority.add(p);
        runStateFreightPass(deferredFreightByPriority.get(p)!);
      }
      if (waitForDeferredFactory && isDeferredStateFreight(order)) {
        const list = waitingStateFreightByPriority.get(p) ?? [];
        list.push(order);
        waitingStateFreightByPriority.set(p, list);
        continue;
      }
    }
    if (context.marketFirst.has(order.accountId) || outsideFirstAccounts.has(order.accountId)) {
      deferred.push(order);
      if (order.commodity === "freight") {
        const p = order.priority ?? 0;
        if (p > maxDeferredFreightPriority) maxDeferredFreightPriority = p;
      }
    } else clearOrder(order);
  }
  // Clear deferred orders and any stateFirstAfterHigherPriority freight orders
  // waiting on higher-priority deferred freight (e.g. market-first or
  // sell-outside-first factories at priority 1) in strict priority order so
  // lower-priority transit never takes freight ahead of deferred factories.
  if (waitingStateFreightByPriority.size === 0) {
    for (const order of deferred) clearOrder(order);
  } else {
    const waitingPriorities = [...waitingStateFreightByPriority.keys()].sort((a, b) => b - a);
    let deferredIndex = 0;
    for (const p of waitingPriorities) {
      while (deferredIndex < deferred.length && (deferred[deferredIndex].priority ?? 0) > p) {
        clearOrder(deferred[deferredIndex++]);
      }
      const waiting = waitingStateFreightByPriority.get(p)!;
      if (!ranDeferredFreightPriority.has(p)) {
        ranDeferredFreightPriority.add(p);
        runStateFreightPass(waiting);
      }
      for (const order of waiting) {
        if (context.marketFirst.has(order.accountId) || outsideFirstAccounts.has(order.accountId))
          deferred.push(order);
        else clearOrder(order);
      }
    }
    while (deferredIndex < deferred.length) {
      clearOrder(deferred[deferredIndex++]);
    }
  }
  // Spill pass: after every order has cleared its own book, what a buyer still
  // wants is offered to leftover supply in its neighbouring states' books.
  for (const order of context.orders) {
    if (electricity && order.commodity === "energy") continue;
    if (order.afterMarket || !order.spillBooks?.length) continue;
    if (order.supplierOfferId || order.contractUnitPrice != null) continue;
    if (order.quantityGroup || order.eligibleOfferIds) continue;
    let wanted = order.units - (context.orderResults.get(order.id)?.deliveredUnits ?? 0);
    let orderBudget = Math.max(
      0,
      (order.maximumSpend ?? Number.MAX_VALUE) - (context.orderResults.get(order.id)?.cost ?? 0)
    );
    for (const spillBook of order.spillBooks) {
      if (!(wanted > 0)) break;
      const byPrice = new Map<number, ProducerOffer[]>();
      for (const offer of context.byBook.get(bookKey(order.commodity, spillBook)) ?? []) {
        if (offer.countryId !== order.countryId) continue;
        const level = byPrice.get(offer.unitPrice) ?? [];
        level.push(offer);
        byPrice.set(offer.unitPrice, level);
      }
      if (byPrice.size === 0) continue;
      ({ wanted, orderBudget } = context.fillLocalOffers(order, wanted, orderBudget, byPrice, {
        spillBook,
      }));
    }
  }
  // Wider-economy seller: what an order still wants after every pass above may
  // come from its fallback offers, which sit on their own book, so a real
  // seller always sells first.
  const fallbackOffers = new Map<string, ProducerOffer>();
  {
    const wanted = new Set<string>();
    for (const order of context.orders)
      for (const id of order.fallbackOfferIds ?? []) wanted.add(id);
    if (wanted.size > 0)
      for (const offer of context.input.offers)
        if (wanted.has(offer.id)) fallbackOffers.set(offer.id, offer);
  }
  // Buyers in the seller's own country come first; export orders (a
  // background country's imports) take what is left in a second pass.
  const fallbackPass = (home: boolean) => {
    for (const order of fallbackOffers.size > 0 ? context.orders : []) {
      if (order.afterMarket || !order.fallbackOfferIds?.length) continue;
      if (electricity && order.commodity === "energy") continue;
      const settled = context.orderResults.get(order.id)!;
      const quantityGroup =
        order.quantityGroup && context.quantityGroups.get(order.quantityGroup.id);
      const wanted = Math.min(
        order.units - settled.deliveredUnits,
        quantityGroup ? quantityGroup.remaining : Number.MAX_VALUE
      );
      // Rounding dust left on a filled order is not demand.
      if (!(wanted > 1e-9 * Math.max(1, order.units))) continue;
      const byPrice = new Map<number, ProducerOffer[]>();
      let book: string | undefined;
      for (const id of order.fallbackOfferIds) {
        const offer = fallbackOffers.get(id);
        if (!offer || offer.commodity !== order.commodity) continue;
        if ((offer.countryId === order.countryId) !== home) continue;
        book ??= offer.book;
        if (offer.book !== book) continue;
        const level = byPrice.get(offer.unitPrice) ?? [];
        level.push(offer);
        byPrice.set(offer.unitPrice, level);
      }
      if (!book) continue;
      const spendLeft = Math.max(0, (order.maximumSpend ?? Number.MAX_VALUE) - settled.cost);
      context.fillLocalOffers(
        order,
        wanted,
        order.fallbackCashOnly
          ? Math.min(spendLeft, Math.max(0, context.cash.get(order.accountId) ?? 0))
          : spendLeft,
        byPrice,
        { spillBook: book }
      );
    }
  };
  fallbackPass(true);
  fallbackPass(false);
  // After-market orders take only what every other buyer left.
  for (const order of afterMarket) clearOrder(order);
  for (const offer of context.input.offers) {
    if (!context.poolByOffer.get(offer.id)!.hasPooledSales) continue;
    const seller = context.offerResults.get(offer.id)!;
    const units = context.poolByOffer.get(offer.id)!.pooledSold(offer.id);
    const amount = units * offer.unitPrice;
    seller.soldUnits += units;
    seller.deliveredUnits += units;
    seller.revenue += amount;
    context.cash.set(offer.accountId, (0, context.credited)(offer.accountId, amount));
  }
  const tradeReceipt: ProducerTradeReceipt = {
    turn: context.input.turn,
    offers: context.input.offers,
    orders: context.input.orders,
    ...(context.input.blockedAccountPairs?.size
      ? {
          blockedAccountPairs: [...context.input.blockedAccountPairs].map(
            ([account, blocked]) => [account, [...blocked]] as const
          ),
        }
      : {}),
    ...(context.input.blockedAccountPairs?.size &&
    context.input.electricityNetwork?.mode === "enforced"
      ? { pairRestrictionExemptCommodities: ["energy"] }
      : {}),
    fills: context.fills,
    tradeCount: context.tradeCount,
  };
  const electricitySummary = electricity?.summary();
  reconcileWholeHouseholdPurchases(context, tradeReceipt, electricitySummary);
  if (context.tracked) {
    for (const order of context.input.orders) {
      const row = (0, context.regionalBookRow)(order);
      if (!row) continue;
      const delivered = context.orderResults.get(order.id)?.deliveredUnits ?? 0;
      row.filled += delivered;
      if (order.demandStep && order.demandStep > 0) row.funded += delivered;
    }
    for (const [key, units] of context.deliveredAcross) {
      const [seller, buyer, commodity] = key.split("\0");
      (0, context.countryBookRow)(buyer, commodity).imports += units;
      (0, context.countryBookRow)(seller, commodity).exports += units;
    }
    for (const order of context.input.orders) {
      if (!(order.demandStep && order.demandStep > 0) || !order.countryId) continue;
      const bought = context.orderResults.get(order.id)?.deliveredUnits ?? 0;
      if (!(bought > 0)) continue;
      // What a lower step bought was asked for, paid for and received, so it
      // joins demand, requested and funded alike.
      const row = (0, context.countryBookRow)(order.countryId, order.commodity);
      row.demand += bought;
      row.requested = (row.requested ?? 0) + bought;
      row.funded = (row.funded ?? 0) + bought;
    }
  }
  const sortByIdIfNeeded = <T extends { id: string }>(arr: T[]): T[] => {
    for (let i = 1; i < arr.length; i++) {
      if (compareId(arr[i - 1].id, arr[i].id) > 0) {
        return arr.sort((a, b) => compareId(a.id, b.id));
      }
    }
    return arr;
  };
  const outAccounts: ProducerMarketResult["accounts"] = [];
  for (const [id, value] of context.cash) outAccounts.push({ id, cash: value });
  return {
    ...(electricitySummary ? { electricity: electricitySummary } : {}),
    accounts: sortByIdIfNeeded(outAccounts),
    tradeReceipt,
    offers: sortByIdIfNeeded([...context.offerResults.values()]),
    orders: sortByIdIfNeeded([...context.orderResults.values()]),
    ...(context.internalDeliveries
      ? {
          internalDeliveries: [...context.internalDeliveries.values()].sort(
            (a, b) => compareId(a.offerId, b.offerId) || compareId(a.orderId, b.orderId)
          ),
        }
      : {}),
    prices: [...context.prices.values()].sort((a, b) =>
      compareId(bookKey(a.commodity, a.book), bookKey(b.commodity, b.book))
    ),
    ...(context.tracked
      ? {
          countryBooks: sortFundedCountryBookRows(
            (0, context.filledByCountry)(
              context.input.orders,
              context.orderResults,
              context.countryBookRow,
              context.countryBookRows
            )
          ),
          ...(context.regionalBookRows.size > 0
            ? {
                regionalBooks: [...context.regionalBookRows.values()].sort(
                  (a, b) => compareId(a.stateId, b.stateId) || compareId(a.commodity, b.commodity)
                ),
              }
            : {}),
        }
      : {}),
  };
}
