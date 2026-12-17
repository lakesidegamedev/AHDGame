use super::{
    BinFill, BinMarket, BinPool, StaticTopology, SupplierShares, NONE, OF_HAS_MAX_SPEND,
    OF_WHOLE_UNITS,
};

#[derive(Clone, Copy)]
pub(super) enum FairResource {
    Lane,
    Order,
    Account,
    Quantity,
    Spend,
}

#[derive(Default)]
pub(super) struct FairGenerations {
    resources: [Vec<WatchedResource>; 5],
    sections: Vec<SectionGeneration>,
    run: u64,
    active: bool,
}

#[derive(Default)]
struct WatchedResource {
    sections: Vec<usize>,
    touched: u64,
}

#[derive(Default)]
struct SectionGeneration {
    patched: u64,
    previous: u64,
    touched: u64,
}

impl FairGenerations {
    pub(super) fn new(market: &BinMarket, regions: &LaneRegions) -> Self {
        let mut state = Self {
            resources: [
                market.num_lanes,
                market.num_orders,
                market.num_accounts,
                market.qty_group_rem.len(),
                market.spend_group_rem.len(),
            ]
            .map(|size| (0..size).map(|_| WatchedResource::default()).collect()),
            sections: (0..regions.fair.len())
                .map(|_| SectionGeneration::default())
                .collect(),
            ..Self::default()
        };
        for (index, fair) in regions.fair.iter().enumerate() {
            if let Some(fair) = fair {
                let section = &fair.section;
                for (resource, members) in [
                    (FairResource::Lane, &section.lanes),
                    (FairResource::Order, &section.orders),
                    (FairResource::Account, &section.accounts),
                    (FairResource::Quantity, &section.quantity_groups),
                    (FairResource::Spend, &section.spend_groups),
                ] {
                    for &member in members {
                        state.resources[resource as usize][member]
                            .sections
                            .push(index);
                    }
                }
            }
        }
        state
    }

    // Count affected sections once per pass, even if thousands of
    // order, budget and supply edits hit the same section.
    pub(super) fn majority_patched(&mut self) -> bool {
        let mut changed = 0;
        for section in &mut self.sections {
            if section.previous != section.patched {
                changed += 1;
                section.previous = section.patched;
            }
        }
        changed > self.sections.len() / 2
    }

    pub(super) fn begin(&mut self, active: bool) {
        self.run = self.run.checked_add(1).unwrap();
        self.active = active;
    }

    pub(super) fn patch(&mut self, resource: FairResource, member: usize) {
        for &section in &self.resources[resource as usize][member].sections {
            let generation = &mut self.sections[section].patched;
            *generation = generation.checked_add(1).unwrap();
        }
    }

    #[inline]
    pub(super) fn touch(&mut self, resource: FairResource, member: usize) {
        if self.active {
            let watched = &mut self.resources[resource as usize][member];
            if watched.touched != self.run {
                watched.touched = self.run;
                for &section in &watched.sections {
                    self.sections[section].touched = self.run;
                }
            }
        }
    }

    fn pristine(&self, section: usize) -> Option<u64> {
        let state = &self.sections[section];
        (state.touched != self.run).then_some(state.patched)
    }
}

#[derive(Default)]
struct Region {
    lanes: Vec<usize>,
    accounts: Vec<usize>,
    orders: Vec<usize>,
    offers: Vec<usize>,
    quantity_groups: Vec<usize>,
    spend_groups: Vec<usize>,
    has_whole_orders: bool,
    has_fallback: bool,
}

pub(super) struct LaneRegions {
    regions: Vec<Region>,
    fair: Vec<Option<FairSection>>,
    pub(super) order_region: Vec<usize>,
    pub(super) lane_region: Vec<usize>,
    pub(super) quantity_region: Vec<usize>,
    pub(super) spend_region: Vec<usize>,
}

fn join(parents: &mut [usize], lhs: usize, rhs: usize) {
    let a = root(parents, lhs);
    let b = root(parents, rhs);
    if a != b {
        parents[b] = a;
    }
}

fn root(parents: &mut [usize], mut lane: usize) -> usize {
    while parents[lane] != lane {
        parents[lane] = parents[parents[lane]];
        lane = parents[lane];
    }
    lane
}

fn join_resource(parents: &mut [usize], owners: &mut [usize], index: usize, lane: usize) {
    if owners[index] == usize::MAX {
        owners[index] = lane;
    } else {
        join(parents, lane, owners[index]);
    }
}

impl LaneRegions {
    #[cfg(feature = "parallel")]
    pub(super) fn count(&self) -> usize {
        self.regions.len()
    }

