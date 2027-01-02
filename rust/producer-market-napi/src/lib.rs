use napi::bindgen_prelude::{AsyncTask, Buffer, Either, Float64Array, Uint32Array, Uint8Array};
use napi::{Env, Error, JsString, Result, Task};
use napi_derive::napi;
use producer_market_core::{self as core, PreparedBinMarketCore};
use rayon::prelude::*;
use sha2::{Digest, Sha256};

mod lane_quotes;
mod receipt_table;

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

    #[napi(js_name = "settle_until_after_market")]
    pub fn settle_until_after_market(&mut self, flags: u32) -> Result<Float64Array> {
        self.market_mut()?
            .settle_until_after_market(flags)
            .map(Into::into)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "patch_after_market_orders")]
    pub fn patch_after_market_orders(
        &mut self,
        idxs: Uint32Array,
        units: Float64Array,
        max_spend: Float64Array,
    ) -> Result<()> {
        self.market_mut()?
            .patch_after_market_orders(&idxs, &units, &max_spend)
            .map_err(Error::from_reason)
    }

    #[napi(js_name = "finish_after_market")]
    pub fn finish_after_market(&mut self) -> Result<Uint8Array> {
        self.market_mut()?
            .finish_after_market()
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

pub struct EncodedChunk {
    id: String,
    data: Vec<u8>,
}

fn napi_chunks(chunks: Vec<EncodedChunk>) -> Vec<HashedCompressedChunk> {
    chunks
        .into_iter()
        .map(|chunk| HashedCompressedChunk {
            id: chunk.id,
            data: chunk.data.into(),
        })
        .collect()
}

#[napi(js_name = "hash_and_compress_chunks")]
pub fn hash_and_compress_chunks(
    chunks: Vec<Uint8Array>,
    level: i32,
) -> Result<Vec<HashedCompressedChunk>> {
    let slices: Vec<&[u8]> = chunks.iter().map(AsRef::as_ref).collect();
    compress_chunks(&slices, level)
        .map(napi_chunks)
        .map_err(Error::from_reason)
}

use std::cell::RefCell;

fn compress_with_tl_cctx(bytes: &[u8], level: i32) -> std::result::Result<Vec<u8>, String> {
    thread_local! {
        static TL_COMPRESSOR: RefCell<Option<(i32, zstd::bulk::Compressor<'static>)>> = const { RefCell::new(None) };
    }
    TL_COMPRESSOR.with(|cell| {
        let mut slot = cell.borrow_mut();
        let needs_new = !matches!(&*slot, Some((cached_level, _)) if *cached_level == level);
        if needs_new {
            let comp = zstd::bulk::Compressor::new(level).map_err(|error| error.to_string())?;
            *slot = Some((level, comp));
        }
        slot.as_mut()
            .unwrap()
            .1
            .compress(bytes)
            .map_err(|error| error.to_string())
    })
}

fn compress_chunk(
    bytes: &[u8],
    level: i32,
    digest: Option<&[u8]>,
) -> std::result::Result<EncodedChunk, String> {
    let computed;
    let digest = if let Some(digest) = digest {
        digest
    } else {
        computed = Sha256::digest(bytes);
        &computed[..]
    };
    let id = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(EncodedChunk {
        id,
        data: compress_with_tl_cctx(bytes, level)?,
    })
}

fn compress_chunks(
    chunks: &[impl AsRef<[u8]> + Sync],
    level: i32,
) -> std::result::Result<Vec<EncodedChunk>, String> {
    core::pool().install(|| {
        chunks
            .par_iter()
            .map_init(
                || zstd::bulk::Compressor::new(level),
                |compressor, chunk| {
                    let bytes = chunk.as_ref();
                    let compressor = compressor.as_mut().map_err(|error| error.to_string())?;
                    Ok(EncodedChunk {
                        id: format!("{:x}", Sha256::digest(bytes)),
                        data: compressor
                            .compress(bytes)
                            .map_err(|error| error.to_string())?,
                    })
                },
            )
            .collect::<std::result::Result<Vec<_>, String>>()
    })
}

pub struct CompressChunks {
    chunks: Vec<Vec<u8>>,
    level: i32,
}

impl Task for CompressChunks {
    type Output = Vec<EncodedChunk>;
    type JsValue = Vec<HashedCompressedChunk>;

    fn compute(&mut self) -> Result<Self::Output> {
        compress_chunks(&self.chunks, self.level).map_err(Error::from_reason)
    }

    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(napi_chunks(output))
    }
}

#[napi(js_name = "hash_and_compress_chunks_async")]
pub fn hash_and_compress_chunks_async(
    chunks: Vec<Uint8Array>,
    level: i32,
) -> AsyncTask<CompressChunks> {
    AsyncTask::new(CompressChunks {
        chunks: chunks.iter().map(|bytes| bytes.to_vec()).collect(),
        level,
    })
}

#[napi(object)]
pub struct PackedFillStrings {
    pub bytes: Buffer,
    pub offsets: Uint32Array,
}

#[napi(js_name = "supports_packed_fill_strings")]
pub fn supports_packed_fill_strings() -> bool {
    true
}

#[napi(object)]
pub struct BinaryFills {
    pub fills_u32: Uint32Array,
    pub fills_f64: Float64Array,
    pub sup_offsets: Uint32Array,
    pub sup_elems: Uint32Array,
    pub order_ids: Either<Vec<JsString>, PackedFillStrings>,
    pub country_strings: Either<Vec<JsString>, PackedFillStrings>,
    pub state_strings: Either<Vec<JsString>, PackedFillStrings>,
    pub book_strings: Either<Vec<JsString>, PackedFillStrings>,
    pub offer_ids: Either<Vec<JsString>, PackedFillStrings>,
}

#[napi(object)]
pub struct FillChunkOptions {
    pub rows_per_chunk: u32,
    pub rows_per_segment: u32,
    pub max_dictionary_bytes: u32,
    pub level: i32,
}

pub struct EncodeBinaryFills {
    fills: receipt::Fills,
    options: FillChunkOptions,
}

impl Task for EncodeBinaryFills {
    type Output = Option<Vec<EncodedChunk>>;
    type JsValue = Option<Vec<HashedCompressedChunk>>;

    fn compute(&mut self) -> Result<Self::Output> {
        self.fills.encode(&self.options).map_err(Error::from_reason)
    }

    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output.map(napi_chunks))
    }
}

