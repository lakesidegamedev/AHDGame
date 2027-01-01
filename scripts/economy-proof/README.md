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

| Question                               | Command                                 | Agent tool                       | Time                 |
| -------------------------------------- | --------------------------------------- | -------------------------------- | -------------------- |
| Is anything in the game broken or odd? | `npm run game:scan`                     | `game_scan`                      | seconds              |
| Does this one rule behave?             | `npm run game:rule -- test.json`        | `game_rule_test`                 | seconds              |
| What will this do to the next market?  | `npm run economy:quick -- spec.json`    | `economy_quick_check`            | about a minute       |
| Where are prices going?                | `npm run economy:path -- '{"turns":6}'` | `economy_price_path`             | half a minute a turn |
| Who wins the next elections?           | `npm run economy:votes`                 | `election_forecast`              | under a minute       |
| Can a forecast be trusted?             | `npm run economy:scoreboard`            | `forecast_scoreboard`            | seconds              |
| What drives this figure?               | none                                    | `economy_query`, `economy_model` | seconds              |
| Is the claim proven?                   | `npm run economy:proof -- spec.json`    | `economy_proof_start`            | an hour or more      |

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

**The election forecast** calls every open race from the live game as it is now, and plays
no turns. Where voting is under way it carries the count to the end. Where it is not, it
copies the few tables the vote reads, then has the game's own code close the primaries and
count votes on what voters think today. During voting, the chance beside each winner is how
often a lead of that size held in past races. Before it, only the gap is shown, because
nothing yet says how well those gaps hold. Each such forecast is kept and marked against the real
result, and against the guess that the same party wins again. Name a branch in `ref` to see
who a change to the voting rules would elect.

**The scoreboard** replays every way of forecasting from past turns and compares it with
the plainest guess: nothing changes. The long view shows a projection only for a figure and
distance where it has beaten that guess from at least five starting turns that share no
turns. Anywhere else it gives the usual size of a move and no direction.

**Kept worlds.** Each live refresh also saves the whole copy to
`~/.cache/ahd-economy-proof/worlds`, about 330 MB each, with the build orders of that
moment. The last seven are kept, then one a week for six weeks.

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
