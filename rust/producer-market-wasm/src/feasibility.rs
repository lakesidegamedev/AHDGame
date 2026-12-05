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
    if col_ptr.len() != n + 1 || row_idx.len() != vals.len() || col_ptr[0] != 0
        || col_ptr[n] as usize != vals.len()
    {
        return Err("Invalid sparse production shape".into());
    }
    let mut constraints: Vec<Constraint> = available.iter().map(|&a| Constraint {
        available: a,
        coefficients: vec![0.0; n],
    }).collect();
    for j in 0..n {
        let start = col_ptr[j] as usize;
        let end = col_ptr[j + 1] as usize;
        if start > end || end > vals.len() {
            return Err("Invalid sparse production column".into());
        }
        for k in start..end {
            let i = row_idx[k] as usize;
            if i >= m || !vals[k].is_finite() {
                return Err("Invalid sparse production entry".into());
            }
            constraints[i].coefficients[j] += vals[k];
        }
    }
    let input = FeasibilityInput {
        activities: values.iter().enumerate().map(|(j, &value)| Activity {
            id: j.to_string(), value,
        }).collect(),
        constraints,
        maximum_pivots: if max_pivots == 0 { None } else { Some(max_pivots as usize) },
    };
    let output = feasible_production(&input)?;
    let mut result = output.values;
    result.push(if output.non_converged { 1.0 } else { 0.0 });
    Ok(result)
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

    let mut coefficients: Vec<Vec<f64>> = Vec::with_capacity(m);
    let mut values: Vec<f64> = Vec::with_capacity(m);
    for (i, c) in input.constraints.iter().enumerate() {
        let mut scale = 1e-12_f64;
        for &v in &c.coefficients {
            let av = v.abs();
            if av > scale {
                scale = av;
            }
        }
        let mut row = vec![0.0_f64; width];
        for j in 0..n {
            row[j] = c.coefficients[j] / scale;
        }
        row[n + i] = 1.0;
        coefficients.push(row);
        values.push(c.available / scale);
    }

    let mut basic: Vec<usize> = (0..m).map(|i| n + i).collect();
    let mut is_basic = vec![false; width];
    for &j in &basic {
        is_basic[j] = true;
    }
    let mut nonbasic = vec![0.0_f64; width];
    let mut reduced = vec![0.0_f64; width];
    let mut obj_scale = 1.0_f64;
    for a in &input.activities {
        if a.value > obj_scale {
            obj_scale = a.value;
        }
    }
    for j in 0..n {
        reduced[j] = input.activities[j].value / obj_scale;
    }

    let tolerance = 1e-10_f64;
    let limit = input.maximum_pivots.unwrap_or_else(|| 1024.max(10 * (n + m)));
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
            return Ok(FeasibilityOutput {
                values: reconcile_production(result, &input.constraints),
                non_converged: false,
            });
        };

        let mut step = upper(ent);
        let mut leaving: Option<usize> = None;
        for i in 0..m {
            let movement = coefficients[i][ent] * direction;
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
            values[i] -= coefficients[i][ent] * direction * step;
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

        let pivot_value = coefficients[lv][ent];
        nz_cols.clear();
        {
            let prow = &mut coefficients[lv];
            for j in 0..width {
                let v = prow[j];
                if v != 0.0 {
                    prow[j] = v / pivot_value;
                    nz_cols.push(j);
                }
            }
        }
        for i in 0..m {
            if i == lv {
                continue;
            }
            let factor = coefficients[i][ent];
            if factor.abs() < 1e-15 {
                continue;
            }
            let (row_i, prow) = if i < lv {
                let (a, b) = coefficients.split_at_mut(lv);
                (&mut a[i], &b[0])
            } else {
                let (a, b) = coefficients.split_at_mut(i);
                (&mut b[0], &a[lv])
            };
            for &j in &nz_cols {
                row_i[j] -= factor * prow[j];
            }
        }
        let cost = reduced[ent];
        if cost != 0.0 {
            let prow = &coefficients[lv];
            for &j in &nz_cols {
                reduced[j] -= cost * prow[j];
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
    Ok(FeasibilityOutput {
        values: reconcile_production(result, &input.constraints),
        non_converged: true,
    })
}
