# Economy proof

Answers one question about a balance change: does it do what it claims, on the
live world and on a fresh one, without hurting anything else?

It is not a world simulation. It runs the real engine for a handful of turns on
a cached copy of the economy's tables, with the old rules and the new ones, and
judges the difference.

## Run one

Needs Docker and the repository's dependencies.

```bash
bash scripts/economy-proof/setup.sh        # local database, once
npm run economy:proof -- my-change.json    # report on screen, exit code 0 if proven
```

```json
{
  "question": "Raising asks in short home markets fills more household orders.",
  "currentRef": "origin/development",
  "proposedRef": "my-branch",
  "claims": [{ "metric": "share.householdFill", "direction": "up", "atLeast": 0.005 }]
}
```

- `proposedRef` tests code. `config` tests `gameConfig` settings. Use either or both.
- `worlds` defaults to `["live", "2027-default"]`. Any seed preset works.
- `guards` changes what is protected and by how much. Revenue, wages, household
  purchases, losing plants and idle plants are always protected.
- `level.` figures compare in percent and `share.` figures in points, both as
  fractions: `0.02` is 2% or 2 points. Add `:industry` or `:commodity` to narrow
  one, such as `share.losing:agriculture`, `level.price:steel` or `share.fill:food`.

Capturing live needs `ECONOMY_PROOF_SOURCE_URI`, a read-only connection. The
capture only reads, refuses to run during a turn, and skips accounts, messages,
support and moderation data. Without it, use fresh worlds only. Refresh with
`npm run economy:proof -- --refresh-live`.

## The other tools

| Question                               | Command                                 | Agent tool                       | Time                   |
| -------------------------------------- | --------------------------------------- | -------------------------------- | ---------------------- |
| Is anything in the game broken or odd? | `npm run game:scan`                     | `game_scan`                      | seconds                |
| Does this one rule behave?             | `npm run game:rule -- test.json`        | `game_rule_test`                 | seconds                |
| What will this do to the next market?  | `npm run economy:quick -- spec.json`    | `economy_quick_check`            | about a minute         |
| What would this change do, unplayed?   | `npm run economy:change -- spec.json`   | `change_forecast`                | minutes, full 10 to 30 |
| Where are prices going?                | `npm run economy:path -- '{"turns":6}'` | `economy_price_path`             | half a minute a turn   |
| Where is the economy heading?          | `npm run economy:outlook`               | `economy_long_view`              | a minute, then kept    |
| Who wins the next elections?           | `npm run economy:votes`                 | `election_forecast`              | a few minutes          |
| Can a forecast be trusted?             | `npm run economy:scoreboard`            | `forecast_scoreboard`            | seconds                |
| What drives this figure?               | none                                    | `economy_query`, `economy_model` | seconds                |
| Is the claim proven?                   | `npm run economy:proof -- spec.json`    | `economy_proof_start`            | an hour or more        |

`npm run economy:data` loads the live game's figures for the scanner and the
statistics. It reads named tables only: no accounts, messages or individual votes.

**The rule test** takes any exported function under `src/lib` that takes one object,
from any commit, so it reaches politics, war and money as well as the market. It
shocks each input, compares two versions and can replay a rule along real history.
A rule that ships switched off still has to be tested: name the new function itself.

**The price path** solves the real market turn after turn. Stock, asks, prices and
capacity already ordered carry over, and opening cash is held steady. Paths are kept
and marked against the turns that follow. Over two turns it missed by 0.2% and 0.6%,
against 0.8% and 1.9% for guessing no change. Nothing is known yet about longer paths.
Give it `from` and a past turn to start from a kept copy and be marked straight away.

**The change forecast** has two speeds. `quick`, the default, plays one real turn with the
change and one without, then a small Rust model in `model/` carries both on. It keeps every
plant and the game's pricing, run planning and make-do rules, but clears each good once as a
pool. `full` carries on with the game's own solver. On the mining change, played in full,
the quick model called 79% to 89% of directions right over the next three turns and missed by
about a third of the size of the moves. After 11 turns that was 63% and 81%, because it keeps
an effect going too long. The full one, over turns 4 to 6, had 89% to 98% right. Each speed has its own
record, shown in every answer. The first use builds the model, so it needs `cargo`.

**The long view** says where GDP, population, household cash, debt, tax income, spending and
more are heading a day, three days, a week and two weeks from now, for every country or
good. A figure may lean on with its own growth or back to its usual level. Which, and how
far, is learned from every country together, using only turns already over. The range is
what past misses were, made wider when earlier ranges proved too narrow. On live history
GDP missed by about 40% of what guessing no change missed by, at every distance. Nothing
beat that guess for prices, jobs, inflation or interest rates, so no direction is given there.

**The election forecast** calls every open race from the live game as it is now, and plays
no turns. Where voting has not opened, it copies the few tables the vote reads, then has the
game's own code close the primaries and count votes on what voters think today. It then
draws 400 possible endings. Each turn of voting is a fresh poll, so past races show how far
polls move from any point to the end: a race moves as similar ones did, and a party moves
together across its races. The game's seat and electoral college rules turn each ending into
seats, which gives a chance of winning each race, a range of seats, and a chance of holding
a chamber. Name a branch in `ref` to see who a change to the voting rules would elect.

