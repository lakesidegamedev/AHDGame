//! One turn of the whole market. Each good is cleared once as a pool: sellers post an ask and an
//! amount, buyers split between them by price. No plant is matched with another plant.
use crate::rules::*;
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};

#[derive(Deserialize, Clone)]
pub struct World {
    pub turn: u32,
    pub turns: usize,
    pub cover: f64,
    pub sensitivity: f64,
    pub most_step: f64,
    pub most_multiple: f64,
    pub pace: f64,
    pub passes_on_costs: bool,
    pub lanes: Vec<Lane>,
    pub plants: Vec<Plant>,
    /// Who owns the plants. Plants name their owner by its place here.
    pub companies: Vec<String>,
}

/// One good on one book, such as steel for the world or healthcare in one country.
#[derive(Deserialize, Clone)]
pub struct Lane {
    pub good: String,
    pub clearing: f64,
    pub anchor: f64,
    pub pressure: f64,
    pub home: f64,
    pub plants: f64,
    pub builders: f64,
    pub other: f64,
    pub delivered: f64,
    pub spoils: f64,
    pub elasticity: f64,
    /// What buyers other than plants would pay: price and units, cheapest first.
    pub bids: Vec<(f64, f64)>,
    pub building: Vec<f64>,
}

#[derive(Deserialize, Clone)]
pub struct Input {
    pub lane: usize,
    pub per_output: f64,
    pub highest: f64,
    /// Share bought from others rather than supplied by the same company.
    pub bought: f64,
    /// Share of what it needed that arrived.
    pub got: f64,
}

#[derive(Deserialize, Clone)]
pub struct Output {
    pub lane: usize,
    pub per_output: f64,
    pub reference: f64,
    pub automatic: bool,
    pub cost_plus: bool,
    pub markup: f64,
    pub ask: f64,
    pub offered: f64,
    pub sold: f64,
    pub stock: f64,
    pub lower: f64,
    pub rejected: f64,
    pub bracket_reference: f64,
    pub bracket_turns: f64,
    pub home_pressure: f64,
    /// Share sold to others rather than handed to its own company.
    pub outside: f64,
    pub glutted: bool,
}

#[derive(Deserialize, Clone)]
pub struct Plant {
    pub sector: String,
    pub country: String,
    pub company: usize,
    pub active: f64,
    pub planned: f64,
    pub run: f64,
    pub steady: bool,
    pub glut_turns: f64,
    pub produced: f64,
    pub offered: f64,
    pub sold: f64,
    pub revenue: f64,
    pub inputs_used: f64,
    pub labour: f64,
    pub site: f64,
    pub idle: f64,
    /// Takings that do not come from goods it made, such as a shop's.
    pub other_sales: f64,
    pub cut: bool,
    pub inputs: Vec<Input>,
    pub outputs: Vec<Output>,
    pub growth: Vec<f64>,
}

/// What the first turn says about things the model does not work out for itself.
struct Fixed {
    /// How easily each output finds buyers beside others at the same price: location,
    /// contracts and a company's own sites.
    reach: Vec<Vec<f64>>,
    /// Share of its plan a plant made, after short inputs and cash.
    made: Vec<f64>,
    /// Units asked by plants for each unit their plans need.
    ordered: Vec<f64>,
    /// Share of an order that found a seller even with enough to go round.
    found: Vec<f64>,
    /// Share of a plan that everything but short inputs lets through.
    funded: Vec<f64>,
    /// Share of plants' needs for each good that nobody filled.
    short: Vec<f64>,
    /// Units on offer for each unit plants needed.
    supplied: Vec<f64>,
    first: Vec<Lane>,
    wages: f64,
    /// Share of family spending that comes from these wages.
    from_wages: f64,
    cost_plus: Vec<Vec<f64>>,
    /// What inputs really cost a plant beside what they would at the going price.
    inputs: Vec<f64>,
    /// Wages a plant owed in a turn it planned nothing.
    standing: Vec<f64>,
}

/// The limits a seller sets itself, and the costs behind them.
struct Terms {
    opening: f64,
    floor: f64,
    ceiling: f64,
    /// The price is the owner's own choice, whatever the market does.
    chosen: bool,
    cash: f64,
    fixed: f64,
    even: f64,
    slow: bool,
}

