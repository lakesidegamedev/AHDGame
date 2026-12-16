use rustc_hash::FxHashMap;

/// Exact port of `ProducerSupplyPool` in `supplyPoolRules.ts`.
/// Uses Kahan-compensated weight summation, lazy `sold_per_weight` scaling,
/// and O(1) `pos_by_offer` lookup so both pooled and direct takes are O(1).
pub struct ProducerSupplyPool {
    offer_indices: Vec<usize>,
    pos_by_offer: FxHashMap<usize, usize>,
    weights: Vec<f64>,
    accrued_sold: Vec<f64>,
    weight_sum: f64,
    sold_per_weight: f64,
    remaining_total: f64,
    factor: f64,
    pub has_pooled_sales: bool,
}

impl ProducerSupplyPool {
    pub fn new(entries: Vec<(usize, f64)>) -> Self {
        let mut offer_indices = Vec::with_capacity(entries.len());
        let mut pos_by_offer = FxHashMap::with_capacity_and_hasher(entries.len(), Default::default());
        let mut weights = Vec::with_capacity(entries.len());
        let mut weight_sum = 0.0_f64;
        let mut comp = 0.0_f64;
        for (idx, w) in entries {
            if w > 0.0 {
                let pos = offer_indices.len();
                pos_by_offer.insert(idx, pos);
                offer_indices.push(idx);
                weights.push(w);
                let y = w - comp;
                let t = weight_sum + y;
                comp = (t - weight_sum) - y;
                weight_sum = t;
            }
        }
        let len = offer_indices.len();
        Self {
            offer_indices,
            pos_by_offer,
            weights,
            accrued_sold: vec![0.0; len],
            weight_sum,
            sold_per_weight: 0.0,
            remaining_total: weight_sum,
            factor: 1.0,
            has_pooled_sales: false,
        }
    }

    #[inline]
    pub fn remaining(&self) -> f64 {
        self.remaining_total
    }

    pub fn remaining_of(&self, offer_idx: usize) -> f64 {
        if !(self.remaining_total > 0.0) {
            return 0.0;
        }
        if let Some(&pos) = self.pos_by_offer.get(&offer_idx) {
            (self.weights[pos] * self.factor).max(0.0)
        } else {
            0.0
        }
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        !(self.remaining_total > 0.0)
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.offer_indices.len()
    }

    /// Take `units` from the pool. Returns the actual units taken (clamped to remaining).
    pub fn take(&mut self, units: f64) -> f64 {
        if !(units > 0.0) || !(self.remaining_total > 0.0) || !(self.weight_sum > 0.0) {
            return 0.0;
        }
        let taken = units.min(self.remaining_total);
        let delta = taken / self.weight_sum;
        self.sold_per_weight = (self.sold_per_weight + delta).min(1.0);
        self.has_pooled_sales = true;
        self.remaining_total = (self.remaining_total - taken).max(0.0);
        self.factor = (1.0 - self.sold_per_weight).max(0.0);
        if self.remaining_total <= 1e-12 {
            self.remaining_total = 0.0;
            self.sold_per_weight = 1.0;
            self.factor = 0.0;
        }
        taken
    }

    /// Take `units` from a specific offer in the pool (for direct/named/own trades),
    /// shrinking its remaining weight without affecting other offers.
    pub fn take_offer(&mut self, offer_idx: usize, units: f64) -> f64 {
        if !(units > 0.0) || !(self.remaining_total > 0.0) {
            return 0.0;
        }
        if let Some(&pos) = self.pos_by_offer.get(&offer_idx) {
            let cur_rem = (self.weights[pos] * self.factor).max(0.0);
            let taken = units.min(cur_rem);
            if !(taken > 0.0) {
                return 0.0;
            }
            // Adjust weight so that new_w * factor == cur_rem - taken,
            // preserving any already-accrued pooled sales for this offer.
            if self.factor > 1e-12 {
                let delta_w = taken / self.factor;
                self.accrued_sold[pos] += delta_w * self.sold_per_weight;
                self.weights[pos] = (self.weights[pos] - delta_w).max(0.0);
                self.weight_sum = (self.weight_sum - delta_w).max(0.0);
            } else {
                self.accrued_sold[pos] += self.weights[pos] * self.sold_per_weight;
                self.weights[pos] = 0.0;
            }
            self.remaining_total = (self.remaining_total - taken).max(0.0);
            if self.remaining_total <= 1e-12 {
                self.remaining_total = 0.0;
                self.factor = 0.0;
            }
            taken
        } else {
            0.0
        }
    }

    /// Remaining units for each offer in the pool: `(offer_idx, remaining_units)`.
    pub fn remaining_entries(&self) -> Vec<(usize, f64)> {
        let mut out = Vec::with_capacity(self.offer_indices.len());
        for (&idx, &w) in self.offer_indices.iter().zip(self.weights.iter()) {
            out.push((idx, (w * self.factor).max(0.0)));
        }
        out
    }

    /// Sold units for each offer in the pool: `(offer_idx, sold_units)`.
    pub fn sold_entries(&self) -> Vec<(usize, f64)> {
        let mut out = Vec::with_capacity(self.offer_indices.len());
        for (pos, (&idx, &w)) in self.offer_indices.iter().zip(self.weights.iter()).enumerate() {
            let sold = (self.accrued_sold[pos] + w * self.sold_per_weight).max(0.0);
            if sold > 0.0 {
                out.push((idx, sold));
            }
        }
        out
    }

    /// Pro-rata supply shares for each offer in the pool: `(offer_idx, share)`.
    pub fn supply_shares(&self) -> Vec<(usize, f64)> {
        if !(self.weight_sum > 0.0) {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(self.offer_indices.len());
        for (&idx, &w) in self.offer_indices.iter().zip(self.weights.iter()) {
            out.push((idx, w / self.weight_sum));
        }
        out
    }
}
