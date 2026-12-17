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
    let mut sparse_rows = vec![Vec::new(); m];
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
                sparse_rows[i].push((j, vals[k]));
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
    let mut row_groups: Vec<Vec<(usize, f64)>> = vec![Vec::new(); m];
    let mut group_rows: Vec<Vec<(usize, f64)>> = vec![Vec::new(); g];
    let mut entries = Vec::new();
    for (gi, cols) in members.iter().enumerate() {
        let j = cols[0];
        let count = cols.len() as f64;
        group_values[gi] *= count;
        entries.clear();
        entries.reserve(col_ptr[j + 1] as usize - col_ptr[j] as usize);
        for k in col_ptr[j] as usize..col_ptr[j + 1] as usize {
            let i = row_idx[k] as usize;
            let coefficient = vals[k] * count;
            row_scale[i] = row_scale[i].max(coefficient.abs());
            entries.push((i, coefficient));
        }
        entries.sort_by_key(|&(i, _)| i);
        for &(i, coefficient) in &entries {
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
    let mut row_local_idx = vec![usize::MAX; m];
    let mut retained_row_idx = vec![usize::MAX; m];
    for (_, rows) in &jobs {
        let mut next_retained = 0;
        for (local, &row) in rows.iter().enumerate() {
            row_local_idx[row] = local;
            if active_rows[row]
                || !(available[row] / row_scale[row]).is_finite()
                || !row_scale[row].is_finite()
                || row_groups[row]
                    .iter()
                    .any(|&(_, coefficient)| !coefficient.is_finite())
            {
                retained_row_idx[row] = next_retained;
                next_retained += 1;
            }
        }
    }
    let solve = |(comp_groups, comp_rows): (Vec<usize>, Vec<usize>)|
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
        let mut deferred_flips = Vec::new();
        let (pivots, complete) = advance_box_bounds(
            &comp_groups,
            &row_local_idx,
            &group_rows,
            &row_scale,
            &comp_values,
            &mut rhs,
            &mut initial,
            limit,
            Some((&retained_row_idx, &mut deferred_flips)),
        );
        if complete || pivots == limit {
            return Ok((comp_groups, initial, pivots == limit));
        }

        let pivot_rhs: Vec<_> = comp_rows.iter().zip(rhs)
            .filter_map(|(&row, rhs)| (retained_row_idx[row] != usize::MAX).then_some(rhs))
            .collect();
        let mc = pivot_rhs.len();
        let mut tableau = Tableau::new(gc, mc);
        for (local_gi, &gi) in comp_groups.iter().enumerate() {
            for &(row, coefficient) in &group_rows[gi] {
                let local = retained_row_idx[row];
                if local != usize::MAX {
                    tableau.set(local, local_gi, coefficient / row_scale[row]);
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
            &deferred_flips,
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
    row_local_idx: &[usize],
    group_rows: &[Vec<(usize, f64)>],
    row_scale: &[f64],
    objectives: &[f64],
    rhs: &mut [f64],
    initial: &mut [f64],
    limit: usize,
    mut deferred_flips: Option<(&[usize], &mut Vec<usize>)>,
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
    let mut pivots = 0;
    let mut deferred = false;
    for (local_group, _) in candidates {
        if pivots == limit {
            return (pivots, false);
        }
        let entries = &group_rows[groups[local_group]];
        // Once a basis pivot is needed, only advance columns that vanish from
        // the retained tableau. Their upper bound cannot shift active rows.
        if deferred
            && !deferred_flips
                .as_ref()
                .is_some_and(|(rows, _)| entries.iter().all(|&(row, _)| rows[row] == usize::MAX))
        {
            continue;
        }
        column.clear();
        let mut tight = false;
        for &(row, coefficient) in entries {
            let local_row = row_local_idx[row];
            if local_row == usize::MAX {
                continue;
            }
            let movement = coefficient / row_scale[row];
            let after = rhs[local_row] - movement;
            if !after.is_finite()
                || (movement > SIMPLEX_TOLERANCE && rhs[local_row] / movement <= 1.0)
            {
                tight = true;
                break;
            }
            column.push((local_row, after));
        }
        if tight {
            if deferred_flips.is_none() {
                return (pivots, false);
            }
            deferred = true;
            continue;
        }
        for &(row, after) in &column {
            rhs[row] = after;
        }
        if deferred {
            deferred_flips.as_mut().unwrap().1.push(local_group);
        } else {
            initial[local_group] = 1.0;
            pivots += 1;
        }
    }
    (pivots, !deferred)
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

    let mut tableau = Tableau::new(n, m);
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
            tableau.set(i, j, c.coefficients[j] / scale);
        }
        values.push(c.available / scale);
    }

    let objectives: Vec<f64> = input
        .activities
        .iter()
        .map(|activity| activity.value)
        .collect();
    let (result, non_converged) = solve_tableau_from_bounds(
        n,
        m,
        tableau,
        values,
        &objectives,
        input
            .maximum_pivots
            .unwrap_or_else(|| default_pivot_limit(width)),
        vec![0.0; n],
        &[],
    )?;
    Ok(FeasibilityOutput {
        values: reconcile_production(result, &input.constraints),
        non_converged,
    })
}

#[cfg(test)]
fn solve_tableau(
    n: usize,
    m: usize,
    coefficients: Vec<f64>,
    values: Vec<f64>,
    objectives: &[f64],
    maximum_pivots: Option<usize>,
) -> Result<(Vec<f64>, bool), String> {
    let tableau = Tableau::from_dense(n, m, &coefficients);
    solve_tableau_from_bounds(
        n,
        m,
        tableau,
        values,
        objectives,
        maximum_pivots.unwrap_or_else(|| default_pivot_limit(n + m)),
        vec![0.0; n],
        &[],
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

struct Tableau {
    coefficients: Vec<f64>,
    col_cap: usize,
    physical_columns: Vec<usize>,
    width: usize,
    row_stride: usize,
    column_stride: usize,
    by_row: Vec<u64>,
    by_column: Vec<u64>,
}

impl Tableau {
    fn new(n: usize, m: usize) -> Self {
        let col_cap = n + m;
        let row_stride = col_cap.div_ceil(64);
        let column_stride = m.div_ceil(64);
        let mut physical_columns: Vec<_> = (0..n).collect();
        physical_columns.resize(col_cap, usize::MAX);
        Self {
            coefficients: vec![0.0; m * col_cap],
            col_cap,
            physical_columns,
            width: n,
            row_stride,
            column_stride,
            by_row: vec![0; row_stride * m],
            by_column: vec![0; column_stride * col_cap],
        }
    }

    #[cfg(test)]
    fn from_dense(n: usize, m: usize, coefficients: &[f64]) -> Self {
        let mut tableau = Self::new(n, m);
        for (i, row) in coefficients.chunks((n + m).max(1)).enumerate() {
            for (j, &coefficient) in row[..n].iter().enumerate() {
                tableau.set(i, j, coefficient);
            }
        }
        tableau
    }

    #[inline]
    fn set(&mut self, row: usize, column: usize, value: f64) {
        let physical = self.physical_columns[column];
        self.coefficients[row * self.col_cap + physical] = value;
        if value != 0.0 {
            self.mark(row, column, true);
        }
    }

    fn materialize_slack(&mut self, row: usize, column: usize) {
        if self.physical_columns[column] == usize::MAX {
            self.physical_columns[column] = self.width;
            self.width += 1;
            self.set(row, column, 1.0);
        }
    }

    #[inline]
    fn mark(&mut self, row: usize, column: usize, present: bool) {
        set_support(&mut self.by_row[row * self.row_stride..], column, present);
        set_support(
            &mut self.by_column[column * self.column_stride..],
            row,
            present,
        );
    }

    fn rows_for(&self, column: usize) -> &[u64] {
        let start = column * self.column_stride;
        &self.by_column[start..start + self.column_stride]
    }
}

#[inline]
fn improving(reduced: f64, bound: f64) -> bool {
    let direction = if bound == 0.0 { 1.0 } else { -1.0 };
    reduced * direction > SIMPLEX_TOLERANCE
}

// A dense pivot can touch almost every activity in dozens of rows.
// Coalesce consecutive logical and physical columns once for the pivot.
// Slack columns are materialized out of order, so check both coordinates.
#[derive(Default)]
struct PivotSpans {
    values: Vec<f64>,
    runs: Vec<(usize, usize, usize)>,
}

impl PivotSpans {
    fn prepare(&mut self, columns: &[(usize, usize, f64)], pivot: &[f64], row_count: usize) {
        self.runs.clear();
        if row_count < 8 || columns.len() < pivot.len() / 2 {
            return;
        }
        self.values.clear();
        self.values.extend_from_slice(pivot);
        for run in columns.chunk_by(|a, b| a.0 + 1 == b.0 && a.1 + 1 == b.1) {
            self.runs.push((run[0].0, run[0].1, run.len()));
        }
    }
}

#[inline]
fn eliminate_row(
    row: &mut [f64],
    entering: usize,
    pivot_columns: &[(usize, usize, f64)],
    spans: &PivotSpans,
    mut update_support: impl FnMut(usize, bool),
) {
    let factor = row[entering];
    if factor.abs() < 1e-15 {
        return;
    }
    if !spans.runs.is_empty() {
        for &(column, start, len) in &spans.runs {
            let values = &spans.values[start..start + len];
            for (offset, (cell, &value)) in
                row[start..start + len].iter_mut().zip(values).enumerate()
            {
                let was_present = *cell != 0.0;
                *cell -= factor * value;
                let present = *cell != 0.0;
                if was_present != present {
                    update_support(column + offset, present);
                }
            }
        }
        return;
    }
    for &(column, physical, value) in pivot_columns {
        let was_present = row[physical] != 0.0;
        row[physical] -= factor * value;
        let present = row[physical] != 0.0;
        if was_present != present {
            update_support(column, present);
        }
    }
}

// A bound flip changes only one column. Reuse the best improving column
// in each untouched support word instead of rescanning every candidate.
// Visit words and bits in ascending order to retain the first exact tie.
struct EnteringCandidates {
    words: Vec<u64>,
    best: Vec<Option<(usize, f64)>>,
}

impl EnteringCandidates {
    fn new(width: usize) -> Self {
        let count = width.div_ceil(64);
        Self {
            words: vec![0; count],
            best: vec![None; count],
        }
    }

    #[inline]
    fn update(&mut self, column: usize, present: bool) {
        let word = column / 64;
        // A reduced cost can change even when its support bit stays set.
        if present || self.best[word].is_some_and(|(best, _)| best == column) {
            self.best[word] = None;
        }
        set_support(&mut self.words, column, present);
    }

    fn choose(&mut self, reduced: &[f64], bounds: &[f64], bland: bool) -> Option<usize> {
        if bland {
            return support_indices(&self.words).next();
        }
        let mut entering = None;
        let mut improvement = SIMPLEX_TOLERANCE;
        for (word, (&bits, best)) in self.words.iter().zip(&mut self.best).enumerate() {
            if bits == 0 {
                continue;
            }
            if best.is_none() {
                let mut remaining = bits;
                let mut score = SIMPLEX_TOLERANCE;
                while remaining != 0 {
                    let j = word * 64 + remaining.trailing_zeros() as usize;
                    remaining &= remaining - 1;
                    let direction = if bounds[j] == 0.0 { 1.0 } else { -1.0 };
                    let gain = reduced[j] * direction;
                    if gain > score {
                        score = gain;
                        *best = Some((j, gain));
                    }
                }
            }
            if let Some((j, gain)) = *best {
                if gain > improvement {
                    improvement = gain;
                    entering = Some(j);
                }
            }
        }
        entering
    }
}

fn solve_tableau_from_bounds(
    n: usize,
    m: usize,
    mut tableau: Tableau,
    mut values: Vec<f64>,
    objectives: &[f64],
    limit: usize,
    mut nonbasic: Vec<f64>,
    deferred_flips: &[usize],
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
    let mut spans = PivotSpans::default();
    let mut pivot_columns = Vec::with_capacity(64);
    let mut pivot_rows = Vec::with_capacity(64);
    let mut entering_candidates = EnteringCandidates::new(width);
    for j in 0..n {
        if improving(reduced[j], nonbasic[j]) {
            entering_candidates.update(j, true);
        }
    }
    let mut slack_only = vec![false; n];
    for &column in deferred_flips {
        slack_only[column] = true;
    }
    let mut negative_zero_rows: BTreeSet<_> = values
        .iter()
        .enumerate()
        .filter_map(|(i, value)| (value.to_bits() == (-0.0_f64).to_bits()).then_some(i))
        .collect();

    for _pivot in 0..limit {
        let bland = degenerate_streak >= DEGENERATE_PIVOTS_BEFORE_BLAND;
        let entering = entering_candidates.choose(&reduced, &nonbasic, bland);
        let Some(ent) = entering else {
            let mut result = nonbasic[..n].to_vec();
            for i in 0..m {
                if basic[i] < n {
                    result[basic[i]] = values[i];
                }
            }
            return Ok((result, false));
        };

        // A prechecked slack-only bound flip still consumes its original pivot
        // slot, preserving the pivot cap and the degeneracy counter.
        if ent < n && slack_only[ent] {
            debug_assert!(tableau.rows_for(ent).iter().all(|&bits| bits == 0));
            nonbasic[ent] = 1.0;
            degenerate_streak = 0;
            entering_candidates.update(ent, false);
            continue;
        }
        let direction = if nonbasic[ent] == 0.0 { 1.0 } else { -1.0 };
        let mut step = upper(ent);
        let mut leaving: Option<usize> = None;
        pivot_rows.clear();
        pivot_rows.extend(support_indices(tableau.rows_for(ent)));
        let ent_physical = tableau.physical_columns[ent];
        let col_cap = tableau.col_cap;
        for &i in &pivot_rows {
            let movement = tableau.coefficients[i * col_cap + ent_physical] * direction;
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
            let coefficient = tableau.coefficients[i * col_cap + ent_physical];
            if coefficient == 0.0 {
                values[i] -= coefficient * direction * step;
            }
            values[i].to_bits() == (-0.0_f64).to_bits()
        });
        for &i in &pivot_rows {
            values[i] -= tableau.coefficients[i * col_cap + ent_physical] * direction * step;
            if values[i].to_bits() == (-0.0_f64).to_bits() {
                negative_zero_rows.insert(i);
            } else {
                negative_zero_rows.remove(&i);
            }
        }
        let Some(lv) = leaving else {
            nonbasic[ent] = entering_value;
            entering_candidates.update(ent, improving(reduced[ent], entering_value));
            continue;
        };
        let old_basic = basic[lv];
        nonbasic[old_basic] = if old_basic >= n || values[lv] < 0.5 * upper(old_basic) {
            0.0
        } else {
            upper(old_basic)
        };

        tableau.materialize_slack(lv, old_basic);
        let pivot_row_start = lv * col_cap;
        let pivot_value = tableau.coefficients[pivot_row_start + ent_physical];
        pivot_columns.clear();
        let row_start = lv * tableau.row_stride;
        for column in support_indices(&tableau.by_row[row_start..row_start + tableau.row_stride]) {
            let physical = tableau.physical_columns[column];
            let v = tableau.coefficients[pivot_row_start + physical] / pivot_value;
            tableau.coefficients[pivot_row_start + physical] = v;
            pivot_columns.push((column, physical, v));
        }
        for &(column, _, value) in &pivot_columns {
            if value == 0.0 {
                tableau.mark(lv, column, false);
            }
        }
        #[cfg(feature = "parallel")]
        // Hand off only when the pivot has enough coefficient updates to
        // amortize dispatch and gathering the changed support bits.
        let parallel_rows = pivot_rows.len() >= 16
            && pivot_rows.len().saturating_mul(pivot_columns.len()) >= 65536
            && crate::pool().current_num_threads() > 1;
        #[cfg(not(feature = "parallel"))]
        let parallel_rows = false;

        spans.prepare(
            &pivot_columns,
            &tableau.coefficients[pivot_row_start..pivot_row_start + col_cap],
            pivot_rows.len(),
        );
        if parallel_rows {
            #[cfg(feature = "parallel")]
            {
                let mut rows = Vec::with_capacity(pivot_rows.len() - 1);
                let mut remaining = tableau.coefficients.as_mut_slice();
                let mut offset = 0;
                for &i in &pivot_rows {
                    if i != lv {
                        let (_, rest) = remaining.split_at_mut((i - offset) * col_cap);
                        let (row, tail) = rest.split_at_mut(col_cap);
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
                                eliminate_row(
                                    row,
                                    ent_physical,
                                    &pivot_columns,
                                    &spans,
                                    |column, present| {
                                        updates.push((*i, column, present));
                                    },
                                );
                            }
                            updates
                        })
                        .collect()
                });
                for (i, column, present) in changes.into_iter().flatten() {
                    tableau.mark(i, column, present);
                }
            }
        } else {
            for &i in &pivot_rows {
                if i != lv {
                    let row_stride = tableau.row_stride;
                    let column_stride = tableau.column_stride;
                    let by_row = &mut tableau.by_row[i * row_stride..];
                    let by_column = &mut tableau.by_column;
                    eliminate_row(
                        &mut tableau.coefficients[i * col_cap..(i + 1) * col_cap],
                        ent_physical,
                        &pivot_columns,
                        &spans,
                        |column, present| {
                            set_support(by_row, column, present);
                            set_support(&mut by_column[column * column_stride..], i, present);
                        },
                    );
                }
            }
        }
        let cost = reduced[ent];
        if cost != 0.0 {
            for &(column, _, value) in &pivot_columns {
                reduced[column] -= cost * value;
                if !is_basic[column] {
                    entering_candidates
                        .update(column, improving(reduced[column], nonbasic[column]));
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
        entering_candidates.update(ent, false);
        entering_candidates.update(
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
    fn pivot_spans_preserve_sparse_updates_with_gaps_and_reordered_slack() {
        let pivot = [1.0, 0.25, 0.0, 2.0, -0.5, 0.75, -1.0, 3.0];
        let columns = [(0, 0), (1, 1), (3, 3), (4, 4), (5, 7), (6, 5), (7, 6)]
            .map(|(column, physical)| (column, physical, pivot[physical]));
        let apply = |spans: &PivotSpans| {
            let mut row = [2.0_f64, 0.0, -0.0, 4.0, 0.5, 1.5, 0.0, 6.0];
            let mut changed = Vec::new();
            eliminate_row(&mut row, 0, &columns, spans, |column, present| {
                changed.push((column, present));
            });
            (row.map(f64::to_bits), changed)
        };
        let mut spans = PivotSpans::default();
        let sparse = apply(&spans);
        spans.prepare(&columns, &pivot, 32);
        assert_eq!(spans.runs, vec![(0, 0, 2), (3, 3, 2), (5, 7, 1), (6, 5, 2)]);
        assert_eq!(apply(&spans), sparse);
        spans.prepare(&columns[..1], &pivot, 32);
        assert!(spans.runs.is_empty());
        assert_eq!(apply(&spans), sparse);
    }

    #[test]
    fn entering_candidates_match_full_scan_after_cost_changes_flips_and_ties() {
        let mut candidates = EnteringCandidates::new(193);
        let mut costs = [0.0; 193];
        let mut bounds = [0.0; 193];
        let mut seed = 41_u32;
        for i in 0..4000 {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let j = seed as usize % costs.len();
            costs[j] = ((seed >> 8) % 13) as f64 - 6.0;
            if i % 3 == 0 {
                bounds[j] = 1.0 - bounds[j];
            }
            candidates.update(j, improving(costs[j], bounds[j]));
            for bland in [false, true] {
                let mut expected = None;
                let mut score = SIMPLEX_TOLERANCE;
                for k in 0..costs.len() {
                    let gain = costs[k] * if bounds[k] == 0.0 { 1.0 } else { -1.0 };
                    if gain > score {
                        expected = Some(k);
                        score = gain;
                        if bland {
                            break;
                        }
                    }
                }
                assert_eq!(candidates.choose(&costs, &bounds, bland), expected);
            }
        }
    }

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
    fn slack_bound_after_tight_row_preserves_pivot_limit() {
        let objectives = [3.0, 2.0, 1.0];
        let available = [0.5, 10.0];
        for limit in 1..=4 {
            let dense = feasible_production(&FeasibilityInput {
                activities: objectives
                    .iter()
                    .enumerate()
                    .map(|(i, &value)| Activity {
                        id: i.to_string(),
                        value,
                    })
                    .collect(),
                constraints: vec![
                    Constraint {
                        available: available[0],
                        coefficients: vec![1.0, 0.0, 1.0],
                    },
                    Constraint {
                        available: available[1],
                        coefficients: vec![-1.0, 1.0, 0.0],
                    },
                ],
                maximum_pivots: Some(limit),
            })
            .unwrap();
            let sparse = feasible_production_sparse(
                &[0, 2, 3, 4],
                &[0, 1, 1, 0],
                &[1.0, -1.0, 1.0, 1.0],
                &available,
                &objectives,
                limit as u32,
            )
            .unwrap();
            assert_eq!(dense.values, sparse[..3]);
            assert_eq!(dense.non_converged, sparse[3] == 1.0);
        }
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
            None,
        );
        let tableau = Tableau::from_dense(n, m, &tableau);
        let actual = if complete || pivots == limit {
            (initial, pivots == limit)
        } else {
            solve_tableau_from_bounds(n, m, tableau, rhs, objectives, limit - pivots, initial, &[])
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