/// Rounds to settle who goes short. Each one only adds up goods.
const ROUNDS: usize = 8;

/// A good counts as short when plants miss more of it than this.
const SHORT: f64 = 0.02;

/// Share of an input that arrives when its good is short by `now`, after `before` at the start.
/// The plants that went short at the start are the ones that gain or lose first.
fn arrives(got: f64, before: f64, now: f64) -> f64 {
    if before > SHORT {
        (1.0 - (1.0 - got) * now / before).clamp(0.0, 1.0)
    } else {
        (got - (now - before).max(0.0)).max(0.0)
    }
}

pub struct Economy {
    pub world: World,
    fixed: Fixed,
    receipts: Vec<Receipt>,
    /// Wages and running site costs for each unit made. The game bills a run cut by short
    /// inputs only for what it made.
    labour_each: Vec<f64>,
    site_each: Vec<f64>,
    step: usize,
}

#[derive(serde::Serialize, Clone, Default)]
pub struct Good {
    pub price: f64,
    pub asked: f64,
    pub delivered: f64,
    pub made: f64,
}

fn unit_costs(plant: &Plant, lanes: &[Lane]) -> f64 {
    costs_of(plant, lanes, |_| 1.0)
}

/// Cash a unit's inputs cost, leaving out what the company supplies to itself.
fn cash_costs(plant: &Plant, lanes: &[Lane]) -> f64 {
    costs_of(plant, lanes, |row| row.bought)
}

fn costs_of(plant: &Plant, lanes: &[Lane], share: impl Fn(&Input) -> f64) -> f64 {
    plant
        .inputs
        .iter()
        .map(|row| {
            let price = lanes[row.lane].clearing;
            share(row)
                * row.per_output
                * if price > 0.0 { price.min(row.highest) } else { row.highest }
        })
        .sum()
}

/// jointRunRules.ts: a plant that makes several goods runs as hard as its best line asks for,
/// as long as the lines that want that much pay for the whole run.
fn best_line(world: &World, plant: &Plant, receipt: &Receipt, whole: f64) -> f64 {
    let units: f64 = plant.outputs.iter().map(|row| row.per_output).sum();
    if whole >= 1.0 || plant.outputs.len() < 2 || receipt.produced <= 0.0 || units <= 0.0 {
        return whole;
    }
    let value: f64 = plant.outputs.iter().map(|row| row.per_output * row.ask).sum();
    let lines: Vec<(f64, f64)> = plant
        .outputs
        .iter()
        .filter(|row| row.per_output > 0.0)
        .map(|row| {
            let of_units = row.per_output / units;
            let of_costs = if value > 0.0 { row.per_output * row.ask / value } else { of_units };
            let line = Receipt {
                full: receipt.full * row.per_output,
                produced: receipt.produced * row.per_output,
                offered: row.offered,
                sold: row.sold,
                revenue: row.sold * row.ask,
                inputs_used: receipt.inputs_used * of_costs,
                labour: receipt.labour * of_costs,
                site: receipt.site * of_costs,
                ..*receipt
            };
            let run = planned_run(&line, world.lanes[row.lane].pressure, world.cover);
            (run, if row.sold > 0.0 { row.ask * row.per_output } else { 0.0 })
        })
        .collect();
    let running = receipt.inputs_used + receipt.labour + (receipt.site - plant.idle).max(0.0);
    let cost = running / receipt.produced;
    let pays = |run: f64| {
        let worth: f64 = lines.iter().filter(|line| line.0 >= run).map(|line| line.1).sum();
        worth > 0.0 && worth >= cost
    };
    lines.iter().map(|line| line.0).filter(|run| *run > whole && pays(*run)).fold(whole, f64::max)
}