    #[cfg(feature = "parallel")]
    pub(super) fn caches_fair_group(&self, group: usize, whole_enabled: bool) -> bool {
        self.fair[group]
            .as_ref()
            .is_some_and(|fair| !fair.require_whole || whole_enabled)
    }

    pub(super) fn has_independent_regions(&self) -> bool {
        self.regions.len() > 1
    }
    pub(super) fn new(market: &BinMarket, topology: &StaticTopology) -> Self {
        let mut parents: Vec<usize> = (0..market.num_lanes).collect();
        let mut accounts = vec![usize::MAX; market.num_accounts];
        let mut quantity_region = vec![usize::MAX; market.qty_group_rem.len()];
        let mut spend_region = vec![usize::MAX; market.spend_group_rem.len()];
        let mut lane_accounts = vec![Vec::new(); market.num_lanes];

        // Cash, opening budgets, and group limits are shared across phases. Combine
        // lanes that can observe each other's writes, including indirect supply routes.
        for (&lane, &acct) in market.offer_lane.iter().zip(&market.offer_acct) {
            lane_accounts[lane as usize].push(acct as usize);
        }
        let mut fallback_lanes = vec![None; topology.fallback_levels.len()];
        for oi in 0..market.num_orders {
            let lane = market.order_lane[oi] as usize;
            lane_accounts[lane].push(market.order_acct[oi] as usize);
            let qty = market.order_qty_group[oi];
            let spend = market.order_spend_group[oi];
            if qty != NONE {
                join_resource(&mut parents, &mut quantity_region, qty as usize, lane);
            }
            if spend != NONE {
                join_resource(&mut parents, &mut spend_region, spend as usize, lane);
            }

            let supplier = market.order_supplier[oi] as usize;
            if let Some(&other) = market.offer_lane.get(supplier) {
                join(&mut parents, lane, other as usize);
            }
            let start = market.order_spill_start[oi] as usize;
            for &book in market
                .spill_books
                .iter()
                .skip(start)
                .take(market.order_spill_len[oi] as usize)
            {
                if let Some(&other) = market.lane_by_comm_book.get(&(market.order_comm[oi], book)) {
                    join(&mut parents, lane, other as usize);
                }
            }
            for id in [topology.fallback_home[oi], topology.fallback_export[oi]] {
                if id == NONE {
                    continue;
                }
                let lanes = fallback_lanes[id as usize].get_or_insert_with(|| {
                    let mut lanes = Vec::new();
                    if let Some((_, book)) = &topology.fallback_levels[id as usize] {
                        for (_, offers) in &book.levels {
                            lanes.extend(
                                offers
                                    .iter()
                                    .map(|&offer| market.offer_lane[offer as usize]),
                            );
                        }
                    }
                    sort_unique(&mut lanes);
                    lanes
                });
                for &other in lanes.iter() {
                    join(&mut parents, lane, other as usize);
                }
            }
        }
        for (lane, members) in lane_accounts.iter_mut().enumerate() {
            members.sort_unstable();
            members.dedup();
            for &acct in members.iter() {
                join_resource(&mut parents, &mut accounts, acct, lane);
            }
        }

        let mut regions = Vec::<Region>::new();
        let mut root_region = vec![usize::MAX; market.num_lanes];
        let lane_region: Vec<usize> = (0..market.num_lanes)
            .map(|lane| {
                let root = root(&mut parents, lane);
                if root_region[root] == usize::MAX {
                    root_region[root] = regions.len();
                    regions.push(Region::default());
                }
                let index = root_region[root];
                regions[index].lanes.push(lane);
                index
            })
            .collect();
        for (acct, lane) in accounts.into_iter().enumerate() {
            if lane != usize::MAX {
                regions[lane_region[lane]].accounts.push(acct);
            }
        }
        for (offer, &lane) in market.offer_lane.iter().enumerate() {
            regions[lane_region[lane as usize]].offers.push(offer);
        }
        let order_region = market
            .order_lane
            .iter()
            .enumerate()
            .map(|(order, &lane)| {
                let index = lane_region[lane as usize];
                let region = &mut regions[index];
                region.orders.push(order);
                region.has_whole_orders |= market.order_flags[order] & OF_WHOLE_UNITS != 0;
                region.has_fallback |= market.order_fb_len[order] != 0;
                index
            })
            .collect();

        for (group, lane) in quantity_region.iter_mut().enumerate() {
            if *lane != usize::MAX {
                *lane = lane_region[*lane];
                regions[*lane].quantity_groups.push(group);
            }
        }
        for (group, lane) in spend_region.iter_mut().enumerate() {
            if *lane != usize::MAX {
                *lane = lane_region[*lane];
                regions[*lane].spend_groups.push(group);
            }
        }

        let fair = topology
            .fair_groups
            .iter()
            .map(|group| {
                let lane = market.order_lane[group.orders[0] as usize] as usize;
                let offers = &market.lane_offers_sorted[lane];
                let require_whole = !group.routed && !market.has_demand_curve;
                let has_whole_orders = group
                    .orders
                    .iter()
                    .any(|&order| market.order_flags[order as usize] & OF_WHOLE_UNITS != 0);
                if group.orders.len() < 4 || offers.is_empty() || require_whole && !has_whole_orders
                {
                    return None;
                }
                let mut section = Region {
                    lanes: vec![lane],
                    orders: group.orders.iter().map(|&order| order as usize).collect(),
                    offers: offers.iter().map(|&offer| offer as usize).collect(),
                    has_whole_orders,
                    ..Region::default()
                };
                let mut buyers = Vec::new();
                for &order in &section.orders {
                    buyers.push((market.order_acct[order] as usize, order));
                    let qty = market.order_qty_group[order];
                    let spend = market.order_spend_group[order];
                    if qty != NONE {
                        section.quantity_groups.push(qty as usize);
                    }
                    if spend != NONE {
                        section.spend_groups.push(spend as usize);
                    }
                }
                buyers.sort_unstable();
                let buyers: Vec<_> = buyers
                    .chunk_by(|a, b| a.0 == b.0)
                    .map(|orders| {
                        (
                            orders[0].0,
                            orders.iter().map(|&(_, order)| order).collect(),
                        )
                    })
                    .collect();
                section.accounts = buyers.iter().map(|(account, _)| *account).collect();
                sort_unique(&mut section.quantity_groups);
                sort_unique(&mut section.spend_groups);
                Some(FairSection {
                    section,
                    buyers,
                    require_whole,
                })
            })
            .collect();

        Self {
            regions,
            fair,
            order_region,
            lane_region,
            quantity_region,
            spend_region,
        }
    }
}

