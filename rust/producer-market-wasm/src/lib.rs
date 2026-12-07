use producer_market_core::{self as core, PreparedBinMarketCore};
use wasm_bindgen::prelude::*;

fn js_error(error: String) -> JsValue {
    JsValue::from_str(&error)
}

#[wasm_bindgen]
pub struct PreparedBinMarket(PreparedBinMarketCore);

#[wasm_bindgen]
impl PreparedBinMarket {
    #[wasm_bindgen(constructor)]
    pub fn new(u32s: &[u32], f64s: &[f64]) -> Result<PreparedBinMarket, JsValue> {
        PreparedBinMarketCore::new(u32s, f64s)
            .map(Self)
            .map_err(js_error)
    }

    pub fn set_flags(&mut self, hflags: u32, whole_units_enabled: bool) {
        self.0.set_flags(hflags, whole_units_enabled)
    }

    pub fn set_trade_flow_kinds(
        &mut self,
        order_kinds: &[u32],
        kind_count: u32,
    ) -> Result<(), JsValue> {
        self.0
            .set_trade_flow_kinds(order_kinds, kind_count)
            .map_err(js_error)
    }

    pub fn set_contract_pairs(&mut self, pairs: &[u32]) -> Result<(), JsValue> {
        self.0.set_contract_pairs(pairs).map_err(js_error)
    }

    pub fn contract_pair_flows(&self) -> Vec<f64> {
        self.0.contract_pair_flows()
    }

    pub fn patch_offers(&mut self, idxs: &[u32], avail: &[f64]) -> Result<(), JsValue> {
        self.0.patch_offers(idxs, avail).map_err(js_error)
    }

    pub fn patch_orders(
        &mut self,
        idxs: &[u32],
        units: &[f64],
        max_spend: &[f64],
    ) -> Result<(), JsValue> {
        self.0
            .patch_orders(idxs, units, max_spend)
            .map_err(js_error)
    }

    pub fn patch_qty_groups(&mut self, idxs: &[u32], max_units: &[f64]) -> Result<(), JsValue> {
        self.0.patch_qty_groups(idxs, max_units).map_err(js_error)
    }

    pub fn patch_spend_groups(&mut self, idxs: &[u32], max_spend: &[f64]) -> Result<(), JsValue> {
        self.0.patch_spend_groups(idxs, max_spend).map_err(js_error)
    }

    pub fn patch_cash(&mut self, cash: &[f64]) -> Result<(), JsValue> {
        self.0.patch_cash(cash).map_err(js_error)
    }

    pub fn patch_credit(&mut self, idxs: &[u32], credit: &[f64]) -> Result<(), JsValue> {
        self.0.patch_credit(idxs, credit).map_err(js_error)
    }

    pub fn patch_spillover(&mut self, units: &[f64]) -> Result<(), JsValue> {
        self.0.patch_spillover(units).map_err(js_error)
    }

    pub fn settle_planning(&mut self) -> Result<Vec<f64>, JsValue> {
        self.0.settle_planning().map_err(js_error)
    }

    pub fn settle_credit(&mut self) -> Result<Vec<f64>, JsValue> {
        self.0.settle_credit().map_err(js_error)
    }

    pub fn settle_compact_credit(&mut self, seeded_fills: bool) -> Result<Vec<f64>, JsValue> {
        self.0.settle_compact_credit(seeded_fills).map_err(js_error)
    }

    pub fn read_planning_outputs(&self) -> Result<Vec<f64>, JsValue> {
        self.0.read_planning_outputs().map_err(js_error)
    }

    pub fn settle_store(&mut self, record_compact_fallback: bool) -> Result<Vec<f64>, JsValue> {
        self.0
            .settle_store(record_compact_fallback)
            .map_err(js_error)
    }

    pub fn settle_full(&mut self, flags: u32) -> Result<Vec<u8>, JsValue> {
        self.0.settle_full(flags).map_err(js_error)
    }

    pub fn settle_compact_preview(&mut self, seeded_fills: bool) -> Result<Vec<f64>, JsValue> {
        self.0
            .settle_compact_preview(seeded_fills)
            .map_err(js_error)
    }

    pub fn read_compact_preview(&self) -> Result<Vec<f64>, JsValue> {
        self.0.read_compact_preview().map_err(js_error)
    }

    pub fn encode_last_output(&self) -> Result<Vec<u8>, JsValue> {
        self.0.encode_last_output().map_err(js_error)
    }

    pub fn trade_flow_summary(
        &self,
        order_kinds: &[u32],
        kind_count: u32,
    ) -> Result<Vec<f64>, JsValue> {
        self.0
            .trade_flow_summary(order_kinds, kind_count)
            .map_err(js_error)
    }

    pub fn wide_seeded_fills(&self, wide_book_ids: &[u32]) -> Vec<f64> {
        self.0.wide_seeded_fills(wide_book_ids)
    }
}

#[wasm_bindgen]
pub fn feasible_production_json(input_json: &str) -> Result<String, JsValue> {
    core::feasible_production_json(input_json).map_err(js_error)
}

#[wasm_bindgen]
pub fn feasible_production_sparse_bin(
    col_ptr: &[u32],
    row_idx: &[u32],
    vals: &[f64],
    available: &[f64],
    values: &[f64],
    max_pivots: u32,
) -> Result<Vec<f64>, JsValue> {
    core::feasible_production_sparse(col_ptr, row_idx, vals, available, values, max_pivots)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn settle_producer_market_json(input_json: &str) -> Result<String, JsValue> {
    core::settle_producer_market_json(input_json).map_err(js_error)
}

#[wasm_bindgen]
pub fn settle_producer_market_bin(u32s: &[u32], f64s: &[f64]) -> Result<Vec<u8>, JsValue> {
    core::settle_producer_market_bin_core(u32s, f64s).map_err(js_error)
}