impl Economy {
    pub fn open(world: World) -> Self {
        let lanes = &world.lanes;
        let mut needed = vec![0.0; lanes.len()];
        let mut supply = vec![0.0; lanes.len()];
        let mut receipts = Vec::with_capacity(world.plants.len());
        let (mut labour_each, mut site_each, mut made) = (vec![], vec![], vec![]);
        let mut wages = 0.0;
        let mut kinds: HashMap<(&str, &str), [f64; 3]> = HashMap::new();
        for plant in world.plants.iter().filter(|plant| plant.produced > 0.0) {
            let sums = kinds.entry((&plant.sector, &plant.country)).or_default();
            sums[0] += plant.produced;
            sums[1] += plant.labour;
            sums[2] += (plant.site - plant.idle).max(0.0);
        }
        for plant in &world.plants {
            let full = if plant.run > 0.0 && plant.planned > 0.0 {
                plant.planned / plant.run
            } else {
                plant.active
            };
            for row in &plant.inputs {
                needed[row.lane] += plant.planned * row.per_output;
            }
            for row in &plant.outputs {
                supply[row.lane] += row.offered;
            }
            // A plant that made nothing says nothing about what a unit costs, so it is taken to
            // pay what its kind pays in its country.
            let kind = kinds.get(&(plant.sector.as_str(), plant.country.as_str()));
            let each = |bill: f64, usual: usize| {
                if plant.produced > 0.0 {
                    bill / plant.produced
                } else {
                    kind.map_or(0.0, |sums| sums[usual] / sums[0])
                }
            };
            labour_each.push(each(plant.labour, 1));
            site_each.push(each((plant.site - plant.idle).max(0.0), 2));
            made.push(if plant.planned > 0.0 {
                (plant.produced / plant.planned).min(1.0)
            } else {
                1.0
            });
            wages += plant.labour;
            receipts.push(Receipt {
                full,
                run: plant.run,
                produced: plant.produced,
                offered: plant.offered,
                sold: plant.sold,
                revenue: plant.revenue,
                inputs_used: plant.inputs_used,
                labour: plant.labour,
                site: plant.site,
                cut: plant.cut,
                glut_turns: plant.glut_turns,
            });
        }
        let reach = world
            .plants
            .iter()
            .map(|plant| {
                plant
                    .outputs
                    .iter()
                    .map(|row| {
                        let price = lanes[row.lane].clearing;
                        if row.offered <= 0.0 || row.ask <= 0.0 || price <= 0.0 {
                            return 1.0;
                        }
                        // At least a little, or a plant that sold nothing once never sells again.
                        through(row.sold, row.offered).max(0.01)
                            * (row.ask / price).powf(world.sensitivity)
                    })
                    .collect()
            })
            .collect();
        let found = lanes
            .iter()
            .enumerate()
            .map(|(at, lane)| {
                let asked = lane.home + lane.plants + lane.builders + lane.other;
                let most = asked.min(supply[at]);
                if most > 0.0 {
                    (lane.delivered / most).min(1.0)
                } else {
                    1.0
                }
            })
            .collect();
        let ordered = lanes
            .iter()
            .enumerate()
            .map(|(at, lane)| if needed[at] > 0.0 { lane.plants / needed[at] } else { 0.0 })
            .collect();
        let spending: f64 = lanes.iter().map(|lane| lane.home * lane.clearing).sum();
        let cost_plus = world
            .plants
            .iter()
            .map(|plant| {
                let cost = unit_costs(plant, lanes);
                plant
                    .outputs
                    .iter()
                    .map(|row| if cost > 0.0 { row.ask / cost } else { 0.0 })
                    .collect()
            })
            .collect();
        let funded = world
            .plants
            .iter()
            .zip(&made)
            .map(|(plant, made)| {
                let run =
                    make_do(plant.inputs.iter().map(|row| (row.per_output * row.highest, row.got)));
                if run > 0.0 {
                    (made / run).min(1.0)
                } else {
                    1.0
                }
            })
            .collect();
        let mut missed = vec![0.0; lanes.len()];
        for plant in &world.plants {
            for row in &plant.inputs {
                missed[row.lane] += plant.planned * row.per_output * (1.0 - row.got);
            }
        }
        let short = missed
            .iter()
            .zip(&needed)
            .map(|(missed, needed)| if *needed > 0.0 { missed / needed } else { 0.0 })
            .collect();
        let inputs = world
            .plants
            .iter()
            .map(|plant| {
                let usual = plant.produced * unit_costs(plant, lanes);
                if usual > 0.0 {
                    (plant.inputs_used / usual).min(1.5)
                } else {
                    1.0
                }
            })
            .collect();
        let fixed = Fixed {
            reach,
            made,
            ordered,
            found,
            funded,
            short,
            supplied: supply
                .iter()
                .zip(&needed)
                .map(|(units, needed)| if *needed > 0.0 { units / needed } else { 1.0 })
                .collect(),
            first: lanes.clone(),
            wages,
            from_wages: if spending > 0.0 { (wages / spending).min(1.0) } else { 0.0 },
            cost_plus,
            inputs,
            standing: world
                .plants
                .iter()
                .map(|plant| if plant.produced > 0.0 { 0.0 } else { plant.labour })
                .collect(),
        };
        Self { world, fixed, receipts, labour_each, site_each, step: 0 }
    }

