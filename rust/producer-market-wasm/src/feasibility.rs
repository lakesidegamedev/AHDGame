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
    let mut row_scale = vec![1e-12_f64; m];
    let mut sparse_rows: Vec<Vec<(usize, f64)>> = vec![Vec::new(); m];
    for j in 0..n {
        for k in col_ptr[j] as usize..col_ptr[j + 1] as usize {
            if vals[k] != 0.0 {
                sparse_rows[row_idx[k] as usize].push((j, vals[k]));
            }
        }
    }
    let mut row_groups: Vec<Vec<(usize, f64)>> = vec![Vec::new(); m];
    let mut group_rows: Vec<Vec<(usize, f64)>> = vec![Vec::new(); g];
    for (gi, cols) in members.iter().enumerate() {
        let j = cols[0];
        let count = cols.len() as f64;
        group_values[gi] *= count;
        let mut entries = Vec::with_capacity(col_ptr[j + 1] as usize - col_ptr[j] as usize);
        for k in col_ptr[j] as usize..col_ptr[j + 1] as usize {
            let i = row_idx[k] as usize;
            let coefficient = vals[k] * count;
            row_scale[i] = row_scale[i].max(coefficient.abs());
            entries.push((i, coefficient));
        }
        entries.sort_by_key(|&(i, _)| i);
        for (i, coefficient) in entries {
            if let Some((last_i, last_coefficient)) = group_rows[gi].last_mut() {
                if *last_i == i {
                    *last_coefficient += coefficient;
                    continue;
                }
            }
            group_rows[gi].push((i, coefficient));
        }
        group_rows[gi].retain(|&(_, coefficient)| coefficient != 0.0);
        for &(i, coefficient) in &group_rows[gi] {
            row_groups[i].push((gi, coefficient));
        }
    }
    let mut active_rows = vec![false; m];
    for i in 0..m {
        let mut row_pos_sum = 0.0;
        let mut row_has_neg = false;
        for &(_, coefficient) in &row_groups[i] {
            row_has_neg |= coefficient < 0.0;
            if coefficient > 0.0 {
                row_pos_sum += coefficient;
            }
        }
        active_rows[i] = row_has_neg
            || !row_pos_sum.is_finite()
            || row_pos_sum > available[i] - 1e-9 * available[i].max(1.0);
    }
    let mut fractions = vec![0.0; g];
    let mut visited_groups = vec![false; g];
    let mut visited_rows = vec![false; m];
    let mut non_converged = false;
    for start in 0..g {
        if visited_groups[start] {
            continue;
        }
        let mut comp_groups = vec![start];
        let mut comp_rows = Vec::new();
        visited_groups[start] = true;
        let mut next_group = 0;
        while next_group < comp_groups.len() {
            let gi = comp_groups[next_group];
            next_group += 1;
            for &(i, _) in &group_rows[gi] {
                if !active_rows[i] || visited_rows[i] {
                    continue;
                }
                visited_rows[i] = true;
                comp_rows.push(i);
                for &(neighbor, _) in &row_groups[i] {
                    if !visited_groups[neighbor] {
                        visited_groups[neighbor] = true;
                        comp_groups.push(neighbor);
                    }
                }
            }
        }
        if comp_rows.is_empty() {
            fractions[start] = if group_values[start] > 0.0 { 1.0 } else { 0.0 };
            continue;
        }
        comp_groups.sort_unstable();
        comp_rows.sort_unstable();
        if comp_rows.len() == 1 {
            let i = comp_rows[0];
            if row_groups[i]
                .iter()
                .all(|&(_, coefficient)| coefficient > 0.0)
            {
                let mut ordered: Vec<(usize, f64)> = row_groups[i]
                    .iter()
                    .map(|&(gi, coefficient)| (gi, coefficient))
                    .collect();
                ordered.sort_by(|&(a, a_coefficient), &(b, b_coefficient)| {
                    (group_values[b] / b_coefficient)
                        .total_cmp(&(group_values[a] / a_coefficient))
                        .then_with(|| a.cmp(&b))
                });
                let mut remaining = available[i];
                for (gi, coefficient) in ordered {
                    if group_values[gi] > 0.0 {
                        fractions[gi] = (remaining / coefficient).clamp(0.0, 1.0);
                        remaining -= coefficient * fractions[gi];
                    }
                }
                continue;
            }
        }
        let gc = comp_groups.len();
        let mc = comp_rows.len();
        let width = gc + mc;
        let mut tableau = vec![0.0; mc * width];
        let mut rhs = vec![0.0; mc];
        for (local_i, &i) in comp_rows.iter().enumerate() {
            rhs[local_i] = available[i] / row_scale[i];
            tableau[local_i * width + gc + local_i] = 1.0;
        }
        for (local_gi, &gi) in comp_groups.iter().enumerate() {
            for &(i, coefficient) in &group_rows[gi] {
                if let Ok(local_i) = comp_rows.binary_search(&i) {
                    tableau[local_i * width + local_gi] = coefficient / row_scale[i];
                }
            }
        }
        let comp_values: Vec<f64> = comp_groups.iter().map(|&gi| group_values[gi]).collect();
        let comp_max_pivots = if max_pivots == 0 {
            None
        } else {
            Some(
                ((max_pivots as usize)
                    .saturating_mul(gc + mc)
                    .saturating_add(g + m - 1)
                    / (g + m))
                    .max(1),
            )
        };
        let (comp_fractions, comp_non_converged) =
            solve_tableau(gc, mc, tableau, rhs, &comp_values, comp_max_pivots)?;
        non_converged |= comp_non_converged;
        for (local_gi, &gi) in comp_groups.iter().enumerate() {
            fractions[gi] = comp_fractions[local_gi];
        }
    }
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
    let mut pivot_columns = Vec::with_capacity(64);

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

        let pivot_row = &mut coefficients[lv * width..(lv + 1) * width];
        let pivot_value = pivot_row[ent];
        pivot_columns.clear();
        for (column, value) in pivot_row.iter_mut().enumerate() {
            if *value != 0.0 {
                *value /= pivot_value;
                pivot_columns.push((column, *value));
            }
        }
        for (i, row) in coefficients.chunks_exact_mut(width).enumerate() {
            if i == lv {
                continue;
            }
            let factor = row[ent];
            if factor.abs() < 1e-15 {
                continue;
            }
            for &(column, value) in &pivot_columns {
                row[column] -= factor * value;
            }
        }
        let cost = reduced[ent];
        if cost != 0.0 {
            for &(column, value) in &pivot_columns {
                reduced[column] -= cost * value;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sparse_pivot_columns_preserve_tied_ratio_and_bound_bits() {
        let (values, limited) = solve_tableau(
            3,
            2,
            vec![1.0, 0.0, 1.0, 1.0, 0.0, 1.0, 0.0, 2.0, 0.0, 1.0],
            vec![0.75, 0.75],
            &[3.0, 1.0, 2.0],
            None,
        )
        .unwrap();
        assert!(!limited);
        assert_eq!(
            values
                .iter()
                .map(|value| value.to_bits())
                .collect::<Vec<_>>(),
            [0.75_f64.to_bits(), 1.0_f64.to_bits(), 0.0_f64.to_bits()]
        );
    }

    fn compare_solvers(values: &[f64], rows: &[(f64, Vec<f64>)], compare_values: bool) {
        let n = values.len();
        let mut col_ptr = vec![0];
        let mut row_idx = Vec::new();
        let mut coefficients = Vec::new();
        for j in 0..n {
            for (i, (_, row)) in rows.iter().enumerate() {
                if row[j] != 0.0 {
                    row_idx.push(i as u32);
                    coefficients.push(row[j]);
                }
            }
            col_ptr.push(row_idx.len() as u32);
        }
        let available: Vec<f64> = rows.iter().map(|(amount, _)| *amount).collect();
        let sparse =
            feasible_production_sparse(&col_ptr, &row_idx, &coefficients, &available, values, 0)
                .unwrap();
        let dense = feasible_production(&FeasibilityInput {
            activities: values
                .iter()
                .enumerate()
                .map(|(j, &value)| Activity {
                    id: j.to_string(),
                    value,
                })
                .collect(),
            constraints: rows
                .iter()
                .map(|(amount, row)| Constraint {
                    available: *amount,
                    coefficients: row.clone(),
                })
                .collect(),
            maximum_pivots: None,
        })
        .unwrap();
        assert_eq!(sparse[n], if dense.non_converged { 1.0 } else { 0.0 });
        let sparse_objective: f64 = sparse[..n]
            .iter()
            .zip(values)
            .map(|(fraction, value)| fraction * value)
            .sum();
        let dense_objective: f64 = dense
            .values
            .iter()
            .zip(values)
            .map(|(fraction, value)| fraction * value)
            .sum();
        assert!((sparse_objective - dense_objective).abs() < 1e-8);
        for (i, (amount, row)) in rows.iter().enumerate() {
            let used: f64 = row
                .iter()
                .zip(&sparse)
                .map(|(coefficient, fraction)| coefficient * fraction)
                .sum();
            assert!(used <= amount + 1e-8, "row {i}: {used} > {amount}");
        }
        if compare_values {
            for j in 0..n {
                assert!(
                    (sparse[j] - dense.values[j]).abs() < 1e-8,
                    "activity {j}: {} != {}",
                    sparse[j],
                    dense.values[j]
                );
            }
        }
    }

    #[test]
    fn disconnected_multi_row_components_match_dense() {
        compare_solvers(
            &[10.0, 15.0, 8.0, 7.0, 9.0, 6.0],
            &[
                (12.0, vec![6.0, 8.0, 4.0, 0.0, 0.0, 0.0]),
                (10.0, vec![3.0, 6.0, 5.0, 0.0, 0.0, 0.0]),
                (9.0, vec![0.0, 0.0, 0.0, 5.0, 4.0, 3.0]),
                (8.0, vec![0.0, 0.0, 0.0, 2.0, 5.0, 6.0]),
            ],
            true,
        );
    }

    #[test]
    fn single_row_greedy_components_match_dense() {
        compare_solvers(
            &[12.0, 9.0, 6.0, 20.0, 8.0],
            &[
                (7.0, vec![4.0, 4.0, 4.0, 0.0, 0.0]),
                (5.0, vec![0.0, 0.0, 0.0, 4.0, 4.0]),
            ],
            true,
        );
        compare_solvers(&[4.0, 6.0, 8.0], &[(5.0, vec![2.0, 3.0, 4.0])], false);
    }

    #[test]
    fn negative_coefficients_use_simplex() {
        compare_solvers(&[6.0, 5.0, 4.0], &[(2.0, vec![4.0, -3.0, 2.0])], true);
    }

    #[test]
    fn non_binding_positive_rows_and_isolated_groups_match_dense() {
        compare_solvers(
            &[8.0, 5.0, 4.0],
            &[(5.0, vec![4.0, 3.0, 0.0]), (100.0, vec![4.0, 3.0, 2.0])],
            true,
        );
    }

    #[test]
    fn degenerate_tight_rows_and_identical_columns_match_dense() {
        compare_solvers(
            &[5.0, 5.0, 3.0, 2.0],
            &[
                (4.0, vec![2.0, 2.0, 2.0, 0.0]),
                (4.0, vec![2.0, 2.0, 0.0, 2.0]),
            ],
            false,
        );
    }
}
