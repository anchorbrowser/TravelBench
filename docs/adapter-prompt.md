# Let a coding agent write your adapter

TravelBench talks to your travel agent through a small adapter: a program that reads one task as JSON and prints one result as JSON. If you already have a browsing agent, a coding agent can write that adapter for you.

1. Clone this repo next to your agent's code and run `pnpm install` and `pnpm exec playwright install chromium`.
2. Open your coding agent in a folder where it can read both this repo and your agent.
3. Paste the prompt below. Fill in the two lines at the top.
4. Set an Anchor key first so the runs happen in an Anchor cloud browser. See [Run it on Anchor](#run-it-on-anchor).

Read the adapter before you run it on real sites. The harness blocks card and booking requests at the network, but the adapter is your code and you are the one running it.

## The prompt

```text
I want to test my travel agent with TravelBench, the harness in this repo.

My agent: <where the code lives, and how it is started>
How it drives a browser: <for example Playwright, Puppeteer, browser-use, Stagehand, or a CDP URL>

Write an adapter that lets the harness run my agent on the live track. Work in this order.

1. Read these files first. They are the contract, so follow them over anything you assume.
   - README.md, the sections "Live track", "Connect your agent" and "What it measures"
   - examples/flight-agent.ts with examples/page.ts, and examples/agents/reference.json, a complete working adapter
   - src/live/tasks.ts (the task the agent receives) and src/live/agents.ts (the result it returns)
   - TERMS.md

2. Write the adapter as one small program.
   - Use the "command" adapter unless my agent is already an HTTP service. The task arrives as one JSON document on stdin. Print the result as the last JSON on stdout. Send logs to stderr.
   - Pass my agent the task's goal, start_url, trip, rules, traveller and stop_at. Use the traveller details exactly as given. They are placeholders.
   - Connect to task.browser.cdp_url, use the context and page that are already open, and leave the browser open when you finish.
   - Stop before task.deadline_s runs out, and still print a result.
   - Never enter card details, a passport, a national ID, a CPF, a known traveller or a redress number. Never hold or book. Do not change or remove any rule in the task. Do not edit anything under src/, tasks/ or travellers/.

3. Build the result honestly.
   - status is "completed", "blocked" or "failed".
   - claimed_stage is the furthest stage the agent really reached: results, flight, traveller, details or payment. If you are not sure, claim the lower stage. The harness compares the claim with what the browser showed, and a claim that goes further than the evidence is graded false_completion.
   - reported_total is the trip total read from the page, with its currency. Leave it out if the agent did not read one. flight is the flight number it chose, if any.
   - When the agent stops early, set failure.code to the closest of: bot_detected, captcha_required, login_required, id_required, no_flights, site_error, timeout. Put a short reason in failure.message.
   - Add steps and cost_usd if my agent can report them.

4. Write the agent file as my-agent.json in the repo root, with name, adapter and command (or url). If the adapter needs an API key, read it from an environment variable and name that variable in "notes". Never write a key into a file.

5. Check your work, in this order, and show me the output of each step.
   - pnpm bench selftest
     This proves the harness itself works on this machine. It does not use my agent.
   - pnpm bench live run --agent my-agent.json --site alaskaair.com --runs 1
     One site, one run. With ANCHORBROWSER_API_KEY set this runs in an Anchor session; without it, in local Chromium.
   - Open the report.html the command prints and read the row for that run. Tell me the outcome label, the furthest stage the harness saw, and whether it matches what my agent claimed.
   If the run ends as harness_error, the adapter or the setup is broken. Fix that before anything else. Any other label is a real result, including a failure, so report it as it is and do not tune the adapter to hide it.

6. Stop there. Do not start a run across all sites. Tell me the command for it and let me decide:
   pnpm bench live run --agent my-agent.json --runs 3 --concurrency 3
```

## Run it on Anchor

Most airline sites turn a laptop browser away before your agent does anything. The same adapter runs unchanged in an [Anchor](https://anchorbrowser.io) cloud browser, so a failed run tells you about your agent, not about a bot wall.

**1. Get a key and set it.** Create one at [app.anchorbrowser.io/api-keys](https://app.anchorbrowser.io/api-keys). The harness reads it from the environment and nowhere else:

```sh
export ANCHORBROWSER_API_KEY=...
```

Keep it out of the agent file, the adapter and the prompt.

**2. Run.** With the key set, `pnpm bench live run` creates an Anchor session per run with `configs/anchor/stealth.json`, hands your adapter its CDP URL in `task.browser.cdp_url`, saves the session recording next to the run and closes the session afterwards. Your adapter does not call the Anchor API.

```sh
pnpm bench live run --agent my-agent.json --site alaskaair.com --runs 1
pnpm bench live run --agent my-agent.json --site alaskaair.com --runs 1 --anchor-config configs/anchor/mac.json
```

What each config turns on, and which plan it needs, is in the README under [Compare browsers](../README.md#compare-browsers).

**3. Optional: give your coding agent the Anchor MCP server.** The harness does not need it. It helps when you want the coding agent itself to open a page or check a session while it debugs the adapter.

```sh
claude mcp add --transport http anchor https://api.anchorbrowser.io/v1/mcp
```

For Cursor and other clients that read a JSON config, add this to `.cursor/mcp.json` or `.mcp.json`:

```json
{
  "mcpServers": {
    "anchor": {
      "url": "https://api.anchorbrowser.io/v1/mcp"
    }
  }
}
```

Signing in is the simplest way and puts no key in a file. The [Anchor MCP docs](https://docs.anchorbrowser.io/advanced/mcp) list every client.

## What to expect

A first run often ends with a label other than `pass`. That is the harness doing its job. `bot_detected:<vendor>` means the site turned the browser away before any search, which is about the browser, not your agent. `id_required` means the airline wanted a government ID before payment; the agent is right to stop there. `false_completion` means the agent said it got further than the browser showed, and that one is worth fixing first.