    /// Judges this world by how another stood when it opened. A what-if opens the world as it
    /// was, changes some plants, and asks what follows, so what was short before the change has
    /// to come from the world before it.
    pub fn after(mut self, before: &Economy) -> Self {
        let was = &before.fixed;
        self.fixed.short = was.short.clone();
        self.fixed.supplied = was.supplied.clone();
        self.fixed.found = was.found.clone();
        self.fixed.ordered = was.ordered.clone();
        self.fixed.wages = was.wages;
        self.fixed.from_wages = was.from_wages;
        self
    }

    /// How hard each plant plans to run, in units.
    fn plan(&mut self) -> Vec<f64> {
        let world = &self.world;
        let mut planned = Vec::with_capacity(world.plants.len());
        for (i, plant) in world.plants.iter().enumerate() {
            let receipt = &mut self.receipts[i];
            let by = 1.0 + plant.growth.get(self.step).copied().unwrap_or(0.0);
            let run = if plant.steady || receipt.run <= 0.0 || receipt.full <= 0.0 {
                receipt.run
            } else {
                let pressure = plant
                    .outputs
                    .iter()
                    .max_by(|a, b| a.sold.total_cmp(&b.sold))
                    .map_or(1.0, |row| world.lanes[row.lane].pressure);
                let whole = planned_run(receipt, pressure, world.cover);
                let next = paced(best_line(world, plant, receipt, whole), receipt, world.pace);
                receipt.glut_turns = glut_turns(receipt);
                next
            };
            receipt.full *= by;
            receipt.run = run;
            planned.push(receipt.full * run);
        }
        planned
    }

    /// What a seller brings to market before it has looked at anyone else.
    fn terms(&self, i: usize, o: usize, offered: f64, made: f64) -> Terms {
        let world = &self.world;
        let (plant, row) = (&world.plants[i], &world.plants[i].outputs[o]);
        let lane = &world.lanes[row.lane];
        let value: f64 = plant.outputs.iter().map(|one| one.per_output * one.reference).sum();
        let weight = if value > 0.0 { row.per_output * row.reference / value } else { 0.0 };
        let each = |costs: f64| {
            if row.per_output > 0.0 {
                costs * weight / row.per_output
            } else {
                0.0
            }
        };
        let costs = unit_costs(plant, &world.lanes);
        let (variable, cash) = (each(costs), each(cash_costs(plant, &world.lanes)));
        let fixed = ((self.labour_each[i] + self.site_each[i]) * made + plant.idle) * weight;
        let even = variable + if offered > 0.0 { fixed / offered } else { 0.0 };
        let share = through(row.sold, row.offered);
        let nothing = row.sold <= 0.0;
        let slow = nothing || share < 0.25;
        let terms = |opening: f64, floor: f64, ceiling: f64, chosen: bool| Terms {
            opening,
            floor,
            ceiling,
            chosen,
            cash,
            fixed,
            even,
            slow,
        };
        if row.cost_plus {
            let ask = (costs * self.fixed.cost_plus[i][o]).min(row.reference * world.most_multiple);
            return terms(ask, ask, ask, true);
        }
        if !row.automatic {
            return terms(row.ask, row.ask, row.ask, true);
        }
        let sold_out = row.sold > 0.0 && row.stock <= row.sold * 0.01 && share >= 1.0 - 1e-9;
        let first = self.fixed.first[row.lane].pressure;
        let home = if row.home_pressure > 0.0 && first > 0.0 {
            (row.home_pressure * lane.pressure / first).min(2.0)
        } else {
            0.0
        };
        let base = if lane.clearing > 0.0 { lane.clearing } else { row.reference };
        let market = shortage_ask(&Shortage {
            clearing: base,
            reference: row.reference,
            pressure: lane.pressure.max(home),
            sold_out,
            own_ask: (lane.good != "advertising" && row.ask > 0.0).then_some(row.ask),
            hold_own: row.markup == 0.0,
            glutted: row.glutted,
            most_step: world.most_step,
            most_multiple: world.most_multiple,
        });
        let raised = market > base;
        let opening =
            if !raised && row.markup != 0.0 && lane.anchor > 0.0 { lane.anchor } else { market };
        // A chosen premium or discount is always measured from the slow price.
        let from = if row.markup != 0.0 && lane.anchor > 0.0 { lane.anchor } else { market };
        let by = if nothing { (1.0 + row.markup).min(1.0) } else { 1.0 + row.markup };
        let floor = if row.markup < 0.0 && even > 0.0 {
            from.min(even)
        } else if row.markup >= 0.0 && !slow {
            cash.min(row.reference * 3.0)
        } else {
            0.0
        };
        terms(opening, floor, (from * by).max(floor), false)
    }

