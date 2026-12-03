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

pub type SharedLimitEntry = (usize, f64);

/// Each order has at most four constraints. Reset only the slots touched by this batch.
pub fn cap_shared_shares(
    mut shares: Vec<f64>,
    limits: &[[Option<SharedLimitEntry>; 4]],
    totals: &mut [(f64, f64)],
) -> Vec<f64> {
    loop {
        for row in limits {
            for &(key, _) in row.iter().flatten() {
                totals[key] = (0.0, f64::INFINITY);
            }
        }
        let mut exceeded = false;
        for (&share, row) in shares.iter().zip(limits) {
            if share > 0.0 {
                for &(key, available) in row.iter().flatten() {
                    let (sum, cap) = &mut totals[key];
                    *sum += share;
                    *cap = cap.min(available);
                    exceeded |= *sum > *cap + EPS;
                }
            }
        }
        if !exceeded {
            break;
        }
        let mut changed = false;
        for (share, row) in shares.iter_mut().zip(limits) {
            if *share <= 0.0 {
                continue;
            }
            let mut factor = 1.0_f64;
            for &(key, _) in row.iter().flatten() {
                let (sum, cap) = totals[key];
                if sum > cap + EPS && sum > 0.0 {
                    factor = factor.min((cap / sum).max(0.0));
                }
            }
            let next = (*share * factor).max(0.0);
            if (*share - next).abs() > 1e-15 {
                *share = next;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    shares
}
