/// Exact port of `demandCurveRules.ts`.

#[derive(Clone, Debug)]
pub struct DemandCurveInput {
    pub id: String,
    pub utility: f64,
    pub price: f64,
    pub available_units: f64,
    pub max_units: f64,
    pub preference_group: Option<String>,
}

#[derive(Clone, Debug)]
pub struct CurveSegment {
    pub id: String,
    pub price: f64,
    pub max_units: f64,
    pub slope: f64,
}

fn clamp_units(value: f64, max_units: f64) -> f64 {
    if !value.is_finite() || value <= 0.0 {
        0.0
    } else if value >= max_units {
        max_units
    } else {
        value
    }
}

/// Allocate budget across a single demand curve (log-utility / inverse-price).
pub fn allocate_demand_curve(
    budget: f64,
    items: &[DemandCurveInput],
) -> Vec<(String, f64)> {
    if !(budget > 0.0) || items.is_empty() {
        return Vec::new();
    }
    let mut active: Vec<(usize, f64, f64, f64)> = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let cap = item.available_units.min(item.max_units);
        if item.utility > 0.0 && item.price > 0.0 && cap > 0.0 {
            active.push((i, item.utility, item.price, cap));
        }
    }
    if active.is_empty() {
        return Vec::new();
    }
    let mut alloc = vec![0.0_f64; items.len()];
    let mut remaining_budget = budget;
    let mut active_mask = vec![true; active.len()];

    for _ in 0..active.len() + 2 {
        if !(remaining_budget > 1e-12) {
            break;
        }
        let mut util_sum = 0.0;
        for (k, &(_, u, _, _)) in active.iter().enumerate() {
            if active_mask[k] {
                util_sum += u;
            }
        }
        if !(util_sum > 0.0) {
            break;
        }
        let mut capped_any = false;
        let mut spent_this_round = 0.0;
        for (k, &(idx, u, price, cap)) in active.iter().enumerate() {
            if !active_mask[k] {
                continue;
            }
            let room = cap - alloc[idx];
            if !(room > 1e-12) {
                active_mask[k] = false;
                continue;
            }
            let spend = remaining_budget * (u / util_sum);
            let units = spend / price;
            if units >= room - 1e-12 {
                alloc[idx] = cap;
                spent_this_round += room * price;
                active_mask[k] = false;
                capped_any = true;
            }
        }
        if capped_any {
            remaining_budget = (remaining_budget - spent_this_round).max(0.0);
        } else {
            for (k, &(idx, u, price, cap)) in active.iter().enumerate() {
                if !active_mask[k] {
                    continue;
                }
                let spend = remaining_budget * (u / util_sum);
                let add = clamp_units(spend / price, cap - alloc[idx]);
                alloc[idx] += add;
            }
            break;
        }
    }

    let mut out = Vec::new();
    for (i, item) in items.iter().enumerate() {
        if alloc[i] > 0.0 {
            out.push((item.id.clone(), alloc[i]));
        }
    }
    out
}
