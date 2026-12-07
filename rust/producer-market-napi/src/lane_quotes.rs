use super::*;

const JOB_WIDTH: usize = 11;
const LEVEL_WIDTH: usize = 5;

#[derive(Clone, Copy)]
struct Score {
    price: f64,
    reach: f64,
    sold: f64,
    profit: f64,
}

fn js_max(left: f64, right: f64) -> f64 {
    if left.is_nan() || right.is_nan() {
        f64::NAN
    } else if left > right || (left == right && right.is_sign_negative()) {
        left
    } else {
        right
    }
}

fn js_min(left: f64, right: f64) -> f64 {
    -js_max(-left, -right)
}

fn quote(
    candidates: &[f64],
    demand: &[f64],
    anchors: &[f64],
    job: &[f64],
    buyer_tie_share: f64,
) -> Option<[f64; 9]> {
    let levels = candidates.get(
        (job[0] as usize).checked_mul(LEVEL_WIDTH)?..(job[1] as usize).checked_mul(LEVEL_WIDTH)?,
    )?;
    let demand = demand.get(job[2] as usize..)?;
    let anchors = anchors.get(
        (job[3] as usize).checked_mul(LEVEL_WIDTH)?..(job[4] as usize).checked_mul(LEVEL_WIDTH)?,
    )?;
    let (units, variable, fixed, own_price, own_units) = (job[5], job[6], job[7], job[8], job[9]);
    let flags = job[10] as u32;
    let scores = || {
        levels
            .chunks_exact(LEVEL_WIDTH)
            .map(|row| (row, true))
            .chain(anchors.chunks_exact(LEVEL_WIDTH).map(|row| (row, false)))
            .map(|(row, indexed)| {
                let price = row[0];
                let reach = if indexed {
                    *demand.get(row[1] as usize).unwrap_or(&f64::NAN)
                } else {
                    row[1]
                };
                let before = row[2] - if own_price < price { own_units } else { 0.0 };
                let competition = if flags & 1 != 0 {
                    row[4] - if own_price >= price { own_units } else { 0.0 }
                } else {
                    row[3] - if own_price == price { own_units } else { 0.0 }
                };
                let denominator = units + competition;
                let sold = if denominator > 0.0 {
                    js_min(units, (js_max(0.0, reach - before) * units) / denominator)
                } else {
                    0.0
                };
                let profit = sold * price - variable * units - fixed;
                Score {
                    price,
                    reach,
                    sold,
                    profit,
                }
            })
    };
    let mut best = Score {
        price: 0.0,
        reach: 0.0,
        sold: 0.0,
        profit: f64::NEG_INFINITY,
    };
    let mut runner = f64::NEG_INFINITY;
    let mut any_sold = false;
    for score in scores() {
        any_sold |= score.sold > 0.0;
        if score.profit > best.profit || (score.profit == best.profit && score.price < best.price) {
            if best.price != score.price {
                runner = js_max(runner, best.profit);
            }
            best = score;
        } else if score.price != best.price {
            runner = js_max(runner, score.profit);
        }
    }
    let mut tie = best;
    let mut near_boundary = false;
    if flags & 2 != 0 {
        let boundary = best.profit - best.profit.abs() * buyer_tie_share;
        for score in scores() {
            near_boundary |= (score.profit - boundary).abs() <= 1e-12;
            if score.profit >= boundary
                && (score.reach > tie.reach
                    || (score.reach == tie.reach
                        && (score.profit > tie.profit
                            || (score.profit == tie.profit && score.price < tie.price))))
            {
                tie = score;
            }
        }
    }
    Some([
        best.price,
        best.sold,
        best.profit,
        runner,
        any_sold as u8 as f64,
        tie.price,
        tie.sold,
        tie.profit,
        near_boundary as u8 as f64,
    ])
}

#[napi(js_name = "quote_lane_books")]
pub fn quote_lane_books(
    candidates: Float64Array,
    demand: Float64Array,
    jobs: Float64Array,
    anchors: Float64Array,
    buyer_tie_share: f64,
) -> Result<Float64Array> {
    if jobs.len() % JOB_WIDTH != 0
        || candidates.len() % LEVEL_WIDTH != 0
        || anchors.len() % LEVEL_WIDTH != 0
    {
        return Err(Error::from_reason("Invalid lane quote batch"));
    }
    let candidates: &[f64] = &candidates;
    let demand: &[f64] = &demand;
    let jobs: &[f64] = &jobs;
    let anchors: &[f64] = &anchors;
    let quotes = core::pool().install(|| {
        jobs.par_chunks_exact(JOB_WIDTH)
            .map(|job| {
                quote(candidates, demand, anchors, job, buyer_tie_share).unwrap_or([f64::NAN; 9])
            })
            .collect::<Vec<_>>()
    });
    Ok(quotes.into_iter().flatten().collect::<Vec<_>>().into())
}
