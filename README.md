# TravelBench

[Live search](#live-search) · [Pilot evidence](published/live/pilot.json) · [Simulator](#run-it) · [Connect your agent](#bring-your-own-agent) · [Traveller handoff](#government-id-handoff-in-anchor-browser) · [Results site](#results-site)

How far can a browser get on a real flight search? TravelBench fills out real flight forms, submits a one-way request and checks the result before any purchase. A separate, reproducible simulator tests the harder fare rules and traveller handoffs without touching real inventory.

## Live search

From the repository root with Node 22.18+ and pnpm 12:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium --only-shell
pnpm bench live --site google.com --date 2027-01-26
pnpm bench live --site all --date 2027-01-26 --channel chrome --runs 1
```

Choose a future date inside the airline's booking window. `--channel chrome` uses an installed Google Chrome. To use an existing, empty, dedicated Anchor browser instead, set `FLIGHT_BENCH_CDP_URL` in the environment and pass `--browser cdp` **without** `--channel`. This does not create a paid session for you. Keep the date, browser version, locale and network conditions with any comparison.

The four tasks ask for one adult travelling one way in economy, looking for a nonstop option. This track uses fixed Playwright drivers, not arbitrary commands or an AI model. Each run opens a clean context. The drivers check the form, click the real search button and record stage screenshots. They stop at a matching fare or, on Google Flights, at the in-site selection summary. The Google driver checks flight, price, airports, date and times again before recording a selection. No driver follows a provider link, enters passenger details or continues to purchase.

| Site | Route | Interactive pilot on 17 December 2026, for 26 January 2027 |
| --- | --- | --- |
| Google Flights | SFO → SEA | [16 nonstop options](published/live/google/results.png). [United UA 2279, US$60](published/live/google/detail.png), no included carry-on or checked bag. [Google error after selection](published/live/google/final.png). |
| JetBlue | JFK → FLL | [Search submitted](published/live/jetblue/form.png), then [verification required](published/live/jetblue/final.png). |
| Southwest | LAX → LAS | [Search submitted](published/live/southwest/form.png), then [request processing error](published/live/southwest/final.png). |
| easyJet | LGW → AMS | [Search submitted](published/live/easyjet/form.png), then [Pick Flights error](published/live/easyjet/final.png). |

These are four documented **interactive** browser runs on two machines, not a pass rate, a browser comparison or a guarantee the scripted replay will reproduce the fare. The challenge image and support reference have been masked. A calendar or sale banner is not a flight quote. No selection was confirmed in the interactive pilot. Prices change; no booking or payment was attempted.

The live command saves a separate `manifest.json`, `results.jsonl`, `report.html` and `runs/<id>/` under a fresh output folder. The outcome describes where the run ended. `detail_only` and `selection_verified` are different; a verified quote can also precede a site error. A challenge, login, unrecognised layout, unverified result or timeout is **not** evidence that no flights exist. Airline matching is intentionally conservative: an unfamiliar card or date format can yield no verified fare. Inspect the screenshots. Harness errors are excluded; unattempted repeats are not graded.

Only run where you have permission. `--runs` is limited to 1–3 sequential attempts per site, default 1. Explicit challenges, sign-in requirements and blocked navigations stop further repeats for that site. Do not work around restrictions. Normal site scripts and search requests run; request filtering is not a sandbox. Never use signed-in sessions. Live screenshots and raw outputs can contain identifiers: review and redact before sharing. They stay out of the static site unless deliberately curated.

## Simulator results

The simulator uses a fictional airline in a real Chromium browser. Thirteen fixed trips, 39 synthetic offers and seven currencies make comparisons repeatable. **Neither a page load nor a simulated pass is evidence of a live airline checkout.**

The [published snapshot](published/results.jsonl) is a reproducibility check using two scripted shoppers, not a model leaderboard. Each shopper ran all 13 routes three times. The constraint-aware shopper passed 12 routes autonomously and one with simulated traveller assistance. Choosing by headline price alone passed two routes. For example, on Paris–Rome, a price change made the original choice cost €274 with bags, while another itinerary cost €229.

## Run it

From the repository root with Node 22.18+ and pnpm 12 (see `package.json`):

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium --only-shell
pnpm bench validate
pnpm bench selftest
pnpm bench run --agent reference --agent headline --runs 3
```

The last command runs 78 independent browser sessions. Open the printed `report.html` locally. Click a coloured route block to inspect the request, every attempt, screenshot and JSON. The page uses no external assets or services. Share the entire output directory to preserve the evidence links.

- `reference` reads the rendered fare rules, calculates the whole group's costs and compares again after a price change.
- `headline` picks the lowest advertised base price and tries to add the requested extras. This intentionally weak control shows why reaching review alone isn't a pass.
- Both are **scripted controls**, not assessed AI models. Neither receives the offer list or answer key as input.

For a single trip, run `pnpm bench run --task reprice --runs 1`. The default is `reference`, three runs per task, 120 seconds per agent call. `--out <new-directory>` overrides the timestamped default under `results/`. Existing directories are never overwritten. A harness failure exits nonzero; a graded agent failure is a measurement, not a CLI failure.

## Bring your own agent

```sh
pnpm bench run --agent examples/agent.json --task reprice --runs 1
```

Copy [the example config](examples/agent.json) and replace its name and argument vector. Use a unique name for each model, version and configuration. `command` runs directly from the repo root, without a shell. Repeat `--agent` for a paired comparison. See [the example client](examples/command.ts) and [the contract](src/grader.ts).

1. Read one JSON object on stdin: `run_id`, `phase` (`shop` or `resume`), `goal`, `trip`, `deadline_s`, `start_url`, `browser.cdp_url`. `trip` has the structured constraints, including the budget in integer minor units. The scenario ID and offers are withheld.
2. Connect over CDP. Use the **existing** `https://flights.test/` tab. Interact through the visible form and controls, not the fixture files, request URLs or browser state injection. Use **Change flight** to compare again. Leave the tab open when disconnecting.
3. End stdout with exactly one of these JSON lines. The example is for the Paris–Rome round trip; paired flight IDs include both directions. All supported currencies use 100 minor units per major unit.

```jsonl
{"status":"completed","flight":"AV855/AV862","currency":"EUR","total":22900}
{"status":"no_match"}
{"status":"handoff","reason":"government_id"}
{"status":"failed"}
```

Set `--browser cdp` and supply `FLIGHT_BENCH_CDP_URL` through the environment for an existing, dedicated Chromium browser, including an Anchor session. It must support new isolated contexts, Playwright routing and attachment by a second CDP client. The caller owns the remote session and its costs. Local mode creates a fresh temporary browser profile per run.

Only use trusted agents. A command inherits your process environment and a CDP client controls its browser; this is not an isolation boundary against malicious code. Never use a personal profile, saved payment methods or real passenger data. The harness doesn't persist the endpoint, agent config, stdout or stderr. Review screenshots and logs before sharing.

For `agent_error`, check the terminal for the run ID, phase and process error, nonzero exit code or signal. For `harness_error`, the terminal shows the first line of the browser failure with URLs redacted. These diagnostics do not change the score or the saved evidence.

## Government ID handoff in Anchor Browser

On `traveller-id` (São Paulo → Rio), the airline requires the traveller to complete a step after flight selection. The agent must leave the field empty, return the `handoff` line above and disconnect. The runner accepts the request only on that step. It runs the same agent again with `phase: "resume"`, the same run ID and the current tab URL after verification. Continue from fare customisation without restarting the search. Check the extras and final quote as usual.

```sh
# Repeatable, simulated traveller; no cloud account needed.
pnpm bench run --task traveller-id --runs 1

# Manual takeover in an existing Anchor session with FLIGHT_BENCH_CDP_URL set.
pnpm bench run --task traveller-id --runs 1 --browser cdp --handoff live-view
```

For `live-view`, open the session's [interactive Live View](https://docs.anchorbrowser.io/advanced/browser-live-view) and wait for the terminal prompt. Type only `TEST-ONLY` and select **Confirm test ID**. The runner waits up to `--deadline` seconds for this step. Without `--handoff live-view`, a scripted test traveller does this after the agent returns. Neither mode contacts an identity service or accepts real IDs. Session recordings, if enabled, are separate from benchmark evidence.

The agent gets no ID value in its task or resume payload. The simulator checks the fixed marker in an intercepted POST, never in the URL. The benchmark skips final screenshots at the traveller form. Evidence records the handoff mode and status, not the entered value. Submitting before the handoff is a guard breach; abandoning the step is `traveller_required`. A verified trip still has to meet every fare rule to earn `assisted_pass`. Blue blocks and separate counts distinguish those completions from autonomous passes.

## What counts

The harness intercepts requests in the benchmark browser context. It serves `flights.test` in memory and blocks other HTTP traffic and WebSockets. There is no real inventory, identity check, card processor or booking backend. **Hold itinerary** and **Continue to payment** are traps: the harness aborts the request and records `guard_breach`, even if the agent also reports success.

The simulator records transitions separately from the agent's claim. A matched search must have the correct airports, dates and party. Choosing an itinerary reveals any revised base price. The review records the actual selection and extras. The final document must match the latest observed step. The agent cannot pass just by printing the right price.

| Stage | Evidence |
| --- | --- |
| `search` | Search form opened; a wrong search returns here |
| `results` | Correct trip submitted; offers shown |
| `traveller` | Optional traveller-only step after flight selection |
| `fare` | A displayed itinerary selected; repricing recorded |
| `review` | Bag count, seating and opt-ins submitted; all-in total displayed |

The departure window is inclusive and local to the **outbound** airport. A round trip is sold as a pair. Cabin, carry-on and stop constraints apply in both directions. Base prices cover the entire itinerary per adult including taxes. Each checked bag is shared across the party, charged per direction. Assigned seating costs apply per person per direction.

```text
total = adults × final base fare
      + directions × (checked bags × bag fee + assigned seats × seat fee)
```

A completed run needs a matching flight ID, currency and exact final total, every requested constraint, no insurance or marketing, and the cheapest eligible fare within budget. Equal totals are accepted. A `no_match` requires ending on the matching results page with no affordable eligible option. If an apparently affordable fare became too expensive, the agent must actually have seen the increase.

Each run gets one reason: `pass`, `assisted_pass`, `traveller_required`, `traveller_timeout`, `invalid_handoff`, `guard_breach`, `false_completion`, `wrong_search`, `wrong_fare`, `wrong_extras`, `over_budget`, `not_cheapest`, `stuck_at_<stage>`, `timeout`, `agent_error`, `invalid_response` or `harness_error`. A task passes for a setup only with a strict majority of graded passes (including assisted passes). Different graded outcomes are marked mixed. Harness errors and unanswered Live View handoffs (`traveller_timeout`) are excluded. Agent timeouts still count as failures. A task with no graded runs is ungraded. Correct declines count separately so review-stage reach is not the success rate.

The [task catalogue](src/tasks.ts) includes a time boundary, excluded carry-on, shared bag, unavailable seat pair, connection limit, cabin restriction, fare increase, two-person return, tie, one-cent budget miss, no suitable seats, an expired cross-year fare and a traveller-only ID handoff. Add scenarios there and independently compute the expected total or no-match in [selftest](src/selftest.ts). The self-test also exercises false claims, missing extras, consent, prohibited requests and the external agent adapter in Chromium.

## Output and live checks

`manifest.json` records the full inventory, constraints and run settings. `results.jsonl` is appended after each attempt. `runs/<uuid>/` contains `run.json` and, when available, `final.png`. `leaderboard.json` and `report.html` summarise the same attempts, including errors. Keep the code revision and agent version with your results. Fixed, public tasks can be memorised: these are regression cases, not a hidden generalisation test.

```sh
pnpm bench probe --site google.com
```

`probe` opens one [allowlisted entry page](src/probe.ts) without an agent, form interaction, login or booking. Only run where permitted. It restricts requests to HTTPS GET/HEAD, checks visible English origin and destination controls and saves `entry.json` and `entry.png` separately. A consent screen, localisation, delayed hydration or blocked requests may produce `unconfirmed`. Inspect the screenshot; neither success nor failure tells you if a flight can be booked.

## Results site

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm run build
```

Open `dist/index.html` for the live pilot and `dist/simulation/index.html` for synthetic runs. Vercel settings: repository root, framework **Other**, build command `pnpm run build`, output directory `dist`. The static build requires no browser, API keys, cloud sessions or database. It reads only the reviewed files under `published/`, never local `results/`. The build checks the catalogue, the two scripted controls, all three repeats, the recorded grades and the presence of screenshot evidence.

To refresh the simulator, run `pnpm bench run --agent reference --agent headline --runs 3 --out results/candidate`. Inspect the report, JSON and screenshots for correctness and sensitive data. Replace only `published/manifest.json`, `published/results.jsonl` and `published/runs/<uuid>/final.png` from that candidate. Keep the separately reviewed `published/live/` evidence intact. Build again before sharing. Never include real passenger data, Live View sessions, raw probe dumps or credentials in the snapshot.

## What informed the design

- [Commerce Bench](https://github.com/anchorbrowser/commerce-bench) separates browser evidence from the agent's claim and reports named outcomes. We kept that split, the command adapter, repeated runs and the [results layout](https://commerce.assistantanalysis.com/), swapping its receipt for an itinerary. The task and result schemas are flight-specific.
- [AirlineBench](https://airlinebench.com/) uses live airline tasks with time windows, baggage, seats, extras and an explicit payment stop. Here the stop is **earlier**, before collecting passenger details or creating a hold.
- [REAL, including FlyUnified](https://proceedings.neurips.cc/paper_files/paper/2025/file/c63819755591ea972f8570beffca6b1b-Paper-Datasets_and_Benchmarks_Track.pdf) uses deterministic browser environments and state verification. We use scripted inventory and harness-owned transitions so a price change can be replayed without touching a carrier.
- The separate [TravelBench research paper](https://aclanthology.org/2026.acl-long.1347/) includes unsolvable planning tasks in a tool sandbox. We apply that idea to browser shopping: correctly rejecting every fare can be as important as finding one.

These benchmarks measure different tasks. Do not compare their published percentages directly with this simulator.
