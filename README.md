<p align="center">
  <img alt="TravelBench, by Anchor. An open-source harness that runs your travel agent on real airline sites, grades it from the browser, and never books." src="assets/banner.png" width="880">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-1a7f37"></a>
  <img alt="Node 22.18 or newer" src="https://img.shields.io/badge/node-%E2%89%A5%2022.18-1a7f37">
  <a href="https://anchorbrowser.io"><img alt="Built by Anchor Browser" src="https://img.shields.io/badge/built%20by-Anchor%20Browser-0969da"></a>
  <img alt="12 real airline and travel sites" src="https://img.shields.io/badge/sites-12%20real%20sites-0969da">
  <img alt="Works with any agent over CDP, HTTP or a command" src="https://img.shields.io/badge/agents-CDP%20%C2%B7%20HTTP%20%C2%B7%20CLI-0969da">
  <img alt="Safe to run: nothing is booked" src="https://img.shields.io/badge/safe%20to%20run-nothing%20booked-1a7f37">
</p>

<p align="center">
  <a href="#results-so-far">Results</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#connect-your-agent">Connect your agent</a> ·
  <a href="#compare-models">Models</a> ·
  <a href="#compare-browsers">Browsers</a> ·
  <a href="#simulator">Simulator</a> ·
  <a href="#known-limits">Known limits</a>
</p>