#[napi(js_name = "encode_binary_fills_chunks")]
pub fn encode_binary_fills_chunks(
    source: BinaryFills,
    options: FillChunkOptions,
) -> Result<AsyncTask<EncodeBinaryFills>> {
    fn read_strings(source: Either<Vec<JsString>, PackedFillStrings>) -> Result<receipt::Strings> {
        match source {
            Either::A(strings) => strings
                .into_iter()
                .map(|string| {
                    let mut units: Vec<u16> = string.into_utf16()?.into();
                    units.pop();
                    Ok(units)
                })
                .collect::<Result<Vec<_>>>()
                .map(receipt::Strings::Utf16),
            Either::B(packed) => Ok(receipt::Strings::Utf8(
                packed.bytes.to_vec(),
                packed.offsets.to_vec(),
            )),
        }
    }
    Ok(AsyncTask::new(EncodeBinaryFills {
        fills: receipt::Fills {
            uints: source.fills_u32.to_vec(),
            floats: source.fills_f64.to_vec(),
            offsets: source.sup_offsets.to_vec(),
            elements: source.sup_elems.to_vec(),
            dictionaries: [
                read_strings(source.order_ids)?,
                read_strings(source.country_strings)?,
                read_strings(source.state_strings)?,
                read_strings(source.book_strings)?,
                read_strings(source.offer_ids)?,
            ],
        },
        options,
    }))
}

#[napi(js_name = "backend_info")]
pub fn backend_info() -> String {
    format!("napi:threads={}", core::pool().current_num_threads())
}

mod receipt {
    use super::*;
    use std::fmt::Write;

    const MAGIC: &[u8; 5] = b"\0PRF1";
    const OMITTED: u32 = u32::MAX;
    const NAMES: [&str; 5] = ["orderIds", "countries", "states", "books", "supSetTable"];

    pub(super) enum Strings {
        Utf16(Vec<Vec<u16>>),
        Utf8(Vec<u8>, Vec<u32>),
    }

