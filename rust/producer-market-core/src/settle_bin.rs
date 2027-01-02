#[path = "lane_cache.rs"]
mod lane_cache;

use crate::demand_curve::{allocate_preference_groups, PreferenceGroup};
use indexmap::IndexMap;
#[cfg(feature = "parallel")]
use lane_cache::FairCache;
use lane_cache::{BalanceDelta, FairGenerations, FairResource, LaneCache, LaneRegions};
use rustc_hash::{FxHashMap, FxHashSet, FxHasher};
#[cfg(not(feature = "parallel"))]
use std::cell::OnceCell as ShareCell;
use std::hash::{Hash, Hasher};
#[cfg(not(feature = "parallel"))]
use std::rc::Rc as SharePtr;
#[cfg(feature = "parallel")]
use std::sync::{Arc as SharePtr, OnceLock as ShareCell};

const NONE: u32 = 0xFFFF_FFFF;
const UNKNOWN_SUPPLIER: u32 = 0xFFFF_FFFE;
const EPS_ROUND: f64 = 1e-12;
const FAIR_DUST_EPS: f64 = 1e-11;

// Order flags
const OF_WHOLE_UNITS: u32 = 1 << 0;
const OF_AFTER_MARKET: u32 = 1 << 1;
const OF_FALLBACK_CASH_ONLY: u32 = 1 << 2;
const OF_HOME_COUNTRY_FIRST: u32 = 1 << 3;
const OF_FAIR_SHARE: u32 = 1 << 4;
const OF_STATE_FIRST_AFTER_HIGHER: u32 = 1 << 5;
const OF_HAS_INTERNAL_SITE: u32 = 1 << 6;
const OF_HAS_MAX_SPEND: u32 = 1 << 7;
const OF_HAS_CONTRACT_PRICE: u32 = 1 << 8;
const OF_HAS_SUPPLIER_OFFER_ID: u32 = 1 << 9;
const OF_HAS_DEMAND_STEP_POS: u32 = 1 << 10;

// Offer flags
const FF_SELL_OUTSIDE_FIRST: u32 = 1 << 0;
const FF_HAS_INTERNAL_PRICE: u32 = 1 << 1;

// Input header flags
const HF_TRACK_COUNTRY_BOOKS: u32 = 1 << 0;
const HF_DEFER_WHOLE_ON_OVERDRAFT: u32 = 1 << 1;
const HF_OWN_SITES_FIRST: u32 = 1 << 2;
const HF_TRACK_INTERNAL_DELIV: u32 = 1 << 3;
const HF_OMIT_RECEIPT_FILLS: u32 = 1 << 4;
const HF_HAS_DEMAND_CURVE: u32 = 1 << 5;
const HF_HAS_PREF_FACTORS: u32 = 1 << 6;
const HF_HAS_BLOCKED_PAIRS: u32 = 1 << 7;
const HF_SKIP_PRICES: u32 = 1 << 8;
const HF_TRACK_TRADE_FLOWS: u32 = 1 << 9;
const HF_RECORD_COMPACT_FALLBACK: u32 = 1 << 10;

// Fill flags
const FL_INTERNAL: u32 = 1 << 0;
const FL_HOME_COUNTRY: u32 = 1 << 1;
const FL_SKIP_OUTSIDE_FIRST: u32 = 1 << 2;
const FL_HAS_OWN_TIER: u32 = 1 << 3;
const FL_COMPACT_FALLBACK: u32 = 1 << 4;

/// Exact port of `ProducerSupplyPool` in `supplyPoolRules.ts` using dense u32 offer indices.
#[derive(Clone)]
struct BinPool {
    offer_idxs: Vec<u32>,
    weights: Vec<f64>,
    marks: Vec<f64>,
    shares: ShareCell<SupplierShares>,
    weight: f64,
    correction: f64,
    factor: f64,
    sold_per_weight: f64,
    total: f64,
    active_count: usize,
    has_pooled_sales: bool,
    dirty: bool,
    vec_dirty: bool,
    weights_gen: u64,
}

impl BinPool {
    fn with_capacity(cap: usize) -> Self {
        Self {
            offer_idxs: Vec::with_capacity(cap),
            weights: Vec::with_capacity(cap),
            marks: Vec::new(),
            shares: ShareCell::new(),
            weight: 0.0,
            correction: 0.0,
            factor: 1.0,
            sold_per_weight: 0.0,
            total: 0.0,
            active_count: 0,
            has_pooled_sales: false,
            dirty: false,
            vec_dirty: false,
            weights_gen: 0,
        }
    }

    #[inline]
    fn add_weight(&mut self, value: f64) {
        let next = self.weight + value;
        self.correction += if self.weight.abs() >= value.abs() {
            self.weight - next + value
        } else {
            value - next + self.weight
        };
        self.weight = next;
    }

    #[inline]
    fn recompute_total(&mut self) {
        self.total = (self.weight + self.correction).max(0.0) * self.factor;
    }

    #[inline]
    fn add(&mut self, offer_idx: u32, units: f64) {
        self.add_unfinalized(offer_idx, units);
        self.recompute_total();
    }

    #[inline]
    fn add_unfinalized(&mut self, offer_idx: u32, units: f64) {
        self.offer_idxs.push(offer_idx);
        self.weights.push(units);
        self.add_weight(units);
        if units > 0.0 {
            self.active_count += 1;
        }
    }

    fn clear_for_reuse(&mut self) {
        self.offer_idxs.clear();
        self.weights.clear();
        self.marks.clear();
        self.shares.take();
        self.weight = 0.0;
        self.correction = 0.0;
        self.factor = 1.0;
        self.sold_per_weight = 0.0;
        self.total = 0.0;
        self.active_count = 0;
        self.has_pooled_sales = false;
        self.dirty = false;
        self.vec_dirty = false;
        self.weights_gen = self.weights_gen.wrapping_add(1);
    }

    #[inline]
    fn remaining_at(&self, pos: usize) -> f64 {
        self.weights[pos] * self.factor
    }

    #[inline]
    fn pooled_sold_at(&self, pos: usize) -> f64 {
        let mark = if pos < self.marks.len() {
            self.marks[pos]
        } else {
            0.0
        };
        self.weights[pos] * (self.sold_per_weight - mark)
    }

    #[inline]
    fn take(&mut self, requested: f64) {
        let total = self.total;
        if !(requested > 0.0) || !(total > 0.0) {
            return;
        }
        let units = requested.min(total);
        if !(units > 0.0) {
            return;
        }
        self.has_pooled_sales = true;
        self.dirty = true;
        let denom = (self.weight + self.correction).max(0.0);
        if !(denom > 0.0) {
            self.factor = 0.0;
            self.active_count = 0;
            self.total = 0.0;
            return;
        }
        let per_weight = units / denom;
        self.sold_per_weight += per_weight;
        self.factor = if units == total {
            0.0
        } else {
            (1.0 - self.sold_per_weight).max(0.0)
        };
        if self.factor == 0.0 {
            self.active_count = 0;
        }
        self.recompute_total();
    }

    /// Match TS `ProducerSupplyPool.setRemaining(id, units)` bit-for-bit.
    #[inline(always)]
    fn set_remaining_pos(&mut self, pos: usize, units: f64, accrued: &mut Vec<f64>) {
        self.dirty = true;
        self.vec_dirty = true;
        self.weights_gen = self.weights_gen.wrapping_add(1);
        if self.has_pooled_sales {
            if accrued.is_empty() {
                accrued.resize(self.offer_idxs.len(), 0.0);
            }
            if self.marks.is_empty() {
                self.marks.resize(self.offer_idxs.len(), 0.0);
            }
            accrued[pos] += self.weights[pos] * (self.sold_per_weight - self.marks[pos]);
            self.marks[pos] = self.sold_per_weight;
        }
        let before = self.weights[pos] * self.factor;
        if before > 0.0 && !(units > 0.0 && self.factor > 0.0) {
            self.active_count = self.active_count.saturating_sub(1);
        } else if before == 0.0 && units > 0.0 && self.factor > 0.0 {
            self.active_count += 1;
        }
        let prior = self.weights[pos];
        let next = if self.factor > 0.0 {
            units / self.factor
        } else {
            0.0
        };
        self.weights[pos] = next;
        self.shares.take();
        if self.active_count > 0 {
            self.add_weight(-prior);
            self.add_weight(next);
        } else {
            self.weight = 0.0;
            self.correction = 0.0;
        }
        self.recompute_total();
    }

    fn supply_shares(&self) -> SupplierShares {
        self.shares
            .get_or_init(|| {
                let total = self.weight + self.correction;
                self.offer_idxs
                    .iter()
                    .zip(&self.weights)
                    .filter(|&(_, &weight)| total > 0.0 && weight > 0.0)
                    .map(|(&fi, &weight)| (fi, weight / total))
                    .collect()
            })
            .clone()
    }

    fn reset(&mut self, open: &[f64]) {
        if !self.dirty {
            return;
        }
        self.weight = 0.0;
        self.correction = 0.0;
        self.factor = 1.0;
        self.sold_per_weight = 0.0;
        self.active_count = 0;
        self.has_pooled_sales = false;
        self.marks.clear();
        self.shares.take();
        for pos in 0..self.offer_idxs.len() {
            let units = open[self.offer_idxs[pos] as usize];
            self.weights[pos] = units;
            self.add_weight(units);
            if units > 0.0 {
                self.active_count += 1;
            }
        }
        self.recompute_total();
        self.dirty = false;
        self.vec_dirty = false;
        self.weights_gen = self.weights_gen.wrapping_add(1);
    }
}

#[derive(Clone, Default)]
struct ActiveLevels(Vec<u64>);

impl ActiveLevels {
    fn new(levels: &[PoolLevel]) -> Self {
        let mut active = Self(vec![0; levels.len().div_ceil(64)]);
        for (index, level) in levels.iter().enumerate() {
            active.set(index, level.pool.total > 0.0);
        }
        active
    }

    fn set(&mut self, level: usize, active: bool) {
        let mask = 1 << (level % 64);
        let word = &mut self.0[level / 64];
        *word = if active { *word | mask } else { *word & !mask };
    }

    fn contains(&self, level: usize) -> bool {
        self.0[level / 64] & (1 << (level % 64)) != 0
    }

    fn indices(&self) -> impl Iterator<Item = usize> + '_ {
        self.0.iter().enumerate().flat_map(|(word, &bits)| {
            let mut remaining = bits;
            std::iter::from_fn(move || {
                if remaining == 0 {
                    return None;
                }
                let index = word * 64 + remaining.trailing_zeros() as usize;
                remaining &= remaining - 1;
                Some(index)
            })
        })
    }
}

struct LanePriceWeights {
    indices: FxHashMap<u64, usize>,
    prices: Vec<f64>,
    rows: Vec<ShareCell<Vec<f64>>>,
    sensitivity: f64,
}

impl LanePriceWeights {
    fn new(levels: &[PoolLevel], sensitivity: f64) -> Self {
        let prices: Vec<_> = levels.iter().map(|level| level.price).collect();
        Self {
            indices: prices
                .iter()
                .enumerate()
                .map(|(i, price)| (price.to_bits(), i))
                .collect(),
            rows: (0..prices.len()).map(|_| ShareCell::new()).collect(),
            prices,
            sensitivity,
        }
    }

    fn row(&self, min_price: f64) -> Option<(usize, &[f64])> {
        // Keep unusually wide books from allocating quadratic storage.
        if self.prices.len() > 1024 {
            return None;
        }
        let &min_index = self.indices.get(&min_price.to_bits())?;
        let row = self.rows[min_index].get_or_init(|| {
            self.prices[min_index..]
                .iter()
                .map(|price| libm::pow(min_price / price, self.sensitivity))
                .collect()
        });
        Some((min_index, row))
    }
}

struct PoolLevel {
    price: f64,
    pool: BinPool,
    summary_order: Vec<u32>,
    accrued_sold: Vec<f64>,
    accrued_dirty: bool,
    country_shares: Option<Vec<(u32, f64)>>,
    has_internal_price: bool,
    single_seller_country: u32, // NONE if mixed or missing
    single_seller_country_computed: bool,
}

impl PoolLevel {
    fn seller_country(&mut self, offer_country: &[u32]) -> u32 {
        if !self.single_seller_country_computed {
            let mut c: Option<u32> = None;
            let mut valid = true;
            for &fi in &self.pool.offer_idxs {
                let oc = offer_country[fi as usize];
                if oc == NONE {
                    valid = false;
                    break;
                }
                match c {
                    None => c = Some(oc),
                    Some(prev) if prev != oc => {
                        valid = false;
                        break;
                    }
                    _ => {}
                }
            }
            self.single_seller_country = if valid { c.unwrap_or(NONE) } else { NONE };
            self.single_seller_country_computed = true;
        }
        self.single_seller_country
    }
}

#[derive(Clone)]
struct BinFill {
    order_idx: u32,
    flags: u32,
    seller_country: u32,
    buyer_country: u32,
    seller_state: u32,
    spill_book: u32,
    sup_set_idx: u32, // NONE if not set
    unit_price: f64,
    units: f64,
    reserved_units: f64, // NaN if unset
}

type SupplierShares = SharePtr<[(u32, f64)]>;

struct ReservedFill {
    fill_idx: usize,
    end: f64,
    suppliers: SupplierShares,
}

struct HouseholdPurchase {
    units: f64,
    fill_count: usize,
    tail: Vec<ReservedFill>,
}

struct PriceAcc {
    comm_idx: u32,
    book_idx: u32,
    units: f64,
    value: f64,
    unit_price: f64,
}

struct CountryBookAcc {
    country_idx: u32,
    comm_idx: u32,
    supply: f64,
    demand: f64,
    imports: f64,
    exports: f64,
    requested: f64,           // NaN if unset
    funded: f64,              // NaN if unset
    filled: f64,              // NaN if unset
    spillover_requested: f64, // NaN if unset
}

struct RegionalBookAcc {
    state_idx: u32,
    comm_idx: u32,
    funded: f64,
    filled: f64,
}

struct BinMarket {
    // Counts
    num_accounts: usize,
    num_offers: usize,
    num_orders: usize,
    num_lanes: usize,
    freight_comm: u32,
    state_first_comm_mask: u32,

    // Flags
    tracked: bool,
    defer_whole_on_overdraft: bool,
    own_sites_first: bool,
    track_internal: bool,
    omit_fills: bool,
    record_compact_fallback: bool,
    skip_prices: bool,
    track_flows: bool,
    order_kinds: Vec<u32>,
    kind_count: usize,
    flow_summary: Option<FlowSummary>,
    contract_buyer_mask: Vec<bool>,
    contract_seller_mask: Vec<bool>,
    contract_pair_index: FxHashMap<(u32, u32, u32, u32), usize>,
    contract_pair_rows: Vec<ContractPairRow>,
    has_demand_curve: bool,
    has_pref_factors: bool,
    has_blocked: bool,

    // Lanes
    lane_by_comm_book: FxHashMap<(u32, u32), u32>,

    // Accounts
    cash: Vec<f64>,
    budgets: Vec<f64>,
    floors: Vec<f64>,
    has_credit: Vec<bool>,
    record_balance_deltas: bool,
    balance_deltas: Vec<BalanceDelta>,
    fair_budget_shadow: Vec<f64>,
    fair_generations: FairGenerations,
    fair_purchases: Vec<(BinFill, SupplierShares)>,
    pref_factor: Vec<f64>, // 1.0 default
    market_first: Vec<bool>,
    blocked_adj: Vec<FxHashSet<u32>>,

    // Offers (indexed by offer_idx)
    offer_acct: Vec<u32>,
    offer_lane: Vec<u32>,
    offer_comm: Vec<u32>,
    offer_book: Vec<u32>,
    offer_country: Vec<u32>,
    offer_state: Vec<u32>,
    offer_flags: Vec<u32>,
    offer_id_rank: Vec<u32>,
    offer_avail_open: Vec<f64>,
    offer_price: Vec<f64>,
    offer_internal_price: Vec<f64>,

    // Offer results
    offer_totals: Vec<OfferTotals>,
    offer_int_deliv: Vec<f64>,
    offer_int_val: Vec<f64>, // NaN if unset

    // Offer -> (lane_idx, level_idx, pos_in_pool)
    offer_loc: Vec<(u32, u32, u32)>,
    // Lane -> sorted price levels (ascending price)
    lane_levels: Vec<Vec<PoolLevel>>,
    active_levels: Vec<ActiveLevels>,
    curve_weights: Vec<LanePriceWeights>,
    routed_sup_sets: Vec<u32>,
    // Lane -> all offers sorted by (unit_price, id_rank)
    lane_offers_sorted: Vec<Vec<u32>>,
    // Lane -> acct_idx -> offers sorted by (unit_price, id_rank)
    own_by_lane: Vec<FxHashMap<u32, Vec<u32>>>,
    order_has_own_lane: Vec<bool>,
    pooled_dirty_offers: Vec<u32>,
    pooled_trades: Vec<PooledTrade>,
    pooled_routes: FxHashMap<(usize, usize, usize, u32, u32, bool), (u64, PooledRoute)>,
    pooled_delivery_pending: bool,
    // Lane -> accounts offering in this lane (only populated if has_blocked)
    accounts_by_lane: Vec<FxHashSet<u32>>,
    // Cache for has_restrictions(acct, lane)
    restriction_cache: FxHashMap<(u32, u32), bool>,

    // Orders (indexed by order_idx)
    order_acct: Vec<u32>,
    order_lane: Vec<u32>,
    order_comm: Vec<u32>,
    order_book: Vec<u32>,
    order_country: Vec<u32>,
    order_state: Vec<u32>,
    order_reg_state: Vec<u32>,
    order_supplier: Vec<u32>,
    order_elig_set: Vec<u32>,
    order_qty_group: Vec<u32>,
    order_spend_group: Vec<u32>,
    order_spill_start: Vec<u32>,
    order_spill_len: Vec<u32>,
    order_fb_start: Vec<u32>,
    order_fb_len: Vec<u32>,
    order_flags: Vec<u32>,
    order_units: Vec<f64>,
    order_max_price: Vec<f64>,
    order_max_spend: Vec<f64>,
    order_contract_price: Vec<f64>,
    order_priority: Vec<f64>,

    sorted_orders: Vec<u32>,

    // Order results
    order_deliv: Vec<f64>,
    order_cost: Vec<f64>,
    order_int_cost: Vec<f64>,  // NaN if unset
    order_int_deliv: Vec<f64>, // NaN if unset

    // Carried state for Phase 0/1/1b/deferred state freight
    carried_present: Vec<bool>,
    carried_wanted: Vec<f64>,
    carried_budget: Vec<f64>,

    // Groups
    qty_group_rem: Vec<f64>,
    spend_group_rem: Vec<f64>,

    // Eligibility bitsets (stride = (num_offers + 63) / 64)
    elig_stride: usize,
    elig_bits: Vec<u64>,

    // Spill & fallback lists
    spill_books: Vec<u32>,
    fb_offers: Vec<u32>,

    // Demand curve
    curve_sensitivity: f64,

    // Outputs & accumulators
    trade_count: u64,
    region_trades: Vec<u64>,
    fills: Vec<BinFill>,
    sup_sets: SupplierSets,
    prices: FxHashMap<(u32, u32), PriceAcc>,
    internal_deliv: FxHashMap<(u32, u32), f64>,
    delivered_across: Vec<f64>,
    across_seen: Vec<bool>,
    across_touched: Vec<usize>,
    across_country_count: usize,
    across_comm_count: usize,
    country_books: IndexMap<(u32, u32), CountryBookAcc>,
    regional_books: IndexMap<(u32, u32), RegionalBookAcc>,
    whole_purchases: IndexMap<(u32, u32), HouseholdPurchase>,
    whole_refunded_lanes: Vec<u32>,
    compact_fallback: bool,
}

#[derive(Default)]
struct SupplierSets {
    offers: Vec<u32>,
    ends: Vec<u32>,
    heads: FxHashMap<u64, u32>,
    next: Vec<u32>,
}

impl SupplierSets {
    fn clear(&mut self) {
        self.offers.clear();
        self.ends.clear();
        self.heads.clear();
        self.next.clear();
    }

    fn get(&self, index: u32) -> &[u32] {
        let start = if index == 0 {
            0
        } else {
            self.ends[index as usize - 1]
        };
        &self.offers[start as usize..self.ends[index as usize] as usize]
    }

    fn intern(&mut self, offers: &[u32]) -> u32 {
        let mut hasher = FxHasher::default();
        offers.hash(&mut hasher);
        let hash = hasher.finish();
        let head = self.heads.get(&hash).copied().unwrap_or(NONE);
        let mut index = head;
        while index != NONE {
            if self.get(index) == offers {
                return index;
            }
            index = self.next[index as usize];
        }
        let index = self.ends.len() as u32;
        self.offers.extend_from_slice(offers);
        self.ends.push(self.offers.len() as u32);
        self.next.push(head);
        self.heads.insert(hash, index);
        index
    }
}

macro_rules! append_le {
    ($out:expr, $values:expr, $ty:ty) => {{
        let values: &[$ty] = $values;
        #[cfg(target_endian = "little")]
        {
            // The unsigned integers and floats occupy their full width and contain no padding.
            let bytes = unsafe {
                std::slice::from_raw_parts(
                    values.as_ptr().cast::<u8>(),
                    std::mem::size_of_val(values),
                )
            };
            $out.extend_from_slice(bytes);
        }
        #[cfg(not(target_endian = "little"))]
        for value in values {
            $out.extend_from_slice(&value.to_le_bytes());
        }
    }};
}

struct PooledTrade {
    order: u32,
    lane: usize,
    level: usize,
    take: f64,
    factor: f64,
    total: f64,
    delivery: bool,
}

struct PooledSupplier {
    offer: usize,
    account: u32,
    country: u32,
    kind_slot: usize,
    weight: f64,
}

struct PooledDeliveryRun {
    slot: usize,
    weight: f64,
    count: usize,
}

#[derive(Default)]
struct PooledRoute {
    suppliers: Vec<PooledSupplier>,
    deliveries: Vec<PooledDeliveryRun>,
}

type CrossKey = (u32, u32, u32, u32);

struct FlowSummary {
    sold_by_kind: Vec<f64>,
    sale_units: Vec<f64>,
    sale_amount: Vec<f64>,
    order_amount: Vec<f64>,
    cross: IndexMap<CrossKey, f64>,
    last_cross: Option<usize>,
    last_amount: f64,
    cross_buyer: Option<(u32, u32, u32)>,
    cross_slots: Vec<(usize, usize)>,
    cross_generation: usize,
    last_seller: u32,
}

#[derive(Clone, Copy)]
struct FlowBuyer {
    order: usize,
    account: u32,
    country: u32,
    commodity: u32,
    kind: usize,
}

#[derive(Clone, Copy)]
struct PoolShare {
    factor: f64,
    fraction: f64,
}

impl PoolShare {
    #[inline]
    fn units(self, weight: f64) -> f64 {
        let available = weight * self.factor;
        available.min(self.fraction * available)
    }
}

impl FlowSummary {
    #[inline]
    fn select_cross_buyer(&mut self, buyer: FlowBuyer) {
        let buyer_key = (buyer.account, buyer.country, buyer.commodity);
        if self.cross_buyer != Some(buyer_key) {
            self.cross_buyer = Some(buyer_key);
            self.cross_generation += 1;
            if self.cross_generation == usize::MAX {
                self.cross_generation = 0;
                self.cross_slots.fill((usize::MAX, 0));
            }
            self.last_seller = NONE;
        }
    }

    #[inline]
    fn record_cross(&mut self, buyer: FlowBuyer, seller: u32, amount: f64) {
        if self.last_seller == seller {
            self.last_amount += amount;
            return;
        }
        let slot = self.cross_slots.get_mut(seller as usize);
        let index = match slot {
            Some(slot) if slot.0 == self.cross_generation => slot.1,
            slot => {
                let key = (buyer.account, buyer.country, seller, buyer.commodity);
                let entry = self.cross.entry(key);
                let index = entry.index();
                entry.or_insert(0.0);
                if let Some(slot) = slot {
                    *slot = (self.cross_generation, index);
                }
                index
            }
        };
        if self.last_cross == Some(index) {
            self.last_amount += amount;
        } else {
            if let Some(previous) = self.last_cross {
                *self.cross.get_index_mut(previous).unwrap().1 += self.last_amount;
            }
            self.last_cross = Some(index);
            self.last_amount = amount;
        }
        self.last_seller = seller;
    }

    fn record_pool(
        &mut self,
        buyer: FlowBuyer,
        pool: &BinPool,
        share: PoolShare,
        price: f64,
        kind_count: usize,
        accounts: &[u32],
        countries: &[u32],
    ) {
        // Keep each rounded contribution in fill order, including consecutive cross totals.
        self.select_cross_buyer(buyer);
        let mut order_amount = self.order_amount[buyer.order];
        for (&offer, &weight) in pool.offer_idxs.iter().zip(&pool.weights) {
            let offer = offer as usize;
            if accounts[offer] == buyer.account {
                continue;
            }
            let units = share.units(weight);
            if !(units > 0.0) {
                continue;
            }
            if let Some(amount) = self.record_pool_supplier(
                buyer,
                offer,
                offer * kind_count + buyer.kind,
                countries[offer],
                units,
                price,
            ) {
                order_amount += amount;
            }
        }
        self.order_amount[buyer.order] = order_amount;
    }

    #[inline]
    fn record_pool_supplier(
        &mut self,
        buyer: FlowBuyer,
        offer: usize,
        kind_slot: usize,
        country: u32,
        units: f64,
        price: f64,
    ) -> Option<f64> {
        let amount = units * price;
        self.sold_by_kind[kind_slot] += units;
        if !(amount > 0.0) {
            return None;
        }
        if units.is_finite() && amount.is_finite() {
            self.sale_units[offer] += units;
            self.sale_amount[offer] += amount;
        }
        if country != NONE && buyer.country != NONE && country != buyer.country {
            self.record_cross(buyer, country, amount);
        }
        Some(amount)
    }
}

struct ContractPairRow {
    buyer: u32,
    seller: u32,
    comm: u32,
    state: u32,
    units: f64,
}

#[inline]
fn add_contract_pair_units(
    index: &FxHashMap<(u32, u32, u32, u32), usize>,
    rows: &mut [ContractPairRow],
    buyer: u32,
    seller: u32,
    comm: u32,
    state: u32,
    units: f64,
) {
    if let Some(&row) = index.get(&(buyer, seller, comm, NONE)) {
        rows[row].units += units;
    }
    if state != NONE {
        if let Some(&row) = index.get(&(buyer, seller, comm, state)) {
            rows[row].units += units;
        }
    }
}

// A market sale updates these three totals together. Keep the two
// internal-delivery columns separate for own-site transfers.
#[derive(Clone, Copy, Debug, Default)]
struct OfferTotals {
    sold: f64,
    delivered: f64,
    revenue: f64,
}

struct LocalSeller {
    offer: u32,
    account: u32,
    position: u32,
}

struct LocalCurveGroup {
    price: f64,
    factor: f64,
    lane: u32,
    level: u32,
    sellers: Vec<LocalSeller>,
}

struct LocalBook {
    levels: Vec<(f64, Vec<u32>)>,
    curve_groups: Vec<LocalCurveGroup>,
    one_group_per_price: bool,
}

type LocalLevels = FxHashMap<(u32, u32), LocalBook>;

struct FairMemberTopology {
    acct_limit_idx: usize,
    spend_limit_idx: usize,
    qty_limit_idx: usize,
}

struct FairMember {
    order_idx: u32,
    qty_group: u32,
    spend_group: u32,
    acct: u32,
    wanted: f64,
    order_limit_idx: usize,
    acct_limit_idx: usize,
    spend_limit_idx: usize,
    qty_limit_idx: usize,
    order_budget: f64,
    max_unit_price: f64,
    cap_at_open: f64,
    cap_stamp: u32,
}

struct FairSegment {
    price: f64,
    level_idx: usize,
    curve_offers: Option<Vec<u32>>,
    curve_whole_pool: bool,
    curve_units: Option<f64>,
    factor_idx: Option<usize>,
}

struct FairCurveGroup {
    price: f64,
    level_idx: usize,
    offers: Option<Vec<u32>>,
    whole_pool: bool,
    factor: f64,
    remaining: f64,
    factor_idx: usize,
}

#[cfg_attr(feature = "parallel", derive(Clone))]
enum FairSuppliers {
    None,
    Static { level_idx: usize, cohort_pos: usize },
    Dynamic(Vec<u32>),
}

impl FairSuppliers {
    fn pool_index<'a>(&self, topology: &'a FairGroupTopology) -> Option<&'a RoutedPoolIndex> {
        match self {
            Self::Static {
                level_idx,
                cohort_pos,
            } => Some(&topology.cohorts_by_level[*level_idx][*cohort_pos]),
            _ => None,
        }
    }

    fn as_slice<'a>(&'a self, topology: &'a FairGroupTopology) -> Option<&'a [u32]> {
        match self {
            Self::Dynamic(offers) => Some(offers),
            _ => self.pool_index(topology).map(|pool| pool.offers.as_slice()),
        }
    }

    fn take_dynamic(&mut self) -> Option<Vec<u32>> {
        if matches!(self, Self::Dynamic(_)) {
            if let Self::Dynamic(offers) = std::mem::replace(self, Self::None) {
                return Some(offers);
            }
        }
        None
    }
}

struct FairRoutedLevel {
    suppliers: FairSuppliers,
    cohort_id: Option<usize>,
    stock: Option<BinPool>,
    scalar_offer: Option<u32>,
    scalar_open: f64,
    scalar_sold_per_weight: f64,
    scalar_remaining: f64,
    stock_total_open: f64,
    countries: Vec<(u32, f64)>,
    internal: FxHashMap<u32, Vec<(u32, f64)>>,
    seller_country: u32,
    sup_set_idx: u32,
}

impl FairRoutedLevel {
    fn new(
        suppliers: FairSuppliers,
        cohort_id: Option<usize>,
        country_rows: &mut Vec<Vec<(u32, f64)>>,
        internal_maps: &mut Vec<FxHashMap<u32, Vec<(u32, f64)>>>,
    ) -> Self {
        Self {
            suppliers,
            cohort_id,
            stock: None,
            scalar_offer: None,
            scalar_open: 0.0,
            scalar_sold_per_weight: 0.0,
            scalar_remaining: 0.0,
            stock_total_open: 0.0,
            countries: country_rows.pop().unwrap_or_default(),
            internal: internal_maps.pop().unwrap_or_default(),
            seller_country: NONE,
            sup_set_idx: NONE,
        }
    }

    fn take_routed(&mut self, take: f64, pool_avail: f64) {
        if let Some(stock) = &mut self.stock {
            stock.take(take);
        } else {
            self.scalar_sold_per_weight += take / self.scalar_open;
            self.scalar_remaining = if take == pool_avail {
                0.0
            } else {
                self.scalar_open * (1.0 - self.scalar_sold_per_weight).max(0.0)
            };
        }
    }
}

struct RoutedPoolIndex {
    cohort_id: usize,
    offers: Vec<u32>,
    positions: Vec<u32>,
    seller_country: u32,
    receipt_slot: usize,
}

struct FairGroupTopology {
    orders: Vec<u32>,
    #[cfg(feature = "parallel")]
    own_offer_orders: Vec<u32>,
    #[cfg(feature = "parallel")]
    wave_accounts: Vec<u32>,
    #[cfg(feature = "parallel")]
    wave_quantity_groups: Vec<u32>,
    #[cfg(feature = "parallel")]
    wave_spend_groups: Vec<u32>,
    routed: bool,
    member_limits: Vec<FairMemberTopology>,
    limit_count: usize,
    cohort_members: Vec<Vec<usize>>,
    cohorts_by_level: Vec<Vec<RoutedPoolIndex>>,
    factors_by_level: Vec<Vec<(f64, Vec<u32>)>>,
    factor_cohorts_by_level: Vec<Vec<Vec<(usize, Vec<u32>)>>>,
}

struct StaticTopology {
    lane_regions: Option<LaneRegions>,
    sorted_orders: Vec<u32>,
    phase0b_orders: Vec<u32>,
    deferred_reservation_qg: Vec<bool>,
    single_factors_by_level: Vec<Vec<Vec<(f64, Vec<u32>)>>>,
    freight_by_state: LocalLevels,
    home_by_country: LocalLevels,
    elig_covers_all_home: FxHashMap<(u32, u32, u32), bool>,
    spill_by_country: LocalLevels,
    fallback_levels: Vec<Option<(u32, LocalBook)>>,
    fallback_home: Vec<u32>,
    fallback_export: Vec<u32>,
    fair_groups: Vec<FairGroupTopology>,
    order_fair_group: Vec<u32>,
    outside_first_lanes: FxHashSet<(u32, u32)>,
    deferred_freight_by_prio: FxHashMap<u64, Vec<u32>>,
    freight_priority_markers: Vec<bool>,
    market_dispatch: Vec<bool>,
    after_market_orders: Vec<u32>,
}

impl StaticTopology {
    #[inline]
    fn is_outside_first(&self, acct: u32, lane: u32) -> bool {
        !self.outside_first_lanes.is_empty() && self.outside_first_lanes.contains(&(acct, lane))
    }
}

#[derive(Default)]
struct RunScratch {
    active_orders: Vec<u32>,
    active_freight: Vec<u32>,
    active_home: Vec<u32>,
    active_spill: Vec<u32>,
    active_fb: Vec<u32>,
    spillover_by_order: FxHashMap<u32, f64>,
    opening_budget: Vec<f64>,
    group_asked: Vec<f64>,
    group_counted: Vec<bool>,
    group_left: Vec<f64>,
    ran_deferred_prio: FxHashSet<u64>,
    deferred: Vec<u32>,
    waiting_state_freight: FxHashMap<u64, Vec<u32>>,
    waiting_prios: Vec<f64>,
    after_market: Vec<u32>,
    #[cfg(test)]
    unfiltered_phase_two: bool,
    #[cfg(all(test, feature = "parallel"))]
    sequential_clearing: bool,
    #[cfg(all(test, feature = "parallel"))]
    fair_wave_jobs: usize,
    #[cfg(all(test, feature = "parallel"))]
    region_jobs: usize,
    local_rows: Vec<u32>,
    local_curve: LocalCurveScratch,
    own_all: Vec<u32>,
    own_filtered: Vec<u32>,
    own_tier: Vec<u32>,
    single: SingleScratch,
    fair: FairScratch,
}

#[derive(Default)]
struct LocalCurveScratch {
    first_live_level: FxHashMap<usize, usize>,
    #[cfg(test)]
    disable_exhaustion_cache: bool,
    eligible_by_price: Vec<(f64, usize, usize)>,
    eligible_offers: Vec<u32>,
    members: Vec<u32>,
    member_ends: Vec<usize>,
    preference_groups: Vec<PreferenceGroup>,
    allocation: FairCurveAllocScratch,
}

#[derive(Default)]
struct SingleScratch {
    rows: Vec<(u32, f64)>,
    eligible_by_level: FxHashMap<(usize, usize, u32), LevelEligibility>,
    preference_offers: Vec<u32>,
    pref_groups: Vec<PreferenceGroup>,
    curve_alloc: FairCurveAllocScratch,
    curve_groups: Vec<SingleCurveGroup>,
    tier_index: FxHashMap<u64, usize>,
    tiers: Vec<(f64, Vec<u32>)>,
    named_group: Vec<u32>,
}

enum PlainPurchase<'a> {
    Pool,
    Subset(&'a [u32], f64),
    RoutedSingle(u32),
}

enum LevelEligibility {
    All,
    Subset(Vec<u32>),
}

struct SingleCurveGroup {
    price: f64,
    level_idx: usize,
    offers: Vec<u32>,
    whole_pool: bool,
    factor: f64,
    remaining: f64,
}

#[derive(Default)]
struct FairScratch {
    members: Vec<FairMember>,
    segments: Vec<FairSegment>,
    curve_groups: Vec<FairCurveGroup>,
    levels: Vec<FairRoutedLevel>,
    supplier_rows: Vec<Vec<u32>>,
    curve_rows: Vec<Vec<u32>>,
    preference_groups: Vec<PreferenceGroup>,
    curve_marks: Vec<u32>,
    curve_mark_epoch: u32,
    curve_alloc: FairCurveAllocScratch,
    limit_totals: Vec<f64>,
    limit_caps: Vec<f64>,
    limit_stamp: Vec<u32>,
    touched_limits: Vec<usize>,
    open_idx: Vec<usize>,
    live_caps: Vec<f64>,
    live_buf: Vec<usize>,
    prop_members: Vec<usize>,
    prop_level_idx: Vec<usize>,
    prop_units: Vec<f64>,
    prop_shares: Vec<f64>,
    active_members: Vec<usize>,
    live_cohort_members: Vec<Vec<usize>>,
    cohort_active_count: Vec<usize>,
    pools: Vec<BinPool>,
    internal_maps: Vec<FxHashMap<u32, Vec<(u32, f64)>>>,
    country_map: IndexMap<u32, f64>,
    country_rows: Vec<Vec<(u32, f64)>>,
}

#[derive(Default)]
struct FairCurveAllocScratch {
    // Local books already know the level of each selected price.
    levels: Vec<u32>,
    units: Vec<f64>,
    weights: Vec<f64>,
    by_cap: Vec<(usize, f64)>,
}

fn allocate_fair_curve_into(
    groups: &[PreferenceGroup],
    wanted: f64,
    budget: f64,
    sensitivity: f64,
    scratch: &mut FairCurveAllocScratch,
    weights: Option<&LanePriceWeights>,
) -> bool {
    scratch.units.resize(groups.len(), 0.0);
    if groups.is_empty() || !(wanted > 0.0) || !(budget > 0.0) {
        scratch.units.fill(0.0);
        return true;
    }
    // Clearing normally passes only live groups. Walk them directly and
    // use the general allocator if any group has no available stock.
    // Both dense paths overwrite every slot before reading the result.
    let mut min_price = f64::INFINITY;
    for group in groups {
        if !(group.remaining > 0.0) {
            let Some(units) = allocate_preference_groups(groups, wanted, budget, sensitivity)
            else {
                return false;
            };
            scratch.units = units;
            return true;
        }
        if group.unit_price < min_price {
            min_price = group.unit_price;
        }
    }
    if !(min_price > 0.0) || !min_price.is_finite() {
        return false;
    }
    scratch.weights.resize(groups.len(), 0.0);
    let mut supply = 0.0;
    let mut total_supply_spend = 0.0_f64;
    let mut open_units = 0.0;
    let mut open_spend = 0.0_f64;
    let cached_row = weights.and_then(|weights| weights.row(min_price).map(|row| (weights, row)));
    for (index, group) in groups.iter().enumerate() {
        let cached = cached_row.and_then(|(weights, (min_index, row))| {
            let level = scratch.levels.get(index).map(|&level| level as usize);
            let position = match level {
                Some(level) if weights.prices.get(level) == Some(&group.unit_price) => level,
                _ => *weights.indices.get(&group.unit_price.to_bits())?,
            };
            row.get(position.checked_sub(min_index)?).copied()
        });
        let price_weight =
            cached.unwrap_or_else(|| libm::pow(min_price / group.unit_price, sensitivity));
        let weight = group.remaining * price_weight * group.factor;
        if !(weight > 0.0) || !weight.is_finite() {
            return false;
        }
        scratch.weights[index] = weight;
        supply += group.remaining;
        total_supply_spend += group.remaining * group.unit_price;
        open_units += weight;
        open_spend += weight * group.unit_price;
    }
    let cash_cap = if total_supply_spend.is_finite() && budget < total_supply_spend {
        budget
    } else {
        f64::INFINITY
    };
    let integer_supply = wanted >= supply
        && !cash_cap.is_finite()
        && supply < (1_u64 << 53) as f64
        && (0..groups.len()).all(|index| {
            let remaining = groups[index].remaining;
            scratch.weights[index] == remaining && remaining.fract() == 0.0
        });
    if integer_supply {
        // With identical integral caps and weights, the sorted loop always has rate one.
        for (units, group) in scratch.units.iter_mut().zip(groups) {
            *units = group.remaining;
        }
    } else {
        let target_free = wanted.min(supply);
        let mut free_units = target_free;
        let mut free_cash = cash_cap;
        scratch.by_cap.clear();
        scratch.by_cap.extend(
            (0..groups.len())
                .map(|index| (index, groups[index].remaining / scratch.weights[index])),
        );
        let compare = |&(a, ra): &(usize, f64), &(b, rb): &(usize, f64)| {
            ra.partial_cmp(&rb)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| {
                    groups[a]
                        .unit_price
                        .partial_cmp(&groups[b].unit_price)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .then_with(|| a.cmp(&b))
        };
        match scratch.by_cap.as_mut_slice() {
            [_] => {}
            [first, second] => {
                if compare(first, second).is_gt() {
                    std::mem::swap(first, second);
                }
            }
            many => many.sort_by(compare),
        }
        for (n, &(index, _)) in scratch.by_cap.iter().enumerate() {
            let rem = groups[index].remaining;
            let w = scratch.weights[index];
            let rate_units = if open_units > 0.0 {
                free_units / open_units
            } else {
                0.0
            };
            let rate_cash = if free_cash.is_finite() && open_spend > 0.0 && open_spend.is_finite() {
                free_cash / open_spend
            } else {
                f64::INFINITY
            };
            let rate = rate_units.min(rate_cash);
            if rate * w >= rem {
                scratch.units[index] = rem;
                free_units = (free_units - rem).max(0.0);
                if free_cash.is_finite() {
                    free_cash = (free_cash - rem * groups[index].unit_price).max(0.0);
                }
                open_units -= w;
                open_spend -= w * groups[index].unit_price;
                continue;
            }
            for &(rest, _) in &scratch.by_cap[n..] {
                scratch.units[rest] = rate * scratch.weights[rest];
            }
            break;
        }
        let allocated_total: f64 = scratch.units.iter().sum();
        if groups.len() >= 2 && (wanted < supply || allocated_total < supply * (1.0 - 1e-12)) {
            let cutoff = (allocated_total * 1e-4).max((allocated_total * 1e-2).min(1e-2));
            let mut kept_count = 0usize;
            let mut kept_supply = 0.0_f64;
            let mut kept_spend = 0.0_f64;
            let mut open_units_kept = 0.0;
            let mut open_spend_kept = 0.0;
            for (index, (&units, group)) in scratch.units.iter().zip(groups).enumerate() {
                if units >= cutoff {
                    kept_count += 1;
                    kept_supply += group.remaining;
                    kept_spend += group.remaining * group.unit_price;
                    open_units_kept += scratch.weights[index];
                    open_spend_kept += scratch.weights[index] * group.unit_price;
                }
            }
            if kept_count > 0
                && kept_count < groups.len()
                && (kept_supply >= target_free || (cash_cap.is_finite() && kept_spend >= cash_cap))
            {
                scratch
                    .by_cap
                    .retain(|&(index, _)| scratch.units[index] >= cutoff);
                scratch.units.fill(0.0);
                let mut free_units_kept = target_free;
                let mut free_cash_kept = cash_cap;
                for (n, &(index, _)) in scratch.by_cap.iter().enumerate() {
                    let rem = groups[index].remaining;
                    let w = scratch.weights[index];
                    let rate_units = if open_units_kept > 0.0 {
                        free_units_kept / open_units_kept
                    } else {
                        0.0
                    };
                    let rate_cash = if free_cash_kept.is_finite()
                        && open_spend_kept > 0.0
                        && open_spend_kept.is_finite()
                    {
                        free_cash_kept / open_spend_kept
                    } else {
                        f64::INFINITY
                    };
                    let rate = rate_units.min(rate_cash);
                    if rate * w >= rem {
                        scratch.units[index] = rem;
                        free_units_kept = (free_units_kept - rem).max(0.0);
                        if free_cash_kept.is_finite() {
                            free_cash_kept =
                                (free_cash_kept - rem * groups[index].unit_price).max(0.0);
                        }
                        open_units_kept -= w;
                        open_spend_kept -= w * groups[index].unit_price;
                        continue;
                    }
                    for &(rest, _) in &scratch.by_cap[n..] {
                        scratch.units[rest] = rate * scratch.weights[rest];
                    }
                    break;
                }
            }
        }
    }
    let spend: f64 = scratch
        .units
        .iter()
        .zip(groups)
        .map(|(&units, g)| units * g.unit_price)
        .sum();
    let fit = if spend > budget {
        (budget / spend) * (1.0 - 1e-12)
    } else {
        1.0
    };
    for (units, g) in scratch.units.iter_mut().zip(groups) {
        *units = (*units * fit).min(g.remaining);
    }
    true
}

impl BinMarket {
    #[inline]
    fn is_state_first_comm(&self, ci: u32) -> bool {
        if self.state_first_comm_mask != 0 {
            ci < 32 && (self.state_first_comm_mask & (1u32 << ci)) != 0
        } else {
            self.freight_comm != NONE && ci == self.freight_comm
        }
    }

    fn trade_flow_summary(
        &self,
        order_kinds: &[u32],
        kind_count: usize,
    ) -> Result<Vec<f64>, String> {
        if order_kinds.len() != self.num_orders
            || kind_count == 0
            || order_kinds.iter().any(|&kind| kind as usize >= kind_count)
        {
            return Err("Invalid trade flow summary kinds".to_string());
        }
        let Some(summary) = &self.flow_summary else {
            return self.legacy_trade_flow_summary(order_kinds, kind_count);
        };
        if self.order_kinds != order_kinds || self.kind_count != kind_count {
            return Err("Trade flow summary kinds changed after settlement".to_string());
        }
        let mut cross = summary.cross.clone();
        if let Some(index) = summary.last_cross {
            *cross.get_index_mut(index).unwrap().1 += summary.last_amount;
        }
        let mut out = Vec::with_capacity(
            1 + summary.sold_by_kind.len()
                + summary.sale_units.len()
                + summary.sale_amount.len()
                + summary.order_amount.len()
                + cross.len() * 5,
        );
        out.push(cross.len() as f64);
        out.extend_from_slice(&summary.sold_by_kind);
        out.extend_from_slice(&summary.sale_units);
        out.extend_from_slice(&summary.sale_amount);
        out.extend_from_slice(&summary.order_amount);
        for ((account, buyer, seller, comm), amount) in cross {
            out.extend([
                account as f64,
                buyer as f64,
                seller as f64,
                comm as f64,
                amount,
            ]);
        }
        Ok(out)
    }

    #[inline]
    fn record_flow(&mut self, order_idx: u32, offer_idx: u32, units: f64, unit_price: f64) {
        if self.flow_summary.is_none() {
            return;
        }
        self.flush_pooled_trades();
        self.record_flow_now(order_idx, offer_idx, units, unit_price);
    }

    #[inline]
    fn record_flow_now(&mut self, order_idx: u32, offer_idx: u32, units: f64, unit_price: f64) {
        if self.flow_summary.is_none() {
            return;
        }
        if !(units > 0.0) {
            return;
        }
        let oi = order_idx as usize;
        let fi = offer_idx as usize;
        if self.offer_acct[fi] == self.order_acct[oi] {
            return;
        }
        self.add_contract_flow(oi, fi, units);
        let buyer = self.flow_buyer(oi);
        let summary = self.flow_summary.as_mut().unwrap();
        let amount = units * unit_price;
        summary.sold_by_kind[fi * self.kind_count + buyer.kind] += units;
        if units.is_finite() && amount.is_finite() && amount > 0.0 {
            summary.sale_units[fi] += units;
            summary.sale_amount[fi] += amount;
        }
        if amount > 0.0 {
            summary.order_amount[oi] += amount;
            let seller = self.offer_country[fi];
            if seller != NONE && buyer.country != NONE && seller != buyer.country {
                summary.select_cross_buyer(buyer);
                summary.record_cross(buyer, seller, amount);
            }
        }
    }

    #[inline]
    fn flow_buyer(&self, order: usize) -> FlowBuyer {
        FlowBuyer {
            order,
            account: self.order_acct[order],
            country: self.order_country[order],
            commodity: self.order_comm[order],
            kind: self.order_kinds[order] as usize,
        }
    }

    fn record_pool_flow(
        &mut self,
        order: u32,
        price: f64,
        share: PoolShare,
        routed: Option<&BinPool>,
        lane: usize,
        level: usize,
    ) {
        let buyer = self.flow_buyer(order as usize);
        let pool = routed.unwrap_or(&self.lane_levels[lane][level].pool);
        if self.contract_buyer_mask[buyer.account as usize] {
            for (&offer, &weight) in pool.offer_idxs.iter().zip(&pool.weights) {
                let fi = offer as usize;
                let seller = self.offer_acct[fi];
                if seller == buyer.account || !self.contract_seller_mask[seller as usize] {
                    continue;
                }
                let units = share.units(weight);
                if units > 0.0 {
                    add_contract_pair_units(
                        &self.contract_pair_index,
                        &mut self.contract_pair_rows,
                        buyer.account,
                        seller,
                        buyer.commodity,
                        self.offer_state[fi],
                        units,
                    );
                }
            }
        }
        self.flow_summary.as_mut().unwrap().record_pool(
            buyer,
            pool,
            share,
            price,
            self.kind_count,
            &self.offer_acct,
            &self.offer_country,
        );
    }

    #[inline]
    fn release_flow(&mut self, order_idx: u32, offer_idx: u32, units: f64, unit_price: f64) {
        if self.flow_summary.is_none() {
            return;
        }
        let oi = order_idx as usize;
        let fi = offer_idx as usize;
        if self.offer_acct[fi] == self.order_acct[oi] {
            return;
        }
        self.subtract_contract_flow(oi, fi, units);
        let summary = self.flow_summary.as_mut().unwrap();
        let amount = units * unit_price;
        summary.sold_by_kind[fi * self.kind_count + self.order_kinds[oi] as usize] -= units;
        if amount > 0.0 {
            summary.sale_units[fi] -= units;
            summary.sale_amount[fi] -= amount;
            summary.order_amount[oi] -= amount;
            let seller = self.offer_country[fi];
            let buyer = self.order_country[oi];
            if seller != NONE && buyer != NONE && seller != buyer {
                let key = (self.order_acct[oi], buyer, seller, self.order_comm[oi]);
                if let Some((index, _, value)) = summary.cross.get_full_mut(&key) {
                    if summary.last_cross == Some(index) {
                        summary.last_amount -= amount;
                    } else {
                        *value -= amount;
                    }
                }
            }
        }
    }

    #[inline]
    fn add_contract_flow(&mut self, oi: usize, fi: usize, units: f64) {
        let buyer = self.order_acct[oi];
        let seller = self.offer_acct[fi];
        if !self.contract_buyer_mask[buyer as usize] || !self.contract_seller_mask[seller as usize]
        {
            return;
        }
        add_contract_pair_units(
            &self.contract_pair_index,
            &mut self.contract_pair_rows,
            buyer,
            seller,
            self.order_comm[oi],
            self.offer_state[fi],
            units,
        );
    }

    #[inline]
    fn subtract_contract_flow(&mut self, oi: usize, fi: usize, units: f64) {
        let buyer = self.order_acct[oi];
        let seller = self.offer_acct[fi];
        if !self.contract_buyer_mask[buyer as usize] || !self.contract_seller_mask[seller as usize]
        {
            return;
        }
        let comm = self.order_comm[oi];
        if let Some(&index) = self.contract_pair_index.get(&(buyer, seller, comm, NONE)) {
            self.contract_pair_rows[index].units -= units;
        }
        let state = self.offer_state[fi];
        if state != NONE {
            if let Some(&index) = self.contract_pair_index.get(&(buyer, seller, comm, state)) {
                self.contract_pair_rows[index].units -= units;
            }
        }
    }

    fn legacy_trade_flow_summary(
        &self,
        order_kinds: &[u32],
        kind_count: usize,
    ) -> Result<Vec<f64>, String> {
        if order_kinds.len() != self.num_orders
            || kind_count == 0
            || order_kinds.iter().any(|&kind| kind as usize >= kind_count)
        {
            return Err("Invalid trade flow summary kinds".to_string());
        }
        let mut pools: Vec<Vec<(BinPool, Vec<f64>)>> = Vec::with_capacity(self.num_lanes);
        for lane in &self.lane_levels {
            let mut levels = Vec::with_capacity(lane.len());
            for level in lane {
                let mut pool = BinPool::with_capacity(level.pool.offer_idxs.len());
                for &fi in &level.pool.offer_idxs {
                    pool.add(fi, self.offer_avail_open[fi as usize]);
                }
                levels.push((pool, Vec::new()));
            }
            pools.push(levels);
        }
        let mut sold_by_kind = vec![0.0; self.num_offers * kind_count];
        let mut sale_units = vec![0.0; self.num_offers];
        let mut sale_amount = vec![0.0; self.num_offers];
        let mut order_amount = vec![0.0; self.num_orders];
        let mut cross: IndexMap<(u32, u32, u32, u32), f64> = IndexMap::new();
        let mut last_cross: Option<(u32, u32, u32, u32)> = None;
        let mut last_amount = 0.0;
        let mut candidates = Vec::new();
        for fill in &self.fills {
            let oi = fill.order_idx as usize;
            let reserved = if fill.reserved_units.is_nan() {
                fill.units
            } else {
                fill.reserved_units
            };
            if !reserved.is_finite() || reserved < fill.units {
                return Err("Invalid producer trade reservation".to_string());
            }
            let share = if reserved > 0.0 {
                fill.units / reserved
            } else {
                0.0
            };
            let book = if fill.spill_book == NONE {
                self.order_book[oi]
            } else {
                fill.spill_book
            };
            let Some(&lane) = self.lane_by_comm_book.get(&(self.order_comm[oi], book)) else {
                continue;
            };
            let lane = lane as usize;
            let internal = (fill.flags & FL_INTERNAL) != 0;
            let flags = self.order_flags[oi];
            let at_posted_price = !internal
                && fill.spill_book == NONE
                && (flags & (OF_HAS_SUPPLIER_OFFER_ID | OF_HAS_CONTRACT_PRICE)) == 0;
            let can_pool = !internal
                && fill.seller_state == NONE
                && (fill.flags & FL_HOME_COUNTRY) == 0
                && fill.spill_book == NONE
                && fill.sup_set_idx == NONE
                && self.order_elig_set[oi] == NONE
                && (!self.has_blocked || self.blocked_adj[self.order_acct[oi] as usize].is_empty())
                && (flags & (OF_HAS_SUPPLIER_OFFER_ID | OF_HAS_CONTRACT_PRICE)) == 0;
            candidates.clear();
            if fill.sup_set_idx != NONE {
                for &fi in self.sup_sets.get(fill.sup_set_idx) {
                    if self.offer_lane[fi as usize] == lane as u32
                        && (!at_posted_price || self.offer_price[fi as usize] == fill.unit_price)
                        && !candidates.contains(&fi)
                    {
                        candidates.push(fi);
                    }
                }
                candidates.sort_by(|&a, &b| {
                    self.offer_price[a as usize]
                        .partial_cmp(&self.offer_price[b as usize])
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| {
                            self.offer_id_rank[a as usize].cmp(&self.offer_id_rank[b as usize])
                        })
                });
            } else if at_posted_price {
                if let Some(level) = self.lane_levels[lane]
                    .iter()
                    .find(|level| level.price == fill.unit_price)
                {
                    candidates.extend_from_slice(&level.summary_order);
                }
            } else {
                candidates.extend_from_slice(&self.lane_offers_sorted[lane]);
            }
            candidates.retain(|&fi| {
                let f = fi as usize;
                if (self.offer_acct[f] == self.order_acct[oi]) != internal {
                    return false;
                }
                if !self.may_trade(fill.order_idx, fi) {
                    return false;
                }
                if (flags & OF_HAS_SUPPLIER_OFFER_ID) != 0 && self.order_supplier[oi] != fi {
                    return false;
                }
                let fallback = (self.order_fb_start[oi] as usize
                    ..(self.order_fb_start[oi] + self.order_fb_len[oi]) as usize)
                    .any(|pos| self.fb_offers[pos] == fi);
                if self.order_elig_set[oi] != NONE
                    && !self.elig_contains(self.order_elig_set[oi], fi)
                    && !fallback
                {
                    return false;
                }
                if fill.seller_state != NONE && self.offer_state[f] != fill.seller_state {
                    return false;
                }
                if (fill.flags & FL_HOME_COUNTRY) != 0
                    && self.offer_country[f] != self.order_country[oi]
                {
                    return false;
                }
                if fill.spill_book != NONE
                    && self.offer_country[f] != self.order_country[oi]
                    && !fallback
                {
                    return false;
                }
                if (fill.flags & FL_HAS_OWN_TIER) != 0
                    && self.own_tier_of(fill.order_idx, fi) != ((fill.flags >> 4) & 3)
                {
                    return false;
                }
                if (fill.flags & FL_SKIP_OUTSIDE_FIRST) != 0
                    && (self.offer_flags[f] & FF_SELL_OUTSIDE_FIRST) != 0
                {
                    return false;
                }
                if !at_posted_price
                    && !internal
                    && (if (flags & OF_HAS_CONTRACT_PRICE) != 0 {
                        self.order_contract_price[oi]
                    } else {
                        self.offer_price[f]
                    }) != fill.unit_price
                {
                    return false;
                }
                true
            });
            if candidates.is_empty() {
                continue;
            }
            let pooled = can_pool.then(|| self.offer_loc[candidates[0] as usize]);
            let total = if let Some((pool_lane, level, _)) = pooled {
                pools[pool_lane as usize][level as usize].0.total
            } else {
                let mut sum = 0.0;
                for &fi in &candidates {
                    let (pool_lane, level, pos) = self.offer_loc[fi as usize];
                    sum += pools[pool_lane as usize][level as usize]
                        .0
                        .remaining_at(pos as usize);
                }
                sum
            };
            if !(total > 0.0) {
                continue;
            }
            let fill_units = reserved.min(total);
            if let Some((pool_lane, level, _)) = pooled {
                if !(share > 0.0) {
                    pools[pool_lane as usize][level as usize].0.take(fill_units);
                    continue;
                }
            }
            let ratio = fill_units / total;
            for &fi in &candidates {
                let f = fi as usize;
                let (pool_lane, level, pos) = self.offer_loc[f];
                let (pool, accrued) = &mut pools[pool_lane as usize][level as usize];
                let available = pool.remaining_at(pos as usize);
                let units = available.min(ratio * available);
                if !(units > 0.0) {
                    continue;
                }
                if pooled.is_none() {
                    pool.set_remaining_pos(pos as usize, (available - units).max(0.0), accrued);
                }
                if !(share > 0.0) {
                    continue;
                }
                let accepted = units * share;
                if internal {
                    continue;
                }
                let amount = accepted * fill.unit_price;
                let kind = order_kinds[oi] as usize;
                let slot = f * kind_count + kind;
                sold_by_kind[slot] += accepted;
                if self.offer_acct[f] != self.order_acct[oi]
                    && accepted.is_finite()
                    && amount.is_finite()
                    && amount > 0.0
                {
                    sale_units[f] += accepted;
                    sale_amount[f] += amount;
                }
                if amount > 0.0 {
                    order_amount[oi] += amount;
                    let seller = self.offer_country[f];
                    let buyer = self.order_country[oi];
                    if seller != NONE && buyer != NONE && seller != buyer {
                        let key = (self.order_acct[oi], buyer, seller, self.order_comm[oi]);
                        if last_cross == Some(key) {
                            last_amount += amount;
                        } else {
                            if let Some(previous) = last_cross {
                                *cross.entry(previous).or_insert(0.0) += last_amount;
                            }
                            last_cross = Some(key);
                            last_amount = amount;
                        }
                    }
                }
            }
            if let Some((pool_lane, level, _)) = pooled {
                pools[pool_lane as usize][level as usize].0.take(fill_units);
            }
        }
        if let Some(key) = last_cross {
            *cross.entry(key).or_insert(0.0) += last_amount;
        }
        let mut out = Vec::with_capacity(
            1 + sold_by_kind.len()
                + sale_units.len()
                + sale_amount.len()
                + order_amount.len()
                + cross.len() * 5,
        );
        out.push(cross.len() as f64);
        out.extend(sold_by_kind);
        out.extend(sale_units);
        out.extend(sale_amount);
        out.extend(order_amount);
        for ((account, buyer, seller, comm), amount) in cross {
            out.extend([
                account as f64,
                buyer as f64,
                seller as f64,
                comm as f64,
                amount,
            ]);
        }
        Ok(out)
    }

    fn reset(
        &mut self,
        cash_open: &[f64],
        credit_open: &[f64],
        qty_max: &[f64],
        spend_max: &[f64],
    ) {
        self.cash.copy_from_slice(cash_open);
        self.budgets.copy_from_slice(cash_open);
        self.floors.fill(0.0);
        self.has_credit.fill(false);
        for i in 0..self.num_accounts {
            if credit_open[i] > 0.0 {
                self.budgets[i] += credit_open[i];
                self.floors[i] = -credit_open[i];
                self.has_credit[i] = true;
            }
        }
        let reset_lane = |levels: &mut Vec<PoolLevel>, active: &mut ActiveLevels, open: &[f64]| {
            for (index, level) in levels.iter_mut().enumerate() {
                level.pool.reset(open);
                active.set(index, level.pool.total > 0.0);
                level.accrued_sold.clear();
                level.accrued_dirty = false;
                level.country_shares = None;
            }
        };
        #[cfg(feature = "parallel")]
        let parallel_reset =
            self.lane_levels.len() >= 2 && crate::pool().current_num_threads() > 1 && {
                let mut dirty_levels = 0usize;
                'scan: for levels in &self.lane_levels {
                    for level in levels {
                        if level.pool.dirty {
                            dirty_levels += 1;
                            if dirty_levels >= 64 {
                                break 'scan;
                            }
                        }
                    }
                }
                dirty_levels >= 64
            };
        #[cfg(feature = "parallel")]
        if parallel_reset {
            use rayon::prelude::*;
            let open = &self.offer_avail_open;
            crate::pool().install(|| {
                self.lane_levels
                    .par_iter_mut()
                    .zip(self.active_levels.par_iter_mut())
                    .for_each(|(levels, active)| reset_lane(levels, active, open));
            });
        } else {
            for (levels, active) in self.lane_levels.iter_mut().zip(&mut self.active_levels) {
                reset_lane(levels, active, &self.offer_avail_open);
            }
        }
        #[cfg(not(feature = "parallel"))]
        for (levels, active) in self.lane_levels.iter_mut().zip(&mut self.active_levels) {
            reset_lane(levels, active, &self.offer_avail_open);
        }
        self.offer_int_deliv.fill(0.0);
        self.offer_int_val.fill(f64::NAN);
        self.offer_totals.fill(OfferTotals::default());
        self.order_deliv.fill(0.0);
        self.order_cost.fill(0.0);
        self.order_int_cost.fill(f64::NAN);
        self.order_int_deliv.fill(f64::NAN);
        self.carried_present.fill(false);
        self.carried_wanted.fill(0.0);
        self.carried_budget.fill(0.0);
        self.qty_group_rem.copy_from_slice(qty_max);
        self.spend_group_rem.copy_from_slice(spend_max);
        self.trade_count = 0;
        self.fills.clear();
        self.sup_sets.clear();
        self.routed_sup_sets.clear();
        self.prices.clear();
        self.internal_deliv.clear();
        if self.tracked && self.delivered_across.is_empty() {
            let slots =
                self.across_country_count * self.across_country_count * self.across_comm_count;
            self.delivered_across.resize(slots, 0.0);
            self.across_seen.resize(slots, false);
        }
        for &slot in &self.across_touched {
            self.delivered_across[slot] = 0.0;
            self.across_seen[slot] = false;
        }
        self.across_touched.clear();
        self.country_books.clear();
        self.regional_books.clear();
        self.whole_purchases.clear();
        self.whole_refunded_lanes.clear();
        self.pooled_dirty_offers.clear();
        self.pooled_trades.clear();
        self.pooled_routes.clear();
        self.pooled_delivery_pending = false;
        self.compact_fallback = false;
        if self.track_flows && !self.omit_fills && self.kind_count > 0 {
            let sold_len = self.num_offers * self.kind_count;
            let cross_slots_len = self.across_country_count.min(1024);
            if let Some(summary) = &mut self.flow_summary {
                let reset_f64 = |buf: &mut Vec<f64>, len: usize| {
                    if buf.len() == len {
                        buf.fill(0.0);
                    } else {
                        buf.clear();
                        buf.resize(len, 0.0);
                    }
                };
                reset_f64(&mut summary.sold_by_kind, sold_len);
                reset_f64(&mut summary.sale_units, self.num_offers);
                reset_f64(&mut summary.sale_amount, self.num_offers);
                reset_f64(&mut summary.order_amount, self.num_orders);
                summary.cross.clear();
                summary.last_cross = None;
                summary.last_amount = 0.0;
                summary.cross_buyer = None;
                if summary.cross_slots.len() == cross_slots_len {
                    summary.cross_slots.fill((usize::MAX, 0));
                } else {
                    summary.cross_slots.clear();
                    summary.cross_slots.resize(cross_slots_len, (usize::MAX, 0));
                }
                summary.cross_generation = 0;
                summary.last_seller = NONE;
            } else {
                self.flow_summary = Some(FlowSummary {
                    sold_by_kind: vec![0.0; sold_len],
                    sale_units: vec![0.0; self.num_offers],
                    sale_amount: vec![0.0; self.num_offers],
                    order_amount: vec![0.0; self.num_orders],
                    cross: IndexMap::new(),
                    last_cross: None,
                    last_amount: 0.0,
                    cross_buyer: None,
                    cross_slots: vec![(usize::MAX, 0); cross_slots_len],
                    cross_generation: 0,
                    last_seller: NONE,
                });
            }
        } else {
            self.flow_summary = None;
        }
        for row in &mut self.contract_pair_rows {
            row.units = 0.0;
        }
    }

    fn compile_local_book(&self, levels: Vec<(f64, Vec<u32>)>) -> LocalBook {
        let mut curve_groups: Vec<LocalCurveGroup> = Vec::new();
        if self.has_demand_curve {
            let mut flat: Vec<u32> = levels
                .iter()
                .flat_map(|(_, offers)| offers.iter().copied())
                .collect();
            flat.sort_by_key(|&fi| self.offer_id_rank[fi as usize]);
            let mut group_index = FxHashMap::default();
            for fi in flat {
                let price = self.offer_price[fi as usize];
                let factor = if self.has_pref_factors {
                    self.pref_factor[self.offer_acct[fi as usize] as usize]
                } else {
                    1.0
                };
                let (lane, level, position) = self.offer_loc[fi as usize];
                let group = *group_index
                    .entry((price.to_bits(), factor.to_bits()))
                    .or_insert_with(|| {
                        let index = curve_groups.len();
                        curve_groups.push(LocalCurveGroup {
                            price,
                            factor,
                            lane,
                            level,
                            sellers: Vec::new(),
                        });
                        index
                    });
                let group = &mut curve_groups[group];
                // A fallback book may contain a seller from another level.
                // Cache only stable locations, never the changing stock.
                group.sellers.push(LocalSeller {
                    offer: fi,
                    account: self.offer_acct[fi as usize],
                    position: if group.lane == lane && group.level == level {
                        position
                    } else {
                        NONE
                    },
                });
            }
        }
        curve_groups.sort_by(|a, b| {
            a.price
                .partial_cmp(&b.price)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| {
                    a.factor
                        .partial_cmp(&b.factor)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
        });
        // Each group partitions a level by preference factor. If prices are
        // strictly increasing, each group already covers its entire level.
        // Keep the general path for ties (including signed zero).
        let one_group_per_price = curve_groups
            .windows(2)
            .all(|pair| pair[0].price < pair[1].price);
        LocalBook {
            levels,
            curve_groups,
            one_group_per_price,
        }
    }

    fn compile_local_books(
        &self,
        raw: FxHashMap<(u32, u32), IndexMap<u64, Vec<u32>>>,
        sort_offers: bool,
    ) -> LocalLevels {
        let mut books: Vec<_> = raw.into_iter().collect();
        books.sort_unstable_by_key(|&(key, _)| key);
        crate::map_ordered(books, |(key, raw)| {
            let mut levels: Vec<_> = raw
                .into_iter()
                .map(|(bits, mut offers)| {
                    if sort_offers {
                        offers.sort_by_key(|&fi| self.offer_id_rank[fi as usize]);
                    }
                    (f64::from_bits(bits), offers)
                })
                .collect();
            levels.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            (key, self.compile_local_book(levels))
        })
        .into_iter()
        .collect()
    }

    fn build_topology(&self) -> StaticTopology {
        let mut spill_raw: FxHashMap<(u32, u32), IndexMap<u64, Vec<u32>>> = FxHashMap::default();
        for lane in 0..self.num_lanes {
            for &fi in &self.lane_offers_sorted[lane] {
                let country = self.offer_country[fi as usize];
                spill_raw
                    .entry((lane as u32, country))
                    .or_default()
                    .entry(self.offer_price[fi as usize].to_bits())
                    .or_default()
                    .push(fi);
            }
        }
        let spill_by_country = self.compile_local_books(spill_raw, false);
        let fallback_levels = |oi: usize, home: bool| {
            let mut raw: IndexMap<u64, Vec<u32>> = IndexMap::new();
            let mut book = NONE;
            let start = self.order_fb_start[oi] as usize;
            let end = start + self.order_fb_len[oi] as usize;
            for pos in start..end {
                let fi = self.fb_offers[pos];
                if fi == NONE || self.offer_comm[fi as usize] != self.order_comm[oi] {
                    continue;
                }
                if (self.offer_country[fi as usize] == self.order_country[oi]) != home {
                    continue;
                }
                if book == NONE {
                    book = self.offer_book[fi as usize];
                }
                if self.offer_book[fi as usize] != book {
                    continue;
                }
                raw.entry(self.offer_price[fi as usize].to_bits())
                    .or_default()
                    .push(fi);
            }
            if book == NONE {
                return None;
            }
            let mut levels: Vec<_> = raw
                .into_iter()
                .map(|(bits, offers)| (f64::from_bits(bits), offers))
                .collect();
            levels.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            Some((book, self.compile_local_book(levels)))
        };
        let mut fallback_sets: FxHashMap<(u32, u32, u32, u32, bool), u32> = FxHashMap::default();
        let mut fallback_shared = Vec::new();
        let mut fallback_home = Vec::with_capacity(self.num_orders);
        let mut fallback_export = Vec::with_capacity(self.num_orders);
        for oi in 0..self.num_orders {
            for home in [true, false] {
                let index = if self.order_fb_len[oi] == 0 {
                    NONE
                } else {
                    let key = (
                        self.order_fb_start[oi],
                        self.order_fb_len[oi],
                        self.order_comm[oi],
                        self.order_country[oi],
                        home,
                    );
                    *fallback_sets.entry(key).or_insert_with(|| {
                        let index = fallback_shared.len() as u32;
                        fallback_shared.push(fallback_levels(oi, home));
                        index
                    })
                };
                if home {
                    fallback_home.push(index);
                } else {
                    fallback_export.push(index);
                }
            }
        }
        // Index freight_by_state (all state-first domestic services): (lane_idx, state_idx) -> sorted levels
        let has_state_first = self.state_first_comm_mask != 0 || self.freight_comm != NONE;
        let freight_by_state = if has_state_first {
            let mut raw: FxHashMap<(u32, u32), IndexMap<u64, Vec<u32>>> = FxHashMap::default();
            for fi in 0..self.num_offers {
                if !self.is_state_first_comm(self.offer_comm[fi]) || self.offer_state[fi] == NONE {
                    continue;
                }
                raw.entry((self.offer_lane[fi], self.offer_state[fi]))
                    .or_default()
                    .entry(self.offer_price[fi].to_bits())
                    .or_default()
                    .push(fi as u32);
            }
            self.compile_local_books(raw, true)
        } else {
            LocalLevels::default()
        };

        // Index home_by_country if any order has homeCountryFirst
        let any_home_first = (0..self.num_orders).any(|oi| {
            (self.order_flags[oi] & OF_HOME_COUNTRY_FIRST) != 0 && self.order_country[oi] != NONE
        });
        let home_by_country = if any_home_first {
            let mut raw: FxHashMap<(u32, u32), IndexMap<u64, Vec<u32>>> = FxHashMap::default();
            for fi in 0..self.num_offers {
                let oc = self.offer_country[fi];
                if oc == NONE {
                    continue;
                }
                raw.entry((self.offer_lane[fi], oc))
                    .or_default()
                    .entry(self.offer_price[fi].to_bits())
                    .or_default()
                    .push(fi as u32);
            }
            self.compile_local_books(raw, true)
        } else {
            LocalLevels::default()
        };
        let mut elig_covers_all_home = FxHashMap::default();
        for oi in 0..self.num_orders {
            let elig = self.order_elig_set[oi];
            let lane = self.order_lane[oi];
            let country = self.order_country[oi];
            if elig == NONE
                || country == NONE
                || (self.order_flags[oi] & OF_HOME_COUNTRY_FIRST) == 0
            {
                continue;
            }
            elig_covers_all_home
                .entry((elig, lane, country))
                .or_insert_with(|| {
                    home_by_country.get(&(lane, country)).is_some_and(|book| {
                        book.levels.iter().all(|(_, offers)| {
                            offers.iter().all(|&fi| self.elig_contains(elig, fi))
                        })
                    })
                });
        }

        let sorted_orders = &self.sorted_orders;
        // Scope sellOutsideFirst deferral to the specific (account, lane) that has
        // a sellOutsideFirst offer so flagging one sector never defers unrelated inputs.
        let mut outside_first_lanes: FxHashSet<(u32, u32)> = FxHashSet::default();
        if self.own_sites_first {
            for fi in 0..self.num_offers {
                if (self.offer_flags[fi] & FF_SELL_OUTSIDE_FIRST) != 0 {
                    outside_first_lanes.insert((self.offer_acct[fi], self.offer_lane[fi]));
                }
            }
        }
        // Phase 0b: high-priority named supplier reservations (priority > 1) settle
        // before Phase 1 state-first freight and Phase 1b home-country-first.
        // Reservations that stay deferred protect their quantityGroup from Phase 1/1b.
        let mut phase0b_orders: Vec<u32> = Vec::new();
        let mut deferred_reservation_qg = vec![false; self.qty_group_rem.len()];
        for &order_idx in sorted_orders {
            let oi = order_idx as usize;
            let of = self.order_flags[oi];
            if (of & OF_HAS_SUPPLIER_OFFER_ID) == 0 || (of & OF_AFTER_MARKET) != 0 {
                continue;
            }
            let acct = self.order_acct[oi];
            let sup_fi = self.order_supplier[oi];
            let is_own_sell_outside = self.own_sites_first
                && sup_fi != NONE
                && sup_fi != UNKNOWN_SUPPLIER
                && self.offer_acct[sup_fi as usize] == acct
                && (self.offer_flags[sup_fi as usize] & FF_SELL_OUTSIDE_FIRST) != 0;
            let can_run_phase0b = self.order_priority[oi] > 1.0
                && !self.market_first[acct as usize]
                && !is_own_sell_outside;
            if can_run_phase0b {
                phase0b_orders.push(order_idx);
            } else {
                let qg = self.order_qty_group[oi];
                if qg != NONE {
                    deferred_reservation_qg[qg as usize] = true;
                }
            }
        }
        // Build fair groups (exact key from rules.ts)
        let mut fair_group_buckets: FxHashMap<(u32, u64, bool, bool), Vec<u32>> =
            FxHashMap::default();
        for &order_idx in sorted_orders {
            let oi = order_idx as usize;
            let of = self.order_flags[oi];
            if (of & OF_FAIR_SHARE) == 0
                || (of & (OF_HAS_SUPPLIER_OFFER_ID | OF_HAS_CONTRACT_PRICE)) != 0
            {
                continue;
            }
            let acct = self.order_acct[oi];
            let is_mf = self.market_first[acct as usize]
                || (!outside_first_lanes.is_empty()
                    && outside_first_lanes.contains(&(acct, self.order_lane[oi])));
            let is_def_state = (of & OF_STATE_FIRST_AFTER_HIGHER) != 0
                && self.is_state_first_comm(self.order_comm[oi])
                && self.order_state[oi] != NONE
                && (of & OF_AFTER_MARKET) == 0;
            fair_group_buckets
                .entry((
                    self.order_lane[oi],
                    self.order_priority[oi].to_bits(),
                    is_mf,
                    is_def_state,
                ))
                .or_default()
                .push(order_idx);
        }
        let mut group_orders: Vec<_> = fair_group_buckets
            .into_values()
            .filter(|orders| orders.len() > 1)
            .collect();
        group_orders.sort_unstable_by_key(|orders| orders[0]);
        let mut order_fair_group = vec![NONE; self.num_orders];
        for (gidx, group) in group_orders.iter().enumerate() {
            for &oi in group {
                order_fair_group[oi as usize] = gidx as u32;
            }
        }
        let mut fair_groups =
            crate::map_ordered(group_orders, |group| self.build_fair_group_topology(group));

        // Phase 2: Ordinary pass with deferred state-first freight & marketFirst/outsideFirst
        let is_deferred_state_freight = |oi: usize, this: &BinMarket| -> bool {
            let of = this.order_flags[oi];
            (of & OF_STATE_FIRST_AFTER_HIGHER) != 0
                && this.is_state_first_comm(this.order_comm[oi])
                && this.order_state[oi] != NONE
                && (of & OF_AFTER_MARKET) == 0
        };

        let mut deferred_freight_by_prio: FxHashMap<u64, Vec<u32>> = FxHashMap::default();
        for &order_idx in sorted_orders {
            let oi = order_idx as usize;
            if is_deferred_state_freight(oi, self) {
                deferred_freight_by_prio
                    .entry(self.order_priority[oi].to_bits())
                    .or_default()
                    .push(order_idx);
            }
        }
        let mut freight_priority_markers = vec![false; self.num_orders];
        if !deferred_freight_by_prio.is_empty() {
            let mut seen_priorities = FxHashSet::default();
            for &order_idx in sorted_orders {
                let oi = order_idx as usize;
                if self.order_flags[oi] & OF_AFTER_MARKET != 0 {
                    continue;
                }
                let priority = self.order_priority[oi].to_bits();
                let acct = self.order_acct[oi] as usize;
                freight_priority_markers[oi] = (deferred_freight_by_prio.contains_key(&priority)
                    && seen_priorities.insert(priority))
                    || is_deferred_state_freight(oi, self)
                    || (self.is_state_first_comm(self.order_comm[oi])
                        && (self.market_first[acct]
                            || (!outside_first_lanes.is_empty()
                                && outside_first_lanes
                                    .contains(&(acct as u32, self.order_lane[oi])))));
            }
        }
        let single_factors_by_level = if self.has_pref_factors && self.has_demand_curve {
            crate::map_ordered((0..self.num_lanes).collect(), |lane| {
                self.lane_levels[lane]
                    .iter()
                    .map(|level| {
                        let mut groups: IndexMap<u64, (f64, Vec<u32>)> = IndexMap::new();
                        for &fi in &level.pool.offer_idxs {
                            let factor = self.pref_factor[self.offer_acct[fi as usize] as usize];
                            groups
                                .entry(factor.to_bits())
                                .or_insert_with(|| (factor, Vec::new()))
                                .1
                                .push(fi);
                        }
                        let mut sorted: Vec<_> = groups.into_values().collect();
                        sorted.sort_by(|a, b| {
                            a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal)
                        });
                        sorted
                    })
                    .collect()
            })
        } else {
            vec![Vec::new(); self.num_lanes]
        };
        let mut receipt_slot = 0;
        for cohort in fair_groups
            .iter_mut()
            .flat_map(|group| group.cohorts_by_level.iter_mut().flatten())
        {
            cohort.receipt_slot = receipt_slot;
            receipt_slot += 1;
        }
        // A fair group's first order dispatches every member. Keep other
        // members only if they schedule freight or have their own later pass.
        let mut market_dispatch = vec![true; self.num_orders];
        for group in &fair_groups {
            for &order in &group.orders[1..] {
                let oi = order as usize;
                market_dispatch[oi] =
                    freight_priority_markers[oi] || self.order_flags[oi] & OF_AFTER_MARKET != 0;
            }
        }
        let after_market_orders: Vec<u32> = self
            .sorted_orders
            .iter()
            .copied()
            .filter(|&oi| (self.order_flags[oi as usize] & OF_AFTER_MARKET) != 0)
            .collect();
        StaticTopology {
            lane_regions: None,
            market_dispatch,
            after_market_orders,
            sorted_orders: self.sorted_orders.clone(),
            phase0b_orders,
            deferred_reservation_qg,
            single_factors_by_level,
            freight_by_state,
            home_by_country,
            elig_covers_all_home,
            spill_by_country,
            fallback_levels: fallback_shared,
            fallback_home,
            fallback_export,
            fair_groups,
            order_fair_group,
            outside_first_lanes,
            deferred_freight_by_prio,
            freight_priority_markers,
        }
    }

    fn build_fair_group_topology(&self, orders: Vec<u32>) -> FairGroupTopology {
        let lane = self.order_lane[orders[0] as usize] as usize;
        let mut acct_limits = FxHashMap::default();
        let mut spend_limits = FxHashMap::default();
        let mut qty_limits = FxHashMap::default();
        let mut next_limit_idx = orders.len();
        let mut member_limits = Vec::with_capacity(orders.len());
        for &order_idx in &orders {
            let oi = order_idx as usize;
            let acct_limit_idx = *acct_limits.entry(self.order_acct[oi]).or_insert_with(|| {
                let idx = next_limit_idx;
                next_limit_idx += 1;
                idx
            });
            let spend_limit_idx = if self.order_spend_group[oi] == NONE {
                usize::MAX
            } else {
                *spend_limits
                    .entry(self.order_spend_group[oi])
                    .or_insert_with(|| {
                        let idx = next_limit_idx;
                        next_limit_idx += 1;
                        idx
                    })
            };
            let qty_limit_idx = if self.order_qty_group[oi] == NONE {
                usize::MAX
            } else {
                *qty_limits
                    .entry(self.order_qty_group[oi])
                    .or_insert_with(|| {
                        let idx = next_limit_idx;
                        next_limit_idx += 1;
                        idx
                    })
            };
            member_limits.push(FairMemberTopology {
                acct_limit_idx,
                spend_limit_idx,
                qty_limit_idx,
            });
        }
        let pair_routed = self.has_blocked
            && orders.iter().any(|&order_idx| {
                let oi = order_idx as usize;
                let acct = self.order_acct[oi] as usize;
                self.blocked_adj[acct].iter().any(|&other| {
                    other != self.order_acct[oi] && self.accounts_by_lane[lane].contains(&other)
                })
            });
        let routed = pair_routed
            || orders
                .iter()
                .any(|&order_idx| self.order_elig_set[order_idx as usize] != NONE);
        let mut reachability = FxHashMap::default();
        let mut cohort_members = Vec::new();
        let mut cohorts_by_level = (0..self.lane_levels[lane].len())
            .map(|_| Vec::new())
            .collect::<Vec<_>>();
        if routed {
            let mut classes = Vec::new();
            let mut class_of = FxHashMap::default();
            let mut members_by_class: Vec<Vec<usize>> = Vec::new();
            for (mi, &order_idx) in orders.iter().enumerate() {
                let elig = self.order_elig_set[order_idx as usize];
                let ci = *class_of.entry(elig).or_insert_with(|| {
                    let idx = classes.len();
                    classes.push(elig);
                    members_by_class.push(Vec::new());
                    idx
                });
                members_by_class[ci].push(mi);
            }
            let mut lane_words = FxHashMap::default();
            for &fi in &self.lane_offers_sorted[lane] {
                *lane_words.entry(fi as usize / 64).or_insert(0_u64) |= 1_u64 << (fi % 64);
            }
            let mut matches: Vec<Vec<Vec<u32>>> = self.lane_levels[lane]
                .iter()
                .map(|level| vec![Vec::new(); level.pool.offer_idxs.len()])
                .collect();
            for (ci, &elig) in classes.iter().enumerate() {
                if elig == NONE {
                    for level in &mut matches {
                        for offer in level {
                            offer.push(ci as u32);
                        }
                    }
                    continue;
                }
                let base = elig as usize * self.elig_stride;
                for (&word, &mask) in &lane_words {
                    let mut bits = self.elig_bits[base + word] & mask;
                    while bits != 0 {
                        let fi = word * 64 + bits.trailing_zeros() as usize;
                        bits &= bits - 1;
                        let (_, li, pos) = self.offer_loc[fi];
                        matches[li as usize][pos as usize].push(ci as u32);
                    }
                }
            }
            let mut cohort_by_key = FxHashMap::default();
            for (li, (level, matches)) in self.lane_levels[lane].iter().zip(matches).enumerate() {
                let mut level_cohorts: IndexMap<usize, Vec<u32>> = IndexMap::new();
                for (&fi, matched) in level.pool.offer_idxs.iter().zip(matches) {
                    let (key, members) = if pair_routed {
                        let mut key = Vec::new();
                        let mut members = Vec::new();
                        for &ci in &matched {
                            for &mi in &members_by_class[ci as usize] {
                                if self.may_trade(orders[mi], fi) {
                                    key.push(mi as u32);
                                    members.push(mi);
                                }
                            }
                        }
                        (key, members)
                    } else {
                        let mut members = Vec::new();
                        for &ci in &matched {
                            members.extend_from_slice(&members_by_class[ci as usize]);
                        }
                        (matched, members)
                    };
                    if key.is_empty() {
                        continue;
                    }
                    let cid = *cohort_by_key.entry(key).or_insert_with(|| {
                        let id = cohort_members.len();
                        cohort_members.push(members);
                        id
                    });
                    reachability.insert(fi, cid);
                    level_cohorts.entry(cid).or_default().push(fi);
                }
                cohorts_by_level[li] = level_cohorts
                    .into_iter()
                    .map(|(cohort_id, offers)| RoutedPoolIndex {
                        cohort_id,
                        seller_country: self.seller_country_of(offers.iter().copied()),
                        positions: offers
                            .iter()
                            .map(|&offer| self.offer_loc[offer as usize].2)
                            .collect(),
                        offers,
                        receipt_slot: 0,
                    })
                    .collect();
            }
        }
        let mut factors_by_level = Vec::new();
        if self.has_demand_curve && (routed || self.has_pref_factors) {
            for level in &self.lane_levels[lane] {
                let mut groups: IndexMap<u64, (f64, Vec<u32>)> = IndexMap::new();
                for &fi in &level.pool.offer_idxs {
                    if routed && !reachability.contains_key(&fi) {
                        continue;
                    }
                    let factor = if self.has_pref_factors {
                        self.pref_factor[self.offer_acct[fi as usize] as usize]
                    } else {
                        1.0
                    };
                    groups
                        .entry(factor.to_bits())
                        .or_insert_with(|| (factor, Vec::new()))
                        .1
                        .push(fi);
                }
                let mut sorted: Vec<_> = groups.into_values().collect();
                sorted.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
                factors_by_level.push(sorted);
            }
        }
        let mut factor_cohorts_by_level = Vec::new();
        if routed && self.has_demand_curve {
            for factors in &factors_by_level {
                let mut level_factors = Vec::with_capacity(factors.len());
                for (_, offers) in factors {
                    let mut cohorts: IndexMap<usize, Vec<u32>> = IndexMap::new();
                    for &fi in offers {
                        if let Some(&cid) = reachability.get(&fi) {
                            cohorts.entry(cid).or_default().push(fi);
                        }
                    }
                    level_factors.push(cohorts.into_iter().collect());
                }
                factor_cohorts_by_level.push(level_factors);
            }
        }
        FairGroupTopology {
            #[cfg(feature = "parallel")]
            own_offer_orders: orders
                .iter()
                .copied()
                .filter(|&order| self.order_has_own_lane[order as usize])
                .collect(),
            #[cfg(feature = "parallel")]
            wave_accounts: acct_limits.into_keys().collect(),
            #[cfg(feature = "parallel")]
            wave_quantity_groups: qty_limits.into_keys().collect(),
            #[cfg(feature = "parallel")]
            wave_spend_groups: spend_limits.into_keys().collect(),
            orders,
            routed,
            member_limits,
            limit_count: next_limit_idx,
            cohort_members,
            cohorts_by_level,
            factors_by_level,
            factor_cohorts_by_level,
        }
    }
}

#[inline]
fn add_opt(slot: &mut f64, v: f64) {
    if slot.is_nan() {
        *slot = v;
    } else {
        *slot += v;
    }
}

impl BinMarket {
    #[inline]
    fn elig_contains(&self, elig_idx: u32, fi: u32) -> bool {
        let word = (elig_idx as usize) * self.elig_stride + ((fi as usize) >> 6);
        (self.elig_bits[word] & (1u64 << ((fi as usize) & 63))) != 0
    }

    #[inline]
    fn offer_remaining(&self, fi: u32) -> f64 {
        let (lane, li, pos) = self.offer_loc[fi as usize];
        self.lane_levels[lane as usize][li as usize]
            .pool
            .remaining_at(pos as usize)
    }

    #[inline(always)]
    fn set_offer_remaining(&mut self, fi: u32, units: f64) {
        self.flush_pooled_trades();
        self.update_offer_remaining(fi, units);
    }

    #[inline(always)]
    fn update_offer_remaining(&mut self, fi: u32, units: f64) {
        let (lane, li, pos) = self.offer_loc[fi as usize];
        self.fair_generations
            .touch(FairResource::Lane, lane as usize);
        let lvl = &mut self.lane_levels[lane as usize][li as usize];
        lvl.pool
            .set_remaining_pos(pos as usize, units, &mut lvl.accrued_sold);
        lvl.country_shares = None;
        self.active_levels[lane as usize].set(li as usize, lvl.pool.total > 0.0);
    }

    #[inline]
    fn debit(&mut self, acct: u32, amount: f64) {
        let a = acct as usize;
        self.cash[a] = (self.cash[a] - amount).max(self.floors[a]);
    }

    #[inline]
    fn set_budget(&mut self, account: usize, value: f64) {
        self.fair_generations.touch(FairResource::Account, account);
        self.budgets[account] = value;
    }

    #[inline]
    fn set_quantity_remaining(&mut self, group: usize, value: f64) {
        self.fair_generations.touch(FairResource::Quantity, group);
        self.qty_group_rem[group] = value;
    }

    #[inline]
    fn set_spend_remaining(&mut self, group: usize, value: f64) {
        self.fair_generations.touch(FairResource::Spend, group);
        self.spend_group_rem[group] = value;
    }

    #[inline(always)]
    fn post_purchase(&mut self, acct: u32, amount: f64) {
        let account = acct as usize;
        self.set_budget(account, (self.budgets[account] - amount).max(0.0));
        self.debit(acct, amount);
        if self.record_balance_deltas {
            self.balance_deltas
                .push(BalanceDelta::Purchase(acct, amount));
            let shadow = &mut self.fair_budget_shadow[account];
            if !shadow.is_nan() {
                *shadow = (*shadow - amount).max(0.0);
            }
        }
    }

    #[inline]
    fn post_sale(&mut self, acct: u32, amount: f64) -> Result<(), String> {
        self.cash[acct as usize] = self.credited(acct, amount)?;
        if self.record_balance_deltas {
            self.balance_deltas.push(BalanceDelta::Sale(acct, amount));
        }
        Ok(())
    }

    #[inline(always)]
    fn fair_budget_cap(&mut self, acct: u32, other_budget: f64, price: f64, units: f64) -> f64 {
        let account = acct as usize;
        if self.record_balance_deltas {
            // Prove the clamped balance stays nonbinding after each rounded debit.
            let shadow = &mut self.fair_budget_shadow[account];
            if !shadow.is_nan()
                && fair_units_for_budget(shadow.min(other_budget), price, units)
                    != fair_units_for_budget(other_budget, price, units)
            {
                *shadow = f64::NAN;
            }
        }
        fair_units_for_budget(self.budgets[account].min(other_budget), price, units)
    }

    #[inline(always)]
    fn credited(&self, acct: u32, amount: f64) -> Result<f64, String> {
        let a = acct as usize;
        let next = self.cash[a] + amount;
        if !self.has_credit[a] {
            if !next.is_finite() || next < 0.0 {
                return Err("Invalid closing seller cash".to_string());
            }
            return Ok(next);
        }
        let floor = self.floors[a];
        if !next.is_finite() || next < floor - (1e-9_f64).max(-floor * 1e-12) {
            return Err("Invalid closing seller cash".to_string());
        }
        Ok(next)
    }

    #[inline]
    fn may_trade(&self, order_idx: u32, offer_idx: u32) -> bool {
        if !self.has_blocked {
            return true;
        }
        let oa = self.order_acct[order_idx as usize];
        let fa = self.offer_acct[offer_idx as usize];
        if oa == fa {
            return true;
        }
        let of = self.order_flags[order_idx as usize];
        if (of & OF_HAS_CONTRACT_PRICE) != 0 && self.order_supplier[order_idx as usize] == offer_idx
        {
            return true;
        }
        !self.blocked_adj[oa as usize].contains(&fa)
    }

    fn has_restrictions(&mut self, order_idx: u32) -> bool {
        if !self.has_blocked {
            return false;
        }
        let oa = self.order_acct[order_idx as usize];
        if self.blocked_adj[oa as usize].is_empty() {
            return false;
        }
        let lane = self.order_lane[order_idx as usize];
        if let Some(&cached) = self.restriction_cache.get(&(oa, lane)) {
            return cached;
        }
        let accts = &self.accounts_by_lane[lane as usize];
        let res = self.blocked_adj[oa as usize]
            .iter()
            .any(|&other| other != oa && accts.contains(&other));
        self.restriction_cache.insert((oa, lane), res);
        res
    }

    #[inline]
    fn group_budget(&self, order_idx: u32) -> f64 {
        let sg = self.order_spend_group[order_idx as usize];
        if sg == NONE {
            f64::MAX
        } else {
            self.spend_group_rem[sg as usize]
        }
    }

    #[inline]
    fn spend_from_group(&mut self, order_idx: u32, amount: f64) {
        if !(amount > 0.0) {
            return;
        }
        let sg = self.order_spend_group[order_idx as usize];
        if sg != NONE {
            self.fair_generations
                .touch(FairResource::Spend, sg as usize);
            let slot = &mut self.spend_group_rem[sg as usize];
            *slot = (*slot - amount).max(0.0);
        }
    }

    #[inline]
    fn record_internal_value(
        &mut self,
        offer_idx: u32,
        order_idx: u32,
        units: f64,
    ) -> Result<(), String> {
        let oi = order_idx as usize;
        let fi = offer_idx as usize;
        if (self.order_flags[oi] & OF_HAS_INTERNAL_SITE) != 0
            && self.offer_acct[fi] == self.order_acct[oi]
            && (self.offer_flags[fi] & FF_HAS_INTERNAL_PRICE) != 0
            && self.offer_internal_price[fi] > 0.0
            && units > 0.0
        {
            let amount = units * self.offer_internal_price[fi];
            if !amount.is_finite() {
                return Err("Invalid internal supply value".to_string());
            }
            add_opt(&mut self.offer_int_val[fi], amount);
            add_opt(&mut self.order_int_cost[oi], amount);
        }
        Ok(())
    }

    #[inline]
    fn across_slot(&self, seller: u32, buyer: u32, comm: u32) -> usize {
        ((seller as usize * self.across_country_count + buyer as usize) * self.across_comm_count)
            + comm as usize
    }

    #[inline]
    fn record_cross_country(&mut self, seller_country: u32, order_idx: u32, units: f64) {
        if self.pooled_delivery_pending {
            self.flush_pooled_trades();
        }
        self.record_cross_country_now(seller_country, order_idx, units);
    }

    #[inline]
    fn record_cross_country_now(&mut self, seller_country: u32, order_idx: u32, units: f64) {
        if !self.tracked || !(units > 0.0) || seller_country == NONE {
            return;
        }
        let oi = order_idx as usize;
        let buyer_country = self.order_country[oi];
        if buyer_country == NONE || seller_country == buyer_country {
            return;
        }
        let slot = self.across_slot(seller_country, buyer_country, self.order_comm[oi]);
        if !self.across_seen[slot] {
            self.across_seen[slot] = true;
            self.across_touched.push(slot);
        }
        self.delivered_across[slot] += units;
    }

    #[inline]
    fn record_delivery(
        &mut self,
        offer_idx: u32,
        order_idx: u32,
        units: f64,
    ) -> Result<(), String> {
        self.record_internal_value(offer_idx, order_idx, units)?;
        self.record_cross_country(self.offer_country[offer_idx as usize], order_idx, units);
        Ok(())
    }

    #[inline]
    fn record_internal_deliv(&mut self, offer_idx: u32, order_idx: u32, units: f64) {
        if !self.track_internal || !(units > 0.0) {
            return;
        }
        *self
            .internal_deliv
            .entry((offer_idx, order_idx))
            .or_insert(0.0) += units;
    }

    #[inline]
    fn record_price(&mut self, comm: u32, book: u32, units: f64, amount: f64) {
        if self.skip_prices {
            return;
        }
        let entry = self.prices.entry((comm, book)).or_insert(PriceAcc {
            comm_idx: comm,
            book_idx: book,
            units: 0.0,
            value: 0.0,
            unit_price: 0.0,
        });
        entry.units += units;
        entry.value += amount;
        entry.unit_price = entry.value / entry.units;
    }

    fn intern_sup_set(&mut self, offers: &[u32]) -> u32 {
        self.sup_sets.intern(offers)
    }

    fn seller_country_of(&self, offers: impl IntoIterator<Item = u32>) -> u32 {
        let mut c: Option<u32> = None;
        for fi in offers {
            let oc = self.offer_country[fi as usize];
            if oc == NONE {
                return NONE;
            }
            match c {
                None => c = Some(oc),
                Some(prev) if prev != oc => return NONE,
                _ => {}
            }
        }
        c.unwrap_or(NONE)
    }

    fn record_whole_purchase(
        &mut self,
        order_idx: u32,
        fill_idx: usize,
        fill_units: f64,
        suppliers: SupplierShares,
    ) {
        let oi = order_idx as usize;
        let key = (self.order_acct[oi], self.order_comm[oi]);
        if self.record_balance_deltas {
            self.fair_purchases
                .push((self.fills[fill_idx].clone(), suppliers.clone()));
        }
        let purchase = self
            .whole_purchases
            .entry(key)
            .or_insert(HouseholdPurchase {
                units: 0.0,
                fill_count: 0,
                tail: Vec::new(),
            });
        let prev_whole = purchase.units.floor();
        let total = purchase.units + fill_units;
        let whole = total.floor();
        if whole > prev_whole {
            purchase.tail.retain(|row| row.end > whole);
        }
        if total > whole {
            purchase.tail.push(ReservedFill {
                fill_idx,
                end: total,
                suppliers,
            });
        }
        purchase.units = total;
        purchase.fill_count += 1;
    }

    #[inline]
    fn own_tier_of(&self, order_idx: u32, offer_idx: u32) -> u32 {
        let oi = order_idx as usize;
        let fi = offer_idx as usize;
        let os = self.order_state[oi];
        if os != NONE && os == self.offer_state[fi] {
            return 0;
        }
        let oc = self.order_country[oi];
        if oc != NONE && oc == self.offer_country[fi] {
            return 1;
        }
        2
    }

    fn country_book_mut(&mut self, country_idx: u32, comm_idx: u32) -> &mut CountryBookAcc {
        self.country_books
            .entry((country_idx, comm_idx))
            .or_insert(CountryBookAcc {
                country_idx,
                comm_idx,
                supply: 0.0,
                demand: 0.0,
                imports: 0.0,
                exports: 0.0,
                requested: f64::NAN,
                funded: f64::NAN,
                filled: f64::NAN,
                spillover_requested: f64::NAN,
            })
    }

    fn regional_book_mut(&mut self, state_idx: u32, comm_idx: u32) -> &mut RegionalBookAcc {
        self.regional_books
            .entry((state_idx, comm_idx))
            .or_insert(RegionalBookAcc {
                state_idx,
                comm_idx,
                funded: 0.0,
                filled: 0.0,
            })
    }

    fn has_live_own_offer(&self, lane: usize, order: usize) -> bool {
        let eligible = self.order_elig_set[order];
        self.own_by_lane[lane]
            .get(&self.order_acct[order])
            .is_some_and(|offers| {
                offers.iter().any(|&offer| {
                    (eligible == NONE || self.elig_contains(eligible, offer))
                        && self.offer_remaining(offer) > 0.0
                })
            })
    }

    fn fill_own_stock(
        &mut self,
        order_idx: u32,
        wanted: f64,
        own: &mut Vec<u32>,
    ) -> Result<f64, String> {
        let oi = order_idx as usize;
        let lane = self.order_lane[oi] as usize;
        let acct = self.order_acct[oi];
        let elig = self.order_elig_set[oi];
        let own_raw = match self.own_by_lane[lane].get(&acct) {
            Some(v) => v,
            None => return Ok(0.0),
        };
        own.clear();
        let mut own_total = 0.0;
        for &fi in own_raw {
            if elig != NONE && !self.elig_contains(elig, fi) {
                continue;
            }
            let rem = self.offer_remaining(fi);
            own.push(fi);
            own_total += rem;
        }
        let own_take = wanted.min(own_total);
        if !(own_take > 0.0) {
            return Ok(0.0);
        }
        if !self.omit_fills {
            let sc = self.seller_country_of(own.iter().copied());
            self.fills.push(BinFill {
                order_idx,
                flags: FL_INTERNAL,
                seller_country: sc,
                buyer_country: self.order_country[oi],
                seller_state: NONE,
                spill_book: NONE,
                sup_set_idx: NONE,
                unit_price: 0.0,
                units: own_take,
                reserved_units: f64::NAN,
            });
        }
        let fraction = own_take / own_total;
        for &fi in own.iter() {
            let available = self.offer_remaining(fi);
            let units = available.min(fraction * available);
            if !(units > 0.0) {
                continue;
            }
            self.record_delivery(fi, order_idx, units)?;
            self.set_offer_remaining(fi, (available - units).max(0.0));
            let f = fi as usize;
            self.offer_int_deliv[f] += units;
            self.record_internal_deliv(fi, order_idx, units);
            add_opt(&mut self.order_int_deliv[oi], units);
            self.offer_totals[f].delivered += units;
            self.trade_count += 1;
        }
        self.order_deliv[oi] += own_take;
        Ok(own_take)
    }

    fn settle_local_level(
        &mut self,
        order_idx: u32,
        trade_book: u32,
        price: f64,
        rows: &[u32],
        total: f64,
        take: f64,
        seller_state: u32,
        home_country: bool,
        spill_book: u32,
        sup_offer_idxs: Option<&[u32]>,
        wanted: &mut f64,
        order_budget: &mut f64,
    ) -> Result<(), String> {
        let amount = take * price;
        if !amount.is_finite() {
            return Err("Non-finite trade value".to_string());
        }
        let oi = order_idx as usize;
        let need_fill = !self.omit_fills
            || (self.compact_fallback && self.record_compact_fallback)
            || (self.order_flags[oi] & OF_WHOLE_UNITS) != 0;
        let sc = if !self.omit_fills {
            self.seller_country_of(rows.iter().copied())
        } else {
            NONE
        };
        let sup_set_idx = if !self.omit_fills {
            sup_offer_idxs
                .map(|s| self.intern_sup_set(s))
                .unwrap_or(NONE)
        } else {
            NONE
        };
        let mut fl = 0u32;
        if home_country {
            fl |= FL_HOME_COUNTRY;
        }
        let fill_idx = self.fills.len();
        if need_fill {
            self.fills.push(BinFill {
                order_idx,
                flags: fl
                    | if self.omit_fills && self.compact_fallback && self.record_compact_fallback {
                        FL_COMPACT_FALLBACK
                    } else {
                        0
                    },
                seller_country: sc,
                buyer_country: self.order_country[oi],
                seller_state,
                spill_book,
                sup_set_idx,
                unit_price: price,
                units: take,
                reserved_units: f64::NAN,
            });
        }
        if (self.order_flags[oi] & OF_WHOLE_UNITS) != 0 {
            let mut shares = Vec::with_capacity(rows.len());
            for &fi in rows {
                let avail = self.offer_remaining(fi);
                if avail > 0.0 {
                    shares.push((fi, avail / total));
                }
            }
            self.record_whole_purchase(order_idx, fill_idx, take, shares.into());
        }
        let comm = self.order_comm[oi];
        self.record_price(comm, trade_book, take, amount);
        self.order_deliv[oi] += take;
        self.order_cost[oi] += amount;
        // Preserve the exact replay point for deferred pooled trades.
        // On untracked planning passes local sales emit no summaries.
        if self.tracked || self.flow_summary.is_some() || !self.pooled_trades.is_empty() {
            self.distribute_local::<true, false>(
                order_idx,
                price,
                rows,
                take / total,
                wanted,
                order_budget,
            )
        // Only defer the level bookkeeping when every seller draws
        // from the same pool. Fallback books can mix pools at one price.
        } else if rows.len() >= 2
            && rows[1..].iter().all(|&fi| {
                let (lane, level, _) = self.offer_loc[rows[0] as usize];
                let (ln, lv, _) = self.offer_loc[fi as usize];
                lane == ln && level == lv
            })
        {
            self.distribute_local::<false, true>(
                order_idx,
                price,
                rows,
                take / total,
                wanted,
                order_budget,
            )
        } else {
            self.distribute_local::<false, false>(
                order_idx,
                price,
                rows,
                take / total,
                wanted,
                order_budget,
            )
        }
    }

    fn distribute_local<const TRACK: bool, const ONE_POOL: bool>(
        &mut self,
        order_idx: u32,
        price: f64,
        rows: &[u32],
        ratio: f64,
        wanted: &mut f64,
        order_budget: &mut f64,
    ) -> Result<(), String> {
        let oi = order_idx as usize;
        let qg = self.order_qty_group[oi];
        // The local selectors exclude the buyer's own offers. Apply
        // debits in seller order and publish each budget once per level.
        let buyer = self.order_acct[oi] as usize;
        let mut budget = self.budgets[buyer];
        let mut cash = self.cash[buyer];
        let floor = self.floors[buyer];
        let sg = self.order_spend_group[oi];
        let mut quantity = self.qty_group_rem.get(qg as usize).copied().unwrap_or(0.0);
        let mut spending = self
            .spend_group_rem
            .get(sg as usize)
            .copied()
            .unwrap_or(0.0);
        let mut spent_from_group = false;

        let (lane, level, _) = if ONE_POOL {
            self.offer_loc[rows[0] as usize]
        } else {
            (0, 0, 0)
        };
        let mut filled = false;
        for &fi in rows {
            let available = if ONE_POOL {
                let pos = self.offer_loc[fi as usize].2;
                self.lane_levels[lane as usize][level as usize]
                    .pool
                    .remaining_at(pos as usize)
            } else {
                self.offer_remaining(fi)
            };
            let units = available.min(ratio * available);
            if !(units > 0.0) {
                continue;
            }
            // Local selectors exclude the buyer's own sites, so no
            // internal valuation applies to these deliveries.
            let seller_acct = self.offer_acct[fi as usize];
            debug_assert_ne!(buyer, seller_acct as usize);
            if TRACK {
                self.record_cross_country(self.offer_country[fi as usize], order_idx, units);
            }
            filled = true;
            self.trade_count += 1;
            let remaining = (available - units).max(0.0);
            if TRACK {
                self.set_offer_remaining(fi, remaining);
            } else if ONE_POOL {
                let pos = self.offer_loc[fi as usize].2;
                let lvl = &mut self.lane_levels[lane as usize][level as usize];
                lvl.pool
                    .set_remaining_pos(pos as usize, remaining, &mut lvl.accrued_sold);
            } else {
                debug_assert!(self.pooled_trades.is_empty());
                self.update_offer_remaining(fi, remaining);
            }
            *wanted = (*wanted - units).max(0.0);
            if qg != NONE {
                quantity = (quantity - units).max(0.0);
            }
            let spent = units * price;
            if TRACK {
                self.record_flow(order_idx, fi, units, price);
            }
            *order_budget = (*order_budget - spent).max(0.0);
            budget = (budget - spent).max(0.0);
            if sg != NONE && spent > 0.0 {
                spending = (spending - spent).max(0.0);
                spent_from_group = true;
            }
            cash = (cash - spent).max(floor);
            let next_cash = self.credited(seller_acct, spent)?;
            self.cash[seller_acct as usize] = next_cash;
            let f = fi as usize;
            self.offer_totals[f].sold += units;
            self.offer_totals[f].delivered += units;
            self.offer_totals[f].revenue += spent;
        }

        // The supplier loop reads individual weights. Nothing consumes
        // the active-level bit or country shares between these trades.
        if ONE_POOL && filled {
            self.fair_generations
                .touch(FairResource::Lane, lane as usize);
            let lvl = &mut self.lane_levels[lane as usize][level as usize];
            lvl.country_shares = None;
            self.active_levels[lane as usize].set(level as usize, lvl.pool.total > 0.0);
        }
        if spent_from_group {
            self.set_spend_remaining(sg as usize, spending);
        }
        if filled {
            if qg != NONE {
                self.set_quantity_remaining(qg as usize, quantity);
            }
            self.set_budget(buyer, budget);
            self.cash[buyer] = cash;
        }
        Ok(())
    }

    fn fill_local_offers(
        &mut self,
        order_idx: u32,
        mut wanted: f64,
        mut order_budget: f64,
        book: &LocalBook,
        seller_state: u32,
        home_country: bool,
        spill_book: u32,
        elig: u32,
        elig_covers_all: bool,
        rows: &mut Vec<u32>,
        scratch: &mut LocalCurveScratch,
    ) -> Result<(f64, f64), String> {
        if !(wanted > 0.0) {
            return Ok((wanted, order_budget));
        }
        let book_id = std::ptr::from_ref(book).addr();
        let cache_exhaustion = home_country || self.compact_fallback;
        #[cfg(test)]
        let cache_exhaustion = cache_exhaustion && !scratch.disable_exhaustion_cache;
        // Until whole-unit reconciliation, a depleted price level cannot
        // supply a later buyer. Only skip physically empty levels. A blocked
        // or unaffordable seller can still supply someone else.
        let mut start = 0;
        if cache_exhaustion {
            let cursor = scratch.first_live_level.entry(book_id).or_default();
            while let Some((_, offers)) = book.levels.get(*cursor) {
                if offers.iter().any(|&fi| self.offer_remaining(fi) > 0.0) {
                    break;
                }
                *cursor += 1;
            }
            start = *cursor;
            if start == book.levels.len() {
                return Ok((wanted, order_budget));
            }
        }
        let oi = order_idx as usize;
        let trade_book = if spill_book != NONE {
            spill_book
        } else {
            self.order_book[oi]
        };
        let buyer_acct = self.order_acct[oi];
        let max_price = self.order_max_price[oi];
        let levels = &book.levels[start..];

        let budget = self.budgets[buyer_acct as usize]
            .min(order_budget)
            .min(self.group_budget(order_idx));
        // Levels are sorted by price. A free offer can still fill an order
        // after the buyer, the order or its spending group has run out.
        if budget <= 0.0 && levels.first().is_some_and(|level| level.0 > 0.0) {
            return Ok((wanted, order_budget));
        }
        if self.has_demand_curve {
            scratch.preference_groups.clear();
            scratch.allocation.levels.clear();
            scratch.members.clear();
            scratch.member_ends.clear();
            let first_group = if start == 0 {
                0
            } else {
                book.curve_groups.partition_point(|g| g.price < levels[0].0)
            };
            // A curve needs at least two affordable groups. With fewer,
            // use the ordinary level walk below in its original offer order.
            let groups = &book.curve_groups[first_group..];
            let candidates = if groups.len() >= 2 && groups[1].price <= max_price {
                groups
            } else {
                &[]
            };
            let check_pairs = self.has_blocked && !self.blocked_adj[buyer_acct as usize].is_empty();
            let check_eligibility = elig != NONE && !elig_covers_all;
            for group in candidates {
                if group.price > max_price {
                    break;
                }
                let pool = &self.lane_levels[group.lane as usize][group.level as usize].pool;
                if !(pool.total > 0.0) {
                    continue;
                }
                let mut remaining = 0.0;
                for seller in &group.sellers {
                    let fi = seller.offer;
                    if seller.account == buyer_acct
                        || (check_pairs && !self.may_trade(order_idx, fi))
                        || (check_eligibility && !self.elig_contains(elig, fi))
                    {
                        continue;
                    }
                    let rem = if seller.position == NONE {
                        self.offer_remaining(fi)
                    } else {
                        pool.remaining_at(seller.position as usize)
                    };
                    if rem > 0.0 {
                        remaining += rem;
                        scratch.members.push(fi);
                    }
                }
                if remaining > 0.0 {
                    scratch.preference_groups.push(PreferenceGroup {
                        unit_price: group.price,
                        factor: group.factor,
                        remaining,
                    });
                    scratch.allocation.levels.push(group.level);
                    scratch.member_ends.push(scratch.members.len());
                }
            }
            let groups = &scratch.preference_groups;
            if groups.len() >= 2 {
                if allocate_fair_curve_into(
                    groups,
                    wanted,
                    budget,
                    self.curve_sensitivity,
                    &mut scratch.allocation,
                    self.curve_weights.get(self.order_lane[oi] as usize),
                ) {
                    let non_zero_count = scratch
                        .allocation
                        .units
                        .iter()
                        .take(groups.len())
                        .filter(|&&u| u > 0.0)
                        .take(2)
                        .count();
                    if non_zero_count > 1 {
                        scratch.eligible_by_price.clear();
                        if !self.omit_fills && !book.one_group_per_price {
                            scratch.eligible_offers.clear();
                            for (price, offers) in levels {
                                if *price > max_price {
                                    break;
                                }
                                if offers.is_empty() {
                                    continue;
                                }
                                let (level_lane, level_idx, _) = self.offer_loc[offers[0] as usize];
                                if !(self.lane_levels[level_lane as usize][level_idx as usize]
                                    .pool
                                    .total
                                    > 0.0)
                                {
                                    continue;
                                }
                                let start = scratch.eligible_offers.len();
                                for &fi in offers {
                                    if self.offer_acct[fi as usize] == buyer_acct
                                        || !self.may_trade(order_idx, fi)
                                        || (elig != NONE
                                            && !elig_covers_all
                                            && !self.elig_contains(elig, fi))
                                    {
                                        continue;
                                    }
                                    scratch.eligible_offers.push(fi);
                                }
                                scratch.eligible_by_price.push((
                                    *price,
                                    start,
                                    scratch.eligible_offers.len(),
                                ));
                            }
                        }
                        let mut ep_cursor = 0usize;
                        // Each group owns the sellers since the previous end.
                        // A zero allocation still advances the boundary.
                        debug_assert_eq!(groups.len(), scratch.member_ends.len());
                        debug_assert_eq!(groups.len(), scratch.allocation.units.len());
                        let mut member_start = 0;
                        for ((g, &u), &end) in groups
                            .iter()
                            .zip(&scratch.allocation.units)
                            .zip(&scratch.member_ends)
                        {
                            let start = member_start;
                            member_start = end;
                            if !(u > 0.0) {
                                continue;
                            }
                            let members = &scratch.members[start..end];
                            // Groups partition sellers by price and preference. Earlier
                            // groups change their own weights, never the pool factor or
                            // another member's stock. Use the same ordered sum as above.
                            let total = g.remaining;
                            while ep_cursor < scratch.eligible_by_price.len()
                                && scratch.eligible_by_price[ep_cursor].0 < g.unit_price
                            {
                                ep_cursor += 1;
                            }
                            let found_ep = if ep_cursor < scratch.eligible_by_price.len()
                                && scratch.eligible_by_price[ep_cursor].0 == g.unit_price
                            {
                                Some(scratch.eligible_by_price[ep_cursor])
                            } else {
                                scratch
                                    .eligible_by_price
                                    .iter()
                                    .copied()
                                    .find(|(price, _, _)| *price == g.unit_price)
                            };
                            let live_at_price = found_ep
                                .map(|(_, start, end)| {
                                    scratch.eligible_offers[start..end]
                                        .iter()
                                        .filter(|&&fi| self.offer_remaining(fi) > 0.0)
                                        .count()
                                })
                                .unwrap_or(0);
                            let take = u.min(total);
                            let sup_opt = if self.omit_fills
                                || book.one_group_per_price
                                || members.len() == live_at_price
                            {
                                None
                            } else {
                                Some(members)
                            };
                            self.settle_local_level(
                                order_idx,
                                trade_book,
                                g.unit_price,
                                members,
                                total,
                                take,
                                seller_state,
                                home_country,
                                spill_book,
                                sup_opt,
                                &mut wanted,
                                &mut order_budget,
                            )?;
                        }
                        return Ok((wanted, order_budget));
                    }
                }
            }
        }

        for (price, offers) in levels {
            if !(wanted > 0.0) || *price > max_price {
                break;
            }
            if offers.is_empty() {
                continue;
            }
            let (level_lane, level_idx, _) = self.offer_loc[offers[0] as usize];
            if !(self.lane_levels[level_lane as usize][level_idx as usize]
                .pool
                .total
                > 0.0)
            {
                continue;
            }
            rows.clear();
            let mut total = 0.0;
            for &fi in offers {
                if self.offer_acct[fi as usize] == buyer_acct {
                    continue;
                }
                if !self.may_trade(order_idx, fi) {
                    continue;
                }
                if elig != NONE && !elig_covers_all && !self.elig_contains(elig, fi) {
                    continue;
                }
                let rem = self.offer_remaining(fi);
                rows.push(fi);
                total += rem;
            }
            let budget = self.budgets[buyer_acct as usize]
                .min(order_budget)
                .min(self.group_budget(order_idx));
            let take = wanted.min(total).min(if *price > 0.0 {
                budget / *price
            } else {
                wanted
            });
            if !(take > 0.0) {
                continue;
            }
            self.settle_local_level(
                order_idx,
                trade_book,
                *price,
                rows,
                total,
                take,
                seller_state,
                home_country,
                spill_book,
                None,
                &mut wanted,
                &mut order_budget,
            )?;
        }
        Ok((wanted, order_budget))
    }

    fn defer_pooled_trade(
        &mut self,
        order: u32,
        lane: usize,
        level: usize,
        take: f64,
        delivery: bool,
    ) {
        if self.flow_summary.is_none() && !delivery {
            return;
        }
        if self.pooled_trades.len() >= 2048 {
            self.flush_pooled_trades();
        }
        let pool = &self.lane_levels[lane][level].pool;
        self.pooled_trades.push(PooledTrade {
            order,
            lane,
            level,
            take,
            factor: pool.factor,
            total: pool.total,
            delivery,
        });
        self.pooled_delivery_pending |= delivery;
    }

    #[inline]
    fn flush_pooled_trades(&mut self) {
        if !self.pooled_trades.is_empty() {
            self.replay_pooled_trades();
        }
    }

    fn replay_pooled_trades(&mut self) {
        let mut trades = std::mem::take(&mut self.pooled_trades);
        let mut summary = self.flow_summary.take();
        let kind_count = self.kind_count;
        let has_summary = summary.is_some();
        let mut routes = std::mem::take(&mut self.pooled_routes);
        for trade in trades.drain(..) {
            let order = trade.order as usize;
            let buyer = if has_summary {
                self.flow_buyer(order)
            } else {
                FlowBuyer {
                    order,
                    account: self.order_acct[order],
                    country: self.order_country[order],
                    commodity: self.order_comm[order],
                    kind: 0,
                }
            };
            let level = &self.lane_levels[trade.lane][trade.level];
            let route_key = (
                trade.lane,
                trade.level,
                buyer.kind,
                buyer.country,
                buyer.commodity,
                has_summary,
            );
            let weights_gen = level.pool.weights_gen;
            let entry = routes
                .entry(route_key)
                .or_insert_with(|| (u64::MAX, PooledRoute::default()));
            if entry.0 != weights_gen {
                let mut route = std::mem::take(&mut entry.1);
                route.suppliers.clear();
                route.deliveries.clear();
                for (&offer, &weight) in level.pool.offer_idxs.iter().zip(&level.pool.weights) {
                    if !(weight > 0.0) {
                        continue;
                    }
                    let offer = offer as usize;
                    let country = self.offer_country[offer];
                    if has_summary {
                        route.suppliers.push(PooledSupplier {
                            offer,
                            account: self.offer_acct[offer],
                            country,
                            kind_slot: offer * kind_count + buyer.kind,
                            weight,
                        });
                    }
                    if self.tracked
                        && country != NONE
                        && buyer.country != NONE
                        && country != buyer.country
                    {
                        let slot = self.across_slot(country, buyer.country, buyer.commodity);
                        if let Some(run) = route
                            .deliveries
                            .last_mut()
                            .filter(|run| run.slot == slot && run.weight == weight)
                        {
                            run.count += 1;
                        } else {
                            route.deliveries.push(PooledDeliveryRun {
                                slot,
                                weight,
                                count: 1,
                            });
                        }
                    }
                }
                entry.0 = weights_gen;
                entry.1 = route;
            }
            let route = &entry.1;
            let has_contracts = self.contract_buyer_mask[buyer.account as usize];
            let share = PoolShare {
                factor: trade.factor,
                fraction: trade.take / trade.total,
            };
            if let Some(summary) = &mut summary {
                summary.select_cross_buyer(buyer);
                let mut order_amount = summary.order_amount[order];
                for supplier in &route.suppliers {
                    if supplier.account == buyer.account {
                        continue;
                    }
                    let units = share.units(supplier.weight);
                    if !(units > 0.0) {
                        continue;
                    }
                    if has_contracts && self.contract_seller_mask[supplier.account as usize] {
                        add_contract_pair_units(
                            &self.contract_pair_index,
                            &mut self.contract_pair_rows,
                            buyer.account,
                            supplier.account,
                            buyer.commodity,
                            self.offer_state[supplier.offer],
                            units,
                        );
                    }
                    if let Some(amount) = summary.record_pool_supplier(
                        buyer,
                        supplier.offer,
                        supplier.kind_slot,
                        supplier.country,
                        units,
                        level.price,
                    ) {
                        order_amount += amount;
                    }
                }
                summary.order_amount[order] = order_amount;
            }
            if trade.delivery {
                for run in &route.deliveries {
                    let available = run.weight * trade.factor;
                    let units = trade.take * (available / trade.total);
                    if !(units > 0.0) {
                        continue;
                    }
                    if !self.across_seen[run.slot] {
                        self.across_seen[run.slot] = true;
                        self.across_touched.push(run.slot);
                    }
                    let total = &mut self.delivered_across[run.slot];
                    if run.count == 1 {
                        *total += units;
                        continue;
                    }
                    let combined = units * run.count as f64;
                    const MAX_EXACT_INTEGER: f64 = (1_u64 << 53) as f64;
                    // Repeated additions may be folded only when every intermediate
                    // integer is exactly representable. Fractional shares keep their order.
                    if units.fract() == 0.0
                        && total.fract() == 0.0
                        && combined < MAX_EXACT_INTEGER - *total
                    {
                        *total += combined;
                    } else {
                        for _ in 0..run.count {
                            *total += units;
                        }
                    }
                }
            }
        }
        self.pooled_routes = routes;
        self.flow_summary = summary;
        self.pooled_delivery_pending = false;
        self.pooled_trades = trades;
    }

    fn buy_from_pool_plain(
        &mut self,
        order_idx: u32,
        lane: usize,
        level_idx: usize,
        price: f64,
        take: f64,
        purchase: PlainPurchase<'_>,
    ) -> Result<f64, String> {
        let amount = take * price;
        if !amount.is_finite() {
            return Err("Non-finite trade value".to_string());
        }
        let oi = order_idx as usize;
        let need_fill = !self.omit_fills || (self.order_flags[oi] & OF_WHOLE_UNITS) != 0;
        if need_fill {
            let (sc, sup_set_idx) = if self.omit_fills {
                (NONE, NONE)
            } else {
                match purchase {
                    PlainPurchase::Subset(s, _) => (
                        self.seller_country_of(s.iter().copied()),
                        self.intern_sup_set(s),
                    ),
                    PlainPurchase::RoutedSingle(fi) => (self.offer_country[fi as usize], NONE),
                    PlainPurchase::Pool => (
                        self.lane_levels[lane][level_idx].seller_country(&self.offer_country),
                        NONE,
                    ),
                }
            };
            let fill_idx = self.fills.len();
            self.fills.push(BinFill {
                order_idx,
                flags: 0,
                seller_country: sc,
                buyer_country: self.order_country[oi],
                seller_state: NONE,
                spill_book: NONE,
                sup_set_idx,
                unit_price: price,
                units: take,
                reserved_units: f64::NAN,
            });
            if (self.order_flags[oi] & OF_WHOLE_UNITS) != 0 {
                let shares = match purchase {
                    PlainPurchase::Subset(s, tot) => s
                        .iter()
                        .filter_map(|&fi| {
                            let u = self.offer_remaining(fi);
                            if u > 0.0 {
                                Some((fi, u / tot))
                            } else {
                                None
                            }
                        })
                        .collect(),
                    PlainPurchase::RoutedSingle(fi) => [(fi, 1.0)].into(),
                    PlainPurchase::Pool => self.lane_levels[lane][level_idx].pool.supply_shares(),
                };
                self.record_whole_purchase(order_idx, fill_idx, take, shares);
            }
        }
        if let PlainPurchase::RoutedSingle(fi) = purchase {
            self.record_delivery(fi, order_idx, take)?;
            self.record_flow(order_idx, fi, take, price);
            self.trade_count += 1;
            self.set_offer_remaining(fi, (self.offer_remaining(fi) - take).max(0.0));
            let f = fi as usize;
            let seller = self.offer_acct[f];
            self.cash[seller as usize] = self.credited(seller, amount)?;
            self.offer_totals[f].sold += take;
            self.offer_totals[f].delivered += take;
            self.offer_totals[f].revenue += amount;
        } else if let PlainPurchase::Subset(s, pool_total) = purchase {
            for &fi in s {
                let available = self.offer_remaining(fi);
                if available > 0.0 {
                    self.trade_count += 1;
                }
                if self.tracked && available > 0.0 {
                    self.record_delivery(fi, order_idx, take * (available / pool_total))?;
                }
                let units = available.min(take * (available / pool_total));
                if !(units > 0.0) {
                    continue;
                }
                self.record_flow(order_idx, fi, units, price);
                self.set_offer_remaining(fi, (available - units).max(0.0));
                let f = fi as usize;
                self.offer_totals[f].sold += units;
                self.offer_totals[f].delivered += units;
                let rev = units * price;
                self.offer_totals[f].revenue += rev;
                let seller_acct = self.offer_acct[f];
                let next_cash = self.credited(seller_acct, rev)?;
                self.cash[seller_acct as usize] = next_cash;
            }
        } else {
            let active = self.lane_levels[lane][level_idx].pool.active_count;
            self.trade_count += active as u64;
            let owns_at_lane = self.order_has_own_lane[oi];
            let tracked = self.tracked && self.order_country[oi] != NONE;
            let needs_internal = self.tracked
                && owns_at_lane
                && (self.order_flags[oi] & OF_HAS_INTERNAL_SITE) != 0
                && self.lane_levels[lane][level_idx].has_internal_price;
            if needs_internal {
                let pool_total = self.lane_levels[lane][level_idx].pool.total;
                let offer_count = self.lane_levels[lane][level_idx].pool.offer_idxs.len();
                for pos in 0..offer_count {
                    let fi = self.lane_levels[lane][level_idx].pool.offer_idxs[pos];
                    let available = self.offer_remaining(fi);
                    if available > 0.0 {
                        self.record_delivery(fi, order_idx, take * (available / pool_total))?;
                    }
                }
            }
            let delivery = tracked
                && !needs_internal
                && self.lane_levels[lane][level_idx].seller_country(&self.offer_country)
                    != self.order_country[oi];
            self.defer_pooled_trade(order_idx, lane, level_idx, take, delivery);
            self.fair_generations.touch(FairResource::Lane, lane);
            let level = &mut self.lane_levels[lane][level_idx];
            let newly_pooled = !level.pool.has_pooled_sales;
            level.pool.take(take);
            self.active_levels[lane].set(level_idx, level.pool.total > 0.0);
            if newly_pooled && level.pool.has_pooled_sales {
                self.pooled_dirty_offers
                    .extend_from_slice(&level.pool.offer_idxs);
            }
            self.lane_levels[lane][level_idx].country_shares = None;
        }
        let buyer_acct = self.order_acct[oi];
        self.set_budget(
            buyer_acct as usize,
            (self.budgets[buyer_acct as usize] - amount).max(0.0),
        );
        self.spend_from_group(order_idx, amount);
        self.debit(buyer_acct, amount);
        self.order_deliv[oi] += take;
        self.order_cost[oi] += amount;
        self.record_price(self.order_comm[oi], self.order_book[oi], take, amount);
        Ok(amount)
    }

    /// Exact port of `clearFairGroup` in `settleProducerOrders.ts`, including
    /// `curveSegments`, reachability `cohorts`, lazy `RoutedPool`, water-filling
    /// `proRataShares`, dense-index `capSharedShares`, and compaction!
    fn finish_fair_purchase(&mut self, order: u32, take: f64, amount: f64) {
        let oi = order as usize;
        self.post_purchase(self.order_acct[oi], amount);
        let sg = self.order_spend_group[oi];
        if sg != NONE && amount > 0.0 {
            self.set_spend_remaining(
                sg as usize,
                (self.spend_group_rem[sg as usize] - amount).max(0.0),
            );
        }
        self.order_deliv[oi] += take;
        self.order_cost[oi] += amount;
        self.record_price(self.order_comm[oi], self.order_book[oi], take, amount);
    }

    #[inline]
    fn finish_fair_quantity(&mut self, group: u32, take: f64) {
        if group != NONE {
            let group = group as usize;
            self.set_quantity_remaining(group, (self.qty_group_rem[group] - take).max(0.0));
        }
    }

    fn fair_pool_trade(
        &mut self,
        lane: usize,
        li: usize,
        order_idx: u32,
        price: f64,
        take: f64,
        amount: f64,
        level: &FairRoutedLevel,
    ) -> Result<(), String> {
        let oi = order_idx as usize;
        let acct = self.order_acct[oi];
        let whole_units = (self.order_flags[oi] & OF_WHOLE_UNITS) != 0;
        if !self.omit_fills || whole_units {
            let sc = if self.omit_fills {
                NONE
            } else {
                self.lane_levels[lane][li].seller_country(&self.offer_country)
            };
            let fill_idx = self.fills.len();
            self.fills.push(BinFill {
                order_idx,
                flags: 0,
                seller_country: sc,
                buyer_country: self.order_country[oi],
                seller_state: NONE,
                spill_book: NONE,
                sup_set_idx: NONE,
                unit_price: price,
                units: take,
                reserved_units: f64::NAN,
            });
            if whole_units {
                let shares = self.lane_levels[lane][li].pool.supply_shares();
                self.record_whole_purchase(order_idx, fill_idx, take, shares);
            }
        }
        self.trade_count += self.lane_levels[lane][li].pool.active_count as u64;
        if self.tracked {
            let inv_total = 1.0 / level.stock_total_open;
            for &(sc, u) in &level.countries {
                self.record_cross_country(sc, order_idx, take * (u * inv_total));
            }
            if let Some(owned) = level.internal.get(&acct) {
                for &(fi, u) in owned {
                    self.record_internal_value(fi, order_idx, take * (u * inv_total))?;
                }
            }
        }
        self.defer_pooled_trade(order_idx, lane, li, take, false);
        self.fair_generations.touch(FairResource::Lane, lane);
        let level = &mut self.lane_levels[lane][li];
        let newly_pooled = !level.pool.has_pooled_sales;
        level.pool.take(take);
        self.active_levels[lane].set(li, level.pool.total > 0.0);
        if newly_pooled && level.pool.has_pooled_sales {
            self.pooled_dirty_offers
                .extend_from_slice(&level.pool.offer_idxs);
        }
        self.lane_levels[lane][li].country_shares = None;

        self.finish_fair_purchase(order_idx, take, amount);
        Ok(())
    }

    fn prepare_fair_pool(
        &mut self,
        lane: usize,
        li: usize,
        lv: &mut FairRoutedLevel,
        scratch: &mut IndexMap<u32, f64>,
    ) {
        if !self.tracked {
            return;
        }
        let level = &mut self.lane_levels[lane][li];
        lv.stock_total_open = level.pool.total;
        if !level.has_internal_price {
            if let Some(shares) = &level.country_shares {
                lv.countries.clear();
                lv.countries.extend_from_slice(shares);
                return;
            }
        }
        scratch.clear();
        lv.internal.clear();
        for (pos, &fi) in level.pool.offer_idxs.iter().enumerate() {
            let fi = fi as usize;
            let units = level.pool.remaining_at(pos);
            *scratch.entry(self.offer_country[fi]).or_insert(0.0) += units;
            if units > 0.0
                && (self.offer_flags[fi] & FF_HAS_INTERNAL_PRICE) != 0
                && self.offer_internal_price[fi] > 0.0
            {
                lv.internal
                    .entry(self.offer_acct[fi])
                    .or_default()
                    .push((fi as u32, units));
            }
        }
        lv.countries.clear();
        lv.countries
            .extend(scratch.iter().map(|(&country, &units)| (country, units)));
        if !level.has_internal_price {
            level.country_shares = Some(lv.countries.clone());
        }
    }

    fn clear_fair_group(
        &mut self,
        topology: &FairGroupTopology,
        scratch: &mut FairScratch,
        own_scratch: &mut Vec<u32>,
    ) -> Result<(), String> {
        FairExecution::Live(self).clear(topology, scratch, own_scratch)
    }

    fn apply_fair_trade(
        &mut self,
        topology: &FairGroupTopology,
        lane: usize,
        li: usize,
        order: u32,
        price: f64,
        take: f64,
        amount: f64,
        pool_avail: f64,
        level: &mut FairRoutedLevel,
    ) -> Result<(), String> {
        if level.stock.is_some() || level.scalar_offer.is_some() {
            self.fair_routed_trade(
                topology, lane, li, order, price, take, amount, pool_avail, level,
            )?;
        } else {
            self.fair_pool_trade(lane, li, order, price, take, amount, level)?;
        }
        self.finish_fair_quantity(self.order_qty_group[order as usize], take);
        Ok(())
    }

    fn fair_routed_trade(
        &mut self,
        topology: &FairGroupTopology,
        lane: usize,
        li: usize,
        order_idx: u32,
        price: f64,
        take: f64,
        amount: f64,
        pool_avail: f64,
        level: &mut FairRoutedLevel,
    ) -> Result<(), String> {
        let oi = order_idx as usize;
        let acct = self.order_acct[oi];
        let whole_units = (self.order_flags[oi] & OF_WHOLE_UNITS) != 0;
        if self.flow_summary.is_some() {
            if let Some(stock) = &level.stock {
                self.flush_pooled_trades();
                self.record_pool_flow(
                    order_idx,
                    price,
                    PoolShare {
                        factor: stock.factor,
                        fraction: take / stock.total,
                    },
                    Some(stock),
                    lane,
                    li,
                );
            } else if let Some(fi) = level.scalar_offer {
                let available = level.scalar_remaining;
                let units = available.min((take / available) * available);
                self.record_flow(order_idx, fi, units, price);
            }
        }

        let need_fill = !self.omit_fills || whole_units;
        if need_fill {
            let (sc, sup_set_idx) = if self.omit_fills {
                (NONE, NONE)
            } else if let Some(sups) = level.suppliers.as_slice(topology) {
                if level.sup_set_idx == NONE {
                    level.sup_set_idx = match level.suppliers.pool_index(topology) {
                        Some(pool) => {
                            let slot = pool.receipt_slot;
                            let id = self.routed_sup_sets.get(slot).copied().unwrap_or(NONE);
                            if id != NONE {
                                id
                            } else {
                                let id = self.intern_sup_set(sups);
                                if self.routed_sup_sets.len() <= slot {
                                    self.routed_sup_sets.resize(slot + 1, NONE);
                                }
                                self.routed_sup_sets[slot] = id;
                                id
                            }
                        }
                        _ => self.intern_sup_set(sups),
                    };
                }
                (level.seller_country, level.sup_set_idx)
            } else {
                unreachable!("Routed trade must have suppliers")
            };
            let fill_idx = self.fills.len();
            self.fills.push(BinFill {
                order_idx,
                flags: 0,
                seller_country: sc,
                buyer_country: self.order_country[oi],
                seller_state: NONE,
                spill_book: NONE,
                sup_set_idx,
                unit_price: price,
                units: take,
                reserved_units: f64::NAN,
            });
            if whole_units {
                let shares = match &level.stock {
                    Some(st) => st.supply_shares(),
                    None if level.scalar_offer.is_some() => {
                        [(level.scalar_offer.unwrap(), 1.0)].into()
                    }
                    None => unreachable!("Routed trade must have stock"),
                };
                self.record_whole_purchase(order_idx, fill_idx, take, shares);
            }
        }

        if level.scalar_offer.is_some() {
            self.trade_count += (level.scalar_remaining > 0.0) as u64;
            if self.tracked {
                let inv_total = 1.0 / level.stock_total_open;
                for &(sc, u) in &level.countries {
                    self.record_cross_country(sc, order_idx, take * (u * inv_total));
                }
                if let Some(owned) = level.internal.get(&acct) {
                    for &(offer, u) in owned {
                        self.record_internal_value(offer, order_idx, take * (u * inv_total))?;
                    }
                }
            }
        } else if level.stock.is_some() {
            let active_cnt = level.stock.as_ref().unwrap().active_count as u64;
            self.trade_count += active_cnt;
            if self.tracked {
                let inv_total = 1.0 / level.stock_total_open;
                for &(sc, u) in &level.countries {
                    self.record_cross_country(sc, order_idx, take * (u * inv_total));
                }
                if let Some(owned) = level.internal.get(&acct) {
                    for &(fi, u) in owned {
                        self.record_internal_value(fi, order_idx, take * (u * inv_total))?;
                    }
                }
            }
        }

        level.take_routed(take, pool_avail);
        self.finish_fair_purchase(order_idx, take, amount);

        Ok(())
    }

    fn clear_single_order(
        &mut self,
        order_idx: u32,
        factors_by_level: &[Vec<(f64, Vec<u32>)>],
        scratch: &mut SingleScratch,
        own_scratch: &mut Vec<u32>,
    ) -> Result<(), String> {
        let oi = order_idx as usize;
        let qg = self.order_qty_group[oi];
        let mut wanted = if self.carried_present[oi] {
            self.carried_wanted[oi]
        } else if qg != NONE {
            self.order_units[oi].min(self.qty_group_rem[qg as usize])
        } else {
            self.order_units[oi]
        };
        let mut order_budget = if self.carried_present[oi] {
            self.carried_budget[oi]
        } else if (self.order_flags[oi] & OF_HAS_MAX_SPEND) != 0 {
            self.order_max_spend[oi]
        } else {
            f64::MAX
        };
        if !(wanted > 0.0) {
            return Ok(());
        }
        let elig = self.order_elig_set[oi];
        let lane = self.order_lane[oi] as usize;
        let of = self.order_flags[oi];
        let has_sup_id = (of & OF_HAS_SUPPLIER_OFFER_ID) != 0;
        let has_contract = (of & OF_HAS_CONTRACT_PRICE) != 0;
        let buyer_acct = self.order_acct[oi];
        let max_price = self.order_max_price[oi];

        // Case 1: Unrestricted open order
        if elig == NONE && !has_sup_id && !has_contract && !self.has_restrictions(order_idx) {
            let own_take = self.fill_own_stock(order_idx, wanted, own_scratch)?;
            wanted = (wanted - own_take).max(0.0);
            if qg != NONE && own_take > 0.0 {
                self.set_quantity_remaining(
                    qg as usize,
                    (self.qty_group_rem[qg as usize] - own_take).max(0.0),
                );
            }
            if !(wanted > 0.0) {
                return Ok(());
            }
            let level_count = self.lane_levels[lane].len();
            if self.has_demand_curve {
                let budget = self.budgets[buyer_acct as usize]
                    .min(order_budget)
                    .min(self.group_budget(order_idx));
                if budget > 0.0 {
                    let mut curve_count = 0usize;
                    for li in 0..level_count {
                        let price = self.lane_levels[lane][li].price;
                        if price > max_price {
                            break;
                        }
                        let ptot = self.lane_levels[lane][li].pool.total;
                        if !(ptot > 0.0) {
                            continue;
                        }
                        if !self.has_pref_factors {
                            if curve_count == scratch.curve_groups.len() {
                                scratch.curve_groups.push(SingleCurveGroup {
                                    price,
                                    level_idx: li,
                                    offers: Vec::new(),
                                    whole_pool: true,
                                    factor: 1.0,
                                    remaining: ptot,
                                });
                            } else {
                                let group = &mut scratch.curve_groups[curve_count];
                                group.price = price;
                                group.level_idx = li;
                                group.offers.clear();
                                group.whole_pool = true;
                                group.factor = 1.0;
                                group.remaining = ptot;
                            }
                            curve_count += 1;
                        } else {
                            let live = self.lane_levels[lane][li].pool.active_count;
                            for (factor, offers) in &factors_by_level[li] {
                                let mut remaining = 0.0;
                                scratch.preference_offers.clear();
                                for &fi in offers {
                                    let units = self.offer_remaining(fi);
                                    if units > 0.0 {
                                        scratch.preference_offers.push(fi);
                                        remaining += units;
                                    }
                                }
                                if scratch.preference_offers.is_empty() {
                                    continue;
                                }
                                if curve_count == scratch.curve_groups.len() {
                                    scratch.curve_groups.push(SingleCurveGroup {
                                        price,
                                        level_idx: li,
                                        offers: Vec::new(),
                                        whole_pool: false,
                                        factor: *factor,
                                        remaining,
                                    });
                                }
                                let group = &mut scratch.curve_groups[curve_count];
                                group.price = price;
                                group.level_idx = li;
                                group.offers.clear();
                                group.whole_pool = scratch.preference_offers.len() == live;
                                if !group.whole_pool {
                                    std::mem::swap(
                                        &mut group.offers,
                                        &mut scratch.preference_offers,
                                    );
                                }
                                group.factor = *factor;
                                group.remaining = remaining;
                                curve_count += 1;
                            }
                        }
                    }
                    if curve_count >= 2 {
                        scratch.pref_groups.clear();
                        scratch
                            .pref_groups
                            .extend(scratch.curve_groups[..curve_count].iter().map(|g| {
                                PreferenceGroup {
                                    unit_price: g.price,
                                    factor: g.factor,
                                    remaining: g.remaining,
                                }
                            }));
                        if allocate_fair_curve_into(
                            &scratch.pref_groups,
                            wanted,
                            budget,
                            self.curve_sensitivity,
                            &mut scratch.curve_alloc,
                            self.curve_weights.get(lane),
                        ) {
                            for (i, g) in scratch.curve_groups[..curve_count].iter().enumerate() {
                                let u = scratch.curve_alloc.units[i];
                                let seg_units = u.min(g.remaining);
                                let take = seg_units.min(wanted);
                                if !(take > 0.0) {
                                    continue;
                                }
                                let amount = if g.whole_pool {
                                    self.buy_from_pool_plain(
                                        order_idx,
                                        lane,
                                        g.level_idx,
                                        g.price,
                                        take,
                                        PlainPurchase::Pool,
                                    )?
                                } else {
                                    self.buy_from_pool_plain(
                                        order_idx,
                                        lane,
                                        g.level_idx,
                                        g.price,
                                        take,
                                        PlainPurchase::Subset(g.offers.as_slice(), g.remaining),
                                    )?
                                };
                                wanted = (wanted - take).max(0.0);
                                if qg != NONE {
                                    self.set_quantity_remaining(
                                        qg as usize,
                                        (self.qty_group_rem[qg as usize] - take).max(0.0),
                                    );
                                }
                                order_budget = (order_budget - amount).max(0.0);
                            }
                            return Ok(());
                        }
                    }
                }
            }
            for li in 0..level_count {
                let price = self.lane_levels[lane][li].price;
                if !(wanted > 0.0) || price > max_price {
                    break;
                }
                let ptot = self.lane_levels[lane][li].pool.total;
                if !(ptot > 0.0) {
                    continue;
                }
                let budget = self.budgets[buyer_acct as usize]
                    .min(order_budget)
                    .min(self.group_budget(order_idx));
                let take = wanted
                    .min(ptot)
                    .min(if price > 0.0 { budget / price } else { wanted });
                if !(take > 0.0) {
                    continue;
                }
                let amount = self.buy_from_pool_plain(
                    order_idx,
                    lane,
                    li,
                    price,
                    take,
                    PlainPurchase::Pool,
                )?;
                wanted = (wanted - take).max(0.0);
                if qg != NONE {
                    self.set_quantity_remaining(
                        qg as usize,
                        (self.qty_group_rem[qg as usize] - take).max(0.0),
                    );
                }
                order_budget = (order_budget - amount).max(0.0);
            }
            return Ok(());
        }

        // Case 2: Routed or restricted open order (no supplierOfferId, no contractUnitPrice)
        if !has_sup_id && !has_contract {
            let own_take = self.fill_own_stock(order_idx, wanted, own_scratch)?;
            wanted = (wanted - own_take).max(0.0);
            if qg != NONE && own_take > 0.0 {
                self.set_quantity_remaining(
                    qg as usize,
                    (self.qty_group_rem[qg as usize] - own_take).max(0.0),
                );
            }
            if !(wanted > 0.0) {
                return Ok(());
            }
            let restricted = self.has_restrictions(order_idx);
            let owns_in_lane = self.order_has_own_lane[oi];
            let level_count = self.lane_levels[lane].len();
            for li in 0..level_count {
                let level = &self.lane_levels[lane][li];
                let price = level.price;
                if !(wanted > 0.0) || price > max_price {
                    break;
                }
                if !(level.pool.total > 0.0) {
                    continue;
                }
                let offers = &level.pool.offer_idxs;
                let eligible_offers = if elig == NONE {
                    offers
                } else {
                    match scratch
                        .eligible_by_level
                        .entry((lane, li, elig))
                        .or_insert_with(|| {
                            let filtered: Vec<_> = offers
                                .iter()
                                .copied()
                                .filter(|&fi| self.elig_contains(elig, fi))
                                .collect();
                            if filtered.len() == offers.len() {
                                LevelEligibility::All
                            } else {
                                LevelEligibility::Subset(filtered)
                            }
                        }) {
                        LevelEligibility::All => offers,
                        LevelEligibility::Subset(filtered) => filtered,
                    }
                };
                let budget = self.budgets[buyer_acct as usize]
                    .min(order_budget)
                    .min(self.group_budget(order_idx));
                let affordable = if price == 0.0 { wanted } else { budget / price };
                // Routed sales post seller cash immediately. A singleton can
                // use the plain purchase path if its legacy share is exact.
                if !restricted && eligible_offers.len() == 1 && offers.len() == 1 {
                    let fi = offers[0];
                    let available = level.pool.remaining_at(0);
                    let take = wanted.min(available).min(affordable);
                    if take > 0.0
                        && self.offer_acct[fi as usize] != buyer_acct
                        && (take / available) * available == take
                    {
                        let amount = self.buy_from_pool_plain(
                            order_idx,
                            lane,
                            li,
                            price,
                            take,
                            PlainPurchase::RoutedSingle(fi),
                        )?;
                        wanted = (wanted - take).max(0.0);
                        if qg != NONE {
                            self.set_quantity_remaining(
                                qg as usize,
                                (self.qty_group_rem[qg as usize] - take).max(0.0),
                            );
                        }
                        order_budget = (order_budget - amount).max(0.0);
                        continue;
                    }
                }
                scratch.rows.clear();
                let mut total = 0.0;
                for &fi in eligible_offers {
                    if (owns_in_lane && self.offer_acct[fi as usize] == buyer_acct)
                        || (restricted && !self.may_trade(order_idx, fi))
                    {
                        continue;
                    }
                    let pos = self.offer_loc[fi as usize].2 as usize;
                    let avail = level.pool.remaining_at(pos);
                    if avail > 0.0 {
                        scratch.rows.push((fi, avail));
                        total += avail;
                    }
                }
                if !(total > 0.0) {
                    continue;
                }
                let take = wanted.min(total).min(affordable);
                if !(take > 0.0) {
                    continue;
                }
                let fill_idx = self.fills.len();
                if !self.omit_fills || (of & OF_WHOLE_UNITS) != 0 {
                    self.fills.push(BinFill {
                        order_idx,
                        flags: 0,
                        seller_country: if self.omit_fills {
                            NONE
                        } else {
                            self.seller_country_of(scratch.rows.iter().map(|&(fi, _)| fi))
                        },
                        buyer_country: self.order_country[oi],
                        seller_state: NONE,
                        spill_book: NONE,
                        sup_set_idx: NONE,
                        unit_price: price,
                        units: take,
                        reserved_units: f64::NAN,
                    });
                }
                if (of & OF_WHOLE_UNITS) != 0 {
                    let shares: Vec<(u32, f64)> = scratch
                        .rows
                        .iter()
                        .map(|&(fi, available)| (fi, available / total))
                        .collect();
                    self.record_whole_purchase(order_idx, fill_idx, take, shares.into());
                }
                self.flush_pooled_trades();
                let fraction = take / total;
                let buyer = buyer_acct as usize;
                let spend_group = self.order_spend_group[oi];
                let floor = self.floors[buyer];
                let mut buyer_cash = self.cash[buyer];
                let mut buyer_budget = self.budgets[buyer];
                let mut spend_left = self.group_budget(order_idx);
                let mut delivered = self.order_deliv[oi];
                let mut cost = self.order_cost[oi];
                let mut qty_left = if qg != NONE {
                    self.qty_group_rem[qg as usize]
                } else {
                    0.0
                };
                for &(fi, available) in &scratch.rows {
                    let units = available.min(fraction * available);
                    if !(units > 0.0) {
                        continue;
                    }
                    let f = fi as usize;
                    self.record_cross_country_now(self.offer_country[f], order_idx, units);
                    let amount = units * price;
                    if !amount.is_finite() {
                        return Err("Non-finite trade value".to_string());
                    }
                    self.record_flow_now(order_idx, fi, units, price);
                    self.trade_count += 1;
                    self.record_price(self.order_comm[oi], self.order_book[oi], units, amount);
                    wanted = (wanted - units).max(0.0);
                    if qg != NONE {
                        qty_left = (qty_left - units).max(0.0);
                    }
                    let pos = self.offer_loc[f].2 as usize;
                    let level = &mut self.lane_levels[lane][li];
                    level.pool.set_remaining_pos(
                        pos,
                        (available - units).max(0.0),
                        &mut level.accrued_sold,
                    );
                    if !level.accrued_sold.is_empty() {
                        level.accrued_dirty = true;
                    }
                    level.country_shares = None;
                    self.active_levels[lane].set(li, level.pool.total > 0.0);
                    order_budget = (order_budget - amount).max(0.0);
                    buyer_budget = (buyer_budget - amount).max(0.0);
                    if amount > 0.0 {
                        spend_left = (spend_left - amount).max(0.0);
                    }
                    buyer_cash = (buyer_cash - amount).max(floor);
                    let seller = self.offer_acct[f];
                    self.cash[seller as usize] = self.credited(seller, amount)?;
                    delivered += units;
                    cost += amount;
                    self.offer_totals[f].sold += units;
                    self.offer_totals[f].delivered += units;
                    self.offer_totals[f].revenue += amount;
                }
                self.cash[buyer] = buyer_cash;
                self.set_budget(buyer, buyer_budget);
                self.order_deliv[oi] = delivered;
                self.order_cost[oi] = cost;
                if qg != NONE {
                    self.set_quantity_remaining(qg as usize, qty_left);
                }
                if spend_group != NONE {
                    self.set_spend_remaining(spend_group as usize, spend_left);
                }
            }
            return Ok(());
        }

        // Case 3: Named supplier / contract order
        let sup_fi = self.order_supplier[oi];
        if sup_fi == UNKNOWN_SUPPLIER {
            return Ok(());
        }
        let named = [sup_fi];
        let candidates: &[u32] = if has_sup_id && sup_fi != NONE {
            if self.offer_lane[sup_fi as usize] == lane as u32 {
                &named
            } else {
                &[]
            }
        } else {
            &self.lane_offers_sorted[lane]
        };
        scratch.tier_index.clear();
        let mut tier_count = 0usize;
        for &fi in candidates {
            let f = fi as usize;
            let eff_price = if has_contract {
                self.order_contract_price[oi]
            } else {
                self.offer_price[f]
            };
            if self.offer_acct[f] != buyer_acct && eff_price > max_price {
                continue;
            }
            if !self.may_trade(order_idx, fi) {
                continue;
            }
            if elig != NONE && !self.elig_contains(elig, fi) {
                continue;
            }
            let tier_price = if self.offer_acct[f] == buyer_acct {
                0.0
            } else {
                eff_price
            };
            let key = tier_price.to_bits();
            let ti = if let Some(&ti) = scratch.tier_index.get(&key) {
                ti
            } else {
                let ti = tier_count;
                tier_count += 1;
                if ti == scratch.tiers.len() {
                    scratch.tiers.push((tier_price, Vec::new()));
                } else {
                    scratch.tiers[ti].0 = tier_price;
                    scratch.tiers[ti].1.clear();
                }
                scratch.tier_index.insert(key, ti);
                ti
            };
            scratch.tiers[ti].1.push(fi);
        }
        scratch.tiers[..tier_count]
            .sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        for ti in 0..tier_count {
            let tier = &scratch.tiers[ti].1;
            for internal in [true, false] {
                scratch.named_group.clear();
                scratch.named_group.extend(
                    tier.iter()
                        .copied()
                        .filter(|&fi| (self.offer_acct[fi as usize] == buyer_acct) == internal),
                );
                if scratch.named_group.is_empty() {
                    continue;
                }
                let total: f64 = scratch
                    .named_group
                    .iter()
                    .map(|&fi| self.offer_remaining(fi))
                    .sum();
                let price = if has_contract {
                    self.order_contract_price[oi]
                } else {
                    self.offer_price[scratch.named_group[0] as usize]
                };
                let budget = self.budgets[buyer_acct as usize]
                    .min(order_budget)
                    .min(self.group_budget(order_idx));
                let take = wanted.min(total).min(if internal || price == 0.0 {
                    wanted
                } else {
                    budget / price
                });
                if !(take > 0.0) || !(total > 0.0) {
                    continue;
                }
                let fill_idx = self.fills.len();
                if !self.omit_fills || (!internal && (of & OF_WHOLE_UNITS) != 0) {
                    self.fills.push(BinFill {
                        order_idx,
                        flags: if internal { FL_INTERNAL } else { 0 },
                        seller_country: if self.omit_fills {
                            NONE
                        } else {
                            self.seller_country_of(scratch.named_group.iter().copied())
                        },
                        buyer_country: self.order_country[oi],
                        seller_state: NONE,
                        spill_book: NONE,
                        sup_set_idx: NONE,
                        unit_price: if internal { 0.0 } else { price },
                        units: take,
                        reserved_units: f64::NAN,
                    });
                }
                if !internal && (of & OF_WHOLE_UNITS) != 0 {
                    let shares: Vec<(u32, f64)> = scratch
                        .named_group
                        .iter()
                        .filter_map(|&fi| {
                            let u = self.offer_remaining(fi);
                            if u > 0.0 {
                                Some((fi, u / total))
                            } else {
                                None
                            }
                        })
                        .collect();
                    self.record_whole_purchase(order_idx, fill_idx, take, shares.into());
                }
                for &fi in &scratch.named_group {
                    let available = self.offer_remaining(fi);
                    let units = available.min((take / total) * available);
                    if !(units > 0.0) {
                        continue;
                    }
                    self.record_delivery(fi, order_idx, units)?;
                    let unit_price = if internal { 0.0 } else { price };
                    let amount = units * unit_price;
                    if !amount.is_finite() {
                        return Err("Non-finite trade value".to_string());
                    }
                    if !internal {
                        self.record_flow(order_idx, fi, units, price);
                    }
                    self.trade_count += 1;
                    if !internal {
                        self.record_price(self.order_comm[oi], self.order_book[oi], units, amount);
                    }
                    wanted = (wanted - units).max(0.0);
                    if qg != NONE {
                        self.set_quantity_remaining(
                            qg as usize,
                            (self.qty_group_rem[qg as usize] - units).max(0.0),
                        );
                    }
                    self.set_offer_remaining(fi, (available - units).max(0.0));
                    if !internal {
                        order_budget = (order_budget - amount).max(0.0);
                        self.set_budget(
                            buyer_acct as usize,
                            (self.budgets[buyer_acct as usize] - amount).max(0.0),
                        );
                        self.spend_from_group(order_idx, amount);
                        self.debit(buyer_acct, amount);
                        let sa = self.offer_acct[fi as usize];
                        let nc = self.credited(sa, amount)?;
                        self.cash[sa as usize] = nc;
                    }
                    self.order_deliv[oi] += units;
                    self.order_cost[oi] += amount;
                    let f = fi as usize;
                    if internal {
                        self.offer_int_deliv[f] += units;
                        self.record_internal_deliv(fi, order_idx, units);
                        add_opt(&mut self.order_int_deliv[oi], units);
                    } else {
                        self.offer_totals[f].sold += units;
                    }
                    self.offer_totals[f].delivered += units;
                    self.offer_totals[f].revenue += amount;
                }
            }
            if !(wanted > 0.0) {
                break;
            }
        }
        Ok(())
    }

    fn reconcile_whole_purchases(&mut self) -> Result<(), String> {
        if self.whole_purchases.is_empty() {
            return Ok(());
        }
        if self.defer_whole_on_overdraft && self.cash.iter().any(|&c| c < 0.0) {
            return Ok(());
        }
        let mut changed_prices: FxHashSet<(u32, u32)> = FxHashSet::default();
        let mut purchases = std::mem::take(&mut self.whole_purchases);
        for (_, mut purchase) in purchases.drain(..) {
            let nearest = purchase.units.round();
            let tolerance = 8.0 * f64::EPSILON * purchase.units * (purchase.fill_count as f64);
            if nearest > 0.0 && (nearest - purchase.units).abs() <= tolerance {
                continue;
            }
            let mut excess = purchase.units - purchase.units.floor();
            while excess > 0.0 {
                let Some(rf) = purchase.tail.pop() else {
                    break;
                };
                let fill_units = self.fills[rf.fill_idx].units;
                let units = fill_units.min(excess);
                if !(units > 0.0) {
                    continue;
                }
                self.fills[rf.fill_idx].reserved_units = fill_units;
                self.fills[rf.fill_idx].units = fill_units - units;
                let fill_now_zero = self.fills[rf.fill_idx].units == 0.0;
                let fill_price = self.fills[rf.fill_idx].unit_price;
                let fill_spill = self.fills[rf.fill_idx].spill_book;
                let oi = self.fills[rf.fill_idx].order_idx as usize;
                self.whole_refunded_lanes.push(self.order_lane[oi]);
                excess -= units;

                let amount = units * fill_price;
                self.order_deliv[oi] = (self.order_deliv[oi] - units).max(0.0);
                self.order_cost[oi] = (self.order_cost[oi] - amount).max(0.0);
                let buyer_acct = self.order_acct[oi];
                let nc = self.credited(buyer_acct, amount)?;
                self.cash[buyer_acct as usize] = nc;

                let pkey = (
                    self.order_comm[oi],
                    if fill_spill != NONE {
                        fill_spill
                    } else {
                        self.order_book[oi]
                    },
                );
                if let Some(obs) = self.prices.get_mut(&pkey) {
                    obs.units -= units;
                    obs.value = (obs.value - amount).max(0.0);
                    changed_prices.insert(pkey);
                }

                let buyer_country = self.order_country[oi];
                let comm = self.order_comm[oi];
                for &(fi, share) in rf.suppliers.iter() {
                    let f = fi as usize;
                    let supplier_units = units * share;
                    let refund = amount * share;
                    self.release_flow(oi as u32, fi, supplier_units, fill_price);
                    self.offer_totals[f].sold =
                        (self.offer_totals[f].sold - supplier_units).max(0.0);
                    self.offer_totals[f].delivered =
                        (self.offer_totals[f].delivered - supplier_units).max(0.0);
                    self.offer_totals[f].revenue = (self.offer_totals[f].revenue - refund).max(0.0);
                    self.debit(self.offer_acct[f], refund);
                    if fill_now_zero {
                        self.trade_count = self.trade_count.saturating_sub(1);
                    }
                    let sc = self.offer_country[f];
                    if self.tracked && sc != NONE && buyer_country != NONE && sc != buyer_country {
                        let slot = self.across_slot(sc, buyer_country, comm);
                        let value = &mut self.delivered_across[slot];
                        *value -= supplier_units;
                        if !(*value > 0.0) {
                            *value = 0.0;
                        }
                    }
                }
            }
        }
        self.whole_purchases = purchases;
        for pkey in changed_prices {
            if let Some(obs) = self.prices.get_mut(&pkey) {
                if !(obs.units > 0.0) {
                    self.prices.remove(&pkey);
                } else {
                    obs.unit_price = obs.value / obs.units;
                }
            }
        }
        Ok(())
    }

    fn populate_opening_books(
        &mut self,
        spillover_order_idxs: &[u32],
        spillover_units: &[f64],
        qty_group_max: &[f64],
        opening_source: Option<(&[f64], &[f64])>,
        topology: &StaticTopology,
        scratch: &mut RunScratch,
    ) {
        if !self.tracked {
            return;
        }
        for fi in 0..self.num_offers {
            let oc = self.offer_country[fi];
            if oc != NONE {
                let comm = self.offer_comm[fi];
                let avail = self.offer_avail_open[fi];
                self.country_book_mut(oc, comm).supply += avail;
            }
        }
        for oi in 0..self.num_orders {
            if (self.order_flags[oi] & OF_AFTER_MARKET) != 0 && self.order_units[oi] == 0.0 {
                continue;
            }
            let oc = self.order_country[oi];
            if oc != NONE && (self.order_flags[oi] & OF_HAS_DEMAND_STEP_POS) == 0 {
                let comm = self.order_comm[oi];
                let units = self.order_units[oi];
                self.country_book_mut(oc, comm).demand += units;
            }
        }
        let sp_map = &mut scratch.spillover_by_order;
        sp_map.clear();
        for (&oi, &u) in spillover_order_idxs.iter().zip(spillover_units.iter()) {
            if u > 0.0 {
                sp_map.insert(oi, u);
            }
        }
        let opening_budget = &mut scratch.opening_budget;
        opening_budget.clear();
        match opening_source {
            Some((cash_open, credit_open)) => {
                opening_budget.extend_from_slice(cash_open);
                for (i, &c) in credit_open.iter().enumerate() {
                    if c > 0.0 {
                        opening_budget[i] += c;
                    }
                }
            }
            None => opening_budget.extend_from_slice(&self.budgets),
        }
        let group_asked = &mut scratch.group_asked;
        group_asked.resize(qty_group_max.len(), 0.0);
        group_asked.fill(0.0);
        for oi in 0..self.num_orders {
            if (self.order_flags[oi] & OF_HAS_DEMAND_STEP_POS) != 0 {
                continue;
            }
            let qg = self.order_qty_group[oi];
            if qg != NONE {
                group_asked[qg as usize] += self.order_units[oi];
            }
        }
        let group_counted = &mut scratch.group_counted;
        group_counted.resize(qty_group_max.len(), false);
        group_counted.fill(false);
        let group_left = &mut scratch.group_left;
        group_left.clear();
        group_left.extend_from_slice(qty_group_max);
        for &order_idx in &topology.sorted_orders {
            let oi = order_idx as usize;
            if (self.order_flags[oi] & OF_AFTER_MARKET) != 0 && self.order_units[oi] == 0.0 {
                continue;
            }
            if (self.order_flags[oi] & OF_HAS_DEMAND_STEP_POS) != 0 {
                continue;
            }
            let cid = self.order_country[oi];
            if cid == NONE {
                continue;
            }
            let comm = self.order_comm[oi];
            let qg = self.order_qty_group[oi];
            if qg == NONE {
                let u = self.order_units[oi];
                let sp = sp_map.get(&order_idx).copied().unwrap_or(0.0);
                let spilled = u.min(sp);
                let row = self.country_book_mut(cid, comm);
                add_opt(&mut row.requested, u);
                if spilled > 0.0 {
                    add_opt(&mut row.spillover_requested, spilled);
                }
            } else if !group_counted[qg as usize] {
                group_counted[qg as usize] = true;
                let req = qty_group_max[qg as usize].min(group_asked[qg as usize]);
                let row = self.country_book_mut(cid, comm);
                add_opt(&mut row.requested, req);
            }
            let price = if (self.order_flags[oi] & OF_HAS_CONTRACT_PRICE) != 0 {
                self.order_contract_price[oi]
            } else {
                self.order_max_price[oi]
            };
            let mut units = self.order_units[oi];
            if qg != NONE {
                units = units.min(group_left[qg as usize]);
            }
            if price > 0.0 {
                if (self.order_flags[oi] & OF_HAS_MAX_SPEND) != 0 {
                    units = units.min(self.order_max_spend[oi] / price);
                }
                let ab = opening_budget[self.order_acct[oi] as usize].max(0.0);
                units = units.min(ab / price);
            }
            units = units.max(0.0);
            let row = self.country_book_mut(cid, comm);
            add_opt(&mut row.funded, units);
            let rstate = self.order_reg_state[oi];
            if rstate != NONE {
                self.regional_book_mut(rstate, comm).funded += units;
            }
            if price > 0.0 {
                opening_budget[self.order_acct[oi] as usize] -= units * price;
            }
            if qg != NONE {
                group_left[qg as usize] -= units;
            }
        }
    }

    fn flush_pooled_and_credit(&mut self) -> Result<(), String> {
        self.flush_pooled_trades();
        self.pooled_dirty_offers.sort_unstable();
        self.pooled_dirty_offers.dedup();
        for &offer_idx in &self.pooled_dirty_offers {
            let fi = offer_idx as usize;
            let (lane, li, pos) = self.offer_loc[fi];
            let lvl = &self.lane_levels[lane as usize][li as usize];
            if !lvl.pool.has_pooled_sales {
                continue;
            }
            let pos_u = pos as usize;
            let accrued = if pos_u < lvl.accrued_sold.len() {
                lvl.accrued_sold[pos_u]
            } else {
                0.0
            };
            let units = accrued + lvl.pool.pooled_sold_at(pos_u);
            let amount = units * self.offer_price[fi];
            self.offer_totals[fi].sold += units;
            self.offer_totals[fi].delivered += units;
            self.offer_totals[fi].revenue += amount;
            let sa = self.offer_acct[fi];
            let nc = self.credited(sa, amount)?;
            self.cash[sa as usize] = nc;
        }
        Ok(())
    }

    fn offer_delivered_preview(&self) -> Vec<f64> {
        let mut out: Vec<f64> = self.offer_totals.iter().map(|t| t.delivered).collect();
        if self.pooled_dirty_offers.is_empty() {
            return out;
        }
        let mut seen = vec![false; self.num_offers];
        for &offer_idx in &self.pooled_dirty_offers {
            let fi = offer_idx as usize;
            if seen[fi] {
                continue;
            }
            seen[fi] = true;
            let (lane, li, pos) = self.offer_loc[fi];
            let lvl = &self.lane_levels[lane as usize][li as usize];
            if !lvl.pool.has_pooled_sales {
                continue;
            }
            let pos_u = pos as usize;
            let accrued = if pos_u < lvl.accrued_sold.len() {
                lvl.accrued_sold[pos_u]
            } else {
                0.0
            };
            out[fi] += accrued + lvl.pool.pooled_sold_at(pos_u);
        }
        out
    }

    fn finalize_tracked_books(&mut self) {
        if !self.tracked {
            return;
        }
        for oi in 0..self.num_orders {
            if (self.order_flags[oi] & OF_AFTER_MARKET) != 0 && self.order_units[oi] == 0.0 {
                continue;
            }
            let rstate = self.order_reg_state[oi];
            if rstate != NONE {
                let comm = self.order_comm[oi];
                let deliv = self.order_deliv[oi];
                let has_step = (self.order_flags[oi] & OF_HAS_DEMAND_STEP_POS) != 0;
                let row = self.regional_book_mut(rstate, comm);
                row.filled += deliv;
                if has_step {
                    row.funded += deliv;
                }
            }
        }
        for i in 0..self.across_touched.len() {
            let slot = self.across_touched[i];
            let units = self.delivered_across[slot];
            if !(units > 0.0) {
                continue;
            }
            let comm = (slot % self.across_comm_count) as u32;
            let pair = slot / self.across_comm_count;
            let buyer = (pair % self.across_country_count) as u32;
            let seller = (pair / self.across_country_count) as u32;
            self.country_book_mut(buyer, comm).imports += units;
            self.country_book_mut(seller, comm).exports += units;
        }
        for oi in 0..self.num_orders {
            if (self.order_flags[oi] & OF_AFTER_MARKET) != 0 && self.order_units[oi] == 0.0 {
                continue;
            }
            let cid = self.order_country[oi];
            if cid == NONE {
                continue;
            }
            let comm = self.order_comm[oi];
            let bought = self.order_deliv[oi];
            if (self.order_flags[oi] & OF_HAS_DEMAND_STEP_POS) != 0 && bought > 0.0 {
                let row = self.country_book_mut(cid, comm);
                row.demand += bought;
                add_opt(&mut row.requested, bought);
                add_opt(&mut row.funded, bought);
            }
            let row = self.country_book_mut(cid, comm);
            add_opt(&mut row.filled, bought);
        }
    }

    fn run(
        &mut self,
        spillover_order_idxs: &[u32],
        spillover_units: &[f64],
        qty_group_max: &[f64],
        topology: &StaticTopology,
        scratch: &mut RunScratch,
        cache: Option<(&mut LaneCache, &[f64], &[f64], bool)>,
    ) -> Result<(), String> {
        self.run_core(
            spillover_order_idxs,
            spillover_units,
            qty_group_max,
            topology,
            scratch,
            cache,
            false,
        )
    }

    fn run_phases_0_to_4(
        &mut self,
        spillover_order_idxs: &[u32],
        spillover_units: &[f64],
        qty_group_max: &[f64],
        topology: &StaticTopology,
        scratch: &mut RunScratch,
    ) -> Result<(), String> {
        self.run_core(
            spillover_order_idxs,
            spillover_units,
            qty_group_max,
            topology,
            scratch,
            None,
            true,
        )
    }

    fn finish_phases_5_to_8(
        &mut self,
        spillover_order_idxs: &[u32],
        spillover_units: &[f64],
        qty_group_max: &[f64],
        cash_open: &[f64],
        credit_open: &[f64],
        recompute_opening_books: bool,
        topology: &StaticTopology,
        scratch: &mut RunScratch,
    ) -> Result<(), String> {
        // Phase 5: After-market orders
        for &order_idx in &topology.after_market_orders {
            let oi = order_idx as usize;
            if self.order_units[oi] == 0.0 {
                let gidx = topology.order_fair_group[oi];
                let is_active_leader = gidx != NONE
                    && topology.fair_groups[gidx as usize].orders[0] == order_idx
                    && topology.fair_groups[gidx as usize]
                        .orders
                        .iter()
                        .any(|&o| self.order_units[o as usize] > 0.0);
                if !is_active_leader {
                    continue;
                }
            }
            if !topology.market_dispatch[oi] {
                continue;
            }
            let gidx = topology.order_fair_group[oi];
            if gidx != NONE {
                if topology.fair_groups[gidx as usize].orders[0] == order_idx {
                    self.clear_fair_group(
                        &topology.fair_groups[gidx as usize],
                        &mut scratch.fair,
                        &mut scratch.own_all,
                    )?;
                }
            } else {
                self.clear_single_order(
                    order_idx,
                    &topology.single_factors_by_level[self.order_lane[oi] as usize],
                    &mut scratch.single,
                    &mut scratch.own_all,
                )?;
            }
        }

        // Phase 6: Flush pooled offers
        self.flush_pooled_and_credit()?;

        // Phase 7: Reconcile whole household purchases
        self.reconcile_whole_purchases()?;

        // Phase 8: Finalize tracked country & regional books
        if self.tracked && recompute_opening_books {
            self.country_books.clear();
            self.regional_books.clear();
            self.populate_opening_books(
                spillover_order_idxs,
                spillover_units,
                qty_group_max,
                Some((cash_open, credit_open)),
                topology,
                scratch,
            );
        }
        self.finalize_tracked_books();
        Ok(())
    }

    fn run_core(
        &mut self,
        spillover_order_idxs: &[u32],
        spillover_units: &[f64],
        qty_group_max: &[f64],
        topology: &StaticTopology,
        scratch: &mut RunScratch,
        mut cache: Option<(&mut LaneCache, &[f64], &[f64], bool)>,
        stop_before_after_market: bool,
    ) -> Result<(), String> {
        scratch.local_curve.first_live_level.clear();
        let regions = topology.lane_regions.as_ref();
        let cache_whole = cache.as_ref().is_some_and(|(_, _, _, whole)| *whole);
        let (hits, mut fair_cache) = match cache.as_mut() {
            Some((cache, _, _, _)) => (Some(cache.hits.as_slice()), Some(&mut cache.fair)),
            None => (None, None),
        };
        let cached_order =
            |oi: usize| hits.is_some_and(|hits| hits[regions.unwrap().order_region[oi]]);
        macro_rules! count_trades {
            ($order:expr, $body:expr) => {{
                let before = self.trade_count;
                let result = $body;
                if hits.is_some() {
                    let region = regions.unwrap().order_region[$order as usize];
                    self.region_trades[region] += self.trade_count - before;
                }
                result
            }};
        }

        // Tracked opening country books: supply, demand, fundedDemandByCountry
        self.populate_opening_books(
            spillover_order_idxs,
            spillover_units,
            qty_group_max,
            None,
            topology,
            scratch,
        );

        let freight_by_state = &topology.freight_by_state;
        let home_by_country = &topology.home_by_country;

        let active_orders = &mut scratch.active_orders;
        let active_freight = &mut scratch.active_freight;
        let active_home = &mut scratch.active_home;
        let active_spill = &mut scratch.active_spill;
        let active_fb = &mut scratch.active_fb;
        active_orders.clear();
        active_freight.clear();
        active_home.clear();
        active_spill.clear();
        active_fb.clear();
        for &order_idx in &topology.sorted_orders {
            let oi = order_idx as usize;
            if self.order_units[oi] == 0.0 {
                // Zero-unit freight markers preserve scheduling, and fair leaders dispatch siblings.
                let gidx = topology.order_fair_group[oi];
                if topology.freight_priority_markers[oi]
                    || (gidx != NONE
                        && topology.fair_groups[gidx as usize].orders[0] == order_idx
                        && topology.fair_groups[gidx as usize]
                            .orders
                            .iter()
                            .any(|&o| self.order_units[o as usize] > 0.0))
                {
                    active_orders.push(order_idx);
                }
                continue;
            }
            active_orders.push(order_idx);
            if self.is_state_first_comm(self.order_comm[oi]) && self.order_state[oi] != NONE {
                active_freight.push(order_idx);
            }
            if (self.order_flags[oi] & OF_HOME_COUNTRY_FIRST) != 0 && self.order_country[oi] != NONE
            {
                active_home.push(order_idx);
            }
            if self.order_spill_len[oi] != 0 {
                active_spill.push(order_idx);
            }
            if self.order_fb_len[oi] != 0 {
                active_fb.push(order_idx);
            }
        }
        let sorted_orders = active_orders.as_slice();

        // Phase 0: ownSitesFirst
        if self.own_sites_first {
            for &order_idx in sorted_orders {
                let oi = order_idx as usize;
                if cached_order(oi) || self.order_units[oi] == 0.0 {
                    continue;
                }
                let of = self.order_flags[oi];
                if (of & (OF_HAS_SUPPLIER_OFFER_ID | OF_HAS_CONTRACT_PRICE)) != 0
                    || self.order_qty_group[oi] != NONE
                {
                    continue;
                }
                let acct = self.order_acct[oi];
                if self.market_first[acct as usize] {
                    continue;
                }
                let lane = self.order_lane[oi] as usize;
                if !self.order_has_own_lane[oi] {
                    continue;
                }
                let Some(own_raw) = self.own_by_lane[lane].get(&acct) else {
                    continue;
                };
                if own_raw.is_empty() {
                    continue;
                }
                let elig = self.order_elig_set[oi];
                scratch.own_all.clear();
                scratch.own_all.extend(
                    own_raw
                        .iter()
                        .copied()
                        .filter(|&fi| elig == NONE || self.elig_contains(elig, fi)),
                );
                let skip_outside = scratch
                    .own_all
                    .iter()
                    .any(|&fi| (self.offer_flags[fi as usize] & FF_SELL_OUTSIDE_FIRST) != 0);
                scratch.own_filtered.clear();
                scratch
                    .own_filtered
                    .extend(scratch.own_all.iter().copied().filter(|&fi| {
                        !skip_outside
                            || (self.offer_flags[fi as usize] & FF_SELL_OUTSIDE_FIRST) == 0
                    }));
                if scratch.own_filtered.is_empty() {
                    continue;
                }
                let mut wanted = self.order_units[oi];
                count_trades!(order_idx, {
                    for own_tier in 0u32..3 {
                        if !(wanted > 0.0) {
                            break;
                        }
                        scratch.own_tier.clear();
                        scratch.own_tier.extend(
                            scratch
                                .own_filtered
                                .iter()
                                .copied()
                                .filter(|&fi| self.own_tier_of(order_idx, fi) == own_tier),
                        );
                        let total: f64 = scratch
                            .own_tier
                            .iter()
                            .map(|&fi| self.offer_remaining(fi))
                            .sum();
                        let take = wanted.min(total);
                        if !(take > 0.0) {
                            continue;
                        }
                        if !self.omit_fills {
                            let sc = self.seller_country_of(scratch.own_tier.iter().copied());
                            let mut fl = FL_INTERNAL | FL_HAS_OWN_TIER | ((own_tier & 3) << 4);
                            if skip_outside {
                                fl |= FL_SKIP_OUTSIDE_FIRST;
                            }
                            self.fills.push(BinFill {
                                order_idx,
                                flags: fl,
                                seller_country: sc,
                                buyer_country: self.order_country[oi],
                                seller_state: NONE,
                                spill_book: NONE,
                                sup_set_idx: NONE,
                                unit_price: 0.0,
                                units: take,
                                reserved_units: f64::NAN,
                            });
                        }
                        for &fi in &scratch.own_tier {
                            let available = self.offer_remaining(fi);
                            let units = available.min((take / total) * available);
                            if !(units > 0.0) {
                                continue;
                            }
                            self.record_delivery(fi, order_idx, units)?;
                            self.set_offer_remaining(fi, (available - units).max(0.0));
                            let f = fi as usize;
                            self.offer_int_deliv[f] += units;
                            self.record_internal_deliv(fi, order_idx, units);
                            add_opt(&mut self.order_int_deliv[oi], units);
                            self.offer_totals[f].delivered += units;
                            self.trade_count += 1;
                        }
                        self.order_deliv[oi] += take;
                        wanted = (wanted - take).max(0.0);
                    }
                });
                if wanted < self.order_units[oi] {
                    self.fair_generations.touch(FairResource::Order, oi);
                    self.carried_present[oi] = true;
                    self.carried_wanted[oi] = wanted;
                    self.carried_budget[oi] = if (of & OF_HAS_MAX_SPEND) != 0 {
                        self.order_max_spend[oi]
                    } else {
                        f64::MAX
                    };
                }
            }
        }

        // Phase 0b: high-priority named supplier reservations (priority > 1)
        for &order_idx in &topology.phase0b_orders {
            let oi = order_idx as usize;
            if cached_order(oi) || self.order_units[oi] == 0.0 {
                continue;
            }
            let before = self.trade_count;
            let delivered = self.order_deliv[oi];
            count_trades!(
                order_idx,
                self.clear_single_order(
                    order_idx,
                    &topology.single_factors_by_level[self.order_lane[oi] as usize],
                    &mut scratch.single,
                    &mut scratch.own_all,
                )?
            );
            if self.trade_count != before || self.order_deliv[oi] != delivered {
                self.fair_generations.touch(FairResource::Order, oi);
            }
            self.carried_present[oi] = true;
            self.carried_wanted[oi] = 0.0;
            self.carried_budget[oi] = 0.0;
        }

        // Phase 1: state-first freight
        for &order_idx in active_freight.iter() {
            let oi = order_idx as usize;
            if cached_order(oi)
                || !self.is_state_first_comm(self.order_comm[oi])
                || self.order_state[oi] == NONE
            {
                continue;
            }
            let of = self.order_flags[oi];
            if (of & OF_STATE_FIRST_AFTER_HIGHER) != 0 {
                continue;
            }
            let acct = self.order_acct[oi];
            if self.market_first[acct as usize]
                || topology.is_outside_first(acct, self.order_lane[oi])
            {
                continue;
            }
            let qg = self.order_qty_group[oi];
            if qg != NONE && topology.deferred_reservation_qg[qg as usize] {
                continue;
            }
            let wanted = if self.carried_present[oi] {
                self.carried_wanted[oi]
            } else if qg != NONE {
                self.order_units[oi].min(self.qty_group_rem[qg as usize])
            } else {
                self.order_units[oi]
            };
            let ob = if self.carried_present[oi] {
                self.carried_budget[oi]
            } else if (of & OF_HAS_MAX_SPEND) != 0 {
                self.order_max_spend[oi]
            } else {
                f64::MAX
            };
            let before = self.trade_count;
            let delivered = self.order_deliv[oi];
            let (nw, nb) = if self.order_elig_set[oi] != NONE
                || (of & (OF_HAS_SUPPLIER_OFFER_ID | OF_HAS_CONTRACT_PRICE)) != 0
            {
                (wanted, ob)
            } else if let Some(lvls) =
                freight_by_state.get(&(self.order_lane[oi], self.order_state[oi]))
            {
                count_trades!(
                    order_idx,
                    self.fill_local_offers(
                        order_idx,
                        wanted,
                        ob,
                        lvls,
                        self.order_state[oi],
                        false,
                        NONE,
                        NONE,
                        false,
                        &mut scratch.local_rows,
                        &mut scratch.local_curve,
                    )
                )?
            } else {
                (wanted, ob)
            };
            if self.trade_count != before || self.order_deliv[oi] != delivered {
                self.fair_generations.touch(FairResource::Order, oi);
            }
            self.carried_present[oi] = true;
            self.carried_wanted[oi] = nw;
            self.carried_budget[oi] = nb;
        }

        // Phase 1b: homeCountryFirst
        if !home_by_country.is_empty() {
            for &order_idx in active_home.iter() {
                let oi = order_idx as usize;
                let of = self.order_flags[oi];
                if cached_order(oi)
                    || (of & OF_HOME_COUNTRY_FIRST) == 0
                    || self.order_country[oi] == NONE
                {
                    continue;
                }
                if (of & (OF_HAS_SUPPLIER_OFFER_ID | OF_HAS_CONTRACT_PRICE)) != 0 {
                    continue;
                }
                let acct = self.order_acct[oi];
                if self.market_first[acct as usize]
                    || topology.is_outside_first(acct, self.order_lane[oi])
                {
                    continue;
                }
                let qg = self.order_qty_group[oi];
                if qg != NONE && topology.deferred_reservation_qg[qg as usize] {
                    continue;
                }
                let Some(lvls) =
                    home_by_country.get(&(self.order_lane[oi], self.order_country[oi]))
                else {
                    continue;
                };
                let wanted = if self.carried_present[oi] {
                    self.carried_wanted[oi]
                } else if qg != NONE {
                    self.order_units[oi].min(self.qty_group_rem[qg as usize])
                } else {
                    self.order_units[oi]
                };
                let ob = if self.carried_present[oi] {
                    self.carried_budget[oi]
                } else if (of & OF_HAS_MAX_SPEND) != 0 {
                    self.order_max_spend[oi]
                } else {
                    f64::MAX
                };
                let elig = self.order_elig_set[oi];
                let before = self.trade_count;
                let delivered = self.order_deliv[oi];
                let (nw, nb) = count_trades!(
                    order_idx,
                    self.fill_local_offers(
                        order_idx,
                        wanted,
                        ob,
                        lvls,
                        NONE,
                        true,
                        NONE,
                        elig,
                        topology
                            .elig_covers_all_home
                            .get(&(elig, self.order_lane[oi], self.order_country[oi]))
                            .copied()
                            .unwrap_or(false),
                        &mut scratch.local_rows,
                        &mut scratch.local_curve,
                    )
                )?;
                if self.trade_count != before || self.order_deliv[oi] != delivered {
                    self.fair_generations.touch(FairResource::Order, oi);
                }
                self.carried_present[oi] = true;
                self.carried_wanted[oi] = nw;
                self.carried_budget[oi] = nb;
            }
        }

        let fair_groups = &topology.fair_groups;
        let order_fair_group = &topology.order_fair_group;
        let deferred_freight_by_prio = &topology.deferred_freight_by_prio;
        let is_deferred_state_freight = |oi: usize, this: &BinMarket| -> bool {
            let of = this.order_flags[oi];
            (of & OF_STATE_FIRST_AFTER_HIGHER) != 0
                && this.is_state_first_comm(this.order_comm[oi])
                && this.order_state[oi] != NONE
                && (of & OF_AFTER_MARKET) == 0
        };
        let ran_deferred_prio = &mut scratch.ran_deferred_prio;
        ran_deferred_prio.clear();
        let deferred = &mut scratch.deferred;
        deferred.clear();
        let mut max_deferred_freight_prio = f64::NEG_INFINITY;
        let waiting_state_freight = &mut scratch.waiting_state_freight;
        waiting_state_freight.clear();
        let after_market = &mut scratch.after_market;
        after_market.clear();

        macro_rules! run_state_freight_pass {
            ($orders:expr) => {{
                for &foi in $orders {
                    let oi = foi as usize;
                    if cached_order(oi) {
                        continue;
                    }
                    let of = self.order_flags[oi];
                    let qg = self.order_qty_group[oi];
                    let wanted = if self.carried_present[oi] {
                        self.carried_wanted[oi]
                    } else if qg != NONE {
                        self.order_units[oi].min(self.qty_group_rem[qg as usize])
                    } else {
                        self.order_units[oi]
                    };
                    let ob = if self.carried_present[oi] {
                        self.carried_budget[oi]
                    } else if (of & OF_HAS_MAX_SPEND) != 0 {
                        self.order_max_spend[oi]
                    } else {
                        f64::MAX
                    };
                    let before = self.trade_count;
                    let delivered = self.order_deliv[oi];
                    let (nw, nb) = if self.order_elig_set[oi] != NONE
                        || (of & (OF_HAS_SUPPLIER_OFFER_ID | OF_HAS_CONTRACT_PRICE)) != 0
                    {
                        (wanted, ob)
                    } else if let Some(lvls) =
                        freight_by_state.get(&(self.order_lane[oi], self.order_state[oi]))
                    {
                        count_trades!(
                            foi,
                            self.fill_local_offers(
                                foi,
                                wanted,
                                ob,
                                lvls,
                                self.order_state[oi],
                                false,
                                NONE,
                                NONE,
                                false,
                                &mut scratch.local_rows,
                                &mut scratch.local_curve,
                            )
                        )?
                    } else {
                        (wanted, ob)
                    };
                    if self.trade_count != before || self.order_deliv[oi] != delivered {
                        self.fair_generations.touch(FairResource::Order, oi);
                    }
                    self.carried_present[oi] = true;
                    self.carried_wanted[oi] = nw;
                    self.carried_budget[oi] = nb;
                }
            }};
        }

        // Keep opening region pre-planning gated on independent regions.
        // fair_wave checks lane, group, budget and own-offer disjointness,
        // so connected markets can still clear same-priority waves in parallel.
        #[cfg(feature = "parallel")]
        let parallel_waves = crate::pool().current_num_threads() > 1;
        #[cfg(all(test, feature = "parallel"))]
        let parallel_waves = parallel_waves && !scratch.sequential_clearing;
        #[cfg(feature = "parallel")]
        let parallel_regions =
            parallel_waves && regions.is_none_or(|regions| regions.has_independent_regions());
        #[cfg(feature = "parallel")]
        let mut region_plans = if parallel_regions && hits.is_none() {
            self.plan_region_heads(sorted_orders, topology)
        } else {
            FxHashMap::default()
        };
        #[cfg(all(test, feature = "parallel"))]
        {
            scratch.region_jobs += region_plans.len();
        }

        macro_rules! clear_order_dispatch {
            ($order_idx:expr) => {{
                let oidx = $order_idx;
                if !cached_order(oidx as usize) {
                    count_trades!(oidx, {
                        let gidx = order_fair_group[oidx as usize];
                        if gidx != NONE {
                            if fair_groups[gidx as usize].orders[0] == oidx {
                                #[cfg(feature = "parallel")]
                                let region_plan = region_plans.remove(&gidx);
                                #[allow(unused_mut)]
                                let mut clear = |market: &mut Self| {
                                    #[cfg(feature = "parallel")]
                                    if let Some(plan) = region_plan {
                                        let plan = plan?;
                                        if market.record_balance_deltas {
                                            plan.verify_cache_budgets(market);
                                        }
                                        return plan.replay(
                                            market,
                                            &fair_groups[gidx as usize],
                                            &mut scratch.fair,
                                        );
                                    }
                                    market.clear_fair_group(
                                        &fair_groups[gidx as usize],
                                        &mut scratch.fair,
                                        &mut scratch.own_all,
                                    )
                                };
                                if let Some(cache) = &mut fair_cache {
                                    cache.dispatch(
                                        self,
                                        regions.unwrap(),
                                        gidx as usize,
                                        cache_whole,
                                        clear,
                                    )?;
                                } else {
                                    clear(self)?;
                                }
                            }
                        } else {
                            self.clear_single_order(
                                oidx,
                                &topology.single_factors_by_level
                                    [self.order_lane[oidx as usize] as usize],
                                &mut scratch.single,
                                &mut scratch.own_all,
                            )?;
                        }
                    });
                }
            }};
        }

        // Own-site transfers, home purchases and region planning above still
        // see every active order. Only compact the ordinary dispatch scan.
        if !fair_groups.is_empty() {
            active_orders.retain(|&order| topology.market_dispatch[order as usize]);
        }
        let market_orders = active_orders.as_slice();
        #[cfg(test)]
        let market_orders = if scratch.unfiltered_phase_two {
            &topology.sorted_orders
        } else {
            market_orders
        };
        let mut market_index = 0;
        while market_index < market_orders.len() {
            let order_idx = market_orders[market_index];
            let oi = order_idx as usize;
            market_index += 1;
            if (self.order_flags[oi] & OF_AFTER_MARKET) != 0 {
                after_market.push(order_idx);
                continue;
            }
            if !deferred_freight_by_prio.is_empty() {
                let p = self.order_priority[oi];
                let pb = p.to_bits();
                let wait_for_def = max_deferred_freight_prio > p;
                if !wait_for_def
                    && deferred_freight_by_prio.contains_key(&pb)
                    && ran_deferred_prio.insert(pb)
                {
                    run_state_freight_pass!(&deferred_freight_by_prio[&pb]);
                }
                if wait_for_def && is_deferred_state_freight(oi, self) {
                    waiting_state_freight.entry(pb).or_default().push(order_idx);
                    continue;
                }
            }
            let acct = self.order_acct[oi] as usize;
            if self.market_first[acct]
                || topology.is_outside_first(acct as u32, self.order_lane[oi])
            {
                deferred.push(order_idx);
                if self.is_state_first_comm(self.order_comm[oi]) {
                    let p = self.order_priority[oi];
                    if p > max_deferred_freight_prio {
                        max_deferred_freight_prio = p;
                    }
                }
            } else {
                #[cfg(feature = "parallel")]
                if parallel_waves
                    && !cached_order(oi)
                    && order_fair_group[oi] != NONE
                    && !region_plans.contains_key(&order_fair_group[oi])
                    && fair_groups[order_fair_group[oi] as usize].orders[0] == order_idx
                {
                    let consumed = self.fair_wave(
                        &market_orders[market_index - 1..],
                        topology,
                        false,
                        &mut scratch.fair,
                        &mut scratch.own_all,
                        #[cfg(test)]
                        &mut scratch.fair_wave_jobs,
                        hits,
                        fair_cache.as_deref_mut(),
                        cache_whole,
                        &mut region_plans,
                    )?;
                    if consumed != 0 {
                        market_index += consumed - 1;
                        continue;
                    }
                }
                clear_order_dispatch!(order_idx);
            }
        }

        if waiting_state_freight.is_empty() {
            let mut index = 0;
            while index < deferred.len() {
                let order_idx = deferred[index];
                #[cfg(feature = "parallel")]
                if parallel_waves
                    && !cached_order(order_idx as usize)
                    && order_fair_group[order_idx as usize] != NONE
                    && !region_plans.contains_key(&order_fair_group[order_idx as usize])
                    && fair_groups[order_fair_group[order_idx as usize] as usize].orders[0]
                        == order_idx
                {
                    let consumed = self.fair_wave(
                        &deferred[index..],
                        topology,
                        true,
                        &mut scratch.fair,
                        &mut scratch.own_all,
                        #[cfg(test)]
                        &mut scratch.fair_wave_jobs,
                        hits,
                        fair_cache.as_deref_mut(),
                        cache_whole,
                        &mut region_plans,
                    )?;
                    if consumed != 0 {
                        index += consumed;
                        continue;
                    }
                }
                clear_order_dispatch!(order_idx);
                index += 1;
            }
        } else {
            let waiting_prios = &mut scratch.waiting_prios;
            waiting_prios.clear();
            waiting_prios.extend(waiting_state_freight.keys().map(|&b| f64::from_bits(b)));
            waiting_prios.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
            let mut def_idx = 0usize;
            for &p in waiting_prios.iter() {
                while def_idx < deferred.len()
                    && self.order_priority[deferred[def_idx] as usize] > p
                {
                    let oidx = deferred[def_idx];
                    def_idx += 1;
                    clear_order_dispatch!(oidx);
                }
                let pb = p.to_bits();
                let waiting = &waiting_state_freight[&pb];
                if ran_deferred_prio.insert(pb) {
                    run_state_freight_pass!(waiting);
                }
                for &order_idx in waiting {
                    let oi = order_idx as usize;
                    let acct = self.order_acct[oi] as usize;
                    if self.market_first[acct]
                        || topology.is_outside_first(acct as u32, self.order_lane[oi])
                    {
                        deferred.push(order_idx);
                    } else {
                        clear_order_dispatch!(order_idx);
                    }
                }
            }
            while def_idx < deferred.len() {
                let oidx = deferred[def_idx];
                def_idx += 1;
                clear_order_dispatch!(oidx);
            }
        }

        // Phase 3: Spill pass
        for &order_idx in active_spill.iter() {
            let oi = order_idx as usize;
            let of = self.order_flags[oi];
            if cached_order(oi) || (of & OF_AFTER_MARKET) != 0 || self.order_spill_len[oi] == 0 {
                continue;
            }
            if (of & (OF_HAS_SUPPLIER_OFFER_ID | OF_HAS_CONTRACT_PRICE)) != 0 {
                continue;
            }
            if self.order_qty_group[oi] != NONE || self.order_elig_set[oi] != NONE {
                continue;
            }
            let mut wanted = self.order_units[oi] - self.order_deliv[oi];
            let mut order_budget = (if (of & OF_HAS_MAX_SPEND) != 0 {
                self.order_max_spend[oi]
            } else {
                f64::MAX
            } - self.order_cost[oi])
                .max(0.0);
            let s0 = self.order_spill_start[oi] as usize;
            let s1 = s0 + self.order_spill_len[oi] as usize;
            let comm = self.order_comm[oi];
            let oc = self.order_country[oi];
            for si in s0..s1 {
                if !(wanted > 0.0) {
                    break;
                }
                let spill_book = self.spill_books[si];
                let Some(&spill_lane) = self.lane_by_comm_book.get(&(comm, spill_book)) else {
                    continue;
                };
                let Some(lvls) = topology.spill_by_country.get(&(spill_lane, oc)) else {
                    continue;
                };
                let (nw, nb) = count_trades!(
                    order_idx,
                    self.fill_local_offers(
                        order_idx,
                        wanted,
                        order_budget,
                        lvls,
                        NONE,
                        false,
                        spill_book,
                        NONE,
                        false,
                        &mut scratch.local_rows,
                        &mut scratch.local_curve,
                    )
                )?;
                wanted = nw;
                order_budget = nb;
            }
        }

        // Phase 4: Fallback pass (home first, then exports)
        if !self.fb_offers.is_empty() {
            for home in [true, false] {
                for &order_idx in active_fb.iter() {
                    let oi = order_idx as usize;
                    let of = self.order_flags[oi];
                    if cached_order(oi) || (of & OF_AFTER_MARKET) != 0 || self.order_fb_len[oi] == 0
                    {
                        continue;
                    }
                    let qg = self.order_qty_group[oi];
                    let wanted = (self.order_units[oi] - self.order_deliv[oi]).min(if qg != NONE {
                        self.qty_group_rem[qg as usize]
                    } else {
                        f64::MAX
                    });
                    if !(wanted > 1e-9 * self.order_units[oi].max(1.0)) {
                        continue;
                    }
                    let fallback_idx = if home {
                        topology.fallback_home[oi]
                    } else {
                        topology.fallback_export[oi]
                    };
                    if fallback_idx == NONE {
                        continue;
                    }
                    let Some((fb_book, lvls)) = &topology.fallback_levels[fallback_idx as usize]
                    else {
                        continue;
                    };
                    let spend_left = (if (of & OF_HAS_MAX_SPEND) != 0 {
                        self.order_max_spend[oi]
                    } else {
                        f64::MAX
                    } - self.order_cost[oi])
                        .max(0.0);
                    let ob = if (of & OF_FALLBACK_CASH_ONLY) != 0 {
                        spend_left.min(self.cash[self.order_acct[oi] as usize].max(0.0))
                    } else {
                        spend_left
                    };
                    self.compact_fallback = true;
                    count_trades!(
                        order_idx,
                        self.fill_local_offers(
                            order_idx,
                            wanted,
                            ob,
                            lvls,
                            NONE,
                            false,
                            *fb_book,
                            NONE,
                            false,
                            &mut scratch.local_rows,
                            &mut scratch.local_curve,
                        )
                    )?;
                    self.compact_fallback = false;
                }
            }
        }

        if stop_before_after_market {
            return Ok(());
        }

        // Phase 5: After-market orders
        for &order_idx in after_market.iter() {
            clear_order_dispatch!(order_idx);
        }

        // Phase 6: Flush pooled offers
        self.flush_pooled_and_credit()?;

        if let Some((cache, cash, credit, _)) = cache {
            cache.finish(self, regions.unwrap(), cash, credit);
        }

        // Phase 7: Reconcile whole household purchases
        self.reconcile_whole_purchases()?;

        // Phase 8: Finalize tracked country & regional books
        self.finalize_tracked_books();

        let _ = EPS_ROUND;
        Ok(())
    }

    fn encode_output(&self) -> Vec<u8> {
        let num_prices = if self.skip_prices {
            0
        } else {
            self.prices.len()
        };
        let num_fills = if self.omit_fills { 0 } else { self.fills.len() };
        let num_sup_sets = if self.omit_fills {
            0
        } else {
            self.sup_sets.ends.len()
        };
        let total_sup_elems: usize = if self.omit_fills {
            0
        } else {
            self.sup_sets.offers.len()
        };
        let num_int_deliv = if self.track_internal {
            self.internal_deliv.len()
        } else {
            0
        };
        let num_cbooks = if self.tracked {
            self.country_books.len()
        } else {
            0
        };
        let num_rbooks = if self.tracked {
            self.regional_books.len()
        } else {
            0
        };

        let total_f64 = self.num_accounts
            + self.num_offers * 5
            + self.num_orders * 4
            + num_prices * 3
            + num_fills * 3
            + num_int_deliv
            + num_cbooks * 8
            + num_rbooks * 2;
        let total_u32 = num_prices * 2
            + num_fills * 8
            + (num_sup_sets + 1)
            + total_sup_elems
            + num_int_deliv * 2
            + num_cbooks * 2
            + num_rbooks * 2;

        let byte_len = 64 + total_f64 * 8 + total_u32 * 4;
        let mut out = Vec::with_capacity(byte_len);

        let push_u32 = |buf: &mut Vec<u8>, v: u32| buf.extend_from_slice(&v.to_le_bytes());
        let push_f64 = |buf: &mut Vec<u8>, v: f64| buf.extend_from_slice(&v.to_le_bytes());

        // Header: 16 x u32 = 64 bytes
        append_le!(
            out,
            &[
                self.num_accounts as u32,
                self.num_offers as u32,
                self.num_orders as u32,
                num_prices as u32,
                num_fills as u32,
                num_sup_sets as u32,
                total_sup_elems as u32,
                num_int_deliv as u32,
                num_cbooks as u32,
                num_rbooks as u32,
                self.trade_count as u32,
                (self.trade_count >> 32) as u32,
                0,
                0,
                0,
                0,
            ],
            u32
        );

        // Section 1: f64s
        append_le!(out, &self.cash, f64);
        for i in 0..self.num_offers {
            append_le!(
                out,
                &[
                    self.offer_totals[i].sold,
                    self.offer_int_deliv[i],
                    self.offer_totals[i].delivered,
                    self.offer_totals[i].revenue,
                    self.offer_int_val[i],
                ],
                f64
            );
        }
        for i in 0..self.num_orders {
            append_le!(
                out,
                &[
                    self.order_deliv[i],
                    self.order_cost[i],
                    self.order_int_cost[i],
                    self.order_int_deliv[i],
                ],
                f64
            );
        }
        let mut price_rows: Vec<&PriceAcc> = if self.skip_prices {
            Vec::new()
        } else {
            self.prices.values().collect()
        };
        price_rows.sort_unstable_by_key(|p| (p.comm_idx, p.book_idx));
        for p in &price_rows {
            push_f64(&mut out, p.units);
            push_f64(&mut out, p.value);
            push_f64(&mut out, p.unit_price);
        }
        for f in self.fills.iter().take(num_fills) {
            push_f64(&mut out, f.unit_price);
            push_f64(&mut out, f.units);
            push_f64(&mut out, f.reserved_units);
        }
        let mut int_rows: Vec<((u32, u32), f64)> = if self.track_internal {
            self.internal_deliv.iter().map(|(&k, &v)| (k, v)).collect()
        } else {
            Vec::new()
        };
        int_rows.sort_unstable_by_key(|&(k, _)| k);
        for &(_, u) in &int_rows {
            push_f64(&mut out, u);
        }
        let mut cbook_rows: Vec<&CountryBookAcc> = if self.tracked {
            self.country_books.values().collect()
        } else {
            Vec::new()
        };
        cbook_rows.sort_unstable_by_key(|r| (r.country_idx, r.comm_idx));
        let mut rbook_rows: Vec<&RegionalBookAcc> = if self.tracked {
            self.regional_books.values().collect()
        } else {
            Vec::new()
        };
        rbook_rows.sort_unstable_by_key(|r| (r.state_idx, r.comm_idx));
        if self.tracked {
            for r in &cbook_rows {
                push_f64(&mut out, r.supply);
                push_f64(&mut out, r.demand);
                push_f64(&mut out, r.imports);
                push_f64(&mut out, r.exports);
                push_f64(&mut out, r.requested);
                push_f64(&mut out, r.funded);
                push_f64(&mut out, r.filled);
                push_f64(&mut out, r.spillover_requested);
            }
            for r in &rbook_rows {
                push_f64(&mut out, r.funded);
                push_f64(&mut out, r.filled);
            }
        }

        // Section 2: u32s
        for p in &price_rows {
            append_le!(out, &[p.comm_idx, p.book_idx], u32);
        }
        for f in self.fills.iter().take(num_fills) {
            append_le!(
                out,
                &[
                    f.order_idx,
                    f.flags,
                    f.seller_country,
                    f.buyer_country,
                    f.seller_state,
                    f.spill_book,
                    f.sup_set_idx,
                    0,
                ],
                u32
            );
        }
        push_u32(&mut out, 0);
        append_le!(out, &self.sup_sets.ends[..num_sup_sets], u32);
        append_le!(out, &self.sup_sets.offers[..total_sup_elems], u32);
        for &((fi, oi), _) in &int_rows {
            push_u32(&mut out, fi);
            push_u32(&mut out, oi);
        }
        if self.tracked {
            for r in &cbook_rows {
                push_u32(&mut out, r.country_idx);
                push_u32(&mut out, r.comm_idx);
            }
            for r in &rbook_rows {
                push_u32(&mut out, r.state_idx);
                push_u32(&mut out, r.comm_idx);
            }
        }

        out
    }
}

#[inline]
fn fair_units_for_budget(budget: f64, price: f64, units: f64) -> f64 {
    if budget > 0.0 {
        (budget / price).min(units)
    } else {
        0.0
    }
}

#[cfg(feature = "parallel")]
struct FairSegmentPlan {
    level: usize,
    suppliers: Vec<FairSuppliers>,
    trades: Vec<FairTradePlan>,
}

#[cfg(feature = "parallel")]
struct FairTradePlan {
    level: usize,
    order: u32,
    take: f64,
    amount: f64,
    pool_avail: f64,
}

#[cfg(feature = "parallel")]
enum FairBudgetCheck {
    Cap {
        account: u32,
        other_budget: f64,
        price: f64,
        units: f64,
        cap: f64,
    },
    Total {
        account: u32,
        price: f64,
        total: f64,
        cap: f64,
    },
    Debit {
        account: u32,
        amount: f64,
    },
}

#[cfg(feature = "parallel")]
impl FairBudgetCheck {
    fn account(&self) -> u32 {
        match *self {
            Self::Cap { account, .. }
            | Self::Total { account, .. }
            | Self::Debit { account, .. } => account,
        }
    }
}

#[cfg(feature = "parallel")]
struct FairPreview<'a> {
    market: &'a BinMarket,
    shared: &'a FxHashSet<u32>,
    record_all_checks: bool,
    pools: Vec<BinPool>,
    active_levels: ActiveLevels,
    accrued_sold: Vec<Vec<f64>>,
    budgets: FxHashMap<u32, f64>,
    quantity: FxHashMap<u32, f64>,
    spend: FxHashMap<u32, f64>,
    segments: Vec<FairSegmentPlan>,
    checks: Vec<FairBudgetCheck>,
}

#[cfg(feature = "parallel")]
impl<'a> FairPreview<'a> {
    fn new(
        market: &'a BinMarket,
        lane: usize,
        shared: &'a FxHashSet<u32>,
        has_subsets: bool,
        record_all_checks: bool,
    ) -> Self {
        Self {
            market,
            shared,
            record_all_checks,
            pools: market.lane_levels[lane]
                .iter()
                .map(|level| {
                    let pool = &level.pool;
                    if has_subsets {
                        return pool.clone();
                    }
                    BinPool {
                        weight: pool.weight,
                        correction: pool.correction,
                        factor: pool.factor,
                        sold_per_weight: pool.sold_per_weight,
                        total: pool.total,
                        active_count: pool.active_count,
                        ..BinPool::with_capacity(0)
                    }
                })
                .collect(),
            active_levels: market.active_levels[lane].clone(),
            accrued_sold: if has_subsets {
                vec![Vec::new(); market.lane_levels[lane].len()]
            } else {
                Vec::new()
            },
            budgets: FxHashMap::default(),
            quantity: FxHashMap::default(),
            spend: FxHashMap::default(),
            segments: Vec::new(),
            checks: Vec::new(),
        }
    }

    fn record_check(&self, account: u32) -> bool {
        self.record_all_checks || self.shared.contains(&account)
    }

    fn budget(&self, account: u32) -> f64 {
        self.budgets
            .get(&account)
            .copied()
            .unwrap_or(self.market.budgets[account as usize])
    }

    fn trade(
        &mut self,
        li: usize,
        member: &FairMember,
        trade: FairTradePlan,
        level: &mut FairRoutedLevel,
    ) {
        let FairTradePlan {
            take,
            amount,
            pool_avail,
            ..
        } = trade;
        if level.stock.is_some() || level.scalar_offer.is_some() {
            level.take_routed(take, pool_avail);
        } else {
            self.pools[li].take(take);
            self.active_levels.set(li, self.pools[li].total > 0.0);
        }
        self.segments.last_mut().unwrap().trades.push(trade);
        self.budgets
            .insert(member.acct, (self.budget(member.acct) - amount).max(0.0));
        if self.record_check(member.acct) {
            self.checks.push(FairBudgetCheck::Debit {
                account: member.acct,
                amount,
            });
        }
        if member.spend_group != NONE && amount > 0.0 {
            let group = member.spend_group;
            let remaining = self
                .spend
                .entry(group)
                .or_insert(self.market.spend_group_rem[group as usize]);
            *remaining = (*remaining - amount).max(0.0);
        }
        if member.qty_group != NONE {
            let group = member.qty_group;
            let remaining = self
                .quantity
                .entry(group)
                .or_insert(self.market.qty_group_rem[group as usize]);
            *remaining = (*remaining - take).max(0.0);
        }
    }
}

#[cfg(feature = "parallel")]
struct FairGroupPlan {
    lane: usize,
    segments: Vec<FairSegmentPlan>,
    checks: Vec<FairBudgetCheck>,
}

#[cfg(feature = "parallel")]
impl FairGroupPlan {
    fn still_fits(&self, market: &BinMarket, shared: &FxHashSet<u32>) -> bool {
        if shared.is_empty() {
            return true;
        }
        // Recreate rounded debits against the actual opening balance and verify every cap.
        let mut budgets = FxHashMap::default();
        for check in &self.checks {
            if !shared.contains(&check.account()) {
                continue;
            }
            match *check {
                FairBudgetCheck::Cap {
                    account,
                    other_budget,
                    price,
                    units,
                    cap,
                } => {
                    let budget = budgets
                        .get(&account)
                        .copied()
                        .unwrap_or(market.budgets[account as usize]);
                    if fair_units_for_budget(budget.min(other_budget), price, units).to_bits()
                        != cap.to_bits()
                    {
                        return false;
                    }
                }
                FairBudgetCheck::Total {
                    account,
                    price,
                    total,
                    cap,
                } => {
                    let budget = budgets
                        .get(&account)
                        .copied()
                        .unwrap_or(market.budgets[account as usize]);
                    if (budget / price).min(total).to_bits() != cap.to_bits() {
                        return false;
                    }
                }
                FairBudgetCheck::Debit { account, amount } => {
                    let budget = budgets
                        .entry(account)
                        .or_insert(market.budgets[account as usize]);
                    *budget = (*budget - amount).max(0.0);
                }
            }
        }
        true
    }

    fn verify_cache_budgets(&self, market: &mut BinMarket) {
        let mut shadow = FxHashMap::default();
        for check in &self.checks {
            let account = check.account() as usize;
            let budget = shadow
                .entry(account)
                .or_insert(market.fair_budget_shadow[account]);
            if budget.is_nan() {
                continue;
            }
            match *check {
                FairBudgetCheck::Cap {
                    other_budget,
                    price,
                    units,
                    ..
                } => {
                    if fair_units_for_budget(budget.min(other_budget), price, units)
                        != fair_units_for_budget(other_budget, price, units)
                    {
                        *budget = f64::NAN;
                    }
                }
                FairBudgetCheck::Total { price, total, .. } => {
                    if *budget / price < total {
                        *budget = f64::NAN;
                    }
                }
                FairBudgetCheck::Debit { amount, .. } => {
                    *budget = (*budget - amount).max(0.0);
                }
            }
        }
        for (account, budget) in shadow {
            if budget.is_nan() {
                market.fair_budget_shadow[account] = f64::NAN;
            }
        }
    }

    fn replay(
        self,
        market: &mut BinMarket,
        topology: &FairGroupTopology,
        scratch: &mut FairScratch,
    ) -> Result<(), String> {
        let mut execution = FairExecution::Live(market);
        let mut levels = std::mem::take(&mut scratch.levels);
        for segment in self.segments {
            let li = segment.level;
            let price = execution.lane_levels[self.lane][li].price;
            levels.extend(segment.suppliers.into_iter().map(|suppliers| {
                FairRoutedLevel::new(
                    suppliers,
                    None,
                    &mut scratch.country_rows,
                    &mut scratch.internal_maps,
                )
            }));
            execution.open_segment(
                self.lane,
                li,
                topology,
                &mut levels,
                &mut scratch.pools,
                &mut scratch.country_map,
            );
            for trade in segment.trades {
                let market = execution.live().unwrap();
                market.apply_fair_trade(
                    topology,
                    self.lane,
                    li,
                    trade.order,
                    price,
                    trade.take,
                    trade.amount,
                    trade.pool_avail,
                    &mut levels[trade.level],
                )?;
            }
            execution.finish_segment(topology, price, &levels)?;
            for mut level in levels.drain(..) {
                if let Some(stock) = level.stock.take() {
                    scratch.pools.push(stock);
                }
                level.internal.clear();
                scratch.internal_maps.push(level.internal);
                scratch.country_rows.push(level.countries);
                if let Some(suppliers) = level.suppliers.take_dynamic() {
                    scratch.supplier_rows.push(suppliers);
                }
            }
        }
        scratch.levels = levels;
        Ok(())
    }
}

#[cfg(feature = "parallel")]
impl BinMarket {
    fn plan_fair_group(
        &self,
        topology: &StaticTopology,
        group: usize,
        shared: &FxHashSet<u32>,
        record_all_checks: bool,
    ) -> Result<FairGroupPlan, String> {
        let group_topology = &topology.fair_groups[group];
        let lane = self.order_lane[group_topology.orders[0] as usize] as usize;
        let has_subsets = group_topology.routed || self.has_demand_curve && self.has_pref_factors;
        let mut execution = FairExecution::Preview(FairPreview::new(
            self,
            lane,
            shared,
            has_subsets,
            record_all_checks,
        ));
        execution.clear(group_topology, &mut FairScratch::default(), &mut Vec::new())?;
        let FairExecution::Preview(preview) = execution else {
            unreachable!()
        };
        Ok(FairGroupPlan {
            lane,
            segments: preview.segments,
            checks: preview.checks,
        })
    }

    fn plan_region_heads(
        &self,
        orders: &[u32],
        topology: &StaticTopology,
    ) -> FxHashMap<u32, Result<FairGroupPlan, String>> {
        let Some(regions) = &topology.lane_regions else {
            return FxHashMap::default();
        };
        if !regions.has_independent_regions() {
            return FxHashMap::default();
        }
        // Freight can mutate a region ahead of its first market dispatch.
        let mut seen = vec![false; regions.count()];
        for freight in topology.deferred_freight_by_prio.values().flatten() {
            seen[regions.order_region[*freight as usize]] = true;
        }
        let limit = crate::pool().current_num_threads() * 8;
        let mut jobs = Vec::new();
        for &order in orders {
            let oi = order as usize;
            let acct = self.order_acct[oi] as usize;
            if self.order_flags[oi] & OF_AFTER_MARKET != 0
                || (self.carried_present[oi] && self.carried_wanted[oi] == 0.0)
                || self.market_first[acct]
                || topology.is_outside_first(acct as u32, self.order_lane[oi])
            {
                continue;
            }
            if std::mem::replace(&mut seen[regions.order_region[oi]], true) {
                continue;
            }
            let group = topology.order_fair_group[oi];
            let lane = self.order_lane[oi] as usize;
            if group != NONE
                && topology.fair_groups[group as usize].orders[0] == order
                && !topology.fair_groups[group as usize]
                    .own_offer_orders
                    .iter()
                    .any(|&member| self.has_live_own_offer(lane, member as usize))
            {
                jobs.push(group);
                if jobs.len() == limit {
                    break;
                }
            }
        }
        if jobs.len() < 2 {
            return FxHashMap::default();
        }
        let shared = FxHashSet::default();
        crate::map_ordered(jobs, |group| {
            (
                group,
                self.plan_fair_group(topology, group as usize, &shared, false),
            )
        })
        .into_iter()
        .collect()
    }

    fn fair_wave(
        &mut self,
        orders: &[u32],
        topology: &StaticTopology,
        deferred_pass: bool,
        scratch: &mut FairScratch,
        own_scratch: &mut Vec<u32>,
        #[cfg(test)] jobs_run: &mut usize,
        hits: Option<&[bool]>,
        mut fair_cache: Option<&mut FairCache>,
        cache_whole: bool,
        region_plans: &mut FxHashMap<u32, Result<FairGroupPlan, String>>,
    ) -> Result<usize, String> {
        let priority = self.order_priority[orders[0] as usize].to_bits();
        let limit = crate::pool().current_num_threads() * 8;
        let regions = topology.lane_regions.as_ref();
        let mut lanes = FxHashSet::default();
        let mut quantity = FxHashSet::default();
        let mut spend = FxHashSet::default();
        let mut buyers = FxHashMap::<u32, f64>::default();
        let mut upper_bound_spend = FxHashMap::<u32, f64>::default();
        let mut shared = FxHashSet::default();
        let mut jobs = Vec::new();
        let mut count = 0;
        let mut gap = false;
        let mut skipped_buyers = FxHashSet::default();
        let mut examined = 0;
        for &order in orders {
            let oi = order as usize;
            let group = topology.order_fair_group[oi];
            let account = self.order_acct[oi] as usize;
            if self.order_priority[oi].to_bits() != priority
                || self.order_flags[oi] & OF_AFTER_MARKET != 0
                || !deferred_pass
                    && self.is_state_first_comm(self.order_comm[oi])
                    && self.order_state[oi] != NONE
                    && self.order_flags[oi] & OF_STATE_FIRST_AFTER_HIGHER != 0
                || deferred_pass
                    != (self.market_first[account]
                        || topology.is_outside_first(account as u32, self.order_lane[oi]))
            {
                break;
            }
            if hits.is_some_and(|hits| hits[regions.unwrap().order_region[oi]]) {
                count += usize::from(!gap);
                continue;
            }
            if group == NONE {
                break;
            }
            let group_topology = &topology.fair_groups[group as usize];
            if group_topology.orders[0] != order {
                count += usize::from(!gap);
                continue;
            }
            let lane = self.order_lane[oi] as usize;
            examined += 1;
            if examined > limit {
                break;
            }
            let mut conflict = region_plans.contains_key(&group)
                || lanes.contains(&lane)
                || group_topology
                    .wave_quantity_groups
                    .iter()
                    .any(|id| quantity.contains(id))
                || group_topology
                    .wave_spend_groups
                    .iter()
                    .any(|id| spend.contains(id))
                || group_topology.wave_accounts.iter().any(|id| {
                    skipped_buyers.contains(id) || (gap && upper_bound_spend.contains_key(id))
                })
                || group_topology
                    .own_offer_orders
                    .iter()
                    .any(|&member| self.has_live_own_offer(lane, member as usize));
            // A group with a structural conflict only marks which buyers it blocks.
            if !conflict {
                buyers.clear();
                for &member in &group_topology.orders {
                    let member = member as usize;
                    let acct = self.order_acct[member];
                    let qg = self.order_qty_group[member];
                    let (wanted, budget) = if self.carried_present[member] {
                        (self.carried_wanted[member], self.carried_budget[member])
                    } else {
                        let wanted = self.order_units[member];
                        let wanted = if qg != NONE {
                            wanted.min(self.qty_group_rem[qg as usize])
                        } else {
                            wanted
                        };
                        let budget = if self.order_flags[member] & OF_HAS_MAX_SPEND != 0 {
                            self.order_max_spend[member]
                        } else {
                            f64::MAX
                        };
                        (wanted, budget)
                    };
                    *buyers.entry(acct).or_default() +=
                        budget.min(wanted * self.order_max_price[member]);
                }
                conflict = buyers.iter().any(|(&acct, &amount)| {
                    upper_bound_spend.get(&acct).is_some_and(|prior| {
                        let bound = prior + amount;
                        !bound.is_finite() || self.budgets[acct as usize] < bound
                    })
                });
            }
            if conflict {
                gap = true;
                skipped_buyers.extend(group_topology.wave_accounts.iter().copied());
            } else {
                for (&acct, &amount) in &buyers {
                    use std::collections::hash_map::Entry;
                    match upper_bound_spend.entry(acct) {
                        Entry::Vacant(slot) => {
                            slot.insert(amount);
                        }
                        Entry::Occupied(mut slot) => {
                            *slot.get_mut() += amount;
                            shared.insert(acct);
                        }
                    }
                }
            }
            quantity.extend(group_topology.wave_quantity_groups.iter().copied());
            spend.extend(group_topology.wave_spend_groups.iter().copied());
            lanes.insert(lane);
            if conflict {
                continue;
            }
            let group = group as usize;
            let pristine_hit = fair_cache
                .as_mut()
                .is_some_and(|cache| cache.fast_hit(self, regions.unwrap(), group, cache_whole));
            jobs.push((group, pristine_hit, !gap));
            count += usize::from(!gap);
            if jobs.len() == limit {
                break;
            }
        }
        let uncached = jobs.iter().filter(|(_, hit, _)| !hit).count();
        if uncached < 2 {
            return Ok(0);
        }
        #[cfg(test)]
        {
            *jobs_run += uncached;
        }

        // Replay in dispatch order to preserve global fills, flows and book totals.
        let plans = crate::map_ordered(jobs, |(group, hit, in_prefix)| {
            let record_checks = fair_cache
                .as_ref()
                .is_some_and(|_| regions.unwrap().caches_fair_group(group, cache_whole));
            let plan = (!hit || !in_prefix)
                .then(|| self.plan_fair_group(topology, group, &shared, record_checks));
            (group, plan, in_prefix)
        });
        for (group, plan, in_prefix) in plans {
            if !in_prefix {
                // Earlier conflicting groups still dispatch first. Their resources
                // are excluded from these plans, so replay can wait for its turn.
                region_plans.insert(group as u32, plan.unwrap());
                continue;
            }
            let section = &topology.fair_groups[group];
            let before = self.trade_count;
            let clear = |market: &mut Self| {
                if let Some(plan) = plan {
                    let plan = plan?;
                    if plan.still_fits(market, &shared) {
                        if market.record_balance_deltas {
                            plan.verify_cache_budgets(market);
                        }
                        return plan.replay(market, section, scratch);
                    }
                }
                market.clear_fair_group(section, scratch, own_scratch)
            };
            if let Some(cache) = &mut fair_cache {
                let regions = regions.unwrap();
                cache.dispatch(self, regions, group, cache_whole, clear)?;
                self.region_trades[regions.order_region[section.orders[0] as usize]] +=
                    self.trade_count - before;
            } else {
                clear(self)?;
            }
        }
        Ok(count)
    }
}

enum FairExecution<'a> {
    Live(&'a mut BinMarket),
    #[cfg(feature = "parallel")]
    Preview(FairPreview<'a>),
}

impl std::ops::Deref for FairExecution<'_> {
    type Target = BinMarket;

    fn deref(&self) -> &BinMarket {
        match self {
            Self::Live(market) => market,
            #[cfg(feature = "parallel")]
            Self::Preview(preview) => preview.market,
        }
    }
}

impl FairExecution<'_> {
    fn live(&mut self) -> Option<&mut BinMarket> {
        match self {
            Self::Live(market) => Some(market),
            #[cfg(feature = "parallel")]
            Self::Preview(_) => None,
        }
    }

    #[inline]
    fn active_levels(&self, lane: usize) -> &ActiveLevels {
        match self {
            Self::Live(market) => &market.active_levels[lane],
            #[cfg(feature = "parallel")]
            Self::Preview(preview) => &preview.active_levels,
        }
    }

    fn pool_total(&self, lane: usize, level: usize) -> f64 {
        match self {
            Self::Live(market) => market.lane_levels[lane][level].pool.total,
            #[cfg(feature = "parallel")]
            Self::Preview(preview) => preview.pools[level].total,
        }
    }

    #[inline]
    fn quantity(&self, group: u32) -> f64 {
        let opening = self.qty_group_rem[group as usize];
        match self {
            Self::Live(_) => opening,
            #[cfg(feature = "parallel")]
            Self::Preview(preview) => preview.quantity.get(&group).copied().unwrap_or(opening),
        }
    }

    #[inline]
    fn spend(&self, group: u32) -> f64 {
        let opening = self.spend_group_rem[group as usize];
        match self {
            Self::Live(_) => opening,
            #[cfg(feature = "parallel")]
            Self::Preview(preview) => preview.spend.get(&group).copied().unwrap_or(opening),
        }
    }

    #[inline]
    fn budget(&self, account: u32) -> f64 {
        let opening = self.budgets[account as usize];
        match self {
            Self::Live(_) => opening,
            #[cfg(feature = "parallel")]
            Self::Preview(preview) => preview.budgets.get(&account).copied().unwrap_or(opening),
        }
    }

    #[inline(always)]
    fn fair_budget_cap(&mut self, account: u32, other_budget: f64, price: f64, units: f64) -> f64 {
        match self {
            Self::Live(market) => market.fair_budget_cap(account, other_budget, price, units),
            #[cfg(feature = "parallel")]
            Self::Preview(preview) => {
                let cap =
                    fair_units_for_budget(preview.budget(account).min(other_budget), price, units);
                if preview.record_check(account) {
                    preview.checks.push(FairBudgetCheck::Cap {
                        account,
                        other_budget,
                        price,
                        units,
                        cap,
                    });
                }
                cap
            }
        }
    }

    #[inline]
    fn check_shared_caps(
        &mut self,
        price: f64,
        proposals: &[usize],
        members: &[FairMember],
        totals: &[f64],
    ) {
        match self {
            Self::Live(market) => {
                if market.record_balance_deltas {
                    for &mi in proposals {
                        let member = &members[mi];
                        let shadow = &mut market.fair_budget_shadow[member.acct as usize];
                        if *shadow / price < totals[member.acct_limit_idx] {
                            *shadow = f64::NAN;
                        }
                    }
                }
            }
            #[cfg(feature = "parallel")]
            Self::Preview(preview) => {
                for &mi in proposals {
                    let member = &members[mi];
                    if preview.record_check(member.acct) {
                        let total = totals[member.acct_limit_idx];
                        let cap = preview.budget(member.acct) / price;
                        preview.checks.push(FairBudgetCheck::Total {
                            account: member.acct,
                            price,
                            total,
                            cap: cap.min(total),
                        });
                    }
                }
            }
        }
    }

    fn trade(
        &mut self,
        topology: &FairGroupTopology,
        lane: usize,
        li: usize,
        member: &FairMember,
        price: f64,
        take: f64,
        amount: f64,
        pool_avail: f64,
        _level_index: usize,
        level: &mut FairRoutedLevel,
    ) -> Result<(), String> {
        match self {
            Self::Live(market) => market.apply_fair_trade(
                topology,
                lane,
                li,
                member.order_idx,
                price,
                take,
                amount,
                pool_avail,
                level,
            ),
            #[cfg(feature = "parallel")]
            Self::Preview(preview) => {
                let trade = FairTradePlan {
                    level: _level_index,
                    order: member.order_idx,
                    take,
                    amount,
                    pool_avail,
                };
                preview.trade(li, member, trade, level);
                Ok(())
            }
        }
    }

    fn offer_remaining(&self, offer: u32) -> f64 {
        let (lane, level, position) = self.offer_loc[offer as usize];
        self.level_offer_remaining(lane as usize, level as usize, position as usize)
    }

    fn level_offer_remaining(&self, lane: usize, level: usize, position: usize) -> f64 {
        match self {
            Self::Live(market) => market.lane_levels[lane][level].pool.remaining_at(position),
            #[cfg(feature = "parallel")]
            Self::Preview(preview) => preview.pools[level].remaining_at(position),
        }
    }

    fn finish_segment(
        &mut self,
        topology: &FairGroupTopology,
        price: f64,
        levels: &[FairRoutedLevel],
    ) -> Result<(), String> {
        let mut post_sale = |offer: u32, units: f64, remaining: f64| {
            let fi = offer as usize;
            let next = self.offer_remaining(offer).min(remaining);
            match self {
                Self::Live(market) => {
                    market.set_offer_remaining(offer, next);
                    let amount = units * price;
                    market.offer_totals[fi].sold += units;
                    market.offer_totals[fi].delivered += units;
                    market.offer_totals[fi].revenue += amount;
                    market.post_sale(market.offer_acct[fi], amount)
                }
                #[cfg(feature = "parallel")]
                Self::Preview(preview) => {
                    let (_, level, position) = preview.market.offer_loc[fi];
                    preview.pools[level as usize].set_remaining_pos(
                        position as usize,
                        next,
                        &mut preview.accrued_sold[level as usize],
                    );
                    preview
                        .active_levels
                        .set(level as usize, preview.pools[level as usize].total > 0.0);
                    Ok(())
                }
            }
        };
        for level in levels {
            if let Some(offer) = level.scalar_offer {
                let units = level.scalar_open * level.scalar_sold_per_weight;
                if units > 0.0 {
                    post_sale(offer, units, level.scalar_remaining)?;
                }
            } else if let (Some(suppliers), Some(stock)) =
                (level.suppliers.as_slice(topology), &level.stock)
            {
                for (index, &offer) in suppliers.iter().enumerate() {
                    let units = stock.pooled_sold_at(index);
                    if units > 0.0 {
                        post_sale(offer, units, stock.remaining_at(index))?;
                    }
                }
            }
        }
        Ok(())
    }

    fn open_segment(
        &mut self,
        lane: usize,
        li: usize,
        topology: &FairGroupTopology,
        levels: &mut [FairRoutedLevel],
        pools: &mut Vec<BinPool>,
        country_map: &mut IndexMap<u32, f64>,
    ) {
        #[cfg(feature = "parallel")]
        if let Self::Preview(preview) = self {
            preview.segments.push(FairSegmentPlan {
                level: li,
                suppliers: levels.iter().map(|level| level.suppliers.clone()).collect(),
                trades: Vec::new(),
            });
        }
        let tracked = matches!(self, Self::Live(_)) && self.tracked;
        let record_fills = matches!(self, Self::Live(_)) && !self.omit_fills;
        for lv in levels {
            let Some(sellers) = lv.suppliers.as_slice(topology) else {
                if let Some(market) = self.live() {
                    market.prepare_fair_pool(lane, li, lv, country_map);
                }
                continue;
            };
            let pool_index = lv.suppliers.pool_index(topology);
            let remaining = |index: usize, offer| match pool_index {
                Some(pool) => self.level_offer_remaining(lane, li, pool.positions[index] as usize),
                None => self.offer_remaining(offer),
            };
            let scalar_offer = (sellers.len() == 1).then(|| sellers[0]);
            let mut stock = if scalar_offer.is_none() {
                let mut pool = pools
                    .pop()
                    .unwrap_or_else(|| BinPool::with_capacity(sellers.len()));
                pool.clear_for_reuse();
                Some(pool)
            } else {
                None
            };
            country_map.clear();
            lv.scalar_offer = scalar_offer;
            lv.scalar_open = scalar_offer.map_or(0.0, |fi| remaining(0, fi));
            lv.scalar_remaining = lv.scalar_open;
            lv.scalar_sold_per_weight = 0.0;
            for (index, &fi) in sellers.iter().enumerate() {
                let units = remaining(index, fi);
                if let Some(ref mut st) = stock {
                    st.add_unfinalized(fi, units);
                }
                if tracked {
                    let fi = fi as usize;
                    *country_map.entry(self.offer_country[fi]).or_insert(0.0) += units;
                    if units > 0.0
                        && (self.offer_flags[fi] & FF_HAS_INTERNAL_PRICE) != 0
                        && self.offer_internal_price[fi] > 0.0
                    {
                        lv.internal
                            .entry(self.offer_acct[fi])
                            .or_default()
                            .push((fi as u32, units));
                    }
                }
            }
            if record_fills {
                lv.seller_country = pool_index.map_or_else(
                    || self.seller_country_of(sellers.iter().copied()),
                    |pool| pool.seller_country,
                );
            }
            if let Some(st) = &mut stock {
                st.recompute_total();
            }
            lv.stock_total_open = stock
                .as_ref()
                .map_or(lv.scalar_remaining, |stock| stock.total);
            lv.stock = stock;
            if tracked {
                lv.countries.clear();
                lv.countries.extend(
                    country_map
                        .iter()
                        .map(|(&country, &units)| (country, units)),
                );
            }
        }
    }

    fn clear(
        &mut self,
        topology: &FairGroupTopology,
        scratch: &mut FairScratch,
        own_scratch: &mut Vec<u32>,
    ) -> Result<(), String> {
        let group = &topology.orders;
        let first_oi = group[0] as usize;
        let lane = self.order_lane[first_oi] as usize;

        let members = &mut scratch.members;
        members.clear();
        let active_members = &mut scratch.active_members;
        active_members.clear();
        let mut max_member_limit_price = f64::NEG_INFINITY;
        // Keep the full limit for curve construction, including bids
        // without budget. Only funded bidders can execute a segment.
        let mut active_price = f64::NEG_INFINITY;
        let mut initial_wanted = 0.0;

        for (i, &order_idx) in group.iter().enumerate() {
            let oi = order_idx as usize;
            let qg = self.order_qty_group[oi];
            let sg = self.order_spend_group[oi];
            let acct = self.order_acct[oi];
            let mut wanted = if self.carried_present[oi] {
                self.carried_wanted[oi]
            } else if qg != NONE {
                self.order_units[oi].min(self.quantity(qg))
            } else {
                self.order_units[oi]
            };
            if self.order_has_own_lane[oi]
                && wanted > FAIR_DUST_EPS
                && self.has_live_own_offer(lane, oi)
            {
                let market = self.live().expect("Own stock requires live settlement");
                let own_take = market.fill_own_stock(order_idx, wanted, own_scratch)?;
                let rem_wanted = wanted - own_take;
                wanted = if rem_wanted > FAIR_DUST_EPS {
                    rem_wanted
                } else {
                    0.0
                };
                if qg != NONE && own_take > 0.0 {
                    market.set_quantity_remaining(
                        qg as usize,
                        (market.qty_group_rem[qg as usize] - own_take).max(0.0),
                    );
                }
            }
            let limits = &topology.member_limits[i];
            let order_budget = if self.carried_present[oi] {
                self.carried_budget[oi]
            } else if (self.order_flags[oi] & OF_HAS_MAX_SPEND) != 0 {
                self.order_max_spend[oi]
            } else {
                f64::MAX
            };
            let max_unit_price = self.order_max_price[oi];
            if wanted > FAIR_DUST_EPS {
                initial_wanted += wanted;
                if order_budget > 0.0 {
                    active_members.push(i);
                    active_price = active_price.max(max_unit_price);
                }
                if max_unit_price > max_member_limit_price {
                    max_member_limit_price = max_unit_price;
                }
            }
            members.push(FairMember {
                order_idx,
                qty_group: qg,
                spend_group: sg,
                acct,
                wanted,
                order_limit_idx: i,
                acct_limit_idx: limits.acct_limit_idx,
                spend_limit_idx: limits.spend_limit_idx,
                qty_limit_idx: limits.qty_limit_idx,
                order_budget,
                max_unit_price,
                cap_at_open: 0.0,
                cap_stamp: 0,
            });
        }

        if !(initial_wanted > FAIR_DUST_EPS) || active_members.is_empty() {
            return Ok(());
        }

        let routed = topology.routed;
        let cohorts = topology.cohort_members.len();
        if scratch.live_cohort_members.len() < cohorts {
            scratch.live_cohort_members.resize_with(cohorts, Vec::new);
        }
        scratch.cohort_active_count.clear();
        scratch.cohort_active_count.resize(cohorts, usize::MAX);

        // Build segments: optional curveSegments first, then regular price levels
        let segments = &mut scratch.segments;
        segments.clear();

        if self.has_demand_curve && initial_wanted > FAIR_DUST_EPS {
            let per_offer = routed || self.has_pref_factors;
            let cgroups = &mut scratch.curve_groups;
            cgroups.clear();
            for li in self.active_levels(lane).indices() {
                let price = self.lane_levels[lane][li].price;
                if price > max_member_limit_price {
                    break;
                }
                let pool_total = self.pool_total(lane, li);
                if !(pool_total > FAIR_DUST_EPS) {
                    continue;
                }
                if !per_offer {
                    cgroups.push(FairCurveGroup {
                        price,
                        level_idx: li,
                        offers: None,
                        whole_pool: true,
                        factor: 1.0,
                        remaining: pool_total,
                        factor_idx: 0,
                    });
                    continue;
                }
                let live = self.lane_levels[lane][li].pool.active_count;
                for (factor_idx, (factor, static_offers)) in
                    topology.factors_by_level[li].iter().enumerate()
                {
                    let mut offers = scratch.curve_rows.pop().unwrap_or_default();
                    offers.clear();
                    let mut remaining = 0.0;
                    for &fi in static_offers {
                        let units = self.offer_remaining(fi);
                        if units > 0.0 {
                            offers.push(fi);
                            remaining += units;
                        }
                    }
                    if !offers.is_empty() {
                        cgroups.push(FairCurveGroup {
                            price,
                            level_idx: li,
                            whole_pool: offers.len() == live,
                            offers: Some(offers),
                            factor: *factor,
                            remaining,
                            factor_idx,
                        });
                    } else {
                        scratch.curve_rows.push(offers);
                    }
                }
            }
            if cgroups.len() >= 2 {
                let pgroups = &mut scratch.preference_groups;
                pgroups.clear();
                pgroups.extend(cgroups.iter().map(|g| PreferenceGroup {
                    unit_price: g.price,
                    factor: g.factor,
                    remaining: g.remaining,
                }));
                if allocate_fair_curve_into(
                    pgroups,
                    initial_wanted,
                    f64::MAX,
                    self.curve_sensitivity,
                    &mut scratch.curve_alloc,
                    self.curve_weights.get(lane),
                ) {
                    for (index, mut g) in cgroups.drain(..).enumerate() {
                        let u = scratch.curve_alloc.units[index];
                        if u > FAIR_DUST_EPS {
                            segments.push(FairSegment {
                                price: g.price,
                                level_idx: g.level_idx,
                                curve_offers: g.offers.take(),
                                curve_whole_pool: g.whole_pool,
                                curve_units: Some(u.min(g.remaining)),
                                factor_idx: Some(g.factor_idx),
                            });
                        }
                        if let Some(offers) = g.offers.take() {
                            scratch.curve_rows.push(offers);
                        }
                    }
                }
            }
            for mut group in cgroups.drain(..) {
                if let Some(offers) = group.offers.take() {
                    scratch.curve_rows.push(offers);
                }
            }
        }

        for li in self.active_levels(lane).indices() {
            if self.lane_levels[lane][li].price > active_price {
                break;
            }
            segments.push(FairSegment {
                price: self.lane_levels[lane][li].price,
                level_idx: li,
                curve_offers: None,
                curve_whole_pool: true,
                curve_units: None,
                factor_idx: None,
            });
        }

        // Pre-allocated flat buffers for zero-allocation pro-rata & shared-cap rounds
        let total_limit_slots = topology.limit_count;
        let limit_totals = &mut scratch.limit_totals;
        limit_totals.resize(total_limit_slots, 0.0);
        let limit_caps = &mut scratch.limit_caps;
        limit_caps.resize(total_limit_slots, 0.0);
        let limit_stamp = &mut scratch.limit_stamp;
        limit_stamp.resize(total_limit_slots, 0);
        limit_stamp.fill(0);
        let touched_limits = &mut scratch.touched_limits;
        touched_limits.resize(total_limit_slots, 0);
        let open_idx = &mut scratch.open_idx;
        open_idx.resize(members.len(), 0);
        let live_caps = &mut scratch.live_caps;
        live_caps.resize(members.len(), 0.0);
        let live_buf = &mut scratch.live_buf;
        live_buf.resize(members.len(), 0);

        let prop_members = &mut scratch.prop_members;
        let prop_level_idx = &mut scratch.prop_level_idx;
        let prop_units = &mut scratch.prop_units;
        let prop_shares = &mut scratch.prop_shares;

        let mut round_stamp: u32 = 0;
        for mut seg in segments.drain(..) {
            let price = seg.price;
            let li = seg.level_idx;
            if !self.active_levels(lane).contains(li)
                || !(self.pool_total(lane, li) > FAIR_DUST_EPS)
            {
                continue;
            }
            if active_members.is_empty() {
                break;
            }
            // Demand-curve choices precede the ascending ordinary levels.
            if !(price <= active_price) {
                if seg.curve_units.is_none() && price > active_price {
                    break;
                }
                continue;
            }

            let levels = &mut scratch.levels;
            for mut level in levels.drain(..) {
                if let Some(stock) = level.stock.take() {
                    scratch.pools.push(stock);
                }
            }
            let mut cohort_count = 0usize;
            if routed {
                let curve_epoch = if seg.factor_idx.is_some() {
                    scratch.curve_marks.resize(self.num_offers, 0);
                    scratch.curve_mark_epoch = scratch.curve_mark_epoch.wrapping_add(1);
                    if scratch.curve_mark_epoch == 0 {
                        scratch.curve_marks.fill(0);
                        scratch.curve_mark_epoch = 1;
                    }
                    for &fi in seg.curve_offers.as_deref().unwrap_or(&[]) {
                        scratch.curve_marks[fi as usize] = scratch.curve_mark_epoch;
                    }
                    Some(scratch.curve_mark_epoch)
                } else {
                    None
                };
                let mut static_cohorts = topology.cohorts_by_level[li]
                    .iter()
                    .map(|pool| (pool.cohort_id, pool.offers.as_slice()));
                let mut factor_cohorts = seg
                    .factor_idx
                    .into_iter()
                    .flat_map(|factor| &topology.factor_cohorts_by_level[li][factor])
                    .map(|(cid, offers)| (*cid, offers.as_slice()));
                let suppliers: &mut dyn Iterator<Item = (usize, &[u32])> = if curve_epoch.is_some()
                {
                    &mut factor_cohorts
                } else {
                    &mut static_cohorts
                };
                for (cohort_pos, (cid, sups)) in suppliers.enumerate() {
                    // Buyers can only leave this group as levels clear. A
                    // cohort needs filtering only the next time it can trade.
                    let live = &mut scratch.live_cohort_members[cid];
                    let seen = &mut scratch.cohort_active_count[cid];
                    if *seen != active_members.len() {
                        let active = |mi: &usize| {
                            members[*mi].wanted > FAIR_DUST_EPS && members[*mi].order_budget > 0.0
                        };
                        if *seen == usize::MAX {
                            live.clear();
                            live.extend(
                                topology.cohort_members[cid].iter().copied().filter(active),
                            );
                        } else {
                            live.retain(active);
                        }
                        *seen = active_members.len();
                    }
                    if live.is_empty() {
                        continue;
                    }
                    let supplier_kind = if let Some(epoch) = curve_epoch {
                        let mut supplier_rows = scratch.supplier_rows.pop().unwrap_or_default();
                        supplier_rows.clear();
                        supplier_rows.extend(
                            sups.iter()
                                .copied()
                                .filter(|&fi| scratch.curve_marks[fi as usize] == epoch),
                        );
                        if supplier_rows.is_empty() {
                            scratch.supplier_rows.push(supplier_rows);
                            continue;
                        }
                        FairSuppliers::Dynamic(supplier_rows)
                    } else {
                        FairSuppliers::Static {
                            level_idx: li,
                            cohort_pos,
                        }
                    };
                    cohort_count += 1;
                    levels.push(FairRoutedLevel::new(
                        supplier_kind,
                        Some(cid),
                        &mut scratch.country_rows,
                        &mut scratch.internal_maps,
                    ));
                }
            } else {
                let sups = if seg.curve_units.is_some() && !seg.curve_whole_pool {
                    seg.curve_offers.take()
                } else {
                    None
                };
                levels.push(FairRoutedLevel::new(
                    sups.map_or(FairSuppliers::None, FairSuppliers::Dynamic),
                    None,
                    &mut scratch.country_rows,
                    &mut scratch.internal_maps,
                ));
            }

            self.open_segment(
                lane,
                li,
                topology,
                levels,
                &mut scratch.pools,
                &mut scratch.country_map,
            );
            let mut segment_left = seg.curve_units.unwrap_or(f64::INFINITY);
            let has_segment_limit = seg.curve_units.is_some();
            let max_rounds = members.len() + cohort_count;
            let mut member_finished = false;

            for _round in 0..=max_rounds {
                round_stamp += 1;
                let stamp = round_stamp;
                prop_members.clear();
                prop_level_idx.clear();
                prop_units.clear();

                for (lvi, lv) in levels.iter().enumerate() {
                    let pool_avail = match &lv.stock {
                        Some(st) => st.total,
                        None if lv.scalar_offer.is_some() => lv.scalar_remaining,
                        None => self.pool_total(lane, li),
                    };
                    let supply = pool_avail.min(segment_left);
                    if !(supply > FAIR_DUST_EPS) {
                        continue;
                    }
                    let candidates: &[usize] = match lv.cohort_id {
                        Some(cid) => &scratch.live_cohort_members[cid],
                        None => active_members.as_slice(),
                    };
                    let mut live_count = 0usize;
                    // Sum in member order while collecting each round's bidders.
                    let mut weight = 0.0;
                    for &mi in candidates {
                        let m = &mut members[mi];
                        if !(m.wanted > FAIR_DUST_EPS) {
                            continue;
                        }
                        let cap = if m.cap_stamp == stamp {
                            m.cap_at_open
                        } else {
                            let c = if price > m.max_unit_price {
                                0.0
                            } else {
                                let units = if m.qty_group != NONE {
                                    m.wanted.min(self.quantity(m.qty_group))
                                } else {
                                    m.wanted
                                };
                                if !(units > FAIR_DUST_EPS) {
                                    0.0
                                } else if !(price > 0.0) {
                                    units
                                } else {
                                    let sb = if m.spend_group != NONE {
                                        self.spend(m.spend_group)
                                    } else {
                                        f64::MAX
                                    };
                                    let raw_cap = self.fair_budget_cap(
                                        m.acct,
                                        m.order_budget.min(sb),
                                        price,
                                        units,
                                    );
                                    if raw_cap > FAIR_DUST_EPS {
                                        raw_cap
                                    } else {
                                        0.0
                                    }
                                }
                            };
                            m.cap_at_open = c;
                            m.cap_stamp = stamp;
                            c
                        };
                        if cap > FAIR_DUST_EPS {
                            weight += m.wanted;
                            live_buf[live_count] = mi;
                            live_caps[live_count] = cap;
                            open_idx[live_count] = live_count;
                            live_count += 1;
                        }
                    }
                    if live_count == 0 {
                        continue;
                    }
                    let base = prop_members.len();
                    if live_count == 1 {
                        // Retain the same multiply and divide as water filling,
                        // even with a single member. A direct min rounds differently.
                        let mi = live_buf[0];
                        let wanted = members[mi].wanted;
                        let share = (supply * wanted) / wanted;
                        let cap = live_caps[0];
                        prop_members.push(mi);
                        prop_level_idx.push(lvi);
                        prop_units.push(if share >= cap { cap } else { share });
                        continue;
                    }
                    prop_members.extend_from_slice(&live_buf[..live_count]);
                    prop_level_idx.resize(base + live_count, lvi);
                    prop_units.resize(base + live_count, 0.0);
                    // Exact water-filling proRataShares matching TS
                    let mut left = supply;
                    let mut open_count = live_count;
                    while open_count > 0 && left > 0.0 {
                        let mut next_weight = 0.0;
                        let mut next_open = 0usize;
                        let mut any_capped = false;
                        for k in 0..open_count {
                            let idx = open_idx[k];
                            let cap = live_caps[idx];
                            let wanted = members[live_buf[idx]].wanted;
                            let share = (left * wanted) / weight;
                            if share >= cap {
                                prop_units[base + idx] = cap;
                                left = (left - cap).max(0.0);
                                any_capped = true;
                            } else {
                                prop_units[base + idx] = share;
                                next_weight += wanted;
                                open_idx[next_open] = idx;
                                next_open += 1;
                            }
                        }
                        if !any_capped {
                            break;
                        }
                        // A capped member may exhaust the supply. Uncapped
                        // proposals are provisional until the last round.
                        if !(left > 0.0) {
                            for &idx in &open_idx[..next_open] {
                                prop_units[base + idx] = 0.0;
                            }
                            break;
                        }
                        weight = next_weight;
                        open_count = next_open;
                    }
                }

                let prop_count = prop_members.len();
                if prop_count == 0 {
                    break;
                }

                let mut shares = prop_units.as_slice();
                if prop_count > 1 {
                    // Exact capSharedShares using dense limit indices
                    let mut touched_count = 0usize;
                    macro_rules! add_limit {
                        ($idx:expr, $share:expr, $cap:expr) => {{
                            let idx = $idx;
                            let cap = $cap;
                            if limit_stamp[idx] != stamp {
                                limit_stamp[idx] = stamp;
                                limit_totals[idx] = $share;
                                limit_caps[idx] = cap;
                                touched_limits[touched_count] = idx;
                                touched_count += 1;
                            } else {
                                limit_totals[idx] += $share;
                                if cap < limit_caps[idx] {
                                    limit_caps[idx] = cap;
                                }
                            }
                        }};
                    }
                    // Each level proposes at most once per order and already
                    // caps that proposal. Only separate routes can overlap.
                    let shared_orders = levels.len() > 1;
                    // All proposals in this round draw on the same segment.
                    let mut segment_total = 0.0;
                    for i in 0..prop_count {
                        let m = &members[prop_members[i]];
                        let share = prop_units[i];
                        if shared_orders {
                            add_limit!(m.order_limit_idx, share, m.cap_at_open);
                        }
                        let acct_cap = if price > 0.0 {
                            self.budget(m.acct) / price
                        } else {
                            f64::INFINITY
                        };
                        add_limit!(m.acct_limit_idx, share, acct_cap);
                        if m.spend_limit_idx != usize::MAX {
                            let sg_cap = if price > 0.0 {
                                self.spend(m.spend_group) / price
                            } else {
                                f64::INFINITY
                            };
                            add_limit!(m.spend_limit_idx, share, sg_cap);
                        }
                        if m.qty_limit_idx != usize::MAX {
                            add_limit!(m.qty_limit_idx, share, self.quantity(m.qty_group));
                        }
                        if has_segment_limit {
                            segment_total += share;
                        }
                    }
                    if price > 0.0 {
                        self.check_shared_caps(price, &prop_members, members, limit_totals);
                    }
                    let mut fits = !(segment_total > segment_left);
                    for t in 0..touched_count {
                        let idx = touched_limits[t];
                        if limit_totals[idx] > limit_caps[idx] {
                            fits = false;
                            break;
                        }
                    }
                    if !fits {
                        let segment_scale = if segment_total > 0.0 {
                            segment_left.max(0.0) / segment_total
                        } else {
                            1.0
                        };
                        prop_shares.resize(prop_count, 0.0);
                        for i in 0..prop_count {
                            let m = &members[prop_members[i]];
                            let mut scale = 1.0_f64;
                            let mut check = |idx: usize| {
                                let tot = limit_totals[idx];
                                if tot > 0.0 {
                                    let r = limit_caps[idx].max(0.0) / tot;
                                    if r < scale {
                                        scale = r;
                                    }
                                }
                            };
                            if shared_orders {
                                check(m.order_limit_idx);
                            }
                            check(m.acct_limit_idx);
                            if m.spend_limit_idx != usize::MAX {
                                check(m.spend_limit_idx);
                            }
                            if m.qty_limit_idx != usize::MAX {
                                check(m.qty_limit_idx);
                            }
                            if segment_scale < scale {
                                scale = segment_scale;
                            }
                            prop_shares[i] = prop_units[i] * scale;
                        }
                        shares = prop_shares.as_slice();
                    }
                }

                // Execute round trades
                let mut short = false;
                let mut moved = 0.0;
                for i in 0..prop_count {
                    let mi = prop_members[i];
                    let lvi = prop_level_idx[i];
                    let units_proposed = prop_units[i];
                    let pool_avail = match &levels[lvi].stock {
                        Some(st) => st.total,
                        None if levels[lvi].scalar_offer.is_some() => levels[lvi].scalar_remaining,
                        None => self.pool_total(lane, li),
                    };
                    let supply = pool_avail.min(segment_left);
                    let m = &members[mi];
                    let cap = if !(m.wanted > FAIR_DUST_EPS) || price > m.max_unit_price {
                        0.0
                    } else {
                        let u = if m.qty_group != NONE {
                            m.wanted.min(self.quantity(m.qty_group))
                        } else {
                            m.wanted
                        };
                        if !(u > FAIR_DUST_EPS) {
                            0.0
                        } else if !(price > 0.0) {
                            u
                        } else {
                            let sb = if m.spend_group != NONE {
                                self.spend(m.spend_group)
                            } else {
                                f64::MAX
                            };
                            let raw_cap =
                                self.fair_budget_cap(m.acct, m.order_budget.min(sb), price, u);
                            if raw_cap > FAIR_DUST_EPS {
                                raw_cap
                            } else {
                                0.0
                            }
                        }
                    };
                    let take = shares[i].min(cap).min(supply);
                    if take < units_proposed - 1e-9 * units_proposed.max(1.0) {
                        short = true;
                    }
                    if !(take > FAIR_DUST_EPS) {
                        continue;
                    }
                    let amount = take * price;
                    if !amount.is_finite() {
                        return Err("Non-finite trade value".to_string());
                    }
                    self.trade(
                        topology,
                        lane,
                        li,
                        m,
                        price,
                        take,
                        amount,
                        pool_avail,
                        lvi,
                        &mut levels[lvi],
                    )?;

                    moved += take;
                    if has_segment_limit {
                        let next_seg = segment_left - take;
                        segment_left = if next_seg > FAIR_DUST_EPS {
                            next_seg
                        } else {
                            0.0
                        };
                    }
                    let m_mut = &mut members[mi];
                    let next_w = m_mut.wanted - take;
                    m_mut.wanted = if next_w > FAIR_DUST_EPS { next_w } else { 0.0 };
                    m_mut.order_budget = (m_mut.order_budget - amount).max(0.0);
                    member_finished |= !(m_mut.wanted > FAIR_DUST_EPS && m_mut.order_budget > 0.0);
                }

                if !short || !(moved > FAIR_DUST_EPS) {
                    break;
                }
            }

            self.finish_segment(topology, price, levels)?;
            for mut lv in levels.drain(..) {
                if let Some(stock) = lv.stock.take() {
                    scratch.pools.push(stock);
                }
                lv.internal.clear();
                scratch.internal_maps.push(std::mem::take(&mut lv.internal));
                scratch.country_rows.push(std::mem::take(&mut lv.countries));
                if let Some(suppliers) = lv.suppliers.take_dynamic() {
                    scratch.supplier_rows.push(suppliers);
                }
            }
            if let Some(offers) = seg.curve_offers.take() {
                scratch.curve_rows.push(offers);
            }

            // Only executed trades can exhaust a member. Partial fills
            // alone leave every cohort in its existing order.
            if member_finished {
                let prev_len = active_members.len();
                active_members.retain(|&mi| {
                    members[mi].wanted > FAIR_DUST_EPS && members[mi].order_budget > 0.0
                });
                if active_members.len() < prev_len {
                    active_price = active_members.iter().fold(f64::NEG_INFINITY, |max, &mi| {
                        max.max(members[mi].max_unit_price)
                    });
                }
            }
        }

        Ok(())
    }
}

fn parse_market(u32s: &[u32], f64s: &[f64]) -> Result<BinMarket, String> {
    if u32s.len() < 22 {
        return Err("Binary header too short".to_string());
    }
    let hflags = u32s[0];
    let num_accounts = u32s[1] as usize;
    let num_offers = u32s[2] as usize;
    let num_orders = u32s[3] as usize;
    let num_lanes = u32s[4] as usize;
    let num_qty_groups = u32s[9] as usize;
    let num_spend_groups = u32s[10] as usize;
    let num_elig_sets = u32s[11] as usize;
    let freight_comm = u32s[12];
    let num_blocked_edges = u32s[14] as usize;
    let total_elig_entries = u32s[15] as usize;
    let total_spill_entries = u32s[16] as usize;
    let total_fallback_entries = u32s[17] as usize;
    let num_market_first = u32s[18] as usize;
    let num_spillover_entries = u32s[19] as usize;
    let num_pref_factors = u32s[20] as usize;
    let state_first_comm_mask = u32s[21];

    let mut u = 22usize;
    let lane_comm = u32s[u..u + num_lanes].to_vec();
    u += num_lanes;
    let lane_book = u32s[u..u + num_lanes].to_vec();
    u += num_lanes;
    let mut lane_by_comm_book = FxHashMap::with_capacity_and_hasher(num_lanes, Default::default());
    for l in 0..num_lanes {
        lane_by_comm_book.insert((lane_comm[l], lane_book[l]), l as u32);
    }

    let mut offer_acct = Vec::with_capacity(num_offers);
    let mut offer_lane = Vec::with_capacity(num_offers);
    let mut offer_comm = Vec::with_capacity(num_offers);
    let mut offer_book = Vec::with_capacity(num_offers);
    let mut offer_country = Vec::with_capacity(num_offers);
    let mut offer_state = Vec::with_capacity(num_offers);
    let mut offer_flags = Vec::with_capacity(num_offers);
    let mut offer_id_rank = Vec::with_capacity(num_offers);
    for _ in 0..num_offers {
        offer_acct.push(u32s[u]);
        offer_lane.push(u32s[u + 1]);
        offer_comm.push(u32s[u + 2]);
        offer_book.push(u32s[u + 3]);
        offer_country.push(u32s[u + 4]);
        offer_state.push(u32s[u + 5]);
        offer_flags.push(u32s[u + 6]);
        offer_id_rank.push(u32s[u + 7]);
        u += 8;
    }

    let mut order_acct = Vec::with_capacity(num_orders);
    let mut order_lane = Vec::with_capacity(num_orders);
    let mut order_comm = Vec::with_capacity(num_orders);
    let mut order_book = Vec::with_capacity(num_orders);
    let mut order_country = Vec::with_capacity(num_orders);
    let mut order_state = Vec::with_capacity(num_orders);
    let mut order_reg_state = Vec::with_capacity(num_orders);
    let mut order_supplier = Vec::with_capacity(num_orders);
    let mut order_elig_set = Vec::with_capacity(num_orders);
    let mut order_qty_group = Vec::with_capacity(num_orders);
    let mut order_spend_group = Vec::with_capacity(num_orders);
    let mut order_spill_start = Vec::with_capacity(num_orders);
    let mut order_spill_len = Vec::with_capacity(num_orders);
    let mut order_fb_start = Vec::with_capacity(num_orders);
    let mut order_fb_len = Vec::with_capacity(num_orders);
    let mut order_flags = Vec::with_capacity(num_orders);
    for _ in 0..num_orders {
        order_acct.push(u32s[u]);
        order_lane.push(u32s[u + 1]);
        order_comm.push(u32s[u + 2]);
        order_book.push(u32s[u + 3]);
        order_country.push(u32s[u + 4]);
        order_state.push(u32s[u + 5]);
        order_reg_state.push(u32s[u + 6]);
        order_supplier.push(u32s[u + 7]);
        order_elig_set.push(u32s[u + 8]);
        order_qty_group.push(u32s[u + 9]);
        order_spend_group.push(u32s[u + 10]);
        order_spill_start.push(u32s[u + 11]);
        order_spill_len.push(u32s[u + 12]);
        order_fb_start.push(u32s[u + 13]);
        order_fb_len.push(u32s[u + 14]);
        order_flags.push(u32s[u + 15]);
        u += 16;
    }

    let sorted_orders = u32s[u..u + num_orders].to_vec();
    u += num_orders;

    let elig_offsets = &u32s[u..u + num_elig_sets + 1];
    u += num_elig_sets + 1;
    let elig_entries = &u32s[u..u + total_elig_entries];
    u += total_elig_entries;

    let elig_stride = (num_offers + 63) / 64;
    let mut elig_bits = vec![0u64; num_elig_sets * elig_stride];
    for ei in 0..num_elig_sets {
        let s = elig_offsets[ei] as usize;
        let e = elig_offsets[ei + 1] as usize;
        let base = ei * elig_stride;
        for &fi in &elig_entries[s..e] {
            let f = fi as usize;
            if f < num_offers {
                elig_bits[base + (f >> 6)] |= 1u64 << (f & 63);
            }
        }
    }

    let spill_books = u32s[u..u + total_spill_entries].to_vec();
    u += total_spill_entries;
    let fb_offers = u32s[u..u + total_fallback_entries].to_vec();
    u += total_fallback_entries;

    let mut market_first = vec![false; num_accounts];
    for &a in &u32s[u..u + num_market_first] {
        market_first[a as usize] = true;
    }
    u += num_market_first;

    let has_blocked = (hflags & HF_HAS_BLOCKED_PAIRS) != 0 && num_blocked_edges > 0;
    let mut blocked_adj: Vec<FxHashSet<u32>> = if has_blocked {
        vec![FxHashSet::default(); num_accounts]
    } else {
        Vec::new()
    };
    for e in 0..num_blocked_edges {
        let a = u32s[u + e * 2];
        let b = u32s[u + e * 2 + 1];
        blocked_adj[a as usize].insert(b);
        blocked_adj[b as usize].insert(a);
    }
    u += num_blocked_edges * 2;

    let _spillover_order_idxs = &u32s[u..u + num_spillover_entries];
    u += num_spillover_entries;
    let pref_acct_idxs = &u32s[u..u + num_pref_factors];

    // Read f64s
    let mut f = 0usize;
    let cash = f64s[f..f + num_accounts].to_vec();
    f += num_accounts;
    let credit = &f64s[f..f + num_accounts];
    f += num_accounts;
    let mut budgets = cash.clone();
    let mut floors = vec![0.0_f64; num_accounts];
    let mut has_credit = vec![false; num_accounts];
    for i in 0..num_accounts {
        if credit[i] > 0.0 {
            budgets[i] += credit[i];
            floors[i] = -credit[i];
            has_credit[i] = true;
        }
    }

    let mut offer_avail_open = Vec::with_capacity(num_offers);
    let mut offer_price = Vec::with_capacity(num_offers);
    let mut offer_internal_price = Vec::with_capacity(num_offers);
    for _ in 0..num_offers {
        offer_avail_open.push(f64s[f]);
        offer_price.push(f64s[f + 1]);
        offer_internal_price.push(f64s[f + 2]);
        f += 4;
    }

    let mut order_units = Vec::with_capacity(num_orders);
    let mut order_max_price = Vec::with_capacity(num_orders);
    let mut order_max_spend = Vec::with_capacity(num_orders);
    let mut order_contract_price = Vec::with_capacity(num_orders);
    let mut order_priority = Vec::with_capacity(num_orders);
    for _ in 0..num_orders {
        order_units.push(f64s[f]);
        order_max_price.push(f64s[f + 1]);
        order_max_spend.push(f64s[f + 2]);
        order_contract_price.push(f64s[f + 3]);
        order_priority.push(f64s[f + 4]);
        f += 5;
    }

    let qty_group_max = &f64s[f..f + num_qty_groups];
    f += num_qty_groups;
    let spend_group_rem = f64s[f..f + num_spend_groups].to_vec();
    f += num_spend_groups;
    let _spillover_units = &f64s[f..f + num_spillover_entries];
    f += num_spillover_entries;
    let curve_sensitivity = f64s[f];
    f += 1;
    let pref_vals = &f64s[f..f + num_pref_factors];

    let mut pref_factor = vec![1.0_f64; num_accounts];
    for (&a, &val) in pref_acct_idxs.iter().zip(pref_vals.iter()) {
        pref_factor[a as usize] = val;
    }

    // Build per-lane price levels, sorted offers, own_by_lane, accounts_by_lane
    let mut raw_levels: Vec<IndexMap<u64, Vec<u32>>> =
        (0..num_lanes).map(|_| IndexMap::new()).collect();
    let mut lane_offers_sorted: Vec<Vec<u32>> = vec![Vec::new(); num_lanes];
    let mut own_by_lane: Vec<FxHashMap<u32, Vec<u32>>> =
        (0..num_lanes).map(|_| FxHashMap::default()).collect();
    let mut accounts_by_lane: Vec<FxHashSet<u32>> = if has_blocked {
        (0..num_lanes).map(|_| FxHashSet::default()).collect()
    } else {
        Vec::new()
    };

    for fi in 0..num_offers {
        let l = offer_lane[fi] as usize;
        raw_levels[l]
            .entry(offer_price[fi].to_bits())
            .or_default()
            .push(fi as u32);
        lane_offers_sorted[l].push(fi as u32);
        own_by_lane[l]
            .entry(offer_acct[fi])
            .or_default()
            .push(fi as u32);
        if has_blocked {
            accounts_by_lane[l].insert(offer_acct[fi]);
        }
    }

    for l in 0..num_lanes {
        lane_offers_sorted[l].sort_by(|&a, &b| {
            offer_price[a as usize]
                .partial_cmp(&offer_price[b as usize])
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| offer_id_rank[a as usize].cmp(&offer_id_rank[b as usize]))
        });
        for v in own_by_lane[l].values_mut() {
            v.sort_by(|&a, &b| {
                offer_price[a as usize]
                    .partial_cmp(&offer_price[b as usize])
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| offer_id_rank[a as usize].cmp(&offer_id_rank[b as usize]))
            });
        }
    }

    let mut offer_loc: Vec<(u32, u32, u32)> = vec![(0, 0, 0); num_offers];
    let mut lane_levels: Vec<Vec<PoolLevel>> = Vec::with_capacity(num_lanes);
    for (l, pmap) in raw_levels.into_iter().enumerate() {
        let mut lvls: Vec<(f64, Vec<u32>)> = pmap
            .into_iter()
            .map(|(bits, v)| (f64::from_bits(bits), v))
            .collect();
        lvls.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        let mut built = Vec::with_capacity(lvls.len());
        for (li, (price, idxs)) in lvls.into_iter().enumerate() {
            let mut pool = BinPool::with_capacity(idxs.len());
            for (pos, fi) in idxs.into_iter().enumerate() {
                pool.add(fi, offer_avail_open[fi as usize]);
                offer_loc[fi as usize] = (l as u32, li as u32, pos as u32);
            }
            let mut summary_order = pool.offer_idxs.clone();
            summary_order.sort_by_key(|&fi| offer_id_rank[fi as usize]);
            let has_internal_price = pool.offer_idxs.iter().any(|&fi| {
                (offer_flags[fi as usize] & FF_HAS_INTERNAL_PRICE) != 0
                    && offer_internal_price[fi as usize] > 0.0
            });
            built.push(PoolLevel {
                price,
                pool,
                summary_order,
                accrued_sold: Vec::new(),
                accrued_dirty: false,
                country_shares: None,
                has_internal_price,
                single_seller_country: NONE,
                single_seller_country_computed: false,
            });
        }
        lane_levels.push(built);
    }

    let across_country_count = offer_country
        .iter()
        .chain(&order_country)
        .filter(|&&id| id != NONE)
        .copied()
        .max()
        .map_or(0, |id| id as usize + 1);
    let across_comm_count = offer_comm
        .iter()
        .chain(&order_comm)
        .copied()
        .max()
        .map_or(0, |id| id as usize + 1);
    let tracked = (hflags & HF_TRACK_COUNTRY_BOOKS) != 0;
    let order_has_own_lane: Vec<bool> = (0..num_orders)
        .map(|oi| own_by_lane[order_lane[oi] as usize].contains_key(&order_acct[oi]))
        .collect();
    let across_slots = if tracked {
        across_country_count * across_country_count * across_comm_count
    } else {
        0
    };
    let active_levels = lane_levels
        .iter()
        .map(|levels| ActiveLevels::new(levels))
        .collect();
    let curve_weights = if hflags & HF_HAS_DEMAND_CURVE != 0 {
        lane_levels
            .iter()
            .map(|levels| LanePriceWeights::new(levels, curve_sensitivity))
            .collect()
    } else {
        Vec::new()
    };
    let market = BinMarket {
        num_accounts,
        num_offers,
        num_orders,
        num_lanes,
        freight_comm,
        state_first_comm_mask,
        tracked,
        defer_whole_on_overdraft: (hflags & HF_DEFER_WHOLE_ON_OVERDRAFT) != 0,
        own_sites_first: (hflags & HF_OWN_SITES_FIRST) != 0,
        track_internal: (hflags & HF_TRACK_INTERNAL_DELIV) != 0,
        omit_fills: (hflags & HF_OMIT_RECEIPT_FILLS) != 0,
        record_compact_fallback: true,
        skip_prices: (hflags & HF_SKIP_PRICES) != 0,
        track_flows: (hflags & HF_TRACK_TRADE_FLOWS) != 0,
        order_kinds: Vec::new(),
        kind_count: 0,
        flow_summary: None,
        contract_buyer_mask: vec![false; num_accounts],
        contract_seller_mask: vec![false; num_accounts],
        contract_pair_index: FxHashMap::default(),
        contract_pair_rows: Vec::new(),
        has_demand_curve: (hflags & HF_HAS_DEMAND_CURVE) != 0,
        has_pref_factors: (hflags & HF_HAS_PREF_FACTORS) != 0,
        has_blocked,
        lane_by_comm_book,
        cash,
        budgets,
        floors,
        has_credit,
        record_balance_deltas: false,
        balance_deltas: Vec::new(),
        fair_budget_shadow: Vec::new(),
        fair_generations: FairGenerations::default(),
        fair_purchases: Vec::new(),
        pref_factor,
        market_first,
        blocked_adj,
        offer_acct,
        offer_lane,
        offer_comm,
        offer_book,
        offer_country,
        offer_state,
        offer_flags,
        offer_id_rank,
        offer_avail_open,
        offer_price,
        offer_internal_price,
        offer_int_deliv: vec![0.0; num_offers],
        offer_int_val: vec![f64::NAN; num_offers],
        offer_totals: vec![OfferTotals::default(); num_offers],
        offer_loc,
        lane_levels,
        active_levels,
        curve_weights,
        routed_sup_sets: Vec::new(),
        lane_offers_sorted,
        own_by_lane,
        order_has_own_lane,
        pooled_dirty_offers: Vec::new(),
        pooled_trades: Vec::new(),
        pooled_routes: FxHashMap::default(),
        pooled_delivery_pending: false,
        accounts_by_lane,
        restriction_cache: FxHashMap::default(),
        order_acct,
        order_lane,
        order_comm,
        order_book,
        order_country,
        order_state,
        order_reg_state,
        order_supplier,
        order_elig_set,
        order_qty_group,
        order_spend_group,
        order_spill_start,
        order_spill_len,
        order_fb_start,
        order_fb_len,
        order_flags,
        order_units,
        order_max_price,
        order_max_spend,
        order_contract_price,
        order_priority,
        sorted_orders,
        order_deliv: vec![0.0; num_orders],
        order_cost: vec![0.0; num_orders],
        order_int_cost: vec![f64::NAN; num_orders],
        order_int_deliv: vec![f64::NAN; num_orders],
        carried_present: vec![false; num_orders],
        carried_wanted: vec![0.0; num_orders],
        carried_budget: vec![0.0; num_orders],
        qty_group_rem: qty_group_max.to_vec(),
        spend_group_rem,
        elig_stride,
        elig_bits,
        spill_books,
        fb_offers,
        curve_sensitivity,
        trade_count: 0,
        region_trades: Vec::new(),
        fills: Vec::new(),
        sup_sets: SupplierSets::default(),
        prices: FxHashMap::default(),
        internal_deliv: FxHashMap::default(),
        delivered_across: vec![0.0; across_slots],
        across_seen: vec![false; across_slots],
        across_touched: Vec::new(),
        across_country_count,
        across_comm_count,
        country_books: IndexMap::new(),
        regional_books: IndexMap::new(),
        whole_purchases: IndexMap::new(),
        whole_refunded_lanes: Vec::new(),
        compact_fallback: false,
    };

    Ok(market)
}

pub fn settle_producer_market_bin_core(u32s: &[u32], f64s: &[f64]) -> Result<Vec<u8>, String> {
    let mut market = parse_market(u32s, f64s)?;
    let topology = market.build_topology();
    let qty_start = market.num_accounts * 2 + market.num_offers * 4 + market.num_orders * 5;
    let qty_group_max = &f64s[qty_start..qty_start + market.qty_group_rem.len()];
    let spill_start = qty_start + market.qty_group_rem.len() + market.spend_group_rem.len();
    let spill_len = u32s[19] as usize;
    let spillover_units = &f64s[spill_start..spill_start + spill_len];
    let spill_idx_start = u32s.len() - u32s[20] as usize - spill_len;
    let spillover_order_idxs = &u32s[spill_idx_start..spill_idx_start + spill_len];
    market.run(
        spillover_order_idxs,
        spillover_units,
        qty_group_max,
        &topology,
        &mut RunScratch::default(),
        None,
    )?;
    Ok(market.encode_output())
}

struct SplitState {
    flags: u32,
    needs_fallback: bool,
    recompute_opening_books: bool,
    activated_orders: Vec<u32>,
}

pub struct PreparedBinMarketCore {
    market: BinMarket,
    topology: StaticTopology,
    scratch: RunScratch,
    cash_open: Vec<f64>,
    credit_open: Vec<f64>,
    qty_group_max: Vec<f64>,
    spend_group_max: Vec<f64>,
    spillover_order_idxs: Vec<u32>,
    spillover_units: Vec<f64>,
    whole_order_flags: Vec<u32>,
    whole_units_enabled: bool,
    last_run_valid: bool,
    state_changed: bool,
    last_cache_mode: Option<(bool, bool)>,
    lane_cache: LaneCache,
    split_state: Option<SplitState>,
    #[cfg(test)]
    cache_disabled: bool,
}

fn patch_indexed(
    target: &mut [f64],
    idxs: &[u32],
    values: &[f64],
    mut changed: impl FnMut(usize),
) -> Result<(), String> {
    if idxs.len() != values.len() || idxs.iter().any(|&i| i as usize >= target.len()) {
        return Err("Invalid market patch".into());
    }
    for (&idx, &value) in idxs.iter().zip(values) {
        let slot = &mut target[idx as usize];
        if slot.to_bits() != value.to_bits() {
            *slot = value;
            changed(idx as usize);
        }
    }
    Ok(())
}

impl PreparedBinMarketCore {
    fn run(&mut self, allow_cache: bool) -> Result<(), String> {
        let eligible = allow_cache
            && self.market.omit_fills
            && self.market.skip_prices
            && !self.market.tracked
            && !self.market.track_internal
            && !self.market.track_flows;
        #[cfg(test)]
        let eligible = eligible && !self.cache_disabled;
        let mode = eligible.then_some((
            self.whole_units_enabled,
            self.market.record_compact_fallback,
        ));
        if self.last_run_valid
            && !self.state_changed
            && mode.is_some()
            && self.last_cache_mode == mode
        {
            return Ok(());
        }
        self.last_run_valid = false;
        self.last_cache_mode = None;
        self.split_state = None;
        self.market.reset(
            &self.cash_open,
            &self.credit_open,
            &self.qty_group_max,
            &self.spend_group_max,
        );
        let regions = self.topology.lane_regions.as_ref().unwrap();
        // In a connected market a broad planning update leaves little to
        // replay. Avoid copying section keys and trade logs on that pass.
        // Patches still advance every generation. Keep the whole-unit
        // pass cached for subsequent credit checks, even after a large edit.
        let broad_patch = self.market.fair_generations.majority_patched();
        let cache_mode =
            mode.filter(|&(whole, _)| whole || regions.has_independent_regions() || !broad_patch);
        self.market.fair_generations.begin(cache_mode.is_some());
        let cache = cache_mode.map(|(whole, seeded)| {
            self.lane_cache
                .begin(regions, &self.cash_open, &self.credit_open, whole, seeded);
            self.market
                .region_trades
                .resize(self.lane_cache.hits.len(), 0);
            self.market.region_trades.fill(0);
            (
                &mut self.lane_cache,
                self.cash_open.as_slice(),
                self.credit_open.as_slice(),
                whole,
            )
        });
        self.market.run(
            &self.spillover_order_idxs,
            &self.spillover_units,
            &self.qty_group_max,
            &self.topology,
            &mut self.scratch,
            cache,
        )?;
        self.last_run_valid = true;
        self.state_changed = false;
        self.last_cache_mode = mode;
        Ok(())
    }
}

#[cfg(test)]
mod prepared_tests {
    use super::*;

    #[test]
    fn reused_curve_allocator_matches_original_bits() {
        let mut scratch = FairCurveAllocScratch::default();
        let prices: Vec<_> = (0..9).map(|i| 0.5 + i as f64 * 0.25).collect();
        let weights = LanePriceWeights {
            indices: prices
                .iter()
                .enumerate()
                .map(|(i, price)| (price.to_bits(), i))
                .collect(),
            rows: (0..prices.len()).map(|_| ShareCell::new()).collect(),
            prices,
            sensitivity: 1.2,
        };
        for count in (0..8).chain([16, 63, 128]) {
            for case in 0..48 {
                let groups: Vec<PreferenceGroup> = (0..count)
                    .map(|index| PreferenceGroup {
                        unit_price: if case == 0 && index == 0 {
                            0.0
                        } else {
                            0.5 + ((index * 7 + case) % 9) as f64 * 0.25
                        },
                        factor: 0.7 + ((index * 3 + case) % 5) as f64 * 0.2,
                        // Alternate between sparse and dense inputs in the same scratch.
                        remaining: ((index * 5 + case) % 7) as f64 * 0.6
                            + if case % 2 == 0 { 0.0 } else { 1e-8 },
                    })
                    .collect();
                let wanted = (case % 11) as f64 * 0.8;
                let budget = (case % 13) as f64 * 1.3;
                let original = allocate_preference_groups(&groups, wanted, budget, 1.2);
                // Reuse positions, including mismatches from a different
                // local book and a pass without level hints.
                scratch.levels.clear();
                if case % 3 != 0 {
                    scratch.levels.extend((0..count).map(|i| {
                        if case % 3 == 1 {
                            ((i * 7 + case) % 9) as u32
                        } else {
                            i as u32
                        }
                    }));
                }
                let valid = allocate_fair_curve_into(
                    &groups,
                    wanted,
                    budget,
                    1.2,
                    &mut scratch,
                    Some(&weights),
                );
                assert_eq!(original.is_some(), valid);
                if let Some(expected) = original {
                    assert_eq!(
                        expected
                            .iter()
                            .map(|value| value.to_bits())
                            .collect::<Vec<_>>(),
                        scratch
                            .units
                            .iter()
                            .map(|value| value.to_bits())
                            .collect::<Vec<_>>()
                    );
                }
            }
        }
    }

    #[test]
    fn integer_curve_shortcut_matches_original_with_budget_and_rounding() {
        let mut scratch = FairCurveAllocScratch::default();
        for remaining in [3.0, (1_u64 << 53) as f64] {
            let groups = [
                PreferenceGroup {
                    unit_price: 1.0,
                    factor: 1.0,
                    remaining,
                },
                PreferenceGroup {
                    unit_price: 1.0,
                    factor: 1.0,
                    remaining: 1.0,
                },
            ];
            let wanted = remaining + 2.0;
            let expected = allocate_preference_groups(&groups, wanted, 2.0, 1.0).unwrap();
            assert!(allocate_fair_curve_into(
                &groups,
                wanted,
                2.0,
                1.0,
                &mut scratch,
                None,
            ));
            assert_eq!(
                scratch
                    .units
                    .iter()
                    .map(|value| value.to_bits())
                    .collect::<Vec<_>>(),
                expected
                    .iter()
                    .map(|value| value.to_bits())
                    .collect::<Vec<_>>(),
            );
        }
    }

    #[test]
    fn budget_capped_mega_order_fills_cheaper_seller_first_and_matches_bits() {
        let mut scratch = FairCurveAllocScratch::default();
        let groups = [
            PreferenceGroup {
                unit_price: 60_582.0,
                factor: 1.0,
                remaining: 6_573.0,
            },
            PreferenceGroup {
                unit_price: 82_056.0,
                factor: 1.0,
                remaining: 33_800.0,
            },
        ];
        let expected = allocate_preference_groups(&groups, 70_637.0, 1_830_000_000.0, 7.0).unwrap();
        assert!(allocate_fair_curve_into(
            &groups,
            70_637.0,
            1_830_000_000.0,
            7.0,
            &mut scratch,
            None,
        ));
        assert!((expected[0] - 6_573.0).abs() < 1e-6);
        let dear_expected = (1_830_000_000.0 - 6_573.0 * 60_582.0) / 82_056.0;
        assert!((expected[1] - dear_expected).abs() < 1e-4);
        assert_eq!(
            scratch
                .units
                .iter()
                .map(|value| value.to_bits())
                .collect::<Vec<_>>(),
            expected
                .iter()
                .map(|value| value.to_bits())
                .collect::<Vec<_>>(),
        );
    }

    fn fixture() -> (Vec<u32>, Vec<f64>) {
        let mut u32s = vec![
            0, 2, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, NONE, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        u32s.extend([0, 0]);
        u32s.extend([0, 0, 0, 0, 0, 0, 0, 0]);
        u32s.extend([
            1,
            0,
            0,
            0,
            1,
            1,
            NONE,
            NONE,
            NONE,
            NONE,
            NONE,
            0,
            0,
            0,
            0,
            OF_WHOLE_UNITS,
        ]);
        u32s.extend([0, 0]);
        let f64s = vec![
            0.0, 20.0, 0.0, 0.0, 4.0, 2.0, 0.0, 0.0, 2.5, 3.0, 0.0, 0.0, 1.0, 0.0,
        ];
        (u32s, f64s)
    }

    fn lane_fixture() -> (Vec<u32>, Vec<f64>) {
        let mut indices = vec![
            HF_DEFER_WHOLE_ON_OVERDRAFT | HF_HAS_DEMAND_CURVE,
            10,
            5,
            7,
            4,
            0,
            0,
            2,
            0,
            1,
            1,
            1,
            NONE,
            0,
            0,
            2,
            1,
            1,
            0,
            0,
            0,
            0,
        ];
        indices.extend([0, 0, 1, 2, 0, 1, 0, 0]); // Lane commodities, then books.
        indices.extend([
            0, 0, 0, 0, 0, NONE, 0, 0, 1, 1, 0, 1, 0, NONE, 0, 1, 4, 2, 1, 0, 0, NONE, 0, 2, 5, 2,
            1, 0, 1, NONE, 0, 3, 8, 3, 2, 0, 1, NONE, 0, 4,
        ]);
        indices.extend([
            2,
            0,
            0,
            0,
            0,
            NONE,
            NONE,
            NONE,
            NONE,
            NONE,
            NONE,
            0,
            1,
            0,
            1,
            0,
            3,
            1,
            0,
            1,
            0,
            NONE,
            NONE,
            NONE,
            NONE,
            NONE,
            NONE,
            0,
            0,
            0,
            0,
            0,
            6,
            2,
            1,
            0,
            0,
            NONE,
            NONE,
            NONE,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            OF_FAIR_SHARE | OF_HAS_MAX_SPEND,
            7,
            2,
            1,
            0,
            0,
            NONE,
            NONE,
            NONE,
            NONE,
            0,
            0,
            0,
            0,
            0,
            0,
            OF_FAIR_SHARE,
            9,
            3,
            2,
            0,
            1,
            NONE,
            NONE,
            NONE,
            NONE,
            NONE,
            NONE,
            0,
            0,
            0,
            0,
            OF_WHOLE_UNITS,
        ]);
        for buyer in [6, 7] {
            indices.extend([
                buyer,
                2,
                1,
                0,
                0,
                NONE,
                NONE,
                NONE,
                NONE,
                0,
                0,
                0,
                0,
                0,
                0,
                OF_FAIR_SHARE,
            ]);
        }
        indices.extend([0, 2, 4, 3, 5, 6, 1]); // Clearing order.
        indices.extend([0, 2, 2, 3, 1, 1]); // Eligibility offsets and offers, spill book, fallback offer.

        let mut amounts = vec![
            0.0, 0.0, 9.0, 8.0, 0.0, 0.0, 2.0, 2.5, 0.0, 8.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
            0.0, 0.0, 0.0,
        ];
        amounts.extend([
            1.25, 1.1, 0.0, 0.0, 3.25, 1.3, 0.0, 0.0, 1.5, 1.15, 0.0, 0.0, 4.25, 1.37, 0.0, 0.0,
            4.25, 2.25, 0.0, 0.0,
        ]);
        amounts.extend([
            2.5, 2.0, 0.0, 0.0, 1.0, 1.5, 2.0, 0.0, 0.0, 1.0, 2.5, 2.0, 3.0, 0.0, 1.0, 3.1, 2.0,
            0.0, 0.0, 1.0, 2.5, 3.0, 0.0, 0.0, 1.0,
        ]);
        amounts.extend([
            0.6, 2.0, 0.0, 0.0, 1.0, 0.7, 2.0, 0.0, 0.0, 1.0, 4.0, 4.35, 1.2,
        ]);
        (indices, amounts)
    }

    fn assert_market_bits(actual: &PreparedBinMarketCore, expected: &PreparedBinMarketCore) {
        assert_eq!(
            actual.encode_last_output().unwrap(),
            expected.encode_last_output().unwrap()
        );
        for i in 0..actual.market.num_offers as u32 {
            assert_eq!(
                actual.market.offer_remaining(i).to_bits(),
                expected.market.offer_remaining(i).to_bits()
            );
        }
        let bits = |values: &[f64]| {
            values
                .iter()
                .map(|value| value.to_bits())
                .collect::<Vec<_>>()
        };
        assert_eq!(bits(&actual.market.budgets), bits(&expected.market.budgets));
        assert_eq!(
            bits(&actual.market.qty_group_rem),
            bits(&expected.market.qty_group_rem)
        );
        assert_eq!(
            bits(&actual.market.spend_group_rem),
            bits(&expected.market.spend_group_rem)
        );
        assert_eq!(
            actual.market.carried_present,
            expected.market.carried_present
        );
        assert_eq!(
            bits(&actual.market.carried_wanted),
            bits(&expected.market.carried_wanted)
        );
        assert_eq!(
            bits(&actual.market.carried_budget),
            bits(&expected.market.carried_budget)
        );
    }

    #[cfg(feature = "parallel")]
    fn independent_fair_regions(distinct_priorities: bool) -> (Vec<u32>, Vec<f64>) {
        fair_regions(distinct_priorities, false)
    }

    #[cfg(feature = "parallel")]
    fn fair_regions(distinct_priorities: bool, shared_seller: bool) -> (Vec<u32>, Vec<f64>) {
        const LANES: u32 = 3;
        const BUYERS: u32 = 4;
        const ACCOUNTS: u32 = LANES * (BUYERS + 1);
        let mut indices = vec![0; 22];
        indices[..5].copy_from_slice(&[
            HF_HAS_DEMAND_CURVE | HF_DEFER_WHOLE_ON_OVERDRAFT,
            ACCOUNTS,
            LANES,
            LANES * BUYERS,
            LANES,
        ]);
        indices[12] = NONE;
        indices.extend([0; LANES as usize]);
        indices.extend(0..LANES);
        let mut values = vec![25.75; ACCOUNTS as usize];
        values.extend(vec![0.0; ACCOUNTS as usize]);
        for lane in 0..LANES {
            let seller = if shared_seller { 0 } else { lane };
            indices.extend([seller, lane, 0, lane, 0, NONE, 0, lane]);
            values.extend([5.875, 1.125, 0.0, 0.0]);
        }
        // Dispatch in descending lane order while region indices are ascending.
        for lane in (0..LANES).rev() {
            for buyer in 0..BUYERS {
                indices.extend([
                    LANES + lane * BUYERS + buyer,
                    lane,
                    0,
                    lane,
                    1,
                    NONE,
                    lane,
                    NONE,
                    NONE,
                    NONE,
                    NONE,
                    0,
                    0,
                    0,
                    0,
                    OF_FAIR_SHARE | OF_WHOLE_UNITS,
                ]);
                values.extend([
                    3.125,
                    3.75,
                    0.0,
                    0.0,
                    if distinct_priorities {
                        lane as f64
                    } else {
                        0.0
                    },
                ]);
            }
        }
        indices.extend(0..LANES * BUYERS);
        indices.push(0);
        values.push(1.0);
        (indices, values)
    }

    #[cfg(feature = "parallel")]
    #[test]
    fn local_dispatch_keeps_zero_unit_leaders_and_all_fair_siblings_in_results() {
        let (indices, values) = independent_fair_regions(false);
        let mut compact = PreparedBinMarketCore::new(&indices, &values).unwrap();
        let mut all = PreparedBinMarketCore::new(&indices, &values).unwrap();
        all.scratch.unfiltered_phase_two = true;
        for market in [&mut compact, &mut all] {
            market
                .patch_orders(&[0, 4], &[0.0, 0.0], &[0.0, 0.0])
                .unwrap();
        }
        for qty in [1.0, 0.0, 3.25] {
            for market in [&mut compact, &mut all] {
                market
                    .patch_orders(&[1, 5], &[qty, qty], &[0.0, 0.0])
                    .unwrap();
                market.set_flags(HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES, false);
                market.settle_planning().unwrap();
            }
            assert_market_bits(&compact, &all);
            assert_eq!(compact.scratch.active_orders, [0, 4, 8]);
            assert_eq!(compact.settle_full(0).unwrap(), all.settle_full(0).unwrap());
            assert_market_bits(&compact, &all);
        }
    }

    #[cfg(feature = "parallel")]
    #[test]
    fn shared_seller_runs_fair_waves_without_region_heads_and_matches_serial_bits() {
        let (indices, values) = fair_regions(false, true);
        let mut prepared = PreparedBinMarketCore::new(&indices, &values).unwrap();
        assert_eq!(prepared.topology.lane_regions.as_ref().unwrap().count(), 1);
        let mut serial = PreparedBinMarketCore::new(&indices, &values).unwrap();
        serial.scratch.sequential_clearing = true;
        let kinds = [0; 12];
        for market in [&mut prepared, &mut serial] {
            market.set_trade_flow_kinds(&kinds, 1).unwrap();
            market.set_contract_pairs(&[3, 0, 0, NONE]).unwrap();
        }
        let flags = HF_HAS_DEMAND_CURVE
            | HF_DEFER_WHOLE_ON_OVERDRAFT
            | HF_TRACK_COUNTRY_BOOKS
            | HF_TRACK_TRADE_FLOWS
            | HF_TRACK_INTERNAL_DELIV;
        for market in [&mut prepared, &mut serial] {
            market.set_flags(HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES, false);
            market.settle_planning().unwrap();
            market.patch_offers(&[0, 2], &[4.5, 6.25]).unwrap();
            market.settle_planning().unwrap();
        }
        assert_market_bits(&prepared, &serial);
        assert!(prepared.market.trade_count > 0);
        // Run twice to also verify reused flow_summary buffers match serial output.
        for _ in 0..2 {
            assert_eq!(
                prepared.settle_full(flags).unwrap(),
                serial.settle_full(flags).unwrap()
            );
            assert_market_bits(&prepared, &serial);
            assert_eq!(
                prepared.trade_flow_summary(&kinds, 1).unwrap(),
                serial.trade_flow_summary(&kinds, 1).unwrap()
            );
            assert_eq!(prepared.contract_pair_flows(), serial.contract_pair_flows());
            prepared.patch_offers(&[0], &[4.75]).unwrap();
            serial.patch_offers(&[0], &[4.75]).unwrap();
        }
        if crate::pool().current_num_threads() > 1 {
            assert!(prepared.scratch.fair_wave_jobs > 0);
        } else {
            assert_eq!(prepared.scratch.fair_wave_jobs, 0);
        }
        assert_eq!(prepared.scratch.region_jobs, 0);
    }

    #[cfg(feature = "parallel")]
    #[test]
    fn connected_planning_skips_broad_patches_then_reuses_credit_checks() {
        let (indices, values) = fair_regions(false, true);
        let mut cached = PreparedBinMarketCore::new(&indices, &values).unwrap();
        let mut reference = PreparedBinMarketCore::new(&indices, &values).unwrap();
        reference.cache_disabled = true;
        let compact = HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES;
        for market in [&mut cached, &mut reference] {
            market.set_flags(compact, false);
            market.settle_planning().unwrap();
        }
        assert_market_bits(&cached, &reference);
        let before = cached.lane_cache.fair.hits;
        for market in [&mut cached, &mut reference] {
            market.patch_offers(&[0, 1], &[1.0, 3.75]).unwrap();
            market.settle_planning().unwrap();
        }
        assert_market_bits(&cached, &reference);
        assert_eq!(cached.lane_cache.fair.hits, before);
        for market in [&mut cached, &mut reference] {
            market.patch_offers(&[2], &[0.75]).unwrap();
            market.settle_planning().unwrap();
        }
        assert_market_bits(&cached, &reference);
        for market in [&mut cached, &mut reference] {
            market.set_flags(compact, true);
            market.patch_offers(&[0, 1, 2], &[6.0, 5.0, 4.0]).unwrap();
            market.settle_credit().unwrap();
        }
        assert_market_bits(&cached, &reference);
        let before = cached.lane_cache.fair.hits;
        for market in [&mut cached, &mut reference] {
            market.patch_credit(&[3], &[0.25]).unwrap();
            market.settle_credit().unwrap();
        }
        assert_market_bits(&cached, &reference);
        assert!(cached.lane_cache.fair.hits > before);
        assert_eq!(
            cached.settle_full(0).unwrap(),
            reference.settle_full(0).unwrap()
        );
    }

    #[cfg(feature = "parallel")]
    #[test]
    fn cached_fair_wave_skips_region_hits_and_preserves_market_bits() {
        let (indices, values) = independent_fair_regions(false);
        let mut parallel = PreparedBinMarketCore::new(&indices, &values).unwrap();
        let mut serial = PreparedBinMarketCore::new(&indices, &values).unwrap();
        serial.scratch.sequential_clearing = true;
        for market in [&mut parallel, &mut serial] {
            market.set_flags(HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES, false);
            market.settle_planning().unwrap();
        }
        assert_market_bits(&parallel, &serial);
        let previous_jobs = parallel.scratch.fair_wave_jobs;

        // Patch the outside lanes so the middle region can still replay.
        for market in [&mut parallel, &mut serial] {
            market.patch_offers(&[0, 2], &[4.5, 6.25]).unwrap();
            market.settle_planning().unwrap();
            assert!(market.lane_cache.hits[1]);
        }
        assert_market_bits(&parallel, &serial);
        assert_eq!(parallel.market.region_trades, serial.market.region_trades);
        if crate::pool().current_num_threads() > 1 {
            assert!(previous_jobs >= 3);
            assert!(parallel.scratch.fair_wave_jobs >= previous_jobs + 2);
        }
    }

    #[cfg(feature = "parallel")]
    #[test]
    fn independent_region_plans_keep_tracked_output_and_flow_bytes() {
        let (indices, values) = independent_fair_regions(true);
        let mut parallel = PreparedBinMarketCore::new(&indices, &values).unwrap();
        let mut serial = PreparedBinMarketCore::new(&indices, &values).unwrap();
        serial.scratch.sequential_clearing = true;
        let kinds = [0; 12];
        for market in [&mut parallel, &mut serial] {
            market.set_trade_flow_kinds(&kinds, 1).unwrap();
            market.set_contract_pairs(&[3, 0, 0, NONE]).unwrap();
        }
        let flags = HF_HAS_DEMAND_CURVE
            | HF_DEFER_WHOLE_ON_OVERDRAFT
            | HF_TRACK_COUNTRY_BOOKS
            | HF_TRACK_TRADE_FLOWS
            | HF_TRACK_INTERNAL_DELIV;
        assert_eq!(
            parallel.settle_full(flags).unwrap(),
            serial.settle_full(flags).unwrap()
        );
        assert_market_bits(&parallel, &serial);
        assert_eq!(
            parallel.trade_flow_summary(&kinds, 1).unwrap(),
            serial.trade_flow_summary(&kinds, 1).unwrap()
        );
        assert_eq!(parallel.contract_pair_flows(), serial.contract_pair_flows());
        if crate::pool().current_num_threads() > 1 {
            assert_eq!(parallel.scratch.region_jobs, 3);
        }
    }

    #[test]
    fn lane_replay_matches_uncached_planning_credit_store_and_preview() {
        let (indices, amounts) = lane_fixture();
        let mut cached = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        let mut uncached = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        uncached.cache_disabled = true;
        let compact = HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES;

        for market in [&mut cached, &mut uncached] {
            market.set_flags(compact, false);
            market.settle_planning().unwrap();
        }
        assert_market_bits(&cached, &uncached);
        for market in [&mut cached, &mut uncached] {
            market.patch_offers(&[1], &[2.5]).unwrap();
            market.patch_orders(&[0], &[3.5], &[0.0]).unwrap();
            market.settle_planning().unwrap();
        }
        assert_eq!(cached.lane_cache.hits, [false, true, true]);
        assert_market_bits(&cached, &uncached);
        for market in [&mut cached, &mut uncached] {
            market.patch_credit(&[6], &[2.0]).unwrap();
            market.patch_qty_groups(&[0], &[4.7]).unwrap();
            market.patch_spend_groups(&[0], &[5.75]).unwrap();
            market.settle_credit().unwrap();
        }
        assert_eq!(cached.lane_cache.hits, [true, false, true]);
        assert_market_bits(&cached, &uncached);
        for market in [&mut cached, &mut uncached] {
            market.set_flags(compact, true);
            market.settle_store(false).unwrap();
        }
        assert_eq!(cached.lane_cache.hits, [true, true, false]);
        assert_market_bits(&cached, &uncached);
        for market in [&mut cached, &mut uncached] {
            let mut opening = market.cash_open.clone();
            opening[3] = 1.4;
            market.patch_cash(&opening).unwrap();
            market.settle_compact_preview(true).unwrap();
        }
        assert_eq!(cached.lane_cache.hits, [false, true, false]);
        assert_market_bits(&cached, &uncached);
        for market in [&mut cached, &mut uncached] {
            market.settle_compact_preview(true).unwrap();
        }
        assert_market_bits(&cached, &uncached);
        assert_eq!(
            cached.wide_seeded_fills(&[1]),
            uncached.wide_seeded_fills(&[1])
        );
        assert_eq!(
            cached.settle_full(0).unwrap(),
            uncached.settle_full(0).unwrap()
        );
    }

    #[test]
    fn fair_whole_replay_keeps_fractional_refunds_and_skips_pristine_keys() {
        let (mut indices, amounts) = lane_fixture();
        let order_start = 22 + 4 * 2 + 5 * 8;
        for order in [2, 3, 5, 6] {
            indices[order_start + order * 16 + 15] |= OF_WHOLE_UNITS;
        }
        let mut cached = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        let mut uncached = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        uncached.cache_disabled = true;
        let compact = HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES;
        for market in [&mut cached, &mut uncached] {
            market.set_flags(compact, true);
            market.settle_store(false).unwrap();
            assert!(market.market.fills.iter().any(|fill| {
                fill.reserved_units.is_finite() && fill.units < fill.reserved_units
            }));
        }
        assert_market_bits(&cached, &uncached);

        for (price_credit, offer_units, whole, seeded) in [
            (0.0, 3.875, true, true),
            (0.5, 3.875, true, false),
            (0.0, 3.875, false, false),
            (0.0, 3.875, true, true),
            (0.0, 3.5, true, false),
        ] {
            for market in [&mut cached, &mut uncached] {
                market.patch_offers(&[4], &[offer_units]).unwrap();
                market.patch_credit(&[6], &[price_credit]).unwrap();
                market.set_flags(compact, whole);
                market.settle_store(seeded).unwrap();
            }
            assert_market_bits(&cached, &uncached);
            assert_eq!(
                cached.wide_seeded_fills(&[1]),
                uncached.wide_seeded_fills(&[1])
            );
        }
        assert!(cached.lane_cache.fair.generation_hits >= 2);
    }

    #[test]
    fn fair_replay_matches_live_balances_through_slack_tight_and_credit_patches() {
        let (mut indices, amounts) = lane_fixture();
        let order_start = 22 + 4 * 2 + 5 * 8;
        indices[order_start + 2 * 16] = 2; // The buyer also trades in lane 0.
        indices[order_start + 4 * 16] = 4; // A fair seller buys in a later lane.
        let mut cached = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        let mut uncached = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        uncached.cache_disabled = true;
        for market in [&mut cached, &mut uncached] {
            market.set_flags(HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES, false);
            market.settle_planning().unwrap();
            let mut opening = market.cash_open.clone();
            opening[4] = 0.1234567890123456;
            opening[5] = 1.234567890123456;
            market.patch_cash(&opening).unwrap();
            market.settle_planning().unwrap();
        }
        assert_eq!(cached.lane_cache.fair.hits, 1);
        assert_market_bits(&cached, &uncached);
        for market in [&mut cached, &mut uncached] {
            market.patch_orders(&[0], &[0.5], &[1.0]).unwrap();
            market.settle_credit().unwrap();
        }
        assert_eq!(cached.lane_cache.fair.hits, 2);
        assert_market_bits(&cached, &uncached);
        let mut opening = cached.cash_open.clone();
        opening[2] = 1.375;
        for credit in [0.0, 0.25, 4.0, 0.0] {
            for market in [&mut cached, &mut uncached] {
                market.patch_cash(&opening).unwrap();
                market.patch_credit(&[2], &[credit]).unwrap();
                market.settle_credit().unwrap();
            }
            assert_market_bits(&cached, &uncached);
        }
        assert_eq!(cached.lane_cache.fair.hits, 2);
    }

    #[test]
    fn deferred_state_freight_preserves_zero_unit_priority_boundaries() {
        let (mut indices, amounts) = lane_fixture();
        indices[22 + 8 + 5] = 0;
        indices[22 + 8 + 8 + 5] = 1;
        for delay_freight in [false, true] {
            let mut filtered = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
            let mut unfiltered = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
            for market in [&mut filtered, &mut unfiltered] {
                let state = &mut market.market;
                state.freight_comm = 0;
                state.has_demand_curve = false;
                state.order_lane.fill(0);
                state.order_comm.fill(0);
                state.order_book.fill(0);
                state.order_elig_set.fill(NONE);
                state.order_qty_group.fill(NONE);
                state.order_spend_group.fill(NONE);
                state.order_spill_len.fill(0);
                state.order_fb_len.fill(0);
                state
                    .order_units
                    .copy_from_slice(&[0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.25]);
                state
                    .order_priority
                    .copy_from_slice(&[3.0, 2.0, 2.0, 2.0, 1.5, 1.0, 0.0]);
                state
                    .order_state
                    .copy_from_slice(&[NONE, NONE, NONE, 0, NONE, 1, NONE]);
                state.order_flags.copy_from_slice(&[
                    0,
                    0,
                    0,
                    OF_STATE_FIRST_AFTER_HIGHER,
                    0,
                    OF_STATE_FIRST_AFTER_HIGHER,
                    OF_AFTER_MARKET,
                ]);
                state.sorted_orders.copy_from_slice(&[0, 1, 2, 3, 4, 5, 6]);
                state.market_first[state.order_acct[0] as usize] = delay_freight;
                market.cash_open.fill(20.0);
                market.whole_order_flags.clone_from(&state.order_flags);
                market.topology = state.build_topology();
                market.topology.lane_regions = Some(LaneRegions::new(state, &market.topology));
            }
            unfiltered.scratch.unfiltered_phase_two = true;
            assert_eq!(
                filtered.settle_full(0).unwrap(),
                unfiltered.settle_full(0).unwrap()
            );
            assert_market_bits(&filtered, &unfiltered);
            assert!(!filtered.scratch.active_orders.contains(&4));
            let local_fill = filtered
                .market
                .fills
                .iter()
                .find(|fill| fill.seller_state == 0)
                .unwrap();
            assert_eq!(local_fill.order_idx, 3);
            let expected = if delay_freight {
                1.25 * (1.0 - 1.0 / 1.25)
            } else {
                1.0
            };
            assert_eq!(local_fill.units.to_bits(), f64::to_bits(expected));
        }
    }

    #[test]
    fn seeded_store_output_matches_a_separate_spillover_preview() {
        let (mut indices, amounts) = lane_fixture();
        let first_order = 22 + 4 * 2 + 5 * 8;
        indices[first_order + 12] = 0; // Leave the wide fill for Phase 4.
        let mut store = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        let mut preview = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        store.set_flags(HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES, true);
        store.settle_store(false).unwrap();
        assert!(store.wide_seeded_fills(&[1]).is_empty());
        store.settle_store(true).unwrap();
        preview.settle_compact_preview(true).unwrap();
        assert_market_bits(&store, &preview);
        assert_eq!(
            store.read_compact_preview().unwrap(),
            preview.read_compact_preview().unwrap()
        );
        let fills = store.wide_seeded_fills(&[1]);
        assert!(!fills.is_empty());
        assert_eq!(fills, preview.wide_seeded_fills(&[1]));
    }

    #[test]
    fn local_curve_only_elides_supplier_sets_for_the_entire_price_level() {
        for split_price in [false, true] {
            let (mut indices, mut amounts) = lane_fixture();
            let second = 22 + 8 + 8;
            indices[second + 1] = 0;
            indices[second + 3] = 0;
            indices[second + 4] = 0;
            if split_price {
                amounts[25] = amounts[21];
            }
            let mut market = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
            let state = &mut market.market;
            state.has_pref_factors = true;
            state.pref_factor[1] = 1.25;
            state.order_units.fill(0.0);
            state.order_units[0] = 1.0;
            state.order_flags[0] = OF_HOME_COUNTRY_FIRST;
            state.order_fb_len[0] = 0;
            state.order_spill_len[0] = 0;
            market.whole_order_flags.clone_from(&state.order_flags);
            market.topology = state.build_topology();
            market.topology.lane_regions = Some(LaneRegions::new(state, &market.topology));

            market.settle_full(0).unwrap();
            let fills = &market.market.fills;
            assert_eq!(fills.len(), 2);
            for fill in fills {
                assert_ne!(fill.flags & FL_HOME_COUNTRY, 0);
                assert_eq!(fill.sup_set_idx != NONE, split_price);
            }
        }
    }

    #[test]
    fn local_empty_budget_still_takes_free_stock() {
        for (price, expected) in [(0.0, 1.25), (1.1, 0.0)] {
            let (indices, mut amounts) = lane_fixture();
            amounts[2] = 0.0;
            amounts[21] = price;
            let mut market = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
            let state = &mut market.market;
            state.order_units.fill(0.0);
            state.order_units[0] = 2.5;
            state.order_flags[0] = OF_HOME_COUNTRY_FIRST;
            state.order_fb_len[0] = 0;
            state.order_spill_len[0] = 0;
            market.whole_order_flags.clone_from(&state.order_flags);
            market.topology = state.build_topology();
            market.topology.lane_regions = Some(LaneRegions::new(state, &market.topology));
            market.settle_planning().unwrap();
            assert_eq!(market.market.order_deliv[0], expected);
            market.settle_full(0).unwrap();
            assert_eq!(market.market.order_deliv[0], expected);
            assert_eq!(market.market.cash[2], 0.0);
            if expected > 0.0 {
                assert!(market
                    .market
                    .fills
                    .iter()
                    .any(|f| f.flags & FL_HOME_COUNTRY != 0));
            }
        }
    }

    #[test]
    fn local_purchase_debits_in_supplier_order_even_at_one_price() {
        let (mut indices, mut amounts) = lane_fixture();
        let second = 22 + 8 + 8;
        indices[second + 1] = 0;
        indices[second + 3] = 0;
        indices[second + 4] = 0;
        amounts[25] = amounts[21];
        let order = 22 + 4 * 2 + 5 * 8;
        indices[order + 9] = 0;
        indices[order + 10] = 0;
        let mut market = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        let state = &mut market.market;
        state.order_units.fill(0.0);
        state.order_units[0] = 2.5;
        state.order_flags[0] = OF_HOME_COUNTRY_FIRST;
        state.order_fb_len[0] = 0;
        state.order_spill_len[0] = 0;
        market.cash_open.fill(10.0);
        market.whole_order_flags.clone_from(&state.order_flags);
        market.topology = state.build_topology();
        market.topology.lane_regions = Some(LaneRegions::new(state, &market.topology));

        let ratio = 2.5_f64 / (1.25 + 3.25);
        let first = (ratio * 1.25) * 1.1;
        let second = (ratio * 3.25) * 1.1;
        let remaining = 10.0 - first - second;
        assert_ne!(remaining, 10.0 - 2.5 * 1.1);
        assert_eq!(market.market.offer_loc[0].0, market.market.offer_loc[1].0);
        assert_eq!(market.market.offer_loc[0].1, market.market.offer_loc[1].1);
        let mut baseline = None;
        let kinds = vec![0; market.market.num_orders];
        market.set_trade_flow_kinds(&kinds, 1).unwrap();
        for flags in [
            None,
            Some(0),
            Some(HF_TRACK_COUNTRY_BOOKS),
            Some(HF_TRACK_TRADE_FLOWS),
        ] {
            if let Some(flags) = flags {
                market.settle_full(flags).unwrap();
                if flags == HF_TRACK_TRADE_FLOWS {
                    let actual = market.market.trade_flow_summary(&kinds, 1).unwrap();
                    let expected = market.market.legacy_trade_flow_summary(&kinds, 1).unwrap();
                    assert_eq!(actual, expected);
                }
                assert!(market
                    .market
                    .fills
                    .iter()
                    .any(|f| f.flags & FL_HOME_COUNTRY != 0));
            } else {
                market.settle_planning().unwrap();
            }
            let amounts = market
                .market
                .offer_totals
                .iter()
                .flat_map(|t| [t.sold, t.revenue, t.delivered])
                .chain(
                    [
                        &market.market.order_deliv,
                        &market.market.order_cost,
                        &market.market.cash,
                    ]
                    .into_iter()
                    .flatten()
                    .copied(),
                )
                .map(|value| value.to_bits())
                .collect::<Vec<_>>();
            assert_eq!(baseline.get_or_insert_with(|| amounts.clone()), &amounts);
            assert_eq!(
                market.market.qty_group_rem[0].to_bits(),
                (4.0 - ratio * 1.25 - ratio * 3.25).to_bits()
            );
            assert_eq!(
                market.market.spend_group_rem[0].to_bits(),
                (4.35 - first - second).to_bits()
            );
            assert_eq!(market.market.cash[2].to_bits(), remaining.to_bits());
            assert_eq!(market.market.budgets[2].to_bits(), remaining.to_bits());
            assert_eq!(market.market.cash[0].to_bits(), (10.0 + first).to_bits());
            assert_eq!(market.market.cash[1].to_bits(), (10.0 + second).to_bits());
        }
    }

    #[test]
    fn local_cursor_keeps_a_live_seller_skipped_by_its_own_buyer() {
        let (mut indices, amounts) = lane_fixture();
        // Both offers in the same home book, at different prices.
        let second = 22 + 8 + 8;
        indices[second + 1] = 0;
        indices[second + 3] = 0;
        indices[second + 4] = 0;
        for curve in [false, true] {
            let mut cached = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
            let mut uncached = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
            uncached.scratch.local_curve.disable_exhaustion_cache = true;
            for market in [&mut cached, &mut uncached] {
                let state = &mut market.market;
                state.has_demand_curve = curve;
                state.order_acct[0] = state.offer_acct[1];
                state.order_units.fill(0.0);
                for order in 0..2 {
                    state.order_lane[order] = 0;
                    state.order_book[order] = 0;
                    state.order_country[order] = 0;
                    state.order_flags[order] = OF_HOME_COUNTRY_FIRST;
                    state.order_units[order] = 1.0;
                    state.order_fb_len[order] = 0;
                    state.order_spill_len[order] = 0;
                }
                market.cash_open.fill(10.0);
                market.whole_order_flags.clone_from(&state.order_flags);
                market.topology = state.build_topology();
                market.topology.lane_regions = Some(LaneRegions::new(state, &market.topology));
            }
            // Force the reference through individual seller lookups on
            // every patch instead of using positions in the shared level.
            for book in uncached.topology.home_by_country.values_mut() {
                for group in &mut book.curve_groups {
                    for seller in &mut group.sellers {
                        seller.position = NONE;
                    }
                }
            }
            for cheap in [0.0, 1.0] {
                for market in [&mut cached, &mut uncached] {
                    market.patch_offers(&[0, 1], &[cheap, 2.0]).unwrap();
                }
                assert_eq!(
                    cached.settle_full(0).unwrap(),
                    uncached.settle_full(0).unwrap()
                );
                assert_market_bits(&cached, &uncached);
                // Ordinary clearing may fill the first buyer later. Only the
                // home-country phase excludes stock held by that buyer.
                let home_units = |order| {
                    cached
                        .market
                        .fills
                        .iter()
                        .filter(|f| f.order_idx == order && f.flags & FL_HOME_COUNTRY != 0)
                        .map(|f| f.units)
                        .sum::<f64>()
                };
                assert_eq!(home_units(0), cheap);
                assert_eq!(home_units(1), 1.0);
            }
        }
    }

    #[test]
    fn exhausted_home_and_fallback_books_match_uncached_passes() {
        let (indices, amounts) = lane_fixture();
        let mut cached = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        let mut uncached = PreparedBinMarketCore::new(&indices, &amounts).unwrap();
        uncached.scratch.local_curve.disable_exhaustion_cache = true;
        for market in [&mut cached, &mut uncached] {
            let state = &mut market.market;
            for order in 0..2 {
                state.order_lane[order] = 0;
                state.order_book[order] = 0;
                state.order_country[order] = 0;
                state.order_flags[order] |= OF_HOME_COUNTRY_FIRST;
                state.order_fb_start[order] = 0;
                state.order_fb_len[order] = 1;
            }
            market.whole_order_flags.clone_from(&state.order_flags);
            market.topology = state.build_topology();
            market.topology.lane_regions = Some(LaneRegions::new(state, &market.topology));
            market.patch_offers(&[0, 1], &[0.0, 0.0]).unwrap();
        }
        assert_eq!(
            cached.settle_full(0).unwrap(),
            uncached.settle_full(0).unwrap()
        );
        assert_eq!(cached.scratch.local_curve.first_live_level.len(), 2);
        assert_market_bits(&cached, &uncached);
        for market in [&mut cached, &mut uncached] {
            market.patch_offers(&[0, 1], &[1.0, 2.0]).unwrap();
        }
        assert_eq!(
            cached.settle_full(0).unwrap(),
            uncached.settle_full(0).unwrap()
        );
        assert_market_bits(&cached, &uncached);
    }

    fn value(bytes: &[u8], index: usize) -> f64 {
        let start = 64 + index * 8;
        f64::from_le_bytes(bytes[start..start + 8].try_into().unwrap())
    }

    #[test]
    fn prepared_matches_stateless_across_patches_and_passes() {
        let (mut u32s, mut f64s) = fixture();
        let mut prepared = PreparedBinMarketCore::new(&u32s, &f64s).unwrap();
        assert_eq!(
            prepared.settle_full(0).unwrap(),
            settle_producer_market_bin_core(&u32s, &f64s).unwrap()
        );

        prepared.patch_offers(&[0], &[3.0]).unwrap();
        prepared.patch_orders(&[0], &[1.5], &[0.0]).unwrap();
        prepared.patch_cash(&[0.0, 5.0]).unwrap();
        prepared.patch_credit(&[1], &[2.0]).unwrap();
        prepared.patch_qty_groups(&[], &[]).unwrap();
        prepared.patch_spend_groups(&[], &[]).unwrap();
        prepared.patch_spillover(&[]).unwrap();
        f64s[4] = 3.0;
        f64s[8] = 1.5;
        f64s[1] = 5.0;
        f64s[3] = 2.0;

        let compact_flags = HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES;
        u32s[0] = compact_flags;
        u32s[47] &= !OF_WHOLE_UNITS;
        prepared.set_flags(compact_flags, false);
        let planning = prepared.settle_planning().unwrap();
        let plain = settle_producer_market_bin_core(&u32s, &f64s).unwrap();
        assert_eq!(u32::from_le_bytes(plain[12..16].try_into().unwrap()), 0);
        assert_eq!(u32::from_le_bytes(plain[16..20].try_into().unwrap()), 0);
        assert_eq!(
            planning.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            [
                value(&plain, 0),
                value(&plain, 1),
                value(&plain, 7),
                value(&plain, 8)
            ]
            .iter()
            .map(|v| v.to_bits())
            .collect::<Vec<_>>()
        );

        u32s[47] |= OF_WHOLE_UNITS;
        prepared.set_flags(compact_flags, true);
        let credit = prepared.settle_credit().unwrap();
        let plain = settle_producer_market_bin_core(&u32s, &f64s).unwrap();
        assert_eq!(
            credit.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            [value(&plain, 0), value(&plain, 1)]
                .iter()
                .map(|v| v.to_bits())
                .collect::<Vec<_>>()
        );
        let store = prepared.settle_store(false).unwrap();
        assert_eq!(
            store.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            [value(&plain, 0), value(&plain, 1), value(&plain, 8)]
                .iter()
                .map(|v| v.to_bits())
                .collect::<Vec<_>>()
        );

        u32s[0] = 0;
        assert_eq!(
            prepared.settle_full(0).unwrap(),
            settle_producer_market_bin_core(&u32s, &f64s).unwrap()
        );
        assert_eq!(
            prepared.settle_full(0).unwrap(),
            settle_producer_market_bin_core(&u32s, &f64s).unwrap()
        );
    }

    #[test]
    fn sparse_pool_reset_matches_stateless_on_repeated_planning_passes() {
        let (mut u32s, mut f64s) = fixture();
        let compact = HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES;
        u32s[0] = compact;
        u32s[47] &= !OF_WHOLE_UNITS;
        let mut prepared = PreparedBinMarketCore::new(&u32s, &f64s).unwrap();
        prepared.set_flags(compact, false);
        for available in [4.0, 4.0, 0.0, 0.0, 3.0, 3.0] {
            prepared.patch_offers(&[0], &[available]).unwrap();
            f64s[4] = available;
            let actual = prepared.settle_planning().unwrap();
            let plain = settle_producer_market_bin_core(&u32s, &f64s).unwrap();
            let expected = [
                value(&plain, 0),
                value(&plain, 1),
                value(&plain, 7),
                value(&plain, 8),
            ];
            assert_eq!(
                actual.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
                expected.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
            );
        }
    }

    #[test]
    fn routed_buyers_drop_out_at_budget_and_price_limits() {
        let flags = HF_TRACK_TRADE_FLOWS;
        let mut u32s = vec![
            flags, 4, 3, 3, 1, 0, 0, 0, 0, 0, 0, 1, NONE, 0, 0, 3, 0, 0, 0, 0, 0, 0,
        ];
        u32s.extend([0, 0]);
        for offer in 0..3 {
            u32s.extend([0, 0, 0, 0, 0, NONE, 0, offer]);
        }
        for acct in 1..=3 {
            u32s.extend([
                acct,
                0,
                0,
                0,
                0,
                NONE,
                NONE,
                NONE,
                0,
                NONE,
                NONE,
                0,
                0,
                0,
                0,
                OF_FAIR_SHARE | OF_HAS_MAX_SPEND,
            ]);
        }
        u32s.extend([0, 1, 2]);
        u32s.extend([0, 3, 0, 1, 2]);
        let mut f64s = vec![0.0, 20.0, 20.0, 20.0, 0.0, 0.0, 0.0, 0.0];
        for price in [1.0, 2.0, 3.0] {
            f64s.extend([2.0, price, 0.0, 0.0]);
        }
        // The first buyer runs out of budget at level one. Only the
        // second can buy at level two. The third never has a budget.
        for (limit, budget) in [(3.0, 1.0), (2.0, 20.0), (3.0, 0.0)] {
            f64s.extend([4.0, limit, budget, 0.0, 1.0]);
        }
        f64s.push(0.0);
        let mut prepared = PreparedBinMarketCore::new(&u32s, &f64s).unwrap();
        let result = prepared.settle_full(flags).unwrap();
        assert_eq!(prepared.market.order_deliv, [1.0, 3.0, 0.0]);
        assert_eq!(
            prepared
                .market
                .offer_totals
                .iter()
                .map(|t| t.sold)
                .collect::<Vec<_>>(),
            [2.0, 2.0, 0.0]
        );
        assert_eq!(prepared.market.cash, [6.0, 19.0, 15.0, 20.0]);
        assert_eq!(prepared.settle_full(flags).unwrap(), result);
    }

    #[test]
    fn cached_routed_levels_preserve_pool_replay_and_cash() {
        let flags = HF_TRACK_TRADE_FLOWS | HF_TRACK_COUNTRY_BOOKS;
        for fair in [false, true] {
            let mut u32s = vec![
                flags, 4, 2, 6, 1, 0, 0, 0, 0, 0, 0, 2, NONE, 0, 0, 3, 0, 0, 0, 0, 0, 0,
            ];
            u32s.extend([0, 0]);
            for seller in 0..2 {
                u32s.extend([seller, 0, 0, 0, seller, NONE, 0, seller]);
            }
            for (i, elig) in [NONE, NONE, 0, 1, 1, 1].into_iter().enumerate() {
                let acct = 2 + i as u32 % 2;
                let flags = if fair && i < 2 { OF_FAIR_SHARE } else { 0 };
                u32s.extend([
                    acct, 0, 0, 0, acct, NONE, NONE, NONE, elig, NONE, NONE, 0, 0, 0, 0, flags,
                ]);
            }
            u32s.extend([0, 1, 2, 3, 4, 5]);
            u32s.extend([0, 2, 3, 0, 1, 0]);
            let mut f64s = vec![0.0, 0.0, 20.0, 20.0, 0.0, 0.0, 0.0, 0.0];
            f64s.extend([4.0, 2.0, 0.0, 0.0, 12.0, 2.0, 0.0, 0.0]);
            for units in [2.0, 2.0, 4.0, 1.0, 1.0, 1.0] {
                f64s.extend([units, 2.0, 0.0, 0.0, 1.0]);
            }
            f64s.push(0.0);
            let mut prepared = PreparedBinMarketCore::new(&u32s, &f64s).unwrap();
            let kinds = [0, 1, 0, 1, 0, 1];
            prepared.set_trade_flow_kinds(&kinds, 2).unwrap();
            prepared.set_contract_pairs(&[2, 0, 0, NONE]).unwrap();
            let result = prepared.settle_full(flags).unwrap();
            let market = &prepared.market;
            assert_eq!(market.order_deliv, [2.0, 2.0, 4.0, 1.0, 1.0, 0.0]);
            assert_eq!(
                market
                    .offer_totals
                    .iter()
                    .map(|t| t.sold)
                    .collect::<Vec<_>>(),
                [4.0, 6.0]
            );
            assert_eq!(market.cash, [8.0, 12.0, 6.0, 14.0]);
            assert_eq!(market.country_books[&(2, 0)].imports, 7.0);
            assert_eq!(market.country_books[&(3, 0)].imports, 3.0);
            assert_eq!(
                prepared.contract_pair_flows(),
                [2.0, 0.0, 0.0, NONE as f64, 2.5]
            );
            let bits = |values: Vec<f64>| values.into_iter().map(f64::to_bits).collect::<Vec<_>>();
            assert_eq!(
                bits(market.trade_flow_summary(&kinds, 2).unwrap()),
                bits(market.legacy_trade_flow_summary(&kinds, 2).unwrap()),
            );
            assert!(matches!(
                prepared.scratch.single.eligible_by_level.get(&(0, 0, 0)),
                Some(LevelEligibility::All)
            ));
            assert!(matches!(
                prepared.scratch.single.eligible_by_level.get(&(0, 0, 1)),
                Some(LevelEligibility::Subset(offers)) if offers == &[0],
            ));
            assert_eq!(prepared.settle_full(flags).unwrap(), result);
        }
    }

    #[test]
    fn routed_single_posts_to_cash_and_matches_fill_replay() {
        let (mut u32s, mut f64s) = fixture();
        let flags = HF_TRACK_TRADE_FLOWS | HF_TRACK_COUNTRY_BOOKS;
        u32s[0] = flags;
        u32s[11] = 1;
        u32s[15] = 1;
        u32s[40] = 0;
        u32s[47] = 0;
        u32s.extend([1, 0]);
        f64s[8] = 1.25;
        let mut prepared = PreparedBinMarketCore::new(&u32s, &f64s).unwrap();
        prepared.set_trade_flow_kinds(&[0], 1).unwrap();
        prepared.settle_full(flags).unwrap();
        assert_eq!(prepared.market.cash, [2.5, 17.5]);
        assert_eq!(
            prepared
                .market
                .offer_totals
                .iter()
                .map(|t| t.sold)
                .collect::<Vec<_>>(),
            [1.25]
        );
        assert_eq!(prepared.market.country_books[&(1, 0)].imports, 1.25);
        assert_eq!(
            prepared.market.trade_flow_summary(&[0], 1).unwrap(),
            prepared.market.legacy_trade_flow_summary(&[0], 1).unwrap()
        );
    }

    #[test]
    fn inline_trade_summary_matches_fill_replay_cases() {
        for case in 0..5 {
            let (mut u32s, mut f64s) = fixture();
            u32s[0] = HF_TRACK_TRADE_FLOWS;
            u32s[28] = 1;
            u32s[36] = 0;
            match case {
                1 => u32s[32] = 0,
                2 => f64s[5] = 0.0,
                3 => {
                    u32s[39] = 0;
                    u32s[47] |= OF_HAS_SUPPLIER_OFFER_ID;
                }
                4 => {
                    f64s[8] = 1.5;
                    u32s[47] |= OF_WHOLE_UNITS;
                }
                _ => {}
            }
            let mut prepared = PreparedBinMarketCore::new(&u32s, &f64s).unwrap();
            prepared.set_trade_flow_kinds(&[0], 1).unwrap();
            prepared.settle_full(HF_TRACK_TRADE_FLOWS).unwrap();
            let inline = prepared.market.trade_flow_summary(&[0], 1).unwrap();
            let replay = prepared.market.legacy_trade_flow_summary(&[0], 1).unwrap();
            assert_eq!(
                inline
                    .iter()
                    .map(|value| value.to_bits())
                    .collect::<Vec<_>>(),
                replay
                    .iter()
                    .map(|value| value.to_bits())
                    .collect::<Vec<_>>(),
                "case {case}"
            );
        }
    }

    fn split_after_market_fixture(
        flags: u32,
        after_market_flags: u32,
        order0_flags: u32,
        order0_units: f64,
        am_cash: f64,
        am_credit: f64,
    ) -> (Vec<u32>, Vec<f64>) {
        // 4 accounts: 0=seller0, 1=seller1, 2=buyer0, 3=after_market_buyer
        // 2 equal-priced offers on lane 0 (pooled), 2 countries
        // 2 orders: 0=regular, 1=zero-unit OF_AFTER_MARKET template
        let mut u32s = vec![
            flags, 4, 2, 2, 1, 2, 1, 1, 0, 0, 0, 0, NONE, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        u32s.extend([0, 0]); // lane_comm, lane_book
        u32s.extend([
            0, 0, 0, 0, 0, 0, 0, 0, // offer 0: acct 0, country 0
            1, 0, 0, 0, 1, 0, 0, 1, // offer 1: acct 1, country 1
        ]);
        u32s.extend([
            2, 0, 0, 0, 0, 0, 0, NONE, NONE, NONE, NONE, 0, 0, 0, 0, order0_flags,
            3, 0, 0, 0, 1, 0, 0, NONE, NONE, NONE, NONE, 0, 0, 0, 0, after_market_flags,
        ]);
        u32s.extend([0, 1]); // sorted_orders
        u32s.push(0); // elig_offsets
        let f64s = vec![
            // cash (4), credit (4)
            0.0, 0.0, 100.0, am_cash, 0.0, 0.0, 0.0, am_credit,
            // offers (2 * 4): avail, price, internal_price, pad
            10.0, 2.0, 0.0, 0.0, 10.0, 2.0, 0.0, 0.0,
            // orders (2 * 5): units, max_price, max_spend, contract_price, priority
            order0_units, 3.0, 0.0, 0.0, 1.0,
            0.0, 3.0, 0.0, 0.0, 0.0,
            // curve_sensitivity
            0.0,
        ];
        (u32s, f64s)
    }

    #[test]
    fn after_market_split_matches_stateless_bit_exact() {
        let flags = HF_TRACK_COUNTRY_BOOKS | HF_TRACK_TRADE_FLOWS | HF_TRACK_INTERNAL_DELIV;
        let cases = [
            // (name, am_flags, order0_flags, order0_units, am_cash, am_credit, patch_units, patch_spend)
            (
                "pooled_demand_step",
                OF_AFTER_MARKET | OF_HAS_DEMAND_STEP_POS | OF_HAS_MAX_SPEND,
                0,
                6.0,
                50.0,
                0.0,
                8.0,
                16.0,
            ),
            (
                "pooled_opening_books",
                OF_AFTER_MARKET | OF_HAS_MAX_SPEND,
                0,
                6.0,
                50.0,
                0.0,
                5.0,
                10.0,
            ),
            (
                "whole_refund_fallback",
                OF_AFTER_MARKET | OF_HAS_DEMAND_STEP_POS,
                OF_WHOLE_UNITS,
                5.5,
                50.0,
                0.0,
                4.0,
                0.0,
            ),
            (
                "credit_neg_fallback",
                OF_AFTER_MARKET | OF_HAS_DEMAND_STEP_POS,
                0,
                6.0,
                0.0,
                20.0,
                4.0,
                0.0,
            ),
            (
                "no_activation",
                OF_AFTER_MARKET | OF_HAS_DEMAND_STEP_POS,
                0,
                6.0,
                50.0,
                0.0,
                0.0,
                0.0,
            ),
        ];
        for (name, am_flags, order0_flags, order0_units, am_cash, am_credit, patch_u, patch_s) in
            cases
        {
            let (u32s, f64s) = split_after_market_fixture(
                flags,
                am_flags,
                order0_flags,
                order0_units,
                am_cash,
                am_credit,
            );
            let kinds = [0, 1];
            let mut split = PreparedBinMarketCore::new(&u32s, &f64s).unwrap();
            split.set_trade_flow_kinds(&kinds, 2).unwrap();
            let preview = split.settle_until_after_market(flags).unwrap();
            assert_eq!(preview.len(), 2, "{name}");
            // Verify read-only preview includes pooled sales without crediting seller cash yet
            let total_preview: f64 = preview.iter().sum();
            assert_eq!(total_preview, order0_units, "{name} preview total");
            assert_eq!(split.market.cash[0], 0.0, "{name} seller0 cash untouched");
            assert_eq!(split.market.cash[1], 0.0, "{name} seller1 cash untouched");
            if patch_u > 0.0 {
                split
                    .patch_after_market_orders(&[1], &[patch_u], &[patch_s])
                    .unwrap();
            }
            let split_bytes = split.finish_after_market().unwrap();
            let split_flow = split.trade_flow_summary(&kinds, 2).unwrap();

            let mut fresh = PreparedBinMarketCore::new(&u32s, &f64s).unwrap();
            fresh.set_trade_flow_kinds(&kinds, 2).unwrap();
            if patch_u > 0.0 {
                fresh.patch_orders(&[1], &[patch_u], &[patch_s]).unwrap();
            }
            let fresh_bytes = fresh.settle_full(flags).unwrap();
            let fresh_flow = fresh.trade_flow_summary(&kinds, 2).unwrap();

            assert_eq!(split_bytes, fresh_bytes, "{name} output bytes");
            assert_eq!(
                split_flow.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
                fresh_flow.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
                "{name} trade flow summary"
            );
        }
    }
}

impl PreparedBinMarketCore {
    pub fn new(u32s: &[u32], f64s: &[f64]) -> Result<PreparedBinMarketCore, String> {
        let mut market = parse_market(u32s, f64s)?;
        let mut topology = market.build_topology();
        let regions = LaneRegions::new(&market, &topology);
        market.fair_generations = FairGenerations::new(&market, &regions);
        topology.lane_regions = Some(regions);
        let cash_open = market.cash.clone();
        let credit_open = f64s[market.num_accounts..market.num_accounts * 2].to_vec();
        let qty_group_max = market.qty_group_rem.clone();
        let spend_group_max = market.spend_group_rem.clone();
        let spill_len = u32s[19] as usize;
        let spill_start = market.num_accounts * 2
            + market.num_offers * 4
            + market.num_orders * 5
            + qty_group_max.len()
            + spend_group_max.len();
        let spillover_units = f64s[spill_start..spill_start + spill_len].to_vec();
        let spill_idx_start = u32s.len() - u32s[20] as usize - spill_len;
        let spillover_order_idxs = u32s[spill_idx_start..spill_idx_start + spill_len].to_vec();
        let whole_order_flags = market.order_flags.clone();
        Ok(Self {
            market,
            topology,
            scratch: RunScratch::default(),
            cash_open,
            credit_open,
            qty_group_max,
            spend_group_max,
            spillover_order_idxs,
            spillover_units,
            whole_order_flags,
            whole_units_enabled: true,
            last_run_valid: false,
            state_changed: false,
            last_cache_mode: None,
            lane_cache: LaneCache::default(),
            split_state: None,
            #[cfg(test)]
            cache_disabled: false,
        })
    }

    pub fn set_flags(&mut self, hflags: u32, whole_units_enabled: bool) {
        self.market.tracked = (hflags & HF_TRACK_COUNTRY_BOOKS) != 0;
        self.market.track_internal = (hflags & HF_TRACK_INTERNAL_DELIV) != 0;
        self.market.omit_fills = (hflags & HF_OMIT_RECEIPT_FILLS) != 0;
        self.market.skip_prices = (hflags & HF_SKIP_PRICES) != 0;
        self.market.track_flows = (hflags & HF_TRACK_TRADE_FLOWS) != 0;
        self.market.record_compact_fallback = (hflags & HF_RECORD_COMPACT_FALLBACK) != 0;
        if self.whole_units_enabled != whole_units_enabled {
            self.whole_units_enabled = whole_units_enabled;
            for (current, &base) in self
                .market
                .order_flags
                .iter_mut()
                .zip(&self.whole_order_flags)
            {
                *current = if whole_units_enabled {
                    base
                } else {
                    base & !OF_WHOLE_UNITS
                };
            }
        }
    }

    pub fn set_trade_flow_kinds(
        &mut self,
        order_kinds: &[u32],
        kind_count: u32,
    ) -> Result<(), String> {
        if order_kinds.len() != self.market.num_orders
            || kind_count == 0
            || order_kinds.iter().any(|&kind| kind >= kind_count)
        {
            return Err("Invalid trade flow summary kinds".into());
        }
        self.market.order_kinds.clear();
        self.market.order_kinds.extend_from_slice(order_kinds);
        self.market.kind_count = kind_count as usize;
        Ok(())
    }

    pub fn set_contract_pairs(&mut self, pairs: &[u32]) -> Result<(), String> {
        if pairs.len() % 4 != 0 {
            return Err("Invalid contract pair rows".into());
        }
        self.split_state = None;
        self.state_changed = true;
        self.market.contract_buyer_mask.fill(false);
        self.market.contract_seller_mask.fill(false);
        self.market.contract_pair_index.clear();
        self.market.contract_pair_rows.clear();
        for row in pairs.chunks_exact(4) {
            let (buyer, seller, comm, state) = (row[0], row[1], row[2], row[3]);
            if buyer as usize >= self.market.num_accounts
                || seller as usize >= self.market.num_accounts
                || buyer == seller
            {
                return Err("Invalid contract account".into());
            }
            let key = (buyer, seller, comm, state);
            if self.market.contract_pair_index.contains_key(&key) {
                continue;
            }
            self.market.contract_buyer_mask[buyer as usize] = true;
            self.market.contract_seller_mask[seller as usize] = true;
            self.market
                .contract_pair_index
                .insert(key, self.market.contract_pair_rows.len());
            self.market.contract_pair_rows.push(ContractPairRow {
                buyer,
                seller,
                comm,
                state,
                units: 0.0,
            });
        }
        Ok(())
    }

    pub fn contract_pair_flows(&self) -> Vec<f64> {
        let mut out = Vec::with_capacity(self.market.contract_pair_rows.len() * 5);
        for row in &self.market.contract_pair_rows {
            out.extend([
                row.buyer as f64,
                row.seller as f64,
                row.comm as f64,
                row.state as f64,
                row.units,
            ]);
        }
        out
    }

    pub fn patch_offers(&mut self, idxs: &[u32], avail: &[f64]) -> Result<(), String> {
        if idxs.len() != avail.len() || idxs.iter().any(|&i| i as usize >= self.market.num_offers) {
            return Err("Invalid market patch".into());
        }
        self.split_state = None;
        for (&idx, &value) in idxs.iter().zip(avail) {
            let fi = idx as usize;
            if self.market.offer_avail_open[fi] != value {
                self.market.offer_avail_open[fi] = value;
                let (lane, level, _) = self.market.offer_loc[fi];
                let region =
                    self.topology.lane_regions.as_ref().unwrap().lane_region[lane as usize];
                self.lane_cache.invalidate(region);
                self.market
                    .fair_generations
                    .patch(FairResource::Lane, lane as usize);
                self.state_changed = true;
                self.market.lane_levels[lane as usize][level as usize]
                    .pool
                    .dirty = true;
            }
        }
        Ok(())
    }

    pub fn patch_orders(
        &mut self,
        idxs: &[u32],
        units: &[f64],
        max_spend: &[f64],
    ) -> Result<(), String> {
        if idxs.len() != units.len()
            || idxs.len() != max_spend.len()
            || idxs.iter().any(|&i| i as usize >= self.market.num_orders)
        {
            return Err("Invalid order patch".into());
        }
        self.split_state = None;
        let regions = self.topology.lane_regions.as_ref().unwrap();
        let mut changed = |order: usize| {
            self.lane_cache.invalidate(regions.order_region[order]);
            self.market
                .fair_generations
                .patch(FairResource::Order, order);
            self.state_changed = true;
        };
        patch_indexed(&mut self.market.order_units, idxs, units, &mut changed)?;
        patch_indexed(&mut self.market.order_max_spend, idxs, max_spend, changed)
    }

    pub fn patch_qty_groups(&mut self, idxs: &[u32], max_units: &[f64]) -> Result<(), String> {
        self.split_state = None;
        let regions = self.topology.lane_regions.as_ref().unwrap();
        patch_indexed(&mut self.qty_group_max, idxs, max_units, |group| {
            self.lane_cache.invalidate(regions.quantity_region[group]);
            self.market
                .fair_generations
                .patch(FairResource::Quantity, group);
            self.state_changed = true;
        })
    }

    pub fn patch_spend_groups(&mut self, idxs: &[u32], max_spend: &[f64]) -> Result<(), String> {
        self.split_state = None;
        let regions = self.topology.lane_regions.as_ref().unwrap();
        patch_indexed(&mut self.spend_group_max, idxs, max_spend, |group| {
            self.lane_cache.invalidate(regions.spend_region[group]);
            self.market
                .fair_generations
                .patch(FairResource::Spend, group);
            self.state_changed = true;
        })
    }

    pub fn patch_cash(&mut self, cash: &[f64]) -> Result<(), String> {
        if cash.len() != self.cash_open.len() {
            return Err("Invalid cash patch".into());
        }
        self.split_state = None;
        for (index, (before, &after)) in self.cash_open.iter_mut().zip(cash).enumerate() {
            if before.to_bits() != after.to_bits() {
                *before = after;
                self.market
                    .fair_generations
                    .patch(FairResource::Account, index);
                self.state_changed = true;
            }
        }
        Ok(())
    }

    pub fn patch_credit(&mut self, idxs: &[u32], credit: &[f64]) -> Result<(), String> {
        self.split_state = None;
        patch_indexed(&mut self.credit_open, idxs, credit, |account| {
            self.market
                .fair_generations
                .patch(FairResource::Account, account);
            self.state_changed = true
        })
    }

    pub fn patch_spillover(&mut self, units: &[f64]) -> Result<(), String> {
        if units.len() != self.spillover_units.len() {
            return Err("Invalid spillover patch".into());
        }
        self.split_state = None;
        self.state_changed |= self
            .spillover_units
            .iter()
            .zip(units)
            .any(|(before, after)| before.to_bits() != after.to_bits());
        self.spillover_units.copy_from_slice(units);
        Ok(())
    }

    pub fn settle_planning(&mut self) -> Result<Vec<f64>, String> {
        self.market.record_compact_fallback = false;
        self.run(true)?;
        let mut out = Vec::with_capacity(self.market.num_accounts + self.market.num_orders * 2);
        out.extend_from_slice(&self.market.cash);
        out.extend_from_slice(&self.market.order_deliv);
        out.extend_from_slice(&self.market.order_cost);
        Ok(out)
    }

    pub fn settle_credit(&mut self) -> Result<Vec<f64>, String> {
        self.settle_compact_credit(false)
    }

    pub fn settle_compact_credit(&mut self, seeded_fills: bool) -> Result<Vec<f64>, String> {
        self.market.record_compact_fallback = seeded_fills;
        self.run(true)?;
        Ok(self.market.cash.clone())
    }

    pub fn read_planning_outputs(&self) -> Result<Vec<f64>, String> {
        if !self.last_run_valid {
            return Err("No settled market output".into());
        }
        let mut out = Vec::with_capacity(self.market.num_accounts + self.market.num_orders * 2);
        out.extend_from_slice(&self.market.cash);
        out.extend_from_slice(&self.market.order_deliv);
        out.extend_from_slice(&self.market.order_cost);
        Ok(out)
    }

    pub fn settle_store(&mut self, record_compact_fallback: bool) -> Result<Vec<f64>, String> {
        self.market.record_compact_fallback = record_compact_fallback;
        self.run(true)?;
        let mut out = Vec::with_capacity(self.market.num_accounts + self.market.num_orders);
        out.extend_from_slice(&self.market.cash);
        out.extend_from_slice(&self.market.order_cost);
        Ok(out)
    }

    pub fn settle_full(&mut self, flags: u32) -> Result<Vec<u8>, String> {
        self.set_flags(flags | HF_RECORD_COMPACT_FALLBACK, true);
        self.run(false)?;
        Ok(self.market.encode_output())
    }

    fn after_market_order_needs_fallback(&self, oi: usize) -> bool {
        let m = &self.market;
        let of = m.order_flags[oi];
        let acct = m.order_acct[oi];
        let lane = m.order_lane[oi];
        let qg = m.order_qty_group[oi];
        let gidx = self.topology.order_fair_group[oi];
        if gidx != NONE
            && self.topology.fair_groups[gidx as usize]
                .orders
                .iter()
                .any(|&o| (m.order_flags[o as usize] & OF_AFTER_MARKET) == 0)
        {
            return true;
        }
        let triggers_p0 = m.own_sites_first
            && (of & (OF_HAS_SUPPLIER_OFFER_ID | OF_HAS_CONTRACT_PRICE)) == 0
            && qg == NONE
            && !m.market_first[acct as usize]
            && m.order_has_own_lane[oi]
            && m.own_by_lane[lane as usize]
                .get(&acct)
                .is_some_and(|v| !v.is_empty());
        let qg_deferred = qg != NONE && self.topology.deferred_reservation_qg[qg as usize];
        let triggers_p1 = m.is_state_first_comm(m.order_comm[oi])
            && m.order_state[oi] != NONE
            && (of & OF_STATE_FIRST_AFTER_HIGHER) == 0
            && !m.market_first[acct as usize]
            && !self.topology.is_outside_first(acct, lane)
            && !qg_deferred;
        let triggers_p1b = !self.topology.home_by_country.is_empty()
            && (of & OF_HOME_COUNTRY_FIRST) != 0
            && m.order_country[oi] != NONE
            && (of & (OF_HAS_SUPPLIER_OFFER_ID | OF_HAS_CONTRACT_PRICE)) == 0
            && !m.market_first[acct as usize]
            && !self.topology.is_outside_first(acct, lane)
            && !qg_deferred
            && self.topology.home_by_country.contains_key(&(lane, m.order_country[oi]));
        triggers_p0 || triggers_p1 || triggers_p1b
    }

    pub fn settle_until_after_market(&mut self, flags: u32) -> Result<Vec<f64>, String> {
        let full_flags = flags | HF_RECORD_COMPACT_FALLBACK;
        self.set_flags(full_flags, true);
        self.last_run_valid = false;
        self.last_cache_mode = None;
        self.split_state = None;
        self.market.reset(
            &self.cash_open,
            &self.credit_open,
            &self.qty_group_max,
            &self.spend_group_max,
        );
        self.market.fair_generations.begin(false);
        self.market.run_phases_0_to_4(
            &self.spillover_order_idxs,
            &self.spillover_units,
            &self.qty_group_max,
            &self.topology,
            &mut self.scratch,
        )?;
        let needs_fallback = self.topology.after_market_orders.iter().any(|&oi| {
            let oi = oi as usize;
            self.market.order_units[oi] > 0.0 && self.after_market_order_needs_fallback(oi)
        });
        self.split_state = Some(SplitState {
            flags: full_flags,
            needs_fallback,
            recompute_opening_books: false,
            activated_orders: Vec::new(),
        });
        self.state_changed = false;
        Ok(self.market.offer_delivered_preview())
    }

    pub fn patch_after_market_orders(
        &mut self,
        idxs: &[u32],
        units: &[f64],
        max_spend: &[f64],
    ) -> Result<(), String> {
        if idxs.len() != units.len()
            || idxs.len() != max_spend.len()
            || idxs.iter().any(|&i| {
                i as usize >= self.market.num_orders
                    || (self.market.order_flags[i as usize] & OF_AFTER_MARKET) == 0
            })
        {
            return Err("Invalid after-market order patch".into());
        }
        if self.split_state.is_none() {
            return Err("No pending split market settlement".into());
        }
        let regions = self.topology.lane_regions.as_ref().unwrap();
        let mut changed = |order: usize| {
            self.lane_cache.invalidate(regions.order_region[order]);
            self.market
                .fair_generations
                .patch(FairResource::Order, order);
            self.state_changed = true;
        };
        patch_indexed(&mut self.market.order_units, idxs, units, &mut changed)?;
        patch_indexed(&mut self.market.order_max_spend, idxs, max_spend, changed)?;
        let mut needs_fallback = false;
        let mut recompute_opening_books = false;
        for (&idx, &u) in idxs.iter().zip(units) {
            if u > 0.0 {
                let oi = idx as usize;
                if self.after_market_order_needs_fallback(oi) {
                    needs_fallback = true;
                }
                if (self.market.order_flags[oi] & OF_HAS_DEMAND_STEP_POS) == 0 {
                    recompute_opening_books = true;
                }
            }
        }
        let split = self.split_state.as_mut().unwrap();
        split.needs_fallback |= needs_fallback;
        split.recompute_opening_books |= recompute_opening_books;
        for (&idx, &u) in idxs.iter().zip(units) {
            if u > 0.0 {
                split.activated_orders.push(idx);
            }
        }
        Ok(())
    }

    pub fn finish_after_market(&mut self) -> Result<Vec<u8>, String> {
        let split = self
            .split_state
            .take()
            .ok_or_else(|| "No pending split market settlement".to_string())?;
        if split.needs_fallback {
            return self.settle_full(split.flags);
        }
        self.market.finish_phases_5_to_8(
            &self.spillover_order_idxs,
            &self.spillover_units,
            &self.qty_group_max,
            &self.cash_open,
            &self.credit_open,
            split.recompute_opening_books,
            &self.topology,
            &mut self.scratch,
        )?;
        let refund_on_residual = !self.market.whole_refunded_lanes.is_empty()
            && self.topology.after_market_orders.iter().any(|&oi| {
                let lane = self.market.order_lane[oi as usize];
                self.market.whole_refunded_lanes.contains(&lane)
            });
        let credit_neg_in_p5 = split.activated_orders.iter().any(|&oi| {
            let acct = self.market.order_acct[oi as usize] as usize;
            self.market.has_credit[acct] && self.market.cash[acct] < 0.0
        });
        if refund_on_residual || credit_neg_in_p5 {
            return self.settle_full(split.flags);
        }
        self.last_run_valid = true;
        self.state_changed = false;
        self.last_cache_mode = None;
        Ok(self.market.encode_output())
    }

    pub fn settle_compact_preview(&mut self, seeded_fills: bool) -> Result<Vec<f64>, String> {
        let flags = HF_OMIT_RECEIPT_FILLS
            | HF_SKIP_PRICES
            | if seeded_fills {
                HF_RECORD_COMPACT_FALLBACK
            } else {
                0
            };
        self.set_flags(flags, true);
        self.run(true)?;
        self.read_compact_preview()
    }

    pub fn read_compact_preview(&self) -> Result<Vec<f64>, String> {
        if !self.last_run_valid {
            return Err("No settled market output".into());
        }
        let market = &self.market;
        let mut out =
            Vec::with_capacity(market.num_accounts + market.num_offers + market.num_orders * 2);
        out.extend_from_slice(&market.cash);
        out.extend(market.offer_totals.iter().map(|t| t.delivered));
        out.extend_from_slice(&market.order_deliv);
        out.extend_from_slice(&market.order_cost);
        Ok(out)
    }

    pub fn encode_last_output(&self) -> Result<Vec<u8>, String> {
        if !self.last_run_valid {
            return Err("No settled market output".into());
        }
        Ok(self.market.encode_output())
    }

    pub fn trade_flow_summary(
        &self,
        order_kinds: &[u32],
        kind_count: u32,
    ) -> Result<Vec<f64>, String> {
        self.market
            .trade_flow_summary(order_kinds, kind_count as usize)
    }

    pub fn wide_seeded_fills(&self, wide_book_ids: &[u32]) -> Vec<f64> {
        let mut units = vec![0.0; self.market.num_orders];
        let mut costs = vec![0.0; self.market.num_orders];
        let mut seen = vec![false; self.market.num_orders];
        let mut ordered = Vec::new();
        for fill in &self.market.fills {
            let wide = if self.market.omit_fills {
                (fill.flags & FL_COMPACT_FALLBACK) != 0
            } else {
                fill.spill_book != NONE && wide_book_ids.contains(&fill.spill_book)
            };
            if !wide || (self.market.omit_fills && !(fill.units > 0.0)) {
                continue;
            }
            let index = fill.order_idx as usize;
            if !seen[index] {
                seen[index] = true;
                ordered.push(index);
            }
            units[index] += fill.units;
            costs[index] += fill.units * fill.unit_price;
        }
        let mut out = Vec::with_capacity(ordered.len() * 3);
        for index in ordered {
            out.extend([index as f64, units[index], costs[index]]);
        }
        out
    }
}
