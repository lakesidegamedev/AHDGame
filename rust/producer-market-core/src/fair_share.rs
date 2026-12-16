use indexmap::IndexMap;

const EPS: f64 = 1e-12;

/// Split `total` proportionally to `weights`, capping each entry at `weights[i]`.
/// Exact port of `proRataShares` in `publicFairShareRules.ts`.
pub fn pro_rata_shares(total: f64, weights: &[f64]) -> Vec<f64> {
    let mut shares = vec![0.0; weights.len()];
    if !(total > 0.0) || weights.is_empty() {
        return shares;
    }
    let mut sum = 0.0;
    for &w in weights {
        if w > 0.0 {
            sum += w;
        }
    }
    if !(sum > 0.0) {
        return shares;
    }
    if total >= sum {
        for (i, &w) in weights.iter().enumerate() {
            shares[i] = if w > 0.0 { w } else { 0.0 };
        }
        return shares;
    }
    let factor = total / sum;
    let mut assigned = 0.0;
    for (i, &w) in weights.iter().enumerate() {
        if w > 0.0 {
            let s = (w * factor).min(w);
            shares[i] = s;
            assigned += s;
        }
    }
    let rem = total - assigned;
    if rem > EPS {
        for (i, &w) in weights.iter().enumerate() {
            let room = w - shares[i];
            if room > 0.0 {
                let add = rem.min(room);
                shares[i] += add;
                break;
            }
        }
    }
    shares
}

pub struct SharedLimitEntry {
    pub key: String,
    pub available: f64,
}

/// Cap proposed shares against shared limits (e.g. buyer cash or spend groups).
/// Exact port of `capSharedShares` in `publicFairShareRules.ts`.
pub fn cap_shared_shares(
    proposed: &[f64],
    limits: &[Vec<SharedLimitEntry>],
) -> Vec<f64> {
    let mut shares = proposed.to_vec();
    let n = shares.len();
    if n == 0 {
        return shares;
    }
    // Check if any limit is exceeded.
    loop {
        let mut totals: IndexMap<&str, (f64, f64)> = IndexMap::new();
        for i in 0..n {
            let s = shares[i];
            if !(s > 0.0) {
                continue;
            }
            for lim in &limits[i] {
                let entry = totals.entry(lim.key.as_str()).or_insert((0.0, lim.available));
                entry.0 += s;
                if lim.available < entry.1 {
                    entry.1 = lim.available;
                }
            }
        }
        let mut any_over = false;
        for (_, (total, avail)) in &totals {
            if *total > *avail + EPS {
                any_over = true;
                break;
            }
        }
        if !any_over {
            break;
        }
        let mut changed = false;
        for i in 0..n {
            let s = shares[i];
            if !(s > 0.0) {
                continue;
            }
            let mut factor = 1.0_f64;
            for lim in &limits[i] {
                if let Some(&(total, avail)) = totals.get(lim.key.as_str()) {
                    if total > avail + EPS && total > 0.0 {
                        let f = (avail / total).max(0.0);
                        if f < factor {
                            factor = f;
                        }
                    }
                }
            }
            if factor < 1.0 {
                let next = (s * factor).max(0.0);
                if (s - next).abs() > 1e-15 {
                    shares[i] = next;
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    shares
}