    impl Strings {
        fn json(&self) -> Option<Vec<String>> {
            match self {
                Self::Utf16(values) => Some(
                    values
                        .par_iter()
                        .map(|units| {
                            json_string(units.len(), char::decode_utf16(units.iter().copied()))
                        })
                        .collect(),
                ),
                Self::Utf8(bytes, offsets) => {
                    if offsets.first() != Some(&0)
                        || offsets.last().copied().map(|end| end as usize) != Some(bytes.len())
                    {
                        return None;
                    }
                    offsets
                        .par_windows(2)
                        .map(|range| {
                            let bytes = bytes.get(range[0] as usize..range[1] as usize)?;
                            let value = std::str::from_utf8(bytes).ok()?;
                            Some(json_string(value.len(), value.chars().map(Ok)))
                        })
                        .collect()
                }
            }
        }
    }

    pub(super) struct Fills {
        pub uints: Vec<u32>,
        pub floats: Vec<f64>,
        pub offsets: Vec<u32>,
        pub elements: Vec<u32>,
        pub dictionaries: [Strings; 5],
    }

    fn json_string(
        length: usize,
        chars: impl Iterator<Item = std::result::Result<char, std::char::DecodeUtf16Error>>,
    ) -> String {
        let mut json = String::with_capacity(length + 2);
        json.push('"');
        for value in chars {
            match value {
                Ok('"') => json.push_str("\\\""),
                Ok('\\') => json.push_str("\\\\"),
                Ok('\x08') => json.push_str("\\b"),
                Ok('\x09') => json.push_str("\\t"),
                Ok('\x0a') => json.push_str("\\n"),
                Ok('\x0c') => json.push_str("\\f"),
                Ok('\x0d') => json.push_str("\\r"),
                Ok(c) if c < ' ' => write!(json, "\\u{:04x}", c as u32).unwrap(),
                Ok(c) => json.push(c),
                Err(e) => write!(json, "\\u{:04x}", e.unpaired_surrogate()).unwrap(),
            }
        }
        json.push('"');
        json
    }