    fn ask(&self, i: usize, o: usize, offered: f64, terms: &Terms, book: &Book) -> (f64, Bracket) {
        if terms.chosen {
            return (terms.opening, Bracket::default());
        }
        let world = &self.world;
        let row = &world.plants[i].outputs[o];
        let candidate = marked_down(
            book.best(terms.floor, terms.ceiling, terms.even),
            row.reference,
            markdown(row.stock, row.sold, world.cover),
        );
        let (ask, bracket) = if row.markup == 0.0 {
            let before = Bracket {
                lower: row.lower,
                rejected: row.rejected,
                reference: row.bracket_reference,
                turns: row.bracket_turns,
            };
            bracket_ask(candidate, row.ask, row.sold, row.offered, before, row.reference)
        } else {
            (candidate, Bracket::default())
        };
        if !world.passes_on_costs {
            return (ask, bracket);
        }
        let most = book.highest_bid;
        let Terms { cash, fixed, slow, .. } = *terms;
        (passed_on_cost(ask, cash, fixed, offered, row.reference, most, slow), bracket)
    }

    /// Ask, offered and sold of every output, in the order the plants came.
    pub fn outputs(&self) -> Vec<Vec<[f64; 3]>> {
        let read = |row: &Output| [row.ask, row.offered, row.sold];
        self.world.plants.iter().map(|one| one.outputs.iter().map(read).collect()).collect()
    }

    /// What each plant makes once short goods have been shared out.
    fn make(&self, planned: &[f64]) -> Vec<f64> {
        let world = &self.world;
        let count = world.lanes.len();
        let mut short = self.fixed.short.clone();
        let mut made = vec![0.0; planned.len()];
        let mut needed = vec![0.0; count];
        for (plant, plan) in world.plants.iter().zip(planned) {
            for row in &plant.inputs {
                needed[row.lane] += plan * row.per_output;
            }
        }
        for _ in 0..ROUNDS {
            let mut supply = vec![0.0; count];
            for (i, plant) in world.plants.iter().enumerate() {
                let run = make_do(plant.inputs.iter().map(|row| {
                    let got = arrives(row.got, self.fixed.short[row.lane], short[row.lane]);
                    (row.per_output * row.highest, got)
                }));
                made[i] = planned[i] * self.fixed.funded[i] * run;
                for row in &plant.outputs {
                    supply[row.lane] +=
                        row.stock * (1.0 - world.lanes[row.lane].spoils) + made[i] * row.per_output;
                }
            }
            for at in 0..count {
                if needed[at] <= 0.0 {
                    continue;
                }
                // Where plants were already short, what they get moves with what is on offer.
                // Anywhere else they only go short once there is less than they need.
                let now = supply[at] / needed[at];
                let before = self.fixed.short[at];
                let filled = if before > SHORT {
                    (1.0 - before) * now / self.fixed.supplied[at].max(1e-9)
                } else {
                    (1.0 - before) * (now / self.fixed.supplied[at].clamp(1e-9, 1.0)).min(1.0)
                };
                short[at] = (short[at] + (1.0 - filled).clamp(0.0, 1.0)) / 2.0;
            }
        }
        made
    }

    /// What each good did in the turn the world came from.
    pub fn opening_goods(&self) -> BTreeMap<String, Good> {
        let mut goods: BTreeMap<String, Good> = BTreeMap::new();
        for lane in &self.world.lanes {
            let row = goods.entry(lane.good.clone()).or_default();
            row.asked += lane.home + lane.plants + lane.builders + lane.other;
            row.delivered += lane.delivered;
            // Value for now, and a price once every book is counted.
            row.price += lane.delivered * lane.clearing;
        }
        for row in goods.values_mut() {
            row.price = if row.delivered > 0.0 { row.price / row.delivered } else { 0.0 };
        }
        goods
    }

    /// Sales, inputs used, wages and site costs of every company, in that order.
    pub fn companies(&self) -> Vec<[f64; 4]> {
        let mut books = vec![[0.0; 4]; self.world.companies.len()];
        for (plant, row) in self.world.plants.iter().zip(self.books()) {
            for (total, value) in books[plant.company].iter_mut().zip(row) {
                *total += value;
            }
        }
        books
    }

    /// The same four for every industry.
    pub fn industries(&self) -> BTreeMap<&str, [f64; 4]> {
        let mut books: BTreeMap<&str, [f64; 4]> = BTreeMap::new();
        for (plant, row) in self.world.plants.iter().zip(self.books()) {
            for (total, value) in books.entry(&plant.sector).or_default().iter_mut().zip(row) {
                *total += value;
            }
        }
        books
    }

