use crate::demand_curve::{allocate_demand_curve, DemandCurveOffer};
use crate::electricity::{weighted_shares, GridLedger, GridPath, WeightedLimit};
use crate::fair_share::{cap_shared_shares, pro_rata_shares, SharedLimitEntry};
use crate::pool::ProducerSupplyPool;
use crate::types::*;
use crate::whole_purchases::{
    apply_fill_release, whole_unit_release, SupplyShare, WholePurchaseReservations,
};
use indexmap::IndexMap;
use rustc_hash::{FxHashMap, FxHashSet};

const DUST: f64 = 1e-12;
const GRID_EPS: f64 = 1e-10;

fn book_key(commodity: &str, book: &str) -> String {
    serde_json::to_string(&(commodity, book)).unwrap_or_else(|_| format!("[\"{}\",\"{}\"]", commodity, book))
}

fn non_negative(val: f64, label: &str) -> Result<f64, String> {
    if !val.is_finite() || val < 0.0 {
        return Err(format!("Invalid {}", label));
    }
    Ok(val)
}

fn is_country_book_commodity(commodity: &str) -> bool {
    matches!(
        commodity,
        "freight" | "construction_services" | "healthcare_services" | "real_estate_services"
    )
}

fn own_tier(offer: &ProducerOffer, order: &PurchaseOrder) -> u8 {
    if offer.state_id.is_some() && offer.state_id == order.state_id {
        0
    } else if offer.country_id.is_some() && offer.country_id == order.country_id {
        1
    } else {
        2
    }
}

fn compare_orders(a: &PurchaseOrder, b: &PurchaseOrder) -> std::cmp::Ordering {
    let pa = a.priority.unwrap_or(0.0);
    let pb = b.priority.unwrap_or(0.0);
    pb.partial_cmp(&pa)
        .unwrap_or(std::cmp::Ordering::Equal)
        .then_with(|| {
            let sa = a.supplier_offer_id.is_some() as u8;
            let sb = b.supplier_offer_id.is_some() as u8;
            sb.cmp(&sa)
        })
        .then_with(|| a.id.cmp(&b.id))
}

struct QuantityGroupState {
    remaining: f64,
}

struct SpendGroupState {
    remaining: f64,
}

struct PriceLevel {
    price: f64,
    pool: ProducerSupplyPool,
    offer_indices: Vec<usize>,
}

struct MarketCtx<'a> {
    input: &'a SettleProducerMarketInput,
    cash: FxHashMap<String, f64>,
    budgets: FxHashMap<String, f64>,
    credit: FxHashMap<String, f64>,
    remaining: Vec<f64>,
    offer_idx_by_id: FxHashMap<String, usize>,
    order_idx_by_id: FxHashMap<String, usize>,
    offer_results: Vec<OfferResult>,
    order_results: Vec<OrderResult>,
    order_spent: Vec<f64>,
    quantity_groups: FxHashMap<String, QuantityGroupState>,
    spend_groups: FxHashMap<String, SpendGroupState>,
    blocked: FxHashMap<String, FxHashSet<String>>,
    has_restrictions: bool,
    tracked: bool,
    skip_fills: bool,
    track_internal: bool,
    fills: Vec<ProducerFill>,
    trade_count: usize,
    prices: FxHashMap<(String, String), PriceRow>,
    internal_deliveries: FxHashMap<(String, String), InternalDelivery>,
    delivered_across: FxHashMap<(String, String, String), f64>,
    country_books: FxHashMap<(String, String), FundedCountryBookRow>,
    regional_books: FxHashMap<(String, String), FundedRegionalBookRow>,
    whole_purchases: WholePurchaseReservations,
    /// Book -> sorted price levels (ascending price)
    by_book: FxHashMap<(String, String), Vec<PriceLevel>>,
    /// Offer index -> (book_key_tuple, level_idx)
    offer_pool_loc: Vec<Option<((String, String), usize)>>,
    /// Deduplicated eligible offer sets table (indexed by offer_idx: usize) + per-order index into it
    eligible_sets_table: Vec<FxHashSet<usize>>,
    order_eligible_idx: Vec<Option<usize>>,
}

impl<'a> MarketCtx<'a> {
    #[inline]
    fn order_eligible_set(&self, oi: usize) -> Option<&FxHashSet<usize>> {
        self.order_eligible_idx[oi].map(|idx| &self.eligible_sets_table[idx])
    }

    fn may_trade(&self, buyer: &str, seller: &str, signed_agreement: bool) -> bool {
        if !self.has_restrictions || buyer == seller || signed_agreement {
            return true;
        }
        let b1 = self.blocked.get(buyer).map_or(false, |s| s.contains(seller));
        let b2 = self.blocked.get(seller).map_or(false, |s| s.contains(buyer));
        !b1 && !b2
    }

    fn group_budget(&self, order: &PurchaseOrder) -> f64 {
        match &order.spend_group {
            Some(sg) => self.spend_groups.get(&sg.id).map_or(0.0, |s| s.remaining),
            None => f64::MAX,
        }
    }

    fn spend_from_group(&mut self, order: &PurchaseOrder, amount: f64) {
        if let Some(sg) = &order.spend_group {
            if let Some(st) = self.spend_groups.get_mut(&sg.id) {
                st.remaining = (st.remaining - amount).max(0.0);
            }
        }
    }

    fn order_remaining_units(&self, order_idx: usize) -> f64 {
        let order = &self.input.orders[order_idx];
        let delivered = self.order_results[order_idx].delivered_units;
        let own_left = (order.units - delivered).max(0.0);
        match &order.quantity_group {
            Some(qg) => {
                let g_left = self.quantity_groups.get(&qg.id).map_or(0.0, |g| g.remaining);
                own_left.min(g_left).max(0.0)
            }
            None => own_left,
        }
    }

    fn order_remaining_budget(&self, order_idx: usize) -> f64 {
        let order = &self.input.orders[order_idx];
        let acct = *self.budgets.get(&order.account_id).unwrap_or(&0.0);
        let max_spend = match order.maximum_spend {
            Some(ms) => (ms - self.order_spent[order_idx]).max(0.0),
            None => f64::MAX,
        };
        let grp = self.group_budget(order);
        acct.min(max_spend).min(grp).max(0.0)
    }

    fn record_price(&mut self, commodity: &str, book: &str, units: f64, amount: f64) {
        if !(units > 0.0) {
            return;
        }
        // Fast path: avoid allocating Strings if price row already exists
        if let Some(entry) = self.prices.iter_mut().find(|((c, b), _)| c == commodity && b == book).map(|(_, v)| v) {
            entry.units += units;
            entry.value += amount;
            entry.unit_price = entry.value / entry.units;
            return;
        }
        let key = (commodity.to_string(), book.to_string());
        self.prices.insert(
            key,
            PriceRow {
                commodity: commodity.to_string(),
                book: book.to_string(),
                units,
                value: amount,
                unit_price: amount / units,
            },
        );
    }

    fn record_delivery_across(&mut self, offer: &ProducerOffer, order: &PurchaseOrder, units: f64) {
        if !self.tracked || !(units > 0.0) {
            return;
        }
        if let (Some(sc), Some(bc)) = (&offer.country_id, &order.country_id) {
            if sc != bc {
                let key = (sc.clone(), bc.clone(), order.commodity.clone());
                *self.delivered_across.entry(key).or_insert(0.0) += units;
            }
        }
    }

    fn record_internal_delivery(&mut self, offer_id: &str, order_id: &str, units: f64) {
        if !self.track_internal || !(units > 0.0) {
            return;
        }
        let key = (offer_id.to_string(), order_id.to_string());
        let entry = self
            .internal_deliveries
            .entry(key)
            .or_insert_with(|| InternalDelivery {
                offer_id: offer_id.to_string(),
                order_id: order_id.to_string(),
                units: 0.0,
            });
        entry.units += units;
    }

    fn offer_remaining(&self, offer_idx: usize) -> f64 {
        if let Some((ref bk, li)) = self.offer_pool_loc[offer_idx] {
            if let Some(levels) = self.by_book.get(bk) {
                return levels[li].pool.remaining_of(offer_idx);
            }
        }
        self.remaining[offer_idx]
    }

    fn execute_direct_trade(
        &mut self,
        order_idx: usize,
        offer_idx: usize,
        units: f64,
        unit_price: f64,
        own_tier_opt: Option<u8>,
        skip_outside_first: bool,
        seller_state: Option<String>,
        home_country: bool,
        spill_book: Option<String>,
    ) -> f64 {
        if !(units > DUST) {
            return 0.0;
        }
        let avail = self.offer_remaining(offer_idx);
        let actual = units.min(avail);
        if !(actual > DUST) {
            return 0.0;
        }
        self.remaining[offer_idx] = (avail - actual).max(0.0);
        if let Some((ref bk, li)) = self.offer_pool_loc[offer_idx] {
            if let Some(levels) = self.by_book.get_mut(bk) {
                levels[li].pool.take_offer(offer_idx, actual);
            }
        }

        let order = &self.input.orders[order_idx];
        let offer = &self.input.offers[offer_idx];
        let internal = order.account_id == offer.account_id;
        let amount = if internal { 0.0 } else { actual * unit_price };

        self.order_results[order_idx].delivered_units += actual;
        self.order_results[order_idx].cost += amount;
        self.offer_results[offer_idx].delivered_units += actual;

        if let Some(qg) = &order.quantity_group {
            if let Some(st) = self.quantity_groups.get_mut(&qg.id) {
                st.remaining = (st.remaining - actual).max(0.0);
            }
        }

        if internal {
            self.offer_results[offer_idx].internal_delivered_units += actual;
            if order.internal_accounting_site_id.is_some() {
                let iv = actual * offer.internal_unit_price.unwrap_or(0.0);
                if iv > 0.0 {
                    *self.offer_results[offer_idx].internal_value.get_or_insert(0.0) += iv;
                    *self.order_results[order_idx].internal_cost.get_or_insert(0.0) += iv;
                }
            }
            *self.order_results[order_idx]
                .internal_delivered_units
                .get_or_insert(0.0) += actual;
            self.record_internal_delivery(&offer.id, &order.id, actual);
        } else {
            self.offer_results[offer_idx].sold_units += actual;
            self.offer_results[offer_idx].revenue += amount;
            if let Some(b) = self.budgets.get_mut(&order.account_id) {
                *b = (*b - amount).max(0.0);
            }
            self.spend_from_group(order, amount);
            if let Some(c) = self.cash.get_mut(&order.account_id) {
                *c -= amount;
            }
            if let Some(c) = self.cash.get_mut(&offer.account_id) {
                *c += amount;
            }
            self.order_spent[order_idx] += amount;
            self.record_price(&order.commodity, &offer.book, actual, amount);
        }

        self.record_delivery_across(offer, order, actual);
        self.trade_count += 1;

        if !self.skip_fills || spill_book.is_some() || (!internal && order.whole_units.unwrap_or(false)) {
            let fill_idx = self.fills.len();
            self.fills.push(ProducerFill {
                grid: None,
                order_id: order.id.clone(),
                kind: if internal {
                    "internalTransfer".to_string()
                } else {
                    "sale".to_string()
                },
                unit_price: if internal { 0.0 } else { unit_price },
                units: actual,
                reserved_units: None,
                seller_country: offer.country_id.clone(),
                buyer_country: order.country_id.clone(),
                seller_state: seller_state.clone(),
                home_country: if home_country { Some(true) } else { None },
                spill_book,
                own_tier: own_tier_opt,
                skip_outside_first: if skip_outside_first { Some(true) } else { None },
                supplier_offer_ids: if internal
                    || ((home_country || seller_state.is_some())
                        && self.input.demand_curve.is_none())
                {
                    None
                } else {
                    Some(vec![offer.id.clone()])
                },
                supplier_set_index: None,
            });
            if !internal && order.whole_units.unwrap_or(false) {
                self.whole_purchases.record(
                    order,
                    order_idx,
                    fill_idx,
                    vec![SupplyShare {
                        offer_idx,
                        share: 1.0,
                    }],
                );
            }
        }
        actual
    }

