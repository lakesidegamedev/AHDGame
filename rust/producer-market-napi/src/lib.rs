use napi::bindgen_prelude::{Buffer, Float64Array, Uint32Array, Uint8Array};
use napi::{Error, Result};
use napi_derive::napi;
use producer_market_core::{self as core, PreparedBinMarketCore};
use rayon::prelude::*;
use sha2::{Digest, Sha256};

#[napi]
pub struct PreparedBinMarket(Option<PreparedBinMarketCore>);

impl PreparedBinMarket {
    fn market(&self) -> Result<&PreparedBinMarketCore> {
        self.0
            .as_ref()
            .ok_or_else(|| Error::from_reason("Prepared market has been freed"))
    }

    fn market_mut(&mut self) -> Result<&mut PreparedBinMarketCore> {
        self.0
            .as_mut()
            .ok_or_else(|| Error::from_reason("Prepared market has been freed"))
    }
}

#[napi]
impl PreparedBinMarket {
    #[napi(js_name = "free")]
    pub fn free(&mut self) {
        self.0 = None;
    }
    #[napi(constructor)]
    pub fn new(u32s: Uint32Array, f64s: Float64Array) -> Result<Self> {
        PreparedBinMarketCore::new(&u32s, &f64s)
            .map(Some)
            .map(Self)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "set_flags")]
    pub fn set_flags(&mut self, hflags: u32, whole_units_enabled: bool) -> Result<()> {
        self.market_mut()?.set_flags(hflags, whole_units_enabled);
        Ok(())
    }

    #[napi(js_name = "set_trade_flow_kinds")]
    pub fn set_trade_flow_kinds(
        &mut self,
        order_kinds: Uint32Array,
        kind_count: u32,
    ) -> Result<()> {
        self.market_mut()?
            .set_trade_flow_kinds(&order_kinds, kind_count)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "set_contract_pairs")]
    pub fn set_contract_pairs(&mut self, pairs: Uint32Array) -> Result<()> {
        self.market_mut()?
            .set_contract_pairs(&pairs)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "contract_pair_flows")]
    pub fn contract_pair_flows(&self) -> Result<Float64Array> {
        Ok(self.market()?.contract_pair_flows().into())
    }

    #[napi(js_name = "patch_offers")]
    pub fn patch_offers(&mut self, idxs: Uint32Array, avail: Float64Array) -> Result<()> {
        self.market_mut()?
            .patch_offers(&idxs, &avail)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "patch_orders")]
    pub fn patch_orders(
        &mut self,
        idxs: Uint32Array,
        units: Float64Array,
        max_spend: Float64Array,
    ) -> Result<()> {
        self.market_mut()?
            .patch_orders(&idxs, &units, &max_spend)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "patch_qty_groups")]
    pub fn patch_qty_groups(&mut self, idxs: Uint32Array, max_units: Float64Array) -> Result<()> {
        self.market_mut()?
            .patch_qty_groups(&idxs, &max_units)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "patch_spend_groups")]
    pub fn patch_spend_groups(&mut self, idxs: Uint32Array, max_spend: Float64Array) -> Result<()> {
        self.market_mut()?
            .patch_spend_groups(&idxs, &max_spend)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "patch_cash")]
    pub fn patch_cash(&mut self, cash: Float64Array) -> Result<()> {
        self.market_mut()?
            .patch_cash(&cash)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "patch_credit")]
    pub fn patch_credit(&mut self, idxs: Uint32Array, credit: Float64Array) -> Result<()> {
        self.market_mut()?
            .patch_credit(&idxs, &credit)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "patch_spillover")]
    pub fn patch_spillover(&mut self, units: Float64Array) -> Result<()> {
        self.market_mut()?
            .patch_spillover(&units)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "settle_planning")]
    pub fn settle_planning(&mut self) -> Result<Float64Array> {
        self.market_mut()?
            .settle_planning()
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "settle_credit")]
    pub fn settle_credit(&mut self) -> Result<Float64Array> {
        self.market_mut()?
            .settle_credit()
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "settle_compact_credit")]
    pub fn settle_compact_credit(&mut self, seeded_fills: bool) -> Result<Float64Array> {
        self.market_mut()?
            .settle_compact_credit(seeded_fills)
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "read_planning_outputs")]
    pub fn read_planning_outputs(&self) -> Result<Float64Array> {
        self.market()?
            .read_planning_outputs()
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "settle_store")]
    pub fn settle_store(&mut self, record_compact_fallback: bool) -> Result<Float64Array> {
        self.market_mut()?
            .settle_store(record_compact_fallback)
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "settle_full")]
    pub fn settle_full(&mut self, flags: u32) -> Result<Uint8Array> {
        self.market_mut()?
            .settle_full(flags)
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "settle_compact_preview")]
    pub fn settle_compact_preview(&mut self, seeded_fills: bool) -> Result<Float64Array> {
        self.market_mut()?
            .settle_compact_preview(seeded_fills)
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "read_compact_preview")]
    pub fn read_compact_preview(&self) -> Result<Float64Array> {
        self.market()?
            .read_compact_preview()
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "encode_last_output")]
    pub fn encode_last_output(&self) -> Result<Uint8Array> {
        self.market()?
            .encode_last_output()
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "trade_flow_summary")]
    pub fn trade_flow_summary(
        &self,
        order_kinds: Uint32Array,
        kind_count: u32,
    ) -> Result<Float64Array> {
        self.market()?
            .trade_flow_summary(&order_kinds, kind_count)
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "wide_seeded_fills")]
    pub fn wide_seeded_fills(&self, wide_book_ids: Uint32Array) -> Result<Float64Array> {
        Ok(self.market()?.wide_seeded_fills(&wide_book_ids).into())
    }
}

