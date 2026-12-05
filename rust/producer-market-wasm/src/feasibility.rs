//! Bounded-variable simplex for producer feasibility (port of productionFeasibilityRules.ts).

use rustc_hash::FxHashMap;
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeasibilityOutput {
    pub values: Vec<f64>,
    pub non_converged: bool,
}

const DEGENERATE_PIVOTS_BEFORE_BLAND: usize = 32;

#[derive(Deserialize)]
pub struct Activity {
    pub id: String,
    pub value: f64,
}

#[derive(Deserialize)]
pub struct Constraint {
    pub available: f64,
    pub coefficients: Vec<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeasibilityInput {
    pub activities: Vec<Activity>,
    pub constraints: Vec<Constraint>,
    pub maximum_pivots: Option<usize>,
}

pub fn feasible_production_sparse(
    col_ptr: &[u32],
    row_idx: &[u32],
    vals: &[f64],
    available: &[f64],
    values: &[f64],
    max_pivots: u32,
) -> Result<Vec<f64>, String> {
    let n = values.len();
    let m = available.len();
    if col_ptr.len() != n + 1
        || row_idx.len() != vals.len()
        || col_ptr[0] != 0
        || col_ptr[n] as usize != vals.len()
    {
        return Err("Invalid sparse production shape".into());
    }
    if available.iter().any(|a| !a.is_finite() || *a < 0.0) {
        return Err("Invalid production resource constraint".into());
    }
    let mut groups: FxHashMap<(u64, Vec<(usize, u64)>), usize> = FxHashMap::default();
    let mut members: Vec<Vec<usize>> = Vec::new();
    let mut group_values: Vec<f64> = Vec::new();
    for j in 0..n {
        if !values[j].is_finite() || values[j] < 0.0 {
            return Err("Invalid production activity".into());
        }
        let start = col_ptr[j] as usize;
        let end = col_ptr[j + 1] as usize;
        if start > end || end > vals.len() {
            return Err("Invalid sparse production column".into());
        }
        let mut key_col = Vec::with_capacity(end - start);
        for k in start..end {
            let i = row_idx[k] as usize;
            if i >= m || !vals[k].is_finite() {
                return Err("Invalid sparse production entry".into());
            }
            if vals[k] != 0.0 {
                key_col.push((i, vals[k].to_bits()));
            }
        }
        let key = (values[j].to_bits(), key_col);
        if let Some(&gi) = groups.get(&key) {
            members[gi].push(j);
        } else {
            let gi = members.len();
            groups.insert(key, gi);
            members.push(vec![j]);
            group_values.push(values[j]);
        }
    }
    if n == 0 {
        return Ok(vec![0.0]);
    }
    if m == 0 {
        let mut result = vec![1.0; n];
        result.push(0.0);
        return Ok(result);
    }
    let g = members.len();
    let width = g + m;
    let mut tableau = vec![0.0; m * width];
    let mut row_scale = vec![1e-12_f64; m];
    let mut sparse_rows: Vec<Vec<(usize, f64)>> = vec![Vec::new(); m];
    for j in 0..n {
        for k in col_ptr[j] as usize..col_ptr[j + 1] as usize {
            if vals[k] != 0.0 {
                sparse_rows[row_idx[k] as usize].push((j, vals[k]));
            }
        }
    }
    for (gi, cols) in members.iter().enumerate() {
        let j = cols[0];
        let count = cols.len() as f64;
        group_values[gi] *= count;
        for k in col_ptr[j] as usize..col_ptr[j + 1] as usize {
            let i = row_idx[k] as usize;
            let coefficient = vals[k] * count;
            tableau[i * width + gi] += coefficient;
            row_scale[i] = row_scale[i].max(coefficient.abs());
        }
    }
    let mut rhs = vec![0.0; m];
    for i in 0..m {
        for gi in 0..g {
            tableau[i * width + gi] /= row_scale[i];
        }
        tableau[i * width + g + i] = 1.0;
        rhs[i] = available[i] / row_scale[i];
    }
    let (fractions, non_converged) = solve_tableau(
        g,
        m,
        tableau,
        rhs,
        &group_values,
        if max_pivots == 0 {
            None
        } else {
            Some(max_pivots as usize)
        },
    )?;
    let mut result = vec![0.0; n];
    for (gi, cols) in members.iter().enumerate() {
        for &j in cols {
            result[j] = fractions[gi];
        }
    }
    reconcile_production_sparse(&mut result, available, &sparse_rows);
    result.push(if non_converged { 1.0 } else { 0.0 });
    Ok(result)
}

fn reconcile_production_sparse(result: &mut [f64], available: &[f64], rows: &[Vec<(usize, f64)>]) {
    for value in result.iter_mut() {
        if !value.is_finite() || *value < 0.0 {
            *value = 0.0;
        } else if *value > 1.0 {
            *value = 1.0;
        }
    }
    for _pass in 0..8 {
        let mut worst_ratio = 1.0_f64;
        for (i, row) in rows.iter().enumerate() {
            let mut net = 0.0_f64;
            let mut pos = 0.0_f64;
            for &(j, coefficient) in row {
                let term = coefficient * result[j];
                net += term;
                if term > 0.0 {
                    pos += term;
                }
            }
            let excess = net - available[i];
            if excess > 1e-9 * available[i].max(1.0) && pos > 0.0 {
                let ratio = ((pos - excess) / pos).clamp(0.0, 1.0);
                if ratio < worst_ratio {
                    worst_ratio = ratio;
                }
            }
        }
        if worst_ratio >= 1.0 - 1e-12 {
            break;
        }
        for value in result.iter_mut() {
            *value *= worst_ratio;
        }
    }
}

fn reconcile_production(mut result: Vec<f64>, constraints: &[Constraint]) -> Vec<f64> {
    let n = result.len();
    for v in &mut result {
        if !v.is_finite() || *v < 0.0 {
            *v = 0.0;
        } else if *v > 1.0 {
            *v = 1.0;
        }
    }
    for _pass in 0..8 {
        let mut worst_ratio = 1.0_f64;
        for c in constraints {
            let mut net = 0.0_f64;
            let mut pos = 0.0_f64;
            for j in 0..n {
                let term = c.coefficients[j] * result[j];
                net += term;
                if term > 0.0 {
                    pos += term;
                }
            }
            let excess = net - c.available;
            if excess > 1e-9 * c.available.max(1.0) && pos > 0.0 {
                let ratio = ((pos - excess) / pos).clamp(0.0, 1.0);
                if ratio < worst_ratio {
                    worst_ratio = ratio;
                }
            }
        }
        if worst_ratio >= 1.0 - 1e-12 {
            break;
        }
        for v in &mut result {
            *v *= worst_ratio;
        }
    }
    result
}

pub fn feasible_production(input: &FeasibilityInput) -> Result<FeasibilityOutput, String> {
    let n = input.activities.len();
    let m = input.constraints.len();
    let width = n + m;

    // Group identical columns (sparse non-zero encoding).
    let mut col_nz: Vec<Vec<(usize, u64)>> = vec![Vec::new(); n];
    for (i, c) in input.constraints.iter().enumerate() {
        if !c.available.is_finite() || c.available < 0.0 || c.coefficients.len() != n {
            return Err("Invalid production resource constraint".into());
        }
        for (j, &v) in c.coefficients.iter().enumerate() {
            if !v.is_finite() {
                return Err("Invalid production resource constraint".into());
            }
            if v != 0.0 {
                col_nz[j].push((i, v.to_bits()));
            }
        }
    }

    let mut groups: FxHashMap<(u64, Vec<(usize, u64)>), Vec<usize>> = FxHashMap::default();
    let mut group_order: Vec<(u64, Vec<(usize, u64)>)> = Vec::new();
    for (j, a) in input.activities.iter().enumerate() {
        if a.id.is_empty() || !a.value.is_finite() || a.value < 0.0 {
            return Err("Invalid production activity".into());
        }
        let key = (a.value.to_bits(), std::mem::take(&mut col_nz[j]));
        if let Some(members) = groups.get_mut(&key) {
            members.push(j);
        } else {
            group_order.push(key.clone());
            groups.insert(key, vec![j]);
        }
    }

    if groups.len() < n {
        let members: Vec<Vec<usize>> = group_order
            .into_iter()
            .map(|k| groups.remove(&k).unwrap())
            .collect();
        let sub_input = FeasibilityInput {
            activities: members
                .iter()
                .map(|idxs| Activity {
                    id: input.activities[idxs[0]].id.clone(),
                    value: input.activities[idxs[0]].value * (idxs.len() as f64),
                })
                .collect(),
            constraints: input
                .constraints
                .iter()
                .map(|c| Constraint {
                    available: c.available,
                    coefficients: members
                        .iter()
                        .map(|idxs| c.coefficients[idxs[0]] * (idxs.len() as f64))
                        .collect(),
                })
                .collect(),
            maximum_pivots: input.maximum_pivots,
        };
        let fractions = feasible_production(&sub_input)?;
        let mut result = vec![0.0; n];
        for (i, idxs) in members.iter().enumerate() {
            for &j in idxs {
                result[j] = fractions.values[i];
            }
        }
        return Ok(FeasibilityOutput {
            values: reconcile_production(result, &input.constraints),
            non_converged: fractions.non_converged,
        });
    }

    let mut coefficients = vec![0.0_f64; m * width];
    let mut values: Vec<f64> = Vec::with_capacity(m);
    for (i, c) in input.constraints.iter().enumerate() {
        let mut scale = 1e-12_f64;
        for &v in &c.coefficients {
            let av = v.abs();
            if av > scale {
                scale = av;
            }
        }
        for j in 0..n {
            coefficients[i * width + j] = c.coefficients[j] / scale;
        }
        coefficients[i * width + n + i] = 1.0;
        values.push(c.available / scale);
    }

    let objectives: Vec<f64> = input
        .activities
        .iter()
        .map(|activity| activity.value)
        .collect();
    let (result, non_converged) = solve_tableau(
        n,
        m,
        coefficients,
        values,
        &objectives,
        input.maximum_pivots,
    )?;
    Ok(FeasibilityOutput {
        values: reconcile_production(result, &input.constraints),
        non_converged,
    })
}

fn solve_tableau(
    n: usize,
    m: usize,
    mut coefficients: Vec<f64>,
    mut values: Vec<f64>,
    objectives: &[f64],
    maximum_pivots: Option<usize>,
) -> Result<(Vec<f64>, bool), String> {
    let width = n + m;
    let mut basic: Vec<usize> = (0..m).map(|i| n + i).collect();
    let mut is_basic = vec![false; width];
    for &j in &basic {
        is_basic[j] = true;
    }
    let mut nonbasic = vec![0.0_f64; width];
    let mut reduced = vec![0.0_f64; width];
    let mut obj_scale = 1.0_f64;
    for &value in objectives {
        if value > obj_scale {
            obj_scale = value;
        }
    }
    for j in 0..n {
        reduced[j] = objectives[j] / obj_scale;
    }

    let tolerance = 1e-10_f64;
    let limit = maximum_pivots.unwrap_or_else(|| 1024.max(10 * (n + m)));
    let upper = |j: usize| if j < n { 1.0 } else { f64::INFINITY };

    let mut degenerate_streak = 0usize;
    let mut nz_cols: Vec<usize> = Vec::with_capacity(64);

    for _pivot in 0..limit {
        let bland = degenerate_streak >= DEGENERATE_PIVOTS_BEFORE_BLAND;
        let mut entering: Option<usize> = None;
        let mut direction = 1.0_f64;
        let mut improvement = tolerance;
        for j in 0..width {
            if is_basic[j] {
                continue;
            }
            let d = if nonbasic[j] == 0.0 { 1.0 } else { -1.0 };
            let imp = reduced[j] * d;
            if imp > improvement {
                entering = Some(j);
                direction = d;
                improvement = imp;
                if bland {
                    break;
                }
            }
        }
        let Some(ent) = entering else {
            let mut result = nonbasic[..n].to_vec();
            for i in 0..m {
                if basic[i] < n {
                    result[basic[i]] = values[i];
                }
            }
            return Ok((result, false));
        };

        let mut step = upper(ent);
        let mut leaving: Option<usize> = None;
        for i in 0..m {
            let movement = coefficients[i * width + ent] * direction;
            let available = if movement > tolerance {
                values[i] / movement
            } else if movement < -tolerance {
                (upper(basic[i]) - values[i]) / -movement
            } else {
                f64::INFINITY
            };
            if available < step
                || (available == step && leaving.map_or(true, |l| basic[i] < basic[l]))
            {
                step = available.max(0.0);
                leaving = Some(i);
            }
        }
        if !step.is_finite() {
            return Err("Unbounded production activity".into());
        }
        if step > 1e-12 {
            degenerate_streak = 0;
        } else {
            degenerate_streak += 1;
        }
        let entering_value = nonbasic[ent] + direction * step;
        for i in 0..m {
            values[i] -= coefficients[i * width + ent] * direction * step;
        }
        let Some(lv) = leaving else {
            nonbasic[ent] = entering_value;
            continue;
        };
        let old_basic = basic[lv];
        nonbasic[old_basic] = if old_basic >= n || values[lv] < 0.5 * upper(old_basic) {
            0.0
        } else {
            upper(old_basic)
        };

        let pivot_value = coefficients[lv * width + ent];
        nz_cols.clear();
        for j in 0..width {
            let pos = lv * width + j;
            let v = coefficients[pos];
            if v != 0.0 {
                coefficients[pos] = v / pivot_value;
                nz_cols.push(j);
            }
        }
        for i in 0..m {
            if i == lv {
                continue;
            }
            let factor = coefficients[i * width + ent];
            if factor.abs() < 1e-15 {
                continue;
            }
            for &j in &nz_cols {
                coefficients[i * width + j] -= factor * coefficients[lv * width + j];
            }
        }
        let cost = reduced[ent];
        if cost != 0.0 {
            for &j in &nz_cols {
                reduced[j] -= cost * coefficients[lv * width + j];
            }
        }
        values[lv] = entering_value;
        nonbasic[ent] = 0.0;
        is_basic[old_basic] = false;
        is_basic[ent] = true;
        basic[lv] = ent;
    }

    let mut result = nonbasic[..n].to_vec();
    for i in 0..m {
        if basic[i] < n {
            result[basic[i]] = values[i];
        }
    }
    Ok((result, true))
}
