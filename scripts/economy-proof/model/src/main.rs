//! Reads a market as it ended one turn and says what the next turns look like.
//! Usage: economy-model [before.json] < market.json > path.json
//! Give the world before a change to see what the change does; both must list the same goods.
mod market;
mod rules;

use std::collections::BTreeMap;
use std::io::{stdin, BufReader};
use std::time::Instant;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let world: market::World = serde_json::from_reader(BufReader::new(stdin().lock()))?;
    let (turn, turns) = (world.turn, world.turns);
    let started = Instant::now();
    let names = world.companies.clone();
    let mut economy = market::Economy::open(world);
    if let Some(file) = std::env::args().nth(1) {
        let before = serde_json::from_reader(BufReader::new(std::fs::File::open(file)?))?;
        economy = economy.after(&market::Economy::open(before));
    }
    let opening = economy.companies();
    let started_from = serde_json::json!({ "turn": turn, "goods": economy.opening_goods(), "industries": economy.industries() });
    let mut first = (Vec::new(), Vec::new());
    let steps: Vec<_> = (1..=turns)
        .map(|i| {
            let goods: BTreeMap<_, _> = economy.advance().into_iter().collect();
            if i == 1 {
                first = (economy.outputs(), economy.runs());
            }
            serde_json::json!({ "turn": turn + i as u32, "goods": goods, "companies": economy.companies(), "industries": economy.industries() })
        })
        .collect();
    if let Ok(file) = std::env::var("PLANTS") {
        std::fs::write(file, serde_json::to_string(&first)?)?;
    }
    let seconds = started.elapsed().as_secs_f64();
    println!(
        "{}",
        serde_json::json!({ "start": turn, "seconds": seconds, "companies": names, "opening": opening, "from": started_from, "steps": steps })
    );
    Ok(())
}