#[napi(js_name = "feasible_production_json")]
pub fn feasible_production_json(input_json: String) -> Result<String> {
    core::feasible_production_json(&input_json).map_err(Error::from_reason)
}

#[napi(js_name = "feasible_production_sparse_bin")]
pub fn feasible_production_sparse_bin(
    col_ptr: Uint32Array,
    row_idx: Uint32Array,
    vals: Float64Array,
    available: Float64Array,
    values: Float64Array,
    max_pivots: u32,
) -> Result<Float64Array> {
    core::feasible_production_sparse(&col_ptr, &row_idx, &vals, &available, &values, max_pivots)
        .map(Into::into)
        .map_err(Error::from_reason)
}

#[napi(js_name = "settle_producer_market_json")]
pub fn settle_producer_market_json(input_json: String) -> Result<String> {
    core::settle_producer_market_json(&input_json).map_err(Error::from_reason)
}

#[napi(js_name = "settle_producer_market_bin")]
pub fn settle_producer_market_bin(u32s: Uint32Array, f64s: Float64Array) -> Result<Uint8Array> {
    core::settle_producer_market_bin_core(&u32s, &f64s)
        .map(Into::into)
        .map_err(Error::from_reason)
}

#[napi(object)]
pub struct HashedCompressedChunk {
    pub id: String,
    pub data: Buffer,
}

#[napi(js_name = "hash_and_compress_chunks")]
pub fn hash_and_compress_chunks(
    chunks: Vec<Uint8Array>,
    level: i32,
) -> Result<Vec<HashedCompressedChunk>> {
    let slices: Vec<&[u8]> = chunks.iter().map(AsRef::as_ref).collect();
    let encoded = core::pool().install(|| {
        slices
            .par_iter()
            .map_init(
                || zstd::bulk::Compressor::new(level),
                |compressor, bytes| {
                    let compressor = compressor.as_mut().map_err(|error| error.to_string())?;
                    let id = format!("{:x}", Sha256::digest(bytes));
                    let data = compressor
                        .compress(bytes)
                        .map_err(|error| error.to_string())?;
                    Ok((id, data))
                },
            )
            .collect::<std::result::Result<Vec<_>, String>>()
    });
    let encoded = encoded.map_err(Error::from_reason)?;
    Ok(encoded
        .into_iter()
        .map(|(id, data)| HashedCompressedChunk {
            id,
            data: data.into(),
        })
        .collect())
}

#[napi(js_name = "backend_info")]
pub fn backend_info() -> String {
    format!("napi:threads={}", core::pool().current_num_threads())
}