    fn json_array<'a>(items: impl IntoIterator<Item = &'a str>) -> String {
        let mut json = String::from("[");
        for (index, item) in items.into_iter().enumerate() {
            if index != 0 {
                json.push(',');
            }
            json.push_str(item);
        }
        json.push(']');
        json
    }

    struct Dictionaries<'a> {
        values: &'a [Vec<String>; 5],
        ids: [std::collections::HashMap<u32, u32>; 5],
    }

    struct Segment {
        start: usize,
        header: Vec<u8>,
        rows: Vec<[u32; 8]>,
    }

    #[derive(Debug)]
    enum InvalidSegment {
        Row,
        DictionaryTooLarge,
    }

    impl<'a> Dictionaries<'a> {
        fn new(values: &'a [Vec<String>; 5]) -> Self {
            Self {
                values,
                ids: Default::default(),
            }
        }

        fn segment(
            &mut self,
            fills: &Fills,
            start: usize,
            end: usize,
            options: &FillChunkOptions,
        ) -> std::result::Result<Segment, InvalidSegment> {
            let max_dictionary = options.max_dictionary_bytes as usize;
            let mut estimate = 64;
            for ids in &mut self.ids {
                ids.clear();
            }
            let mut values: [Vec<&str>; 5] = Default::default();
            let mut rows = Vec::with_capacity(end - start);
            for row in start..end {
                let u = &fills.uints[row * 8..][..8];
                let f = &fills.floats[row * 3..][..3];
                let flags = u[1];
                let tier = (flags >> 4) & 3;
                let valid_float =
                    |value: f64| value.is_finite() && value.to_bits() != (-0.0f64).to_bits();
                if u[0] == OMITTED
                    || flags & !63 != 0
                    || flags & 8 != 0 && tier > 2
                    || !valid_float(f[0])
                    || !valid_float(f[1])
                    || !(f[2].is_nan() || valid_float(f[2]))
                {
                    return Err(InvalidSegment::Row);
                }
                let mut intern = |column: usize, source: u32| {
                    if source == OMITTED {
                        return Some(OMITTED);
                    }
                    let value = self.values[column].get(source as usize)?;
                    let id = self.ids[column].entry(source).or_insert_with(|| {
                        let target = &mut values[column];
                        let id = target.len() as u32;
                        target.push(value);
                        estimate += value.len() + 1;
                        id
                    });
                    Some(*id)
                };
                let mapped = (|| {
                    let order = intern(0, u[0])?;
                    let seller = intern(1, u[2])?;
                    let buyer = intern(1, u[3])?;
                    let state = intern(2, u[4])?;
                    let book = intern(3, u[5])?;
                    let suppliers = intern(4, u[6])?;
                    let home = if flags & 2 != 0 { buyer } else { OMITTED };
                    let encoded_flags =
                        (flags & 7) | if flags & 8 != 0 { (tier + 1) << 3 } else { 0 };
                    Some([
                        order,
                        encoded_flags,
                        seller,
                        buyer,
                        state,
                        home,
                        book,
                        suppliers,
                    ])
                })();
                rows.push(mapped.ok_or(InvalidSegment::Row)?);
                if estimate > max_dictionary.saturating_sub(64_000) {
                    break;
                }
            }
            let mut header = Vec::from(MAGIC.as_slice());
            header.extend_from_slice(b"\0{");
            for (index, (name, values)) in NAMES.into_iter().zip(values).enumerate() {
                if index != 0 {
                    header.push(b',');
                }
                header.extend_from_slice(format!("\"{name}\":").as_bytes());
                header.extend_from_slice(json_array(values).as_bytes());
            }
            header.push(b'}');
            if header.len() > max_dictionary {
                return Err(InvalidSegment::DictionaryTooLarge);
            }
            Ok(Segment {
                start,
                header,
                rows,
            })
        }

        fn append_range(
            &mut self,
            fills: &Fills,
            start: usize,
            end: usize,
            options: &FillChunkOptions,
            segments: &mut Vec<Segment>,
        ) -> Option<usize> {
            match self.segment(fills, start, end, options) {
                Ok(segment) => {
                    let next = start + segment.rows.len();
                    segments.push(segment);
                    Some(next)
                }
                Err(InvalidSegment::DictionaryTooLarge) if end - start > 1024 => {
                    let mid = start + (end - start) / 2;
                    let mut cursor = start;
                    while cursor < mid {
                        cursor = self.append_range(fills, cursor, mid, options, segments)?;
                    }
                    self.append_range(fills, cursor, end, options, segments)
                }
                Err(_) => None,
            }
        }
    }

    impl Fills {
        pub(super) fn encode(
            &self,
            options: &FillChunkOptions,
        ) -> std::result::Result<Option<Vec<EncodedChunk>>, String> {
            let count = self.uints.len() / 8;
            let chunk_size = options.rows_per_chunk as usize;
            let segment_size = options.rows_per_segment as usize;
            if count < 129
                || self.uints.len() != count * 8
                || self.floats.len() != count * 3
                || chunk_size == 0
                || segment_size == 0
                || options.max_dictionary_bytes == 0
            {
                return Ok(None);
            }
            core::pool().install(|| {
                let [Some(orders), Some(countries), Some(states), Some(books), Some(offers)] =
                    self.dictionaries.each_ref().map(Strings::json)
                else {
                    return Ok(None);
                };
                let supplier_sets = self
                    .offsets
                    .par_windows(2)
                    .map(|offsets| {
                        let range = offsets[0] as usize..offsets[1] as usize;
                        let ids = self
                            .elements
                            .get(range)?
                            .iter()
                            .map(|&id| offers.get(id as usize).map(String::as_str))
                            .collect::<Option<Vec<_>>>()?;
                        Some(json_array(ids))
                    })
                    .collect::<Option<Vec<_>>>();
                let Some(supplier_sets) = supplier_sets else {
                    return Ok(None);
                };
                let values = [orders, countries, states, books, supplier_sets];
                let aligned = (0..count.div_ceil(segment_size))
                    .into_par_iter()
                    .map_init(
                        || Dictionaries::new(&values),
                        |dict, index| {
                            let start = index * segment_size;
                            let end = start.saturating_add(segment_size).min(count);
                            let segment = dict.segment(self, start, end, options).ok()?;
                            (segment.rows.len() == end - start).then_some(segment)
                        },
                    )
                    .collect::<Option<Vec<_>>>();
                let segments = if let Some(segments) = aligned {
                    segments
                } else {
                    // A split dictionary moves the next boundary with it.
                    let mut dict = Dictionaries::new(&values);
                    let mut segments = Vec::new();
                    let mut start = 0;
                    while start < count {
                        let Some(next) = dict.append_range(
                            self,
                            start,
                            start.saturating_add(segment_size).min(count),
                            options,
                            &mut segments,
                        ) else {
                            return Ok(None);
                        };
                        start = next;
                    }
                    segments
                };
                let chunks = segments
                    .into_par_iter()
                    .map(|segment| {
                        let digest = Sha256::digest(&segment.header);
                        let mut chunks = vec![compress_chunk(
                            &segment.header,
                            options.level,
                            Some(&digest[..]),
                        )?];
                        let data = segment
                            .rows
                            .par_chunks(chunk_size)
                            .enumerate()
                            .map(|(index, rows)| {
                                let start = segment.start + index * chunk_size;
                                let mut bytes = Vec::with_capacity(42 + rows.len() * 56);
                                bytes.extend_from_slice(MAGIC);
                                bytes.push(1);
                                bytes.extend_from_slice(&digest);
                                bytes.extend_from_slice(&(rows.len() as u32).to_le_bytes());
                                for col in 0..8 {
                                    for row in rows {
                                        bytes.extend_from_slice(&row[col].to_le_bytes());
                                    }
                                }
                                for col in 0..3 {
                                    for row in start..start + rows.len() {
                                        bytes.extend_from_slice(
                                            &self.floats[row * 3 + col].to_le_bytes(),
                                        );
                                    }
                                }
                                bytes
                            })
                            .collect::<Vec<_>>();
                        chunks.extend(compress_chunks(&data, options.level)?);
                        Ok::<_, String>(chunks)
                    })
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                Ok(Some(chunks.into_iter().flatten().collect()))
            })
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn compression_worker_preserves_order_and_hashes() {
            let input: [&[u8]; 3] = [b"first", b"", b"third"];
            let encoded = compress_chunks(&input, -3).unwrap();
            for (chunk, bytes) in encoded.iter().zip(input) {
                assert_eq!(format!("{:x}", Sha256::digest(bytes)), chunk.id);
                assert_eq!(zstd::bulk::decompress(&chunk.data, 5).unwrap(), bytes);
            }
        }

        #[test]
        fn encodes_prf1_columns_and_dictionaries_with_raw_content_hashes() {
            let utf16 = |s: &str| s.encode_utf16().collect::<Vec<_>>();
            let row = [0, 0b10_1011, 0, 1, OMITTED, 0, 0, 0];
            let fills = Fills {
                uints: row.repeat(129),
                floats: [2.5, 0.125, f64::NAN].repeat(129),
                offsets: vec![0, 2],
                elements: vec![1, 0],
                dictionaries: [
                    Strings::Utf16(vec![vec![0xd800]]),
                    Strings::Utf8(b"USCA".to_vec(), vec![0, 2, 4]),
                    Strings::Utf8(vec![], vec![0]),
                    Strings::Utf16(vec![utf16("x")]),
                    Strings::Utf16(vec![utf16("😀"), utf16("\"\0")]),
                ],
            };
            let options = FillChunkOptions {
                rows_per_chunk: 60,
                rows_per_segment: 120,
                max_dictionary_bytes: 3_500_000,
                level: -3,
            };
            let chunks = fills.encode(&options).unwrap().unwrap();
            let raw: Vec<_> = chunks
                .iter()
                .map(|chunk| {
                    let plain = zstd::bulk::decompress(&chunk.data, 4096).unwrap();
                    assert_eq!(format!("{:x}", Sha256::digest(&plain)), chunk.id);
                    plain
                })
                .collect();
            let expected = concat!(
                "\0PRF1\0{\"orderIds\":[\"\\ud800\"],\"countries\":[\"US\",\"CA\"],",
                "\"states\":[],\"books\":[\"x\"],\"supSetTable\":[[\"\\\"\\u0000\",\"😀\"]]}",
            );
            assert_eq!(raw[0], expected.as_bytes());
            assert_eq!(raw[3], raw[0]);
            for (i, count) in [(1, 60), (2, 60), (4, 9)] {
                let bytes = &raw[i];
                assert_eq!(bytes.len(), 42 + count * 56);
                assert_eq!(&bytes[..6], b"\0PRF1\x01");
                assert_eq!(&bytes[6..38], &Sha256::digest(&raw[0])[..]);
                assert_eq!(&bytes[38..42], &(count as u32).to_le_bytes());
                assert_eq!(&bytes[42 + count * 4..46 + count * 4], &27u32.to_le_bytes());
                assert_eq!(
                    &bytes[42 + count * 32..50 + count * 32],
                    &2.5f64.to_le_bytes()
                );
            }
        }
    }
}