fn sort_unique<T: Ord>(items: &mut Vec<T>) {
    items.sort_unstable();
    items.dedup();
}

struct CachedRegion {
    opening: Vec<[u64; 2]>,
    state: RegionState,
}

struct RegionState {
    accounts: Vec<[f64; 2]>,
    orders: Vec<OrderState>,
    offers: Vec<[f64; 5]>,
    quantity_groups: Vec<f64>,
    spend_groups: Vec<f64>,
    pools: Vec<PoolState>,
    trades: u64,
}

struct OrderState {
    results: [f64; 4],
    carried: bool,
    wanted: f64,
    budget: f64,
}

struct PoolState {
    lane: usize,
    level: usize,
    pool: BinPool,
    accrued: Vec<f64>,
}

#[derive(Default)]
pub(super) struct LaneCache {
    entries: Vec<Option<CachedRegion>>,
    pub(super) fair: FairCache,
    pub(super) hits: Vec<bool>,
    eligible: Vec<bool>,
}

impl LaneCache {
    pub(super) fn invalidate(&mut self, region: usize) {
        if let Some(entry) = self.entries.get_mut(region) {
            *entry = None;
        }
    }

    pub(super) fn begin(
        &mut self,
        topology: &LaneRegions,
        cash: &[f64],
        credit: &[f64],
        whole: bool,
        seeded: bool,
    ) {
        self.fair.entries.resize_with(topology.fair.len(), || None);
        self.entries.resize_with(topology.regions.len(), || None);
        self.hits.resize(topology.regions.len(), false);
        self.eligible.resize(topology.regions.len(), false);
        for (i, region) in topology.regions.iter().enumerate() {
            // Whole-unit refunds use the global overdraft check. Seeded fallback
            // fills have observable ordering across lanes.
            self.eligible[i] = topology.has_independent_regions()
                && !(region.orders.is_empty()
                    || whole && region.has_whole_orders
                    || seeded && region.has_fallback);
            self.hits[i] = self.eligible[i]
                && self.entries[i].as_ref().is_some_and(|entry| {
                    region
                        .accounts
                        .iter()
                        .zip(&entry.opening)
                        .all(|(&acct, &opening)| {
                            [cash[acct].to_bits(), credit[acct].to_bits()] == opening
                        })
                });
        }
    }