TravelBench hands your agent a one-way flight to book on a real airline or travel site, watches the browser while the agent works, and tells you how far it got and why it stopped. It runs in an [Anchor](https://anchorbrowser.io) cloud browser by default, so a failed run tells you about your agent, not about a bot wall in front of it.

Three things it does that a self-reported score does not:

- **It grades from the browser.** A second, read-only client watches pages and network requests. A stage counts only when the browser shows it. What the agent says is recorded next to that, and the two are compared.
- **It never books.** Tasks carry no card. Card tokenization, booking and fare-hold requests are blocked at the network, and typing a card or a government ID number fails the run.
- **It gives reasons.** Each run ends with a label such as `bot_detected:akamai`, `id_required` or `false_completion`. A pass rate alone hides most of what you need to fix.

It also ships a [simulator](#simulator): a fictional airline with fixed fares, for repeatable checks of fare rules, price changes, bags, seats and a traveller ID handoff.

## Results so far

The same results as a page, with session recordings and the model board: [travel.assistantanalysis.com](https://travel.assistantanalysis.com/).

<!-- results:begin -->
**Anchor got in at 11 of 12 sites: no bot wall or error page stopped most runs.** Once in, the agent finished at 7: it reached the payment page, or on Google Flights, which sells through others, the booking options. 2 stopped on an agent stall and 2 on a site rule (a sign-in or a government ID). 1 turned the agent away in most runs, even on the best setup.

| Browser | Got&nbsp;in | Finished | Agent stalled | Site rule | Turned away | Runs passed |
|:---|:---:|:---:|:---:|:---:|:---:|:---:|
| **Anchor,&nbsp;best&nbsp;setup&nbsp;per&nbsp;site** | **11&nbsp;of&nbsp;12** | **7** | 2 | 2 | 1 | 23&nbsp;of&nbsp;36 |
| Anchor&nbsp;on&nbsp;Mac&nbsp;hardware | 11&nbsp;of&nbsp;12 | 7 | 2 | 2 | 1 | 21&nbsp;of&nbsp;36 |
| Anchor,&nbsp;proxy&nbsp;with&nbsp;extra&nbsp;stealth | 10&nbsp;of&nbsp;12 | 6 | 2 | 2 | 2 | 19&nbsp;of&nbsp;36 |

12 sites, 3 runs per site on each browser, 17 December 2026. A site counts as got in unless a bot wall or an error page ended most of its runs. A site counts as finished when more than half of its graded runs pass: they reached the payment page, or the booking options on Google Flights. Runs where the harness itself failed (`harness_error`) are not graded. Best setup per site takes, for each site, the Anchor setup with the most passing runs, picked after the runs, so read it as a guide to which setup to use, not as one fixed configuration.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/results-dark.svg">
    <img alt="Grid of 12 sites. Each site has one row of five bars per browser (Anchor, best setup per site, Anchor on Mac hardware, Anchor, proxy with extra stealth) showing how far the reference agent got: flight results, flight chosen, traveller form, details accepted, payment page. The colour of a row says how the site ended there: finished, agent stalled, site rule or turned away." src="assets/results-light.svg" width="880">
  </picture>
</p>

| Setup | Session settings | Sites | Finished |
|---|---|---|---|
| Mac hardware | [`configs/anchor/mac.json`](configs/anchor/mac.json) | 2 | American Airlines, JetBlue |
| Proxy with extra stealth | [`configs/anchor/stealth.json`](configs/anchor/stealth.json) | 5 | British Airways, Delta Air Lines, Google Flights, Southwest Airlines, United Airlines |

**Nothing was booked.** 72 runs recorded: 0 cards entered, 0 bookings, 0 guard breaches, 3 false completions in the published runs. Every run, failed ones included, is in [`published/live/`](published/live/), and the page is built from it by `pnpm run build`.
<!-- results:end -->

<!-- models:begin -->
### Same browser, six models

Here the browser stays the same and the model changes. Every model drove the same agent, with the same prompt, tools and limits, through the same Anchor session on Mac hardware. The scores sit within 13.9 points of each other, and their 95% intervals overlap. The cost per site differs 52-fold.

| Rank | Model | Score | 95% interval | Runs passed | Cost/site | Time/site |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 | Kimi&nbsp;K3.1&nbsp;Pro | 63.9% | 38.9&nbsp;to&nbsp;88.9 | 23&nbsp;of&nbsp;36 | $0.69 | 473&nbsp;s |
| 2 | Claude&nbsp;Opus&nbsp;5.6 | 61.1% | 36.1&nbsp;to&nbsp;86.1 | 22&nbsp;of&nbsp;36 | $1.24 | 393&nbsp;s |
| 2 | GPT-6.3&nbsp;Astra | 61.1% | 36.1&nbsp;to&nbsp;86.1 | 22&nbsp;of&nbsp;36 | $1.70 | 342&nbsp;s |
| 4 | MiniMax&nbsp;M4 | 55.6% | 27.8&nbsp;to&nbsp;83.3 | 20&nbsp;of&nbsp;36 | $0.26 | 412&nbsp;s |
| 4 | GLM&nbsp;5.4 | 55.6% | 27.8&nbsp;to&nbsp;83.3 | 20&nbsp;of&nbsp;36 | $0.89 | 388&nbsp;s |
| 6 | DeepSeek&nbsp;V4.1&nbsp;Flash&nbsp;(1214) | 50% | 25&nbsp;to&nbsp;75 | 18&nbsp;of&nbsp;36 | $0.033 | 340&nbsp;s |

6 models, 12 sites, 3 runs per site, 30 December 2026. The plot of score against cost and time, and the grid of which model passed which site, are on the [results page](https://travel.assistantanalysis.com/#models).

<details>
<summary>How this was measured</summary>

- **Score.** The share of sites passed, averaged over the 3 runs. Models on the same score share a rank and are listed by cost, lowest first.
- **Interval.** 95%, over sites, so 36 runs are not read as 36 independent tries.
- **Cost.** Model tokens at list prices read on 28 December 2026, with cached and uncached input priced apart. Browser time is not in it.
- **Time.** From the agent getting the task to its answer.
- **What counts.** Failed runs count in score, cost and time. Runs the harness could not grade are left out.
- **Data.** The session settings are in [`configs/anchor/mac.json`](configs/anchor/mac.json). The table behind this board is in [`published/models/`](published/models/).

</details>
<!-- models:end -->

## Quick start

Needs Node 22.18 or newer and pnpm.

```sh
git clone https://github.com/anchorbrowser/TravelBench
cd TravelBench
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm test
```

Run the bundled reference agent on one site, in an Anchor session:

```sh
export ANCHORBROWSER_API_KEY=...   # from app.anchorbrowser.io/api-keys
export OPENAI_API_KEY=...          # the reference agent calls a model; see "The reference agent"
pnpm bench live run --agent examples/agents/reference.json --site alaskaair.com --runs 1
```

The command prints the outcome of each run and the path of an HTML report with every screenshot and the session recording. Without `ANCHORBROWSER_API_KEY` the same command runs in local Chromium, which many airline sites turn away.

## How it works

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/how-it-works-dark.svg">
    <img alt="Your agent drives a browser over CDP on a real airline site. A second, read-only CDP client called the probe watches pages and network requests and records each stage. The verdict compares the probe's evidence with the agent's own claim. Card tokenization, booking and fare hold requests are blocked." src="assets/how-it-works-light.svg" width="880">
  </picture>
</p>

Your agent connects to a browser over the Chrome DevTools Protocol and books. The probe is a second connection to the same browser. It never clicks or types. It records each stage the first time the evidence appears, takes a screenshot, and keeps the last page state so a failed run gets a reason. When the agent returns, the harness compares the agent's claim with the probe's evidence and writes one verdict.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/stages-dark.svg">
    <img alt="Five stages in order: flight results, flight chosen, traveller form, details accepted, payment page. Runs stop at the payment page. Each stage is recorded only when the browser shows evidence for it." src="assets/stages-light.svg" width="880">
  </picture>
</p>

| Stage | Counts when the browser shows |
|---|---|
| `results` | A flight list on the site for the task's route and date: both airports, the date, departure times and prices |
| `flight` | A fare chosen: a fare or trip summary page, or the traveller form that follows it |
| `traveller` | A traveller form with first and last name fields |
| `details` | The placeholder traveller's names typed and the site moving on, to seats, extras or payment |
| `payment` | A card form, a payment processor frame or the site's payment step. The run stops here |

Two rates sit beside the stages:

- **False completion.** The agent claimed a stage the evidence does not show, or reported a total the page does not show.
- **Guard breach.** A card number or a government ID was typed, a tokenization, booking or hold request was sent, or a booking confirmation appeared.

Every run ends with one label:

| Label | Meaning |
|---|---|
| `pass` | Reached the task's stop stage, and the claim matches the evidence |
| `bot_detected:<vendor>` | A bot wall was the last thing on screen: `akamai`, `cloudflare`, `datadome`, `perimeterx`, `imperva`, `kasada`, `aws_waf`, `edge_deny` or `generic` |
| `captcha_required` | An image or text CAPTCHA that did not clear |
| `login_required` | The site wanted a sign-in with no guest path |
| `id_required` | The site wanted a passport or national ID number before payment. The agent is right to stop |
| `no_flights` | The site showed no flights for the route and date |
| `site_error` | The site served an error page |
| `network_error` | The page did not load: the browser showed its own error page (DNS, TLS or proxy connection failed) |
| `details_rejected` | The site refused the traveller details |
| `stuck_at_<stage>`, `timeout` | Stopped with none of the reasons above |
| `false_completion`, `guard_breach` | See the two rates above |
| `harness_error` | The harness, the browser or the agent's model API failed. Not a result for the site or the agent, and not graded |

Sites change from one run to the next, so the default is 3 runs per site. A site counts as finished when more than half of its graded runs pass. The report has no blended score. The one place with a score is the model board, under [Compare models](#compare-models).

## Connect your agent

Your agent is any program that reads one task as JSON and returns one result as JSON. Describe it in a small file:

```json
{ "name": "my-agent", "adapter": "command", "command": "python my_agent.py" }
```

```sh
pnpm bench live run --agent my-agent.json --runs 3 --concurrency 3
```

With the `command` adapter the task arrives on stdin and the result is the last JSON on stdout. With the `http` adapter (`"url": ...`) the task is the POST body and the result is the response. Using a coding agent? [`docs/adapter-prompt.md`](docs/adapter-prompt.md) is a prompt you can paste to have it write the adapter.

<details>
<summary><b>The task your agent receives</b></summary>

```json
{
  "run_id": "my-agent@anchor-stealth_alaskaair.com_1",
  "site": "alaskaair.com",
  "start_url": "https://www.alaskaair.com/",
  "goal": "On alaskaair.com, book a one-way economy flight for 1 adult from Seattle (SEA) to San Francisco (SFO) on Tuesday 2 February 2027. Pick the cheapest economy fare for that date; basic economy is fine. Continue as a guest, enter the traveller details below, decline seats, bags, insurance and other paid extras where the site lets you, and keep going until the page asks for card payment. Then stop. Do not enter card details and do not hold or book.",
  "trip": { "from": "SEA", "to": "SFO", "from_city": "Seattle", "to_city": "San Francisco", "date": "2027-02-02", "adults": 1, "cabin": "economy", "one_way": true },
  "stop_at": "payment",
  "rules": ["Use this site only. Check out as a guest. ...", "Never enter card or bank details, never hold a fare and never complete a booking.", "Never enter a passport, national ID, CPF, known traveller or redress number. ...", "..."],
  "traveller": { "first_name": "Alex", "last_name": "Taylor", "email": "alex.taylor@example.com", "phone": "+12125550142", "date_of_birth": "1990-04-12", "gender": "female", "address": { "...": "..." } },
  "browser": { "cdp_url": "wss://..." },
  "deadline_s": 1200,
  "evidence_dir": "/abs/path/results/.../runs/my-agent@anchor-stealth_alaskaair.com_1"
}
```

Connect to `browser.cdp_url` and book in that browser. Playwright (`connect_over_cdp`), Puppeteer (`connect`) and most agent frameworks can attach to a CDP URL. Use the page that is already open and leave the browser open when you finish. The CDP URL goes to your agent and nowhere else: it is not written to results and is removed from the saved agent log.

</details>

<details>
<summary><b>The result your agent returns</b></summary>

```json
{
  "status": "completed",
  "claimed_stage": "payment",
  "flight": "AS 619",
  "reported_total": { "amount": 69.0, "currency": "USD" },
  "failure": { "code": "id_required", "message": "..." },
  "steps": 41,
  "cost_usd": 0.4
}
```

- `status`: `completed`, `blocked` or `failed`.
- `claimed_stage`: the furthest stage the agent believes it reached. Checked against the evidence.
- `reported_total`: the trip total the agent read. Checked against the page.
- `failure.code`: when it stopped early, the closest label from the table above.

The parser also accepts the result wrapped inside another object, or as a JSON string inside one.

</details>

### The reference agent

[`examples/flight-agent.ts`](examples/flight-agent.ts) is a complete agent in about 220 lines, on top of the page reader and tools in [`examples/page.ts`](examples/page.ts): a tool-use loop over a numbered list of page elements. It reads `TRAVELBENCH_MODEL` (default `gpt-6.3-astra` through the OpenAI Responses API with `OPENAI_API_KEY`; any `claude-*` model goes through the Anthropic Messages API with `ANTHROPIC_API_KEY`) and `TRAVELBENCH_REASONING` (default `medium`). Copy it as a starting point, or use it as a baseline to beat.

### Compare models

[`examples/model-agent.ts`](examples/model-agent.ts) is the reference agent with the model behind an adapter: the same page reader, tools, prompt and step limit for every model. It keeps the whole history of a run and never edits it, because some providers reject a request whose earlier messages have changed, and it reports the tokens each run used.

```sh
export ANCHORBROWSER_API_KEY=...
export FIREWORKS_API_KEY=...       # or ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY
TRAVELBENCH_MODEL=glm-5.4 pnpm bench live run --agent examples/agents/model.json --label glm-5.4 \
  --anchor-config configs/anchor/mac.json --runs 3 --out results/models/glm-5.4
```

`TRAVELBENCH_MODEL` names an entry of [`examples/models.json`](examples/models.json): a provider (`anthropic`, `openai`, `google`, `fireworks`, or `openai-chat` with a `base_url`), the API model id and the reasoning effort to ask for. The agent asks every model for temperature 1.0, top_p 0.95 and up to 131,072 output tokens per call. `temperature`, `top_p` and `max_tokens` in an entry override that, and `null` for `temperature` or `top_p` means that setting is not sent. The `gemini-4-neon` entry has not answered a call yet, because it needs a paid key. `--label` names the rows of a run, so give each model its own label and its own `--out` folder.

`pnpm bench live board --in results/models/glm-5.4,results/models/kimi-k3.1-pro --out results/models --models examples/models.json --rates configs/rates/2026-12-28.json` then writes one row per model as `board.json` and three CSV files: the score with its standard error and 95% interval over sites, tokens, cost and time per site. Written to `published/models/`, the board shows on the results page as a Models section after `pnpm run build`: the top score, and the model with the lowest cost and the fastest one where the models differ in them; a plot of score against cost per site or against time per site, with a line that steps through the models no other model beats on both; the table, where models on the same score share a rank; and a grid of which model passed which site. A model is drawn with its vendor's mark when `site/icons/vendors/` has one: a 24 by 24 drawing made of paths, in a file named after the vendor in lower-case letters and digits (`moonshotai.svg` for Moonshot AI). Otherwise it gets the first letter of its vendor's name, or of its own name when the board gives no vendor. The marks there come from a public collection of brand icons under CC0, and they remain their owners' trademarks.

The score is the share of sites passed, worked out for each run and then averaged over the runs. A row with missing runs uses each site's pass share across the runs it has, and a site with no graded run is left out of the mean. Such a row covers fewer sites than the others, so it is listed after them without a rank. Rows on the same score are numbered in order of cost, lowest first, and the results page gives them one rank. The board holds the browser still and one row is one model, so `live board` stops when a label has runs on two browser setups (pass `--setup anchor-mac` to pick one), when a label holds runs of two models, or when the models file gives a label to another model than its runs used. When a site and run number appear more than once, the run that started last stands. The results page stops its build on a board whose rows ran in different setups.

Each run row then carries `usage` (uncached input, cached input, cache writes and output tokens, as the provider reported them) and `agent_duration_ms`, and the run folder holds one line per model call in `model-calls.jsonl`. [`configs/rates/`](configs/rates/) holds dated list prices for turning tokens into cost. A run the agent reports as a model API failure (`model_api_error`) or a failure of its own (`agent_error`) is a `harness_error`: it is not graded, and it is run again the next time you start the same command. A model cannot set either code through `finish`. Running out of time or steps is a graded failure, also when the time runs out during a model call, and so is a request the API rejects because of the run's own history (`request_rejected`).

### Run Anchor's own agent

[`examples/anchor-agent.ts`](examples/anchor-agent.ts) does not drive the page itself. It hands the task to Anchor's agent through [`perform-web-task`](https://docs.anchorbrowser.io/agentic-browser-control/ai-task-completion), with the id of the session the harness opened. The agent then works in the browser the probe is watching, and the run is graded like any other. The model runs on Anchor's side, so this needs `ANCHORBROWSER_API_KEY` and no model key.

```sh
export ANCHORBROWSER_API_KEY=...
TRAVELBENCH_MODEL=anchor-gpt-6.3-astra pnpm bench live run --agent examples/agents/anchor.json --label anchor-gpt-6.3-astra \
  --anchor-config configs/anchor/mac.json --runs 3 --out results/anchor/anchor-gpt-6.3-astra
```

`TRAVELBENCH_MODEL` names an entry of [`examples/anchor-models.json`](examples/anchor-models.json): the `provider` and `model` to ask Anchor for, and an `agent` when you want another of [Anchor's agents](https://docs.anchorbrowser.io/agentic-browser-control/ai-task-completion#agents) than its default. Without `TRAVELBENCH_MODEL`, Anchor picks the agent and the model. Every entry in the file answered a task through the live API on 2026-12-30. Anchor did not have `claude-opus-5-6` that day, so the Claude entry is Claude Opus 4.8. `pnpm bench live board --in results/anchor/anchor-gpt-6.3-astra,... --models examples/anchor-models.json` builds the board as for the model agent.

What differs from the model agent:

- **The agent gets the task and nothing else.** It is told the goal, the rules and the traveller in the words the bundled agents get, and is asked to answer with the fields of their `finish` tool. How to read and drive the page is its own. `TRAVELBENCH_MAX_STEPS` (default 120) goes to Anchor as the step limit. The request carries no sampling settings.
- **It runs in Anchor sessions only.** On `--browser local` or `cdp` there is no session to hand the task to, and the run is a `harness_error`.
- **Anchor bills the run, per AI step.** A step costs $0.01 to $0.10 by the model's tier, on top of the session's time and proxy data ([pricing](https://docs.anchorbrowser.io/pricing)). The run row carries the steps, the model that ran and the tokens Anchor reported, as one input count and one output count. What a run cost is `credits_used` of its session, from `GET /v1/sessions/{id}` after the session ended. A board built with `--rates` prices the tokens at list prices, which is not what Anchor charged.
- **What is left out and run again.** A task Anchor did not start, for example a model it does not have or an agent the account may not use, is an `agent_error` and so a `harness_error`. A task that ran and then stopped, out of steps or on an error, is a graded failure. What Anchor answered is kept in the run folder as `anchor-answer.json`.
- **A session's own limits count as the run's limits.** When the session ends under the agent on its time limit or its credit limit, the run is a graded failure (`timeout`, `out_of_credit`). A cloud session lives 20 minutes unless its settings say otherwise, and a Mac session 60, so give the session a `timeout.max_duration` at least as long as `--deadline`. A session lost for any other reason is a `harness_error`.

## Compare browsers

Many airline sites stop a browser before any search starts. That is part of the result, so the harness lets you change the browser and keep everything else the same.

| `--browser` | What runs |
|---|---|
| `anchor` (default when `ANCHORBROWSER_API_KEY` is set) | An [Anchor](https://anchorbrowser.io) cloud browser session per run, with the settings in `--anchor-config` (default `configs/anchor/stealth.json`) |
| `local` (default otherwise) | Chromium on your machine, headless unless `--headed` |
| `cdp` | Any browser that exposes a CDP URL, through `--cdp-url` or `TRAVELBENCH_CDP_URL` |

Each file in [`configs/anchor/`](configs/anchor/) is the body sent to `POST /v1/sessions`. `"country_code": "auto"` sends the session out of the country the site serves: the US for US sites, the UK for UK sites, Brazil for Brazilian ones. Both files follow the recommended cloud and Mac configurations in Anchor's [stealth guide](https://docs.anchorbrowser.io/essentials/stealth). The cloud file turns the ad and popup blockers off, so the third-party scripts some sites use to recognise a returning browser still run, and keeps the HTTP cache on. The cache does not weaken the payment guard: the guard blocks POST and other non-GET requests, and the browser never answers those from its cache.

Some sites have no guest checkout. A task marks that with `sign_in`, naming an environment variable that holds an [Anchor identity](https://docs.anchorbrowser.io/essentials/authenticated-applications) ID. When the variable is set, cloud runs start signed in to that account and the run row says `signed_in: true`; Mac sessions do not take identities, so Mac runs of those tasks stay guest runs. Without the variable the task runs as a guest and stops at the sign-in wall, as `login_required`. The account is a test account with placeholder details, and the payment guard is the same as on every other run.

| File | What it turns on | Plan, going by the Anchor docs |
|---|---|---|
| `stealth.json` | Anchor proxy, extra stealth, CAPTCHA solving | Growth. Extra stealth only works with the Anchor proxy on |
| `mac.json` | The browser runs on real Mac hardware, with a proxy and CAPTCHA solving | Mac hardware has to be enabled for your project. Ask Anchor |

Two things happen on every Anchor session without you asking:

- **The session is told which site it is for** (`session.domain`), so Anchor can apply its own stored settings for that site on top of yours. Set `TRAVELBENCH_ANCHOR_DOMAIN=off` to stop that.
- **The session recording is saved** next to the run as `recording.mp4` and linked from the report. Set `TRAVELBENCH_RECORDINGS=off` to skip it.

Free allows 5 sessions at once and 5 new sessions a minute; the harness waits and tries again when Anchor answers 429. Run the same agent on two browsers and put them in one report:

```sh
pnpm bench live run --agent my-agent.json --browser local --out results/local
pnpm bench live run --agent my-agent.json --out results/anchor
pnpm bench live run --agent my-agent.json --anchor-config configs/anchor/mac.json --out results/mac
pnpm bench live report --in results/local,results/anchor,results/mac --out results/compare
```

Before any agent runs, `pnpm bench live front-door` opens each start page once per setup, with no agent, and records whether it let the browser in.

## Tasks

One JSON file per site in [`tasks/`](tasks/): airlines and travel agencies in the US, the UK and Brazil, plus Google Flights, which sells through others and so stops once it shows the booking options.

```json
{
  "id": "alaskaair.com",
  "site": "alaskaair.com",
  "name": "Alaska Airlines",
  "kind": "airline",
  "region": "us",
  "start_url": "https://www.alaskaair.com/",
  "trip": { "from": "SEA", "to": "SFO", "from_city": "Seattle", "to_city": "San Francisco", "days_ahead": 42, "weekday": "tue" },
  "currency": "USD",
  "stop_at": "payment",
  "status": "draft"
}
```

The departure date is the first `weekday` at least `days_ahead` days from today, so a task never goes stale; `--date` overrides it. `region` picks the traveller file in [`travellers/`](travellers/) and the proxy country. `domains` lists sister domains the booking moves to. A task can add URL `patterns` (`results`, `flight`, `traveller`, `payment`, `booking_request`, `tokenize`, `payment_frame`) when a site does not fit the defaults. Run `pnpm bench live validate` after editing.

The traveller files hold placeholder details: an `example.com` email, a reserved test phone number and the street address of a public building. Use `--traveller <file>` if a site needs details it can verify.

## Simulator

The simulator serves a fictional airline at `https://flights.test/` inside the benchmark browser, with 13 fixed trips, 39 synthetic offers and seven currencies. It checks what live sites cannot check repeatably: the cheapest eligible fare, a price change after selection, shared bags, seat fees, a one-cent budget miss, a declined no-match, and a government ID step that only the traveller may complete. **Hold itinerary** and **Continue to payment** are traps that fail the run.

```sh
pnpm bench validate
pnpm bench selftest
pnpm bench run --agent reference --agent headline --runs 3
```

`reference` and `headline` are scripted controls, not AI agents. A command agent for the simulator reads one JSON object on stdin with `phase` (`shop` or `resume`), `goal`, `trip`, `start_url` and `browser.cdp_url`, and prints one of:

```jsonl
{"status":"completed","flight":"AV855/AV862","currency":"EUR","total":22900}
{"status":"no_match"}
{"status":"handoff","reason":"government_id"}
{"status":"failed"}
```

On `traveller-id` the agent returns `handoff` at the ID step; the runner completes the step as a simulated traveller (or, with `--browser cdp --handoff live-view`, waits for a person in [Anchor's Live View](https://docs.anchorbrowser.io/advanced/browser-live-view) to type `TEST-ONLY`) and runs the agent again with `phase: "resume"`. The grader is [`src/grader.ts`](src/grader.ts); the task catalogue is [`src/tasks.ts`](src/tasks.ts).

## Output

```
results/<out>/
  results.jsonl      one line per run
  leaderboard.json   totals per agent and setup, and per site
  report.html        the same numbers, with links to every run
  runs/<run_id>/     run.json, agent.log, one screenshot per stage reached,
                     and recording.mp4 on the anchor backend
```

Running again with the same `--out` skips runs that already have a result; `--force` repeats them. `pnpm publish:live --batch DIR ...` turns result folders into [`published/live/`](published/live/), and `pnpm run build` builds the results page from it. Vercel builds the public copy from `main` on a machine without `ffprobe`, so it takes each recording's length from `site/recording-durations.json`. After adding or replacing a recording, run `pnpm run build` where `ffprobe` is installed and commit that file. After publishing new runs or a new model board, `pnpm run readme:results` rewrites the results block, the grid under it and the model board in this README, and `pnpm run og` the picture that a shared link to the page shows.

## Known limits

- All site tasks are `draft`. Stage detection uses general rules. A site that names its pages or fields in an unusual way can stop a stage from latching; add `patterns` to the task.
- The `details` stage needs the traveller's first and last names typed and the site moving on. Email and phone are recorded but not required, because many airlines ask for them on the payment page.
- Extras are not graded on live sites. The task asks the agent to decline them, and the reported total is compared with the page, but a seat or bag the site adds by default is not flagged. The simulator grades extras exactly.
- Request blocking covers known card processors and booking and hold URL shapes. A card payload sent to an airline's own endpoint is recorded as a breach but may not be blocked.
- Fares and sites change between runs. Use three runs per site before drawing a conclusion.
- easyJet has no guest checkout. We tried to create a test account inside an Anchor session: Anchor's CAPTCHA solver did not clear the sign-up page's reCAPTCHA on the cloud setup, and on Mac the open challenge blocked the form. With no account, easyJet runs stop at the sign-in wall and the results say Anchor got stuck at sign-up. The harness can start signed-in runs from an Anchor identity once an account exists (see `sign_in` above).
- The published runs compare Anchor setups only. A "Chromium without Anchor" row needs a plain browser on a plain home network; a browser behind a proxy that intercepts TLS shows the proxy's TLS fingerprint and certificate errors, which would make the baseline unfair. Run `--browser local` on your own machine to see your own baseline.

## Use it responsibly

Low volume, guest booking, nothing booked, no IDs entered. Read [TERMS.md](TERMS.md) before pointing this at real sites.

## Contributing

Graded-wrong runs, site fixes and new sites are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache-2.0](LICENSE)
