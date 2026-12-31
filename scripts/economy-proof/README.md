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

## Use it from an agent

`npm run economy:proof:mcp` is an MCP server over stdio with four tools:
`economy_proof_start`, `economy_proof_result`, `economy_proof_list` and
`economy_proof_refresh_live`.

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

Players and politics hold still. It does not show how players react, or what slow
investment does over hundreds of turns. The balance of the books is exact; the
rest are 95% statements, not certainties.

## Cost

A turn takes about two and a half minutes on a large live world and under one on
a fresh one. The default proof is 12 runs of six turns, two at a time or more, at
low priority. For a first look, ask for one world. Finished runs of the same commit,
world and method are reused, so a second proposal against the same baseline costs
half as much. Everything lives in `~/.cache/ahd-economy-proof` and in local
databases named `econproof_*`. A fresh world is seeded once per seed version.