    pub(super) fn finish(
        &mut self,
        market: &mut BinMarket,
        topology: &LaneRegions,
        opening_cash: &[f64],
        opening_credit: &[f64],
    ) {
        for (index, region) in topology.regions.iter().enumerate() {
            if !self.eligible[index] {
                continue;
            }
            if self.hits[index] {
                self.entries[index]
                    .as_ref()
                    .unwrap()
                    .state
                    .replay(market, region);
            } else {
                self.entries[index] = Some(CachedRegion {
                    opening: region
                        .accounts
                        .iter()
                        .map(|&a| [opening_cash[a].to_bits(), opening_credit[a].to_bits()])
                        .collect(),
                    state: RegionState::capture(market, region, market.region_trades[index]),
                });
            }
        }
    }
}

impl RegionState {
    fn capture(market: &BinMarket, region: &Region, trades: u64) -> Self {
        let mut pools = Vec::new();
        for &lane in &region.lanes {
            for (level, state) in market.lane_levels[lane].iter().enumerate() {
                if state.pool.dirty {
                    pools.push(PoolState {
                        lane,
                        level,
                        pool: state.pool.clone(),
                        accrued: state.accrued_sold.clone(),
                    });
                }
            }
        }
        Self {
            accounts: region
                .accounts
                .iter()
                .map(|&a| [market.cash[a], market.budgets[a]])
                .collect(),
            orders: region
                .orders
                .iter()
                .map(|&i| OrderState {
                    results: [
                        market.order_deliv[i],
                        market.order_cost[i],
                        market.order_int_cost[i],
                        market.order_int_deliv[i],
                    ],
                    carried: market.carried_present[i],
                    wanted: market.carried_wanted[i],
                    budget: market.carried_budget[i],
                })
                .collect(),
            offers: region
                .offers
                .iter()
                .map(|&i| {
                    [
                        market.offer_totals[i].sold,
                        market.offer_int_deliv[i],
                        market.offer_totals[i].delivered,
                        market.offer_totals[i].revenue,
                        market.offer_int_val[i],
                    ]
                })
                .collect(),
            quantity_groups: region
                .quantity_groups
                .iter()
                .map(|&i| market.qty_group_rem[i])
                .collect(),
            spend_groups: region
                .spend_groups
                .iter()
                .map(|&i| market.spend_group_rem[i])
                .collect(),
            pools,
            trades,
        }
    }

    fn replay(&self, market: &mut BinMarket, region: &Region) {
        for (&i, &[cash, budget]) in region.accounts.iter().zip(&self.accounts) {
            market.cash[i] = cash;
            market.budgets[i] = budget;
        }
        for (&i, order) in region.orders.iter().zip(&self.orders) {
            [
                market.order_deliv[i],
                market.order_cost[i],
                market.order_int_cost[i],
                market.order_int_deliv[i],
            ] = order.results;
            market.carried_present[i] = order.carried;
            market.carried_wanted[i] = order.wanted;
            market.carried_budget[i] = order.budget;
        }
        for (&i, &offer) in region.offers.iter().zip(&self.offers) {
            [
                market.offer_totals[i].sold,
                market.offer_int_deliv[i],
                market.offer_totals[i].delivered,
                market.offer_totals[i].revenue,
                market.offer_int_val[i],
            ] = offer;
        }
        for (&i, &units) in region.quantity_groups.iter().zip(&self.quantity_groups) {
            market.qty_group_rem[i] = units;
        }
        for (&i, &spend) in region.spend_groups.iter().zip(&self.spend_groups) {
            market.spend_group_rem[i] = spend;
        }
        for state in &self.pools {
            let level = &mut market.lane_levels[state.lane][state.level];
            let next_wg = level.pool.weights_gen.wrapping_add(1);
            let prev_dirty = level.pool.vec_dirty;
            level.pool.clone_from(&state.pool);
            level.pool.weights_gen = next_wg;
            level.pool.vec_dirty = prev_dirty || state.pool.vec_dirty;
            level.accrued_sold.clone_from(&state.accrued);
            level.accrued_dirty = level.accrued_dirty || !state.accrued.is_empty();
            market.active_levels[state.lane].set(state.level, level.pool.total > 0.0);
        }
        market.trade_count += self.trades;
    }
}

struct FairSection {
    section: Region,
    buyers: Vec<(usize, Vec<usize>)>,
    require_whole: bool,
}

#[derive(Clone, Copy)]
pub(super) enum BalanceDelta {
    Purchase(u32, f64),
    Sale(u32, f64),
}

