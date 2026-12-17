use indexmap::IndexMap;
use rustc_hash::{FxHashMap, FxHashSet};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridLink {
    pub id: String,
    pub from: String,
    pub to: String,
    pub capacity: f64,
    pub loss: f64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub source: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ElectricityNetwork {
    pub version: String,
    pub year: i64,
    pub mode: String, // "off" | "shadow" | "enforced"
    pub links: Vec<GridLink>,
    #[serde(default)]
    pub notes: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridLineUse {
    pub id: String,
    pub dispatched: f64,
    pub capacity: f64,
    pub loss_units: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GridMarketSummary {
    pub dispatched: f64,
    pub delivered: f64,
    pub losses: f64,
    pub lines: Vec<GridLineUse>,
}

#[derive(Clone, Debug)]
pub struct GridPathEdge {
    pub id: String,
    pub retention_before: f64,
}

#[derive(Clone, Debug)]
pub struct GridPath {
    pub edges: Vec<GridPathEdge>,
    pub retention: f64,
}

/// Exact port of `gridZone` in `electricityNetwork/rules/network.ts`.
pub fn grid_zone(country_id: Option<&str>, state_id: Option<&str>) -> Option<String> {
    let c = country_id?.trim().to_ascii_uppercase();
    if c.is_empty() {
        return None;
    }
    let raw = state_id.unwrap_or("").to_ascii_uppercase();
    let prefix_u = format!("{}_", c);
    let prefix_d = format!("{}-", c);
    let s = if raw.starts_with(&prefix_u) || raw.starts_with(&prefix_d) {
        &raw[c.len() + 1..]
    } else {
        raw.as_str()
    };
    let mapped = match (c.as_str(), s) {
        ("US", "AK") => Some("US:AK"),
        ("US", "HI") => Some("US:HI"),
        ("CA", "NU") => Some("CA:NU"),
        ("CA", "NT") => Some("CA:NT"),
        ("CA", "YT") => Some("CA:YT"),
        ("CA", "NL") => Some("CA:NL"),
        ("UK", "NIR") | ("UK", "NI") => Some("UK:NIR"),
        _ => None,
    };
    Some(mapped.map(|x| x.to_string()).unwrap_or(c))
}

struct AdjEdge {
    id: String,
    to: String,
    loss: f64,
}

pub struct GridLedger {
    links_order: Vec<GridLink>,
    links_map: FxHashMap<String, GridLink>,
    pub remaining: FxHashMap<String, f64>,
    adjacency: FxHashMap<String, Vec<AdjEdge>>,
    used: FxHashMap<String, (f64, f64)>, // (dispatched, loss_units)
    cache: FxHashMap<(String, String), Option<GridPath>>,
    dispatched: f64,
    delivered: f64,
}

impl GridLedger {
    pub fn new(network: &ElectricityNetwork) -> Result<Self, String> {
        let mut links_map = FxHashMap::default();
        let mut remaining = FxHashMap::default();
        let mut adjacency: FxHashMap<String, Vec<AdjEdge>> = FxHashMap::default();
        for l in &network.links {
            if remaining.contains_key(&l.id)
                || !l.capacity.is_finite()
                || l.capacity < 0.0
                || !l.loss.is_finite()
                || l.loss < 0.0
                || l.loss >= 1.0
                || l.from == l.to
            {
                return Err("Invalid electricity link".to_string());
            }
            links_map.insert(l.id.clone(), l.clone());
            remaining.insert(l.id.clone(), l.capacity);
            adjacency.entry(l.from.clone()).or_default().push(AdjEdge {
                id: l.id.clone(),
                to: l.to.clone(),
                loss: l.loss,
            });
            adjacency.entry(l.to.clone()).or_default().push(AdjEdge {
                id: l.id.clone(),
                to: l.from.clone(),
                loss: l.loss,
            });
        }
        for list in adjacency.values_mut() {
            list.sort_by(|a, b| a.id.cmp(&b.id));
        }
        Ok(Self {
            links_order: network.links.clone(),
            links_map,
            remaining,
            adjacency,
            used: FxHashMap::default(),
            cache: FxHashMap::default(),
            dispatched: 0.0,
            delivered: 0.0,
        })
    }

    pub fn path(
        &mut self,
        from_country: Option<&str>,
        from_state: Option<&str>,
        to_country: Option<&str>,
        to_state: Option<&str>,
    ) -> Option<GridPath> {
        let a = grid_zone(from_country, from_state)?;
        let b = grid_zone(to_country, to_state)?;
        if a == b {
            return Some(GridPath {
                edges: Vec::new(),
                retention: 1.0,
            });
        }
        let key = (a.clone(), b.clone());
        if let Some(cached) = self.cache.get(&key) {
            return cached.clone();
        }
        let mut best: FxHashMap<String, f64> = FxHashMap::default();
        best.insert(a.clone(), 1.0);
        let mut prev: FxHashMap<String, (String, String, f64)> = FxHashMap::default();
        let mut pending: FxHashSet<String> = FxHashSet::default();
        pending.insert(a.clone());

        while !pending.is_empty() {
            let mut current = String::new();
            let mut value = -1.0_f64;
            for n in &pending {
                let v = *best.get(n).unwrap_or(&0.0);
                if v > value {
                    current = n.clone();
                    value = v;
                }
            }
            pending.remove(&current);
            if current == b {
                break;
            }
            if let Some(edges) = self.adjacency.get(&current) {
                for edge in edges {
                    if !(*self.remaining.get(&edge.id).unwrap_or(&0.0) > 1e-10) {
                        continue;
                    }
                    let next = value * (1.0 - edge.loss);
                    if next > *best.get(&edge.to).unwrap_or(&0.0) + 1e-12 {
                        best.insert(edge.to.clone(), next);
                        prev.insert(
                            edge.to.clone(),
                            (current.clone(), edge.id.clone(), edge.loss),
                        );
                        pending.insert(edge.to.clone());
                    }
                }
            }
        }
        if !best.contains_key(&b) {
            self.cache.insert(key, None);
            return None;
        }
        let mut backwards: Vec<(String, f64)> = Vec::new();
        let mut cur = b.clone();
        while cur != a {
            let (from, id, loss) = prev.get(&cur).expect("Invalid electricity path").clone();
            backwards.push((id, loss));
            cur = from;
        }
        backwards.reverse();
        let mut retention = 1.0_f64;
        let mut edges = Vec::with_capacity(backwards.len());
        for (id, loss) in backwards {
            edges.push(GridPathEdge {
                id,
                retention_before: retention,
            });
            retention *= 1.0 - loss;
        }
        let result = GridPath { edges, retention };
        self.cache.insert(key, Some(result.clone()));
        Some(result)
    }

    pub fn capacity(&self, path: &GridPath) -> f64 {
        let mut cap = f64::MAX;
        for e in &path.edges {
            let rem = *self.remaining.get(&e.id).unwrap_or(&0.0);
            let c = (rem * path.retention) / e.retention_before;
            if c < cap {
                cap = c;
            }
        }
        cap
    }

    pub fn take(&mut self, path: &GridPath, units: f64) -> Result<f64, String> {
        if !units.is_finite() || units < 0.0 {
            return Err("Invalid electricity delivery".to_string());
        }
        let sent = units / path.retention;
        if !sent.is_finite() || !(path.retention > 0.0) || path.retention > 1.0 {
            return Err("Invalid electricity path".to_string());
        }
        let mut entries: Vec<(String, f64, f64)> = Vec::with_capacity(path.edges.len());
        for e in &path.edges {
            let entry = sent * e.retention_before;
            let left = *self.remaining.get(&e.id).unwrap_or(&0.0);
            if !self.links_map.contains_key(&e.id)
                || !entry.is_finite()
                || entry < 0.0
                || entry > left + (left * 1e-10).max(1e-9)
            {
                return Err("Electricity link capacity exceeded".to_string());
            }
            entries.push((e.id.clone(), entry, left));
        }
        let mut invalidate = false;
        for (id, entry, left) in entries {
            self.remaining.insert(id.clone(), (left - entry).max(0.0));
            let loss = self.links_map.get(&id).unwrap().loss;
            let row = self.used.entry(id).or_insert((0.0, 0.0));
            row.0 += entry;
            row.1 += entry * loss;
            if left > 1e-10 && left - entry <= 1e-10 {
                invalidate = true;
            }
        }
        if invalidate {
            self.cache.clear();
        }
        self.dispatched += sent;
        self.delivered += units;
        Ok(sent)
    }

    pub fn summary(&self) -> GridMarketSummary {
        GridMarketSummary {
            dispatched: self.dispatched,
            delivered: self.delivered,
            losses: (self.dispatched - self.delivered).max(0.0),
            lines: self
                .links_order
                .iter()
                .map(|l| {
                    let (d, loss_u) = self.used.get(&l.id).copied().unwrap_or((0.0, 0.0));
                    GridLineUse {
                        id: l.id.clone(),
                        capacity: l.capacity,
                        dispatched: d,
                        loss_units: loss_u,
                    }
                })
                .collect(),
        }
    }
}

pub struct WeightedLimit {
    pub id: String,
    pub coefficient: f64,
    pub capacity: f64,
}

pub fn weighted_shares(
    weights: &[f64],
    limits: &[Vec<WeightedLimit>],
) -> Result<Vec<f64>, String> {
    if weights.len() != limits.len() || weights.iter().any(|w| !w.is_finite() || *w < 0.0) {
        return Err("Invalid grid allocation weights".to_string());
    }
    let mut demand: IndexMap<&str, f64> = IndexMap::new();
    let mut capacity: IndexMap<&str, f64> = IndexMap::new();
    for (i, rows) in limits.iter().enumerate() {
        for r in rows {
            if !r.coefficient.is_finite()
                || r.coefficient < 0.0
                || r.capacity < 0.0
                || r.capacity.is_nan()
            {
                return Err("Invalid grid allocation limit".to_string());
            }
            *demand.entry(r.id.as_str()).or_insert(0.0) += weights[i] * r.coefficient;
            let cap = capacity.entry(r.id.as_str()).or_insert(f64::INFINITY);
            if r.capacity < *cap {
                *cap = r.capacity;
            }
        }
    }
    let mut out = Vec::with_capacity(weights.len());
    for (i, &wanted) in weights.iter().enumerate() {
        let mut factor = 1.0_f64;
        for r in &limits[i] {
            let total = *demand.get(r.id.as_str()).unwrap_or(&0.0);
            if total > 0.0 {
                let cap = *capacity.get(r.id.as_str()).unwrap_or(&0.0);
                let f = cap / total;
                if f < factor {
                    factor = f;
                }
            }
        }
        out.push((wanted * factor.min(1.0)).max(0.0));
    }
    Ok(out)
}