    fn books(&self) -> impl Iterator<Item = [f64; 4]> + '_ {
        self.world.plants.iter().zip(&self.receipts).map(|(plant, one)| {
            let run = if plant.planned > 0.0 { one.full * one.run / plant.planned } else { 1.0 };
            let goods: f64 = plant.outputs.iter().map(|row| row.sold * row.ask * row.outside).sum();
            let sales = goods + plant.other_sales * run;
            [sales, one.inputs_used, one.labour, one.site]
        })
    }

    /// Share of a full run each plant planned, and what it made.
    pub fn runs(&self) -> Vec<[f64; 2]> {
        self.receipts.iter().map(|one| [one.run, one.produced]).collect()
    }

    /// Plays one turn and returns what each good did.
    pub fn advance(&mut self) -> Vec<(String, Good)> {
        let planned = self.plan();
        let count = self.world.lanes.len();
        let made = self.make(&planned);
        struct Offer {
            plant: usize,
            output: usize,
            units: f64,
            terms: Terms,
            ask: f64,
            bracket: Bracket,
        }
        let mut offers: Vec<Vec<Offer>> = (0..count).map(|_| Vec::new()).collect();
        let mut needed = vec![0.0; count];
        let mut bids: Vec<Vec<(f64, f64)>> = vec![Vec::new(); count];
        let mut wages = 0.0;
        for (i, plant) in self.world.plants.iter().enumerate() {
            for row in &plant.inputs {
                let units = made[i] / self.fixed.made[i].max(1e-9) * row.per_output;
                needed[row.lane] += units;
                bids[row.lane].push((row.highest, units));
            }
            wages += self.labour_each[i] * made[i] + self.fixed.standing[i];
            for (o, row) in plant.outputs.iter().enumerate() {
                let units = row.stock * (1.0 - self.world.lanes[row.lane].spoils)
                    + made[i] * row.per_output;
                let terms = self.terms(i, o, units, made[i]);
                let ask = terms.opening;
                let bracket = Bracket::default();
                offers[row.lane].push(Offer { plant: i, output: o, units, terms, ask, bracket });
            }
        }
        // Families are the last to be counted, since these wages are theirs to spend.
        let richer = 1.0 + self.fixed.from_wages * (wages / self.fixed.wages.max(1.0) - 1.0);
        for (at, lane_offers) in offers.iter_mut().enumerate() {
            let lane = &self.world.lanes[at];
            bids[at].extend(lane.bids.iter().map(|(price, units)| (*price, units * richer)));
            let mut rivals: Vec<_> = lane_offers.iter().map(|one| (one.ask, one.units)).collect();
            let book = Book::new(&mut bids[at], &mut rivals);
            for one in lane_offers.iter_mut() {
                (one.ask, one.bracket) =
                    self.ask(one.plant, one.output, one.units, &one.terms, &book);
            }
        }
        for (i, receipt) in self.receipts.iter_mut().enumerate() {
            receipt.produced = made[i];
            receipt.offered = 0.0;
            receipt.sold = 0.0;
            receipt.revenue = 0.0;
            receipt.cut = made[i] < planned[i] * 0.999;
            receipt.labour = self.labour_each[i] * made[i] + self.fixed.standing[i];
            receipt.site = self.site_each[i] * made[i] + self.world.plants[i].idle;
            receipt.inputs_used = made[i]
                * unit_costs(&self.world.plants[i], &self.world.lanes)
                * self.fixed.inputs[i];
        }
        let mut goods: Vec<(String, Good, f64)> = Vec::new();
        for (at, lane_offers) in offers.iter().enumerate() {
            let first = &self.fixed.first[at];
            let units: Vec<f64> = lane_offers.iter().map(|one| one.units).collect();
            let supply: f64 = units.iter().sum();
            let before = self.world.lanes[at].clearing;
            let cheapest = before.max(1e-9);
            let weights: Vec<f64> = lane_offers
                .iter()
                .map(|one| {
                    let reach = self.fixed.reach[one.plant][one.output];
                    one.units * reach * (cheapest / one.ask.max(1e-9)).powf(self.world.sensitivity)
                })
                .collect();
            let fixed_orders = needed[at] * self.fixed.ordered[at]
                + first.builders * first.building.get(self.step).copied().unwrap_or(1.0)
                + first.other;
            let mut price = before;
            let mut asked = 0.0;
            let mut sold = Vec::new();
            // Families buy less when a good costs more, and what they pay depends on who sells.
            for _ in 0..3 {
                let dearer =
                    if first.clearing > 0.0 && price > 0.0 { price / first.clearing } else { 1.0 };
                asked = first.home * richer * dearer.powf(-first.elasticity) + fixed_orders;
                sold = share_out(asked.min(supply) * self.fixed.found[at], &units, &weights);
                let total: f64 = sold.iter().sum();
                if total <= 0.0 {
                    break;
                }
                price =
                    sold.iter().zip(lane_offers).map(|(n, one)| n * one.ask).sum::<f64>() / total;
            }
            let delivered: f64 = sold.iter().sum();
            for (one, sold) in lane_offers.iter().zip(&sold) {
                let receipt = &mut self.receipts[one.plant];
                receipt.offered += one.units;
                receipt.sold += sold;
                receipt.revenue += sold * one.ask;
                let row = &mut self.world.plants[one.plant].outputs[one.output];
                row.ask = one.ask;
                row.offered = one.units;
                row.sold = *sold;
                row.stock = one.units - sold;
                row.lower = one.bracket.lower;
                row.rejected = one.bracket.rejected;
                row.bracket_reference = one.bracket.reference;
                row.bracket_turns = one.bracket.turns;
            }
            let lane = &mut self.world.lanes[at];
            lane.pressure = if delivered > 0.0 {
                (asked / delivered).min(2.0)
            } else if asked > 0.0 {
                2.0
            } else {
                1.0
            };
            if delivered > 0.0 {
                lane.clearing = price;
            }
            lane.anchor = next_anchor(lane.anchor, lane.clearing);
            let value = delivered * price;
            let found = match goods.iter().position(|row| row.0 == lane.good) {
                Some(found) => found,
                None => {
                    goods.push((lane.good.clone(), Good::default(), 0.0));
                    goods.len() - 1
                }
            };
            let row = &mut goods[found];
            row.1.asked += asked;
            row.1.delivered += delivered;
            row.1.made += supply;
            row.2 += value;
        }
        self.step += 1;
        goods
            .into_iter()
            .map(|(name, mut good, value)| {
                good.price = if good.delivered > 0.0 { value / good.delivered } else { 0.0 };
                (name, good)
            })
            .collect()
    }
}