#[derive(Default)]
pub(super) struct FairCache {
    entries: Vec<Option<FairEntry>>,
    key: Vec<u64>,
    scalar_key: Vec<u64>,
    opening_budgets: Vec<f64>,
    #[cfg(test)]
    pub(super) hits: usize,
    #[cfg(test)]
    pub(super) generation_hits: usize,
}

#[derive(Default)]
struct FairEntry {
    key: Vec<u64>,
    scalar_key: Vec<u64>,
    all_clean: bool,
    pristine_generation: Option<u64>,
    whole: bool,
    exact_budgets: Vec<(usize, u64)>,
    state: RoundState,
    pooled_offers: Vec<u32>,
    purchases: Vec<(BinFill, SupplierShares)>,
    trades: u64,
}

impl FairCache {
    fn build_scalar_prefix(fair: &FairSection, market: &BinMarket, out: &mut Vec<u64>) {
        out.clear();
        for &(account, ref orders) in &fair.buyers {
            let ceiling: f64 = orders
                .iter()
                .map(|&order| {
                    let (wanted, budget) = if market.carried_present[order] {
                        (market.carried_wanted[order], market.carried_budget[order])
                    } else {
                        let group = market.order_qty_group[order];
                        let wanted = if group == NONE {
                            market.order_units[order]
                        } else {
                            market.order_units[order].min(market.qty_group_rem[group as usize])
                        };
                        let budget = if market.order_flags[order] & OF_HAS_MAX_SPEND != 0 {
                            market.order_max_spend[order]
                        } else {
                            f64::MAX
                        };
                        (wanted, budget)
                    };
                    budget.min(wanted * market.order_max_price[order])
                })
                .sum();
            out.push(market.budgets[account].min(ceiling).to_bits());
        }
        for &i in &fair.section.orders {
            out.extend(bits([market.order_units[i], market.order_max_spend[i]]));
        }
    }

    #[cfg(feature = "parallel")]
    pub(super) fn fast_hit(
        &mut self,
        market: &BinMarket,
        topology: &LaneRegions,
        group: usize,
        whole_enabled: bool,
    ) -> bool {
        if self.pristine_hit(market, topology, group, whole_enabled) {
            return true;
        }
        let Some(fair) = &topology.fair[group] else {
            return false;
        };
        let section = &fair.section;
        let whole = section.has_whole_orders && whole_enabled;
        if fair.require_whole && !whole {
            return false;
        }
        let Some(prior) = &self.entries[group] else {
            return false;
        };
        if prior.whole != whole || !prior.all_clean {
            return false;
        }
        Self::build_scalar_prefix(fair, market, &mut self.scalar_key);
        if !section.write_scalar_state(market, &mut self.scalar_key) {
            return false;
        }
        prior.scalar_key == self.scalar_key
            && prior
                .exact_budgets
                .iter()
                .all(|&(i, bits)| bits == market.budgets[i].to_bits())
    }

    #[cfg(feature = "parallel")]
    pub(super) fn pristine_hit(
        &self,
        market: &BinMarket,
        topology: &LaneRegions,
        group: usize,
        whole_enabled: bool,
    ) -> bool {
        let Some(fair) = &topology.fair[group] else {
            return false;
        };
        let whole = fair.section.has_whole_orders && whole_enabled;
        (!fair.require_whole || whole)
            && self.entries[group].as_ref().is_some_and(|prior| {
                prior.whole == whole
                    && market
                        .fair_generations
                        .pristine(group)
                        .is_some_and(|generation| prior.pristine_generation == Some(generation))
            })
    }

