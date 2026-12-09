mod demand_curve;
mod electricity;
mod fair_share;
mod feasibility;
#[cfg(feature = "parallel")]
mod parallel;
mod pool;
mod settle;
mod settle_bin;
mod types;
mod whole_purchases;

pub use feasibility::feasible_production_sparse;
#[cfg(feature = "parallel")]
pub use parallel::pool;
pub use settle_bin::{settle_producer_market_bin_core, PreparedBinMarketCore};

pub fn feasible_production_json(input_json: &str) -> Result<String, String> {
    let input: feasibility::FeasibilityInput = serde_json::from_str(input_json)
        .map_err(|e| format!("feasible_production parse error: {}", e))?;
    let out = feasibility::feasible_production(&input)?;
    serde_json::to_string(&out).map_err(|e| format!("feasible_production serialize error: {}", e))
}

pub fn settle_producer_market_json(input_json: &str) -> Result<String, String> {
    let input: types::SettleProducerMarketInput = serde_json::from_str(input_json)
        .map_err(|e| format!("settle_producer_market parse error: {}", e))?;
    let out = settle::settle_producer_market(&input)?;
    serde_json::to_string(&out)
        .map_err(|e| format!("settle_producer_market serialize error: {}", e))
}

#[cfg(feature = "parallel")]
fn map_ordered<T: Send, U: Send>(items: Vec<T>, map: impl Fn(T) -> U + Sync + Send) -> Vec<U> {
    if items.len() > 1 && pool().current_num_threads() > 1 {
        use rayon::prelude::*;
        return pool().install(|| items.into_par_iter().map(map).collect());
    }
    items.into_iter().map(map).collect()
}

#[cfg(not(feature = "parallel"))]
fn map_ordered<T, U>(items: Vec<T>, map: impl Fn(T) -> U) -> Vec<U> {
    items.into_iter().map(map).collect()
}
