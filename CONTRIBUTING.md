# Contributing

The most useful contributions are small and come with evidence: a run that was graded wrong, a site task that no longer works, or a new site.

## Before you start

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm test
pnpm bench selftest
```

`pnpm test` checks the live track's stage rules and guards. `selftest` runs the simulator grader in Chromium. If either fails on a clean checkout, open an issue with the output before changing anything.

Read [TERMS.md](TERMS.md). Low volume, guest booking, nothing booked, no IDs entered. That applies to anything you run while working on a change.

## Report a run that was graded wrong

This is the most valuable kind of issue. Stage detection uses general rules, and real airline sites keep finding the gaps. Open an issue with the site, the command you ran, the outcome label and what you think it should have been, and the run folder (at least `run.json` and the last screenshot). Do not attach API keys, CDP URLs or cookies.

## Fix or add a site

Each site is one JSON file in `tasks/`. The format is in the README under [Tasks](README.md#tasks).

- Pick a short domestic or regional route with several flights a day, so the date never sells out.
- `days_ahead` keeps the date in the future; leave `weekday` on a Tuesday or Wednesday unless the route does not fly then.
- Keep `stop_at` at `payment` for airlines and agencies. Payment is never entered.
- Add `patterns` only when the default rules miss a stage, and say in the pull request which run showed it.
- Run `pnpm bench live validate`, then one real run of the site, and say in the pull request what the run ended as.

## Change the harness

- Keep the two guards: card and booking requests are blocked in `src/live/probe.ts` and `src/live/evidence.ts`, and typed card or ID numbers are breaches. A change there needs a test that shows why.
- A change to grading needs a test in `test/live.test.ts`.
- Code passed to `page.evaluate` must not declare inner named functions. `tsx` compiles with keepNames, and the `__name` helper it adds does not exist inside the page.

Before you open a pull request:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm bench selftest
pnpm bench validate
```

## Results

The files in `published/` are generated from recorded runs by `pnpm publish:live`. Please do not edit them by hand. The results block and the model board in the README and `assets/results-*.svg` come from `pnpm run readme:results`, and `site/og.html` with `site/og.png` from `pnpm run og`. The tests fail when one of them is behind the published runs.

By contributing you agree that your work is licensed under [Apache-2.0](LICENSE).
