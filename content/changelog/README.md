# Changelog

Release notes live here, in two audiences:

| Directory                     | Audience                                                     | Published at                                  |
| ----------------------------- | ------------------------------------------------------------ | --------------------------------------------- |
| [`public/`](./public)         | Players: one post per release                                | `/changelog/<version>` and the GitHub release |
| [`dev/`](./dev)               | Developers: the full record per release                      | folded from `unreleased/` at release          |
| [`unreleased/`](./unreleased) | Notes from merged pull requests waiting for the next release | not published                                 |
| [`npp/`](./npp)               | Non-player politician engine versions                        | `/changelog/npp`                              |
| [`legacy/`](./legacy)         | Frozen pre-0.4.0 history                                     | `/changelog/legacy`                           |

## Player posts

Each player-facing post is named for its version. The stem is the published URL
(`/changelog/<version>`) and is in the sitemap, so it never changes once
shipped. Retired addresses are redirected in `src/lib/changelog/retiredSlugs.ts`.
`npm run changelog:release` drafts the post from the notes it folds. The draft is
raw material: rewrite it as prose for a player, and keep em and en dashes out of it.

## Adding to it

A pull request writes a note, not a version:

```
npm run changelog:new -- "Union dues cost campaign funds"
```

That creates `content/changelog/unreleased/<topic>.md`, named for your branch so
two branches in flight never write the same path. It carries no version, because
a version belongs to a release and your pull request is not one.

## Cutting a release

### Choose the next version

Ordinary pull requests leave the game version alone. The release PR applies one
bump for the strongest change players receive in the release batch.

| Bump  | When to use it                                                                                                                     | Next version from `1.21.0` |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| None  | Routine deploys, internal maintenance, or features that are still disabled. Keep useful notes for their audience.                  | `1.21.0`                   |
| Patch | A compatible fix or improvement to existing behavior, including restoring the intended rule, a performance fix, or a security fix. | `1.21.1`                   |
| Minor | A new player capability or an intentional change to gameplay rules that keeps supported worlds, saves, and clients working.        | `1.22.0`                   |
| Major | A break in a documented compatibility promise, such as dropping a supported save format, client protocol, or public API.           | `2.0.0`                    |

Correcting a wage formula that was implemented incorrectly is a patch.
Deliberately changing what determines wages is a minor. The size of a change
or the number of notes does not decide the bump. Changelog badges organize the
notes and do not assign version numbers. A hotfix follows the same version
rules on a shorter schedule. A feature that is already in the code counts
when the intended player audience can first use it.

The web release is tagged `v<game version>`. An offline runtime release is
tagged `game-v<game version>` and uses the version of the game it actually
bundles. AHDClient and the Launcher have separate versions and bump when they
ship. A compatible rebuild of an otherwise unchanged client that only bundles
a newer game is a client patch. Preview releases use a suffix such as
`1.22.0-rc.1`. Nightly builds use a date or commit ID. Mobile store build
numbers increase independently of the version players see.

### Prepare the release PR

```
npm run changelog:release -- --bump minor --title "Bond market depth"
```

Check GitHub tags, published releases, and open release PRs before choosing
the number. An exact next version can also be supplied instead of `--bump`.
Use a release-scoped PR title such as `chore(release): 1.22.0 bond market depth`.

That folds every note in `content/changelog/unreleased/` into one
`content/changelog/dev/<version>.md`, drafts a player-facing
`content/changelog/public/<version>.md` for you to rewrite, sets the version in
`package.json`, and empties the unreleased directory. Merging the result to
`main` is what publishes it: the Release workflow tags `v<version>` and opens
the GitHub release from the public post.

## A branch cut before this

If your branch carries `content/changelog/dev/<version>-<topic>.md`, the guard
will reject it. Run:

```
npm run changelog:migrate
```

That moves the entry to `content/changelog/unreleased/<topic>.md` and strips the
version. Commit the move; the release that carries it assigns the number.

## NPP engine changes

Non-player politician behavior has its own version line and changelog, at
`content/changelog/npp/NPP_CHANGELOG.md` (rendered at `/changelog/npp`, linked
from the main feed). A pull request that changes NPP behavior does three
things:

1. Bumps `NPP_ENGINE_VERSION` in `src/lib/nppAutonomy/engineVersion.ts`: minor
   when an NPP decision changes, patch when none does (a fix or a cost-only
   change), major for a new autonomy tier.
2. Adds the version's section to the NPP changelog, newest first. A test fails
   when the newest section and the constant disagree.
3. Writes its unreleased note here as usual, and tags the pull request title
   `(npp engine X.Y.Z)`.

Engine 6 behavior is gated on autonomy `v6`; worlds below it keep the engine 5
behavior.

## Why it works this way

The generator used to hand out the next unused patch number per entry, which
made a version a per-pull-request unit. In six weeks that produced 313 entries
and reached 1.4.63, with 193 of them inside the 1.4 line alone and dozens
sharing a patch number. "1.4.38" was not a release, it was six unrelated pull
requests that merged on the same afternoon. On 2026-09-06 those entries were
folded into the ten releases that actually happened, ending at 1.6.0, and only
`changelog:release` mints a version now.

## Release review

Before cutting, compare the previous release tag with the production source,
not the author dates of commits. A branch written weeks ago can have reached
production today. Match every production change to a release note or a named
developer maintenance item; missing notes must be recovered from the source.
Keep notes for work that has not reached production in `unreleased/`.

Give balance changes their own prominent section. State the old and new values,
the affected countries or rulesets, and whether the change affects existing
worlds, newly created worlds or a gradual ramp. The developer fold preserves
the full note body as well as its summary, so detailed rules survive when the
source note is removed. Rewrite the public draft before publishing it.

Describe the change and its expected impact in neutral, concrete terms. Use
mechanics, values and scope instead of claims that a system is fairer, safer,
better or more faithful. Explain relevant previous behaviour without judging
it or celebrating its replacement. Distinguish expected effects from measured
results.

Keep existing version URLs. A small packaging fix can remain a real patch
release, but describe the actual fix instead of a bare version bump. Correct
older player posts where the original developer record already described a
material change. Developer source references and `content/changelog/coverage.json`
retain the production inventory; pending qualification belongs in developer
notes and is excluded from player-facing shipped claims.