    pub(super) fn dispatch(
        &mut self,
        market: &mut BinMarket,
        topology: &LaneRegions,
        group: usize,
        whole_enabled: bool,
        clear: impl FnOnce(&mut BinMarket) -> Result<(), String>,
    ) -> Result<(), String> {
        let Some(fair) = &topology.fair[group] else {
            return clear(market);
        };
        let section = &fair.section;
        let whole = section.has_whole_orders && whole_enabled;
        if fair.require_whole && !whole {
            return clear(market);
        }
        // A pristine section reads only patched inputs and the reset state.
        let generation = market.fair_generations.pristine(group);
        let entry = &mut self.entries[group];
        if let (Some(prior), Some(generation)) = (&*entry, generation) {
            if prior.whole == whole && prior.pristine_generation == Some(generation) {
                #[cfg(test)]
                {
                    self.hits += 1;
                    self.generation_hits += 1;
                }
                return prior.replay(market);
            }
        }
        Self::build_scalar_prefix(fair, market, &mut self.scalar_key);
        let prefix_len = self.scalar_key.len();
        let all_clean = section.write_scalar_state(market, &mut self.scalar_key);
        if all_clean {
            if let Some(prior) = entry {
                if prior.whole == whole
                    && prior.all_clean
                    && prior.scalar_key == self.scalar_key
                    && prior
                        .exact_budgets
                        .iter()
                        .all(|&(i, bits)| bits == market.budgets[i].to_bits())
                {
                    prior.pristine_generation = generation;
                    #[cfg(test)]
                    {
                        self.hits += 1;
                    }
                    return prior.replay(market);
                }
            }
        }
        self.key.clear();
        self.key.extend_from_slice(&self.scalar_key[..prefix_len]);
        let mutable_start = self.key.len();
        section.write_state(market, &mut self.key);
        if !all_clean {
            if let Some(prior) = entry {
                if prior.whole == whole
                    && prior.key == self.key
                    && prior
                        .exact_budgets
                        .iter()
                        .all(|&(i, bits)| bits == market.budgets[i].to_bits())
                {
                    prior.pristine_generation = generation;
                    #[cfg(test)]
                    {
                        self.hits += 1;
                    }
                    return prior.replay(market);
                }
            }
        }

        let before = market.trade_count;
        let pooled_start = market.pooled_dirty_offers.len();
        self.opening_budgets.clear();
        market
            .fair_budget_shadow
            .resize(market.num_accounts, f64::NAN);
        for (&(account, _), &ceiling) in fair.buyers.iter().zip(&self.key) {
            let budget = market.budgets[account];
            self.opening_budgets.push(budget);
            let ceiling = f64::from_bits(ceiling);
            market.fair_budget_shadow[account] =
                if ceiling.is_finite() && ceiling >= 0.0 && budget >= ceiling {
                    ceiling
                } else {
                    f64::NAN
                };
        }
        market.record_balance_deltas = true;
        let result = clear(market);
        market.record_balance_deltas = false;
        if let Err(error) = result {
            market.balance_deltas.clear();
            market.fair_purchases.clear();
            return Err(error);
        }

        let mut next = entry.take().unwrap_or_default();
        next.pristine_generation = generation;
        next.whole = whole;
        next.all_clean = all_clean;
        next.exact_budgets.clear();
        for (&(account, _), &opening) in fair.buyers.iter().zip(&self.opening_budgets) {
            if market.fair_budget_shadow[account].is_nan() {
                next.exact_budgets.push((account, opening.to_bits()));
            }
        }
        next.state
            .capture(market, section, &self.key[mutable_start..]);
        std::mem::swap(&mut self.key, &mut next.key);
        std::mem::swap(&mut self.scalar_key, &mut next.scalar_key);
        std::mem::swap(&mut market.balance_deltas, &mut next.state.balances);
        market.balance_deltas.clear();
        std::mem::swap(&mut market.fair_purchases, &mut next.purchases);
        market.fair_purchases.clear();
        next.pooled_offers.clear();
        next.pooled_offers
            .extend_from_slice(&market.pooled_dirty_offers[pooled_start..]);
        next.trades = market.trade_count - before;
        *entry = Some(next);
        Ok(())
    }
}

impl FairEntry {
    fn replay(&self, market: &mut BinMarket) -> Result<(), String> {
        self.state.replay(market)?;
        market.trade_count += self.trades;
        market
            .pooled_dirty_offers
            .extend_from_slice(&self.pooled_offers);
        for (fill, suppliers) in &self.purchases {
            let index = market.fills.len();
            market.fills.push(fill.clone());
            market.record_whole_purchase(fill.order_idx, index, fill.units, suppliers.clone());
        }
        Ok(())
    }
}

fn bits<const N: usize>(values: [f64; N]) -> [u64; N] {
    values.map(f64::to_bits)
}

fn order_bits(market: &BinMarket, i: usize) -> [u64; 7] {
    let [deliv, cost, int_cost, int_deliv, wanted, budget] = bits([
        market.order_deliv[i],
        market.order_cost[i],
        market.order_int_cost[i],
        market.order_int_deliv[i],
        market.carried_wanted[i],
        market.carried_budget[i],
    ]);
    [
        deliv,
        cost,
        int_cost,
        int_deliv,
        wanted,
        budget,
        market.carried_present[i] as u64,
    ]
}

fn offer_bits(market: &BinMarket, i: usize) -> [u64; 5] {
    bits([
        market.offer_totals[i].sold,
        market.offer_int_deliv[i],
        market.offer_totals[i].delivered,
        market.offer_totals[i].revenue,
        market.offer_int_val[i],
    ])
}

