## What & why

<!-- What does this change, and what problem does it solve? Link the issue. -->

## Checklist

- [ ] Lint, format, typecheck, and tests pass locally (the CI gate)
- [ ] New/changed API routes have integration tests
- [ ] Changelog note added under `content/changelog/unreleased/` (`npm run changelog:new`)
- [ ] Stable release only: I stated the bump and why, used the `(release)` title scope, and added both release changelogs. [Version rules](https://github.com/lakesidegamedev/AHDGame/blob/development/content/changelog/README.md#choose-the-next-version)
- [ ] Economy or turn-processing change: I completed the disclosure and `Affects:` line. The economy review requirements in CONTRIBUTING.md apply to this PR (enforced by custom-rules)
- [ ] Turn performance change: aged-world gate verdict pasted (`npm run perf:aged-benchmark -- ... --baseline before.json`, see `scripts/perf/aged-benchmark.ts`), or not a turn-path change

<!-- Ordinary PRs leave the game version alone. -->

## Conflict of interest

<!-- Tick exactly one box (the custom-rules check enforces this for contributors). See "Conflicts of interest" in CONTRIBUTING.md. You do not need to name your character or corporation here; you can disclose to a maintainer privately. -->

<!-- A conflict includes anything you play, own, lead or hold office in: a character, a corporation or its shares, a party, a government or a nation. A rule that applies to a whole category (every nation at war, every mining corporation) counts if you lead or own one in that category. -->

- [ ] This change does not directly affect anything I play, own, lead or hold office in
- [ ] It does, and I have disclosed it below or privately to a maintainer

<!-- Economy or turn code only: say who the change helps or hurts. Required by the check. -->

Affects:
