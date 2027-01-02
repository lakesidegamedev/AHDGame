//! The game's rules for asking prices and for how hard a plant runs, for one plant at a time.
//! Each one names the game file it follows.

/// shortageAskRules.ts
pub struct Shortage {
    pub clearing: f64,
    pub reference: f64,
    pub pressure: f64,
    pub sold_out: bool,
    pub own_ask: Option<f64>,
    pub hold_own: bool,
    pub glutted: bool,
    pub most_step: f64,
    pub most_multiple: f64,
}

const CLEARED_PRESSURE: f64 = 1.02;
const SHORTAGE_GAIN: f64 = 0.25;
const MOST_STEP_EVER: f64 = 0.1;

pub fn shortage_ask(one: &Shortage) -> f64 {
    let cleared = one.clearing;
    if cleared <= 0.0 || one.glutted {
        return cleared;
    }
    let own = one.own_ask.filter(|ask| *ask > cleared);
    if !one.sold_out || one.pressure <= CLEARED_PRESSURE {
        return match own {
            Some(ask) if one.hold_own && one.sold_out && one.pressure >= 1.0 => ask,
            _ => cleared,
        };
    }
    let step = one.most_step.min(MOST_STEP_EVER).min(SHORTAGE_GAIN * (one.pressure - 1.0));
    let from = own.unwrap_or(cleared);
    let ceiling = if one.reference > 0.0 {
        one.reference * one.most_multiple
    } else {
        f64::INFINITY
    };
    if from >= ceiling {
        from
    } else {
        ceiling.min(from * (1.0 + step))
    }
}

/// stockCoverRules.ts
pub fn markdown(stock: f64, sold: f64, cover: f64) -> f64 {
    if stock <= 0.0 || cover <= 0.0 {
        return 1.0;
    }
    if sold <= 0.0 {
        return 0.5;
    }
    let held = stock / sold;
    if held <= cover {
        1.0
    } else {
        (cover / held).sqrt().max(0.5)
    }
}

pub fn marked_down(ask: f64, reference: f64, factor: f64) -> f64 {
    if factor >= 1.0 {
        ask
    } else {
        (ask * factor).max(ask.min(reference * 0.6))
    }
}

/// postureAnchorRules.ts
pub fn next_anchor(before: f64, clearing: f64) -> f64 {
    if clearing <= 0.0 {
        before
    } else if before <= 0.0 {
        clearing
    } else {
        clearing.clamp(before * 0.92, before * 1.08)
    }
}

/// autoAskRules.ts
#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct Bracket {
    /// Zero where that side is not known.
    pub lower: f64,
    pub rejected: f64,
    pub reference: f64,
    pub turns: f64,
}

pub fn bracket_ask(
    candidate: f64,
    ask: f64,
    sold: f64,
    offered: f64,
    before: Bracket,
    reference: f64,
) -> (f64, Bracket) {
    if ask <= 0.0 {
        return (candidate, Bracket::default());
    }
    let mut now = before;
    if now.reference > 0.0 {
        now.turns += 1.0;
        if now.turns >= 6.0 || (reference > 0.0 && (reference / now.reference - 1.0).abs() > 0.05) {
            now = Bracket::default();
        }
    }
    if offered <= 0.0 {
        return (candidate, now);
    }
    let share = (sold / offered).clamp(0.0, 1.0);
    let sold_out = share >= 1.0 - 1e-9;
    let short = share < 0.9;
    let learned = |lower, rejected| Bracket {
        lower,
        rejected,
        reference: if reference > 0.0 { reference } else { ask },
        turns: 0.0,
    };
    if sold_out {
        let rejected = if ask < now.rejected { now.rejected } else { 0.0 };
        let lower = now.lower.max(ask);
        if now.reference <= 0.0 || lower != now.lower || rejected != now.rejected {
            now = learned(lower, rejected);
        }
    } else if short {
        let lower = if ask > now.lower { now.lower } else { 0.0 };
        let rejected = if now.rejected > 0.0 { now.rejected.min(ask) } else { ask };
        if now.reference <= 0.0 || rejected != now.rejected || lower != now.lower {
            now = learned(lower, rejected);
        }
    }
    if now.lower <= 0.0 || now.rejected <= 0.0 {
        return (candidate, now);
    }
    if !sold_out && !short && ask > now.lower && ask < now.rejected {
        return (ask, now);
    }
    if (now.rejected - now.lower) / now.lower <= 0.005 {
        return (now.lower, now);
    }
    ((now.lower + now.rejected) / 2.0, now)
}

/// profitabilityRules.ts
pub fn passed_on_cost(
    candidate: f64,
    variable: f64,
    fixed: f64,
    offered: f64,
    reference: f64,
    highest_bid: f64,
    slow: bool,
) -> f64 {
    if slow {
        return candidate;
    }
    let each = if offered > 0.0 { fixed / offered } else { 0.0 };
    let cost = variable + if reference > 0.0 { each.min(reference * 0.25) } else { each };
    if cost <= 0.0 {
        return candidate;
    }
    let mut ceiling = if reference > 0.0 { reference * 1.2 } else { cost * 1.08 };
    if highest_bid > 0.0 {
        ceiling = ceiling.min(highest_bid);
    }
    candidate.max((cost * 1.08).min(ceiling))
}

/// What a plant remembers of its last turn when it plans the next (outputResponseRules.ts).
#[derive(Clone, Copy, Default, Debug)]
pub struct Receipt {
    /// Units it makes at a full run.
    pub full: f64,
    pub run: f64,
    pub produced: f64,
    pub offered: f64,
    pub sold: f64,
    pub revenue: f64,
    pub inputs_used: f64,
    pub labour: f64,
    pub site: f64,
    pub cut: bool,
    pub glut_turns: f64,
}

pub const FLOOR: f64 = 0.01;
const SOLD_OUT: f64 = 0.99;
const GLUT: f64 = 0.05;

pub fn through(sold: f64, offered: f64) -> f64 {
    if offered > 0.0 {
        (sold / offered).min(1.0)
    } else {
        0.0
    }
}

pub fn glut_turns(one: &Receipt) -> f64 {
    if one.offered > 0.0 && through(one.sold, one.offered) < GLUT {
        one.glut_turns + 1.0
    } else {
        0.0
    }
}

/// shortageGrowthRules.ts
pub fn shortage_growth(pressure: f64) -> f64 {
    pressure.clamp(1.18, 2.0)
}

/// The run a plant plans next, before it is paced.
pub fn planned_run(one: &Receipt, pressure: f64, cover: f64) -> f64 {
    if one.full <= 0.0 || (one.produced <= 0.0 && one.offered <= 0.0) {
        return 1.0;
    }
    let made = (one.produced / one.full).clamp(FLOOR, 1.0);
    let base = if one.run > 0.0 { made.max(one.run.min(1.0)) } else { made };
    let share = through(one.sold, one.offered);
    let costs = one.inputs_used + one.labour + one.site;
    let squeezed = share >= 0.75 && one.revenue > one.inputs_used;
    if one.sold > 0.0 && one.revenue < costs && !squeezed {
        return FLOOR.max(base * 0.9);
    }
    let glut = one.offered > 0.0 && share < GLUT;
    let long_glut = glut && glut_turns(one) >= 2.0;
    let held = (one.offered - one.sold).max(0.0);
    let each = if one.sold > 0.0 {
        (one.revenue - costs * one.sold / one.produced.max(one.sold)) / one.sold
    } else {
        0.0
    };
    let losing = one.sold > 0.0
        && each < 0.0
        && (share < SOLD_OUT
            || one.revenue / one.sold <= one.inputs_used / one.produced.max(one.sold));
    let mut plan = if glut {
        if long_glut {
            FLOOR
        } else {
            base * 0.9
        }
    } else if losing {
        base * 0.9
    } else if share >= SOLD_OUT {
        (base + 0.15).max(base * shortage_growth(pressure))
    } else {
        let stopped = if one.cut && base * one.full > one.produced {
            base * one.full * share
        } else {
            0.0
        };
        (one.sold.max(stopped) - held) / one.full
    }
    .clamp(FLOOR, 1.0);
    if base < 0.05
        && one.sold > 0.0
        && (0.9..SOLD_OUT).contains(&share)
        && !losing
        && (one.offered - one.produced).max(0.0) <= one.sold
    {
        plan = plan.max((base + 0.01).min(0.05));
    }
    if long_glut {
        return plan;
    }
    let excess = (held - cover * one.sold).max(0.0);
    plan.max(((one.sold - excess).max(0.0) / one.full).min(1.0))
}

pub fn paced(next: f64, one: &Receipt, drop: f64) -> f64 {
    if one.full <= 0.0 || drop <= 0.0 {
        return next;
    }
    let made = (one.produced / one.full).clamp(FLOOR, 1.0);
    let base = made.max(one.run.min(1.0));
    next.max(base * (1.0 - drop.min(1.0))).min(1.0)
}

/// demandCurveRules.ts: how many units each seller sells when buyers want `wanted` in all.
/// A seller draws in proportion to its weight until its stock runs out.
pub fn share_out(wanted: f64, remaining: &[f64], weights: &[f64]) -> Vec<f64> {
    let mut units = vec![0.0; remaining.len()];
    let mut order: Vec<usize> = (0..remaining.len())
        .filter(|i| remaining[*i] > 0.0 && weights[*i] > 0.0)
        .collect();
    order.sort_by(|a, b| {
        (remaining[*a] / weights[*a]).total_cmp(&(remaining[*b] / weights[*b]))
    });
    let mut left = wanted;
    let mut open: f64 = order.iter().map(|i| weights[*i]).sum();
    for (n, &i) in order.iter().enumerate() {
        let rate = if open > 0.0 { left.max(0.0) / open } else { 0.0 };
        if rate * weights[i] < remaining[i] {
            for &rest in &order[n..] {
                units[rest] = rate * weights[rest];
            }
            break;
        }
        units[i] = remaining[i];
        left -= remaining[i];
        open -= weights[i];
    }
    units
}

/// makeDoRules.ts: an input at or below this share of what a recipe costs never cuts a run.
const MINOR: f64 = 0.05;

/// makeDoRules.ts: the share of its plan a plant makes when inputs run short. Going without an
/// input costs its share of the recipe, so a cut is always smaller than the shortage behind it.
/// Takes what each input costs for a unit of output and the share of it that arrived.
pub fn make_do(inputs: impl Iterator<Item = (f64, f64)> + Clone) -> f64 {
    let whole: f64 = inputs.clone().map(|row| row.0).sum();
    if whole <= 0.0 {
        return 1.0;
    }
    let cut: f64 = inputs
        .map(|(cost, got)| (cost / whole, got))
        .filter(|(share, _)| *share > MINOR)
        .map(|(share, got)| share * (1.0 - got.clamp(0.0, 1.0)))
        .sum();
    (1.0 - cut).max(0.0)
}

/// producerQuotes.ts, for a whole good at once. Every seller looks at the same buyers and the
/// same rivals, so what each price would earn is worked out once and a seller only brings the
/// lowest and highest price it may ask.
pub struct Book {
    prices: Vec<f64>,
    /// Takings at each price for each unit offered.
    earns: Vec<f64>,
    pub highest_bid: f64,
}

/// A price this close to the best is given up for one that more buyers can pay.
const TIE: f64 = 0.01;

impl Book {
    pub fn new(bids: &mut [(f64, f64)], offers: &mut [(f64, f64)]) -> Self {
        bids.sort_by(|a, b| a.0.total_cmp(&b.0));
        offers.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut prices: Vec<f64> = bids.iter().chain(offers.iter()).map(|row| row.0).collect();
        prices.sort_by(f64::total_cmp);
        prices.dedup();
        let wanted: f64 = bids.iter().map(|row| row.1).sum();
        let offered: f64 = offers.iter().map(|row| row.1).sum();
        let (mut below, mut cheaper, mut b, mut o) = (0.0, 0.0, 0, 0);
        let earns = prices
            .iter()
            .map(|&price| {
                while b < bids.len() && bids[b].0 < price {
                    below += bids[b].1;
                    b += 1;
                }
                while o < offers.len() && offers[o].0 < price {
                    cheaper += offers[o].1;
                    o += 1;
                }
                let rivals = offered - cheaper;
                let left = (wanted - below - cheaper).max(0.0);
                price * if rivals > 0.0 { (left / rivals).min(1.0) } else { left.min(1.0) }
            })
            .collect();
        Self { prices, earns, highest_bid: bids.last().map_or(0.0, |row| row.0) }
    }

    /// The price to ask between a floor and a ceiling when each unit costs this much.
    pub fn best(&self, floor: f64, ceiling: f64, cost: f64) -> f64 {
        let at = |price: f64| {
            let i = self.prices.partition_point(|one| *one < price);
            // Between two listed prices, buyers and rivals are those of the next one up.
            self.earns.get(i).map_or(0.0, |earns| earns * price / self.prices[i])
        };
        let from = self.prices.partition_point(|one| *one < floor);
        let to = self.prices.partition_point(|one| *one <= ceiling);
        let listed = || (from..to.max(from)).map(|i| (self.prices[i], self.earns[i]));
        let ends = [(ceiling, at(ceiling)), (floor, if floor > 0.0 { at(floor) } else { 0.0 })];
        let best = listed().chain(ends).map(|row| row.1).fold(0.0, f64::max);
        if best <= 0.0 {
            return if floor > 0.0 { floor } else { ceiling };
        }
        let enough = best - TIE * (best - cost).abs();
        listed()
            .chain(ends)
            .filter(|row| row.0 > 0.0 && row.1 >= enough)
            .map(|row| row.0)
            .fold(f64::INFINITY, f64::min)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-9, "{a} is not {b}");
    }

    #[test]
    fn a_short_input_costs_its_share_of_the_recipe() {
        // The game's own example: missing 30% of a fifth of the recipe cuts output by 6%.
        close(make_do([(20.0, 0.7), (80.0, 1.0)].into_iter()), 0.94);
    }

    #[test]
    fn a_minor_input_never_cuts_a_run() {
        close(make_do([(5.0, 0.0), (95.0, 1.0)].into_iter()), 1.0);
    }

    #[test]
    fn buyers_take_more_from_the_seller_that_draws_more() {
        let sold = share_out(6.0, &[10.0, 10.0], &[2.0, 1.0]);
        close(sold[0], 4.0);
        close(sold[1], 2.0);
    }

    #[test]
    fn a_sold_out_seller_passes_the_rest_on() {
        let sold = share_out(6.0, &[1.0, 10.0], &[2.0, 1.0]);
        close(sold[0], 1.0);
        close(sold[1], 5.0);
    }
}