fn pool_bits(pool: &BinPool) -> [u64; 8] {
    let [weight, correction, factor, sold_per_weight, total] = bits([
        pool.weight,
        pool.correction,
        pool.factor,
        pool.sold_per_weight,
        pool.total,
    ]);
    [
        weight,
        correction,
        factor,
        sold_per_weight,
        total,
        pool.active_count as u64,
        pool.has_pooled_sales as u64,
        pool.dirty as u64,
    ]
}

impl Region {
    fn write_scalar_state(&self, market: &BinMarket, key: &mut Vec<u64>) -> bool {
        for &i in &self.orders {
            key.extend(order_bits(market, i));
        }
        for &i in &self.offers {
            key.extend(offer_bits(market, i));
        }
        for (indices, values) in [
            (&self.quantity_groups, &market.qty_group_rem),
            (&self.spend_groups, &market.spend_group_rem),
        ] {
            key.extend(indices.iter().map(|&i| values[i].to_bits()));
        }
        let mut all_clean = true;
        for &lane in &self.lanes {
            for level in &market.lane_levels[lane] {
                if level.pool.vec_dirty || level.accrued_dirty {
                    all_clean = false;
                }
                key.extend(pool_bits(&level.pool));
            }
        }
        all_clean
    }

    fn write_state(&self, market: &BinMarket, key: &mut Vec<u64>) {
        for &i in &self.orders {
            key.extend(order_bits(market, i));
        }
        for &i in &self.offers {
            key.extend(offer_bits(market, i));
        }
        for (indices, values) in [
            (&self.quantity_groups, &market.qty_group_rem),
            (&self.spend_groups, &market.spend_group_rem),
        ] {
            key.extend(indices.iter().map(|&i| values[i].to_bits()));
        }
        for &lane in &self.lanes {
            for level in &market.lane_levels[lane] {
                key.extend(pool_bits(&level.pool));
                for values in [&level.pool.weights, &level.pool.marks, &level.accrued_sold] {
                    key.push(values.len() as u64);
                    key.extend(values.iter().map(|x| x.to_bits()));
                }
            }
        }
    }
}

#[derive(Default)]
struct RoundState {
    balances: Vec<BalanceDelta>,
    orders: Vec<(usize, [u64; 7])>,
    offers: Vec<(usize, [u64; 5])>,
    quantity_groups: Vec<(usize, u64)>,
    spend_groups: Vec<(usize, u64)>,
    pools: Vec<PoolDelta>,
}

struct PoolDelta {
    lane: usize,
    level: usize,
    header: [u64; 8],
    weights: SeriesDelta,
    marks: SeriesDelta,
    accrued: SeriesDelta,
}

#[derive(Default)]
struct SeriesDelta {
    len: usize,
    changed: bool,
    values: Vec<(usize, u64)>,
}

struct OpeningBits<'a>(&'a [u64]);

impl<'a> OpeningBits<'a> {
    fn read(&mut self, len: usize) -> &'a [u64] {
        let (values, rest) = self.0.split_at(len);
        self.0 = rest;
        values
    }

    fn delta<const N: usize>(&mut self, mut after: [u64; N]) -> [u64; N] {
        for (next, &previous) in after.iter_mut().zip(self.read(N)) {
            *next ^= previous;
        }
        after
    }

    fn series_delta(&mut self, after: &[f64]) -> SeriesDelta {
        let previous_len = self.read(1)[0] as usize;
        let previous = self.read(previous_len);
        let values: Vec<_> = after
            .iter()
            .enumerate()
            .filter_map(|(i, value)| {
                let delta = value.to_bits() ^ previous.get(i).copied().unwrap_or(0);
                (delta != 0).then_some((i, delta))
            })
            .collect();
        SeriesDelta {
            len: after.len(),
            changed: previous_len != after.len() || !values.is_empty(),
            values,
        }
    }
}

impl SeriesDelta {
    fn replay(&self, values: &mut Vec<f64>) {
        values.resize(self.len, 0.0);
        for &(i, delta) in &self.values {
            values[i] = f64::from_bits(values[i].to_bits() ^ delta);
        }
    }
}

fn apply_delta<const N: usize>(opening: [u64; N], delta: [u64; N]) -> [u64; N] {
    std::array::from_fn(|i| opening[i] ^ delta[i])
}

