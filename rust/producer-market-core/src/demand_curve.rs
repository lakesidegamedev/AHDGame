use indexmap::IndexMap;
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemandCurveInput {
    pub price_sensitivity: f64,
    #[serde(default)]
    pub preference_by_account: IndexMap<String, f64>,
}

#[derive(Clone, Debug)]
pub struct DemandCurveOffer {
    pub offer_idx: usize,
    pub id: String,
    pub account_id: String,
    pub unit_price: f64,
    pub remaining: f64,
}

#[derive(Clone, Debug)]
pub struct DemandCurveGroup {
    pub unit_price: f64,
    pub offer_indices: Vec<usize>,
    pub units: f64,
}

pub struct PreferenceGroup {
    pub unit_price: f64,
    pub factor: f64,
    pub remaining: f64,
}

// Trim less than one cutoff across all expensive quotes. A small seller
// breaking a tie must not lose its sale to two separate cutoff tests.
pub(crate) fn highest_qualifying_price(
    live: &[usize],
    groups: &[PreferenceGroup],
    units: &[f64],
    cutoff: f64,
) -> f64 {
    let mut sorted;
    let ordered = if live.is_sorted_by(|&a, &b| groups[a].unit_price <= groups[b].unit_price) {
        live
    } else {
        sorted = live.to_vec();
        sorted.sort_by(|&a, &b| groups[a].unit_price.total_cmp(&groups[b].unit_price));
        &sorted
    };
    let mut tail = 0.0;
    for &i in ordered.iter().rev() {
        tail += units[i];
        if tail >= cutoff {
            return groups[i].unit_price;
        }
    }
    f64::NEG_INFINITY
}

/// Exact port of `allocatePreferenceGroups` in `demandCurveRules.ts`.
pub fn allocate_preference_groups(
    groups: &[PreferenceGroup],
    wanted: f64,
    budget: f64,
    price_sensitivity: f64,
) -> Option<Vec<f64>> {
    let mut units = vec![0.0_f64; groups.len()];
    let live: Vec<usize> = groups
        .iter()
        .enumerate()
        .filter(|(_, g)| g.remaining > 0.0)
        .map(|(i, _)| i)
        .collect();
    if live.is_empty() || !(wanted > 0.0) || !(budget > 0.0) {
        return Some(units);
    }
    let mut p_min = f64::INFINITY;
    for &i in &live {
        if groups[i].unit_price < p_min {
            p_min = groups[i].unit_price;
        }
    }
    if !(p_min > 0.0) || !p_min.is_finite() {
        return None;
    }
    let mut weight = vec![0.0_f64; groups.len()];
    for &i in &live {
        let g = &groups[i];
        let w = g.remaining * libm::pow(p_min / g.unit_price, price_sensitivity) * g.factor;
        if !(w > 0.0) || !w.is_finite() {
            return None;
        }
        weight[i] = w;
    }
    let supply: f64 = live.iter().map(|&i| groups[i].remaining).sum();
    let total_supply_spend: f64 = live
        .iter()
        .map(|&i| groups[i].remaining * groups[i].unit_price)
        .sum();
    let target_free = wanted.min(supply);
    let cash_cap = if total_supply_spend.is_finite() && budget < total_supply_spend {
        budget
    } else {
        f64::INFINITY
    };
    let mut by_cap_ratio = live.clone();
    by_cap_ratio.sort_by(|&a, &b| {
        let ra = groups[a].remaining / weight[a];
        let rb = groups[b].remaining / weight[b];
        ra.partial_cmp(&rb)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                groups[a]
                    .unit_price
                    .partial_cmp(&groups[b].unit_price)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| a.cmp(&b))
    });
    let water_fill = |live_indices: &[usize],
                      order: &[usize],
                      free_units_budget: f64,
                      free_cash_budget: f64,
                      out: &mut [f64]| {
        let mut free_units = free_units_budget;
        let mut free_cash = free_cash_budget;
        let mut open_units: f64 = live_indices.iter().map(|&i| weight[i]).sum();
        let mut open_spend: f64 = live_indices
            .iter()
            .map(|&i| weight[i] * groups[i].unit_price)
            .sum();
        for (n, &i) in order.iter().enumerate() {
            let rem = groups[i].remaining;
            let w = weight[i];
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
                out[i] = rem;
                free_units = (free_units - rem).max(0.0);
                if free_cash.is_finite() {
                    free_cash = (free_cash - rem * groups[i].unit_price).max(0.0);
                }
                open_units -= w;
                open_spend -= w * groups[i].unit_price;
                continue;
            }
            for &rest in &order[n..] {
                out[rest] = rate * weight[rest];
            }
            break;
        }
    };
    water_fill(&live, &by_cap_ratio, target_free, cash_cap, &mut units);
    let allocated_total: f64 = live.iter().map(|&i| units[i]).sum();
    if live.len() >= 2 && (wanted < supply || allocated_total < supply * (1.0 - 1e-12)) {
        let cutoff = (allocated_total * 1e-4).max((allocated_total * 1e-2).min(1e-2));
        let ceiling = highest_qualifying_price(&live, groups, &units, cutoff);
        let kept: Vec<usize> = live
            .iter()
            .copied()
            .filter(|&i| groups[i].unit_price <= ceiling)
            .collect();
        let kept_supply: f64 = kept.iter().map(|&i| groups[i].remaining).sum();
        let kept_spend: f64 = kept
            .iter()
            .map(|&i| groups[i].remaining * groups[i].unit_price)
            .sum();
        if !kept.is_empty()
            && kept.len() < live.len()
            && (kept_supply >= target_free || (cash_cap.is_finite() && kept_spend >= cash_cap))
        {
            let kept_order: Vec<usize> = by_cap_ratio
                .iter()
                .copied()
                .filter(|&i| groups[i].unit_price <= ceiling)
                .collect();
            units.fill(0.0);
            water_fill(&kept, &kept_order, target_free, cash_cap, &mut units);
        }
    }
    let spend: f64 = units
        .iter()
        .enumerate()
        .map(|(i, &u)| u * groups[i].unit_price)
        .sum();
    let fit = if spend > budget {
        (budget / spend) * (1.0 - 1e-12)
    } else {
        1.0
    };
    for (i, u) in units.iter_mut().enumerate() {
        *u = (*u * fit).min(groups[i].remaining);
    }
    Some(units)
}

