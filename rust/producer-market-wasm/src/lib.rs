mod demand_curve;
mod electricity;
mod fair_share;
mod feasibility;
mod pool;
mod settle;
mod settle_bin;
mod types;
mod whole_purchases;

use wasm_bindgen::prelude::*;

pub use settle_bin::PreparedBinMarket;

#[wasm_bindgen]
pub fn feasible_production_json(input_json: &str) -> Result<String, JsValue> {
    let input: feasibility::FeasibilityInput = serde_json::from_str(input_json)
        .map_err(|e| JsValue::from_str(&format!("feasible_production parse error: {}", e)))?;
    let out = feasibility::feasible_production(&input).map_err(|e| JsValue::from_str(&e))?;
    serde_json::to_string(&out)
        .map_err(|e| JsValue::from_str(&format!("feasible_production serialize error: {}", e)))
}

#[wasm_bindgen]
pub fn feasible_production_sparse_bin(
    col_ptr: &[u32], row_idx: &[u32], vals: &[f64], available: &[f64],
    values: &[f64], max_pivots: u32,
) -> Result<Vec<f64>, JsValue> {
    feasibility::feasible_production_sparse(col_ptr, row_idx, vals, available, values, max_pivots)
        .map_err(|e| JsValue::from_str(&e))
}

#[wasm_bindgen]
pub fn settle_producer_market_json(input_json: &str) -> Result<String, JsValue> {
    let input: types::SettleProducerMarketInput = serde_json::from_str(input_json)
        .map_err(|e| JsValue::from_str(&format!("settle_producer_market parse error: {}", e)))?;
    let out = settle::settle_producer_market(&input).map_err(|e| JsValue::from_str(&e))?;
    serde_json::to_string(&out)
        .map_err(|e| JsValue::from_str(&format!("settle_producer_market serialize error: {}", e)))
}

#[wasm_bindgen]
pub fn settle_producer_market_bin(u32s: &[u32], f64s: &[f64]) -> Result<Vec<u8>, JsValue> {
    settle_bin::settle_producer_market_bin(u32s, f64s).map_err(|e| JsValue::from_str(&e))
}