impl RoundState {
    fn capture(&mut self, market: &BinMarket, section: &Region, opening: &[u64]) {
        // Keyed stock and results use sparse bit deltas to retain rounding and signed zeros.
        let mut opening = OpeningBits(opening);
        self.orders.clear();
        self.orders.extend(section.orders.iter().filter_map(|&i| {
            let delta = opening.delta(order_bits(market, i));
            (delta != [0; 7]).then_some((i, delta))
        }));
        self.offers.clear();
        self.offers.extend(section.offers.iter().filter_map(|&i| {
            let delta = opening.delta(offer_bits(market, i));
            (delta != [0; 5]).then_some((i, delta))
        }));
        for (indices, values, output) in [
            (
                &section.quantity_groups,
                &market.qty_group_rem,
                &mut self.quantity_groups,
            ),
            (
                &section.spend_groups,
                &market.spend_group_rem,
                &mut self.spend_groups,
            ),
        ] {
            output.clear();
            output.extend(indices.iter().filter_map(|&i| {
                let [delta] = opening.delta(bits([values[i]]));
                (delta != 0).then_some((i, delta))
            }));
        }
        self.pools.clear();
        for &lane in &section.lanes {
            for (level, state) in market.lane_levels[lane].iter().enumerate() {
                let header = opening.delta(pool_bits(&state.pool));
                let weights = opening.series_delta(&state.pool.weights);
                let marks = opening.series_delta(&state.pool.marks);
                let accrued = opening.series_delta(&state.accrued_sold);
                if header != [0; 8] || weights.changed || marks.changed || accrued.changed {
                    self.pools.push(PoolDelta {
                        lane,
                        level,
                        header,
                        weights,
                        marks,
                        accrued,
                    });
                }
            }
        }
        debug_assert!(opening.0.is_empty());
    }

    fn replay(&self, market: &mut BinMarket) -> Result<(), String> {
        // Reapply each debit and credit in order so changed balances round as live trades do.
        for &delta in &self.balances {
            match delta {
                BalanceDelta::Purchase(account, amount) => market.post_purchase(account, amount),
                BalanceDelta::Sale(account, amount) => market.post_sale(account, amount)?,
            }
        }
        for &(i, delta) in &self.orders {
            market.fair_generations.touch(FairResource::Order, i);
            let [deliv, cost, int_cost, int_deliv, wanted, budget, carried] =
                apply_delta(order_bits(market, i), delta);
            [
                market.order_deliv[i],
                market.order_cost[i],
                market.order_int_cost[i],
                market.order_int_deliv[i],
                market.carried_wanted[i],
                market.carried_budget[i],
            ] = [deliv, cost, int_cost, int_deliv, wanted, budget].map(f64::from_bits);
            market.carried_present[i] = carried != 0;
        }
        for &(i, delta) in &self.offers {
            market
                .fair_generations
                .touch(FairResource::Lane, market.offer_lane[i] as usize);
            [
                market.offer_totals[i].sold,
                market.offer_int_deliv[i],
                market.offer_totals[i].delivered,
                market.offer_totals[i].revenue,
                market.offer_int_val[i],
            ] = apply_delta(offer_bits(market, i), delta).map(f64::from_bits);
        }
        for &(i, delta) in &self.quantity_groups {
            market.set_quantity_remaining(
                i,
                f64::from_bits(market.qty_group_rem[i].to_bits() ^ delta),
            );
        }
        for &(i, delta) in &self.spend_groups {
            market.set_spend_remaining(
                i,
                f64::from_bits(market.spend_group_rem[i].to_bits() ^ delta),
            );
        }
        for delta in &self.pools {
            market
                .fair_generations
                .touch(FairResource::Lane, delta.lane);
            let level = &mut market.lane_levels[delta.lane][delta.level];
            let pool = &mut level.pool;
            let [weight, correction, factor, sold_per_weight, total, active_count, has_sales, dirty] =
                apply_delta(pool_bits(pool), delta.header);
            [
                pool.weight,
                pool.correction,
                pool.factor,
                pool.sold_per_weight,
                pool.total,
            ] = [weight, correction, factor, sold_per_weight, total].map(f64::from_bits);
            pool.active_count = active_count as usize;
            pool.has_pooled_sales = has_sales != 0;
            pool.dirty = dirty != 0;
            delta.weights.replay(&mut pool.weights);
            if delta.weights.changed {
                pool.vec_dirty = true;
                pool.weights_gen = pool.weights_gen.wrapping_add(1);
            }
            pool.shares.take();
            delta.marks.replay(&mut pool.marks);
            if delta.marks.changed {
                pool.vec_dirty = true;
            }
            delta.accrued.replay(&mut level.accrued_sold);
            if delta.accrued.changed {
                level.accrued_dirty = true;
            }
            level.country_shares = None;
        }
        Ok(())
    }
}