/// Exact port of `allocateDemandCurve` in `demandCurveRules.ts`.
pub fn allocate_demand_curve(
    offers: &[DemandCurveOffer],
    wanted: f64,
    budget: f64,
    curve: &DemandCurveInput,
) -> Option<Vec<DemandCurveGroup>> {
    let mut live: Vec<&DemandCurveOffer> = offers.iter().filter(|o| o.remaining > 0.0).collect();
    if live.is_empty() || !(wanted > 0.0) || !(budget > 0.0) {
        return Some(Vec::new());
    }
    live.sort_by(|a, b| a.id.cmp(&b.id));
    let mut by_key: IndexMap<(u64, u64), (PreferenceGroup, Vec<usize>)> = IndexMap::new();
    for offer in live {
        let factor = curve
            .preference_by_account
            .get(&offer.account_id)
            .copied()
            .unwrap_or(1.0);
        let key = (offer.unit_price.to_bits(), factor.to_bits());
        let entry = by_key.entry(key).or_insert_with(|| {
            (
                PreferenceGroup {
                    unit_price: offer.unit_price,
                    factor,
                    remaining: 0.0,
                },
                Vec::new(),
            )
        });
        entry.0.remaining += offer.remaining;
        entry.1.push(offer.offer_idx);
    }
    let mut entries: Vec<(PreferenceGroup, Vec<usize>)> = by_key.into_values().collect();
    entries.sort_by(|a, b| {
        a.0.unit_price
            .partial_cmp(&b.0.unit_price)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                a.0.factor
                    .partial_cmp(&b.0.factor)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });
    let pref_groups: Vec<PreferenceGroup> = entries
        .iter()
        .map(|(g, _)| PreferenceGroup {
            unit_price: g.unit_price,
            factor: g.factor,
            remaining: g.remaining,
        })
        .collect();
    let units = allocate_preference_groups(&pref_groups, wanted, budget, curve.price_sensitivity)?;
    let mut out = Vec::new();
    for ((g, offer_indices), u) in entries.into_iter().zip(units.into_iter()) {
        if u > 0.0 {
            out.push(DemandCurveGroup {
                unit_price: g.unit_price,
                offer_indices,
                units: u,
            });
        }
    }
    Some(out)
}
