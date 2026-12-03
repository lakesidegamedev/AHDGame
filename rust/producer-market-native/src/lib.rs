use napi_derive::napi;
use producer_market_wasm::{feasible_production_core, settle_producer_market_core};

#[napi(js_name = "feasible_production_json")]
pub fn feasible_production_json(input: String) -> napi::Result<String> {
    feasible_production_core(&input).map_err(napi::Error::from_reason)
}

#[napi(js_name = "settle_producer_market_json")]
pub fn settle_producer_market_json(input: String) -> napi::Result<String> {
    settle_producer_market_core(&input).map_err(napi::Error::from_reason)
}