Replayed on every past election day with the whole vote still to come, the favourite won 90%
of races against 91% promised, and 80% seat ranges held 83% of the time. Before voting opens
the same movements are stretched over the wait. Those chances are estimates until real
results have marked them, so each forecast is kept and marked, also against the guess that
the same party wins again.

**The scoreboard** shows how each way of forecasting did from past turns, next to the
plainest guess: nothing changes. It counts as better only with five starting turns that
share no turns. With fewer, the long view calls it early signs.

Those are replays, and a method can be tuned to the history it is replayed on. So each long view
is also kept the first time it is made from a turn, never changed, and marked once its turns
are over. The scoreboard lists these as `calledInAdvance`.

**Worlds that are over.** Put the tables of an older world in
`~/.cache/ahd-economy-proof/past/<name>/data`, made by pointing `economy:data` at its
database with `ECONOMY_PROOF_HOME` set. Races there teach the election forecast how votes
move: odds learned only from the 1991 world fitted this one as well as its own history did.
For the economy they can only make ranges wider, because the rules have changed since. The
long view also says how the same method did there.

**A change nobody has played.** `change_forecast` plays a few real turns with the change and
without it, sees how cash moves between markets in them, and carries both markets forward
with the game's own solver and its own rules for how hard plants run. The gap is the
forecast. Slow drifts seen in the real turns, such as plants getting more efficient, go on and
fade. Each forecast is kept, and when a proof plays the same change in full the scoreboard says how
many figures it called in the right direction and how far off it was. New plants, player
choices and politics after the real turns are not in it.

Give it only the change and it compares with the code the change was made on: one step back for
a merged commit, or where the branch left development. Beside each figure it says how often
earlier calls of that kind, size and distance came true. Set `from` to a past turn to forecast a
change from before it went live and see what then happened, and `realTurns` to play more turns
in full for a change that works between markets.

**Building work.** A build is paid for when it is ordered and buys steel, machines and so on
until it is done. Both forecasts follow the orders already placed, so they show demand falling
away when big builds finish. Orders nobody has placed yet are not in it.

**Finished simulations.** Put the tables of a world simulation in
`~/.cache/ahd-economy-proof/sims/<name>/data` in the same way, with its database in
`ECONOMY_PROOF_SOURCE_DB`. Pull `macro money firms countryTurnTelemetry
commodityPriceHistory`. The scoreboard sets each run that opened like this world against
what this world then did, so it shows which figures a simulation gets right.

**Kept worlds.** Each live refresh also saves the whole copy to
`~/.cache/ahd-economy-proof/worlds`, about 330 MB each, with the build orders of that
moment. The last seven are kept, then one a week for six weeks. To keep an older turn, restore
a backup into a local database whose name starts with `econproof_` and run
`npm run economy:proof -- --keep-past <database>`.

**The scanner** is a list of SELECT statements in `rules/scanChecks.ts`. When a fault
gets past it, add a check there.

`npm run lab:mcp` starts the Lab, which serves all of it to agents over stdio, or over HTTP on
this machine only with `--http <port>` and a token file in `ECONOMY_PROOF_TOKEN_FILE`. A server other
people can reach should also set `ECONOMY_PROOF_SANDBOX` to a program that runs the command
after it with no network, keys or other files, since anybody's branch can be tested there.

## Why the answer can be trusted

The market clears by iteration and does not settle on one exact answer. Even two
runs of the same code differ, and a nudge of one part in ten thousand to company
and household cash reshuffles which plants win. Comparing one run
before with one run after therefore proves nothing. So a proof asks three things,
and all three must pass in every world.

1. **Do the books balance?** Imports equal exports, deliveries add up by buyer,
   and nobody receives goods that were not there. These are identities, checked
   on every turn of every run to one part in a billion.
2. **Is the effect real and large enough?** Each version runs several times from
   nudged wallets. The spread between runs of the same rules is the noise. A
   claim passes only when its whole 95% interval clears the stated minimum. Each
   run counts once, however many turns it has.
3. **Is it settling?** If the effect's steps shrink by a factor `r` each turn, at
   most `last step * r / (1 - r)` is still to come. That is added to the interval.
   An effect that is still building is never called proven.

The finding is `proven`, `refuted` or `not shown`. **Not shown is not a pass.** Try
more `repeats` for a noisy figure or more `turns` for a slow one.

Claims are written down before the run. Large movements that nobody claimed are
listed separately, against a stricter bar because every figure is searched.

When the live world has moved on since the capture, the report also compares the
runs of the current rules with the turns that really happened, so you can see how
close the method lands.

## What it does not cover

The full proof records the economy only: test inflation, politics and war rules with
the rule test. Players and politics hold still. It does not show how players react, or what slow
investment does over hundreds of turns. The balance of the books is exact; the
rest are 95% statements, not certainties.

## Cost

A turn takes about two and a half minutes on a large live world and under one on
a fresh one. The default proof is 12 runs of six turns, two at a time or more, at
low priority. For a first look, ask for one world. Finished runs of the same commit,
world and method are reused, so a second proposal against the same baseline costs
half as much. Everything lives in `~/.cache/ahd-economy-proof` and in local
databases named `econproof_*`. A fresh world is seeded once per seed version.
