use crate::types::{ProducerFill, PurchaseOrder};
use indexmap::IndexMap;

#[derive(Clone, Debug)]
pub struct SupplyShare {
    pub offer_idx: usize,
    pub share: f64,
}

#[derive(Clone, Debug)]
pub struct ReservedFill {
    pub fill_idx: usize,
    pub order_idx: usize,
    pub shares: Vec<SupplyShare>,
}

/// Tracks whole-unit household purchase fills so fractional remainders can be
/// reconciled back to offers/budgets at the end of clearing.
pub struct WholePurchaseReservations {
    pub by_account_commodity: IndexMap<(String, String), Vec<ReservedFill>>,
}

impl WholePurchaseReservations {
    pub fn new() -> Self {
        Self {
            by_account_commodity: IndexMap::new(),
        }
    }

    pub fn record(
        &mut self,
        order: &PurchaseOrder,
        order_idx: usize,
        fill_idx: usize,
        shares: Vec<SupplyShare>,
    ) {
        if !order.whole_units.unwrap_or(false) {
            return;
        }
        let key = (order.account_id.clone(), order.commodity.clone());
        self.by_account_commodity
            .entry(key)
            .or_default()
            .push(ReservedFill {
                fill_idx,
                order_idx,
                shares,
            });
    }

    pub fn is_empty(&self) -> bool {
        self.by_account_commodity.is_empty()
    }
}

/// Returns the fractional remainder to release from `total` to reach a whole integer.
#[inline]
pub fn whole_unit_release(total: f64) -> f64 {
    if !(total > 0.0) {
        return 0.0;
    }
    let whole = (total + 1e-9).floor();
    let release = total - whole;
    if release > 1e-9 {
        release
    } else {
        0.0
    }
}

/// Helper to adjust a fill's units when releasing `release` units.
pub fn apply_fill_release(fill: &mut ProducerFill, release: f64) -> f64 {
    if !(release > 0.0) || !(fill.units > 0.0) {
        return 0.0;
    }
    let cut = release.min(fill.units);
    if fill.reserved_units.is_none() {
        fill.reserved_units = Some(fill.units);
    }
    fill.units = (fill.units - cut).max(0.0);
    if let Some(ref mut grid) = fill.grid {
        if grid.reserved_dispatched_units.is_none() {
            grid.reserved_dispatched_units = Some(grid.dispatched_units);
        }
        let orig = fill.reserved_units.unwrap_or(1.0);
        if orig > 0.0 {
            let ratio = fill.units / orig;
            grid.dispatched_units = grid.reserved_dispatched_units.unwrap_or(grid.dispatched_units) * ratio;
        }
    }
    cut
}
