//! Bounded-variable simplex for producer feasibility (port of productionFeasibilityRules.ts).

#[cfg(feature = "parallel")]
use rayon::prelude::*;
use rustc_hash::FxHashMap;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeasibilityOutput {
    pub values: Vec<f64>,
    pub non_converged: bool,
}

const DEGENERATE_PIVOTS_BEFORE_BLAND: usize = 32;
const SIMPLEX_TOLERANCE: f64 = 1e-10;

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
    let mut component_rows = vec![false; m];
    for i in 0..m {
        let mut row_pos_sum = 0.0;
        let mut has_negative = false;
        for &(_, coefficient) in &row_groups[i] {
            has_negative |= coefficient < 0.0;
            if coefficient > 0.0 {
                row_pos_sum += coefficient;
            }
        }
        active_rows[i] =
            !row_pos_sum.is_finite() || row_pos_sum > available[i] - 1e-9 * available[i].max(1.0);
        // Keep component membership for objective scaling, solver choice and pivot limits.
        component_rows[i] = active_rows[i] || has_negative;
    }
    let mut fractions = vec![0.0; g];
    let mut visited_groups = vec![false; g];
    let mut visited_rows = vec![false; m];
    let mut jobs = Vec::new();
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
                if !component_rows[i] || visited_rows[i] {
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
        jobs.push((comp_groups, comp_rows));
    }
    let solve = |(comp_groups, mut comp_rows): (Vec<usize>, Vec<usize>)|
        -> Result<(Vec<usize>, Vec<f64>, bool), String> {
        let gc = comp_groups.len();
        let mc = comp_rows.len();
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
        let limit = comp_max_pivots.unwrap_or_else(|| default_pivot_limit(gc + mc));
        let comp_values: Vec<f64> = comp_groups.iter().map(|&gi| group_values[gi]).collect();
        let mut rhs: Vec<f64> = comp_rows
            .iter()
            .map(|&i| available[i] / row_scale[i])
            .collect();
        let mut initial = vec![0.0; gc];
        let (pivots, complete) = advance_box_bounds(
            &comp_groups,
            &comp_rows,
            &group_rows,
            &row_scale,
            &comp_values,
            &mut rhs,
            &mut initial,
            limit,
        );
        if complete || pivots == limit {
            return Ok((comp_groups, initial, pivots == limit));
        }

        let mut rhs_iter = rhs.into_iter();
        let mut pivot_rhs = Vec::with_capacity(mc);
        comp_rows.retain(|&i| {
            let value = rhs_iter.next().unwrap();
            if active_rows[i]
                || !value.is_finite()
                || !row_scale[i].is_finite()
                || row_groups[i]
                    .iter()
                    .any(|&(_, coefficient)| !coefficient.is_finite())
            {
                pivot_rhs.push(value);
                true
            } else {
                false
            }
        });
        let mc = comp_rows.len();
        let width = gc + mc;
        let mut tableau = vec![0.0; mc * width];
        let mut support = TableauSupport::new(gc, mc);
        for local_i in 0..mc {
            tableau[local_i * width + gc + local_i] = 1.0;
            support.set(local_i, gc + local_i, true);
        }
        for (local_gi, &gi) in comp_groups.iter().enumerate() {
            for &(i, coefficient) in &group_rows[gi] {
                if let Ok(local_i) = comp_rows.binary_search(&i) {
                    let value = coefficient / row_scale[i];
                    tableau[local_i * width + local_gi] = value;
                    if value != 0.0 {
                        support.set(local_i, local_gi, true);
                    }
                }
            }
        }
        let (comp_fractions, comp_non_converged) = solve_tableau_from_bounds(
            gc,
            mc,
            tableau,
            pivot_rhs,
            &comp_values,
            limit - pivots,
            initial,
            support,
        )?;
        Ok((comp_groups, comp_fractions, comp_non_converged))
    };
    let mut non_converged = false;
    for result in crate::map_ordered(jobs, solve) {
        let (groups, component_fractions, limited) = result?;
        non_converged |= limited;
        for (gi, fraction) in groups.into_iter().zip(component_fractions) {
            fractions[gi] = fraction;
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

fn default_pivot_limit(width: usize) -> usize {
    1024.max(10 * width)
}

fn objective_scale(values: &[f64]) -> f64 {
    values.iter().copied().fold(1.0, f64::max)
}

// While the slacks are basic, changing a variable to its upper bound only
// changes RHS entries in its sparse column. A tie at one still pivots.
fn advance_box_bounds(
    groups: &[usize],
    rows: &[usize],
    group_rows: &[Vec<(usize, f64)>],
    row_scale: &[f64],
    objectives: &[f64],
    rhs: &mut [f64],
    initial: &mut [f64],
    limit: usize,
) -> (usize, bool) {
    let scale = objective_scale(objectives);
    if !scale.is_finite() || rhs.iter().any(|value| !value.is_finite()) {
        return (0, false);
    }
    let mut candidates: Vec<_> = objectives
        .iter()
        .enumerate()
        .map(|(index, objective)| (index, objective / scale))
        .filter(|&(_, improvement)| improvement > SIMPLEX_TOLERANCE)
        .collect();
    candidates.sort_unstable_by(|&(a, av), &(b, bv)| bv.total_cmp(&av).then_with(|| a.cmp(&b)));

    let mut column = Vec::new();
    for (pivots, &(local_group, _)) in candidates.iter().enumerate() {
        if pivots == limit {
            return (pivots, false);
        }
        column.clear();
        for &(row, coefficient) in &group_rows[groups[local_group]] {
            let Ok(local_row) = rows.binary_search(&row) else {
                continue;
            };
            let movement = coefficient / row_scale[row];
            let after = rhs[local_row] - movement;
            if !after.is_finite()
                || (movement > SIMPLEX_TOLERANCE && rhs[local_row] / movement <= 1.0)
            {
                return (pivots, false);
            }
            column.push((local_row, after));
        }
        for &(row, after) in &column {
            rhs[row] = after;
        }
        initial[local_group] = 1.0;
    }
    (candidates.len(), true)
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
    coefficients: Vec<f64>,
    values: Vec<f64>,
    objectives: &[f64],
    maximum_pivots: Option<usize>,
) -> Result<(Vec<f64>, bool), String> {
    let support = TableauSupport::from_coefficients(n, m, &coefficients);
    solve_tableau_from_bounds(
        n,
        m,
        coefficients,
        values,
        objectives,
        maximum_pivots.unwrap_or_else(|| default_pivot_limit(n + m)),
        vec![0.0; n],
        support,
    )
}

fn set_support(bits: &mut [u64], index: usize, present: bool) {
    let mask = 1 << (index % 64);
    let word = &mut bits[index / 64];
    if present {
        *word |= mask;
    } else {
        *word &= !mask;
    }
}

fn support_indices(bits: &[u64]) -> impl Iterator<Item = usize> + '_ {
    bits.iter().enumerate().flat_map(|(word, &bits)| {
        let mut remaining = bits;
        std::iter::from_fn(move || {
            if remaining == 0 {
                return None;
            }
            let bit = remaining.trailing_zeros() as usize;
            remaining &= remaining - 1;
            Some(word * 64 + bit)
        })
    })
}

struct TableauSupport {
    rows: Vec<Vec<u64>>,
    columns: Vec<Vec<u64>>,
}

impl TableauSupport {
    fn new(n: usize, m: usize) -> Self {
        let width = n + m;
        Self {
            rows: vec![vec![0; width.div_ceil(64)]; m],
            columns: vec![vec![0; m.div_ceil(64)]; width],
        }
    }

    fn from_coefficients(n: usize, m: usize, coefficients: &[f64]) -> Self {
        let mut support = Self::new(n, m);
        for (i, row) in coefficients.chunks((n + m).max(1)).enumerate() {
            for (j, &coefficient) in row.iter().enumerate() {
                if coefficient != 0.0 {
                    support.set(i, j, true);
                }
            }
        }
        support
    }

    #[inline]
    fn set(&mut self, row: usize, column: usize, present: bool) {
        set_support(&mut self.rows[row], column, present);
        set_support(&mut self.columns[column], row, present);
    }
}

#[inline]
fn improving(reduced: f64, bound: f64) -> bool {
    let direction = if bound == 0.0 { 1.0 } else { -1.0 };
    reduced * direction > SIMPLEX_TOLERANCE
}

#[inline]
fn eliminate_row(
    row: &mut [f64],
    entering: usize,
    pivot_columns: &[(usize, f64)],
    mut update_support: impl FnMut(usize, bool),
) {
    let factor = row[entering];
    if factor.abs() < 1e-15 {
        return;
    }
    for &(column, value) in pivot_columns {
        let was_present = row[column] != 0.0;
        row[column] -= factor * value;
        let present = row[column] != 0.0;
        if was_present != present {
            update_support(column, present);
        }
    }
}

fn solve_tableau_from_bounds(
    n: usize,
    m: usize,
    mut coefficients: Vec<f64>,
    mut values: Vec<f64>,
    objectives: &[f64],
    limit: usize,
    mut nonbasic: Vec<f64>,
    mut support: TableauSupport,
) -> Result<(Vec<f64>, bool), String> {
    let width = n + m;
    let mut basic: Vec<usize> = (0..m).map(|i| n + i).collect();
    let mut is_basic = vec![false; width];
    for &j in &basic {
        is_basic[j] = true;
    }
    nonbasic.resize(width, 0.0);
    let mut reduced = vec![0.0_f64; width];
    let obj_scale = objective_scale(objectives);
    for j in 0..n {
        reduced[j] = objectives[j] / obj_scale;
    }

    let tolerance = SIMPLEX_TOLERANCE;
    let upper = |j: usize| if j < n { 1.0 } else { f64::INFINITY };

    let mut degenerate_streak = 0usize;
    let mut pivot_columns = Vec::with_capacity(64);
    let mut pivot_rows = Vec::with_capacity(64);
    let mut entering_candidates = vec![0; width.div_ceil(64)];
    for j in 0..n {
        if improving(reduced[j], nonbasic[j]) {
            set_support(&mut entering_candidates, j, true);
        }
    }
    let mut negative_zero_rows: BTreeSet<_> = values
        .iter()
        .enumerate()
        .filter_map(|(i, value)| (value.to_bits() == (-0.0_f64).to_bits()).then_some(i))
        .collect();

    for _pivot in 0..limit {
        let bland = degenerate_streak >= DEGENERATE_PIVOTS_BEFORE_BLAND;
        let mut entering: Option<usize> = None;
        let mut direction = 1.0_f64;
        let mut improvement = tolerance;
        for j in support_indices(&entering_candidates) {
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
        pivot_rows.clear();
        pivot_rows.extend(support_indices(&support.columns[ent]));
        for &i in &pivot_rows {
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
        // Implicit zero movements matter only for a negative-zero RHS.
        negative_zero_rows.retain(|&i| {
            let coefficient = coefficients[i * width + ent];
            if coefficient == 0.0 {
                values[i] -= coefficient * direction * step;
            }
            values[i].to_bits() == (-0.0_f64).to_bits()
        });
        for &i in &pivot_rows {
            values[i] -= coefficients[i * width + ent] * direction * step;
            if values[i].to_bits() == (-0.0_f64).to_bits() {
                negative_zero_rows.insert(i);
            } else {
                negative_zero_rows.remove(&i);
            }
        }
        let Some(lv) = leaving else {
            nonbasic[ent] = entering_value;
            set_support(
                &mut entering_candidates,
                ent,
                improving(reduced[ent], entering_value),
            );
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
        for column in support_indices(&support.rows[lv]) {
            pivot_row[column] /= pivot_value;
            pivot_columns.push((column, pivot_row[column]));
        }
        for &(column, value) in &pivot_columns {
            if value == 0.0 {
                support.set(lv, column, false);
            }
        }
        #[cfg(feature = "parallel")]
        let parallel_rows = pivot_rows.len() >= 16 && crate::pool().current_num_threads() > 1;
        #[cfg(not(feature = "parallel"))]
        let parallel_rows = false;

        if parallel_rows {
            #[cfg(feature = "parallel")]
            {
                let mut rows = Vec::with_capacity(pivot_rows.len() - 1);
                let mut remaining = coefficients.as_mut_slice();
                let mut offset = 0;
                for &i in &pivot_rows {
                    if i != lv {
                        let (_, tail) = remaining.split_at_mut((i - offset) * width);
                        let (row, tail) = tail.split_at_mut(width);
                        rows.push((i, row));
                        remaining = tail;
                        offset = i + 1;
                    }
                }
                let changes: Vec<_> = crate::pool().install(|| {
                    rows.par_chunks_mut(8)
                        .map(|chunk| {
                            let mut updates = Vec::new();
                            for (i, row) in chunk {
                                eliminate_row(row, ent, &pivot_columns, |column, present| {
                                    updates.push((*i, column, present));
                                });
                            }
                            updates
                        })
                        .collect()
                });
                for (i, column, present) in changes.into_iter().flatten() {
                    support.set(i, column, present);
                }
            }
        } else {
            for &i in &pivot_rows {
                if i != lv {
                    eliminate_row(
                        &mut coefficients[i * width..(i + 1) * width],
                        ent,
                        &pivot_columns,
                        |column, present| support.set(i, column, present),
                    );
                }
            }
        }
        let cost = reduced[ent];
        if cost != 0.0 {
            for &(column, value) in &pivot_columns {
                reduced[column] -= cost * value;
                if !is_basic[column] {
                    set_support(
                        &mut entering_candidates,
                        column,
                        improving(reduced[column], nonbasic[column]),
                    );
                }
            }
        }
        values[lv] = entering_value;
        if entering_value.to_bits() == (-0.0_f64).to_bits() {
            negative_zero_rows.insert(lv);
        } else {
            negative_zero_rows.remove(&lv);
        }
        nonbasic[ent] = 0.0;
        is_basic[old_basic] = false;
        is_basic[ent] = true;
        set_support(&mut entering_candidates, ent, false);
        set_support(
            &mut entering_candidates,
            old_basic,
            improving(reduced[old_basic], nonbasic[old_basic]),
        );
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
    fn pruning_a_mixed_recipe_row_preserves_the_simplex_fraction_bits() {
        let sparse = feasible_production_sparse(
            &[0, 2, 4],
            &[0, 1, 0, 1],
            &[3.0, 0.1, 2.0, -0.1],
            &[3.1, 1.0],
            &[3.0, 1.0],
            0,
        )
        .unwrap();
        let fractions = sparse
            .iter()
            .map(|value| value.to_bits())
            .collect::<Vec<_>>();
        assert_eq!(
            fractions,
            [1.0_f64.to_bits(), 0.050000000000000155_f64.to_bits(), 0]
        );
    }

    #[test]
    fn sparse_bipartite_cycles_keep_exact_optimal_fractions() {
        let pairs = 48;
        let mut columns = vec![0];
        let mut row_indices = Vec::new();
        let mut objectives = Vec::new();
        for i in 0..pairs {
            for (right, objective) in [(i, 3.0), ((i + 1) % pairs, 1.0)] {
                row_indices.extend([i, pairs + right]);
                columns.push(row_indices.len() as u32);
                objectives.push(objective);
            }
        }
        let solution = feasible_production_sparse(
            &columns,
            &row_indices,
            &vec![1.0; row_indices.len()],
            &vec![0.75; 2 * pairs as usize],
            &objectives,
            0,
        )
        .unwrap();
        assert_eq!(solution[2 * pairs as usize].to_bits(), 0);
        for fractions in solution[..2 * pairs as usize].chunks_exact(2) {
            assert_eq!(fractions[0].to_bits(), 0.75_f64.to_bits());
            assert_eq!(fractions[1].to_bits(), 0);
        }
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

    fn assert_bound_replay(objectives: &[f64], rhs: &[f64], rows: &[&[f64]], limit: usize) {
        let n = objectives.len();
        let m = rhs.len();
        let width = n + m;
        let mut tableau = vec![0.0; m * width];
        let mut columns = vec![Vec::new(); n];
        for (i, row) in rows.iter().enumerate() {
            tableau[i * width + n + i] = 1.0;
            for (j, &coefficient) in row.iter().enumerate() {
                tableau[i * width + j] = coefficient;
                if coefficient != 0.0 {
                    columns[j].push((i, coefficient));
                }
            }
        }
        let expected =
            solve_tableau(n, m, tableau.clone(), rhs.to_vec(), objectives, Some(limit)).unwrap();
        let mut rhs = rhs.to_vec();
        let mut initial = vec![0.0; n];
        let (pivots, complete) = advance_box_bounds(
            &(0..n).collect::<Vec<_>>(),
            &(0..m).collect::<Vec<_>>(),
            &columns,
            &vec![1.0; m],
            objectives,
            &mut rhs,
            &mut initial,
            limit,
        );
        let support = TableauSupport::from_coefficients(n, m, &tableau);
        let actual = if complete || pivots == limit {
            (initial, pivots == limit)
        } else {
            solve_tableau_from_bounds(
                n,
                m,
                tableau,
                rhs,
                objectives,
                limit - pivots,
                initial,
                support,
            )
            .unwrap()
        };
        assert_eq!(actual.1, expected.1);
        for (&a, &b) in actual.0.iter().zip(&expected.0) {
            assert_eq!(a.to_bits(), b.to_bits());
        }
        let objective = |fractions: &[f64]| -> u64 {
            fractions
                .iter()
                .zip(objectives)
                .map(|(x, value)| x * value)
                .sum::<f64>()
                .to_bits()
        };
        assert_eq!(objective(&actual.0), objective(&expected.0));
    }

    #[test]
    fn sparse_bound_replay_matches_dense_bits_for_random_programs() {
        let mut seed = 12009317_u32;
        let mut random = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed >> 16
        };
        for case in 0..400 {
            let n = 2 + (random() % 12) as usize;
            let m = 2 + (random() % 10) as usize;
            let values: Vec<_> = (0..n).map(|_| (random() % 19) as f64 * 0.73).collect();
            let rows: Vec<Vec<_>> = (0..m)
                .map(|_| {
                    (0..n)
                        .map(|_| match random() % 8 {
                            k @ 0..=2 => (k as f64 - 1.5) * 0.17,
                            3 => 1.0,
                            _ => 0.0,
                        })
                        .collect()
                })
                .collect();
            let rhs: Vec<_> = (0..m).map(|_| (random() % 6) as f64 * 0.41).collect();
            let rows: Vec<_> = rows.iter().map(Vec::as_slice).collect();
            assert_bound_replay(&values, &rhs, &rows, 300);
            assert_bound_replay(&values, &rhs, &rows, case % 6 + 1);
        }
    }

    #[test]
    fn sparse_bound_replay_preserves_cycles_and_solver_tolerance() {
        let rows: &[&[f64]] = &[
            &[1.0, -1.0, 0.0, 0.0],
            &[0.0, 1.0, -1.0, 0.0],
            &[-1.0, 0.0, 1.0, 0.0],
            &[0.0, -0.75, 0.0, 1e-10],
        ];
        for available in [0.0, 1.0, 1.0 + f64::EPSILON, 1.0 - f64::EPSILON] {
            assert_bound_replay(
                &[1.2, 0.4, 1.2, 1e-11],
                &[available, 0.0, 0.0, 0.0],
                rows,
                100,
            );
        }
        assert_eq!(
            feasible_production_sparse(&[0, 1], &[0], &[-1.0], &[-0.1], &[1.0], 0).unwrap_err(),
            "Invalid production resource constraint"
        );
    }

    #[test]
    fn a_dominating_column_can_change_dense_primal_bits_when_fixed_early() {
        let (original, _) = solve_tableau(
            2,
            1,
            vec![1.0, -0.1 / 3.0, 1.0],
            vec![0.2 / 3.0],
            &[2.0, 1.0],
            None,
        )
        .unwrap();
        let eliminated = (0.2_f64 + 0.1) / 3.0;
        assert_eq!(original[0].to_bits(), 0.1_f64.to_bits());
        assert_ne!(original[0].to_bits(), eliminated.to_bits());
    }
}
