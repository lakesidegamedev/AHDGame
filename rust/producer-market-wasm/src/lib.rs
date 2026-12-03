mod demand_curve;
mod electricity;
mod fair_share;
mod feasibility;
mod pool;
mod settle;
mod types;
mod whole_purchases;

use wasm_bindgen::prelude::*;

pub fn feasible_production_core(input_json: &str) -> Result<String, String> {
    let input: feasibility::FeasibilityInput = serde_json::from_str(input_json)
        .map_err(|e| format!("feasible_production parse error: {}", e))?;
    let out = feasibility::feasible_production(&input)?;
    serde_json::to_string(&out).map_err(|e| format!("feasible_production serialize error: {}", e))
}

#[wasm_bindgen]
pub fn feasible_production_json(input_json: &str) -> Result<String, JsValue> {
    feasible_production_core(input_json).map_err(|e| JsValue::from_str(&e))
}

pub fn settle_producer_market_core(input_json: &str) -> Result<String, String> {
    let input: types::SettleProducerMarketInput = serde_json::from_str(input_json)
        .map_err(|e| format!("settle_producer_market parse error: {}", e))?;
    let out = settle::settle_producer_market(&input)?;
    serde_json::to_string(&out).map_err(|e| format!("settle_producer_market serialize error: {}", e))
}

#[wasm_bindgen]
pub fn settle_producer_market_json(input_json: &str) -> Result<String, JsValue> {
    settle_producer_market_core(input_json).map_err(|e| JsValue::from_str(&e))
}