    fn execute_pooled_trade(
        &mut self,
        order_idx: usize,
        bk: &(String, String),
        li: usize,
        units: f64,
        price: f64,
    ) -> f64 {
        if !(units > DUST) {
            return 0.0;
        }
        let taken = {
            let levels = match self.by_book.get_mut(bk) {
                Some(v) => v,
                None => return 0.0,
            };
            levels[li].pool.take(units)
        };
        if !(taken > DUST) {
            return 0.0;
        }
        let order = &self.input.orders[order_idx];
        let amount = taken * price;
        self.order_results[order_idx].delivered_units += taken;
        self.order_results[order_idx].cost += amount;
        if let Some(qg) = &order.quantity_group {
            if let Some(st) = self.quantity_groups.get_mut(&qg.id) {
                st.remaining = (st.remaining - taken).max(0.0);
            }
        }
        if let Some(b) = self.budgets.get_mut(&order.account_id) {
            *b = (*b - amount).max(0.0);
        }
        self.spend_from_group(order, amount);
        *self.cash.entry(order.account_id.clone()).or_insert(0.0) -= amount;
        self.order_spent[order_idx] += amount;
        self.record_price(&order.commodity, &order.book, taken, amount);

        // Determine if all offers in the pool share a single country
        let shares = self.by_book.get(bk).unwrap()[li].pool.supply_shares();
        let mut single_country: Option<Option<&str>> = None;
        for &(fi, share) in &shares {
            let offer = &self.input.offers[fi];
            if self.tracked {
                self.record_delivery_across(offer, order, taken * share);
            }
            let c = offer.country_id.as_deref();
            match single_country {
                None => single_country = Some(c),
                Some(prev) if prev == c => {}
                Some(_) => single_country = Some(None),
            }
        }
        let seller_country = single_country.flatten().map(|s| s.to_string());
        self.trade_count += shares.len();

        if !self.skip_fills || order.whole_units.unwrap_or(false) {
            let fill_idx = self.fills.len();
            self.fills.push(ProducerFill {
                grid: None,
                order_id: order.id.clone(),
                kind: "sale".to_string(),
                unit_price: price,
                units: taken,
                reserved_units: None,
                seller_country,
                buyer_country: order.country_id.clone(),
                seller_state: None,
                home_country: None,
                spill_book: None,
                own_tier: None,
                skip_outside_first: None,
                supplier_offer_ids: None,
                supplier_set_index: None,
            });
            if order.whole_units.unwrap_or(false) {
                let s_vec = shares
                    .into_iter()
                    .map(|(offer_idx, share)| SupplyShare { offer_idx, share })
                    .collect();
                self.whole_purchases.record(order, order_idx, fill_idx, s_vec);
            }
        }
        taken
    }

    fn country_book_row_mut(&mut self, country_id: &str, commodity: &str) -> &mut FundedCountryBookRow {
        let key = (country_id.to_string(), commodity.to_string());
        self.country_books.entry(key).or_insert_with(|| FundedCountryBookRow {
            country_id: country_id.to_string(),
            commodity: commodity.to_string(),
            supply: 0.0,
            demand: 0.0,
            imports: 0.0,
            exports: 0.0,
            requested: None,
            funded: None,
            filled: None,
            spillover_requested: None,
            supply_by: None,
            demand_by: None,
            requested_by: None,
            filled_by: None,
            carried_stock: None,
        })
    }
}

