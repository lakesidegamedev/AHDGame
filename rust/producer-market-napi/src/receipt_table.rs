use super::*;
use napi::bindgen_prelude::Int32Array;

#[napi(object)]
pub struct BinaryTableSegment {
    pub header: Buffer,
    pub column_count: u32,
    pub uint_columns: u32,
    pub positions: Int32Array,
    pub row_shapes: Uint32Array,
    pub row_offsets: Uint32Array,
    pub cells: Float64Array,
    pub rows_per_chunk: u32,
}

struct Segment {
    header: Vec<u8>,
    column_count: usize,
    uint_columns: usize,
    positions: Vec<i32>,
    row_shapes: Vec<u32>,
    row_offsets: Vec<u32>,
    cells: Vec<f64>,
    rows_per_chunk: usize,
}

const MAGIC: &[u8; 5] = b"\0PRB2";

impl Segment {
    fn encode(&self, level: i32) -> std::result::Result<Vec<EncodedChunk>, String> {
        let header = &self.header;
        let count = self.row_shapes.len();
        let width = self.column_count;
        let uints = self.uint_columns;
        if !header.starts_with(b"\0PRB2\0")
            || self.row_offsets.len() != count
            || self.rows_per_chunk == 0
            || self.rows_per_chunk > 60_000
            || uints > width
        {
            return Err("Invalid binary receipt table".into());
        }
        let digest = Sha256::digest(header);
        let mut chunks = vec![compress_chunk(header, level, Some(&digest[..]))?];
        let data = self
            .row_shapes
            .par_chunks(self.rows_per_chunk)
            .enumerate()
            .map(|(index, shapes)| {
                let count = shapes.len();
                let start = index * self.rows_per_chunk;
                let uint_end = 48 + count * (1 + uints) * 4;
                let float_start = uint_end.div_ceil(8) * 8;
                let end = float_start + count * (width - uints) * 8;
                if end > 4 * 1024 * 1024 {
                    return Err("Binary receipt table chunk exceeds its size limit".into());
                }
                let mut bytes = vec![0; end];
                bytes[..5].copy_from_slice(MAGIC);
                bytes[5] = 1;
                bytes[6..38].copy_from_slice(&digest);
                bytes[38..42].copy_from_slice(&(count as u32).to_le_bytes());
                for (i, &shape) in shapes.iter().enumerate() {
                    let shape_start = shape as usize * width;
                    let positions = self
                        .positions
                        .get(shape_start..shape_start + width)
                        .ok_or("Invalid binary receipt row shape")?;
                    let offset = self.row_offsets[start + i] as usize;
                    let uint_start = 48 + i * 4;
                    bytes[uint_start..uint_start + 4].copy_from_slice(&shape.to_le_bytes());
                    for (column, &position) in positions.iter().enumerate() {
                        let value = if position < 0 {
                            None
                        } else {
                            Some(
                                *self
                                    .cells
                                    .get(offset + position as usize)
                                    .ok_or("Invalid binary receipt cell position")?,
                            )
                        };
                        if column < uints {
                            let dest = uint_start + (column + 1) * count * 4;
                            let value = value
                                .filter(|value| !value.is_nan())
                                .map_or(u32::MAX, |value| value as u32);
                            bytes[dest..dest + 4].copy_from_slice(&value.to_le_bytes());
                        } else {
                            let dest = float_start + ((column - uints) * count + i) * 8;
                            bytes[dest..dest + 8]
                                .copy_from_slice(&value.unwrap_or(0.0).to_le_bytes());
                        }
                    }
                }
                compress_chunk(&bytes, level, None)
            })
            .collect::<std::result::Result<Vec<_>, _>>()?;
        chunks.extend(data);
        Ok(chunks)
    }
}

pub struct EncodeBinaryTable {
    segments: Vec<Segment>,
    level: i32,
}

impl Task for EncodeBinaryTable {
    type Output = Vec<EncodedChunk>;
    type JsValue = Vec<HashedCompressedChunk>;

    fn compute(&mut self) -> Result<Self::Output> {
        core::pool()
            .install(|| {
                self.segments
                    .par_iter()
                    .map(|segment| segment.encode(self.level))
                    .collect::<std::result::Result<Vec<_>, _>>()
                    .map(|chunks| chunks.into_iter().flatten().collect())
            })
            .map_err(Error::from_reason)
    }

    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(napi_chunks(output))
    }
}

#[napi(js_name = "encode_binary_table_chunks")]
pub fn encode_binary_table_chunks(
    segments: Vec<BinaryTableSegment>,
    level: i32,
) -> AsyncTask<EncodeBinaryTable> {
    AsyncTask::new(EncodeBinaryTable {
        segments: segments
            .into_iter()
            .map(|segment| Segment {
                header: segment.header.to_vec(),
                column_count: segment.column_count as usize,
                uint_columns: segment.uint_columns as usize,
                positions: segment.positions.to_vec(),
                row_shapes: segment.row_shapes.to_vec(),
                row_offsets: segment.row_offsets.to_vec(),
                cells: segment.cells.to_vec(),
                rows_per_chunk: segment.rows_per_chunk as usize,
            })
            .collect(),
        level,
    })
}