pub fn settle_producer_market(
    input: &SettleProducerMarketInput,
) -> Result<ProducerMarketResult, String> {
    // 1. Validate unique IDs & non-negative values
    let mut cash: FxHashMap<String, f64> = FxHashMap::default();
    let mut budgets: FxHashMap<String, f64> = FxHashMap::default();
    let mut credit: FxHashMap<String, f64> = FxHashMap::default();

    for acc in &input.accounts {
        if acc.id.is_empty() || cash.contains_key(&acc.id) {
            return Err("Duplicate or empty account id".to_string());
        }
        let c = non_negative(acc.cash, "account cash")?;
        cash.insert(acc.id.clone(), c);
        budgets.insert(acc.id.clone(), c);
    }

    if let Some(cr_map) = &input.credit {
        for (id, &val) in cr_map {
            let v = non_negative(val, "credit")?;
            credit.insert(id.clone(), v);
            if let Some(b) = budgets.get_mut(id) {
                *b += v;
            }
        }
    }

    let mut offer_idx_by_id: FxHashMap<String, usize> = FxHashMap::default();
    let mut remaining = Vec::with_capacity(input.offers.len());
    let mut offer_results = Vec::with_capacity(input.offers.len());

    for (idx, offer) in input.offers.iter().enumerate() {
        if offer.id.is_empty() || offer_idx_by_id.contains_key(&offer.id) {
            return Err("Duplicate or empty offer id".to_string());
        }
        if !cash.contains_key(&offer.account_id) {
            return Err(format!("Unknown offer account {}", offer.account_id));
        }
        non_negative(offer.units, "offer units")?;
        non_negative(offer.unit_price, "offer unitPrice")?;
        let deliverable = match offer.deliverable_units {
            Some(d) => non_negative(d, "offer deliverableUnits")?.min(offer.units),
            None => offer.units,
        };
        offer_idx_by_id.insert(offer.id.clone(), idx);
        remaining.push(deliverable);
        offer_results.push(OfferResult {
            id: offer.id.clone(),
            offered_units: offer.units,
            sold_units: 0.0,
            internal_delivered_units: 0.0,
            delivered_units: 0.0,
            revenue: 0.0,
            internal_value: None,
        });
    }

    let mut order_idx_by_id: FxHashMap<String, usize> = FxHashMap::default();
    let mut order_results = Vec::with_capacity(input.orders.len());
    let mut quantity_groups: FxHashMap<String, QuantityGroupState> = FxHashMap::default();
    let mut spend_groups: FxHashMap<String, SpendGroupState> = FxHashMap::default();
    let mut eligible_sets_table: Vec<FxHashSet<usize>> = input
        .eligible_offer_sets
        .as_ref()
        .map(|sets| {
            sets.iter()
                .map(|ids| {
                    ids.iter()
                        .filter_map(|id| offer_idx_by_id.get(id).copied())
                        .collect::<FxHashSet<usize>>()
                })
                .collect()
        })
        .unwrap_or_default();
    let mut order_eligible_idx: Vec<Option<usize>> = Vec::with_capacity(input.orders.len());

    for (idx, order) in input.orders.iter().enumerate() {
        if order.id.is_empty() || order_idx_by_id.contains_key(&order.id) {
            return Err("Duplicate or empty order id".to_string());
        }
        if !cash.contains_key(&order.account_id) {
            return Err(format!("Unknown order account {}", order.account_id));
        }
        non_negative(order.units, "order units")?;
        non_negative(order.maximum_unit_price, "order maximumUnitPrice")?;
        if let Some(ms) = order.maximum_spend {
            non_negative(ms, "order maximumSpend")?;
        }
        if let Some(cp) = order.contract_unit_price {
            if order.supplier_offer_id.is_none() {
                return Err("Contract price requires a named supplier".to_string());
            }
            non_negative(cp, "order contractUnitPrice")?;
            if cp > order.maximum_unit_price + DUST {
                return Err("Contract price exceeds buyer limit".to_string());
            }
        }
        if let Some(qg) = &order.quantity_group {
            non_negative(qg.maximum_units, "quantityGroup maximumUnits")?;
            quantity_groups.entry(qg.id.clone()).or_insert(QuantityGroupState {
                remaining: qg.maximum_units,
            });
        }
        if let Some(sg) = &order.spend_group {
            non_negative(sg.maximum_spend, "spendGroup maximumSpend")?;
            spend_groups.entry(sg.id.clone()).or_insert(SpendGroupState {
                remaining: sg.maximum_spend,
            });
        }
        order_idx_by_id.insert(order.id.clone(), idx);
        order_results.push(OrderResult {
            id: order.id.clone(),
            requested_units: order.units,
            delivered_units: 0.0,
            cost: 0.0,
            internal_cost: None,
            internal_delivered_units: None,
        });
        if let Some(set_idx) = order.eligible_set_index {
            order_eligible_idx.push(Some(set_idx));
        } else if let Some(ref ids) = order.eligible_offer_ids {
            let idx = eligible_sets_table.len();
            eligible_sets_table.push(
                ids.iter()
                    .filter_map(|id| offer_idx_by_id.get(id).copied())
                    .collect(),
            );
            order_eligible_idx.push(Some(idx));
        } else {
            order_eligible_idx.push(None);
        }
    }

    let mut blocked: FxHashMap<String, FxHashSet<String>> = FxHashMap::default();
    let mut has_restrictions = false;
    if let Some(pairs) = &input.blocked_account_pairs {
        for (acct, list) in pairs {
            if !list.is_empty() {
                has_restrictions = true;
                blocked.insert(acct.clone(), list.iter().cloned().collect());
            }
        }
    }

    let tracked = input.track_country_books.unwrap_or(false);
    let skip_fills = input.skip_trade_receipt_fills.unwrap_or(false);
    let track_internal = input.track_internal_deliveries.unwrap_or(false);

    // Build book -> sorted price levels
    let mut raw_levels: FxHashMap<(String, String), IndexMap<u64, Vec<usize>>> = FxHashMap::default();
    for (idx, offer) in input.offers.iter().enumerate() {
        if remaining[idx] <= 0.0 {
            continue;
        }
        let bk = (offer.commodity.clone(), offer.book.clone());
        let pkey = offer.unit_price.to_bits();
        raw_levels.entry(bk).or_default().entry(pkey).or_default().push(idx);
    }

    let mut by_book: FxHashMap<(String, String), Vec<PriceLevel>> = FxHashMap::default();
    let mut offer_pool_loc: Vec<Option<((String, String), usize)>> = vec![None; input.offers.len()];
    for (bk, pmap) in raw_levels {
        let mut levels: Vec<(f64, Vec<usize>)> = pmap
            .into_iter()
            .map(|(bits, idxs)| (f64::from_bits(bits), idxs))
            .collect();
        levels.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        let mut built = Vec::with_capacity(levels.len());
        for (lvl_idx, (price, idxs)) in levels.into_iter().enumerate() {
            let entries: Vec<(usize, f64)> = idxs.iter().map(|&i| (i, remaining[i])).collect();
            for &i in &idxs {
                offer_pool_loc[i] = Some((bk.clone(), lvl_idx));
            }
            built.push(PriceLevel {
                price,
                pool: ProducerSupplyPool::new(entries),
                offer_indices: idxs,
            });
        }
        by_book.insert(bk, built);
    }

    let mut ctx = MarketCtx {
        input,
        cash,
        budgets,
        credit,
        remaining,
        offer_idx_by_id,
        order_idx_by_id,
        offer_results,
        order_results,
        order_spent: vec![0.0; input.orders.len()],
        quantity_groups,
        spend_groups,
        blocked,
        has_restrictions,
        tracked,
        skip_fills,
        track_internal,
        fills: Vec::new(),
        trade_count: 0,
        prices: FxHashMap::default(),
        internal_deliveries: FxHashMap::default(),
        delivered_across: FxHashMap::default(),
        country_books: FxHashMap::default(),
        regional_books: FxHashMap::default(),
        whole_purchases: WholePurchaseReservations::new(),
        by_book,
        offer_pool_loc,
        eligible_sets_table,
        order_eligible_idx,
    };

    // Tracked country books: initial supply + demand + fundedDemandByCountry
    if ctx.tracked {
        for offer in &input.offers {
            if let Some(cid) = &offer.country_id {
                ctx.country_book_row_mut(cid, &offer.commodity).supply += offer.units;
            }
        }
        for order in &input.orders {
            if let Some(cid) = &order.country_id {
                if order.demand_step.unwrap_or(0.0) <= 0.0 {
                    ctx.country_book_row_mut(cid, &order.commodity).demand += order.units;
                }
            }
        }
        // fundedDemandByCountry
        let mut opening_budget = ctx.budgets.clone();
        let mut group_target: FxHashMap<String, f64> = FxHashMap::default();
        let mut group_asked: FxHashMap<String, f64> = FxHashMap::default();
        for order in &input.orders {
            if let Some(qg) = &order.quantity_group {
                group_target.insert(qg.id.clone(), qg.maximum_units);
                *group_asked.entry(qg.id.clone()).or_insert(0.0) += order.units;
            }
        }
        let mut group_counted: FxHashSet<String> = FxHashSet::default();
        let mut group_left = group_target.clone();
        let mut sorted_for_funded: Vec<usize> = (0..input.orders.len()).collect();
        sorted_for_funded.sort_by(|&a, &b| compare_orders(&input.orders[a], &input.orders[b]));
        for oi in sorted_for_funded {
            let order = &input.orders[oi];
            let cid = match &order.country_id {
                Some(c) => c,
                None => continue,
            };
            if order.demand_step.unwrap_or(0.0) > 0.0 {
                continue;
            }
            if let Some(qg) = &order.quantity_group {
                if group_counted.insert(qg.id.clone()) {
                    let req = group_target[&qg.id].min(group_asked[&qg.id]);
                    *ctx.country_book_row_mut(cid, &order.commodity)
                        .requested
                        .get_or_insert(0.0) += req;
                }
            } else {
                let row = ctx.country_book_row_mut(cid, &order.commodity);
                *row.requested.get_or_insert(0.0) += order.units;
                if let Some(sp_map) = &input.spillover_units_by_order {
                    if let Some(&sp) = sp_map.get(&order.id) {
                        let spilled = order.units.min(sp);
                        if spilled > 0.0 {
                            *row.spillover_requested.get_or_insert(0.0) += spilled;
                        }
                    }
                }
            }
            let price = order.contract_unit_price.unwrap_or(order.maximum_unit_price);
            let mut units = order.units;
            if let Some(qg) = &order.quantity_group {
                units = units.min(*group_left.get(&qg.id).unwrap_or(&0.0));
            }
            if price > 0.0 {
                if let Some(ms) = order.maximum_spend {
                    units = units.min(ms / price);
                }
                let acct_b = opening_budget.get(&order.account_id).copied().unwrap_or(0.0).max(0.0);
                units = units.min(acct_b / price);
            }
            units = units.max(0.0);
            *ctx.country_book_row_mut(cid, &order.commodity)
                .funded
                .get_or_insert(0.0) += units;
            if let Some(ref sid) = order.state_id {
                let rkey = (sid.clone(), order.commodity.clone());
                let rrow = ctx.regional_books.entry(rkey).or_insert_with(|| FundedRegionalBookRow {
                    state_id: sid.clone(),
                    commodity: order.commodity.clone(),
                    funded: 0.0,
                    filled: 0.0,
                });
                rrow.funded += units;
            }
            if price > 0.0 {
                if let Some(b) = opening_budget.get_mut(&order.account_id) {
                    *b -= units * price;
                }
            }
            if let Some(qg) = &order.quantity_group {
                if let Some(l) = group_left.get_mut(&qg.id) {
                    *l -= units;
                }
            }
        }
    }

    // Sort order indices in settlement order
    let mut sorted_order_indices: Vec<usize> = (0..input.orders.len()).collect();
    sorted_order_indices.sort_by(|&a, &b| compare_orders(&input.orders[a], &input.orders[b]));

    // Split regular vs afterMarket orders
    let mut regular_orders = Vec::new();
    let mut after_market_orders = Vec::new();
    for &idx in &sorted_order_indices {
        if input.orders[idx].after_market.unwrap_or(false) {
            after_market_orders.push(idx);
        } else {
            regular_orders.push(idx);
        }
    }

    // Optional enforced electricity grid
    let mut grid_ledger = match &input.electricity_network {
        Some(net) if net.mode == "enforced" => Some(GridLedger::new(net)?),
        _ => None,
    };
    let energy_offer_indices: Vec<usize> = input
        .offers
        .iter()
        .enumerate()
        .filter(|(_, o)| o.commodity == "energy")
        .map(|(i, _)| i)
        .collect();

    // Helper closure for electricity clearing
    let run_electricity = |ctx: &mut MarketCtx,
                           ledger: &mut GridLedger,
                           order_idxs: &[usize],
                           own_only: bool|
     -> Result<(), String> {
        let mut exhausted: FxHashSet<usize> = FxHashSet::default();
        let max_rounds = order_idxs.len() + energy_offer_indices.len() + input.electricity_network.as_ref().map_or(0, |n| n.links.len()) + 8;
        for _ in 0..max_rounds {
            struct Proposal {
                order_idx: usize,
                offer_idx: usize,
                path: GridPath,
                price: f64,
                wanted: f64,
            }
            let mut proposals: Vec<Proposal> = Vec::new();
            for &oi in order_idxs {
                let order = &ctx.input.orders[oi];
                if order.commodity != "energy" {
                    continue;
                }
                let target = ctx.order_remaining_units(oi);
                if !(target > GRID_EPS) {
                    continue;
                }
                let budget = ctx.order_remaining_budget(oi);
                let mut chosen: Option<Proposal> = None;
                for &fi in &energy_offer_indices {
                    if exhausted.contains(&fi) {
                        continue;
                    }
                    let offer = &ctx.input.offers[fi];
                    let avail = ctx.offer_remaining(fi);
                    if offer.book != order.book || !(avail > GRID_EPS) {
                        continue;
                    }
                    if let Some(ref elig) = ctx.order_eligible_set(oi) {
                        if !elig.contains(&fi) {
                            continue;
                        }
                    }
                    if let Some(ref sup) = order.supplier_offer_id {
                        if sup != &offer.id {
                            continue;
                        }
                    }
                    let internal = offer.account_id == order.account_id;
                    if own_only && (!internal || offer.sell_outside_first.unwrap_or(false)) {
                        continue;
                    }
                    let path = match ledger.path(
                        offer.country_id.as_deref(),
                        offer.state_id.as_deref(),
                        order.country_id.as_deref(),
                        order.state_id.as_deref(),
                    ) {
                        Some(p) => p,
                        None => continue,
                    };
                    let cap = ledger.capacity(&path);
                    if !(cap > GRID_EPS) {
                        continue;
                    }
                    let price = if internal {
                        0.0
                    } else {
                        order.contract_unit_price.unwrap_or(offer.unit_price / path.retention)
                    };
                    if price > order.maximum_unit_price + GRID_EPS || (price > 0.0 && !(budget > GRID_EPS)) {
                        continue;
                    }
                    let mut wanted = target.min(avail * path.retention).min(cap);
                    if price > 0.0 {
                        wanted = wanted.min(budget / price);
                    }
                    if !(wanted > GRID_EPS) {
                        continue;
                    }
                    let home = order.home_country_first.unwrap_or(false) && offer.country_id == order.country_id;
                    let better = match &chosen {
                        None => true,
                        Some(ch) => {
                            let ch_offer = &ctx.input.offers[ch.offer_idx];
                            let ch_internal = ch_offer.account_id == order.account_id;
                            let ch_home = order.home_country_first.unwrap_or(false) && ch_offer.country_id == order.country_id;
                            (internal && !ch_internal)
                                || (internal == ch_internal
                                    && ((home as u8) > (ch_home as u8)
                                        || (home == ch_home
                                            && (price < ch.price
                                                || (price == ch.price && offer.id < ch_offer.id)))))
                        }
                    };
                    if better {
                        chosen = Some(Proposal {
                            order_idx: oi,
                            offer_idx: fi,
                            path,
                            price,
                            wanted,
                        });
                    }
                }
                if let Some(p) = chosen {
                    proposals.push(p);
                }
            }
            if proposals.is_empty() {
                break;
            }
            let weights: Vec<f64> = proposals.iter().map(|p| p.wanted).collect();
            let mut limits: Vec<Vec<WeightedLimit>> = Vec::with_capacity(proposals.len());
            for p in &proposals {
                let order = &ctx.input.orders[p.order_idx];
                let offer = &ctx.input.offers[p.offer_idx];
                let mut rows = Vec::with_capacity(4 + p.path.edges.len());
                rows.push(WeightedLimit {
                    id: format!("offer:{}", offer.id),
                    coefficient: 1.0 / p.path.retention,
                    capacity: ctx.remaining[p.offer_idx],
                });
                for e in &p.path.edges {
                    rows.push(WeightedLimit {
                        id: format!("link:{}", e.id),
                        coefficient: e.retention_before / p.path.retention,
                        capacity: *ledger.remaining.get(&e.id).unwrap_or(&0.0),
                    });
                }
                rows.push(WeightedLimit {
                    id: format!("order:{}", order.id),
                    coefficient: 1.0,
                    capacity: ctx.order_remaining_units(p.order_idx),
                });
                rows.push(WeightedLimit {
                    id: format!("cash:{}", order.account_id),
                    coefficient: p.price,
                    capacity: *ctx.budgets.get(&order.account_id).unwrap_or(&0.0),
                });
                let order_cash_cap = match order.maximum_spend {
                    Some(ms) => (ms - ctx.order_spent[p.order_idx]).max(0.0),
                    None => f64::MAX,
                };
                rows.push(WeightedLimit {
                    id: format!("orderCash:{}", order.id),
                    coefficient: p.price,
                    capacity: order_cash_cap,
                });
                if let Some(sg) = &order.spend_group {
                    rows.push(WeightedLimit {
                        id: format!("spend:{}", sg.id),
                        coefficient: p.price,
                        capacity: ctx.group_budget(order),
                    });
                }
                if let Some(qg) = &order.quantity_group {
                    rows.push(WeightedLimit {
                        id: format!("quantity:{}", qg.id),
                        coefficient: 1.0,
                        capacity: ctx.quantity_groups.get(&qg.id).map_or(0.0, |g| g.remaining),
                    });
                }
                limits.push(rows);
            }
            let shares = weighted_shares(&weights, &limits)?;
            let mut moved = 0.0;
            for (i, p) in proposals.iter().enumerate() {
                let target = ctx.order_remaining_units(p.order_idx);
                let avail = ctx.remaining[p.offer_idx];
                let cap = ledger.capacity(&p.path);
                let budget = ctx.order_remaining_budget(p.order_idx);
                let mut units = shares[i].min(target).min(avail * p.path.retention).min(cap);
                if p.price > 0.0 {
                    units = units.min(budget / p.price);
                }
                if !(units > GRID_EPS) {
                    continue;
                }
                let dispatched = ledger.take(&p.path, units)?;
                let order = &ctx.input.orders[p.order_idx];
                let offer = &ctx.input.offers[p.offer_idx];
                let internal = order.account_id == offer.account_id;
                let amount = units * p.price;

                ctx.record_delivery_across(offer, order, units);
                ctx.remaining[p.offer_idx] = (ctx.remaining[p.offer_idx] - dispatched).max(0.0);
                ctx.order_results[p.order_idx].delivered_units += units;
                ctx.order_results[p.order_idx].cost += amount;
                ctx.offer_results[p.offer_idx].delivered_units += dispatched;
                if let Some(qg) = &order.quantity_group {
                    if let Some(st) = ctx.quantity_groups.get_mut(&qg.id) {
                        st.remaining = (st.remaining - units).max(0.0);
                    }
                }
                if internal {
                    ctx.offer_results[p.offer_idx].internal_delivered_units += dispatched;
                    ctx.record_internal_delivery(&offer.id, &order.id, units);
                } else {
                    ctx.offer_results[p.offer_idx].sold_units += dispatched;
                    ctx.offer_results[p.offer_idx].revenue += amount;
                    if let Some(b) = ctx.budgets.get_mut(&order.account_id) {
                        *b = (*b - amount).max(0.0);
                    }
                    ctx.spend_from_group(order, amount);
                    *ctx.cash.entry(order.account_id.clone()).or_insert(0.0) -= amount;
                    *ctx.cash.entry(offer.account_id.clone()).or_insert(0.0) += amount;
                    ctx.order_spent[p.order_idx] += amount;
                    ctx.record_price(&order.commodity, &order.book, units, amount);
                }
                if ctx.tracked {
                    if let (Some(sc), Some(bc)) = (&offer.country_id, &order.country_id) {
                        if sc != bc {
                            ctx.country_book_row_mut(sc, "energy").exports += dispatched - units;
                        }
                    }
                }
                ctx.trade_count += 1;
                let fill_idx = ctx.fills.len();
                ctx.fills.push(ProducerFill {
                    grid: Some(GridDeliveryReceipt {
                        offer_id: offer.id.clone(),
                        dispatched_units: dispatched,
                        path: p.path.edges.iter().map(|e| e.id.clone()).collect(),
                        reserved_dispatched_units: None,
                    }),
                    order_id: order.id.clone(),
                    kind: if internal {
                        "internalTransfer".to_string()
                    } else {
                        "sale".to_string()
                    },
                    unit_price: p.price,
                    units,
                    reserved_units: None,
                    seller_country: offer.country_id.clone(),
                    buyer_country: order.country_id.clone(),
                    seller_state: None,
                    home_country: None,
                    spill_book: None,
                    own_tier: None,
                    skip_outside_first: None,
                    supplier_offer_ids: None,
                    supplier_set_index: None,
                });
                if !internal && order.whole_units.unwrap_or(false) {
                    ctx.whole_purchases.record(
                        order,
                        p.order_idx,
                        fill_idx,
                        vec![SupplyShare {
                            offer_idx: p.offer_idx,
                            share: 1.0,
                        }],
                    );
                }
                moved += units;
                if ctx.remaining[p.offer_idx] <= GRID_EPS {
                    exhausted.insert(p.offer_idx);
                }
            }
            if !(moved > GRID_EPS) {
                break;
            }
        }
        Ok(())
    };

    // Stage 0: Named supplier contracts with priority >= own-sites-first reserve before own-sites-first
    let mut named_done = vec![false; input.orders.len()];
    if input.own_sites_first.unwrap_or(false) {
        for &oi in &regular_orders {
            let order = &input.orders[oi];
            if grid_ledger.is_some() && order.commodity == "energy" {
                continue;
            }
            if order.supplier_offer_id.is_some() && order.contract_unit_price.is_some() {
                clear_single_order(&mut ctx, oi);
                named_done[oi] = true;
            }
        }
    }

    // Stage 1: Own-sites-first pass (if enabled)
    let market_first_set: FxHashSet<&str> = input
        .market_first_accounts
        .as_ref()
        .map(|v| v.iter().map(|s| s.as_str()).collect())
        .unwrap_or_default();
    let mut outside_first_lanes: FxHashSet<(&str, &str, &str)> = FxHashSet::default();
    if input.own_sites_first.unwrap_or(false) {
        for offer in &input.offers {
            if offer.sell_outside_first.unwrap_or(false) {
                outside_first_lanes.insert((
                    offer.account_id.as_str(),
                    offer.commodity.as_str(),
                    offer.book.as_str(),
                ));
            }
        }
    }

    if input.own_sites_first.unwrap_or(false) {
        if let Some(ref mut ledger) = grid_ledger {
            run_electricity(&mut ctx, ledger, &regular_orders, true)?;
        }
        // Pre-index own offers by (account_id, commodity, book) in O(offers) so we never
        // scan books for accounts that have no own supply there.
        let mut own_offers_index: FxHashMap<(&str, &str, &str), (Vec<usize>, bool)> = FxHashMap::default();
        for (fi, offer) in input.offers.iter().enumerate() {
            let entry = own_offers_index
                .entry((offer.account_id.as_str(), offer.commodity.as_str(), offer.book.as_str()))
                .or_insert_with(|| (Vec::new(), false));
            if offer.sell_outside_first.unwrap_or(false) {
                entry.1 = true;
            } else {
                entry.0.push(fi);
            }
        }
        for tier in 0u8..=2 {
            for &oi in &regular_orders {
                if named_done[oi] {
                    continue;
                }
                let order = &input.orders[oi];
                if grid_ledger.is_some() && order.commodity == "energy" {
                    continue;
                }
                if order.supplier_offer_id.is_some()
                    || order.contract_unit_price.is_some()
                    || order.quantity_group.is_some()
                {
                    continue;
                }
                if market_first_set.contains(order.account_id.as_str()) {
                    continue;
                }
                let (own_list, has_outside_first) = match own_offers_index.get(&(
                    order.account_id.as_str(),
                    order.commodity.as_str(),
                    order.book.as_str(),
                )) {
                    Some((list, has_out)) if !list.is_empty() => (list, *has_out),
                    _ => continue,
                };
                let mut wanted = ctx.order_remaining_units(oi);
                if !(wanted > DUST) {
                    continue;
                }
                let mut own_matching = Vec::new();
                for &fi in own_list {
                    let offer = &input.offers[fi];
                    if own_tier(offer, order) != tier {
                        continue;
                    }
                    if let Some(ref elig) = ctx.order_eligible_set(oi) {
                        if !elig.contains(&fi) {
                            continue;
                        }
                    }
                    if ctx.offer_remaining(fi) > DUST {
                        own_matching.push(fi);
                    }
                }
                if !own_matching.is_empty() {
                    let moved = take_pro_rata_from_offers(
                        &mut ctx,
                        oi,
                        &own_matching,
                        wanted,
                        0.0,
                        Some(tier),
                        has_outside_first,
                        None,
                        false,
                        None,
                    );
                    wanted -= moved;
                    let _ = wanted;
                }
            }
        }
    }

    // Stage 1b: High-priority named supplier reservations (priority > 1) settle before
    // Stage 2b state-first freight and Stage 2c home-country-first. Reservations that stay
    // deferred protect their quantityGroup from Stage 2b/2c.
    let mut deferred_reservation_qg: FxHashSet<&str> = FxHashSet::default();
    for &oi in &regular_orders {
        if named_done[oi] {
            continue;
        }
        let order = &input.orders[oi];
        let Some(ref sup_id) = order.supplier_offer_id else {
            continue;
        };
        let is_own_sell_outside = input.own_sites_first.unwrap_or(false)
            && ctx.offer_idx_by_id.get(sup_id).is_some_and(|&fi| {
                let offer = &input.offers[fi];
                offer.account_id == order.account_id && offer.sell_outside_first.unwrap_or(false)
            });
        let can_run_stage1b = order.priority.unwrap_or(0.0) > 1.0
            && !(grid_ledger.is_some() && order.commodity == "energy")
            && !market_first_set.contains(order.account_id.as_str())
            && !is_own_sell_outside;
        if !can_run_stage1b {
            if let Some(ref qg) = order.quantity_group {
                deferred_reservation_qg.insert(qg.id.as_str());
            }
            continue;
        }
        clear_single_order(&mut ctx, oi);
        named_done[oi] = true;
    }

    // Stage 2: Enforced electricity clearing for regular orders
    if let Some(ref mut ledger) = grid_ledger {
        run_electricity(&mut ctx, ledger, &regular_orders, false)?;
    }

    // Stage 2b: State-first domestic-service pass (for orders without stateFirstAfterHigherPriority)
    for &oi in &regular_orders {
        if named_done[oi] {
            continue;
        }
        let order = &input.orders[oi];
        if !is_country_book_commodity(&order.commodity)
            || order.state_id.is_none()
            || order.state_first_after_higher_priority.unwrap_or(false)
            || order.supplier_offer_id.is_some()
        {
            continue;
        }
        if market_first_set.contains(order.account_id.as_str())
            || outside_first_lanes.contains(&(
                order.account_id.as_str(),
                order.commodity.as_str(),
                order.book.as_str(),
            ))
        {
            continue;
        }
        if let Some(ref qg) = order.quantity_group {
            if deferred_reservation_qg.contains(qg.id.as_str()) {
                continue;
            }
        }
        clear_local_filtered(&mut ctx, oi, true, false);
    }

    // Stage 2c: Home-country-first pass
    for &oi in &regular_orders {
        if named_done[oi] {
            continue;
        }
        let order = &input.orders[oi];
        if (grid_ledger.is_some() && order.commodity == "energy")
            || !order.home_country_first.unwrap_or(false)
            || order.country_id.is_none()
            || order.supplier_offer_id.is_some()
            || order.contract_unit_price.is_some()
        {
            continue;
        }
        if market_first_set.contains(order.account_id.as_str())
            || outside_first_lanes.contains(&(
                order.account_id.as_str(),
                order.commodity.as_str(),
                order.book.as_str(),
            ))
        {
            continue;
        }
        if let Some(ref qg) = order.quantity_group {
            if deferred_reservation_qg.contains(qg.id.as_str()) {
                continue;
            }
        }
        clear_local_filtered(&mut ctx, oi, false, true);
    }

    // Stage 3: Main clearing pass for regular orders (grouped fair-share + individual orders)
    // Market-first accounts (and accounts with sellOutsideFirst offers on the same lane when
    // ownSitesFirst is on) clear after outside buyers in the same priority tier.
    // Deferred state-first freight (stateFirstAfterHigherPriority) runs at the start of its own
    // priority tier, after all higher-priority tiers have cleared.
    let remaining_regular: Vec<usize> = regular_orders
        .iter()
        .copied()
        .filter(|&oi| !named_done[oi])
        .collect();
    clear_orders_slice(
        &mut ctx,
        &remaining_regular,
        grid_ledger.is_some(),
        &market_first_set,
        &outside_first_lanes,
    );

    // Stage 3c: Neighbouring spillBooks pass
    for &oi in &regular_orders {
        if named_done[oi] {
            continue;
        }
        let order = &input.orders[oi];
        if grid_ledger.is_some() && order.commodity == "energy" {
            continue;
        }
        let spill_books = match &order.spill_books {
            Some(sb) if !sb.is_empty() => sb,
            _ => continue,
        };
        for sb in spill_books {
            let mut wanted = ctx.order_remaining_units(oi);
            if !(wanted > DUST) {
                break;
            }
            let bk = (order.commodity.clone(), sb.clone());
            let level_count = ctx.by_book.get(&bk).map_or(0, |v| v.len());
            for li in 0..level_count {
                if !(wanted > DUST) {
                    break;
                }
                let price = ctx.by_book.get(&bk).unwrap()[li].price;
                if price > order.maximum_unit_price + DUST {
                    break;
                }
                let offer_idxs: Vec<usize> = ctx.by_book.get(&bk).unwrap()[li].offer_indices.clone();
                for fi in offer_idxs {
                    if !(wanted > DUST) {
                        break;
                    }
                    let offer = &input.offers[fi];
                    if order.country_id.is_some() && offer.country_id != order.country_id {
                        continue;
                    }
                    if !ctx.may_trade(&order.account_id, &offer.account_id, false) {
                        continue;
                    }
                    if let Some(ref elig) = ctx.order_eligible_set(oi) {
                        if !elig.contains(&fi) {
                            continue;
                        }
                    }
                    let avail = ctx.offer_remaining(fi);
                    if !(avail > DUST) {
                        continue;
                    }
                    let budget = ctx.order_remaining_budget(oi);
                    let max_by_budget = if price > 0.0 && offer.account_id != order.account_id {
                        budget / price
                    } else {
                        wanted
                    };
                    let take = wanted.min(avail).min(max_by_budget);
                    if !(take > DUST) {
                        continue;
                    }
                    let moved = ctx.execute_direct_trade(
                        oi,
                        fi,
                        take,
                        price,
                        None,
                        false,
                        None,
                        false,
                        Some(sb.clone()),
                    );
                    wanted -= moved;
                }
            }
        }
    }

    // Stage 4: Fallback offers pass (home=true, then home=false)
    for home in [true, false] {
        for &oi in &regular_orders {
            let order = &input.orders[oi];
            if grid_ledger.is_some() && order.commodity == "energy" {
                continue;
            }
            let fb_ids = match &order.fallback_offer_ids {
                Some(ids) if !ids.is_empty() => ids,
                _ => continue,
            };
            let mut wanted = ctx.order_remaining_units(oi);
            if !(wanted > 1e-9 * order.units.max(1.0)) {
                continue;
            }
            let mut candidates: Vec<(f64, usize)> = Vec::new();
            let mut target_book: Option<&str> = None;
            for id in fb_ids {
                if let Some(&fi) = ctx.offer_idx_by_id.get(id) {
                    let offer = &input.offers[fi];
                    if offer.commodity != order.commodity {
                        continue;
                    }
                    if (offer.country_id == order.country_id) != home {
                        continue;
                    }
                    let tb = *target_book.get_or_insert(offer.book.as_str());
                    if offer.book != tb {
                        continue;
                    }
                    if offer.unit_price <= order.maximum_unit_price + DUST && ctx.remaining[fi] > DUST {
                        candidates.push((offer.unit_price, fi));
                    }
                }
            }
            candidates.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            for (price, fi) in candidates {
                if !(wanted > DUST) {
                    break;
                }
                let avail = ctx.offer_remaining(fi);
                if !(avail > DUST) {
                    continue;
                }
                let mut budget = ctx.order_remaining_budget(oi);
                if order.fallback_cash_only.unwrap_or(false) {
                    let c = ctx.cash.get(&order.account_id).copied().unwrap_or(0.0).max(0.0);
                    budget = budget.min(c);
                }
                let max_by_budget = if price > 0.0 { budget / price } else { wanted };
                let take = wanted.min(avail).min(max_by_budget);
                if !(take > DUST) {
                    continue;
                }
                let sb = Some(input.offers[fi].book.clone());
                let moved = ctx.execute_direct_trade(oi, fi, take, price, None, false, None, false, sb);
                wanted -= moved;
            }
        }
    }

    // Stage 5: After-market orders
    if !after_market_orders.is_empty() {
        if let Some(ref mut ledger) = grid_ledger {
            run_electricity(&mut ctx, ledger, &after_market_orders, false)?;
        }
        let empty_outside_first: FxHashSet<(&str, &str, &str)> = FxHashSet::default();
        clear_orders_slice(
            &mut ctx,
            &after_market_orders,
            grid_ledger.is_some(),
            &market_first_set,
            &empty_outside_first,
        );
    }

    // Stage 5b: Materialize pooled sales into offerResults and cash
    {
        let mut pooled_updates: Vec<(usize, f64)> = Vec::new();
        for levels in ctx.by_book.values() {
            for lvl in levels {
                if lvl.pool.has_pooled_sales {
                    for (fi, sold) in lvl.pool.sold_entries() {
                        pooled_updates.push((fi, sold));
                    }
                }
            }
        }
        for (fi, units) in pooled_updates {
            let offer = &input.offers[fi];
            let amount = units * offer.unit_price;
            ctx.offer_results[fi].sold_units += units;
            ctx.offer_results[fi].delivered_units += units;
            ctx.offer_results[fi].revenue += amount;
            *ctx.cash.entry(offer.account_id.clone()).or_insert(0.0) += amount;
        }
    }

    // Stage 6: Reconcile whole household purchases (unless deferred on overdraft)
    let mut electricity_summary = grid_ledger.map(|l| l.summary());
    let has_overdraft = ctx.cash.values().any(|&c| c < -1e-9);
    if !ctx.whole_purchases.is_empty()
        && !(input.defer_whole_purchases_on_overdraft.unwrap_or(false) && has_overdraft)
    {
        let groups: Vec<_> = ctx
            .whole_purchases
            .by_account_commodity
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        for ((acct_id, _commodity), reserved_fills) in groups {
            let total: f64 = reserved_fills
                .iter()
                .map(|rf| ctx.fills[rf.fill_idx].units)
                .sum();
            let mut to_release = whole_unit_release(total);
            if !(to_release > 1e-9) {
                continue;
            }
            for rf in reserved_fills.iter().rev() {
                if !(to_release > 1e-9) {
                    break;
                }
                let price = ctx.fills[rf.fill_idx].unit_price;
                let prev_dispatched = ctx.fills[rf.fill_idx]
                    .grid
                    .as_ref()
                    .map(|g| g.dispatched_units);
                let cut = apply_fill_release(&mut ctx.fills[rf.fill_idx], to_release);
                if !(cut > 1e-9) {
                    continue;
                }
                let new_dispatched = ctx.fills[rf.fill_idx]
                    .grid
                    .as_ref()
                    .map(|g| g.dispatched_units);
                let dispatched_cut = match (prev_dispatched, new_dispatched) {
                    (Some(p), Some(n)) => (p - n).max(0.0),
                    _ => cut,
                };
                to_release -= cut;
                let refund = cut * price;
                let order = &input.orders[rf.order_idx];
                ctx.order_results[rf.order_idx].delivered_units =
                    (ctx.order_results[rf.order_idx].delivered_units - cut).max(0.0);
                ctx.order_results[rf.order_idx].cost =
                    (ctx.order_results[rf.order_idx].cost - refund).max(0.0);
                *ctx.cash.entry(acct_id.clone()).or_insert(0.0) += refund;
                // Update observed prices
                let pkey = (order.commodity.clone(), order.book.clone());
                if let Some(prow) = ctx.prices.get_mut(&pkey) {
                    prow.units = (prow.units - cut).max(0.0);
                    prow.value = (prow.value - refund).max(0.0);
                    if prow.units <= DUST {
                        ctx.prices.remove(&pkey);
                    } else {
                        prow.unit_price = prow.value / prow.units;
                    }
                }
                // Update tradeCount if fill was completely zeroed out
                if ctx.fills[rf.fill_idx].units <= DUST {
                    ctx.trade_count = ctx.trade_count.saturating_sub(rf.shares.len());
                }
                // Update electricity summary if grid fill
                if let Some(ref mut es) = electricity_summary {
                    if let Some(prev_d) = prev_dispatched {
                        es.dispatched = (es.dispatched - dispatched_cut).max(0.0);
                        es.delivered = (es.delivered - cut).max(0.0);
                        es.losses = (es.dispatched - es.delivered).max(0.0);
                        if prev_d > DUST {
                            let ratio = (1.0 - dispatched_cut / prev_d).max(0.0);
                            if let Some(ref grid) = ctx.fills[rf.fill_idx].grid {
                                for link_id in &grid.path {
                                    if let Some(line) = es.lines.iter_mut().find(|l| &l.id == link_id) {
                                        line.dispatched *= ratio;
                                        line.loss_units *= ratio;
                                    }
                                }
                            }
                        }
                    }
                }
                for sh in &rf.shares {
                    let s_cut = cut * sh.share;
                    let s_disp = dispatched_cut * sh.share;
                    let s_rev = s_cut * price;
                    let offer = &input.offers[sh.offer_idx];
                    ctx.offer_results[sh.offer_idx].sold_units =
                        (ctx.offer_results[sh.offer_idx].sold_units - s_disp).max(0.0);
                    ctx.offer_results[sh.offer_idx].delivered_units =
                        (ctx.offer_results[sh.offer_idx].delivered_units - s_disp).max(0.0);
                    ctx.offer_results[sh.offer_idx].revenue =
                        (ctx.offer_results[sh.offer_idx].revenue - s_rev).max(0.0);
                    *ctx.cash.entry(offer.account_id.clone()).or_insert(0.0) -= s_rev;
                    if ctx.tracked {
                        if let (Some(sc), Some(bc)) = (&offer.country_id, &order.country_id) {
                            if sc != bc {
                                let dkey = (sc.clone(), bc.clone(), order.commodity.clone());
                                if let Some(v) = ctx.delivered_across.get_mut(&dkey) {
                                    *v = (*v - s_cut).max(0.0);
                                }
                                if prev_dispatched.is_some() && s_disp > s_cut {
                                    let row = ctx.country_book_row_mut(sc, "energy");
                                    row.exports = (row.exports - (s_disp - s_cut)).max(0.0);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Stage 7: Finalize tracked country books
    let country_books_out = if ctx.tracked {
        let delivered_across: Vec<_> = ctx.delivered_across.iter().map(|(k, &v)| (k.clone(), v)).collect();
        for ((seller, buyer, commodity), units) in delivered_across {
            ctx.country_book_row_mut(&buyer, &commodity).imports += units;
            ctx.country_book_row_mut(&seller, &commodity).exports += units;
        }
        for (oi, order) in input.orders.iter().enumerate() {
            let delivered = ctx.order_results[oi].delivered_units;
            if let Some(ref sid) = order.state_id {
                let rkey = (sid.clone(), order.commodity.clone());
                let rrow = ctx.regional_books.entry(rkey).or_insert_with(|| FundedRegionalBookRow {
                    state_id: sid.clone(),
                    commodity: order.commodity.clone(),
                    funded: 0.0,
                    filled: 0.0,
                });
                rrow.filled += delivered;
                if order.demand_step.unwrap_or(0.0) > 0.0 {
                    rrow.funded += delivered;
                }
            }
            if let Some(cid) = &order.country_id {
                let row = ctx.country_book_row_mut(cid, &order.commodity);
                *row.filled.get_or_insert(0.0) += delivered;
                if order.demand_step.unwrap_or(0.0) > 0.0 && delivered > 0.0 {
                    row.demand += delivered;
                    *row.requested.get_or_insert(0.0) += delivered;
                    *row.funded.get_or_insert(0.0) += delivered;
                }
            }
        }
        let rows: Vec<FundedCountryBookRow> = ctx.country_books.into_values().collect();
        Some(rows)
    } else {
        None
    };

    let regional_books_out = if ctx.tracked && !ctx.regional_books.is_empty() {
        let mut rows: Vec<FundedRegionalBookRow> = ctx.regional_books.into_values().collect();
        rows.sort_by(|a, b| a.state_id.cmp(&b.state_id).then_with(|| a.commodity.cmp(&b.commodity)));
        Some(rows)
    } else {
        None
    };

    let mut accounts: Vec<MarketAccount> = ctx
        .cash
        .into_iter()
        .map(|(id, cash)| MarketAccount { id, cash })
        .collect();
    accounts.sort_by(|a, b| a.id.cmp(&b.id));

    let mut offers_out = ctx.offer_results;
    offers_out.sort_by(|a, b| a.id.cmp(&b.id));

    let mut orders_out = ctx.order_results;
    orders_out.sort_by(|a, b| a.id.cmp(&b.id));

    let internal_deliveries_out = if ctx.track_internal {
        let mut rows: Vec<InternalDelivery> = ctx.internal_deliveries.into_values().collect();
        rows.sort_by(|a, b| a.offer_id.cmp(&b.offer_id).then_with(|| a.order_id.cmp(&b.order_id)));
        Some(rows)
    } else {
        None
    };

    let mut prices_out: Vec<PriceRow> = ctx.prices.into_values().collect();
    prices_out.sort_by(|a, b| book_key(&a.commodity, &a.book).cmp(&book_key(&b.commodity, &b.book)));

    let has_blocked = input
        .blocked_account_pairs
        .as_ref()
        .map_or(false, |v| !v.is_empty());

    // Deduplicate repeated supplier_offer_ids lists across fills so output JSON stays compact
    let mut supplier_offer_sets: Vec<Vec<String>> = Vec::new();
    let mut sup_set_map: FxHashMap<Vec<String>, usize> = FxHashMap::default();
    for fill in &mut ctx.fills {
        if let Some(ids) = fill.supplier_offer_ids.take() {
            if ids.len() <= 2 {
                fill.supplier_offer_ids = Some(ids);
            } else {
                let idx = if let Some(&existing) = sup_set_map.get(&ids) {
                    existing
                } else {
                    let next = supplier_offer_sets.len();
                    sup_set_map.insert(ids.clone(), next);
                    supplier_offer_sets.push(ids);
                    next
                };
                fill.supplier_set_index = Some(idx);
            }
        }
    }

    Ok(ProducerMarketResult {
        electricity: electricity_summary,
        accounts,
        trade_receipt: ProducerTradeReceiptOut {
            turn: input.turn,
            blocked_account_pairs: if has_blocked {
                input.blocked_account_pairs.clone()
            } else {
                None
            },
            pair_restriction_exempt_commodities: if has_blocked
                && input
                    .electricity_network
                    .as_ref()
                    .map_or(false, |n| n.mode == "enforced")
            {
                Some(vec!["energy".to_string()])
            } else {
                None
            },
            fills: ctx.fills,
            supplier_offer_sets: if supplier_offer_sets.is_empty() {
                None
            } else {
                Some(supplier_offer_sets)
            },
            trade_count: ctx.trade_count,
        },
        offers: offers_out,
        orders: orders_out,
        internal_deliveries: internal_deliveries_out,
        prices: prices_out,
        country_books: country_books_out,
        regional_books: regional_books_out,
    })
}

fn clear_orders_slice(
    ctx: &mut MarketCtx,
    order_idxs: &[usize],
    skip_energy: bool,
    market_first_set: &FxHashSet<&str>,
    outside_first_lanes: &FxHashSet<(&str, &str, &str)>,
) {
    let is_deferred = |o: &PurchaseOrder| -> bool {
        market_first_set.contains(o.account_id.as_str())
            || (!outside_first_lanes.is_empty()
                && outside_first_lanes.contains(&(
                    o.account_id.as_str(),
                    o.commodity.as_str(),
                    o.book.as_str(),
                )))
    };
    // Re-order so market-first accounts and lane-scoped sellOutsideFirst accounts
    // clear after outside buyers of the same priority
    let mut ordered: Vec<usize> = order_idxs.to_vec();
    if !market_first_set.is_empty() || !outside_first_lanes.is_empty() {
        ordered.sort_by(|&a, &b| {
            let oa = &ctx.input.orders[a];
            let ob = &ctx.input.orders[b];
            let pa = oa.priority.unwrap_or(0.0);
            let pb = ob.priority.unwrap_or(0.0);
            pb.partial_cmp(&pa)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| {
                    let ma = is_deferred(oa) as u8;
                    let mb = is_deferred(ob) as u8;
                    ma.cmp(&mb)
                })
                .then_with(|| compare_orders(oa, ob))
        });
    }
    let order_idxs = &ordered;
    // Pre-group fair-share orders in O(N) instead of O(N^2)
    let mut fair_groups: FxHashMap<(&str, &str, u64, bool), Vec<usize>> = FxHashMap::default();
    for &oi in order_idxs {
        let o = &ctx.input.orders[oi];
        if skip_energy && o.commodity == "energy" {
            continue;
        }
        if o.fair_share.unwrap_or(false)
            && o.supplier_offer_id.is_none()
            && o.contract_unit_price.is_none()
        {
            let key = (
                o.commodity.as_str(),
                o.book.as_str(),
                o.priority.unwrap_or(0.0).to_bits(),
                is_deferred(o),
            );
            fair_groups.entry(key).or_default().push(oi);
        }
    }
    let mut processed = vec![false; ctx.input.orders.len()];
    let mut deferred_state_done: FxHashSet<u64> = FxHashSet::default();
    // Pre-index deferred state-first domestic-service orders by priority in O(N)
    let mut deferred_by_prio: FxHashMap<u64, Vec<usize>> = FxHashMap::default();
    for &oj in order_idxs {
        let o2 = &ctx.input.orders[oj];
        if is_country_book_commodity(&o2.commodity)
            && o2.state_id.is_some()
            && o2.state_first_after_higher_priority.unwrap_or(false)
            && o2.supplier_offer_id.is_none()
        {
            deferred_by_prio
                .entry(o2.priority.unwrap_or(0.0).to_bits())
                .or_default()
                .push(oj);
        }
    }

    for &oi in order_idxs {
        if processed[oi] {
            continue;
        }
        let p_bits = ctx.input.orders[oi].priority.unwrap_or(0.0).to_bits();
        if deferred_state_done.insert(p_bits) {
            if let Some(deferred_list) = deferred_by_prio.get(&p_bits) {
                for &oj in deferred_list {
                    clear_local_filtered(ctx, oj, true, false);
                }
            }
        }
        let order = &ctx.input.orders[oi];
        if skip_energy && order.commodity == "energy" {
            processed[oi] = true;
            continue;
        }

        // Check if this order belongs to a fair-share group of size > 1
        if order.fair_share.unwrap_or(false)
            && order.supplier_offer_id.is_none()
            && order.contract_unit_price.is_none()
        {
            let group_key = (
                order.commodity.as_str(),
                order.book.as_str(),
                order.priority.unwrap_or(0.0).to_bits(),
                is_deferred(order),
            );
            if let Some(group) = fair_groups.get(&group_key) {
                if group.len() > 1 {
                    for &g in group {
                        processed[g] = true;
                    }
                    clear_fair_group(ctx, group);
                    continue;
                }
            }
        }

        processed[oi] = true;
        clear_single_order(ctx, oi);
    }
}

fn clear_fair_group(ctx: &mut MarketCtx, group: &[usize]) {
    let first = &ctx.input.orders[group[0]];
    let bk = (first.commodity.clone(), first.book.clone());
    let level_count = ctx.by_book.get(&bk).map_or(0, |v| v.len());

    // If demandCurve is active, run one preference-curve pass first (matching settleProducerOrders.ts),
    // then fall through to cheapest-first levels for any remaining demand.
    if let Some(curve) = ctx.input.demand_curve.clone() {
        let all_unrestricted = !ctx.has_restrictions
            && group.iter().all(|&oi| ctx.order_eligible_set(oi).is_none());

        let mut active: Vec<(usize, f64)> = Vec::new();
        let mut total_want = 0.0;
        let mut max_limit = 0.0_f64;
        for &oi in group {
            let rem = ctx.order_remaining_units(oi);
            if rem > 1e-9 && ctx.order_remaining_budget(oi) > 1e-9 {
                active.push((oi, rem));
                total_want += rem;
                let lim = ctx.input.orders[oi].maximum_unit_price;
                if lim > max_limit {
                    max_limit = lim;
                }
            }
        }
        if !active.is_empty() {
            if all_unrestricted {
                let mut candidates = Vec::new();
                for li in 0..level_count {
                    let price = ctx.by_book.get(&bk).unwrap()[li].price;
                    if price > max_limit + DUST {
                        break;
                    }
                    for &fi in &ctx.by_book.get(&bk).unwrap()[li].offer_indices {
                        let rem = ctx.offer_remaining(fi);
                        if rem > 1e-9 {
                            let offer = &ctx.input.offers[fi];
                            candidates.push(DemandCurveOffer {
                                offer_idx: fi,
                                id: offer.id.clone(),
                                account_id: offer.account_id.clone(),
                                unit_price: price,
                                remaining: rem,
                            });
                        }
                    }
                }
                if let Some(groups) = allocate_demand_curve(&candidates, total_want, f64::MAX, &curve) {
                    for g in groups {
                        if !(g.units > 1e-9) {
                            continue;
                        }
                        let eligible_active: Vec<(usize, f64)> = active
                            .iter()
                            .copied()
                            .filter(|&(oi, _)| {
                                ctx.input.orders[oi].maximum_unit_price + DUST >= g.unit_price
                                    && ctx.order_remaining_units(oi) > 1e-9
                                    && ctx.order_remaining_budget(oi) > 1e-9
                            })
                            .collect();
                        if eligible_active.is_empty() {
                            continue;
                        }
                        let weights: Vec<f64> = eligible_active
                            .iter()
                            .map(|&(oi, _)| ctx.order_remaining_units(oi))
                            .collect();
                        let proposed = pro_rata_shares(g.units, &weights);
                        let limits = build_fair_limits(ctx, &eligible_active, g.unit_price);
                        let shares = cap_shared_shares(&proposed, &limits);
                        let level_idx_opt = if curve.preference_by_account.is_empty() {
                            ctx.by_book
                                .get(&bk)
                                .and_then(|lvls| {
                                    lvls.iter()
                                        .position(|l| (l.price - g.unit_price).abs() <= DUST)
                                })
                                .filter(|&li| {
                                    ctx.by_book.get(&bk).unwrap()[li].offer_indices.len()
                                        == g.offer_indices.len()
                                })
                        } else {
                            None
                        };
                        for (idx_a, &(oi, _)) in eligible_active.iter().enumerate() {
                            let take = shares[idx_a].min(ctx.order_remaining_units(oi));
                            if !(take > 1e-9) {
                                continue;
                            }
                            if let Some(li) = level_idx_opt {
                                ctx.execute_pooled_trade(oi, &bk, li, take, g.unit_price);
                            } else {
                                take_pro_rata_from_offers(
                                    ctx,
                                    oi,
                                    &g.offer_indices,
                                    take,
                                    g.unit_price,
                                    None,
                                    false,
                                    None,
                                    false,
                                    None,
                                );
                            }
                        }
                    }
                }
            } else {
                // Routed/restricted demand-curve fair-share: one pass grouped by eligible_set_idx ONLY
                let mut by_class: IndexMap<Option<usize>, (Vec<(usize, f64)>, f64)> = IndexMap::new();
                for &(oi, rem) in &active {
                    let key = ctx.order_eligible_idx[oi];
                    let lim = ctx.input.orders[oi].maximum_unit_price;
                    let entry = by_class.entry(key).or_insert_with(|| (Vec::new(), 0.0));
                    entry.0.push((oi, rem));
                    if lim > entry.1 {
                        entry.1 = lim;
                    }
                }
                for (elig_idx, (class_orders, max_p)) in by_class {
                    let class_want: f64 = class_orders.iter().map(|&(_, r)| r).sum();
                    let mut candidates = Vec::new();
                    for li in 0..level_count {
                        let price = ctx.by_book.get(&bk).unwrap()[li].price;
                        if price > max_p + DUST {
                            break;
                        }
                        for &fi in &ctx.by_book.get(&bk).unwrap()[li].offer_indices {
                            let offer = &ctx.input.offers[fi];
                            if let Some(eidx) = elig_idx {
                                if !ctx.eligible_sets_table[eidx].contains(&fi) {
                                    continue;
                                }
                            }
                            let rem = ctx.offer_remaining(fi);
                            if rem > 1e-9 {
                                candidates.push(DemandCurveOffer {
                                    offer_idx: fi,
                                    id: offer.id.clone(),
                                    account_id: offer.account_id.clone(),
                                    unit_price: price,
                                    remaining: rem,
                                });
                            }
                        }
                    }
                    let groups = match allocate_demand_curve(&candidates, class_want, f64::MAX, &curve) {
                        Some(g) => g,
                        None => continue,
                    };
                    for g in groups {
                        if !(g.units > 1e-9) {
                            continue;
                        }
                        let eligible_class: Vec<(usize, f64)> = class_orders
                            .iter()
                            .copied()
                            .filter(|&(oi, _)| {
                                ctx.input.orders[oi].maximum_unit_price + DUST >= g.unit_price
                                    && ctx.order_remaining_units(oi) > 1e-9
                                    && ctx.order_remaining_budget(oi) > 1e-9
                            })
                            .collect();
                        if eligible_class.is_empty() {
                            continue;
                        }
                        let weights: Vec<f64> = eligible_class
                            .iter()
                            .map(|&(oi, _)| ctx.order_remaining_units(oi))
                            .collect();
                        let proposed = pro_rata_shares(g.units, &weights);
                        let limits = build_fair_limits(ctx, &eligible_class, g.unit_price);
                        let shares = cap_shared_shares(&proposed, &limits);
                        if ctx.skip_fills && !ctx.tracked
                            && eligible_class.iter().all(|&(oi, _)| !ctx.input.orders[oi].whole_units.unwrap_or(false))
                        {
                            execute_batch_fair_pro_rata(ctx, &eligible_class, &shares, &g.offer_indices, g.unit_price);
                        } else {
                            for (idx_a, &(oi, _)) in eligible_class.iter().enumerate() {
                                let take = shares[idx_a].min(ctx.order_remaining_units(oi));
                                if take > 1e-9 {
                                    take_pro_rata_from_offers(
                                        ctx,
                                        oi,
                                        &g.offer_indices,
                                        take,
                                        g.unit_price,
                                        None,
                                        false,
                                        None,
                                        false,
                                        None,
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    for li in 0..level_count {
        let price = ctx.by_book.get(&bk).unwrap()[li].price;
        let offer_idxs: Vec<usize> = ctx.by_book.get(&bk).unwrap()[li].offer_indices.clone();

        for _round in 0..32 {
            // Sum available supply at this price level
            let mut total_avail = 0.0;
            for &fi in &offer_idxs {
                total_avail += ctx.offer_remaining(fi);
            }
            if !(total_avail > DUST) {
                break;
            }

            // Compute each order's remaining demand at this price level
            let mut active: Vec<(usize, f64)> = Vec::new();
            for &oi in group {
                let order = &ctx.input.orders[oi];
                if price > order.maximum_unit_price + DUST {
                    continue;
                }
                let rem_units = ctx.order_remaining_units(oi);
                if !(rem_units > DUST) {
                    continue;
                }
                let budget = ctx.order_remaining_budget(oi);
                if price > 0.0 && !(budget > DUST) {
                    continue;
                }
                active.push((oi, rem_units));
            }
            if active.is_empty() {
                break;
            }

            let all_unrestricted = !ctx.has_restrictions
                && active.iter().all(|&(oi, _)| {
                    let order = &ctx.input.orders[oi];
                    ctx.order_eligible_set(oi).is_none()
                        && !offer_idxs
                            .iter()
                            .any(|&fi| ctx.input.offers[fi].account_id == order.account_id)
                });

            let mut moved_round = 0.0;
            if all_unrestricted {
                let weights: Vec<f64> = active.iter().map(|&(_, w)| w).collect();
                let proposed = pro_rata_shares(total_avail, &weights);
                let limits = build_fair_limits(ctx, &active, price);
                let shares = cap_shared_shares(&proposed, &limits);
                for (idx_in_active, &(oi, _)) in active.iter().enumerate() {
                    let need = shares[idx_in_active];
                    if need > DUST {
                        moved_round += ctx.execute_pooled_trade(oi, &bk, li, need, price);
                    }
                }
            } else {
                // Routed / restricted fair-share: each offer is shared pro rata by full order want
                let mut eligible_offers_per_active: Vec<Vec<usize>> = Vec::with_capacity(active.len());
                let mut active_by_offer: FxHashMap<usize, Vec<usize>> = FxHashMap::default();
                let mut offer_demand: FxHashMap<usize, f64> = FxHashMap::default();
                for (a_idx, &(oi, want)) in active.iter().enumerate() {
                    let order = &ctx.input.orders[oi];
                    let mut elig_offers = Vec::new();
                    for &fi in &offer_idxs {
                        let avail = ctx.offer_remaining(fi);
                        if !(avail > DUST) {
                            continue;
                        }
                        let offer = &ctx.input.offers[fi];
                        if !ctx.may_trade(&order.account_id, &offer.account_id, false) {
                            continue;
                        }
                        if let Some(ref elig) = ctx.order_eligible_set(oi) {
                            if !elig.contains(&fi) {
                                continue;
                            }
                        }
                        elig_offers.push(fi);
                        active_by_offer.entry(fi).or_default().push(a_idx);
                        *offer_demand.entry(fi).or_insert(0.0) += want;
                    }
                    eligible_offers_per_active.push(elig_offers);
                }

                let mut proposed = vec![0.0; active.len()];
                for (a_idx, &(_oi, want)) in active.iter().enumerate() {
                    let elig_offers = &eligible_offers_per_active[a_idx];
                    let mut got = 0.0;
                    for &fi in elig_offers {
                        let avail = ctx.offer_remaining(fi);
                        let dem = *offer_demand.get(&fi).unwrap_or(&0.0);
                        if dem > DUST {
                            got += avail * (want / dem);
                        }
                    }
                    proposed[a_idx] = got.min(want);
                }

                let limits = build_fair_limits(ctx, &active, price);
                let shares = cap_shared_shares(&proposed, &limits);
                let round_fill_start = ctx.fills.len();
                for &fi in &offer_idxs {
                    let avail = ctx.offer_remaining(fi);
                    let dem = *offer_demand.get(&fi).unwrap_or(&0.0);
                    if !(avail > DUST) || !(dem > DUST) {
                        continue;
                    }
                    let Some(elig_active_idxs) = active_by_offer.get(&fi) else {
                        continue;
                    };
                    for &a_idx in elig_active_idxs {
                        let (oi, want) = active[a_idx];
                        if !(shares[a_idx] > DUST) || !(proposed[a_idx] > DUST) {
                            continue;
                        }
                        let scale = (shares[a_idx] / proposed[a_idx]).min(1.0);
                        let take = (avail * (want / dem) * scale)
                            .min(ctx.offer_remaining(fi))
                            .min(ctx.order_remaining_units(oi));
                        if take > DUST {
                            moved_round += ctx.execute_direct_trade(
                                oi, fi, take, price, None, false, None, false, None,
                            );
                        }
                    }
                }
                // Collapse per-offer fills from this routed fair-share round by orderId only when
                // all active orders share the same eligible set and there are no pair restrictions
                // (so producerTrades pro-rata replay matches exact per-offer units).
                let uniform_elig = !ctx.has_restrictions
                    && eligible_offers_per_active
                        .windows(2)
                        .all(|w| w[0] == w[1]);
                if uniform_elig
                    && ctx.fills.len() > round_fill_start + 1
                    && active.iter().all(|&(oi, _)| !ctx.input.orders[oi].whole_units.unwrap_or(false))
                {
                    let mut by_order: IndexMap<String, ProducerFill> = IndexMap::new();
                    for f in ctx.fills.drain(round_fill_start..) {
                        if let Some(existing) = by_order.get_mut(&f.order_id) {
                            existing.units += f.units;
                            if existing.seller_country != f.seller_country {
                                existing.seller_country = None;
                            }
                            if let (Some(ref mut ids), Some(new_ids)) =
                                (&mut existing.supplier_offer_ids, f.supplier_offer_ids)
                            {
                                ids.extend(new_ids);
                            }
                        } else {
                            by_order.insert(f.order_id.clone(), f);
                        }
                    }
                    ctx.fills.extend(by_order.into_values());
                }
            }
            if !(moved_round > DUST) {
                break;
            }
        }
    }
}

fn clear_single_order(ctx: &mut MarketCtx, oi: usize) {
    let order = &ctx.input.orders[oi];
    let mut wanted = ctx.order_remaining_units(oi);
    if !(wanted > DUST) {
        return;
    }

    // Named supplier order
    if let Some(ref sup_id) = order.supplier_offer_id {
        if let Some(&fi) = ctx.offer_idx_by_id.get(sup_id) {
            let offer = &ctx.input.offers[fi];
            let signed = order.contract_unit_price.is_some();
            if ctx.may_trade(&order.account_id, &offer.account_id, signed) {
                let internal = offer.account_id == order.account_id;
                let price = if internal {
                    0.0
                } else {
                    order.contract_unit_price.unwrap_or(offer.unit_price)
                };
                if internal || price <= order.maximum_unit_price + DUST {
                    let avail = ctx.offer_remaining(fi);
                    let budget = ctx.order_remaining_budget(oi);
                    let max_by_budget = if price > 0.0 { budget / price } else { wanted };
                    let take = wanted.min(avail).min(max_by_budget);
                    if take > DUST {
                        ctx.execute_direct_trade(oi, fi, take, price, None, false, None, false, None);
                    }
                }
            }
        }
        return;
    }

    // Open book clearing: own offers always clear free first (pooled across all price levels)
    let bk = (order.commodity.clone(), order.book.clone());
    let level_count = ctx.by_book.get(&bk).map_or(0, |v| v.len());
    {
        let mut all_own = Vec::new();
        for li in 0..level_count {
            for &fi in &ctx.by_book.get(&bk).unwrap()[li].offer_indices {
                let offer = &ctx.input.offers[fi];
                if offer.account_id != order.account_id {
                    continue;
                }
                if let Some(ref elig) = ctx.order_eligible_set(oi) {
                    if !elig.contains(&fi) {
                        continue;
                    }
                }
                if ctx.offer_remaining(fi) > DUST {
                    all_own.push(fi);
                }
            }
        }
        if !all_own.is_empty() && wanted > DUST {
            let moved = take_pro_rata_from_offers(
                ctx,
                oi,
                &all_own,
                wanted,
                0.0,
                None,
                false,
                None,
                false,
                None,
            );
            wanted -= moved;
        }
    }
    if !(wanted > DUST) {
        return;
    }

    // Open book clearing: if demandCurve is active, allocate across eligible outside offers by preference curve
    if let Some(ref curve) = ctx.input.demand_curve {
        if wanted > DUST {
            let mut candidates = Vec::new();
            for li in 0..level_count {
                let price = ctx.by_book.get(&bk).unwrap()[li].price;
                if price > order.maximum_unit_price + DUST {
                    break;
                }
                for &fi in &ctx.by_book.get(&bk).unwrap()[li].offer_indices {
                    let offer = &ctx.input.offers[fi];
                    if offer.account_id == order.account_id
                        || !ctx.may_trade(&order.account_id, &offer.account_id, false)
                    {
                        continue;
                    }
                    if let Some(ref elig) = ctx.order_eligible_set(oi) {
                        if !elig.contains(&fi) {
                            continue;
                        }
                    }
                    let rem = ctx.offer_remaining(fi);
                    if rem > DUST {
                        candidates.push(DemandCurveOffer {
                            offer_idx: fi,
                            id: offer.id.clone(),
                            account_id: offer.account_id.clone(),
                            unit_price: price,
                            remaining: rem,
                        });
                    }
                }
            }
            let budget = ctx.order_remaining_budget(oi);
            if let Some(groups) = allocate_demand_curve(&candidates, wanted, budget, curve) {
                for g in groups {
                    // If this group covers the entire price level with no restrictions/eligible filter,
                    // use the O(1) pool so fills stay compact without supplierOfferIds.
                    let full_level = if !ctx.has_restrictions && ctx.order_eligible_set(oi).is_none() {
                        ctx.by_book
                            .get(&bk)
                            .and_then(|lvls| {
                                lvls.iter()
                                    .position(|l| (l.price - g.unit_price).abs() <= DUST)
                            })
                            .filter(|&li| {
                                ctx.by_book.get(&bk).unwrap()[li].offer_indices.len()
                                    == g.offer_indices.len()
                            })
                    } else {
                        None
                    };
                    let moved = if let Some(li) = full_level {
                        ctx.execute_pooled_trade(oi, &bk, li, g.units, g.unit_price)
                    } else {
                        take_pro_rata_from_offers(
                            ctx,
                            oi,
                            &g.offer_indices,
                            g.units,
                            g.unit_price,
                            None,
                            false,
                            None,
                            false,
                            None,
                        )
                    };
                    let _ = moved;
                }
                return;
            }
        } else {
            return;
        }
    }

    // Open book clearing: walk price levels ascending
    for li in 0..level_count {
        if !(wanted > DUST) {
            break;
        }
        let price = ctx.by_book.get(&bk).unwrap()[li].price;
        let offer_idxs: Vec<usize> = ctx.by_book.get(&bk).unwrap()[li].offer_indices.clone();
        let has_own = offer_idxs
            .iter()
            .any(|&fi| ctx.input.offers[fi].account_id == order.account_id);
        if price > order.maximum_unit_price + DUST && !has_own {
            continue;
        }
        if !ctx.has_restrictions && ctx.order_eligible_set(oi).is_none() && !has_own {
            let pool_rem = ctx.by_book.get(&bk).unwrap()[li].pool.remaining();
            if pool_rem > DUST {
                let budget = ctx.order_remaining_budget(oi);
                let max_by_budget = if price > 0.0 { budget / price } else { wanted };
                let take = wanted.min(pool_rem).min(max_by_budget);
                if take > DUST {
                    let moved = ctx.execute_pooled_trade(oi, &bk, li, take, price);
                    wanted -= moved;
                }
            }
            continue;
        }
        // Split into own offers (free, pro rata) then outside offers (pro rata)
        let mut own_matching = Vec::new();
        let mut outside_matching = Vec::new();
        for fi in offer_idxs {
            let offer = &ctx.input.offers[fi];
            if let Some(ref elig) = ctx.order_eligible_set(oi) {
                if !elig.contains(&fi) {
                    continue;
                }
            }
            if !(ctx.offer_remaining(fi) > DUST) {
                continue;
            }
            if offer.account_id == order.account_id {
                own_matching.push(fi);
            } else if price <= order.maximum_unit_price + DUST
                && ctx.may_trade(&order.account_id, &offer.account_id, false)
            {
                outside_matching.push(fi);
            }
        }
        if !own_matching.is_empty() && wanted > DUST {
            let moved = take_pro_rata_from_offers(
                ctx,
                oi,
                &own_matching,
                wanted,
                0.0,
                None,
                false,
                None,
                false,
                None,
            );
            wanted -= moved;
        }
        if !outside_matching.is_empty() && wanted > DUST {
            let budget = ctx.order_remaining_budget(oi);
            let max_by_budget = if price > 0.0 { budget / price } else { wanted };
            let take = wanted.min(max_by_budget);
            if take > DUST {
                let moved = take_pro_rata_from_offers(
                    ctx,
                    oi,
                    &outside_matching,
                    take,
                    price,
                    None,
                    false,
                    None,
                    false,
                    None,
                );
                wanted -= moved;
            }
        }
    }
}

fn clear_local_filtered(ctx: &mut MarketCtx, oi: usize, same_state: bool, same_country: bool) {
    let order = &ctx.input.orders[oi];
    let mut wanted = ctx.order_remaining_units(oi);
    if !(wanted > DUST) {
        return;
    }
    let bk = (order.commodity.clone(), order.book.clone());
    let level_count = ctx.by_book.get(&bk).map_or(0, |v| v.len());
    if let Some(ref curve) = ctx.input.demand_curve {
        let mut candidates = Vec::new();
        for li in 0..level_count {
            let price = ctx.by_book.get(&bk).unwrap()[li].price;
            if price > order.maximum_unit_price + DUST {
                break;
            }
            for &fi in &ctx.by_book.get(&bk).unwrap()[li].offer_indices {
                let offer = &ctx.input.offers[fi];
                if same_state && offer.state_id != order.state_id {
                    continue;
                }
                if same_country && offer.country_id != order.country_id {
                    continue;
                }
                if offer.account_id == order.account_id
                    || !ctx.may_trade(&order.account_id, &offer.account_id, false)
                {
                    continue;
                }
                if let Some(ref elig) = ctx.order_eligible_set(oi) {
                    if !elig.contains(&fi) {
                        continue;
                    }
                }
                let rem = ctx.offer_remaining(fi);
                if rem > DUST {
                    candidates.push(DemandCurveOffer {
                        offer_idx: fi,
                        id: offer.id.clone(),
                        account_id: offer.account_id.clone(),
                        unit_price: price,
                        remaining: rem,
                    });
                }
            }
        }
        let budget = ctx.order_remaining_budget(oi);
        if let Some(groups) = allocate_demand_curve(&candidates, wanted, budget, curve) {
            let seller_state = if same_state { order.state_id.clone() } else { None };
            for g in groups {
                take_pro_rata_from_offers(
                    ctx,
                    oi,
                    &g.offer_indices,
                    g.units,
                    g.unit_price,
                    None,
                    false,
                    seller_state.clone(),
                    same_country,
                    None,
                );
            }
            return;
        }
    }
    for li in 0..level_count {
        if !(wanted > DUST) {
            break;
        }
        let price = ctx.by_book.get(&bk).unwrap()[li].price;
        if price > order.maximum_unit_price + DUST {
            break;
        }
        let offer_idxs: Vec<usize> = ctx.by_book.get(&bk).unwrap()[li].offer_indices.clone();
        let mut matching = Vec::new();
        for fi in offer_idxs {
            let offer = &ctx.input.offers[fi];
            if same_state && offer.state_id != order.state_id {
                continue;
            }
            if same_country && offer.country_id != order.country_id {
                continue;
            }
            if !ctx.may_trade(&order.account_id, &offer.account_id, false) {
                continue;
            }
            if let Some(ref elig) = ctx.order_eligible_set(oi) {
                if !elig.contains(&fi) {
                    continue;
                }
            }
            if ctx.offer_remaining(fi) > DUST {
                matching.push(fi);
            }
        }
        if !matching.is_empty() {
            let budget = ctx.order_remaining_budget(oi);
            let max_by_budget = if price > 0.0 { budget / price } else { wanted };
            let take = wanted.min(max_by_budget);
            let seller_state = if same_state { order.state_id.clone() } else { None };
            let moved = take_pro_rata_from_offers(
                ctx,
                oi,
                &matching,
                take,
                price,
                None,
                false,
                seller_state,
                same_country,
                None,
            );
            wanted -= moved;
        }
    }
}

fn build_fair_limits(ctx: &MarketCtx, active: &[(usize, f64)], price: f64) -> Vec<Vec<SharedLimitEntry>> {
    active
        .iter()
        .map(|&(oi, _)| {
            let order = &ctx.input.orders[oi];
            let mut lims = Vec::new();
            if price > 0.0 {
                let acct_budget = *ctx.budgets.get(&order.account_id).unwrap_or(&0.0);
                lims.push(SharedLimitEntry {
                    key: format!("acct:{}", order.account_id),
                    available: acct_budget / price,
                });
                if let Some(ms) = order.maximum_spend {
                    let order_left = (ms - ctx.order_spent[oi]).max(0.0);
                    lims.push(SharedLimitEntry {
                        key: format!("orderSpend:{}", order.id),
                        available: order_left / price,
                    });
                }
                if let Some(sg) = &order.spend_group {
                    lims.push(SharedLimitEntry {
                        key: format!("sg:{}", sg.id),
                        available: ctx.group_budget(order) / price,
                    });
                }
            }
            if let Some(qg) = &order.quantity_group {
                lims.push(SharedLimitEntry {
                    key: format!("qg:{}", qg.id),
                    available: ctx.quantity_groups.get(&qg.id).map_or(0.0, |g| g.remaining),
                });
            }
            lims
        })
        .collect()
}

fn execute_batch_fair_pro_rata(
    ctx: &mut MarketCtx,
    eligible_orders: &[(usize, f64)],
    shares: &[f64],
    offer_idxs: &[usize],
    price: f64,
) {
    let mut total_avail = 0.0;
    let mut weights = Vec::with_capacity(offer_idxs.len());
    for &fi in offer_idxs {
        let r = ctx.offer_remaining(fi);
        weights.push(r);
        total_avail += r;
    }
    if !(total_avail > DUST) {
        return;
    }
    let mut total_wanted = 0.0;
    let mut takes = Vec::with_capacity(eligible_orders.len());
    for (idx_a, &(oi, _)) in eligible_orders.iter().enumerate() {
        let rem = ctx.order_remaining_units(oi);
        let budget = ctx.order_remaining_budget(oi);
        let max_b = if price > 0.0 { budget / price } else { rem };
        let t = shares[idx_a].min(rem).min(max_b);
        if t > 1e-9 {
            takes.push((oi, t));
            total_wanted += t;
        }
    }
    if !(total_wanted > DUST) {
        return;
    }
    let scale = (total_avail / total_wanted).min(1.0);
    let actual_total = total_wanted * scale;
    if !(actual_total > DUST) {
        return;
    }
    for (oi, t) in takes {
        let actual = t * scale;
        let amount = actual * price;
        let order = &ctx.input.orders[oi];
        ctx.order_results[oi].delivered_units += actual;
        ctx.order_results[oi].cost += amount;
        if let Some(qg) = &order.quantity_group {
            if let Some(st) = ctx.quantity_groups.get_mut(&qg.id) {
                st.remaining = (st.remaining - actual).max(0.0);
            }
        }
        if let Some(b) = ctx.budgets.get_mut(&order.account_id) {
            *b = (*b - amount).max(0.0);
        }
        ctx.spend_from_group(order, amount);
        if let Some(c) = ctx.cash.get_mut(&order.account_id) {
            *c -= amount;
        }
        ctx.order_spent[oi] += amount;
    }
    let offer_shares = pro_rata_shares(actual_total, &weights);
    for (&fi, &sh) in offer_idxs.iter().zip(offer_shares.iter()) {
        if !(sh > DUST) {
            continue;
        }
        let avail = ctx.offer_remaining(fi);
        let actual = sh.min(avail);
        if !(actual > DUST) {
            continue;
        }
        ctx.remaining[fi] = (avail - actual).max(0.0);
        if let Some((ref bk, li)) = ctx.offer_pool_loc[fi] {
            if let Some(levels) = ctx.by_book.get_mut(bk) {
                levels[li].pool.take_offer(fi, actual);
            }
        }
        let offer = &ctx.input.offers[fi];
        let amount = actual * price;
        ctx.offer_results[fi].sold_units += actual;
        ctx.offer_results[fi].delivered_units += actual;
        ctx.offer_results[fi].revenue += amount;
        if let Some(c) = ctx.cash.get_mut(&offer.account_id) {
            *c += amount;
        }
    }
    let first_order = &ctx.input.orders[eligible_orders[0].0];
    ctx.record_price(&first_order.commodity, &first_order.book, actual_total, actual_total * price);
    ctx.trade_count += eligible_orders.len() * offer_idxs.len();
}

fn take_pro_rata_from_offers(
    ctx: &mut MarketCtx,
    oi: usize,
    offer_idxs: &[usize],
    take: f64,
    price: f64,
    own_tier_opt: Option<u8>,
    skip_outside_first: bool,
    seller_state: Option<String>,
    home_country: bool,
    spill_book: Option<String>,
) -> f64 {
    if !(take > DUST) || offer_idxs.is_empty() {
        return 0.0;
    }
    let weights: Vec<f64> = offer_idxs.iter().map(|&fi| ctx.offer_remaining(fi)).collect();
    let shares = pro_rata_shares(take, &weights);
    let mut total_moved = 0.0;
    let first_fill_idx = ctx.fills.len();
    let mut active_offer_ids: Vec<String> = Vec::new();
    for (&fi, &sh) in offer_idxs.iter().zip(shares.iter()) {
        if sh > DUST {
            let moved = ctx.execute_direct_trade(
                oi,
                fi,
                sh,
                price,
                own_tier_opt,
                skip_outside_first,
                seller_state.clone(),
                home_country,
                spill_book.clone(),
            );
            if moved > DUST {
                total_moved += moved;
                active_offer_ids.push(ctx.input.offers[fi].id.clone());
            }
        }
    }
    // Collapse multiple same-price fills from one pro-rata take into a single receipt fill
    // with supplierOfferIds, keeping receipt space linear.
    if ctx.fills.len() > first_fill_idx + 1 && !ctx.input.orders[oi].whole_units.unwrap_or(false) {
        let mut combined = ctx.fills[first_fill_idx].clone();
        let mut sum_units = combined.units;
        let mut single_country = combined.seller_country.clone();
        for f in &ctx.fills[first_fill_idx + 1..] {
            sum_units += f.units;
            if single_country != f.seller_country {
                single_country = None;
            }
        }
        combined.units = sum_units;
        combined.seller_country = single_country;
        if combined.kind == "sale"
            && (combined.supplier_offer_ids.is_some() || ctx.order_eligible_set(oi).is_some())
        {
            combined.supplier_offer_ids = Some(active_offer_ids);
        }
        ctx.fills.truncate(first_fill_idx);
        ctx.fills.push(combined);
    }
    total_moved
}
